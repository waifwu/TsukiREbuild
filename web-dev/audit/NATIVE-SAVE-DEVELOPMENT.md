# Native Switch / Eden save compatibility — development guide

This document explains the native-save compatibility layer added to TsukiREbuild: how it works, what each file does,
how to run the tests and tools, and how to maintain it for future game builds. It is written for developers who have
not followed the original investigation and may be unfamiliar with the native save format.

The companion reference for the slot importer is `native-slot-import.md`; the build profiles live in
`native-profiles.json`.

---

## A. Overview

TsukiREbuild normally keeps the player's progress as **recomp JSON saves** in the browser (`localStorage`). The original
Nintendo Switch game instead keeps its progress in a single binary file, `savedata000`, made of fixed-size records.

This layer adds **two-way compatibility** with that file:

- **Import** — a real `savedata000` is read, and every used slot becomes a save in the browser's list (with its date,
  chapter, scene and line). Loading one runs the scene up to the command the record stands at.
- **Export / native write** — when the feature is enabled, a JSON save is also encoded as a native record and written
  into a *working copy* of `savedata000`, so it can be exported and loaded by the real game (or an emulator such as
  Eden).

The JSON saves remain **authoritative** and always work. Native writing is **disabled by default** and is best-effort:
a native write that cannot be done (flag off, occupied slot, missing picture, persistence failure) leaves the JSON save
alone and is reported, never thrown.

### What it does not do

It does not replace the JSON save system, it does not replay the story on import, and it does not perfectly reproduce
every byte of a native record (see [G. Limitations](#g-limitations)). It is a compatibility bridge, not a full native
save engine.

---

## B. Architecture

### The file model

The port keeps **two** native files in IndexedDB (the same database/store the save system already uses). Each is a full
`savedata000` blob stored under an **IndexedDB key** — these are not files on disk:

| key | role |
|---|---|
| `savedata000` | the **last imported** file (the "base"). Kept pristine: nothing the port writes goes here. |
| `savedata000.native` | the **working-file key** the port's own native records are written into. |

The working file is materialised from the imported base (its records and system data preserved) with the port's own
system data written over them. Every native save then writes one record into a genuinely free slot of a *copy*.

### The write path (save → native record)

```
JSON save (authoritative, written first)
      │  snapshot, script, image tables
      ▼
native-manual.js  saveNative()          ← gated by the tsuki.nativeSaving flag
      │
      ├─► native-adapter.js  snapshotToRecomp()   (turn the JSON snapshot into a "recomp" save point)
      │
      ├─► nativesave.js  assembleNativeRecord()   (encode the 0x7140 record)
      │
      ├─► nativefile.js  loadWorkingFile()  (or materializeWorkingFile() from the base)
      │
      ├─► nativesave.js  writeNativeRecord()      (into a free slot of a COPY; never a used slot)
      │
      └─► nativefile.js  persistWorkingFile()     (IndexedDB, best-effort)
```

### The read path (import → saves list)

```
savedata000 file
      │
      ▼
home.js load()  →  savefile.js importFile()  (JSON/localStorage side)
                 →  nativefile.js importNativeFile()  (IndexedDB side: working file first, then base)
      │
      ▼
nativeslots.js  readNativeRecords()   (walk 140 slots, decode each used record)
      │
      ├─► pickProfile()   (choose the variable-table profile that fits the file)
      │
      └─► nativeSave() / nativeStop()   (resolve the record's command; the record's own script number is
                                          tried before the scene index)
```

### The export path

`home.js exportNow` exports from `loadWorkingFile()` (falling back to the base), so an export carries the port's own
native records plus the preserved Eden records and system data.

---

## C. File-by-file guide

### New source modules (`web/app/js/`)

| file | what / why | used by |
|---|---|---|
| `nativesave.js` | **encoder** (source). The native record layout, `assembleNativeRecord`, `writeNativeRecord`, `allocateSlot`, `slotFree`, `encodeDate`/`decodeDate`, `encodeVariables`, the layer/page/audio codecs, and `MISSING_NATIVE_FIELDS`. | `nativefile.js`, `native-manual.js`, tests |
| `nativeslots.js` | **importer** (source). `readNativeRecords`, `nativeSave`, `nativeStop`, `nativeSaves`, the `REC` layout, `pickProfile`/`profileById`. | `nativesave.js`, `savefile.js`, `vm.js`, tests |
| `nativefile.js` | **working file** (source). `materializeWorkingFile`, `writeNativeSave`, `persistWorkingFile`, `loadWorkingFile`, `replaceWorkingFile`, `importNativeFile`, `dropWorkingFile`, `WORKING_KEY`. | `home.js`, `native-manual.js` |
| `native-manual.js` | **save twin** (source). `saveNative`, `buildNativeRecord`, `NATIVE_SAVING_FLAG`, `nativeSavingEnabled`. | `main.js` |
| `native-adapter.js` | **snapshot → recomp bridge** (source). `snapshotToRecomp`. | `native-manual.js`, tests |
| `native-tables.js` | **generated** (do not edit). One variable-table profile per game build; regenerated from `native-profiles.json` by `build_native_tables.py`. | `nativeslots.js`, tests |
| `scene-scripts.js` | **generated** (do not edit). Scene number (F110) → the scripts that hold it; regenerated by `build_scene_index.py`. | `nativeslots.js` |

### Modified existing files

| file | change |
|---|---|
| `web/app/js/main.js` | loads the image-id table (`image_ids.json`), and `nativeTwin`/`quickSave` wire the native twin behind the flag; autosave is left JSON-only. |
| `web/app/js/home.js` | `load`/`exportNow`/`removeNow` wire `importNativeFile`, `loadWorkingFile`, and `dropWorkingFile`. |
| `web/app/js/savefile.js` | `exportSaves` writes the native twin records; `carriedSaves`/`ownSaves` handle carried records. |
| `web/app/js/ui.js` | the save screen calls `env.nativeSave` after writing the JSON save. |
| `web/app/js/vm.js` | `getScript`, `resolveNative`, `snapshot`, `restore`, and the `savePoint` checkpoint logic. |
| `web-dev/tests/savefile.test.mjs` | tests for the native export/import round-trip. |
| `web-dev/tools/build_images.py` | fills image sizes missing from the catalog from the engine's image table (needed for the encoder's layer pivot). |
| `web/.gitignore` | `assets/` now uses `assets/*` with `!assets/image_ids.json`, so the generated name→id table is tracked while game assets stay ignored. |

### New tests (`web-dev/tests/`)

| file | what it covers |
|---|---|
| `native-slots.test.mjs` | the importer: record layout, slot kinds, profile choice, the script-number fallback. Needs the golden fixture `fixtures/native-slot-82.bin` (not committed; see below). |
| `native-write.test.mjs` | the encoder: date/variable round-trips, the golden decode→re-encode, the allocator, `assembleNativeRecord`. Uses the golden fixtures `native-slot-{82,83,84}.bin`. |
| `nativefile.test.mjs` | the working file: materialise/write/persist/import/replace/drop. |
| `native-manual.test.mjs` | `saveNative`, `buildNativeRecord`, and the feature flag. |
| `native-adapter.test.mjs` | `snapshotToRecomp`. |
| `gamesave.test.mjs` | the save-file header/carry-record helpers the native layer builds on. |

### Documentation (`web-dev/audit/`)

| file | what |
|---|---|
| `native-profiles.json` | the source of truth for the variable-table profiles (`build_native_tables.py` reads it). |
| `native-slot-import.md` | the importer's reference: layout, profile choice, health check, verified results, "not done". |
| `NATIVE-SAVE-DEVELOPMENT.md` | this document. |

### The generated name→id table

`web/assets/image_ids.json` maps each picture **name** to the game's native **image id** (the index into the name table
at `0xae0888`). It is a small `{ name: integer }` table (no image data) generated by `build_image_ids.py`, and is needed
at runtime so native records can reference pictures by id.

---

## D. Generators and research tools

All tools are under `web-dev/tools/`. They read the game's executable dump via the project-relative path
`data/tsuki/analysis/main.bin` (the flat image made by `make_main_bin.py`; the dump itself is **not** in the repository
and is not needed to run TsukiREbuild). None of them needs keys or a game dump just to play.

### Generators (edit the source, regenerate the output)

| tool | input | output | notes |
|---|---|---|---|
| `build_image_ids.py [--image main.bin]` | the flat game image | `web/assets/image_ids.json` | name → id table; checks the image's SHA-256 first. |
| `build_native_tables.py tables.json --id BUILD --ver V` / `--regenerate` | `tables.json` (from `dump_build.py`) | `web/app/js/native-tables.js` (via `native-profiles.json`) | add or replace a build's profile. |
| `build_scene_index.py [--root DIR]` | `web/assets/scripts/N.json` | `web/app/js/scene-scripts.js` | scene → scripts index. |
| `build_images.py` | the image catalog | `web/assets/images.json` | (existing tool; the native change fills missing sizes from the image table). |

### Health check

`node web-dev/tools/native-check.mjs <savedata000> [scripts folder]` reports whether every slot of a save file still
resolves to a story command after an update; exit code 1 if any does not. Run it after updating the port or the game's
scripts.

### Research tools (documentation of the reverse-engineering)

| tool | what it does | run |
|---|---|---|
| `decode_slot.py` | read-only: lists used records, or decodes one record as JSON. | `python3 web-dev/tools/decode_slot.py <savedata000> [--slot N]` |
| `dump_build.py` | a build's variable tables (`tables.json`) + disassembly. | `python3 web-dev/tools/dump_build.py [--image main.bin] [--byte-at ADDR] [--bit-at ADDR] [--bit-n N]` |
| `dump_routines.py` | disassembles the native history read/write routines. | `python3 web-dev/tools/dump_routines.py` (needs `pip install capstone`) |
| `find_native.py` | locates the record code + variable tables in any build. | `python3 web-dev/tools/find_native.py [--image main.bin]` |
| `make_main_bin.py` | turns the game's NSO executable into the flat `main.bin`. | `python3 web-dev/tools/make_main_bin.py <exefs/main>` |
| `probe_ops.py` | finds where the engine stores the script command names. | `python3 web-dev/tools/probe_ops.py [--image main.bin]` |
| `slot_bundle.py` | zips one slot's decoded info (no save bytes) for working on its import. | `python3 web-dev/tools/slot_bundle.py <savedata000> <slot>` |
| `slot_positions.py` | a CSV of each used record's scene/script positions. | `python3 web-dev/tools/slot_positions.py <savedata000>` |
| `capture-snapshot.js` | browser dev-console snippet; downloads a live VM snapshot for `make-snapshot-save.mjs`. | paste into the dev console at a save point |

### Disposable test-save generators

These build a throwaway `savedata000` for manual Eden validation. They read a **copy** of a save and write to a
directory you choose:

| tool | run |
|---|---|
| `make-eden-test-save.mjs` | `node web-dev/tools/make-eden-test-save.mjs "/path/to/your/savedata000" [--out /tmp/eden-test-save]` |
| `make-snapshot-save.mjs` | `node web-dev/tools/make-snapshot-save.mjs [capture.json] [out-dir] "/path/to/your/savedata000"` |
| `make-minimal-save.mjs` | `node web-dev/tools/make-minimal-save.mjs "/path/to/your/savedata000" [--out ./eden-test] [--slot N]` |

### Files developers edit vs. generated files

- **Edit:** the `.js` source modules, the tests, `native-profiles.json`, the generator scripts.
- **Generated (do not edit by hand):** `native-tables.js`, `scene-scripts.js`, `image_ids.json`.

---

## E. Native save format

A `savedata000` file is `0x3e7000` bytes:

- **system data** at `0x0000`, length `0x1740` (config, flags, `newest` at `0x161e`, `lastSlot` at `0x1622`).
- **140 record slots** at `0x1800 + n * 0x7200`, each `0x7200` bytes (`0x7140` payload + `0xc0` padding).

A record payload contains, among other things:

| region | offset (within the record) | note |
|---|---|---|
| version marker | `+0x0000` | `0x3f2` = current (F4B3318D); `0x3ed` = older (94A8CBEE) |
| used flag | `+0x0002` | `1` = a save lives here; `0` = free |
| history count | `+0x0004` | `max(ring + 1, 1)` |
| script number | `+0x18` | the record's own script (tried first on import) |
| date | `+0x7138` | year as u16, then month/day/hour/minute/second |
| snapshot | `+0x0008`, `0x3aa8` bytes | positions, variables, message id |
| history | `+0x3ab0`, `0x3688` bytes | |

The snapshot holds, in turn: script positions at `+8`/`+0x10`, the fixed variable list at `+0x3402`, bit variables at
`+0x3482`, byte variables at `+0x3489`, and the message id as ASCII at `+0x3684`.

### Slot kinds

Manual saves are slots 0–99, automatic 100–138 (from the newest), and the quick save is slot 139.

### Allocation — how occupied records are never overwritten

A slot is available only when its `used` flag is `0`. The version marker is a stamp, **not** occupancy: a slot stamped
`0x3ed` from an older build but with `used == 0` is still free. `slotFree`/`writeNativeRecord` reuse only `used == 0`
slots; a slot with `used == 1` (the game's own save, an earlier import's, or one the port wrote earlier) is never
reused. Writing goes into a **copy** of the working file, so unrelated records and system data are preserved byte for
byte.

### Confirmed vs. assumed

Confirmed by reverse-engineering and cross-checked against real files and Eden: the record layout, the markers, the date
encoding, the variable lists, the message id, the slot allocation, and the position rule. The two `0x19b8`-byte layer
blocks are **not** decoded (see [G. Limitations](#g-limitations)); the port rebuilds the screen by running the scene.

---

## F. Compatibility

Two build profiles are known (see `native-profiles.json`):

| build | marker (`ver`) | bit table | status |
|---|---|---|---|
| `F4B3318D` | `0x3f2` (`1010`) | 42 entries | the write target; fully mapped for the fields the port encodes |
| `94A8CBEE` | `0x3ed` (`1005`) | 41 entries | import only; not a write target, remaining fields not fully documented |

The two share the byte table; their bit tables differ only by the last entry (`F028`, present in `F4B3318D`, absent in
`94A8CBEE`). A file carries no build id, so `pickProfile` narrows to the profiles whose `ver` matches the file's current
record version, then picks the one for which each record's scene is on its own path at least 90% of the time.

The **importer** reads both `0x3ed` (94A8CBEE) and `0x3f2` (F4B3318D) records; the **writer** emits only `0x3f2` records
(the target build). A `0x3ed` file imports, but is never written back in that version.

Compatibility has been checked **manually** (not by the automated tests) in both directions:

- a **TsukiREbuild-generated** native save (a `0x3f2` record) was loaded in **Eden**;
- **Eden-resaved** native records were imported and loaded in **TsukiREbuild**.

Both directions load and resume correctly **within the supported fields**; the unsupported fields (see
[G. Limitations](#g-limitations)) are left at their neutral defaults, so a round-trip is not byte-identical. These are
manual compatibility checks against the real game/emulator, not automated test results.

---

## G. Limitations

These fields are only partially reconstructed and are left at their neutral default (the list is also in
`nativesave.js` as `MISSING_NATIVE_FIELDS`):

- the cross-scene **backlog** beyond the current message id (`+0x3684`);
- the **history block** (`+0x3ab0`);
- the **SE slot numbers** (no SE name→number table is shipped) and the **voice number** (the recomp keeps the name, not
  the number);
- the **text-window state** and **delay slots** (`+0x3884-0x3914`);
- the **STEC colour** (kept live, not persisted), layer brightness/contrast (SNX2/SNX3), rule/grain (STTR/STNS), the
  STZ4 stretch flag, and non-zero effect structures.

These resume acceptably and self-heal when the game next re-saves, but an imported save is not byte-identical in those
regions. Do not claim these fields work unless the code and tests demonstrate it.

Other intentional limits:

- **Occupied native slots are never overwritten or reused.** A slot whose `used` flag is `1` (the game's own save, an
  earlier import's, or one the port wrote earlier) is deliberately left alone to protect existing saves. The flip side is
  that a native save created earlier cannot simply be updated in place by a later TsukiREbuild save — each new native save
  needs a genuinely free slot. With only 140 slots, they can eventually run out; when none is free, the native twin is
  skipped and the JSON save still succeeds.
- **Native autosaves are not implemented** — autosaves stay JSON-only.
- **Quick save needs slot 139 free** — if it is occupied, the native quick-save twin is skipped (the JSON quick save
  still succeeds).
- **Import your latest Eden save before exporting** — export reflects the port's last native save, not Eden's current
  state; export without re-importing the latest file would be stale.

---

## H. Testing

### Automated

```sh
node --test \
  web-dev/tests/native-slots.test.mjs \
  web-dev/tests/native-write.test.mjs \
  web-dev/tests/nativefile.test.mjs \
  web-dev/tests/native-manual.test.mjs \
  web-dev/tests/native-adapter.test.mjs \
  web-dev/tests/gamesave.test.mjs \
  web-dev/tests/savefile.test.mjs
```

The `native-slots` and `native-write` golden tests need the golden fixtures
`web-dev/tests/fixtures/native-slot-{82,83,84}.bin` (single-record extracts of a real save, not committed); without them
those tests **skip** (with a note). To regenerate them from your own `savedata000`:

```sh
dd if=savedata000 of=native-slot-82.bin bs=1 skip=$((0x1800 + 82*0x7200)) count=$((0x7200))   # and 83, 84
```

The golden-value assertions are pinned to the specific original records, so a regenerated fixture from a different save
passes the structural tests but not the byte-for-byte ones. In a fresh clone without the fixtures, the **byte-for-byte
golden-record re-encode** tests are among those skipped; the rest of the suite (the encoder, allocator, date/variable
round-trips, and the integration suites) runs and passes.

### Health check

```sh
python3 web-dev/tools/fetch_assets.py --tables
node web-dev/tools/native-check.mjs /path/to/savedata000
```

Good output: `using <profile>` and `N of N slots resolve to a command`.

### What needs Eden / the original game

The automated suite covers encoding/decoding invariants. Round-trip compatibility is a **manual** check (not automated)
and requires Eden or another original-game environment. The two directions verified by hand are: a
**TsukiREbuild-generated** native save loading in **Eden**, and **Eden-resaved** native records importing and loading in
**TsukiREbuild**. The disposable `make-*` tools build a save for exactly that.

---

## I. Safe testing

- **Always work on a copy** of an original save, never the only original file. The `make-*` tools read a copy and write
  to a directory you choose; they never write to the source.
- Keep unrelated records byte-identical: `native-check.mjs` and the `native-write`/`savefile` tests verify that writing
  one record leaves every other record and the system data unchanged.
- `web-dev/tests/fixtures/` and any `data/` under the repository are local research artefacts and must not be committed.

---

## J. Feature flag

Native writing is gated by a `localStorage` flag and is **disabled by default**:

```js
localStorage.setItem("tsuki.nativeSaving", "1");   // enable for local testing, then reload
```

`nativeSavingEnabled` (in `native-manual.js`) returns true only when the value is exactly `"1"`. With the flag on,
manual saves (slots 0–99) and the quick save (slot 139, when free) write a native twin. **Autosaves remain JSON-only**
and never generate a native record.

---

## K. Maintenance guide — adding another game build

1. Get the build id from your own game dump (extract the ExeFS `main`; the extraction tool is not in this repository).
2. `python3 web-dev/tools/make_main_bin.py exefs/main`, then `python3 web-dev/tools/find_native.py` (needs capstone:
   `python -m venv /tmp/v; /tmp/v/bin/pip install capstone`).
3. In `native_find.txt`, find the restore code (windows with `mov ..., #0x3402` / `#0x3482` / `#0x3489`): the byte loop
   has `cmp x8, #0x12c`, the bit loop `cmp x8, #0x29`; the `adrp` + `add` just before each give the table addresses.
4. `python3 web-dev/tools/dump_build.py --byte-at 0x... --bit-at 0x... --bit-n N` writes `tables.json`.
5. `python3 web-dev/tools/build_native_tables.py tables.json --id <build id start> --ver 0x3f2`; commit
   `web-dev/audit/native-profiles.json` and `native-tables.js`.
6. `node web-dev/tools/native-check.mjs` on a save of that build: `using <the new id>` and all slots ok.

If the new build's tables equal an existing profile's, no new profile is needed (the first profile that fits is used).

To regenerate the generated files after a change: `build_native_tables.py --regenerate` (tables),
`build_scene_index.py` (scene index), and `build_image_ids.py` (image ids). Run the tests and `native-check.mjs` before
committing.
