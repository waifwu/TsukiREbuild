#!/usr/bin/env node
// native-check.mjs <savedata000> [scripts folder]: does this port still put this file's slots in the story? One short report; exit code 1 if any does not.
// Run it after an update of the port or of the game's scripts, and send the output if a line is not ok. Needs web/assets/scripts (fetch_assets.py --tables).
import { readFileSync, existsSync } from "node:fs";
import { readNativeRecords, pickProfile, profileScore, nativeStop, pathBit } from "../../web/app/js/nativeslots.js";
import { NATIVE_PROFILES } from "../../web/app/js/native-tables.js";
import { SCENE_SCRIPTS } from "../../web/app/js/scene-scripts.js";

const [path, dir = new URL("../../web/assets/scripts/", import.meta.url).pathname] = process.argv.slice(2);
if (!path) { console.error("usage: native-check.mjs <savedata000> [scripts folder]"); process.exit(2); }
const file = new Uint8Array(readFileSync(path));
let bad = 0;
console.log(`profiles: ${NATIVE_PROFILES.map((p) => { const s = profileScore(file, p); return `${p.id} ${s.on}/${s.records} on the path`; }).join("; ") || "none"}`);
const best = pickProfile(file);
if (!best) { console.log("NO profile fits this file: add its build (web-dev/audit/native-slot-import.md)"); process.exit(1); }
console.log(`using ${best.profile.id}`);
const cache = new Map(), script = (i) => cache.get(i) ?? (cache.set(i, existsSync(`${dir}/${i}.json`) ? JSON.parse(readFileSync(`${dir}/${i}.json`, "utf8")) : null), cache.get(i));
let ok = 0;
const recs = readNativeRecords(file, best.profile), per = {};   // per save version: [records, scene on the path, resolved]
for (const r of recs) {
  const cands = SCENE_SCRIPTS[r.scene] || [];
  let why = !r.posB ? "no script position" : !cands.length ? `scene ${r.scene} not in the scene index (build_scene_index.py)` : "";
  let at = null;
  for (const i of cands) { const sc = script(i); if (!sc) { why = `script ${i}.json missing`; continue; } const pc = nativeStop(sc, r); if (pc >= 0) { at = [i, pc, sc.ops[pc][0]]; why = ""; break; } why ||= `no command of scripts ${cands.join("/")} ends at ${r.posB}`; }
  const v = (per[r.version.toString(16)] ||= [0, 0, 0]); v[0]++; v[1] += pathBit(r.vars, r.scene); v[2] += at ? 1 : 0;
  if (at) ok++; else { bad++; console.log(`slot ${String(r.slot).padStart(3)} scene ${r.scene}: NOT ok: ${why}`); }
}
for (const [v, [n, on, res]] of Object.entries(per)) console.log(`version 0x${v}: ${n} records, ${on} with their scene on their path, ${res} resolve to a command${v !== "3f2" ? " (an older version: the importer takes only those on their path)" : ""}`);
console.log(`${ok} of ${recs.length} slots resolve to a command${bad ? ` (${bad} do not)` : ""}`);
process.exit(bad ? 1 : 0);
