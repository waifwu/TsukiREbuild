// nativefile.test.mjs - the native working file (web/app/js/nativefile.js): materialize, the strict copy-on-write slot
// writer, and the best-effort IndexedDB persistence. Nothing here touches the JSON saves.
// node --test web-dev/tests/nativefile.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WORKING_KEY, materializeWorkingFile, writeNativeSave, loadWorkingFile, persistWorkingFile, replaceWorkingFile, importNativeFile, dropWorkingFile } from "../../web/app/js/nativefile.js";
import { FILE_SIZE, NEWEST, LAST_SLOT, encodeRecord, buildSnapshot, writeNativeRecord } from "../../web/app/js/nativesave.js";
import { REC } from "../../web/app/js/nativeslots.js";
import { NATIVE_PROFILES } from "../../web/app/js/native-tables.js";

const F4 = NATIVE_PROFILES.find((p) => p.id === "F4B3318D");
const file = () => new Uint8Array(FILE_SIZE);
// A minimal valid 0x7140 record with a known date (F110 = 65 so it is a real scene).
const rec = (when = new Date(2024, 0, 2, 3, 4, 5)) =>
  encodeRecord({ snapshot: buildSnapshot({ vars: { F110: 65 }, profile: F4, posA: 0, posB: 10, msg: "" }), when });
const u16 = (b, o) => b[o] | (b[o + 1] << 8);

// ---- a minimal in-memory IndexedDB (the real one is not in Node) ------------------------------------------------------
// Mirrors exactly the small surface the module uses: open -> createObjectStore; transaction -> objectStore -> put/get/delete.
function fakeIdb() {
  const data = new Map();
  return {
    open() {
      const open = {};
      open.result = {
        createObjectStore() {},
        transaction() {
          const tx = {};
          const os = {
            put(v, k) { data.set(k, v); },
            delete(k) { data.delete(k); },
            get(k) {
              const r = {};
              queueMicrotask(() => { r.result = data.get(k); r.onsuccess?.(); });
              return r;
            },
          };
          tx.objectStore = () => os;
          queueMicrotask(() => tx.oncomplete?.());
          return tx;
        },
        close() {},
      };
      queueMicrotask(() => { open.onupgradeneeded?.(); open.onsuccess?.(); });
      return open;
    },
  };
}
const brokenIdb = { open() { throw Error("no database"); } };

// A fake IndexedDB that records every put and fails (the transaction errors) on one named key — used to simulate a
// persistence failure that strikes the working-file write but not the base's, or vice versa.
function failingIdb(failKey = null) {
  const data = new Map();
  const puts = [];
  return {
    puts,
    open() {
      const open = {};
      open.result = {
        createObjectStore() {},
        transaction() {
          const tx = {};
          let failed = false;
          tx.objectStore = () => ({
            put(v, k) { puts.push(k); if (k === failKey) failed = true; else data.set(k, v); },
            delete(k) { data.delete(k); },
            get(k) { const r = {}; queueMicrotask(() => { r.result = data.get(k); r.onsuccess?.(); }); return r; },
          });
          queueMicrotask(() => { if (failed) tx.onerror?.(new Error("full")); else tx.oncomplete?.(); });
          return tx;
        },
        close() {},
      };
      queueMicrotask(() => { open.onupgradeneeded?.(); open.onsuccess?.(); });
      return open;
    },
  };
}

// ---- a minimal localStorage (the module only reads through exportSaves) --------------------------------------------------
function storage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}
const PLAYED = storage({ "tsuki.flow.v2": JSON.stringify({ started: [1], completed: [], secondary: [] }) });

// ---- writeNativeSave (pure) ----------------------------------------------------------------------------------------------
test("writeNativeSave writes a manual record into a free slot and updates lastSlot and newest", () => {
  const f = file();
  f[0x100] = 0xab;   // a system byte the write must leave alone
  const out = writeNativeSave(f, rec(), "list", 5);
  assert.ok(out.file, "no error");
  assert.equal(out.slot, 5);
  assert.equal(u16(out.file, LAST_SLOT), 5, "lastSlot is the manual slot");
  assert.equal(u16(out.file, NEWEST), 5, "newest is recomputed to the only used record");
  assert.equal(out.file[0x100], 0xab, "system bytes are preserved");
  // the record landed at slot 5
  assert.equal(out.file[REC.first + 5 * REC.stride], rec()[0]);
});

test("writeNativeSave refuses an occupied manual slot and leaves the file unchanged", () => {
  const f = writeNativeRecord(file(), 5, rec());   // occupy slot 5
  const before = f.slice();
  const out = writeNativeSave(f, rec(), "list", 5);
  assert.match(out.error, /occupied/, "the occupied slot is reported");
  assert.deepEqual([...f], [...before], "the input is never modified");
});

test("writeNativeSave never reuses a slot the port itself wrote", () => {
  let f = file();
  const first = writeNativeSave(f, rec(), "auto");
  assert.equal(first.slot, 100, "the first autosave takes slot 100");
  const second = writeNativeSave(first.file, rec(), "auto");
  assert.equal(second.slot, 101, "the second takes 101 — 100 is now occupied by the port's own record");
  const again = writeNativeSave(second.file, rec(), "list", 100);
  assert.match(again.error, /manual save needs a requested slot 0-99/, "a manual save cannot target the autosave region");
});

test("writeNativeSave auto saves opportunistically and never rotates or overwrites", () => {
  // occupy 100 and 102 (Eden's, older); the port's autosave must land on 101 and leave 100/102 alone
  let f = writeNativeRecord(file(), 100, rec(new Date(2020, 0, 1)));
  f = writeNativeRecord(f, 102, rec(new Date(2020, 0, 1)));
  const before100 = f.slice(REC.first + 100 * REC.stride, REC.first + 100 * REC.stride + REC.size);
  const out = writeNativeSave(f, rec(new Date(2024, 0, 2)), "auto");
  assert.equal(out.slot, 101, "the first free slot (101) is used");
  assert.deepEqual([...out.file.subarray(REC.first + 100 * REC.stride, REC.first + 100 * REC.stride + REC.size)], [...before100], "slot 100 is untouched (no rotation)");
  assert.equal(out.file[REC.first + 102 * REC.stride], rec()[0], "slot 102 still holds its record");
  assert.equal(u16(out.file, NEWEST), 101, "newest is recomputed (101 has the latest date)");
});

test("writeNativeSave quick save uses slot 139 only when it is free", () => {
  const out = writeNativeSave(file(), rec(), "quick");
  assert.equal(out.slot, 139);
  assert.equal(u16(out.file, NEWEST), 0, "quick save does not touch newest");
  const full = writeNativeRecord(file(), 139, rec());
  assert.match(writeNativeSave(full, rec(), "quick").error, /occupied/, "a filled quick slot is refused");
});

test("writeNativeSave reports a bad file, bad record, or unknown kind", () => {
  assert.match(writeNativeSave(new Uint8Array(FILE_SIZE - 1), rec(), "list", 0).error, /0x3e7000/);
  assert.match(writeNativeSave(file(), new Uint8Array(REC.size - 1), "list", 0).error, /0x7140/);
  assert.match(writeNativeSave(file(), rec(), "nope").error, /unknown save kind/);
  assert.match(writeNativeSave(file(), rec(), "list").error, /manual save needs a requested slot/);
});

test("writeNativeSave preserves an unrelated record and the system data byte-for-byte", () => {
  let f = file();
  f[0x123] = 0xcd;
  f = writeNativeRecord(f, 3, rec(new Date(2023, 5, 6, 7, 8, 9)));   // an unrelated occupied record (older date)
  const slot3 = f.slice(REC.first + 3 * REC.stride, REC.first + 3 * REC.stride + REC.size);
  const out = writeNativeSave(f, rec(), "list", 9);
  assert.ok(out.file);
  assert.deepEqual([...out.file.subarray(REC.first + 3 * REC.stride, REC.first + 3 * REC.stride + REC.size)], [...slot3], "slot 3 is byte-for-byte unchanged");
  assert.equal(out.file[0x123], 0xcd, "system byte unchanged");
  assert.equal(u16(out.file, LAST_SLOT), 9);
  // newest is the newest by date: slot 9 (2024) beats slot 3 (2023)
  assert.equal(u16(out.file, NEWEST), 9);
});

// ---- materializeWorkingFile ----------------------------------------------------------------------------------------------
test("materializeWorkingFile preserves an imported base's records and system data", () => {
  let base = new Uint8Array(FILE_SIZE);
  base[2] = 1;   // has system data
  base = writeNativeRecord(base, 3, rec(new Date(2022, 1, 2, 3, 4, 5)));
  const wf = materializeWorkingFile(base, PLAYED);
  assert.ok(wf, "a valid base with progress materializes");
  assert.equal(wf[REC.first + 3 * REC.stride], rec()[0], "the base's record survives");
  assert.notEqual(u16(wf, 2), 0, "the has-system flag survives");
});

test("materializeWorkingFile builds a fresh file from the port's state when there is no base", () => {
  const wf = materializeWorkingFile(null, PLAYED);
  assert.ok(wf, "progress alone materializes a fresh file");
  assert.equal(wf.length, FILE_SIZE);
});

test("materializeWorkingFile returns null when the game has not been played here", () => {
  assert.equal(materializeWorkingFile(null, storage()), null);
  assert.equal(materializeWorkingFile(null, storage({ "tsuki.settings": "{}" })), null, "settings alone are not progress");
});

// ---- persistence ---------------------------------------------------------------------------------------------------------
test("persistWorkingFile and loadWorkingFile round-trip through the database", async () => {
  const idb = fakeIdb();
  const wf = materializeWorkingFile(null, PLAYED);
  assert.equal(await persistWorkingFile(wf, idb), true, "the file is stored");
  const back = await loadWorkingFile(idb);
  assert.ok(back instanceof Uint8Array);
  assert.deepEqual([...back], [...wf], "the stored file is the file");
});

test("persistWorkingFile reports failure without a database", async () => {
  const wf = materializeWorkingFile(null, PLAYED);
  assert.equal(await persistWorkingFile(wf, brokenIdb), false, "a refused write is reported, not thrown");
  assert.equal(await persistWorkingFile(new Uint8Array(10), fakeIdb()), false, "a wrong-size file is not stored");
});

test("replaceWorkingFile validates before persisting", async () => {
  const idb = fakeIdb();
  // a valid replacement
  let good = new Uint8Array(FILE_SIZE);
  good[2] = 1;
  const ok = await replaceWorkingFile(good, idb);
  assert.equal(ok.ok, true, "a valid file is accepted");
  assert.deepEqual([...await loadWorkingFile(idb)], [...good], "and stored");
  // an invalid one is refused and nothing is written over the stored file
  const bad = await replaceWorkingFile(new Uint8Array(FILE_SIZE), idb);   // hasSystem false
  assert.equal(bad.ok, false);
  assert.deepEqual([...await loadWorkingFile(idb)], [...good], "the previous file stays in place");
  // a wrong size is refused outright
  assert.equal((await replaceWorkingFile(new Uint8Array(10), idb)).ok, false);
});

test("replaceWorkingFile reports a persistence failure", async () => {
  let good = new Uint8Array(FILE_SIZE);
  good[2] = 1;
  const out = await replaceWorkingFile(good, brokenIdb);
  assert.equal(out.ok, false);
  assert.match(out.error, /would not store/);
});

test("dropWorkingFile removes the working file", async () => {
  const idb = fakeIdb();
  await persistWorkingFile(materializeWorkingFile(null, PLAYED), idb);
  assert.equal(await dropWorkingFile(idb), true);
  assert.equal(await loadWorkingFile(idb), null, "it is gone");
});

test("the working key is distinct from the imported base's", async () => {
  assert.notEqual(WORKING_KEY, "savedata000", "the working file never overwrites the pristine base");
});

test("importNativeFile stores the working file before the base and keeps the base on failure", async () => {
  const good = () => { const b = new Uint8Array(FILE_SIZE); b[2] = 1; return b; };
  // success: the working file is written, then the base
  const idb = failingIdb();
  assert.equal((await importNativeFile(good(), idb)).ok, true);
  assert.deepEqual([...idb.puts], [WORKING_KEY, "savedata000"], "the working file is stored before the base");
  // a persistence failure on the working file leaves the base untouched (never a new base with an old working file)
  const idb2 = failingIdb(WORKING_KEY);
  assert.equal((await importNativeFile(good(), idb2)).ok, false);
  assert.deepEqual([...idb2.puts], [WORKING_KEY], "the base is not written when the working file cannot be stored");
});

// ---- the occupancy structure of a real Eden save (111 used + 29 emptied-but-stamped) ---------------------------------
const edenLike = () => {
  const f = new Uint8Array(FILE_SIZE), dv = new DataView(f.buffer);
  const stamp = (s, m, u) => { dv.setUint16(REC.first + s * REC.stride, m, true); dv.setUint16(REC.first + s * REC.stride + 2, u, true); };
  for (let s = 0; s <= 84; s++) stamp(s, 0x3f2, 1);
  for (let s = 85; s <= 99; s++) stamp(s, 0x3ed, 0);
  for (let s = 100; s <= 124; s++) stamp(s, 0x3f2, 1);
  for (let s = 125; s <= 138; s++) stamp(s, 0x3ed, 0);
  stamp(139, 0x3f2, 1);
  return f;
};

test("writeNativeSave uses an emptied stamped slot, refuses used slots, and preserves the quick save", () => {
  const f = edenLike();
  const slot5 = f.slice(REC.first + 5 * REC.stride, REC.first + 5 * REC.stride + REC.size);
  const slot139 = f.slice(REC.first + 139 * REC.stride, REC.first + 139 * REC.stride + REC.size);
  // a manual save into an emptied stamped slot (85) succeeds
  const out = writeNativeSave(f, rec(), "list", 85);
  assert.equal(out.slot, 85);
  assert.deepEqual([...out.file.subarray(REC.first + 5 * REC.stride, REC.first + 5 * REC.stride + REC.size)], [...slot5], "slot 5 is preserved");
  assert.deepEqual([...out.file.subarray(REC.first + 139 * REC.stride, REC.first + 139 * REC.stride + REC.size)], [...slot139], "the quick slot 139 is preserved");
  // an occupied manual slot is refused
  assert.match(writeNativeSave(f, rec(), "list", 5).error, /occupied/);
  // the occupied quick slot is refused (never overwritten)
  assert.match(writeNativeSave(f, rec(), "quick").error, /occupied/);
});
