#!/usr/bin/env python3
"""slot_positions.py <savedata000> [--root <port root>]: positions.csv, one row per used record.

For each used record: its scene (F110), the script(s) holding that scene's RTST, and where the record's two native script positions fall
in the script re-written as the text the game reads (`_NAME(args);`, the Z commands' lengths put back from zl / zm). Prints nothing
but the file's name. Reads the save and web/assets/scripts only.
"""
import csv
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import decode_slot as dsl

args = sys.argv[1:]
root = HERE.parents[1]
if "--root" in args:
    i = args.index("--root"); root = Path(args[i + 1]); del args[i:i + 2]
save = Path(args[0]).read_bytes()
scripts = root / "web/assets/scripts"
cache, by_scene = {}, {}


def layout(i):
    if i in cache:
        return cache[i]
    s = json.loads((scripts / f"{i}.json").read_text(encoding="utf-8"))
    ops, zl, zm = s["ops"], s.get("zl", {}), s.get("zm", {})
    off, zs, os_, ends = 0, [], [], []
    for k, o in enumerate(ops):
        zs.append(off)
        for _zc, lab in zl.get(str(k), []):
            off += 1 + 7 + 1 + len(lab) + 2
        os_.append(off)
        args = ",".join(map(str, o[1:]))
        # a ZM command IS the message (build_core.parse: ZMxxxxx(args) -> ["MSG", args]): 2 + 5 hex digits for its name, not "MSG"
        off += len("_%s(%s);" % ("ZM00000" if str(k) in zm else o[0], args))
        ends.append(off)
    cache[i] = (ops, zs, os_, ends)
    return cache[i]


for f in scripts.glob("[0-9]*.json"):
    n = int(f.stem)
    for k, o in enumerate(json.loads(f.read_text(encoding="utf-8"))["ops"]):
        if o and o[0] == "RTST" and len(o) > 1:
            by_scene.setdefault(str(o[1]), []).append((n, k))


def where(i, pos):
    ops, zs, os_, ends = layout(i)
    k = max((j for j, p in enumerate(zs) if p <= pos), default=0)
    return k, ops[k][0], pos - zs[k], pos - os_[k], pos - ends[k]


rows = []
for n in range(140):
    d = dsl.decode_slot(save, n)
    if not d["used"]:
        continue
    sn = d["snapshot"]
    for (script, rtst) in by_scene.get(str(d["scene_F110"]), [(None, None)]):
        r = {"slot": n, "kind": d["kind"], "date": d["date"]["iso"], "scene": d["scene_F110"], "u16a": sn["first_u16"][0], "u16b": sn["first_u16"][1],
             "script": script, "rtst_op": rtst, "posA": sn["script_pos_a"], "posB": sn["script_pos_b"], "hdr": d["header_words"]}
        if script is not None:
            for tag, pos in (("A", sn["script_pos_a"]), ("B", sn["script_pos_b"])):
                k, name, from_z, from_op, from_end = where(script, pos)
                r.update({f"op{tag}": k, f"name{tag}": name, f"fromZ{tag}": from_z, f"fromOp{tag}": from_op, f"fromEnd{tag}": from_end})
            ops, zs, os_, ends = layout(script)
            cur = next((k for k, e in enumerate(ends) if e == sn["script_pos_b"]), None)
            r["curOp"] = cur
            r["curName"] = ops[cur][0] if cur is not None else ""
            r["curOk"] = cur is not None and sn["script_pos_a"] + 1 in (os_[cur], zs[cur])
        rows.append(r)
keys = []
for r in rows:
    for k in r:
        if k not in keys:
            keys.append(k)
with open("positions.csv", "w", newline="") as fh:
    w = csv.DictWriter(fh, keys); w.writeheader(); w.writerows(rows)
ok_rows = [r for r in rows if r.get("curOp") is not None and r["curOk"]]
print("positions.csv", len(rows), "rows; the rule (current op ends at posB, starts at posA + 1) holds for", len(ok_rows), "of", sum(1 for r in rows if r.get("script") is not None))
