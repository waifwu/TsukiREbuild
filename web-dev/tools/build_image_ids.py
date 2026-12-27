#!/usr/bin/env python3
"""build_image_ids.py [--image data/tsuki/analysis/main.bin]: web/assets/image_ids.json, the native image id of each picture name.

A native layer record stores its picture as an id (a number), not a name. The id is the index into the game's image name table: the pointer at
0xae0888 -> a table of 32-byte, null-terminated names, indexed 0..N-1 (the first 7 are the solid colours BLACK..YELLOW, then IMG0000 = 7, and so
on). The table ends at the first all-zero entry. This writes { name: id } for every entry; the port's own image set (web/assets/images.json) is a
subset of it. The image is only read, after its sha-256 is checked (the verified F4B3318D build, ac6b0120...) and its MOD0 relocations applied.
"""
import hashlib
import json
import struct
import sys
from pathlib import Path

IMAGE_SHA256 = "ac6b01203d0e82e33c38ca9ef2fa0d55f1e55d851919196f9073cdafc41b7951"
NAMES_SLOT = 0xAE0888
NAME_BYTES = 32

args = sys.argv[1:]
path = Path("data/tsuki/analysis/main.bin")
if "--image" in args:
    i = args.index("--image"); path = Path(args[i + 1])
img = bytearray(path.read_bytes())
if hashlib.sha256(img).hexdigest() != IMAGE_SHA256:
    raise SystemExit(f"{path}: unsupported executable image (sha-256 differs from the verified build)")

# Apply MOD0 RELA relocations (R_AARCH64_RELATIVE), so data pointers are followed (native_flowchart.py _image).
mod0 = struct.unpack_from("<I", img, 4)[0]
if img[mod0:mod0 + 4] != b"MOD0":
    raise SystemExit(f"{path}: MOD0 header missing")
dynamic = mod0 + struct.unpack_from("<i", img, mod0 + 4)[0]
tags = {}
while True:
    tag, value = struct.unpack_from("<qQ", img, dynamic); dynamic += 16
    if tag == 0:
        break
    tags.setdefault(tag, value)
for at in range(tags[7], tags[7] + tags[8], tags.get(9, 24)):
    target, info, addend = struct.unpack_from("<QQq", img, at)
    if info & 0xFFFFFFFF == 1027 and target + 8 <= len(img):
        struct.pack_into("<Q", img, target, addend & 0xFFFFFFFFFFFFFFFF)

base = struct.unpack_from("<Q", img, NAMES_SLOT)[0]
ids, seen = {}, set()
for i in range(0x100000):
    off = base + NAME_BYTES * i
    if off + NAME_BYTES > len(img):
        break
    chunk = img[off:off + NAME_BYTES]
    if chunk == b"\0" * NAME_BYTES:
        break
    z = chunk.find(b"\0")
    name = (chunk[:z] if z >= 0 else chunk).decode("latin-1")
    if not name:
        continue
    if name in seen:
        raise SystemExit(f"duplicate image name {name!r} at id {i}")
    seen.add(name)
    ids[name] = i

out = Path(__file__).resolve().parents[2] / "web/assets/image_ids.json"
out.write_text(json.dumps(ids) + "\n")
print(f"image_ids.json: {len(ids)} names; BLACK={ids.get('BLACK')}, YELLOW={ids.get('YELLOW')}, IMG0000={ids.get('IMG0000')}, IMG5029={ids.get('IMG5029')}")
