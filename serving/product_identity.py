"""Commercial facts for MeZol's shadow aliases. Never generate a v1 product ID."""
from decimal import Decimal
from hashlib import sha256
import json
import re

from serving import model


UNKNOWN = {"", "unknown", "לא ידוע", "לא ידועה", "לא צוין", "ללא מידע"}
REGULATED = re.compile(r"(?:(?:ה?פריט|ה?מוצר|ה?מחיר) )?בפיקוח(?: מחירים)?")
COMPANY = re.compile(r'\s+בע["״]?מ\.?$')
MULTIPLE = re.compile(r"\d\s*(?:[x×*]|איקס)\s*\d|מארז|שישיי?ה|רביעיי?ה|שלישיי?ה|זוגייה", re.I)
PERCENT = re.compile(r"(?<!\d)([0-9]{1,3}(?:[.,][0-9]+)?)\s*%")
PRINTED_SIZE = re.compile(r"""(?<![\d.,])([0-9]+(?:[.,][0-9]+)?)\s*([a-zא-ת"׳״']+)(?=[\s),;.]|$)""", re.I)
UNIT_ALIASES = {"ליטרים": "ליטר", "גרמים": "גרם", "יחי": "יחידה"}


def text(value):
    normalized = model.identity_text(value) if isinstance(value, str) else ""
    return None if normalized in UNKNOWN or REGULATED.fullmatch(normalized) else normalized


def manufacturer(value):
    name = text(value)
    return COMPANY.sub("", name) if name else None


def positive(value):
    # Keep numeric source precision. Reject exponents, booleans and partial parses.
    if not re.fullmatch(r"[0-9]{1,9}(?:\.[0-9]{1,12})?", str(value)):
        return None
    return model.number(value)


def package_size(product):
    amount = positive(product.get("quantity"))
    unit = product.get("quantity_unit")
    if amount is None or not isinstance(unit, str):
        return None
    key = re.sub(r"""["׳״']""", "", model.identity_text(unit))
    base = model.UNITS.get(UNIT_ALIASES.get(key, key))
    if base is None:
        return None
    name, factor = base
    size = amount * Decimal(factor) * (1 if name == "unit" else 1000)
    if name == "unit" and size % 1:
        return None
    return {"quantity": model.decimal_string(size), "unit": {"kg": "g", "l": "ml", "unit": "piece"}[name]}


def pack_count(product):
    count = positive(product.get("quantity_in_package"))
    if count is None or count % 1 or product.get("quantity_in_package_raw"):
        return None
    return int(count)


def commercial_gtin(product, offer):
    # A local SKU is never evidence of a global code. The v1 offer must be a
    # commercial item and the GTIN must be declared independently in metadata.
    code = model.barcode(product.get("gtin"))
    if (not code or product.get("weighted") is not False or offer.get("item_type") != "1"
            or model.barcode(offer.get("retailer_item_code")) not in (None, code)
            or code.startswith(("2", "02", "002", "0002", "0000002", "00000002"))):
        return None
    return code


def variants(product):
    # Names cannot prove identity. Explicitly different percentages can veto it.
    percentages = PERCENT.findall(product.get("name") or "")
    return {
        "manufacturer": manufacturer(product.get("manufacturer")),
        "brand": text(product.get("brand")),
        "variant": text(product.get("variant")),
        "family_id": text(product.get("family_id")),
        "attributes": product.get("attributes") or None,
        "percentages": sorted({model.decimal_string(Decimal(p.replace(",", "."))) for p in percentages}) or None,
    }


def title_conflict(name, size):
    printed = (package_size({"quantity": q.replace(",", "."), "quantity_unit": u})
               for q, u in PRINTED_SIZE.findall(name))
    return size is not None and any(p and p != size for p in printed)


def compatible(left, right, *, posting=False):
    """Check duplicate v1 IDs, allowing compact postings with fewer fields."""
    if left == right:
        return True
    if posting and any("identity_confidence" not in row and "quantity" not in row for row in (left, right)):
        # Compact postings contain only (id, gtin) or (id, name, manufacturer).
        # Full records are checked separately during hydration.
        return all(left[key] == right[key] for key in left.keys() & right.keys() if key != "listed_regions")
    fields = ("id", "gtin", "local_code", "retailer_gln", "retailer", "store_id",
              "identity_confidence", "quantity_in_package_raw")
    if left.get("weighted") is not right.get("weighted") or any(left.get(k) != right.get(k) for k in fields):
        return False
    size = package_size(left)
    if size != package_size(right) or pack_count(left) != pack_count(right):
        return False
    if size is None and any(left.get(k) != right.get(k) for k in ("quantity", "quantity_unit")):
        return False
    if pack_count(left) == 1:
        for record in (left, right):
            name = record.get("name") or ""
            if MULTIPLE.search(name) or title_conflict(name, size):
                return False
    if pack_count(left) == 1:
        a, b = map(description_evidence, (left, right))
        if (a[0] and b[0] and a[0] != b[0]) or a[1] != b[1]:
            return False
    return variants(left) == variants(right)


def digest(parts):
    return sha256(json.dumps(parts, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def identity_facts(product, offer):
    gtin = commercial_gtin(product, offer)
    size = package_size(product)
    count = pack_count(product)
    # Quantity in v1 is ambiguous for a multipack. Neither multiply by the
    # count nor treat it as total commercial net content.
    name = product.get("name") or ""
    single = product.get("weighted") is False and count == 1 and not MULTIPLE.search(name)
    # A missing count cannot erase a contradictory printed size. Keep
    # multipacks separate because their printed amount may be per item.
    contradiction = (count in (None, 1) and not MULTIPLE.search(name) and title_conflict(name, size))
    net = size if single and not contradiction else None
    if not gtin:
        reason = "scoped"
    elif not size:
        reason = "unknown_size"
    elif contradiction:
        reason = "conflict"
    elif not count:
        reason = "unknown_count"
    elif not net:
        reason = "ambiguous_package"
    elif product.get("identity_confidence") != "gtin_package_reported" or not text(name):
        reason = "needs_verification"
    else:
        reason = "matched"
    return {
        "gtin": gtin, "package_size": size, "pack_count": count, "net_content": net,
        "weighted": product.get("weighted"), **variants(product),
        "decision": reason,
        # Review candidates can span missing pack evidence, never price joins.
        "review_key": digest([gtin, size]) if gtin and size else None,
    }


def witness_description(product, sku, facts):
    """Candidate key only. A title never establishes a pack count."""
    size = facts["package_size"]
    maker = facts["manufacturer"]
    title = text(product.get("name"))
    if (not title or not maker or not any(c.isalpha() for c in maker)
            or not size or size["unit"] not in ("g", "ml")
            or not facts["gtin"] or model.barcode(sku) != facts["gtin"]
            or MULTIPLE.search(title) or title_conflict(title, size)
            or text(product.get("quantity_in_package_raw")) is not None
            or product.get("quantity_in_package") not in (None, "") and facts["pack_count"] != 1):
        return None
    # Strip only a final quantity proven equal to the structured field.
    for match in PRINTED_SIZE.finditer(title):
        if match.end() == len(title) and package_size({
                "quantity": match[1].replace(",", "."), "quantity_unit": match[2]}) == size:
            title = title[:match.start()]
    tokens = model.tokens(title)
    if sum(any(c.isalpha() for c in token) for token in tokens) < 2:
        return None
    return digest([tokens, maker, size, facts["brand"], facts["family_id"],
                   facts["percentages"], facts["variant"], facts["attributes"]])


def description_evidence(product):
    """Veto contradictions only. No inference of absence, dietary safety or equivalence."""
    name = text(product.get("name")) or ""
    tokens = name.split()
    families = {"חלב", "חמאה", "גבינה", "יוגורט", "לחם", "אורז", "מלח", "שמן",
                "קפה", "סוכר", "תה", "שמנת", "שוקולד", "קמח", "פסטה", "מיץ"}
    head = tokens[0] if tokens and tokens[0] in families else None
    restrictions = sorted(set(re.findall(
        r"(?:^|\s)((?:ללא|נטול|בלי) (?:לקטוז|גלוטן|סוכר)|פרווה|חלבי|טבעוני)(?=\s|$)", name)))
    return head, restrictions
