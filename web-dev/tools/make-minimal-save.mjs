#!/usr/bin/env node
// make-minimal-save.mjs <savedata000> [--out DIR] [--slot N]: a SYNTHETIC save file holding one minimal native record.
//
// Phase B experiment: read a known-good record from a real save (default slot 82, "Reunion"), and write a fresh savedata000 whose only
// used record is that record reduced to the minimum fields the port can encode today: the header, the script positions, the variables
// (fixed 38 + byte 274 + bit 42), the message id and the date. The two 0x19b8 layer blocks, the delay/effect/audio/text state and the
// history block are all zero. The source is only read; the output goes only to DIR/savedata000.
//
// Usage:
//   node web-dev/tools/make-minimal-save.mjs "/path/to/your/savedata000" --out ./eden-test
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { readNativeRecords, REC } from "../../web/app/js/nativeslots.js";
import { NATIVE_PROFILES } from "../../web/app/js/native-tables.js";
import { buildSnapshot, encodeRecord, writeNativeRecord, FILE_SIZE, HISTORY, HISTORY_SIZE } from "../../web/app/js/nativesave.js";
import { writeSystem } from "../../web/app/js/gamesave.js";

const args = process.argv.slice(2);
const opt = (name, or) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : or; };
const out = opt("--out", "./eden-test");
const slot = Number(opt("--slot", "82"));
const source = args[0];
if (!source) { console.error("usage: make-minimal-save.mjs <savedata000> [--out DIR] [--slot N]"); process.exit(2); }

const profile = NATIVE_PROFILES.find((p) => p.id === "F4B3318D");
if (!profile) { console.error("F4B3318D profile not found in native-tables.js"); process.exit(1); }

const src = new Uint8Array(readFileSync(source));
const records = readNativeRecords(src, profile);
const r = records.find((x) => x.slot === slot);
if (!r) { console.error(`slot ${slot} is not a used record in ${source}`); process.exit(1); }

const snapshot = buildSnapshot({ vars: r.vars, profile, posA: r.posA, posB: r.posB, msg: r.msg });
// Preserve, verbatim from the source record (Phase C experiment):
//  - the snapshot header 0x00-0x50 (script number, Z code, positions, leading words),
//  - the layer state 0x50-0x3402 (the two 0x19b8 layer blocks + the state header at 0x33c0),
//  - the saved-page region 0x3684-0x3aa8 (message id + page text + text-window/audio state),
//  - the history block 0x3ab0-0x7138 (the page rebuild reads it, 0x5b760).
// The variables 0x3402-0x35b5 are written by the encoder; the voice/task/effect fields 0x35b5-0x3684 stay zero.
const srcBase = REC.first + slot * REC.stride;
snapshot.set(src.subarray(srcBase + REC.snap, srcBase + REC.snap + 0x50), 0);
snapshot.set(src.subarray(srcBase + REC.snap + 0x50, srcBase + REC.snap + REC.fixed), 0x50);
snapshot.set(src.subarray(srcBase + REC.snap + REC.msg, srcBase + HISTORY), REC.msg);
const history = src.subarray(srcBase + HISTORY, srcBase + HISTORY + HISTORY_SIZE);
const record = encodeRecord({ marker: REC.used, used: 1, ringCount: 1, snapshot, history, when: r.when });

// A fresh save file: a brand-new system header (valid config, no progress), 139 empty records, the minimal record in slot 0.
// scene 485 "started" is set so the title shows its normal menu (Continue / Load) instead of skipping straight to New Game; it does not touch the record.
const file = new Uint8Array(FILE_SIZE);
file.set(writeSystem({ flow: { started: [485] } }), 0);
const outFile = writeNativeRecord(file, 0, record, { newest: 0, lastSlot: 0 });

mkdirSync(out, { recursive: true });
writeFileSync(`${out}/savedata000`, outFile);

const when = new Date(r.when);
const summary = {
  source: { slot, scene: r.scene, posA: r.posA, posB: r.posB, msg: r.msg, date: when.toISOString(), vars: Object.keys(r.vars).length },
  output: { path: `${out}/savedata000`, size: outFile.length, recordSlot: 0 },
};
writeFileSync(`${out}/summary.json`, JSON.stringify(summary, null, 2) + "\n");

console.log(`slot ${slot}: scene ${r.scene}, msg ${r.msg}, posA ${r.posA}, posB ${r.posB}, ${Object.keys(r.vars).length} variables, date ${when.toISOString()}`);
console.log(`wrote ${out}/savedata000 (${outFile.length} bytes); one record in slot 0, system header fresh, 139 empty records`);
console.log(`summary: ${out}/summary.json`);
