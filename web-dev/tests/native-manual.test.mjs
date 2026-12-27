// native-manual.test.mjs - the manual save's native twin (web/app/js/native-manual.js): the pure record builder and the
// gated, best-effort write through the working file (nativefile.js). The JSON save is always authoritative here; these tests
// only check that the native write never disturbs it and behaves as promised.
// node --test web-dev/tests/native-manual.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NATIVE_SAVING_FLAG, nativeSavingEnabled, buildNativeRecord, saveManualNative, saveNative } from "../../web/app/js/native-manual.js";
import { FILE_SIZE, NEWEST, encodeRecord, buildSnapshot, writeNativeRecord } from "../../web/app/js/nativesave.js";
import { REC } from "../../web/app/js/nativeslots.js";
import { NATIVE_PROFILES } from "../../web/app/js/native-tables.js";
import { replaceWorkingFile } from "../../web/app/js/nativefile.js";
import { exportSaves } from "../../web/app/js/savefile.js";

const F4 = NATIVE_PROFILES.find((p) => p.id === "F4B3318D");

// A minimal vm.js snapshot (the same shape makeSave produces) with one background layer.
const tween = (a, b = a, ms = 0) => ({ a, b, ms, elapsed: 0, ease: 0 });
const layer = (id, image, over = {}) => ({
  id, image, x: 240, y: 136, alpha: 255, rot: 0, zx: 1000, zy: 1000, blurX: 0, blurY: 0,
  z: id * 10, blend: 0, effect: 0, parent: -1, link: -1, pivot: null, clip: null, border: 0, frame: 0, clipRot: 0,
  absolute: false, offset: null, scale: 1000, stretch: false, cut: false, base: null, motion: null,
  tweens: { x: tween(240), y: tween(136), alpha: tween(255), rot: tween(0), zx: tween(1000), zy: tween(1000) },
  ...over,
});
const snapshot = (over = {}) => ({
  script: 24, pc: 2, zCurrent: 157 * 256 + 1, vars: { F110: 65 },
  layers: [layer(0, "IMG0597")],
  page: [], audio: { bgm: { n: 59, vol: 1, loop: true }, se: [], last: [], lastMusic: 100 },
  when: 1700000000000, msgStart: true, ...over,
});
const SCRIPT = { ops: [["RTST", "65"], ["WNTY", "1"], ["MSG", "$002081"], ["WKST", "F823", "eq", "0"]], zl: { 1: [[1, "LBL"]] }, zm: { 2: 0 } };
const IMAGE_IDS = { IMG0597: 604 };
const IMAGE_INFO = { IMG0597: [1380, 820, 1] };

// A minimal valid 0x7140 record for occupying a slot.
const rec = (when = new Date(2024, 0, 2, 3, 4, 5)) =>
  encodeRecord({ snapshot: buildSnapshot({ vars: { F110: 65 }, profile: F4, posA: 0, posB: 10, msg: "" }), when });

// A fake localStorage (the module only reads the flag and the progress through exportSaves).
function storage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}
// storage with the flag on and some progress, so materializeWorkingFile yields a file.
const ENABLED = storage({ [NATIVE_SAVING_FLAG]: "1", "tsuki.flow.v2": JSON.stringify({ started: [1], completed: [], secondary: [] }) });

// A minimal in-memory IndexedDB (put only is exercised here).
function fakeIdb() {
  const data = new Map();
  return {
    open() {
      const open = {};
      open.result = {
        createObjectStore() {},
        transaction() {
          const tx = {};
          tx.objectStore = () => ({
            put(v, k) { data.set(k, v); },
            delete(k) { data.delete(k); },
            get(k) { const r = {}; queueMicrotask(() => { r.result = data.get(k); r.onsuccess?.(); }); return r; },
          });
          queueMicrotask(() => tx.oncomplete?.());
          return tx;
        },
        close() {},
      };
      queueMicrotask(() => { open.onupgradeneeded?.(); open.onsuccess?.(); });
      return open;
    },
    has: (k) => data.has(k),
    get: (k) => data.get(k) ?? null,
  };
}
const brokenIdb = { open() { throw Error("no database"); } };

// ---- buildNativeRecord (pure) -------------------------------------------------------------------------------------------
test("buildNativeRecord builds a record from a snapshot and the tables", () => {
  const { record, error } = buildNativeRecord(snapshot(), SCRIPT, IMAGE_INFO, IMAGE_IDS, F4);
  assert.ok(!error, error);
  assert.ok(record instanceof Uint8Array && record.length === REC.size, "a 0x7140 record");
});

test("buildNativeRecord reports a missing picture", () => {
  const s = snapshot({ layers: [layer(0, "IMG_NOPE")] });
  assert.match(buildNativeRecord(s, SCRIPT, IMAGE_INFO, IMAGE_IDS, F4).error, /no image metadata for IMG_NOPE/);
});

// ---- saveManualNative ---------------------------------------------------------------------------------------------------
test("saveManualNative is a no-op when the feature flag is off", async () => {
  const out = await saveManualNative(snapshot(), 0, { script: SCRIPT, imageInfo: IMAGE_INFO, imageIds: IMAGE_IDS, profile: F4, storage: storage(), idb: fakeIdb() });
  assert.deepEqual(out, { ok: false, skip: "flag" });
});

test("saveManualNative writes and persists a successful manual save", async () => {
  const idb = fakeIdb();
  const out = await saveManualNative(snapshot(), 5, { script: SCRIPT, imageInfo: IMAGE_INFO, imageIds: IMAGE_IDS, profile: F4, base: null, storage: ENABLED, idb });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.slot, 5);
  assert.equal(idb.has("savedata000.native"), true, "the working file is persisted");
});

test("saveManualNative skips an occupied manual slot and leaves the stored file alone", async () => {
  const idb = fakeIdb();
  // the imported base already has slot 5 taken (an Eden save)
  let base = new Uint8Array(FILE_SIZE);
  base[2] = 1;   // has system data
  base = writeNativeRecord(base, 5, rec());
  const before = base.slice();
  const out = await saveManualNative(snapshot(), 5, { script: SCRIPT, imageInfo: IMAGE_INFO, imageIds: IMAGE_IDS, profile: F4, base, storage: ENABLED, idb });
  assert.deepEqual(out, { ok: false, skip: "occupied" });
  assert.equal(idb.has("savedata000.native"), false, "nothing was persisted over the occupied slot");
  assert.deepEqual([...base], [...before], "the base is untouched");
});

test("saveManualNative reports an encoding failure and does not persist", async () => {
  const idb = fakeIdb();
  const s = snapshot({ layers: [layer(0, "IMG_NOPE")] });
  const out = await saveManualNative(s, 5, { script: SCRIPT, imageInfo: IMAGE_INFO, imageIds: IMAGE_IDS, profile: F4, base: null, storage: ENABLED, idb });
  assert.equal(out.ok, false);
  assert.match(out.error, /no image metadata/);
  assert.equal(idb.has("savedata000.native"), false, "no file was written");
});

test("saveManualNative reports an IndexedDB failure", async () => {
  const out = await saveManualNative(snapshot(), 5, { script: SCRIPT, imageInfo: IMAGE_INFO, imageIds: IMAGE_IDS, profile: F4, base: null, storage: ENABLED, idb: brokenIdb });
  assert.equal(out.ok, false);
  assert.match(out.error, /native persistence failed/);
});

test("saveManualNative reports a missing script as an encoding failure, never throws", async () => {
  const out = await saveManualNative(snapshot(), 5, { script: null, imageInfo: IMAGE_INFO, imageIds: IMAGE_IDS, profile: F4, base: null, storage: ENABLED, idb: fakeIdb() });
  assert.equal(out.ok, false);
  assert.ok(out.error);
});

test("nativeSavingEnabled reads the flag and is off by default", () => {
  assert.equal(nativeSavingEnabled(storage()), false, "absent = off");
  assert.equal(nativeSavingEnabled(storage({ [NATIVE_SAVING_FLAG]: "0" })), false);
  assert.equal(nativeSavingEnabled(storage({ [NATIVE_SAVING_FLAG]: "1" })), true);
});

// A base with the given slots occupied by an Eden record (and valid system data).
const baseWith = (slots) => {
  let base = new Uint8Array(FILE_SIZE);
  base[2] = 1;
  for (const n of slots) base = writeNativeRecord(base, n, rec(new Date(2020, 0, 1)));
  return base;
};

// ---- quick save (kind "quick": slot 139 only when genuinely free) -------------------------------------------------------
test("saveNative quick writes slot 139 and persists", async () => {
  const idb = fakeIdb();
  const out = await saveNative(snapshot(), "quick", null, { script: SCRIPT, imageInfo: IMAGE_INFO, imageIds: IMAGE_IDS, profile: F4, base: null, storage: ENABLED, idb });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.slot, 139);
  assert.equal(idb.has("savedata000.native"), true);
});

test("saveNative quick never overwrites an existing quick save", async () => {
  const idb = fakeIdb();
  const base = baseWith([139]);
  const slot139 = base.slice(REC.first + 139 * REC.stride, REC.first + 139 * REC.stride + REC.size);
  const out = await saveNative(snapshot(), "quick", null, { script: SCRIPT, imageInfo: IMAGE_INFO, imageIds: IMAGE_IDS, profile: F4, base, storage: ENABLED, idb });
  assert.deepEqual(out, { ok: false, skip: "occupied" });
  assert.equal(idb.has("savedata000.native"), false);
  assert.deepEqual([...base.subarray(REC.first + 139 * REC.stride, REC.first + 139 * REC.stride + REC.size)], [...slot139], "the Eden quick save is untouched");
});

// ---- the manual save path still works ------------------------------------------------------------------------------------
test("saveManualNative is still the manual path (slot 0-99)", async () => {
  const idb = fakeIdb();
  const out = await saveManualNative(snapshot(), 7, { script: SCRIPT, imageInfo: IMAGE_INFO, imageIds: IMAGE_IDS, profile: F4, base: null, storage: ENABLED, idb });
  assert.equal(out.ok, true);
  assert.equal(out.slot, 7);
});

test("the manual native save selects the checkpoint's script, not the current one", () => {
  const main = readFileSync(new URL("../../web/app/js/main.js", import.meta.url), "utf8");
  // The save's own script index names the checkpoint's script; vm.script can already be a later scene's.
  assert.match(main, /await vm\.getScript\(save\.script\)/, "it fetches the save's own script");
  assert.doesNotMatch(main, /script: vm\.script/, "it no longer assumes vm.script is the checkpoint's script");
});

test("recomp autosaves stay JSON-only and generate no native autosave", () => {
  const main = readFileSync(new URL("../../web/app/js/main.js", import.meta.url), "utf8");
  // the JSON autosave writes as before
  assert.match(main, /localStorage\.setItem\(AUTO, JSON\.stringify\(list\.slice\(0, n\)\)\); popup\("autosave"\); return true;/, "the JSON autosave is unchanged");
  // and never calls the native twin
  assert.doesNotMatch(main, /nativeTwin\(s, "auto"\)/, "autosave generates no native autosave");
  // manual and quick saves still write their native records
  assert.match(main, /nativeSave: \(save, slot\) => nativeTwin\(save, "list", slot\)/, "the manual save still writes its native record");
  assert.match(main, /popup\("quicksave"\); nativeTwin\(s, "quick"\)/, "the quick save still writes its native record");
});

// ---- E4: the working file accumulates records and integrates with import/export -------------------------------------
// A slot is occupied when its marker or used flag is set (the record header).
const occupied = (file, n) => file[REC.first + n * REC.stride] | file[REC.first + n * REC.stride + 1] | file[REC.first + n * REC.stride + 2] | file[REC.first + n * REC.stride + 3];

test("saveNative accumulates the port's native records across saves", async () => {
  const idb = fakeIdb();
  assert.equal((await saveNative(snapshot(), "list", 5, { script: SCRIPT, imageInfo: IMAGE_INFO, imageIds: IMAGE_IDS, profile: F4, base: null, storage: ENABLED, idb })).slot, 5);
  assert.equal((await saveNative(snapshot(), "list", 7, { script: SCRIPT, imageInfo: IMAGE_INFO, imageIds: IMAGE_IDS, profile: F4, base: null, storage: ENABLED, idb })).slot, 7);
  const wf = idb.get("savedata000.native");
  assert.ok(wf, "the working file is persisted");
  assert.notEqual(occupied(wf, 5), 0, "slot 5 survives the second save");
  assert.notEqual(occupied(wf, 7), 0, "slot 7 is written");
});

test("the native records survive into the exported file", async () => {
  const idb = fakeIdb();
  await saveNative(snapshot(), "list", 5, { script: SCRIPT, imageInfo: IMAGE_INFO, imageIds: IMAGE_IDS, profile: F4, base: null, storage: ENABLED, idb });
  await saveNative(snapshot(), "quick", null, { script: SCRIPT, imageInfo: IMAGE_INFO, imageIds: IMAGE_IDS, profile: F4, base: null, storage: ENABLED, idb });
  const exported = exportSaves(ENABLED, idb.get("savedata000.native"));
  assert.ok(exported);
  assert.notEqual(occupied(exported, 5), 0, "the manual native record is in the export");
  assert.notEqual(occupied(exported, 139), 0, "the quick native record is in the export");
});

test("an imported file's Eden records are preserved through a later native save", async () => {
  const idb = fakeIdb();
  const base = baseWith([3]);
  assert.equal((await replaceWorkingFile(base, idb)).ok, true, "the import replaces the working file");
  const out = await saveNative(snapshot(), "list", 5, { script: SCRIPT, imageInfo: IMAGE_INFO, imageIds: IMAGE_IDS, profile: F4, base: null, storage: ENABLED, idb });
  assert.equal(out.slot, 5);
  const wf = idb.get("savedata000.native");
  assert.deepEqual(
    [...wf.subarray(REC.first + 3 * REC.stride, REC.first + 3 * REC.stride + REC.size)],
    [...base.subarray(REC.first + 3 * REC.stride, REC.first + 3 * REC.stride + REC.size)],
    "slot 3 (Eden) is byte-for-byte preserved");
});
