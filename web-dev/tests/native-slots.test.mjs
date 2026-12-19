// A slot of the original game as a save of the port (web/app/js/nativeslots.js). node --test web-dev/tests/native-slots.test.mjs
// The fixture is one record (slot 82, "Reunion", 2026-09-25 09:57) of a real savedata000, put into an otherwise empty file. The script of its scene is the
// game's own and is not in the repository: the tests that need it (TSUKI_SCRIPTS=<folder holding 24.json>, or web/assets/scripts) are skipped without it.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { REC, FIXED_VARS, readNativeRecords, nativeStop, nativeSave, nativeSaves, varDiff, listedVars, pathBit, profileScore, pickProfile, profileById } from "../../web/app/js/nativeslots.js";

const FIXTURE_URL = new URL("./fixtures/native-slot-82.bin", import.meta.url);
const hasFixture = existsSync(FIXTURE_URL);
const fixture = hasFixture ? new Uint8Array(readFileSync(FIXTURE_URL)) : new Uint8Array(0);
const NO_FIXTURE = "the golden fixture native-slot-82.bin is not here (regenerate it from a copy of your own save; see web-dev/audit/NATIVE-SAVE-DEVELOPMENT.md)";
const SIZE = 0x3e7000;
const fileWith = (rec, slot) => { const f = new Uint8Array(SIZE); f.set(rec, REC.first + slot * REC.stride); return f; };
const real = fileWith(fixture, 82);
const NO_TABLES = { byte: [], bit: [] };   // the fixed list and the position need no table
const scriptDir = process.env.TSUKI_SCRIPTS || new URL("../../web/assets/scripts/", import.meta.url).pathname;
const script24 = existsSync(`${scriptDir}/24.json`) ? JSON.parse(readFileSync(`${scriptDir}/24.json`, "utf8")) : null;
const script25 = existsSync(`${scriptDir}/25.json`) ? JSON.parse(readFileSync(`${scriptDir}/25.json`, "utf8")) : null;

test("a file with nothing in it gives no records", () => {
  assert.deepEqual(readNativeRecords(new Uint8Array(SIZE), NO_TABLES), []);
  assert.equal(nativeSaves(new Uint8Array(SIZE), { tables: NO_TABLES }), null);
});

test("the fixture's record: slot, date, scene, positions, message", { skip: !hasFixture && NO_FIXTURE }, () => {
  const [r, ...more] = readNativeRecords(real, NO_TABLES);
  assert.equal(more.length, 0);
  assert.equal(r.slot, 82); assert.equal(r.kind, "list"); assert.equal(r.index, 82);
  assert.equal(new Date(r.when).getFullYear(), 2026);
  assert.deepEqual([new Date(r.when).getMonth() + 1, new Date(r.when).getDate(), new Date(r.when).getHours(), new Date(r.when).getMinutes()], [9, 25, 9, 57]);
  assert.equal(r.scene, 65);
  assert.equal(r.vars.F110, 65); assert.equal(r.vars.F022, 23); assert.equal(r.vars.F000, 1);
  assert.equal(r.posA, 2262); assert.equal(r.posB, 2281);
  assert.equal(r.msg, "$002081");
});

test("kinds: manual 0-99, automatic 100-138 from the newest, quick 139", { skip: !hasFixture && NO_FIXTURE }, () => {
  for (const [slot, kind, index] of [[5, "list", 5], [100, "auto", 0], [138, "auto", 38], [139, "quick", 0]]) {
    const [r] = readNativeRecords(fileWith(fixture, slot), NO_TABLES);
    assert.equal(r.kind, kind); assert.equal(r.index, index);
  }
});

test("a record that is not marked used, or a file cut short, is left alone", { skip: !hasFixture && NO_FIXTURE }, () => {
  for (const mark of [0x0000, 0x03ec, 0x03f3]) {   // free, below the oldest version, above the current one
    const f = fileWith(fixture, 82); new DataView(f.buffer).setUint16(REC.first + 82 * REC.stride, mark, true);
    assert.deepEqual(readNativeRecords(f, NO_TABLES), [], `mark ${mark.toString(16)}`);
  }
  const f = fileWith(fixture, 82);
  assert.deepEqual(readNativeRecords(real.subarray(0, REC.first + 82 * REC.stride + 100), NO_TABLES), []);
});

test("the tables put the record's bytes and bits on their variables", { skip: !hasFixture && NO_FIXTURE }, () => {
  const f = fileWith(fixture, 82), s = REC.first + 82 * REC.stride + REC.snap;
  f[s + REC.bytes + 0] = 7; f[s + REC.bytes + 1] = 9;   // two bytes
  f[s + REC.bits] = 0b101;                              // bits 0 and 2
  const [r] = readNativeRecords(f, { byte: [201, 202], bit: [54, 55, 56] });
  assert.equal(r.vars.F201, 7); assert.equal(r.vars.F202, 9);
  assert.equal(r.vars.F054, 1); assert.equal(r.vars.F055, undefined); assert.equal(r.vars.F056, 1);
  assert.ok(listedVars({ byte: [201], bit: [54] }).includes("F201") && listedVars({ byte: [201], bit: [54] }).includes("F110"));
  assert.equal(FIXED_VARS.length, 38);
});

// The script as the game reads it, written by hand: ops 0 and 1 are `_WNTY(1);` (9 characters) and a message the Z command ZM... writes (7 + 11 + 7 = 18).
const small = {
  ops: [["RTST", "65"], ["WNTY", "1"], ["MSG", "$002081"], ["WKST", "F823", "eq", "0"]], zl: { 1: [[1, "LBL"]] }, zm: { 2: 0 },
};
// _RTST(65); = 10, then a label Z command `_ZZ00000(LBL);` = 1+7+1+3+2 = 14, then _WNTY(1); = 9, then the message 18
test("nativeStop: the command ending at the second position and starting after the first", () => {
  const end = 10 + 14 + 9 + 18;
  assert.equal(nativeStop(small, { posA: 10 + 14 + 9 - 1, posB: end, msg: "$002081" }), 2);
  assert.equal(nativeStop(small, { posA: 10 + 14 + 9 - 1, posB: end, msg: "$009999" }), -1, "another message");
  assert.equal(nativeStop(small, { posA: 10 + 14 + 9 - 1, posB: end + 1, msg: "" }), -1, "no command ends there");
  assert.equal(nativeStop(small, { posA: 5, posB: end, msg: "" }), -1, "it does not start there");
  assert.equal(nativeStop(small, { posA: 10 - 1, posB: 10 + 14 + 9, msg: "" }), 1, "the label Z command counts as part of the command");
});

test("varDiff names what differs among the listed variables", () => {
  assert.deepEqual(varDiff({ F001: 1, F002: 5 }, { F001: 1, F002: 4, F003: 2 }, ["F001", "F002", "F003"]), [["F002", 4, 5], ["F003", 2, 0]]);
});

test("a record whose scene is not in the index still resolves via its own script number", { skip: !hasFixture && NO_FIXTURE }, () => {
  const out = nativeSaves(real, { tables: NO_TABLES, scenes: {} });
  assert.equal(out.count, 1);
  assert.deepEqual(out.saves[82].native.scripts, [24], "the record's own script (24) is the candidate");
});

test("a record whose scene is not in the index and has no script number is left out and said", () => {
  assert.match(nativeSave({ scene: 65, scriptNumber: 0, posB: 2262, vars: {}, msg: "" }, {}).why, /scene 65/);
});

test("the save the load goes by", { skip: !hasFixture && NO_FIXTURE }, () => {
  const out = nativeSaves(real, { tables: NO_TABLES, scenes: { 65: [24] } });
  assert.equal(out.count, 1);
  const s = out.saves[82];
  assert.equal(s.script, 24); assert.equal(s.pc, 0); assert.deepEqual(s.layers, []); assert.equal(s.vars.F110, 65);
  assert.deepEqual(s.native, { v: 1, profile: "custom", ver: 0x3f2, slot: 82, scene: 65, scripts: [24], posA: 2262, posB: 2281, msg: "002081" });
  assert.deepEqual(nativeSave({ scene: 65, posB: 0, vars: {} }, { 65: [24] }).why, "no script position");
});

test("script 24 of the game: the record stands at command 140, the message $002081", { skip: !script24 && "the game's script 24 is not here" }, () => {
  const n = { posA: 2262, posB: 2281, msg: "$002081" };
  const pc = nativeStop(script24, n);
  assert.equal(pc, 140);
  assert.deepEqual(script24.ops[pc], ["MSG", "$002081"]);
  assert.equal(nativeStop(script24, { ...n, msg: "$000001" }), -1);
});

// ---- the script-number fallback (scene 65 "Reunion" runs into scene 333 "Eldest Son's Room" on a keep-current jump) ----------------------
test("nativeSave tries the record's own script (25) before the scene index's (24)", () => {
  const out = nativeSave({ scene: 65, scriptNumber: 25, posB: 7583, vars: { F110: 65 }, when: 0, version: 0x3f2, slot: 86, msg: "$002310" }, { 65: [24] });
  assert.deepEqual(out.save.native.scripts, [25, 24]);
  assert.equal(out.save.script, 25);
});

test("nativeSave keeps the scene-index scripts when the record's own script is already there", () => {
  const out = nativeSave({ scene: 65, scriptNumber: 24, posB: 2281, vars: { F110: 65 }, when: 0, version: 0x3f2, slot: 82, msg: "$002081" }, { 65: [24] });
  assert.deepEqual(out.save.native.scripts, [24], "no duplicate is added");
});

test("script 25: the TsukiREbuild-generated record stands at command 56 ($002290)", { skip: !script25 && "the game's script 25 is not here" }, () => {
  assert.equal(nativeStop(script25, { posA: 1002, posB: 1017, msg: "$002290" }), 56);
});

test("script 25: the Eden-resaved record stands at command 444 ($002310)", { skip: !script25 && "the game's script 25 is not here" }, () => {
  assert.equal(nativeStop(script25, { posA: 7564, posB: 7583, msg: "$002310" }), 444);
});

// ---- the vm's side (vm.js), on stand-ins: these are the methods themselves, not the whole machine ------------------------------------------------
const { VM } = await import("../../web/app/js/vm.js");
const vmWith = (extra) => Object.assign({ lineVar: (k) => k, vars: {}, applyWindow() {}, nativeRun: null }, extra);

test("a question is answered from the record's own variable", () => {
  const vm = vmWith({ nativeRun: { vars: { F100: 7 }, answers: [], diverged: [] } });
  const rows = [{ value: 3 }, { value: 7 }, { value: 9, locked: false }];
  assert.equal(VM.prototype.nativeAnswer.call(vm, "F100", rows), 1);
  assert.deepEqual(vm.nativeRun.answers, [["F100", 1]]);
  assert.deepEqual(vm.nativeRun.diverged, []);
});

test("a question the record has no answer for takes the first open row and is reported", () => {
  const vm = vmWith({ nativeRun: { vars: {}, answers: [], diverged: [] } });
  assert.equal(VM.prototype.nativeAnswer.call(vm, "F100", [{ value: 3, locked: true }, { value: 4 }]), 1);
  assert.deepEqual(vm.nativeRun.diverged, ["F100=0"]);
});

test("at the record's command the variables become the record's, and the difference is kept", () => {
  const vm = vmWith({ pc: 140, vars: { F110: 65, F201: 4, F999: 1 }, nativeRun: { vars: { F110: 65, F201: 5 }, listed: ["F110", "F201", "F999"], answers: [], diverged: [] } });
  const log = console.warn; console.warn = () => {};
  try { VM.prototype.finishNative.call(vm); } finally { console.warn = log; }
  assert.deepEqual(vm.vars, { F110: 65, F201: 5 });   // F999 is listed and the record has none: zeroed, as a native load does
  assert.equal(vm.nativeRun, null);
  assert.deepEqual(vm.nativeResult.diff, [["F201", 5, 4], ["F999", 0, 1]]);
});

test("resolveNative takes the first script the record stands in, and remembers it", async () => {
  const scripts = { 3: { name: "wrong", ops: [["RTST", "65"]] }, 24: { name: "right", ops: small.ops, zl: small.zl, zm: small.zm } };
  let asked = 0;
  const vm = vmWith({ getScript: async (i) => { asked++; return scripts[i]; } });
  const n = { scene: 65, scripts: [3, 24], posA: 10 + 14 + 9 - 1, posB: 10 + 14 + 9 + 18, msg: "$002081" };
  const found = await VM.prototype.resolveNative.call(vm, n);
  assert.deepEqual([found.script, found.pc, found.name], [24, 2, "right"]);
  const before = asked;
  await VM.prototype.resolveNative.call(vm, n);
  assert.equal(asked, before, "the second look comes from the memory");
  assert.equal(await VM.prototype.resolveNative.call(vm, { ...n, scene: 66, scripts: [3] }), null);
});

// ---- records of an older save version (mark 0x3ed: a real file of 2022 has 30 of them among 59 that carry the mark) ------------------------------------
const marked = (f, slot, mark) => { new DataView(f.buffer).setUint16(REC.first + slot * REC.stride, mark, true); return f; };

test("an older version's record with a date and a scene is read, and its version kept", { skip: !hasFixture && NO_FIXTURE }, () => {
  const f = marked(fileWith(fixture, 5), 5, 0x3ed);
  const [r] = readNativeRecords(f, NO_TABLES);
  assert.equal(r.slot, 5); assert.equal(r.version, 0x3ed); assert.equal(r.scene, 65); assert.equal(r.msg, "$002081");
  assert.equal(readNativeRecords(fileWith(fixture, 82), NO_TABLES)[0].version, 0x3f2);
});

test("an older version's empty record (only the mark) is not a save", () => {
  const f = new Uint8Array(SIZE); marked(f, 7, 0x3ed);
  assert.deepEqual(readNativeRecords(f, NO_TABLES), []);
  assert.equal(nativeSaves(f, { tables: NO_TABLES, scenes: { 65: [24] } }), null);
});

test("an older record is imported only when its own variables put its scene on its path", { skip: !hasFixture && NO_FIXTURE }, () => {
  const A9 = { id: "A", byte: [209], bit: [] };
  const good = marked(fileWith(fixture, 5), 5, 0x3ed), bad = marked(fileWith(fixture, 5), 5, 0x3ed);
  good[REC.first + 5 * REC.stride + REC.snap + REC.bytes] = 0b10;
  const ok = nativeSaves(good, { tables: A9, scenes: { 65: [24] } });
  assert.equal(ok.count, 1); assert.equal(ok.saves[5].native.ver, 0x3ed);
  const no = nativeSaves(bad, { tables: A9, scenes: { 65: [24] } });
  assert.equal(no.count, 0); assert.match(no.left[0].why, /version 1005.*scene 65/);
});

test("older records do not decide which profile fits: the current version's do", { skip: !hasFixture && NO_FIXTURE }, () => {
  const f = fileWith(fixture, 82); f[REC.first + 82 * REC.stride + REC.snap + REC.bytes] = 0b10;   // current record fits A
  f.set(fixture, REC.first + 3 * REC.stride); marked(f, 3, 0x3ed);                                   // an older one that does not
  assert.deepEqual(profileScore(f, { id: "A", byte: [209], bit: [] }), { records: 1, on: 1 });
  assert.equal(pickProfile(f, [{ id: "A", byte: [209], bit: [] }]).profile.id, "A");
  const onlyOld = marked(fileWith(fixture, 3), 3, 0x3ed);   // no current record: the older ones are all there is
  assert.deepEqual(profileScore(onlyOld, { id: "A", byte: [209], bit: [] }), { records: 1, on: 0 });
});

// ---- which build's tables a file goes with (the profiles) ------------------------------------------------------------------------------------------
// Scene 65's path bit is F209 (201 + 65 / 8), bit 1 (65 % 8). A profile that puts the snapshot's first byte on F209 sees it; one that puts it elsewhere does not.
const withByte = (b) => { const f = fileWith(fixture, 82); f[REC.first + 82 * REC.stride + REC.snap + REC.bytes] = b; return f; };
const A = { id: "A", byte: [209], bit: [] }, B = { id: "B", byte: [300], bit: [] };

test("pathBit reads F201 + scene / 8, bit scene % 8", () => {
  assert.equal(pathBit({ F209: 0b10 }, 65), 1); assert.equal(pathBit({ F209: 0b01 }, 65), 0); assert.equal(pathBit({}, 65), 0);
});

test("the profile whose tables put the path where the file has it is the one picked", { skip: !hasFixture && NO_FIXTURE }, () => {
  const f = withByte(0b10);
  assert.deepEqual(profileScore(f, A), { records: 1, on: 1 });
  assert.deepEqual(profileScore(f, B), { records: 1, on: 0 });
  assert.equal(pickProfile(f, [B, A]).profile.id, "A");
  assert.equal(pickProfile(f, [A, B]).profile.id, "A");
});

test("no profile that fits: nothing is imported, and it is said", { skip: !hasFixture && NO_FIXTURE }, () => {
  const f = withByte(0), warn = console.warn; let said = "";
  console.warn = (...a) => { said = a.join(" "); };
  try {
    assert.equal(pickProfile(f, [A, B]), null);
    const out = nativeSaves(f, { profiles: [A, B], scenes: { 65: [24] } });
    assert.equal(out.count, 0); assert.equal(out.profile, null); assert.equal(out.left[0].slot, -1);
    assert.match(out.left[0].why, /no variable table fits.*A, B/);
    assert.match(said, /no variable table fits/);
  } finally { console.warn = warn; }
});

test("with no profiles at all, a file of records is refused; a file with no records is not an error", { skip: !hasFixture && NO_FIXTURE }, () => {
  const warn = console.warn; console.warn = () => {};
  try {
    assert.equal(nativeSaves(withByte(0b10), { profiles: [], scenes: { 65: [24] } }).count, 0);
    assert.equal(nativeSaves(new Uint8Array(SIZE), { profiles: [A] }), null);
  } finally { console.warn = warn; }
});

test("the chosen profile is imported with, and its name is kept in the save", { skip: !hasFixture && NO_FIXTURE }, () => {
  const out = nativeSaves(withByte(0b10), { profiles: [B, A], scenes: { 65: [24] } });
  assert.equal(out.profile, "A"); assert.equal(out.count, 1);
  assert.equal(out.saves[82].native.profile, "A"); assert.equal(out.saves[82].vars.F209, 2);
  assert.equal(profileById("A", [B, A]), A); assert.equal(profileById("Z", [B, A]), null);
  assert.deepEqual(listedVars(null).slice(0, 3), ["F000", "F001", "F002"], "a save of a profile that is gone still has the fixed list");
});

// The two builds share the byte table, so the path check cannot tell them apart; the record version marker each writes does (0x3f2 F4B3318D, 0x3ed 94A8CBEE).
test("the profile for the file's record version is picked when both fit", { skip: !hasFixture && NO_FIXTURE }, () => {
  const V94 = { id: "94A8CBEE", ver: 0x3ed, byte: [209], bit: [] };
  const VF4 = { id: "F4B3318D", ver: 0x3f2, byte: [209], bit: [28] };
  assert.equal(pickProfile(withByte(0b10), [V94, VF4]).profile.id, "F4B3318D");
  assert.equal(pickProfile(marked(withByte(0b10), 82, 0x3ed), [V94, VF4]).profile.id, "94A8CBEE");
});

test("F028 is read from a record through the F4B3318D profile and listed", { skip: !hasFixture && NO_FIXTURE }, () => {
  const VF4 = { id: "F4B3318D", ver: 0x3f2, byte: [], bit: [28] };
  const f = fileWith(fixture, 82);
  f[REC.first + 82 * REC.stride + REC.snap + REC.bits] |= 1;   // the profile's first (only) bit variable is F028
  const [r] = readNativeRecords(f, VF4);
  assert.equal(r.vars.F028, 1);
  assert.ok(listedVars(VF4).includes("F028"));
});

// ---- the import (savefile.js), with the profiles the repository holds (build_native_tables.py) ---------------------------------------------------
const { NATIVE_PROFILES } = await import("../../web/app/js/native-tables.js");
test("importing the file gives the slot as a save, with the record's variables", { skip: !pickProfile(real, NATIVE_PROFILES) && "no profile of the repository fits the fixture" }, async () => {
  const { carriedSaves } = await import("../../web/app/js/savefile.js");
  const out = await carriedSaves(real);
  assert.equal(out.count, 1);
  assert.equal(out.saves[82].native.scene, 65);
  assert.equal(out.saves[82].vars.F110, 65);
});
