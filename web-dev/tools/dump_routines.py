#!/usr/bin/env python3
"""dump_routines.py [--root <port root>]: the native routines that write and read a history record, as one text file (routines.txt).

    pip install capstone
    python3 web-dev/tools/dump_routines.py

Reads data/tsuki/analysis/main.bin (the image decode_save.py reads; addresses are offsets into it) and disassembles AArch64
from the function map's (address, size) rows. Writes nothing but routines.txt next to where it is run; the image is only read.
"""
import hashlib
import struct
import sys
from pathlib import Path

try:
    import capstone
except ImportError:
    raise SystemExit("pip install capstone")

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import decode_save as ds

ROUTINES = [  # address, size, what (web-dev/audit/function-map.csv)
    (0x5A910, 1696, "history snapshot writer"),
    (0x527F0, 112, "checkpoint copy"),
    (0x5BAF0, 6320, "history restore"),
    (0x5B240, 496, "colour states reset"),
    (0x5B430, 816, "colour states copy"),
    (0x5B760, 912, "page rebuild for restore"),
    (0x5D7E0, 368, "audio restore"),
    (0x328F0, 64, "reset layer tweens"),
    (0x82330, 960, "load / new-game reset"),
]
args = sys.argv[1:]
root = HERE.parents[1]
if "--root" in args:
    i = args.index("--root"); root = Path(args[i + 1])
path = root / "data/tsuki/analysis/main.bin"
image = path.read_bytes()
if hashlib.sha256(image).hexdigest() != ds.IMAGE_SHA256:
    if "--no-check" not in args:
        raise SystemExit("main.bin is not the image these offsets were read from (--no-check to go on anyway)")
    print("WARNING: image hash differs; addresses may be off. The first routine should start with a stack setup (sub sp / stp).")
md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM)
md.detail = False
lines = []
for addr, size, what in ROUTINES:
    lines.append(f"\n; ===== {addr:#x} ({size} bytes): {what}")
    for ins in md.disasm(image[addr:addr + size], addr):
        word = struct.unpack_from("<I", image, ins.address)[0]
        lines.append(f"{ins.address:#x}: {word:08x}  {ins.mnemonic} {ins.op_str}")
Path("routines.txt").write_text("\n".join(lines) + "\n")
print("routines.txt", len(lines), "lines")
