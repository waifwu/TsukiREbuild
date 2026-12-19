#!/usr/bin/env python3
"""make_main_bin.py <exefs/main> [--out data/tsuki/analysis/main.bin]: the game's NSO executable as one flat image (read-only on the input).

A Switch executable (NSO0) holds .text, .rodata and .data, each LZ4-compressed; the flat image is them put at their memory offsets (what
the audit's addresses are: 0x5baf0 is code, 0x351214 a table). It prints the build id and the image's SHA-256 next to the one
decode_save.py expects. A different hash is not an error in itself (the project's own image may have been prepared another way), but the
tools check it, so say so when it differs. Needs nothing outside the standard library. Refuses to overwrite an existing file.
"""
import hashlib
import struct
import sys
from pathlib import Path

EXPECTED = "ac6b01203d0e82e33c38ca9ef2fa0d55f1e55d851919196f9073cdafc41b7951"


def lz4_block(src, size):
    out, i = bytearray(), 0
    while i < len(src):
        t = src[i]; i += 1
        n = t >> 4
        if n == 15:
            while True:
                b = src[i]; i += 1; n += b
                if b != 255:
                    break
        out += src[i:i + n]; i += n
        if i >= len(src):
            break
        off = src[i] | (src[i + 1] << 8); i += 2
        m = t & 15
        if m == 15:
            while True:
                b = src[i]; i += 1; m += b
                if b != 255:
                    break
        m += 4
        if off == 0 or off > len(out):
            raise ValueError("bad LZ4 offset")
        for _ in range(m):
            out.append(out[-off])
    if len(out) != size:
        raise ValueError(f"LZ4 gave {len(out)} bytes, expected {size}")
    return bytes(out)


def flatten(nso):
    if nso[:4] != b"NSO0":
        raise ValueError("not an NSO (no NSO0 magic)")
    flags = struct.unpack_from("<I", nso, 0xC)[0]
    segs = [struct.unpack_from("<3I", nso, o) for o in (0x10, 0x20, 0x30)]       # file offset, memory offset, size
    csz = struct.unpack_from("<3I", nso, 0x60)
    end = max(m + s for _, m, s in segs)
    image = bytearray(end)
    for k, (fo, mo, size) in enumerate(segs):
        raw = nso[fo:fo + (csz[k] if flags >> k & 1 else size)]
        image[mo:mo + size] = lz4_block(raw, size) if flags >> k & 1 else raw
    return bytes(image), nso[0x40:0x60].hex()


if __name__ == "__main__":
    args = sys.argv[1:]
    out = Path(__file__).resolve().parents[2] / "data/tsuki/analysis/main.bin"
    if "--out" in args:
        i = args.index("--out"); out = Path(args[i + 1]); del args[i:i + 2]
    if not args:
        raise SystemExit(__doc__)
    image, build = flatten(Path(args[0]).read_bytes())
    sha = hashlib.sha256(image).hexdigest()
    print("build id", build[:16].upper() + "...", "| image", len(image), "bytes | sha256", sha)
    print("matches the image the tools expect" if sha == EXPECTED else "DIFFERENT from the expected hash (tools will refuse it without --no-check)")
    if out.exists():
        raise SystemExit(f"{out} exists; not overwritten")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(image)
    print("wrote", out)
