// The original game's save slots (savedata000's 140 records) as saves of this port, so that they show in LOAD GAME and can be resumed.
// What a record holds that is used here (web-dev/audit/native-slot-import.md): the date, the story variables (the snapshot's fixed list and its two
// variable tables), the id of the message it stands at, and where in the scene's script that is (two byte positions into the script written as the game
// reads it). What it does not give is the picture: the snapshot's layer state blocks are the engine's own and are not decoded. So the slot is put back by
// running its scene at once up to the command it stands at (vm.js nativeRun), answering the scene's questions from the record's own variables, and
// then the variables are put to what the record has. Checked against the record at each step; a slot that cannot be is left out and said.
import { NATIVE_PROFILES } from "./native-tables.js";
import { SCENE_SCRIPTS } from "./scene-scripts.js";

// `used` is the current save version's mark; `oldest` the first of the older ones (0x3ed, 1005, is in a real file of 2022: those records hold real saves, the game
// writing the version into the mark; its other fields were found to be where the current version has them). A record of an older version is only taken
// when it has a date and a scene (the empty ones carry the mark too) and its own variables put its scene on its path (nativeSaves).
export const REC = { first: 0x1800, stride: 0x7200, count: 140, size: 0x7140, used: 0x3f2, oldest: 0x3ed, snap: 8, fixed: 0x3402, bits: 0x3482, bytes: 0x3489, msg: 0x3684, date: 0x7138 };
// the snapshot's fixed list, as variable numbers (native 0x5baf0: the same in every build seen)
export const FIXED_VARS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 22, 991, 985, 954, 966, 965, 964, 931, 932, 933, 934, 935, 936, 937, 938, 939,
  859, 860, 861, 862, 863, 864, 865, 866, 867, 868, 869, 110, 1122];
export const varName = (n) => `F${String(n).padStart(3, "0")}`;
const LAST_VAR = 1200;

// The used records of the file: { slot, kind, index, when, vars, scene, scriptNumber, posA, posB, msg }. kind: "list" (slots 0-99), "auto" (100-138, index from the
// newest), "quick" (139). tables: { byte: [variable numbers], bit: [...] } of the game's build (build_native_tables.py).
export function readNativeRecords(file, tables) {
  if (!tables || !(file instanceof Uint8Array)) return [];
  const out = [];
  for (let n = 0; n < REC.count; n++) {
    const b = REC.first + n * REC.stride;
    if (b + REC.size > file.length) break;
    const dv = new DataView(file.buffer, file.byteOffset + b, REC.size);
    const version = dv.getUint16(0, true);
    if (version < REC.oldest || version > REC.used) continue;
    const s = REC.snap, vars = {};
    const put = (k, v) => { if (v) vars[varName(k)] = v; };
    FIXED_VARS.forEach((k, i) => put(k, dv.getInt16(s + REC.fixed + 2 * i, true)));
    tables.byte.forEach((k, i) => { if (k >= 0 && k <= LAST_VAR) put(k, dv.getUint8(s + REC.bytes + i)); });
    tables.bit.forEach((k, i) => { if (k >= 0 && k <= LAST_VAR) put(k, (dv.getUint8(s + REC.bits + (i >> 3)) >> (i & 7)) & 1); });
    let msg = "";
    for (let i = 0; i < 16; i++) { const c = dv.getUint8(s + REC.msg + i); if (c < 0x20 || c > 0x7e) break; msg += String.fromCharCode(c); }
    const year = dv.getUint16(REC.date, true), at = (o) => dv.getUint8(REC.date + o);
    const when = new Date(year, at(2) - 1, at(3), at(4), at(5), at(6)).getTime();
    const real = year >= 2000 && year <= 2100 && dv.getUint32(s + 0x10, true) > 0 && (vars.F110 || 0) > 0 && vars.F110 < 576;
    if (version !== REC.used && !real) continue;   // an older version's empty record: only the mark is there
    out.push({
      slot: n, version, kind: n < 100 ? "list" : n < 139 ? "auto" : "quick", index: n < 100 ? n : n < 139 ? n - 100 : 0, when: Number.isFinite(when) ? when : 0, vars, scene: vars.F110 || 0,
      scriptNumber: dv.getUint16(s + 0x18, true),
      posA: dv.getUint32(s + 8, true), posB: dv.getUint32(s + 0x10, true), msg: /^\$\d+$/.test(msg) ? msg : "",
    });
  }
  return out;
}

// Where in a script (the port's { ops, zl, zm }) a record stands: the index of the command whose end is its second position and whose start is the
// first plus one, the script written as the game reads it, `_NAME(args);` with a message's name the Z command's seven characters and each label
// Z command's own length put back (web-dev/tools/slot_positions.py: holds for every record of a real file). -1 when it stands nowhere (not this script),
// or when the command is a message other than the record's.
export function nativeStop(script, n) {
  const { ops = [], zl = {}, zm = {} } = script || {};
  let off = 0;
  for (let k = 0; k < ops.length; k++) {
    const first = off;
    for (const z of zl[k] || []) off += 1 + 7 + 1 + String(z[1] ?? "").length + 2;
    const start = off, o = ops[k];
    off += 1 + (k in zm ? 7 : String(o[0]).length) + 1 + o.slice(1).join(",").length + 2;
    if (off === n.posB && (start === n.posA + 1 || first === n.posA + 1)) {
      // (the id is kept without its $: cleanSave takes names only)
      const id = n.msg && `$${String(n.msg).replace(/^\$/, "")}`;
      if (id && (o[0] === "MSG" || o[0] === "MSAD") && !String(o[1] ?? "").includes(id)) return -1;
      return k;
    }
    if (off > n.posB) break;
  }
  return -1;
}

// Every variable the record's lists cover (what a load gives back, the rest being zeroed).
export function listedVars(tables) {
  const k = new Set(FIXED_VARS);
  for (const n of [...(tables?.byte || []), ...(tables?.bit || [])]) if (n >= 0 && n <= LAST_VAR) k.add(n);
  return [...k].map(varName);
}

// The variables a run to the record's command leaves differently from the record's own, among those the record lists: [name, record's, run's].
export function varDiff(run, record, listed) {
  const out = [];
  for (const k of listed) { const a = record[k] || 0, b = run[k] || 0; if (a !== b) out.push([k, a, b]); }
  return out;
}

// One record as a save of the port. The place in the script is not found yet (it needs the script: vm.resolveNative), so script / pc / layers are what
// cleanSave (savefile.js) asks of a save and `native` is what the load goes by. `scenes`: scene number -> the scripts that hold it (scene-scripts.js).
export function nativeSave(r, scenes = SCENE_SCRIPTS, profile = "custom") {
  const fromScene = scenes[r.scene] || [];
  // The record's own script (snapshot +0x18) is tried first: the scene (F110) can differ from the script's scene on a "keep current" jump
  // (e.g. 65 -> 333), where the scene index would otherwise name the wrong script. A zero script number means none, so the scene-index
  // scripts remain the fallback.
  const scripts = r.scriptNumber > 0 && !fromScene.includes(r.scriptNumber) ? [r.scriptNumber, ...fromScene] : fromScene;
  if (!scripts.length) return { why: `scene ${r.scene} is not in the scene index` };
  if (!r.posB) return { why: "no script position" };
  return { save: { script: scripts[0], pc: 0, name: "native", layers: [], vars: r.vars, when: r.when,
    native: { v: 1, profile, ver: r.version, slot: r.slot, scene: r.scene, scripts, posA: r.posA, posB: r.posB, msg: r.msg.replace(/^\$/, "") } } };
}

// Which build's variable tables a file goes with. The record layout is the same in every build seen; only the tables that say which variable each byte / bit
// of the snapshot is can differ (web-dev/audit/native-profiles.json, one per build, made by build_native_tables.py). A file has no build id, so each profile
// is tried and scored by a fact the file itself holds: the scene a record stands in has its bit on the record's own path (F201 + scene / 8, bit scene % 8).
export const pathBit = (vars, scene) => ((vars[varName(201 + (scene >> 3))] || 0) >> (scene & 7)) & 1;
export const MIN_FIT = 0.9;
export function profileScore(file, profile) {
  const all = readNativeRecords(file, profile).filter((r) => r.scene > 0 && r.scene < 576);
  const cur = all.filter((r) => r.version === REC.used), recs = cur.length ? cur : all;   // older records do not decide it (they may differ)
  return { records: recs.length, on: recs.filter((r) => pathBit(r.vars, r.scene)).length };
}
export function pickProfile(file, profiles = NATIVE_PROFILES) {
  // The record layout is the same in every build seen; only the marker each build writes distinguishes its records (0x3f2 the current
  // version's, 0x3ed the older one's). The path self-check cannot tell the builds apart (it reads the byte table, which is shared), so
  // where a profile is marked with the version it writes, only that profile is tried against a file of that version.
  const versions = new Set(readNativeRecords(file, { byte: [], bit: [] }).map((r) => r.version));
  const current = versions.has(REC.used) ? REC.used : [...versions][0];
  const cands = profiles.filter((p) => p.ver === current);
  const list = cands.length ? cands : profiles;   // (a profile without a ver: still tried, for an older data file)
  let best = null;
  for (const profile of list) {
    const sc = profileScore(file, profile);
    if (sc.records && sc.on / sc.records >= MIN_FIT && (!best || sc.on / sc.records > best.score.on / best.score.records)) best = { profile, score: sc };
  }
  return best;
}
export const profileById = (id, profiles = NATIVE_PROFILES) => profiles.find((p) => p.id === id) || null;

// { saves: { slot: save }, autosaves: [save], quick, count, left: [{ slot, why }], profile } of a file's native records, or null where there are none.
// `tables` (a { byte, bit }) skips the choice of profile.
export function nativeSaves(file, { tables = null, profiles = NATIVE_PROFILES, scenes = SCENE_SCRIPTS } = {}) {
  const out = { saves: {}, autosaves: [], quick: null, count: 0, left: [], profile: null };
  let id = "custom";
  if (!tables) {
    const used = readNativeRecords(file, { byte: [], bit: [] }).length;   // records the game marked used (the fixed list needs no table)
    if (!used) return null;
    const best = pickProfile(file, profiles);
    if (!best) {
      const why = `no variable table fits this file (${profiles.length} known: ${profiles.map((p) => p.id).join(", ") || "none"}); see web-dev/audit/native-slot-import.md`;
      console.warn("native slots:", why);
      return { ...out, left: [{ slot: -1, why }] };
    }
    tables = best.profile; id = best.profile.id;
  }
  out.profile = id;
  for (const r of readNativeRecords(file, tables)) {
    if (r.version !== REC.used && !pathBit(r.vars, r.scene)) { out.left.push({ slot: r.slot, why: `version ${r.version}: its variables do not put scene ${r.scene} on its path` }); continue; }
    const { save, why } = nativeSave(r, scenes, id);
    if (!save) { out.left.push({ slot: r.slot, why }); continue; }
    if (r.kind === "list") out.saves[r.index] = save;
    else if (r.kind === "auto") out.autosaves[r.index] = save;
    else out.quick = save;
    out.count++;
  }
  out.autosaves = out.autosaves.filter(Boolean);
  return out.count || out.left.length ? out : null;
}
