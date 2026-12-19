#!/usr/bin/env python3
"""slot_bundle.py <savedata000> <slot> [--root <port root>]: one small zip (a few hundred KB) for working on one native slot's import.

Holds: the slot decoded (decode_slot.py; with the variable tables when data/tsuki/analysis/main.bin is under --root), scripts/index.json,
and the script file(s) that contain the slot's scene (an RTST op with that number). No save bytes, no pictures, no sound.
"""
import json
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import decode_save as ds
import decode_slot as dsl

args = sys.argv[1:]
root = HERE.parents[1]
if "--root" in args:
    i = args.index("--root"); root = Path(args[i + 1]); del args[i:i + 2]
save_path, slot = Path(args[0]), int(args[1])
save = save_path.read_bytes()
tables = None
try:
    tables = ds.image_tables(root)
except (OSError, SystemExit) as e:
    print("variable tables skipped:", e)
dec = dsl.decode_slot(save, slot, tables)
scene = str(dec["scene_F110"])
scripts = root / "web/assets/scripts"
hits = []
for f in sorted(scripts.glob("[0-9]*.json"), key=lambda p: int(p.stem)):
    data = json.loads(f.read_text(encoding="utf-8"))
    at = [k for k, op in enumerate(data["ops"]) if op and op[0] == "RTST" and len(op) > 1 and str(op[1]) == scene]
    if at:
        hits.append((f, at, len(data["ops"])))
out = Path(f"slot{slot}-bundle.zip")
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr(f"slot{slot}.json", json.dumps(dec, indent=1))
    z.write(scripts / "index.json", "scripts/index.json")
    for f, at, n in hits[:3]:
        z.write(f, f"scripts/{f.name}")
    z.writestr("hits.json", json.dumps([{"file": f.name, "rtst_op_index": at, "ops": n} for f, at, n in hits]))
print(f"wrote {out} ({out.stat().st_size // 1024} KB); scene {scene} found in {[f.name for f, _, _ in hits]}")
