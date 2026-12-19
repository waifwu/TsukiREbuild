#!/usr/bin/env python3
"""dump_build.py [--image data/tsuki/analysis/main.bin] [--byte-at 0x354eae] [--bit-at 0x354e3e] [--bit-n 41]: tables.json and build_dump.txt for a build.

tables.json holds this build's variable tables, read where its restore code reads them (found by find_native.py in the 94A8CBEE build:
bytes at 0x354eae, 300 entries up to a negative one; bits at 0x354e3e, 41 entries, entry 0 being the constant 998). decode_slot.py --tables uses it.
The three defaults are that build's. Another build has its own: find_native.py shows the restore code, whose adrp / add before `cmp x8, #0x12c` (bytes) and
`cmp x8, #0x29` (bits) give them (web-dev/audit/native-slot-import.md, "Adding a build"). build_native_tables.py then makes a profile of tables.json.
build_dump.txt is the disassembly of the record writer and restore code of that build (pip install capstone). The image is only read.
"""
import json
import struct
import sys
from pathlib import Path

args = sys.argv[1:]
path = Path("data/tsuki/analysis/main.bin")
if "--image" in args:
    i = args.index("--image"); path = Path(args[i + 1]); del args[i:i + 2]
img = path.read_bytes()
def opt(name, default):
    if name in args:
        i = args.index(name); v = int(args[i + 1], 0); del args[i:i + 2]; return v
    return default


BYTE_AT, BIT_AT, BIT_N = opt("--byte-at", 0x354EAE), opt("--bit-at", 0x354E3E), opt("--bit-n", 41)
byte_vars = []
for k in range(300):
    v = struct.unpack_from("<h", img, BYTE_AT + 2 * k)[0]
    if v < 0:
        break
    byte_vars.append(v)
bit_vars = [998] + list(struct.unpack_from(f"<{BIT_N - 1}h", img, BIT_AT + 2))
raw0 = struct.unpack_from("<h", img, BIT_AT)[0]
Path("tables.json").write_text(json.dumps({"byte": byte_vars, "bit": bit_vars, "bit_entry0_in_image": raw0}))
print(f"tables.json: {len(byte_vars)} byte entries, {len(bit_vars)} bit entries (bit table entry 0 in the image: {raw0})")
try:
    import capstone
except ImportError:
    raise SystemExit("pip install capstone for build_dump.txt")
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM)
out = []
for lo, hi in ((0x53900, 0x53C00), (0x5A800, 0x5B000), (0x5B6C0, 0x5D100)):
    out.append(f"\n; ===== {lo:#x}-{hi:#x}")
    out += [f"{i.address:#x}: {i.mnemonic} {i.op_str}" for i in md.disasm(img[lo:hi], lo)]
Path("build_dump.txt").write_text("\n".join(out) + "\n")
print("build_dump.txt", len(out), "lines")
