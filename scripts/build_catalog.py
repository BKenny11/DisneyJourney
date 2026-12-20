#!/usr/bin/env python3
"""Builds public/catalog.json and the one-time migration seed (seed.sql).

Base catalog = the catalog exported from the original Magic Ledger artifact
(scripts/ledger_export.json) so every existing item keeps its id and check mark.
Everything in EXTRAS is added on top (hotels, cruise ships, water parks, more
international rides, ...). Item types:
  R ride, D dining, S show, H hotel, C cruise ship, X experience/other
"""
import json, re, sys, pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
export = json.load(open(ROOT / "scripts" / "ledger_export.json"))


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def norm(s):
    return re.sub(r"[^a-z0-9]+", "", s.lower())


used_ids = set()


def uniq(base):
    i, cand = 2, base
    while cand in used_ids:
        cand = f"{base}-{i}"
        i += 1
    used_ids.add(cand)
    return cand


# ---------- base catalog (from the artifact) ----------
dests = []
for r in export["cat"]:
    d = {"id": uniq(slug(r["n"])), "name": r["n"], "emoji": r["e"], "parks": []}
    for p in r["ps"]:
        pk = {"id": uniq(slug(r["n"] + "-" + p["n"])), "name": p["n"], "emoji": p["e"],
              "kind": "park", "areas": []}
        for l in p["ls"]:
            a = {"id": uniq(pk["id"] + "--" + slug(l["n"])), "name": l["n"], "items": []}
            for i in l["it"]:
                used_ids.add(i["id"])
                a["items"].append({"id": i["id"], "t": i["t"], "n": i["n"].strip()})
            pk["areas"].append(a)
        d["parks"].append(pk)
    dests.append(d)

# Fix the typo the original had in a custom item name.
for d in dests:
    for pk in d["parks"]:
        for a in pk["areas"]:
            for it in a["items"]:
                it["n"] = it["n"].replace("Chritsmas", "Christmas")


def find_dest(name):
    for d in dests:
        if d["name"] == name:
            return d
    raise KeyError(name)


def ensure_dest(name, emoji):
    for d in dests:
        if d["name"] == name:
            return d
    d = {"id": uniq(slug(name)), "name": name, "emoji": emoji, "parks": []}
    dests.append(d)
    return d


def ensure_park(dest, name, emoji, kind="park"):
    for p in dest["parks"]:
        if p["name"] == name:
            return p
    p = {"id": uniq(slug(dest["name"] + "-" + name)), "name": name, "emoji": emoji,
         "kind": kind, "areas": []}
    dest["parks"].append(p)
    return p


def add(dest_name, park_name, area_name, items, emoji="✨", kind="park", dest_emoji="🏰"):
    d = ensure_dest(dest_name, dest_emoji)
    p = ensure_park(d, park_name, emoji, kind)
    a = next((x for x in p["areas"] if x["name"] == area_name), None)
    if not a:
        a = {"id": uniq(p["id"] + "--" + slug(area_name)), "name": area_name, "items": []}
        p["areas"].append(a)
    existing = {norm(i["n"]) for pk in d["parks"] for ar in pk["areas"] for i in ar["items"]
                if True}
    for raw in items.split("|"):
        t, n = raw.split(":", 1)
        n = n.strip()
        if norm(n) in {norm(i["n"]) for i in a["items"]}:
            continue
        a["items"].append({"id": uniq("x-" + slug(d["name"] + "-" + p["name"] + "-" + t + "-" + n)),
                           "t": t, "n": n})


WDW, DLR, DLP, TDR = ("Walt Disney World", "Disneyland Resort", "Disneyland Paris", "Tokyo Disney Resort")
SHHK = "Shanghai & Hong Kong"

sys.path.insert(0, str(ROOT / "scripts"))
from extras import EXTRAS
for dest_name, park_name, area_name, items, park_emoji, kind, dest_emoji in EXTRAS:
    add(dest_name, park_name, area_name, items, park_emoji, kind, dest_emoji)

# Remove the odd placeholder 'Hotel Hightower Lounge' style duplicates, and
# drop empty areas / empty parks.
for d in dests:
    for pk in d["parks"]:
        pk["areas"] = [a for a in pk["areas"] if a["items"]]
    d["parks"] = [p for p in d["parks"] if p["areas"]]

# ---------- order parks inside a resort: parks first, stays/cruise later ----------
rank = {"park": 0, "stays": 2, "cruise": 1}
for d in dests:
    d["parks"].sort(key=lambda p: rank.get(p["kind"], 0))

# ---------- validate ----------
seen = set()
for d in dests:
    for pk in d["parks"]:
        for a in pk["areas"]:
            for it in a["items"]:
                assert it["id"] not in seen, it
                seen.add(it["id"])

out = ROOT / "public" / "catalog.json"
out.write_text(json.dumps({"version": 3, "destinations": dests}, ensure_ascii=False, separators=(",", ":")))
print("catalog items:", len(seen))

# ---------- migration seed (the user's check marks / ratings) ----------
def q(s):
    return "'" + str(s).replace("'", "''") + "'"

rows = []
done = export["done"]
rate = export.get("rate", {})
for iid in done:
    if iid not in seen:
        continue
    again = rate.get(iid)
    rows.append(f"INSERT INTO entries (item_id, done, again) VALUES ({q(iid)}, 1, {q(again) if again else 'NULL'}) "
                f"ON CONFLICT(item_id) DO UPDATE SET done=1, again=excluded.again;")
for iid, again in rate.items():
    if iid in seen and iid not in done:
        rows.append(f"INSERT OR IGNORE INTO entries (item_id, done, again) VALUES ({q(iid)}, 0, {q(again)});")
hidden = [i for i in export.get("del", {}) if i in seen]
for iid in hidden:
    rows.append(f"INSERT OR IGNORE INTO hidden (item_id) VALUES ({q(iid)});")
(ROOT / "seed.sql").write_text("\n".join(rows) + "\n")
print("seed rows:", len(rows), "orphaned check marks dropped:", [k for k in done if k not in seen])
