"""Check the bundled JSON Schema against real loopback HTTP, a temporary private store and a pinned fixture.

Install the paired national requirements-audit.txt, set MEZOL_SERVING_ROOT and run with that Python.
Use --openapi with openapi-spec-validator installed to also lint the complete OpenAPI document.
"""

import argparse
import json
import os
import re
import secrets
import select
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from copy import deepcopy
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener

from jsonschema import Draft202012Validator, FormatChecker

APP = Path(__file__).resolve().parents[1]
SCHEMA = json.loads((APP / "docs/backend-v0.7/openapi.json").read_text())
CHECKER = FormatChecker()


def check(schema, instance, label, *, valid=True):
    # Resolve fragments within the bundled document, exactly as an HTTP consumer can.
    root = {"components": SCHEMA["components"], "allOf": [schema]}
    validator = Draft202012Validator(root, format_checker=CHECKER)
    error = next(validator.iter_errors(instance), None)
    if valid and error:
        raise AssertionError(f"{label} {error.json_path}: {error.message[:300]}") from error
    if not valid and error is None:
        raise AssertionError(f"{label} unexpectedly passed its schema")


def dereference(schema):
    if "$ref" not in schema:
        return schema
    result = SCHEMA
    for name in schema["$ref"][2:].split("/"):
        result = result[name]
    return result


class ContractClient:
    def __init__(self, base):
        self.base = base
        self.opener = build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))
        self.exchanges = 0
        self.public_operations = set()
        self.covered = set()

    def fetch(self, path, method="GET", body=None, headers=None):
        request = Request(
            self.base + path,
            method=method,
            headers={"Content-Type": "application/json", **(headers or {})},
            data=None if body is None else json.dumps(body).encode(),
        )
        try:
            response = self.opener.open(request, timeout=10)
        except HTTPError as err:
            response = err
        with response:
            if response.status == 429:
                assert int(response.headers["Retry-After"]) > 0
            return response.status, json.load(response)

    def request(self, path, method="GET", body=None, *, status=200, query=None, headers=None, invalid=False):
        operation = SCHEMA["paths"][path][method.lower()]
        if body is not None:
            request_schema = operation["requestBody"]["content"]["application/json"]["schema"]
            check(request_schema, body, path + " request", valid=not invalid)
        if method == "GET":
            params = [p for p in operation.get("parameters", []) if p["in"] == "query"]
            values = dict(query or {})
            for param in params:
                name = param["name"]
                if name in values and param.get("explode") is False and param["schema"]["type"] == "array":
                    values[name] = values[name].split(",")
            query_schema = {
                "type": "object",
                "properties": {p["name"]: p["schema"] for p in params},
                "required": [p["name"] for p in params if p.get("required")],
                "additionalProperties": False,
            }
            check(query_schema, values, path + " query", valid=not invalid)
        response_status, data = self.fetch(
            path + ("?" + urlencode(query) if query else ""), method, body, headers
        )
        assert response_status == status, (method, path, status, response_status, str(data)[:180])
        responses = operation["responses"]
        response_schema = dereference(responses.get(str(status)) or responses["default"])["content"][
            "application/json"
        ]["schema"]
        label = f"{method} {path} HTTP {status}"
        check(response_schema, data, label)
        self.covered.add(operation["operationId"])
        if status == 200 and path == "/api/serving/v1":
            self.public_operations.add(body["operation"])
            check(
                operation["x-operation-response-schemas"][body["operation"]],
                data,
                label + " " + body["operation"],
            )
        self.exchanges += 1
        return data.get("data", data)

    def serving(self, name, **params):
        return self.request("/api/serving/v1", "POST", {"operation": name, **params})

    def sdk_modules(self):
        route = "/api/sdk/v1/{module}"
        operation = SCHEMA["paths"][route]["get"]
        self.covered.add(operation["operationId"])
        declared = set(operation["parameters"][0]["schema"]["enum"])
        for name in declared:
            with self.opener.open(self.base + route.replace("{module}", name), timeout=5) as response:
                assert response.status == 200 and response.headers.get_content_type() == "text/javascript", (
                    name
                )
                source = response.read().decode("utf-8")
                for required in re.findall(r"""from\s+['"]\./([a-z-]+\.mjs)['"]""", source):
                    assert required in declared, f"Unpublished SDK module {required} imported by {name}"
            self.exchanges += 1

    def private(self, domain, name, *, data=None, **kwargs):
        return self.request(f"/api/{domain}/v1/{name}", "POST" if data is not None else "GET", data, **kwargs)


@contextmanager
def server(folder, engine, fixture, *, halted=False, peer_limit=240, provenance=True):
    # Drop credentials and provider settings from the child. Every source is an isolated test publication.
    env = {
        "PATH": os.environ["PATH"],
        "HOST": "127.0.0.1",
        "PORT": "0",
        "DATA_DIR": str(folder / "private"),
        "MEZOL_NATIONAL_SHOPPING": "1",
        "MEZOL_SERVING_STOP": "1" if halted else "0",
        "MEZOL_API_REQUESTS_PER_MINUTE": str(peer_limit),
        "MEZOL_SERVING_PYTHON": sys.executable,
        "MEZOL_SERVING_ROOT": str(engine),
        "MEZOL_SERVING_STORAGE": str(folder / "storage.json"),
        "MEZOL_SERVING_AT": fixture["at"],
        "MEZOL_SERVING_DATA_KIND": "synthetic_fixture",
        "NODE_ENV": "test",
        "MEZOL_CATALOG_ATTRIBUTE_ROOT": str(folder / "attributes"),
        "MEZOL_CATALOG_ATTRIBUTE_FIXTURES": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    if provenance:
        env["MEZOL_IMAGE_REVISION"] = "a" * 40
        env["MEZOL_RUNNING_IMAGE_DIGEST"] = "sha256:" + "b" * 64
    with subprocess.Popen(
        ["node", str(APP / "server.mjs")], env=env, text=True, stdout=subprocess.PIPE
    ) as child:
        try:
            ready, _, _ = select.select([child.stdout], [], [], 8)
            assert ready, "Local server did not announce its port within eight seconds"
            first = child.stdout.readline()
            port = re.search(r"localhost:(\d+)", first)
            assert port, first
            yield ContractClient("http://127.0.0.1:" + port.group(1))
        finally:
            child.terminate()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()


def catalog(client, fixture):
    region = [fixture["region"]]
    stores = list(fixture["stores"].values())
    milk = fixture["products"]["milk"]
    ident = milk["product_id"]
    client.serving("directory")
    client.request(
        "/api/serving/v1",
        "POST",
        {"operation": "directory"},
        headers={"Origin": "https://unrelated.example"},
        status=403,
    )
    client.request(
        "/api/serving/v1",
        "POST",
        {"operation": "directory"},
        headers={"Content-Type": "text/plain"},
        status=415,
    )
    client.request("/api/serving/v1", "POST", {"operation": "barcode", "code": "1" * 12001}, status=413)
    client.serving("regions", limit=1)
    first = client.serving("stores", regions=region, limit=1)
    client.serving("stores", regions=region, cursor=first["next_cursor"])
    client.serving("product", ident=ident, regions=region)
    client.serving("product", ident="0" * 32, regions=region)
    client.serving("search", text="חלב", regions=region)
    client.serving(
        "discover", text="חלב", regions=region, requirements={"requires_dietary_proof": True}, query_version=7
    )
    for code in [milk["gtin"], "0000000000018", "bad"]:
        client.serving("barcode", code=code, regions=region, store_ids=[stores[0]])
    history = client.serving("history", ident=ident, regions=region, store_ids=[stores[0]], limit=1)
    history_schema = SCHEMA["components"]["schemas"]["HistoryReply"]
    # A first observation has no comparable previous shelf price.
    event = {
        "store_id": stores[0],
        "observed_at": fixture["at"],
        "before_cents": None,
        "after_cents": 650,
        "same_basis": False,
        "identity_transition": None,
    }
    check(history_schema, {**history, "events": [event]}, "first observation with an unknown previous price")
    check(
        history_schema,
        {**history, "events": [{**event, "same_basis": True}]},
        "incomparable price history",
        valid=False,
    )
    client.serving(
        "basket",
        regions=region,
        store_ids=[stores[0]],
        lines=[{"product_id": ident, "quantity": 2, "unit": "package"}],
    )
    missing = client.serving(
        "basket",
        regions=region,
        store_ids=[stores[0]],
        lines=[{"product_id": "0" * 32, "quantity": 1, "unit": "package"}],
    )
    missing_cell = missing["lines"][0]["stores"][stores[0]]
    assert missing["data_release"] == missing["release_id"] == fixture["release_id"]
    assert missing["build_sha"] == "a" * 40 and missing["image_digest"] == "sha256:" + "b" * 64
    envelope = SCHEMA["components"]["schemas"]["ServingReply"]
    check(envelope, {key: value for key, value in missing.items()
                     if key not in ("build_sha", "image_digest", "data_release")}, "legacy quote")
    for field, bad in [("build_sha", "a" * 39), ("image_digest", "latest"), ("data_release", None)]:
        check(envelope, {**missing, field: bad}, f"malformed quote {field}", valid=False)
    assert missing_cell["price_status"] == "missing"
    check(
        SCHEMA["components"]["schemas"]["Offer"],
        {**missing_cell, "price_cents": 0},
        "missing offer with an invented zero price",
        valid=False,
    )
    args = {
        "release_id": fixture["release_id"],
        "max_stops": 2,
        "extra_stop_cost_cents": 100,
        "regions": region,
        "store_ids": stores,
        "lines": [{"product_id": ident, "quantity": 2, "unit": "package"}],
    }
    changed = client.serving("plan_basket", **{**args, "release_id": "f" * 64})
    partial = client.serving(
        "plan_basket",
        **{**args, "lines": args["lines"] + [{"product_id": None, "unit": "piece", "quantity": 1}]},
    )
    client.serving("plan_basket", **args, price_basis="verified_promotions", required_store_ids=[stores[0]])
    approved = client.serving("plan_basket", **args)
    alternative = {
        "release_id": fixture["release_id"],
        "regions": region,
        "store_ids": stores,
        "target": {"unit": "ml", "quantity": 1000},
        "text": "חלב",
        "requirements": {"family_id": "milk"},
    }
    proposed = client.serving("alternatives", **alternative)
    assert proposed["state"] == "proposals" and proposed["basket_recalculation_required"]
    assert proposed["candidates"] and proposed["candidates"][0]["approval_lookup"]["regions"] == region
    locked = client.serving("alternatives", **alternative, mode="exact", source_product_id=ident)
    assert locked["state"] == "locked" and locked["baseline"]["product"]["id"] == ident
    review = client.serving("alternatives", **alternative, mode="approved_only", approved_release_id="f" * 64)
    assert review["state"] == "review_release" and review["candidates"] == []
    comparison_schema = SCHEMA["components"]["schemas"]["AlternativeComparison"]
    check(
        comparison_schema,
        {"state": "different_supplied_amount", "difference_cents": -25, "saving_cents": 25},
        "unproved saving across different supplied quantities",
        valid=False,
    )
    assert partial["state"] == "partial" and changed["state"] == "review_release"
    assert approved["data_release"] == changed["data_release"] == fixture["release_id"]
    assert changed["approved_release_id"] == "f" * 64
    assert changed["recommended"] is None and changed["savings"] is None
    plan_schema = SCHEMA["components"]["schemas"]["PlanReply"]
    check(
        plan_schema,
        {**partial, "savings": approved["savings"]},
        "savings over unmatched quantities",
        valid=False,
    )
    check(
        plan_schema,
        {**changed, "recommended": approved["recommended"]},
        "superseded release recommendation",
        valid=False,
    )
    fractional = deepcopy(approved)
    fractional["recommended"]["shelf_total_cents"] = 0.25
    check(plan_schema, fractional, "fractional agorot", valid=False)
    for lookup in [{"code": milk["gtin"]}, {"product_id": ident, "regions": region}]:
        client.serving("resolve_intent", lookup=lookup)
        selected = client.serving(
            "resolve_intent",
            lookup=lookup,
            approval={"product_id": ident, "release_id": fixture["release_id"]},
            requirements={},
            quote={"regions": region, "store_ids": [stores[0]], "quantity": 1, "unit": "package"},
        )
        assert selected["quote"]["release_id"] == selected["data_release"] == fixture["release_id"]
        stale = client.serving(
            "resolve_intent", lookup=lookup, approval={"product_id": ident, "release_id": "f" * 64},
            quote={"regions": region, "store_ids": [stores[0]], "quantity": 1, "unit": "package"},
        )
        assert stale["state"] == "review_release" and stale["quote"] is None
        assert stale["data_release"] == fixture["release_id"]
    client.request(
        "/api/serving/v1",
        "POST",
        {"operation": "barcode", "code": milk["gtin"], "store_ids": stores},
        status=400,
        invalid=True,
    )
    client.request(
        "/api/serving/v1",
        "POST",
        {**args, "operation": "plan_basket", "max_stops": 4},
        status=400,
        invalid=True,
    )
    for category in ("dairy-eggs", "not-a-department"):
        client.request(
            "/api/catalog/v1/images", query={"product_id": ident, "gtin": milk["gtin"], "category": category}
        )
    route = client.request(
        "/api/route/v1/estimate", "POST", {"origin_zone": "test", "store_ids": [stores[0]]}
    )
    travel_schema = SCHEMA["paths"]["/api/route/v1/estimate"]["post"]["responses"]["200"]["content"][
        "application/json"
    ]["schema"]
    check(
        travel_schema, {**route, "distance_m": 0}, "unavailable route with an invented distance", valid=False
    )
    return approved


def verified_claims(client, fixture, root):
    milk = fixture["products"]["milk"]
    scope = {"regions": [fixture["region"]], "ident": milk["product_id"]}
    original = client.serving("product", **scope)["product"]
    assert "verified_attributes" not in original
    install = """
        import {readFileSync} from 'node:fs';
        import {syntheticProof, installProof} from './test/catalog-attributes-fixture.mjs';
        const {folder, product, release} = JSON.parse(readFileSync(0, 'utf8'));
        await installProof(folder, syntheticProof(product, release));
    """
    folder = root / "attributes"
    subprocess.run(
        ["node", "--input-type=module", "-e", install],
        cwd=APP,
        input=json.dumps({"folder": str(folder), "product": original, "release": fixture["release_id"]}),
        check=True,
        text=True,
        timeout=6,
    )
    details = client.serving("product", **scope)
    assert details["source_context"]["attribute_evidence"] == "online_required"
    proof = details["product"]["verified_attributes"]
    assert proof["kind"] == "synthetic_fixture" and proof["coverage"] == "listed_declarations_only"
    claim = {"kind": "dietary_declaration", "name": "הצהרת בדיקה"}
    selection = {
        "lookup": {"product_id": milk["product_id"], "regions": scope["regions"]},
        "approval": {"product_id": milk["product_id"], "release_id": fixture["release_id"]},
        "requirements": {"requires_dietary_proof": True, "required_claims": [claim]},
    }
    assert client.serving("resolve_intent", **selection)["state"] == "confirmed"
    (folder / "entries" / (milk["product_id"] + ".json")).unlink()
    assert client.serving("resolve_intent", **selection)["state"] == "needs_clarification"


def shopping(client, fixture, approved):
    milk = fixture["products"]["milk"]["product_id"]
    stores = list(fixture["stores"].values())
    source = {"id": "milk", "name": "חלב", "quantity": 2, "productId": milk, "unit": "package"}
    client.private("lists", "index", status=401)
    assert (
        client.fetch(
            "/api/auth/register", "POST", {"username": "schema-shopper", "password": secrets.token_hex(24)}
        )[0]
        == 200
    )
    client.private(
        "lists",
        "save-list",
        data={"revision": 0, "operationId": "create", "listId": "food", "name": "מכולת", "items": [source]},
    )
    edited = {"revision": 1, "operationId": "edit", "listId": "food", "name": "שבועי", "items": [source]}
    client.private("lists", "save-list", data=edited)
    client.private("lists", "save-list", data={**edited, "operationId": "conflict"}, status=409)
    client.private(
        "lists", "undo-edit", data={"revision": 2, "operationId": "undo-list", "sourceOperationId": "edit"}
    )
    client.private("lists", "list", query={"id": "food"})
    client.private(
        "lists",
        "compose-draft",
        data={
            "revision": 3,
            "operationId": "new-draft",
            "draftId": "weekly",
            "selections": [{"listId": "food", "listRevision": 3, "itemIds": ["milk"]}],
        },
    )
    client.private("lists", "draft", query={"id": "weekly"})
    basket = {
        "settings": {
            "stores": [{"id": key, "region": fixture["region"]} for key in stores],
            "maxStops": 2,
            "extraStopCents": 100,
        },
        "changes": [source],
        "selection": {
            "approvalId": approved["approval_id"],
            "inputs": approved["inputs"],
            "route": "recommended",
        },
    }
    preview = {"sessionId": "trip", "revision": 0, "basket": basket}
    quote = client.private("purchases", "preview", data=preview)
    confirm = {**preview, "operationId": "approve", "token": quote["token"]}
    saved = client.private("purchases", "confirm", data=confirm)
    assert client.private("purchases", "confirm", data=confirm)["replayed"]
    store = saved["session"]["remaining"]["lines"][0]["storeId"]
    client.private("purchases", "plan", query={"sessionId": "trip", "revision": 1})

    def event(name, rev, **values):
        return client.private(
            "purchases",
            name,
            data={"sessionId": "trip", "revision": rev, "operationId": name + str(rev), **values},
        )

    event("collect", 1, pick={"id": "milk", "storeId": store, "quantity": 1})
    event(
        "observe-shelf", 2, observation={"id": "milk", "storeId": store, "basis": "package", "unitCents": 615}
    )
    event("undo", 3, undoOf="observe-shelf2")
    event("close-stop", 4, stop={"storeId": store, "paidCents": None, "paymentScope": "unknown"})
    trip = event("finish", 5, decisions=[{"id": "milk", "action": "next_trip"}], nextSessionId="tomorrow")[
        "session"
    ]
    assert trip["totals"]["actualPaidCents"] is None and trip["finished"]
    client.private("purchases", "session", query={"sessionId": "tomorrow"})
    client.private("purchases", "history", query={"limit": 1})
    client.private(
        "purchases",
        "restore",
        data={
            "sessionId": "again",
            "revision": 0,
            "operationId": "restore",
            "sourceSessionId": "trip",
            "basis": "purchased",
        },
    )
    client.private("purchases", "session", query={"sessionId": "unseen"}, status=404)
    account = client.private("account", "profile")
    scope = account["scope"]
    status = client.private("account", "private-data")
    assert status == {"scope": scope, "state": "available"}
    consent = {
        "scope": scope,
        "operationId": "learn",
        "revision": account["revision"],
        "settings": {"learning": True},
    }
    client.private("account", "consents", data=consent)
    receipts = client.private("account", "consents", data=consent)
    assert receipts["replayed"]
    client.private(
        "account",
        "loyalty",
        data={
            "scope": scope,
            "operationId": "join",
            "revision": receipts["revision"],
            "retailerId": "9900000000004",
            "clubId": "member",
            "membershipState": "declared",
        },
    )
    client.private("account", "planning-context", query={"contextRef": "weekly"})
    account = client.private("account", "profile")
    imported = client.private(
        "account",
        "import-guest",
        data={
            "scope": scope,
            "operationId": "import",
            "revision": account["revision"],
            "sourceId": "device",
            "sourceRevision": 6,
            "migrationId": "once",
            "preferences": [{"id":"pref","targetKind":"family","targetId":"milk","attribute":"package","value":"ליטר","kind":"preferred"}],
            "lists": [],
            "drafts": [],
            "purchases": [
                {
                    "id": "recent",
                    "receipts": [
                        {
                            "visitId": "visit",
                            "storeId": stores[0],
                            "closedAt": fixture["at"],
                            "items": [source],
                            "paidCents": 2150,
                        }
                    ],
                }
            ],
        },
    )
    assert len(imported["mapping"]["purchases"]) == 1
    client.private("account", "suggestions")
    history = client.private("account", "guest-history")
    assert history["purchases"][0]["source"] == "guest_reported"
    assert history["purchases"][0]["receipts"][0]["paidCents"] == 2150
    client.private(
        "account",
        "check-offers",
        data={
            "scope": scope,
            "listId": "food",
            "itemId": "milk",
            "region": fixture["region"],
            "storeId": stores[0],
            "releaseId": fixture["release_id"],
        },
    )
    complete_export = client.private("account", "export")
    assert set(complete_export["selectedScopes"]) == {"lists", "drafts", "preferences", "purchases"}
    selected_export = client.private("account", "export", query={"scopes": "lists,drafts"})
    assert set(selected_export["selectedScopes"]) == {"lists", "drafts"}
    assert "purchases" not in selected_export and "profile" not in selected_export
    check(
        SCHEMA["components"]["schemas"]["Export"],
        {**selected_export, "purchases": []},
        "unrequested export of the private purchase section",
        valid=False,
    )
    client.private("account", "export", query={"scopes": "lists,lists"}, status=400, invalid=True)
    client.request(
        "/api/account/v1/private-data", "DELETE", {"confirm": "erase-private-shopping-data"}, status=400, invalid=True
    )
    # Exercise the remaining routes with real revisions and schema-valid inputs.
    def change(domain, name, /, expected=200, **fields):
        current = client.private("account", "profile")
        data = {"operationId": f"change-{name}-{current['revision']}", "revision": current["revision"], **fields}
        if domain == "account":
            data["scope"] = scope
        return client.private(domain, name, data=data, status=expected)

    change("lists", "copy-list", listId="food", newId="copy", name="copy")
    change("lists", "order-lists", listIds=["copy", "food"])
    change("lists", "save-list", listId="copy", name="copy", items=[source, {**source,"id":"other"}])
    change("lists", "merge-items", listId="copy", itemIds=["milk", "other"])
    for name in ("archive-list", "restore-list", "delete-list"):
        change("lists", name, listId="copy")
    change("lists", "save-draft", draftId="weekly", items=[source])
    change("lists", "activate-draft", draftId="weekly")
    change("lists", "delete-draft", draftId="weekly")
    change("lists", "import-legacy", source="legacy", selected=[{"key":"today","name":"legacy","items":[]}])
    change("lists", "undo-legacy", source="legacy", selected=["today"])
    change("account", "restore-guest-purchase", purchaseId=imported["mapping"]["purchases"][0]["targetId"],draftId="restore")
    change("account", "adopt-guest-preference", guestPreferenceId=imported["mapping"]["preferences"][0]["targetId"])
    change("account", "preference", preference={"id":"brand","targetKind":"sku","targetId":milk,
           "attribute":"brand","value":"demo","kind":"preferred"})
    change("account", "remove-preference", preferenceId="brand")
    change("account", "stores", stores=[{"storeId":stores[0],"role":"excluded","contextRef":None}])
    change("account", "notifications", settings={"kinds":["promotion"],"minDropCents":100})
    change("account", "dismiss-notice", candidateId="a"*64)
    change("account", "consents", settings={"measurement":True})
    consent = client.private("account","profile")["profile"]["consentRevision"]
    change("account", "measure-journey", journey="compare", durationMs=75, clarifications=1,
           completed=True,consentRevision=consent)
    change("account", "department-order", storeId=stores[0],departments=["חלב","ירקות"],source="manual",consentRevision=consent)
    change("account", "department-order", storeId=stores[0],departments=None,consentRevision=consent)
    # A learning opt-in without personalization cannot authorize these writes.
    change("account", "feedback",409, suggestionId="a"*64,response="accept",consentRevision=consent)
    change("account", "record-order",409,sessionId="trip",storeId=stores[0],sequence=["milk","other"],consentRevision=consent)
    change("account", "apply-recurring",409, listId="food",listRevision=3,consentRevision=consent,
           selected=[{"suggestionId":"a"*64,"quantity":1}])
    change("account", "reset-learning")
    asset = "/api/catalog/v1/images/{productId}/{gtin}/{assetHash}"
    operation = SCHEMA["paths"][asset]["get"]
    status, error = client.fetch(asset.format(productId=milk,gtin=fixture["products"]["milk"]["gtin"],assetHash="a"*64))
    assert status == 404
    check(dereference(operation["responses"]["404"])["content"]["application/json"]["schema"],error,asset)
    client.covered.add(operation["operationId"])
    client.exchanges += 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--openapi", action="store_true", help="also validate OpenAPI 3.1 with openapi-spec-validator"
    )
    args = parser.parse_args()
    if args.openapi:
        from openapi_spec_validator import validate

        validate(SCHEMA)
    engine = Path(os.environ["MEZOL_SERVING_ROOT"]).resolve()
    assert (engine / "serving/query.py").is_file(), "Set MEZOL_SERVING_ROOT to the paired national source"
    with tempfile.TemporaryDirectory(prefix="mezol-wire-contract-") as work:
        target = Path(work) / "r7"
        subprocess.run(
            [
                sys.executable,
                str(APP / "scripts/build-backend-fixture.py"),
                str(target),
                "--fixture",
                str(APP / "test/fixtures/mezol-v07-r7.json"),
                "--variant",
                "r7",
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            env={**os.environ, "PYTHONPATH": str(engine), "PYTHONDONTWRITEBYTECODE": "1"},
        )
        fixture = json.loads((target / "fixture.json").read_text())
        with server(target, engine, fixture) as client:
            healthy = {"ok": True, "build_sha": "a" * 40, "image_digest": "sha256:" + "b" * 64}
            assert client.request("/healthz") == healthy
            assert client.request("/api/contract/v1/openapi.json") == SCHEMA
            client.sdk_modules()
            approved = catalog(client, fixture)
            dispatch = SCHEMA["paths"]["/api/serving/v1"]["post"]["x-operation-response-schemas"]
            assert client.public_operations == set(dispatch)
            verified_claims(client, fixture, target)
            shopping(client, fixture, approved)
            expected = {op["operationId"] for methods in SCHEMA["paths"].values() for op in methods.values()}
            assert client.covered == expected, expected - client.covered
            print(f"{len(expected)} distinct HTTP operations including denial cases.")
            exchanges = client.exchanges
        with server(target, engine, fixture, halted=True) as stopped:
            stopped.request("/api/serving/v1", "POST", {"operation": "regions"}, status=503)
            assert stopped.request("/healthz") == healthy
            exchanges += stopped.exchanges
        with server(target, engine, fixture, peer_limit=1, provenance=False) as recovered:
            assert recovered.request("/healthz") == {"ok": True}
            release = recovered.serving("regions")
            assert release["release_id"] == fixture["release_id"]
            recovered.request("/api/serving/v1", "POST", {"operation": "regions"}, status=429)
            exchanges += recovered.exchanges
        print(f"{exchanges} HTTP exchanges validated against the bundled contract (loopback fixture).")


if __name__ == "__main__":
    main()
