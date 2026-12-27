#!/usr/bin/env python3
"""find_native.py [--image data/tsuki/analysis/main.bin]: where the history-record code and the variable tables are in THIS build of the game.

The audit's addresses were read from one build (SHA-256 ac6b0120...); another release has the same code at other addresses. This finds it by what it
holds, and writes native_find.txt: (1) the two variable tables, found by their known contents (F23-F33, F50-F53, F75-F81, F100, F101, F199... for the
bytes; F54-F74 ... for the bits), (2) every `mov w/x, #imm` of the record's sizes and offsets (0x3aa8 snapshot, 0x7140 record, 0x3402 fixed list,
0x3482 / 0x3489 bit and byte lists, 0x3ab0 history), (3) the disassembly around the first of them (needs capstone: pip install capstone).
The image is only read.
"""
import struct
import sys
from pathlib import Path

args = sys.argv[1:]
path = Path("data/tsuki/analysis/main.bin")
if "--image" in args:
    i = args.index("--image"); path = Path(args[i + 1])
img = path.read_bytes()
out = [f"image {path} {len(img)} bytes"]

def s16s(a, n):
    return list(struct.unpack_from(f"<{n}h", img, a))

# (1) the tables, by contents
def find(seq):
    pat = struct.pack(f"<{len(seq)}h", *seq)
    hits, at = [], img.find(pat)
    while at >= 0:
        hits.append(at); at = img.find(pat, at + 1)
    return hits
byte_head = list(range(23, 34)) + [50, 51, 52, 53] + list(range(75, 82)) + [100, 101]
bit_head = list(range(54, 75))
for name, head, n in (("byte table (300 entries, then a negative)", byte_head, 310), ("bit table (42 entries)", bit_head, 50)):
    hits = find(head)
    out.append(f"\n[{name}] head found at {[hex(h) for h in hits]}")
    for h in hits[:3]:
        out.append(f"  {h:#x}: {s16s(h, min(n, (len(img) - h) // 2))}")

# (2) immediates (MOVZ, 32 and 64 bit, shift 0)
KEYS = {0x3AA8: "snapshot size", 0x7140: "record size", 0x3402: "fixed list", 0x3482: "bit list", 0x3489: "byte list", 0x3AB0: "history", 0x7200: "stride", 0x3F2: "used mark"}
sites = []
for a in range(0, len(img) - 3, 4):
    w = struct.unpack_from("<I", img, a)[0]
    if (w & 0x7F800000) == 0x52800000:      # movz w/x, #imm16 (hw 0 when bits 21-22 are 0)
        if (w >> 21) & 3:
            continue
        imm = (w >> 5) & 0xFFFF
        if imm in KEYS:
            sites.append((a, imm, w & 31))
out.append(f"\n[immediates] {len(sites)} sites; per value: " + ", ".join(f"{KEYS[k]} {hex(k)}: {sum(1 for s in sites if s[1] == k)}" for k in KEYS))
rare = [s for s in sites if s[1] in (0x3AA8, 0x3402, 0x3482, 0x3489, 0x3AB0)]
for a, imm, rd in rare[:80]:
    out.append(f"  {a:#x}: mov r{rd}, #{imm:#x} ({KEYS[imm]})")

# (3) disassembly around those
try:
    import capstone
    md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM)
    spans = []
    for a, _, _ in rare[:80]:
        lo, hi = max(0, a - 0x60), a + 0xA0
        if spans and lo <= spans[-1][1]:
            spans[-1][1] = hi
        else:
            spans.append([lo, hi])
    out.append(f"\n[disassembly around the sites: {len(spans)} windows]")
    for lo, hi in spans[:60]:
        out.append(f"\n; --- {lo:#x}-{hi:#x}")
        for ins in md.disasm(img[lo:hi], lo):
            out.append(f"{ins.address:#x}: {ins.mnemonic} {ins.op_str}")
except ImportError:
    out.append("\n(capstone is not installed: no disassembly)")
Path("native_find.txt").write_text("\n".join(out) + "\n")
print("native_find.txt", len(out), "lines;", len(sites), "immediate sites")
