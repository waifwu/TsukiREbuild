#!/usr/bin/env python3
"""decode_slot.py - read ONE record of the original game's savedata000 and print what is in it. Read-only prototype.

    python3 web-dev/tools/decode_slot.py <savedata000>                 list every used record (one line each)
    python3 web-dev/tools/decode_slot.py <savedata000> --slot N        decode record N as JSON
    ... --tables tables.json  the variable tables of the build you play (dump_build.py), instead of --root
    ... --root <port root>   also decode the 300 byte-variables and 42 bit-variables (needs data/tsuki/analysis/main.bin,
                             the same image decode_save.py reads); without it only the fixed list is given

Layout (see web-dev/audit/ui-save-findings.md and web/app/js/gamesave.js):
  record n at 0x1800 + 0x7200 n, 0x7140 bytes used
    +0x0000  u16 0x3f2 = used (0x3ed = initialised but empty, 0 = free: the port carries its own saves there)
    +0x0002  u16, +0x0004 u16: flags, meaning not yet traced (+4 is 0 in slots 106 and 139 of the sample file, 1 elsewhere)
    +0x0008  the snapshot, 0x3aa8 bytes (0x527f0), restored by 0x5baf0:
               snap +0x00 u16 x2   not yet traced (slot 82: 0x015e 0x0260)
               snap +0x08 u32      script position (text offset), the record's own          ] audit: "record +8, or +0x10 for a rewound
               snap +0x10 u32      script position of the message being rewound             ]  message" (+8 of the snapshot, i.e. record +0x10)
               snap +0x3402        fixed variable list, 38 x s16 (F110 = current scene at +0x48 of the list)
               snap +0x3482        42 variable bits, +0x3489: 300 variable bytes (tables 0x3511a4 / 0x351214 in main.bin)
    +0x3ab0  history ring data (the backlog), not decoded here
    +0x7134  4 bytes, not yet traced (ASCII-looking in the sample)
    +0x7138  save date: u16 year, month, day, hour, minute, second, pad
Nothing here writes anything; the file is opened for reading only.
"""
import json
import struct
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import decode_save as ds  # noqa: E402  (layout constants and the variable tables are shared with it)

DATE = 0x7138
EMPTY_MARK = 0x3ED


def u16(b, o):
    return struct.unpack_from("<H", b, o)[0]


def u32(b, o):
    return struct.unpack_from("<I", b, o)[0]


def record_bytes(save, n):
    base = ds.RECORDS + n * ds.RECORD_STRIDE
    return save[base:base + ds.RECORD_SIZE]


def read_date(rec):
    y, mo, d, h, mi, s, pad = struct.unpack_from("<HBBBBBB", rec, DATE)
    ok = 2000 <= y <= 2100 and 1 <= mo <= 12 and 1 <= d <= 31 and h < 24 and mi < 60 and s < 60
    return {"iso": f"{y:04d}-{mo:02d}-{d:02d} {h:02d}:{mi:02d}:{s:02d}", "valid": ok, "pad": pad}


def started(save, scene):
    """The system data's 'scene started' bit (G110 + n/16, bit n%16): independent of the record."""
    return bool(u16(save, ds.G_BLOCK + 2 * (110 + (scene >> 4))) & (1 << (scene & 15)))


def decode_slot(save, n, tables=None):
    if len(save) != ds.SAVE_SIZE:
        raise SystemExit(f"not a save of this build ({len(save)} bytes, expected {ds.SAVE_SIZE})")
    if not 0 <= n < 140:
        raise SystemExit("slot must be 0-139")
    rec = record_bytes(save, n)
    mark = u16(rec, 0)
    out = {"slot": n, "marker": hex(mark), "used": mark == ds.RECORD_USED}
    if mark != ds.RECORD_USED:
        out["note"] = "empty" if mark == EMPTY_MARK else "free" if mark == 0 else "unknown marker"
        return out
    snap = rec[ds.SNAPSHOT:ds.SNAPSHOT + 0x3AA8]
    fixed = {f"F{v}": struct.unpack_from("<h", snap, ds.FIXED + 2 * k)[0] for k, v in enumerate(ds.FIXED_VARS)}
    scene = fixed["F110"]
    out.update({
        "kind": "manual" if n < 100 else "auto" if n < 139 else "quick",
        "date": read_date(rec),
        "header_words": [u16(rec, 2), u16(rec, 4)],
        "tail_ascii_candidate": rec[0x7134:0x7138].hex(),
        "snapshot": {
            "first_u16": [u16(snap, 0), u16(snap, 2)],
            "script_pos_a": u32(snap, 8),
            "script_pos_b": u32(snap, 0x10),
        },
        "scene_F110": scene,
        "fixed": fixed,
        "checks": {
            "scene_in_range": 0 < scene < ds.SCENES,
            "scene_started_in_system_data": started(save, scene) if 0 < scene < ds.SCENES else None,
            "date_valid": out_date_ok(rec),
            "script_pos_b_after_a": u32(snap, 0x10) >= u32(snap, 8),
        },
    })
    if tables:
        byte_vars, bit_vars = tables
        f = ds.record_vars(save, n, byte_vars, bit_vars)
        out["table_vars_nonzero"] = {f"F{k}": v for k, v in sorted(f.items()) if v}
        out["path_scenes"] = [k for k in range(1, ds.SCENES) if f.get(201 + (k >> 3), 0) & (1 << (k & 7))]
    else:
        out["table_vars"] = "not decoded: needs --root with data/tsuki/analysis/main.bin"
    return out


def out_date_ok(rec):
    return read_date(rec)["valid"]


def main(argv):
    args = list(argv)
    slot, root = None, HERE.parents[1]
    if "--slot" in args:
        i = args.index("--slot"); slot = int(args[i + 1]); del args[i:i + 2]
    tables = None
    if "--tables" in args:      # tables.json from dump_build.py: another build of the game has its own variable tables
        i = args.index("--tables"); t = json.loads(Path(args[i + 1]).read_text()); tables = (t["byte"], t["bit"]); del args[i:i + 2]
    if "--root" in args:
        i = args.index("--root"); tables = ds.image_tables(Path(args[i + 1])); del args[i:i + 2]
    if not args:
        raise SystemExit(__doc__)
    save = Path(args[0]).read_bytes()          # read-only
    if slot is not None:
        print(json.dumps(decode_slot(save, slot, tables), indent=1))
        return
    for n in range(140):
        d = decode_slot(save, n)
        if d["used"]:
            c = d["checks"]
            print(f"{n:3d} {d['kind']:6s} {d['date']['iso']}  F110={d['scene_F110']:4d}  posA={d['snapshot']['script_pos_a']:6d} "
                  f"posB={d['snapshot']['script_pos_b']:6d}  started={c['scene_started_in_system_data']}")


if __name__ == "__main__":
    main(sys.argv[1:])
