// native-manual.js - the saves' native twin (manual and quick; the automatic saves stay JSON-only). The JSON save stays
// authoritative and is written first; this turns the same snapshot into a native record and writes it into the native working
// file (nativefile.js), only when the feature flag is on. A native write that cannot be done — flag off, an occupied slot, a
// missing picture, or a persistence failure — leaves the JSON save alone and is reported, never thrown.
import { snapshotToRecomp } from "./native-adapter.js";
import { assembleNativeRecord } from "./nativesave.js";
import { materializeWorkingFile, loadWorkingFile, writeNativeSave, persistWorkingFile } from "./nativefile.js";
import { isGameSave } from "./gamesave.js";

// The feature flag (a localStorage setting; absent = off). It gates native writes only.
export const NATIVE_SAVING_FLAG = "tsuki.nativeSaving";
export const nativeSavingEnabled = (storage = globalThis.localStorage) => storage.getItem(NATIVE_SAVING_FLAG) === "1";

// Build a native 0x7140 record from a JSON snapshot and the tables it needs: { record } | { error }. `script` carries the
// ops (the snapshot's script, vm.script); `imageInfo` is the gfx.images table; `imageIds` the name -> id table (image_ids.json);
// `profile` the F4 variable tables.
export function buildNativeRecord(snapshot, script, imageInfo, imageIds, profile) {
  const { recomp, error } = snapshotToRecomp(snapshot, script, imageInfo);
  if (error) return { error };
  const { record, error: aerr } = assembleNativeRecord(recomp, profile, imageIds, imageInfo);
  return aerr ? { error: aerr } : { record };
}

// Write a save's native record into the working file and persist it, for any kind. Returns:
//   { ok: true, slot }            the record is written and stored
//   { ok: false, skip }           nothing to do: "flag" (off), "occupied" (the slot is taken), or "no-file" (no progress)
//   { ok: false, error }          the encoding or the persistence failed (the JSON save is unaffected)
// `kind` "list" (a manual save, needs `slot` 0-99) or "quick" (slot 139, only when free). ("auto" is also accepted by the
// allocator, but the app generates no native autosave.) `deps` supplies what the browser holds: the script, the image tables,
// the profile, the imported base, the storage and the database. Never throws.
export async function saveNative(snapshot, kind, slot = null, deps = {}) {
  try {
    const { script, imageInfo, imageIds, profile, base = null, storage = globalThis.localStorage, idb = globalThis.indexedDB } = deps;
    if (!nativeSavingEnabled(storage)) return { ok: false, skip: "flag" };
    const built = buildNativeRecord(snapshot, script, imageInfo, imageIds, profile);
    if (built.error) return { ok: false, error: built.error };
    // The working file accumulates the port's native records across saves: load it, else materialize a fresh one from the
    // imported base and the port's state. (Its system data is re-written by exportSaves at export time, so staleness is fine.)
    let file = await loadWorkingFile(idb);
    if (!file || !isGameSave(file)) {
      file = materializeWorkingFile(base, storage);
      if (!file) return { ok: false, skip: "no-file" };
    }
    const res = writeNativeSave(file, built.record, kind, slot);
    if (res.error) return { ok: false, skip: "occupied" };   // the slot (or the save) could not be written — never overwrite
    const persisted = await persistWorkingFile(res.file, idb);
    if (!persisted) return { ok: false, error: "native persistence failed" };
    return { ok: true, slot: res.slot };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  }
}

// A manual save's native record: slot 0-99.
export const saveManualNative = (snapshot, slot, deps = {}) => saveNative(snapshot, "list", slot, deps);
