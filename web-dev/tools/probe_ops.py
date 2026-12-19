#!/usr/bin/env python3
"""probe_ops.py [--image data/tsuki/analysis/main.bin]: where the engine keeps the script command names (STCH, SNX3, ...) in this build.

Writes probe_ops.txt: for each of a few names, every occurrence of its bytes (no terminator needed, also lower case and UTF-16) with the 96 bytes
around it as text, and how many of the other command names sit within 256 bytes of it (a name table shows up as many). Also, how often the name's
four letters appear packed in a 32-bit constant of the code (movz/movk pairs). A few KB. The image is only read.
"""
import struct
import sys
from pathlib import Path

args = sys.argv[1:]
path = Path("data/tsuki/analysis/main.bin")
if "--image" in args:
    i = args.index("--image"); path = Path(args[i + 1])
img = path.read_bytes()
NAMES = [b"STCH", b"SNX3", b"STZ4", b"STCC", b"STCP", b"WKST", b"FADS", b"MSAD", b"BGMP", b"SEPL", b"PGST", b"ATSV"]
out = [f"image {len(img)} bytes"]


def occurrences(pat, limit=6):
    at, r = img.find(pat), []
    while at >= 0 and len(r) < limit:
        r.append(at); at = img.find(pat, at + 1)
    return r


for name in NAMES[:3]:
    for label, pat in (("ascii", name), ("lower", name.lower()), ("utf16", name.decode().encode("utf-16-le"))):
        hits = occurrences(pat)
        out.append(f"\n=== {name.decode()} {label}: {len(hits)} shown")
        for s in hits:
            near = sum(1 for n in NAMES if img.find(n, max(0, s - 256), s + 256) >= 0)
            ctx = img[max(0, s - 32):s + 64]
            out.append(f"  at {s:#x} (other names within 256 bytes: {near}): " + "".join(chr(b) if 32 <= b < 127 else "." for b in ctx))
# packed in code: movz w, #lo16 ; movk w, #hi16, lsl 16 for the 32-bit value of the four letters
for name in NAMES[:3]:
    for label, val in (("LE", struct.unpack("<I", name)[0]), ("BE", struct.unpack(">I", name)[0])):
        lo, hi = val & 0xFFFF, val >> 16
        n = 0
        for a in range(0, len(img) - 7, 4):
            w1, w2 = struct.unpack_from("<II", img, a)
            if (w1 & 0x7F800000) == 0x52800000 and ((w1 >> 5) & 0xFFFF) == lo and (w2 & 0x7F800000) == 0x72800000 and ((w2 >> 5) & 0xFFFF) == hi and (w2 >> 21) & 3 == 1:
                n += 1
        out.append(f"{name.decode()} packed {label} in code: {n} sites")
Path("probe_ops.txt").write_text("\n".join(out) + "\n")
print("probe_ops.txt", len(out), "lines")
