// nativefile.js - the native savedata000 the port maintains while it plays: the file its own native records are written
// into. It is kept apart from the last imported file (savefile.js `base`, which stays pristine) under its own IndexedDB
// key, so that unrelated Eden records and system data survive byte-for-byte and nothing the game wrote is ever clobbered.
//
// The file is materialized from the imported base (its records and system data preserved) with the port's own system data
// written over them; every save then writes one record into a genuinely free slot of a COPY — a slot that is occupied (the
// game's, an earlier import's, or one the port itself wrote earlier) is never reused. The slot choice and the metadata
// updates are pure (the input is never changed); persistence to IndexedDB is best-effort and reported, so a failure there
// can never disturb the JSON saves (which stay authoritative).
import { GAME, isGameSave } from "./gamesave.js";
import { exportSaves, keepBase } from "./savefile.js";
import { FILE_SIZE, allocateSlot, writeNativeRecord, setLastSlot, setNewest, newestRecord } from "./nativesave.js";
import { REC } from "./nativeslots.js";

// The IndexedDB key the working file lives under (the imported base stays under savefile.js's FILE_NAME). Same database
// and store as savefile.js, so both share the one browser database.
export const WORKING_KEY = "savedata000.native";
const DB = "tsuki.files", STORE = "files";

// ---- IndexedDB (best-effort: every helper resolves false/null where the browser has no database or refuses the write) ----
function database(idb) {
  return new Promise((done, fail) => {
    const open = idb.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onsuccess = () => done(open.result);
    open.onerror = () => fail(open.error);
  });
}
async function dbPut(key, value, idb) {
  try {
    const db = await database(idb);
    await new Promise((done, fail) => {
      const t = db.transaction(STORE, "readwrite");
      t.objectStore(STORE).put(value, key);
      t.oncomplete = done;
      t.onerror = () => fail(t.error);
      t.onabort = () => fail(t.error);
    });
    db.close();
    return true;
  } catch { return false; }
}
async function dbGet(key, idb) {
  try {
    const db = await database(idb);
    const got = await new Promise((done, fail) => {
      const r = db.transaction(STORE).objectStore(STORE).get(key);
      r.onsuccess = () => done(r.result);
      r.onerror = () => fail(r.error);
    });
    db.close();
    return got ?? null;
  } catch { return null; }
}
async function dbDrop(key, idb) {
  try {
    const db = await database(idb);
    await new Promise((done, fail) => {
      const t = db.transaction(STORE, "readwrite");
      t.objectStore(STORE).delete(key);
      t.oncomplete = done;
      t.onerror = () => fail(t.error);
      t.onabort = () => fail(t.error);
    });
    db.close();
    return true;
  } catch { return false; }
}

// ---- the working file -------------------------------------------------------------------------------------------------
// A fresh working file: the imported base's records and system data (preserved byte-for-byte) with the port's own system
// data written over them (exportSaves), or null when the game has not been played here. `base` is the last imported file
// (savefile.js loadBase), or null.
export function materializeWorkingFile(base = null, storage = globalThis.localStorage) {
  return exportSaves(storage, base);
}

// Write one native record into a genuinely free slot of a COPY of `file` and return the copy. `kind`:
//   "list"  a manual save: `requestedSlot` 0-99 must be free, else { error } (the caller skips the native record silently)
//   "auto"  an automatic save: the first free slot 100-138, opportunistic — it never rotates or overwrites an occupied slot
//   "quick" the quick save: slot 139, only when free
// An occupied slot (whatever wrote it) is never reused; the result is { error } and `file` is unchanged. On success the
// documented system fields are updated: lastSlot for a manual save, and newest (recomputed by date over slots 0-138) for a
// manual or automatic one. Pure — the input is never modified.
export function writeNativeSave(file, record, kind, requestedSlot = null) {
  if (!(file instanceof Uint8Array) || file.length !== FILE_SIZE) return { error: `writeNativeSave: the file is ${file?.length ?? "not a Uint8Array"} bytes, not ${FILE_SIZE} (0x3e7000)` };
  if (!(record instanceof Uint8Array) || record.length !== REC.size) return { error: `writeNativeSave: the record is ${record?.length ?? "not a Uint8Array"} bytes, not ${REC.size} (0x7140)` };
  const alloc = allocateSlot(file, kind, requestedSlot);
  if (alloc.error) return alloc;                       // occupied (or no free slot): the caller keeps the JSON save, skips this
  let out;
  try { out = writeNativeRecord(file, alloc.slot, record); }   // a copy; only the slot's stride changes
  catch (e) { return { error: e.message }; }
  if (kind === "list") out = setLastSlot(out, alloc.slot);
  if (kind === "list" || kind === "auto") out = setNewest(out, newestRecord(out));
  return { file: out, slot: alloc.slot };
}

// Load the working file kept under WORKING_KEY, or null (none stored, or the browser has no database).
export async function loadWorkingFile(idb = globalThis.indexedDB) {
  const got = await dbGet(WORKING_KEY, idb);
  return got instanceof Uint8Array ? got : got ? new Uint8Array(got) : null;
}

// Persist the working file. Returns true when it is stored, false otherwise — the caller reports the failure (the JSON
// saves are never involved).
export async function persistWorkingFile(file, idb = globalThis.indexedDB) {
  if (!(file instanceof Uint8Array) || file.length !== FILE_SIZE) return false;
  return await dbPut(WORKING_KEY, file, idb);
}

// Replace the working file (an import): validate the bytes first, and only persist once they are a real savedata000. The
// previous working file stays in place until a valid one has been stored. Returns { ok: true, file } or { ok: false, error }.
export async function replaceWorkingFile(bytes, idb = globalThis.indexedDB) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== GAME.size) return { ok: false, error: "not the game's save file (savedata000)" };
  if (!isGameSave(bytes)) return { ok: false, error: "that save file is empty or damaged" };
  const ok = await dbPut(WORKING_KEY, bytes, idb);
  return ok ? { ok: true, file: bytes } : { ok: false, error: "the browser would not store the native file" };
}

// An import's native side, done as one consistent step: replace the working file first (validated and stored), and only
// once it is safely in place swap the imported base too. That ordering guarantees an import never leaves a new base paired
// with an old working file, which later native saves would otherwise read as if it were this save file's records. Returns
// { ok: true } or { ok: false, error }; on a failure both the previous base and the previous working file are left in place.
export async function importNativeFile(bytes, idb = globalThis.indexedDB) {
  const replaced = await replaceWorkingFile(bytes, idb);
  if (!replaced.ok) return replaced;                       // the working file was not stored: keep the old base too
  const kept = await keepBase(bytes, idb);
  return kept ? { ok: true } : { ok: false, error: "the browser would not store the imported base" };
}

// Drop the working file (when the imported base is removed). Returns true when it is gone.
export async function dropWorkingFile(idb = globalThis.indexedDB) {
  return await dbDrop(WORKING_KEY, idb);
}
