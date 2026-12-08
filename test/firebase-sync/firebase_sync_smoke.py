"""Check two disposable MeZol QA identities with the deployed client and Firestore."""
import argparse
import hashlib
import json
import os
import re
import signal
import subprocess
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import urlopen

import firebase_admin
from firebase_admin import auth, firestore
from google.oauth2.credentials import Credentials
from playwright.sync_api import sync_playwright

PROJECT = "me-zol"
ORIGIN = "https://me-zol.web.app"
PILOT = Path(os.environ.get("MEZOL_QA_STATE_DIR", Path.home() / ".local/state/mezol-qa")).expanduser()
CHROME = os.environ.get("MEZOL_CHROME_PATH")
RUN = "mezol-pilot-" + uuid.uuid4().hex[:16]
previous_run = os.environ.get("MEZOL_QA_PREVIOUS_RUN")
if previous_run:
    if not re.fullmatch(r"mezol-pilot-[a-f0-9]{16}", previous_run):
        raise ValueError("Unexpected QA run identifier")
    previous = json.loads((PILOT / "runtime" / ("firebase-sync-" + previous_run + ".json")).read_text())
    if (previous["project"] != PROJECT or previous["test_run"] != previous_run or
            previous["cleanup"] != {"users_removed": 2, "documents_removed": 3, "errors": []}):
        raise ValueError("Previous run must attest complete fixture cleanup")
    RUN = previous_run
EXTENDED = os.environ.get("MEZOL_QA_EXTENDED") == "1"
IDENTITIES = {role: RUN + "-" + role for role in ("a", "b")}
DISPLAY_PREFIX = "MeZol Pilot QA " + uuid.uuid4().hex[:12] + " "
TRIP = "trip-" + RUN
MARKER = "MeZol QA " + RUN
RESULT = PILOT / "runtime" / ("firebase-sync-" + RUN +
                              ("-ui-" + uuid.uuid4().hex[:8] if EXTENDED else "") + ".json")


def save(result):
    target = RESULT.with_suffix(".new")
    target.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    target.replace(RESULT)


def limited_error(exc):
    details = str(exc).splitlines()[0]
    details = re.sub(r"https?://\S+", "[URL]", details)
    details = re.sub(r"[A-Za-z0-9_\-.]{30,}", "[identifier]", details)
    return type(exc).__name__ + ": " + details[:180]


def browser_login(browser, build, uid, context=None):
    email = uid + "@example.invalid"
    link = auth.generate_sign_in_with_email_link(
        email, auth.ActionCodeSettings(url=ORIGIN + "/?login=email", handle_code_in_app=True)
    )
    context = context or browser.new_context(service_workers="block")
    page = context.new_page()
    page.goto(ORIGIN + "/__/firebase/init.json", wait_until="domcontentloaded", timeout=20000)
    matched = page.evaluate(
        """async ({build, uid, email, link}) => {
          const cloud = await import('/releases/' + build + '/household/cloud.js');
          const model = await import('/releases/' + build + '/household/state.js');
          const services = await cloud.firebaseServices();
          const action = new URL(link);
          const params = action.searchParams.has('mode') ? action.searchParams :
            new URL(action.searchParams.get('link')).searchParams;
          history.replaceState(null, '', '/?' + params.toString());
          if (!cloud.pendingLink(services)) return false;
          await cloud.finishLink(services, email);
          if (services.auth.currentUser?.uid !== uid) return false;
          globalThis.meZolQA = { cloud, model, services, adapter: new cloud.HouseholdCloud(services, uid) };
          return true;
        }""", {"build": build, "uid": uid, "email": email, "link": link},
    )
    if not matched:
        raise ValueError("Application did not authenticate the expected QA identity")
    return page


def clean_fixtures(app, db, created, result):
    cleanup = result["cleanup"]
    errors = []
    for role, uid in created.items():
        try:
            head = db.collection("households").document(uid)
            trip = head.collection("trips").document(TRIP)
            for ref, kind in [(trip, "trip"), (head, "household")]:
                snap = ref.get(timeout=10)
                if not snap.exists:
                    continue
                body = json.loads(snap.get("body"))
                owned = body.get("id") == TRIP if kind == "trip" else body.get("home") == MARKER
                if not owned:
                    raise ValueError("Unexpected data at generated QA fixture path")
                ref.delete(option=db.write_option(last_update_time=snap.update_time), timeout=10)
                if ref.get(timeout=10).exists:
                    raise RuntimeError("QA document still exists")
                cleanup["documents_removed"] += 1
        except Exception as exc:
            errors.append(role + " documents " + limited_error(exc))
        try:
            try:
                user = auth.get_user(uid, app=app)
            except auth.UserNotFoundError:
                continue
            if user.email != uid + "@example.invalid" or user.display_name != DISPLAY_PREFIX + role:
                raise ValueError("Unexpected QA identity")
            auth.delete_user(uid, app=app)
            try:
                auth.get_user(uid, app=app)
            except auth.UserNotFoundError:
                cleanup["users_removed"] += 1
            else:
                raise RuntimeError("QA user still exists")
        except Exception as exc:
            errors.append(role + " identity " + limited_error(exc))
    cleanup["errors"] = errors
    save(result)


def main():
    (PILOT / "runtime").mkdir(mode=0o700, parents=True, exist_ok=True)
    shell = urlopen(ORIGIN + "/", timeout=15).read(60000)
    build = re.search(rb'data-release="([a-f0-9]{16})"', shell)[1].decode()
    remote = urlopen(ORIGIN + "/releases/" + build + "/household/cloud.js", timeout=15).read(512000)
    tested = (Path(__file__).resolve().parents[2] / "household/cloud.js").read_bytes()
    token = subprocess.check_output(["gcloud", "auth", "print-access-token"], text=True).strip()
    app = firebase_admin.initialize_app(Credentials(token, quota_project_id=PROJECT), {"projectId": PROJECT})
    db = firestore.client(app=app)
    result = {"started_at": datetime.now(timezone.utc).isoformat(), "project": PROJECT,
              "test_run": RUN, "served_release": build, "client_adapter_matches_candidate": remote == tested,
              "client_adapter_sha256": hashlib.sha256(remote).hexdigest(), "devices": "isolated Chromium contexts on one Mac",
              "email_delivery": "admin-generated links for QA users, no email sent",
              "checks": {}, "test_user_ids": {}, "cleanup": {"users_removed": 0, "documents_removed": 0}}
    created = {}
    save(result)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=CHROME, headless=True)
            try:
                # Verify the installed site and SDK before creating any cloud fixtures.
                pre = browser.new_page(service_workers="block")
                pre.goto(ORIGIN + "/__/firebase/init.json", timeout=20000)
                site_project = pre.evaluate("""async build => {
                  const lib = await import('/releases/' + build + '/household/cloud.js');
                  return (await lib.firebaseServices()).app.options.projectId;
                }""", build)
                pre.close()
                if site_project != PROJECT:
                    raise ValueError("Unexpected client project")
                for role, uid in IDENTITIES.items():
                    try:
                        auth.get_user(uid, app=app)
                    except auth.UserNotFoundError:
                        pass
                    else:
                        raise RuntimeError("QA fixture ID collision")
                    result["test_user_ids"][role] = uid
                    save(result)
                    email = uid + "@example.invalid"
                    display_name = DISPLAY_PREFIX + role
                    try:
                        record = auth.create_user(uid=uid, email=email, display_name=display_name, app=app)
                    except Exception:
                        # A successful create may lose its response. Only reclaim this attempt's fixture.
                        try:
                            candidate = auth.get_user(uid, app=app)
                        except auth.UserNotFoundError:
                            raise
                        if candidate.email == email and candidate.display_name == display_name:
                            created[role] = uid
                        raise
                    created[role] = uid
                    if record.uid != uid:
                        raise ValueError("Unexpected created UID")
                a = browser_login(browser, build, IDENTITIES["a"])
                b = browser_login(browser, build, IDENTITIES["b"])
                for page in (a, b):
                    assert page.evaluate("async () => {const t=await meZolQA.adapter.fetch();return t.revision===0 && t.state===null;}")
                result["checks"]["two_independent_real_accounts_signed_in"] = True
                for role, page in (("a", a), ("b", b)):
                    rev = page.evaluate("""async ({role, marker, trip, day}) => {
                      const before = await meZolQA.adapter.fetch();
                      const state = meZolQA.model.blankState();
                      state.home = marker;
                      const key = 'qa-' + role;
                      state.today[key] = role === 'a' ? 2 : 1;
                      state.custom[key] = {id: key, name: 'מוצר בדיקה ' + role.toUpperCase(), raw: key,
                        cat: 'בדיקת סנכרון', qty: 1, pack: '', sku: '', prices: {}};
                      if (role === 'a') state.logs = [{id: trip, date: day, products: [], stores: [],
                        left: 0, receipts: {}, paid: 0, recorded: 0, paidComplete: false, planned: 0,
                        ref: null, saved: null, net: null, attested: false, stopCost: 0}];
                      return await meZolQA.adapter.write(before.state, state, before.revision);
                    }""", {"role": role, "marker": MARKER, "trip": TRIP, "day": datetime.now(timezone.utc).date().isoformat()})
                    assert rev == 1
                a2 = browser_login(browser, build, IDENTITIES["a"])
                assert a2.evaluate("""async trip => {const v=await meZolQA.adapter.fetch();
                  return v.revision===1 && v.state.today['qa-a']===2 && v.state.logs[0]?.id===trip;}""", TRIP)
                result["checks"]["list_and_receipt_synced_to_second_session"] = True
                denied = b.evaluate("""async uid => { const s=meZolQA.services;
                  try { await s.dbApi.getDocFromServer(s.dbApi.doc(s.db,'households',uid)); return false; }
                  catch (e) {return e.code==='permission-denied';} }""", IDENTITIES["a"])
                assert denied
                result["checks"]["other_test_household_read_denied_by_live_rules"] = True
                rev = a2.evaluate("""async () => {const v=await meZolQA.adapter.fetch();
                  const after=meZolQA.model.copy(v.state); after.today['qa-a']=3;
                  return await meZolQA.adapter.write(v.state, after, v.revision);}""")
                assert rev == 2
                assert a.evaluate("""async () => {const v=await meZolQA.adapter.fetch();
                  return v.revision===2 && v.state.today['qa-a']===3;}""")
                assert b.evaluate("""async () => {const v=await meZolQA.adapter.fetch();
                  return v.revision===1 && v.state.today['qa-b']===1 && !('qa-a' in v.state.today);}""")
                result["checks"]["second_session_write_synced_back_and_other_household_preserved"] = True
                if EXTENDED:
                    from firebase_sync_offline import check_offline_and_switch
                    check_offline_and_switch(browser, build, a, a2, IDENTITIES, TRIP, ORIGIN,
                                             browser_login, result)
                assert a.evaluate("""async () => {await meZolQA.cloud.logout(meZolQA.services);
                  try { await meZolQA.adapter.fetch(); return false; } catch (e) { return e.message==='account-changed'; }}""")
                result["checks"]["signed_out_session_rejected"] = True
                for page in (b, a2):
                    page.evaluate("async () => await meZolQA.cloud.logout(meZolQA.services)")
            finally:
                browser.close()
    except Exception as exc:
        result["error"] = limited_error(exc)
    finally:
        signal.alarm(0)
        clean_fixtures(app, db, created, result)
        result["finished_at"] = datetime.now(timezone.utc).isoformat()
        save(result)
        firebase_admin.delete_app(app)
    print(json.dumps({k:v for k,v in result.items() if k not in ("test_user_ids","test_run")},ensure_ascii=False))
    return int("error" in result or bool(result["cleanup"]["errors"]))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--run-live", action="store_true", help="Create two disposable QA users on me-zol, run the client checks, and remove the test data.")
    options = cli.parse_args()
    if not options.run_live:
        cli.print_help()
        raise SystemExit(0)
    os.umask(0o077)
    def timeout(signum, frame):
        raise TimeoutError("Firebase sync check timed out")
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(230 if EXTENDED else 160)
    raise SystemExit(main())
