// A native record written by the port (web/app/js/nativesave.js): the pure encoder, the safe container writer and the image-id table.
// node --test web-dev/tests/native-write.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { REC, readNativeRecords, nativeStop } from "../../web/app/js/nativeslots.js";
import { FILE_SIZE, NEWEST, LAST_SLOT, SNAPSHOT_SIZE, HISTORY, HISTORY_SIZE, encodeDate, encodePositions, encodeVariables, buildSnapshot, encodeRecord, readRecord, writeNativeRecord, decodeDate, decodeRecord, BUILD_ID, IMAGE_SHA256, isTargetBuild, allocateSlot, slotFree, newestRecord, setNewest, setLastSlot, rotateAutosave, MISSING_NATIVE_FIELDS, nativeSaveMissing, manualNativeSave, zCodeOf, zIndexOf, encodeVoice, encodeHeader, rebuildSnapshot, decodeAudio, encodeAudio, encodeAudioFromRecomp, decodePage, encodePage, encodePageFromRecomp, assembleNativeRecord, TEXT_STATE, DELAY_SLOTS, PAGE_SIZE, decodeLayers, encodeLayers, encodeLayersFromRecomp, encodeLayerBlocks, encodeLayerBlockNeutral, encodeLayerBlocksNeutral, decodeLayerBlock, encodeLayerBlock, LAYER_COUNT, LAYER_FIELDS, LAYER_BLOCK, LAYER_BLOCK_0, LAYER_BLOCK_1, MOTION_SLOTS } from "../../web/app/js/nativesave.js";
import { NATIVE_PROFILES } from "../../web/app/js/native-tables.js";

const hasGolden = [82, 83, 84].every((s) => existsSync(new URL(`./fixtures/native-slot-${s}.bin`, import.meta.url)));
const NO_FIXTURE = "the golden fixtures native-slot-{82,83,84}.bin are not here (regenerate them from a copy of your own save; see web-dev/audit/NATIVE-SAVE-DEVELOPMENT.md)";

const file = () => new Uint8Array(FILE_SIZE);
// The same small script as native-slots.test.mjs: _RTST(65); = 10, a label Z command `_ZZ00000(LBL);` = 14, _WNTY(1); = 9, the message 18.
const small = { ops: [["RTST", "65"], ["WNTY", "1"], ["MSG", "$002081"], ["WKST", "F823", "eq", "0"]], zl: { 1: [[1, "LBL"]] }, zm: { 2: 0 } };

test("the position encoder writes what nativeStop reads, command and label forms", () => {
  // op 2 (the message): posA = start - 1, posB = end
  const m = encodePositions(small, 2);
  assert.equal(m.posA, 10 + 14 + 9 - 1); assert.equal(m.posB, 10 + 14 + 9 + 18);
  assert.equal(nativeStop(small, { ...m, msg: "$002081" }), 2);
  // op 1 (a command with a label Z command before it)
  const w = encodePositions(small, 1);
  assert.equal(w.posA, 24 - 1); assert.equal(w.posB, 10 + 14 + 9);
  assert.equal(nativeStop(small, { ...w, msg: "" }), 1);
});

test("the variables round-trip through the snapshot and the importer's reader", () => {
  const profile = { id: "T", byte: [201, 202, 100], bit: [54, 28, 1118] };
  const vars = { F110: 65, F022: 23, F201: 5, F202: 200, F100: 250, F054: 1, F028: 1, F1118: 1 };
  const snapshot = buildSnapshot({ vars, profile, posA: 2262, posB: 2281, msg: "$002081" });
  const rec = encodeRecord({ snapshot, when: new Date(2024, 0, 2, 3, 4, 5) });
  const out = writeNativeRecord(file(), 82, rec);
  const [r] = readNativeRecords(out, profile);
  assert.equal(r.slot, 82); assert.equal(r.scene, 65);
  assert.equal(r.posA, 2262); assert.equal(r.posB, 2281); assert.equal(r.msg, "$002081");
  assert.equal(new Date(r.when).getFullYear(), 2024);
  assert.deepEqual(r.vars, { F110: 65, F022: 23, F201: 5, F202: 200, F100: 250, F054: 1, F028: 1, F1118: 1 });
});

test("a variable the profile lists but the state does not hold is written 0 and dropped by the reader", () => {
  const profile = { id: "T", byte: [201], bit: [28] };
  const snapshot = buildSnapshot({ vars: { F201: 7 }, profile, posA: 0, posB: 10, msg: "" });
  const rec = encodeRecord({ snapshot, when: new Date(2024, 0, 2, 3, 4, 5) });
  const [r] = readNativeRecords(writeNativeRecord(file(), 82, rec), profile);
  assert.equal(r.vars.F201, 7);
  assert.equal(r.vars.F028, undefined);
});

test("assembling a record from a real fixture's raw parts reproduces its bytes exactly", { skip: !hasGolden && NO_FIXTURE }, () => {
  const fixture = new Uint8Array(readFileSync(new URL("./fixtures/native-slot-82.bin", import.meta.url)));
  assert.equal(fixture.length, REC.stride);
  const marker = fixture[0] | (fixture[1] << 8), used = fixture[2] | (fixture[3] << 8), ring = fixture[4] | (fixture[5] << 8);
  const snapshot = fixture.subarray(REC.snap, HISTORY);
  const history = fixture.subarray(HISTORY, HISTORY + HISTORY_SIZE);
  const rec = encodeRecord({ marker, used, ringCount: ring, snapshot, history, when: new Date(2026, 8, 25, 9, 57, 8) });
  assert.deepEqual([...rec], [...fixture.subarray(0, REC.size)]);
});

test("the date is the game's: year u16, month/day/hour/minute/second, one pad byte", () => {
  const b = encodeDate(new Date(2026, 8, 25, 9, 57, 8));
  assert.deepEqual([...b], [2026 & 255, 2026 >> 8, 9, 25, 9, 57, 8, 0]);
});

test("the writer works on a copy and changes only the slot, its padding and the asked system fields", () => {
  const f = file();
  const sentinel = 0xab; for (let i = 0; i < REC.first; i++) f[i] = sentinel;   // system data, outside newest/lastSlot
  const other = REC.first + 7 * REC.stride; f[other] = 0x5a;                    // an unrelated record's byte
  const before = f.slice();
  const rec = encodeRecord({ snapshot: buildSnapshot({ vars: {}, profile: { byte: [], bit: [] }, posA: 0, posB: 0, msg: "" }), when: new Date(2024, 0, 1, 0, 0, 0) });
  const out = writeNativeRecord(f, 3, rec, { newest: 100, lastSlot: 22 });
  assert.ok(f.every((v, i) => v === before[i]), "the input is not changed");
  assert.deepEqual([...out.subarray(REC.first + 3 * REC.stride, REC.first + 3 * REC.stride + REC.size)], [...rec]);
  assert.ok(out.subarray(REC.first + 3 * REC.stride + REC.size, REC.first + 3 * REC.stride + REC.stride).every((v) => v === 0), "padding zeroed");
  assert.equal(out[other], 0x5a, "an unrelated record is untouched");
  for (let i = 0; i < REC.first; i++) if (i !== NEWEST && i !== NEWEST + 1 && i !== LAST_SLOT && i !== LAST_SLOT + 1) assert.equal(out[i], sentinel, `system byte ${i} untouched`);
  assert.equal(out[NEWEST] | (out[NEWEST + 1] << 8), 100);
  assert.equal(out[LAST_SLOT] | (out[LAST_SLOT + 1] << 8), 22);
});

test("the writer refuses a used slot (flag 1) and reuses an emptied (stamped) slot", () => {
  const rec = encodeRecord({ snapshot: buildSnapshot({ vars: {}, profile: { byte: [], bit: [] }, posA: 0, posB: 0, msg: "" }), when: new Date(2024, 0, 1, 0, 0, 0) });
  const occupy = (slot, marker, used) => { const f = file(); new DataView(f.buffer).setUint16(REC.first + slot * REC.stride, marker, true); new DataView(f.buffer).setUint16(REC.first + slot * REC.stride + 2, used, true); return f; };
  // a used slot (flag 1) is never overwritten, whatever its version marker
  assert.throws(() => writeNativeRecord(occupy(5, 0x3f2, 1), 5, rec), /holds a save/);
  assert.throws(() => writeNativeRecord(occupy(6, 0x3ed, 1), 6, rec), /holds a save/, "a used older-version record is never overwritten");
  // an emptied slot (used flag 0) is reusable whatever its marker, and is stamped with the current marker on write
  const out = writeNativeRecord(occupy(7, 0x3ed, 0), 7, rec);
  assert.equal(new DataView(out.buffer).getUint16(REC.first + 7 * REC.stride, true), 0x3f2, "the slot takes the current marker");
  assert.equal(new DataView(out.buffer).getUint16(REC.first + 7 * REC.stride + 2, true), 1);
  assert.throws(() => writeNativeRecord(new Uint8Array(FILE_SIZE - 1), 0, rec), /0x3e7000/);
  assert.throws(() => writeNativeRecord(file(), 140, rec), /out of range/);
  assert.throws(() => writeNativeRecord(file(), 0, new Uint8Array(1)), /0x7140/);
});

test("readRecord returns the slot's record and rejects a wrong file or slot", () => {
  const f = file();
  assert.equal(readRecord(f, 0).length, REC.size);
  assert.throws(() => readRecord(new Uint8Array(10), 0), /0x3e7000/);
  assert.throws(() => readRecord(f, 140), /out of range/);
});

test("image_ids.json maps the solid colours and the IMG series to the name-table index", async () => {
  const ids = JSON.parse(readFileSync(new URL("../../web/assets/image_ids.json", import.meta.url), "utf8"));
  assert.equal(ids.BLACK, 0); assert.equal(ids.YELLOW, 6); assert.equal(ids.IMG0000, 7); assert.equal(ids.IMG0001, 8); assert.equal(ids.IMG5029, 14712);
  const values = Object.values(ids);
  assert.equal(new Set(values).size, values.length, "ids are unique");
  assert.ok(values.every((v) => Number.isInteger(v) && v >= 0));
});

// ---- Phase D1: golden round-trip --------------------------------------------------------------------------------------------------------
const F4 = NATIVE_PROFILES.find((p) => p.id === "F4B3318D");
const golden = (slot) => new Uint8Array(readFileSync(new URL(`./fixtures/native-slot-${slot}.bin`, import.meta.url)));

test("decode -> re-encode of the three golden records is byte-for-byte identical", { skip: !hasGolden && NO_FIXTURE }, () => {
  for (const slot of [82, 83, 84]) {
    const fixture = golden(slot);
    assert.equal(fixture.length, REC.stride);
    const record = fixture.subarray(0, REC.size);
    const d = decodeRecord(record, F4);
    assert.equal(d.marker, 0x3f2, `slot ${slot} is the current build's record`);
    const out = encodeRecord({ marker: d.marker, used: d.used, ringCount: d.ringCount, snapshot: rebuildSnapshot(d, F4), history: d.history, date: d.date.raw });
    assert.deepEqual([...out], [...record], `slot ${slot} round-trips byte-for-byte`);
  }
});

test("Stage 1: the header and voice are recreated from decoded state, not copied", { skip: !hasGolden && NO_FIXTURE }, () => {
  for (const slot of [82, 83, 84]) {
    const d = decodeRecord(golden(slot).subarray(0, REC.size), F4);
    const h = encodeHeader({ ...d.header, flag1e: d.headerRaw[0x1e], flag1f: d.headerRaw[0x1f], musicSe: encodeAudio(decodeAudio(d.headerRaw)) });
    assert.deepEqual([...h], [...d.headerRaw], `slot ${slot} header recreated`);
    // the Z command's block and index round-trip through the packed zCurrent
    const zCurrent = d.header.zCode * 256 + d.header.zIndex;
    assert.equal(zCodeOf(zCurrent), d.header.zCode); assert.equal(zIndexOf(zCurrent), d.header.zIndex);
    // the voice field: -1 (none) or 0x01000000 | n
    if (d.voice < 0) assert.equal(encodeVoice(null), -1);
    else assert.equal(encodeVoice(d.voice & 0xffffff), d.voice);
  }
});

test("Stage 2: the music and SE slots are recreated from decoded state", { skip: !hasGolden && NO_FIXTURE }, () => {
  for (const slot of [82, 83, 84]) {
    const d = decodeRecord(golden(slot).subarray(0, REC.size), F4);
    assert.deepEqual([...encodeAudio(decodeAudio(d.headerRaw))], [...d.headerRaw.subarray(0x22, 0x50)], `slot ${slot} music/SE round-trip`);
  }
  const a82 = decodeAudio(decodeRecord(golden(82).subarray(0, REC.size), F4).headerRaw);
  assert.equal(a82.music, 59); assert.equal(a82.musicVol, 100);
  assert.ok(a82.se.every((v) => v === 0xffff), "slot 82 has no SE loop playing");
  assert.equal(a82.reserved, 0);
});

test("Stage 2: the recomp audio snapshot maps to the native music fields; SE stays none until a name->number table exists", () => {
  const out = encodeAudioFromRecomp({ bgm: { n: 59, vol: 1, loop: true }, se: [{ ch: 3, name: "SE0001", vol: 1 }], lastMusic: 100 });
  const dv = new DataView(out.buffer);
  assert.equal(dv.getUint16(0, true), 59, "music number");
  assert.equal(dv.getUint16(2, true), 100, "last music volume");
  assert.equal(dv.getUint16(4 + 2 * 3, true), 0xffff, "the SE channel is left none, not guessed");
});

test("Stage 3: the saved page decodes to the current message id and the previous lines' ids", { skip: !hasGolden && NO_FIXTURE }, () => {
  const d82 = decodeRecord(golden(82).subarray(0, REC.size), F4);
  assert.deepEqual(d82.page.ids, ["$002081", "002019", "001928", ""]);
  assert.equal(d82.page.msgId, "$002081");
  assert.deepEqual(d82.page.lines, ["002019", "001928", ""]);
  const d83 = decodeRecord(golden(83).subarray(0, REC.size), F4);
  assert.deepEqual(d83.page.ids, ["$001740", "k", "1549", "", "00725$000726", ""]);
  const d84 = decodeRecord(golden(84).subarray(0, REC.size), F4);
  assert.deepEqual(d84.page.ids, ["$001929", "001927$001928", ""]);
});

test("Stage 3: encodePage reproduces the id run of each golden record, not copied bytes", { skip: !hasGolden && NO_FIXTURE }, () => {
  for (const slot of [82, 83, 84]) {
    const d = decodeRecord(golden(slot).subarray(0, REC.size), F4);
    const run = encodePage({ ids: d.page.ids });
    assert.deepEqual([...run], [...d.snapshot.subarray(REC.msg, REC.msg + run.length)], `slot ${slot} id run re-created`);
    assert.equal(d.page.rest.length, PAGE_SIZE - run.length, `slot ${slot} rest is the zero tail after the run`);
  }
});

test("Stage 3: the page region is 512 bytes and ends where the delay state begins", { skip: !hasGolden && NO_FIXTURE }, () => {
  assert.equal(PAGE_SIZE, 0x200);
  assert.equal(TEXT_STATE, 0x3884);
  assert.equal(DELAY_SLOTS, 0x3914);
  for (const slot of [82, 83, 84]) {
    const d = decodeRecord(golden(slot).subarray(0, REC.size), F4);
    assert.equal(d.page.rest.length + encodePage({ ids: d.page.ids }).length, PAGE_SIZE, `slot ${slot} page ids + rest = 512 bytes`);
    assert.equal(d.textState.length, DELAY_SLOTS - TEXT_STATE);
    assert.equal(d.delaySlots.length, SNAPSHOT_SIZE - DELAY_SLOTS);
  }
});

test("Stage 3: the recomp save maps to the current message id only, previous lines not guessed", () => {
  const p = encodePageFromRecomp({ msgId: 2081 });
  assert.deepEqual([...p], [..."$002081\0"].map((c) => c.charCodeAt(0)), "a numeric id becomes $nnnnnn");
  assert.deepEqual([...encodePageFromRecomp({ msgId: "$002081" })], [...p], "a $nnnnnn id is kept");
  assert.deepEqual([...encodePageFromRecomp({ msgId: "" })], [0], "no id gives an empty run, not a guess");
});

test("Stage 4: the layer region splits into two 0x19b8 blocks and the motion slots", () => {
  assert.equal(LAYER_BLOCK, 0x19b8);
  assert.equal(LAYER_BLOCK_0, 0x50);
  assert.equal(LAYER_BLOCK_1, 0x1a08);
  assert.equal(MOTION_SLOTS, 0x33c0);
  assert.equal(LAYER_BLOCK_0 + 2 * LAYER_BLOCK, MOTION_SLOTS);
  assert.equal(REC.fixed - MOTION_SLOTS, 0x42, "8 motion slots (64 bytes) + one u16");
});

test("Stage 4: decodeLayers -> encodeLayers round-trips each golden record's layer region byte-for-byte", { skip: !hasGolden && NO_FIXTURE }, () => {
  for (const slot of [82, 83, 84]) {
    const d = decodeRecord(golden(slot).subarray(0, REC.size), F4);
    assert.equal(d.layers.block0.layers.length, LAYER_COUNT);
    assert.equal(d.layers.block0.raw.length, LAYER_BLOCK);
    assert.equal(d.layers.block1.layers.length, LAYER_COUNT);
    assert.equal(d.layers.block1.raw.length, LAYER_BLOCK);
    assert.equal(d.layers.motionSlots.length, REC.fixed - MOTION_SLOTS);
    assert.deepEqual([...encodeLayers(d.layers)], [...d.snapshot.subarray(LAYER_BLOCK_0, REC.fixed)], `slot ${slot} layer region re-created`);
  }
});

test("Stage 4: the layer blocks are non-trivial in the golden records, so a zeroed block would differ", { skip: !hasGolden && NO_FIXTURE }, () => {
  for (const slot of [82, 83, 84]) {
    const d = decodeRecord(golden(slot).subarray(0, REC.size), F4);
    assert.ok(d.layers.block0.raw.some((v) => v !== 0), `slot ${slot} block 0 is not empty`);
    assert.ok(d.layers.block1.raw.some((v) => v !== 0), `slot ${slot} block 1 is not empty`);
  }
});

test("Stage 4: the recomp layer list cannot be mapped without a raw template or an image table", () => {
  assert.equal(encodeLayersFromRecomp([{ id: 0, image: "BG0001", x: 0, y: 0 }]), null, "no raw template -> null");
  const tpl = new Uint8Array(LAYER_BLOCK);
  assert.equal(encodeLayersFromRecomp([{ id: 0, image: "BG0001", x: 0, y: 0 }], tpl), null, "no image table -> null");
});

// ---- Phase D3b Step 3: encodeLayersFromRecomp ----------------------------------------------------------------------------------------
const rawBlock0 = (slot) => decodeRecord(golden(slot).subarray(0, REC.size), F4).snapshot.subarray(LAYER_BLOCK_0, LAYER_BLOCK_1);
const S_IDS = { IMG0597: 604, IMG0116: 123, IMG0116_03_03: 4293 };
// The image records the neutral encoder reads for the pivot point (0x374/0x414, 0x16d6/0x16d8): [stored width, stored height, flag,
// pivot fraction x, pivot fraction y, ...]. These are the vm.js `gfx.images` shape (transform.js imageSize/defaultPivot); the pivot
// fractions default to the centre (0.5).
const S_INFO = {
  IMG0597: [1380, 820, 1],
  IMG0116: [2560, 1440, 1],
  IMG0116_03_03: [2576, 1456, 1],
};

test("D3b: encodeLayersFromRecomp maps the confirmed fields and they decode back correctly", { skip: !hasGolden && NO_FIXTURE }, () => {
  const layers = [
    { id: 0, image: "IMG0597", x: 240, y: 136, alpha: 255, rot: 0, link: -1, parent: -1 },      // background
    { id: 2, image: "IMG0116", x: 195, y: 200, alpha: 255, rot: -1063 },                          // character, tilted
    { id: 5, image: "IMG0116", blurX: 3, blurY: 3, x: 150, y: 196, alpha: 0 },                    // blurred variant (transparent)
  ];
  const out = encodeLayersFromRecomp(layers, rawBlock0(82), S_IDS);
  assert.ok(out instanceof Uint8Array && out.length === LAYER_BLOCK);
  const d = decodeLayerBlock(out).layers;
  assert.equal(d[0].image, 604); assert.equal(d[0].x, 120); assert.ok(Math.abs(d[0].y - 90.66666412353516) < 1e-5);
  assert.equal(d[0].alpha, 255); assert.equal(d[0].rot, 0); assert.equal(d[0].link, -1); assert.equal(d[0].sbas, 0xffff);
  assert.equal(d[2].image, 123); assert.equal(d[2].x, 97.5); assert.equal(d[2].rot, -1063); assert.equal(d[2].alpha, 255);
  assert.equal(d[5].image, 4293, "the blur suffix resolves to IMG0116_03_03"); assert.equal(d[5].alpha, 0);
});

test("D3b: encodeLayersFromRecomp preserves every unknown byte of the raw template", { skip: !hasGolden && NO_FIXTURE }, () => {
  const tpl = rawBlock0(82);
  const before = decodeLayerBlock(tpl);
  const out = encodeLayersFromRecomp([{ id: 0, image: "IMG0597", x: 240, y: 136, alpha: 255, rot: 0 }], tpl, S_IDS);
  const after = decodeLayerBlock(out);
  assert.deepEqual([...after.raw], [...before.raw], "unknown bytes are untouched");
  // the unsupported (unmapped) fields of untouched layers are preserved, e.g. zoom and pivot of layer 0
  assert.equal(after.layers[0].zoomX, before.layers[0].zoomX);
  assert.equal(after.layers[0].zoomY, before.layers[0].zoomY);
  assert.equal(after.layers[0].pivotX, before.layers[0].pivotX);
  assert.equal(after.layers[0].soxyX, before.layers[0].soxyX);
});

test("D3b: encodeLayersFromRecomp returns null rather than write an invalid block", { skip: !hasGolden && NO_FIXTURE }, () => {
  const tpl = rawBlock0(82);
  assert.equal(encodeLayersFromRecomp([{ id: 99, image: "IMG0597", x: 0, y: 0 }], tpl, S_IDS), null, "out-of-range layer index");
  assert.equal(encodeLayersFromRecomp([{ id: 0, image: "UNKNOWN_IMG", x: 0, y: 0 }], tpl, S_IDS), null, "image not in the table");
  assert.equal(encodeLayersFromRecomp([{ id: 0, image: "IMG0116", blurX: 99, blurY: 99 }], tpl, S_IDS), null, "blur variant not in the table");
  assert.equal(encodeLayersFromRecomp([{ id: 0, image: "IMG0597", x: 0, y: 0 }], new Uint8Array(10), S_IDS), null, "wrong-size template");
});

// ---- Phase D3b Step 4: encodeLayerBlocks (two-block construction) ---------------------------------------------------------------------
const rawBlocks = (slot) => {
  const s = decodeRecord(golden(slot).subarray(0, REC.size), F4).snapshot;
  return { block0: s.subarray(LAYER_BLOCK_0, LAYER_BLOCK_1), block1: s.subarray(LAYER_BLOCK_1, MOTION_SLOTS) };
};

test("D3b Step 4: encodeLayerBlocks writes the committed and live values independently", { skip: !hasGolden && NO_FIXTURE }, () => {
  const committed = [{ id: 0, image: "IMG0597", x: 240, y: 136, alpha: 255, rot: 0 }];   // settled
  const live = [{ id: 0, image: "IMG0597", x: 260, y: 140, alpha: 128, rot: 0 }];        // mid-transition
  const { block0, block1 } = encodeLayerBlocks(committed, live, rawBlocks(82), S_IDS);
  const d0 = decodeLayerBlock(block0).layers, d1 = decodeLayerBlock(block1).layers;
  assert.equal(d0[0].x, 120); assert.equal(d1[0].x, 130, "committed and live x differ (240 vs 260 -> 120 vs 130)");
  assert.equal(d0[0].alpha, 255); assert.equal(d1[0].alpha, 128, "committed and live alpha differ");
  assert.equal(d0[0].image, 604); assert.equal(d1[0].image, 604, "the shared image is the same in both");
});

test("D3b Step 4: template layers absent from the recomp state are cleared, not left stale", { skip: !hasGolden && NO_FIXTURE }, () => {
  // slot 82's template has layers 0 (IMG0597) and 2-6 (IMG0116 / its blur); the recomp now only has layer 0
  const only0 = [{ id: 0, image: "IMG0597", x: 240, y: 136, alpha: 255, rot: 0 }];
  const { block0, block1 } = encodeLayerBlocks(only0, only0, rawBlocks(82), S_IDS);
  for (const b of [block0, block1]) {
    const d = decodeLayerBlock(b).layers;
    assert.equal(d[0].image, 604, "the kept layer stays");
    for (const i of [2, 3, 4, 5, 6]) assert.equal(d[i].image, -1, `stale layer ${i} is cleared to inactive`);
  }
});

test("D3b Step 4: an already-inactive slot stays inactive", { skip: !hasGolden && NO_FIXTURE }, () => {
  const only0 = [{ id: 0, image: "IMG0597", x: 240, y: 136, alpha: 255, rot: 0 }];
  const { block0 } = encodeLayerBlocks(only0, only0, rawBlocks(82), S_IDS);
  const d = decodeLayerBlock(block0).layers;
  assert.equal(d[1].image, -1, "slot 1 was and stays inactive");
});

test("D3b Step 4: encodeLayerBlocks preserves the unknown bytes of both templates", { skip: !hasGolden && NO_FIXTURE }, () => {
  const t = rawBlocks(82);
  const b0 = decodeLayerBlock(t.block0), b1 = decodeLayerBlock(t.block1);
  const committed = [{ id: 0, image: "IMG0597", x: 240, y: 136, alpha: 255, rot: 0 }];
  const live = [{ id: 0, image: "IMG0597", x: 260, y: 140, alpha: 128, rot: 0 }];
  const { block0, block1 } = encodeLayerBlocks(committed, live, t, S_IDS);
  assert.deepEqual([...decodeLayerBlock(block0).raw], [...b0.raw], "block 0 unknown bytes untouched");
  assert.deepEqual([...decodeLayerBlock(block1).raw], [...b1.raw], "block 1 unknown bytes untouched");
});

test("D3b Step 4: encodeLayerBlocks returns null when safe construction is impossible", { skip: !hasGolden && NO_FIXTURE }, () => {
  const one = [{ id: 0, image: "IMG0597", x: 0, y: 0 }];
  assert.equal(encodeLayerBlocks(one, one, null, S_IDS), null, "no templates");
  assert.equal(encodeLayerBlocks(one, one, { block0: new Uint8Array(LAYER_BLOCK), block1: new Uint8Array(5) }, S_IDS), null, "bad live template");
  assert.equal(encodeLayerBlocks(one, one, rawBlocks(82)), null, "no image table");
  assert.equal(encodeLayerBlocks([{ id: 99, image: "IMG0597" }], [], rawBlocks(82), S_IDS), null, "out-of-range index");
});

// ---- Phase D3c: template-independent layer construction -------------------------------------------------------------------------------
test("D3c: the neutral path reconstructs confirmed fields and applies the proven defaults", () => {
  const out = encodeLayerBlockNeutral([{ id: 0, image: "IMG0116", x: 200, y: 150, alpha: 200, rot: 500, link: -1, parent: -1 }], S_IDS, S_INFO);
  assert.ok(out instanceof Uint8Array && out.length === LAYER_BLOCK);
  const d = decodeLayerBlock(out).layers;
  assert.equal(d[0].image, 123); assert.equal(d[0].x, 100); assert.equal(d[0].y, 100);   // 200*0.5, 150*2/3
  assert.equal(d[0].alpha, 200); assert.equal(d[0].rot, 500);
  assert.equal(d[0].zoomX, 640); assert.equal(d[0].zoomY, 362);                            // default zx/zy = 1000
  assert.equal(d[0].pivotX, (-640) & 0xffff); assert.equal(d[0].pivotY, (-362) & 0xffff);  // pivot = -zoom (s16)
  assert.equal(d[0].soxyX, 0); assert.equal(d[0].soxyY, 0); assert.equal(d[0].zoomMode, 1000);
  assert.equal(d[0].link, -1); assert.equal(d[0].sbas, 0xffff);
  assert.equal(out[0x7c], 0xff, "blend default -1");
  assert.equal(d[1].image, -1, "an unlisted slot stays inactive");
});

test("D3c: zoom and pivot are the picture's own pivot point, not the script zx/zy", () => {
  // IMG0597 is stored 1380 x 820 with a centre pivot: the point is 345 x 206 whatever the script's zx/zy say.
  const out = encodeLayerBlockNeutral([{ id: 0, image: "IMG0597", x: 240, y: 136, zx: 539, zy: 569 }], S_IDS, S_INFO);
  const d = decodeLayerBlock(out).layers;
  assert.equal(d[0].zoomX, 345); assert.equal(d[0].zoomY, 206);
  assert.equal(d[0].pivotX, (-345) & 0xffff); assert.equal(d[0].pivotY, (-206) & 0xffff);
});

test("D3c: the pivot point follows image dimensions and pivot fraction (full-screen, portrait, blurred, off-centre)", () => {
  const ids = { IMG0116: 123, IMG0084: 901, IMG0116_03_03: 902, ARU_L_07_04_N04: 903 };
  const info = {
    IMG0116: [2560, 1440, 1],                        // full-screen centre -> 640 x 362
    IMG0084: [2560, 2880, 1],                        // portrait centre -> 640 x 724
    IMG0116_03_03: [2576, 1456, 1],                  // blurred variant centre -> 644 x 366
    ARU_L_07_04_N04: [690, 2125, 1, 0.46809, 0.49263], // off-centre pivot -> 161 x 526
  };
  const expect = {
    IMG0116: [640, 362],
    IMG0084: [640, 724],
    IMG0116_03_03: [644, 366],
    ARU_L_07_04_N04: [161, 526],
  };
  for (const [name, [zx, zy]] of Object.entries(expect)) {
    const out = encodeLayerBlockNeutral([{ id: 0, image: name, x: 0, y: 0, alpha: 255 }], ids, info);
    assert.ok(out, `${name} encodes`);
    const d = decodeLayerBlock(out).layers;
    assert.equal(d[0].zoomX, zx, `${name} zoomX`); assert.equal(d[0].zoomY, zy, `${name} zoomY`);
    assert.equal(d[0].pivotX, (-zx) & 0xffff, `${name} pivotX`); assert.equal(d[0].pivotY, (-zy) & 0xffff, `${name} pivotY`);
  }
});

test("D3c: L, M and S size classes encode with their own pivot point", () => {
  const ids = { ARU_L_07_04_N04: 903, Z20_M_50_01_A00_10_00: 904, VRV_S_27_05_A00: 905 };
  const info = {
    // [stored w, h, flag, pivot fraction x, y, pivot cut x, y]; VRV_S's imageSizes exception (table 886 x 322.67 vs
    // stored 887 x 324) is folded into its fractions exactly as vm.js folds it.
    ARU_L_07_04_N04: [690, 2125, 1, 0.46809, 0.49263, 0.000967, 0.000225],
    Z20_M_50_01_A00_10_00: [474, 326, 1, 0.4993, 0.49898, 0.001406, 0.00479],
    VRV_S_27_05_A00: [887, 324, 1, 0.8006 * 886 / 887, 0.4876 * 322.67 / 324, 0.001505, 0.000639],
  };
  const expect = { ARU_L_07_04_N04: [161, 526], Z20_M_50_01_A00_10_00: [118, 81], VRV_S_27_05_A00: [354, 79] };
  for (const [name, [zx, zy]] of Object.entries(expect)) {
    const out = encodeLayerBlockNeutral([{ id: 0, image: name, x: 0, y: 0, alpha: 255 }], ids, info);
    assert.ok(out, `${name} encodes`);
    const d = decodeLayerBlock(out).layers;
    assert.equal(d[0].zoomX, zx, `${name} zoomX`); assert.equal(d[0].zoomY, zy, `${name} zoomY`);
    assert.equal(d[0].pivotX, (-zx) & 0xffff, `${name} pivotX`); assert.equal(d[0].pivotY, (-zy) & 0xffff, `${name} pivotY`);
  }
});

test("D3c: the pivot-cut correction lands the exact whole unit (off-by-one guard)", () => {
  // The system.json pivot fractions are rounded to 5 decimals, so a raw truncate is one unit off when the pivot is very
  // close to a whole unit. Subtracting the pivot cut (info[5]/info[6]) first lands it exactly.
  const ids = { ARU_L_07_00_N01: 903, VRV_M_00_03_A04: 904 };
  const info = {
    ARU_L_07_00_N01: [670, 2131, 1, 0.55633, 0.4939, 0, 0.000861],
    VRV_M_00_03_A04: [788, 1266, 1, 0.52797, 0.5, 0.001695, 0.000143],
  };
  const expect = { ARU_L_07_00_N01: [186, 528], VRV_M_00_03_A04: [207, 318] };
  for (const [name, [zx, zy]] of Object.entries(expect)) {
    const out = encodeLayerBlockNeutral([{ id: 0, image: name, x: 0, y: 0, alpha: 255 }], ids, info);
    assert.ok(out, `${name} encodes`);
    const d = decodeLayerBlock(out).layers;
    assert.equal(d[0].zoomX, zx, `${name} zoomX`); assert.equal(d[0].zoomY, zy, `${name} zoomY`);
  }
});

test("D3c: images whose catalog entry was missing (IMG2229/IMG2161) encode from the image-table size", () => {
  const ids = { IMG2229: 2236, IMG2161: 2168, IMG2229_02_02: 6910, IMG2161_05_05: 6820 };
  const info = {
    // The base images were absent from the catalog (their textures are not in the packs); their stored size comes from
    // the engine image table (+0x2c/+0x30 = 765 x 767.574 and 875 x 527.917), stored = size x [2, 720/362]. The blurred
    // variants keep their own (already-catalogued) size and off-centre pivots from system.json.
    IMG2229: [1530, 1527, 1, 0.5, 0.5, 0.000654, 0.001025],
    IMG2161: [1750, 1050, 1, 0.5, 0.5, 0.000571, 0.001815],
    IMG2229_02_02: [1546, 1543, 1, 0.49978, 0.5, 0.000431, 0.001043],
    IMG2161_05_05: [1766, 1066, 1, 0.49981, 0.49969, 0.000378, 0.001517],
  };
  const expect = { IMG2229: [382, 383], IMG2161: [437, 263], IMG2229_02_02: [386, 387], IMG2161_05_05: [441, 267] };
  for (const [name, [zx, zy]] of Object.entries(expect)) {
    const out = encodeLayerBlockNeutral([{ id: 0, image: name, x: 0, y: 0, alpha: 255 }], ids, info);
    assert.ok(out, `${name} encodes`);
    const d = decodeLayerBlock(out).layers;
    assert.equal(d[0].zoomX, zx, `${name} zoomX`); assert.equal(d[0].zoomY, zy, `${name} zoomY`);
    assert.equal(d[0].pivotX, (-zx) & 0xffff, `${name} pivotX`); assert.equal(d[0].pivotY, (-zy) & 0xffff, `${name} pivotY`);
  }
});

test("D3c: a picture without image metadata cannot be encoded (no guess)", () => {
  assert.equal(encodeLayerBlockNeutral([{ id: 0, image: "IMG0116", x: 0, y: 0 }], S_IDS), null, "no imageInfo table");
  assert.equal(encodeLayerBlockNeutral([{ id: 0, image: "IMG0116", x: 0, y: 0 }], S_IDS, {}), null, "image not in imageInfo");
});

test("D3c: the neutral block holds proven defaults, so no scene-specific value can leak in", () => {
  const out = encodeLayerBlockNeutral([{ id: 2, image: "IMG0116", x: 0, y: 0, alpha: 255 }], S_IDS, S_INFO);
  for (let L = 0; L < LAYER_COUNT; L++) {
    assert.equal(out[0x7c + L], 0xff, `layer ${L} blend = -1`);
    assert.equal(out[0xb6c + 2 * L], 0, `layer ${L} border = 0`);
    assert.equal(out[0xbbc + L], 0, `layer ${L} flag = 0`);
    assert.equal(out[0x54 + L], 0, `layer ${L} constant-zero field = 0`);
    for (let k = 0; k < 4; k++) assert.equal(out[0xa2c + 8 * L + 2 * k], 0, `layer ${L} clip[${k}] = 0`);
  }
});

test("D3c: the neutral block sets the block header and the proven per-layer constants", () => {
  const out = encodeLayerBlockNeutral([{ id: 0, image: "IMG0597", x: 0, y: 0, alpha: 255 }], S_IDS, S_INFO);
  assert.equal(out[0x00], 0xff); assert.equal(out[0x01], 0xff, "block header = 0xffff (leading image none)");
  assert.equal(out[0x19ac], 0x78, "block flag = 120");
  for (let L = 0; L < LAYER_COUNT; L++) {
    assert.equal(out[0x4b4 + 2 * L], 0xe8); assert.equal(out[0x4b4 + 2 * L + 1], 0x03, `layer ${L} zoom table = 1000`);
    assert.equal(out[0x784 + 2 * L], 0xff); assert.equal(out[0x784 + 2 * L + 1], 0xff, `layer ${L} field = -1`);
    assert.equal(out[0x8ec + 2 * L], 0xff); assert.equal(out[0x8ec + 2 * L + 1], 0xff, `layer ${L} field = -1`);
    const b = 0x1454 + 0x10 * L;
    assert.equal(out[b], 0); assert.equal(out[b + 1], 0); assert.equal(out[b + 2], 0x80); assert.equal(out[b + 3], 0x3f, `layer ${L} scale factor = 1.0`);
    assert.equal(out[b + 4], 0); assert.equal(out[b + 5], 0); assert.equal(out[b + 6], 0x80); assert.equal(out[b + 7], 0x3f, `layer ${L} scale factor 2 = 1.0`);
    const p = 0x16da + 0x12 * L;
    assert.equal(out[p], 0xff); assert.equal(out[p + 1], 0xff); assert.equal(out[p + 2], 0xff, `layer ${L} 6-byte state = ff ff ff`);
    assert.equal(out[p + 3], 0); assert.equal(out[p + 4], 0); assert.equal(out[p + 5], 0, `layer ${L} 6-byte state tail = 00 00 00`);
  }
});

test("D3c: encodeLayerBlocksNeutral keeps committed and live blocks independent", () => {
  const committed = [{ id: 0, image: "IMG0116", x: 240, y: 136, alpha: 255, rot: 0 }];
  const live = [{ id: 0, image: "IMG0116", x: 260, y: 140, alpha: 128, rot: 0 }];
  const { block0, block1 } = encodeLayerBlocksNeutral(committed, live, S_IDS, S_INFO);
  const d0 = decodeLayerBlock(block0).layers, d1 = decodeLayerBlock(block1).layers;
  assert.equal(d0[0].x, 120); assert.equal(d1[0].x, 130);
  assert.equal(d0[0].alpha, 255); assert.equal(d1[0].alpha, 128);
  assert.equal(d0[0].image, 123); assert.equal(d1[0].image, 123);
});

test("D3c: panel fields (clip/border/frame) encode the confirmed STCH-argument mapping", () => {
  const out = encodeLayerBlockNeutral([{ id: 2, image: "IMG0116", x: 0, y: 0, alpha: 255, clip: [-10, -176, 642, 1431], border: 15, frame: 1 }], S_IDS, S_INFO);
  // clip is 4 x u16 at 0xa2c, stride 8; x/y are signed (two's complement), width/height are rounded down to even.
  const c = (o) => out[o] | (out[o + 1] << 8);
  assert.equal(c(0xa2c + 8 * 2), 0xfff6, "clipX = -10");
  assert.equal(c(0xa2e + 8 * 2), 0xff50, "clipY = -176");
  assert.equal(c(0xa30 + 8 * 2), 642, "clipW = 642 (already even)");
  assert.equal(c(0xa32 + 8 * 2), 1430, "clipH = 1431 made even -> 1430");
  assert.equal(c(0xb6c + 2 * 2), 15, "border = 15");
  assert.equal(out[0xbbc + 2], 1, "frame = 1");
});

test("D3c: the STMA motion encodes {track id, step, elapsed=0, pause}", () => {
  const out = encodeLayerBlockNeutral([{ id: 2, image: "IMG0116", x: 0, y: 0, alpha: 255, motion: { id: 372, step: 0, held: null } }], S_IDS, S_INFO);
  const u16 = (o) => out[o] | (out[o + 1] << 8);
  const b = 0xc34 + 0xc * 2;
  assert.equal(u16(b), 372, "track id = 372");
  assert.equal(u16(b + 2), 0, "step = 0");
  assert.equal(u16(b + 4) | (u16(b + 6) << 16), 0, "elapsed = 0 (reset on load)");
  assert.equal(out[b + 8], 0, "pause = 0");
});

test("D3c: motion step and pause map from the recomp Motion", () => {
  const out = encodeLayerBlockNeutral([{ id: 3, image: "IMG0116", x: 0, y: 0, alpha: 255, motion: { id: 370, step: 3, held: 12345 } }], S_IDS, S_INFO);
  const u16 = (o) => out[o] | (out[o + 1] << 8);
  const b = 0xc34 + 0xc * 3;
  assert.equal(u16(b), 370, "track id = 370");
  assert.equal(u16(b + 2), 3, "step = 3");
  assert.equal(out[b + 8], 1, "pause bit = 1 (held)");
});

test("D3c: a negative motion step is clamped to 0", () => {
  const out = encodeLayerBlockNeutral([{ id: 4, image: "IMG0116", x: 0, y: 0, alpha: 255, motion: { id: 374, step: -1, held: null } }], S_IDS, S_INFO);
  const u16 = (o) => out[o] | (out[o + 1] << 8);
  assert.equal(u16(0xc34 + 0xc * 4 + 2), 0, "step clamped to 0");
});

test("D3c: layers without a motion get a cleared (all-zero) motion slot", () => {
  const out = encodeLayerBlockNeutral([{ id: 2, image: "IMG0116", x: 0, y: 0, alpha: 255 }], S_IDS, S_INFO);
  for (let L = 0; L < LAYER_COUNT; L++) {
    const b = 0xc34 + 0xc * L;
    for (let k = 0; k < 0xc; k++) assert.equal(out[b + k], 0, `layer ${L} motion byte ${k} = 0`);
  }
});

test("D3c: both native blocks carry the motion", () => {
  const m = { id: 372, step: 0, held: null };
  const { block0, block1 } = encodeLayerBlocksNeutral(
    [{ id: 2, image: "IMG0116", x: 0, y: 0, alpha: 255, motion: m }],
    [{ id: 2, image: "IMG0116", x: 0, y: 0, alpha: 255, motion: m }],
    S_IDS, S_INFO);
  const u16 = (buf, o) => buf[o] | (buf[o + 1] << 8);
  for (const [name, b] of [["block0", block0], ["block1", block1]]) {
    assert.equal(u16(b, 0xc34 + 0xc * 2), 372, `${name} track id`);
    assert.equal(u16(b, 0xc34 + 0xc * 2 + 4) | (u16(b, 0xc34 + 0xc * 2 + 6) << 16), 0, `${name} elapsed = 0`);
  }
});

test("D3c: the neutral path returns null rather than guess unsupported input", () => {
  assert.equal(encodeLayerBlockNeutral([{ id: 0, image: "IMG0597", x: 0, y: 0 }]), null, "no image table");
  assert.equal(encodeLayerBlockNeutral([{ id: 99, image: "IMG0597", x: 0, y: 0 }], S_IDS, S_INFO), null, "out-of-range index");
  assert.equal(encodeLayerBlockNeutral([{ id: 0, image: "NOPE", x: 0, y: 0 }], S_IDS, S_INFO), null, "unknown image");
});

// ---- Phase D3b: layer-block SoA decode/encode ------------------------------------------------------------------------------------------
test("D3b: decodeLayerBlock -> encodeLayerBlock is byte-identical for both blocks of every golden record", { skip: !hasGolden && NO_FIXTURE }, () => {
  for (const slot of [82, 83, 84]) {
    const d = decodeRecord(golden(slot).subarray(0, REC.size), F4);
    for (const [name, block, at] of [["block0", d.layers.block0, LAYER_BLOCK_0], ["block1", d.layers.block1, LAYER_BLOCK_1]]) {
      assert.deepEqual([...encodeLayerBlock(block)], [...d.snapshot.subarray(at, at + LAYER_BLOCK)], `slot ${slot} ${name} round-trips`);
    }
  }
});

test("D3b: the confirmed fields decode to the known values of slot 82", { skip: !hasGolden && NO_FIXTURE }, () => {
  const d = decodeRecord(golden(82).subarray(0, REC.size), F4);
  const L = d.layers.block0.layers;
  assert.equal(L[0].image, 604, "layer 0 = IMG0597 background");
  assert.equal(L[1].image, -1, "layer 1 is empty (image -1)");
  assert.equal(L[2].image, 123, "layer 2 = IMG0116");
  assert.equal(L[5].image, 4293, "layer 5 = IMG0116_03_03 (blurred variant)");
  assert.equal(L[0].x, 120); assert.equal(L[2].x, 97.5);
  assert.ok(Math.abs(L[0].y - 90.66666412353516) < 1e-5, `y decodes to a position (${L[0].y})`);
  assert.equal(L[2].alpha, 255); assert.equal(L[5].alpha, 0, "the blurred variant is transparent");
  assert.equal(L[2].rot, -1063, "rotation is hundredths of a degree (signed)");
  assert.equal(L[0].zoomMode, 1000); assert.equal(L[2].zoomX, 640); assert.equal(L[2].zoomY, 362);
  assert.equal(L[0].link, -1); assert.equal(L[0].sbas, 0xffff); assert.equal(L[0].soxyX, 0); assert.equal(L[0].soxyY, 0);
});

test("D3b: the STZ4 zoom targets decode from slot 82 (0x7d4/0x824)", { skip: !hasGolden && NO_FIXTURE }, () => {
  const d = decodeRecord(golden(82).subarray(0, REC.size), F4);
  const b0 = d.layers.block0.layers, b1 = d.layers.block1.layers;
  // the script's STZ4 zoom targets: 1000 (natural) for the background, and 1584/1398/1738/754/754 for the busts
  assert.equal(b0[0].targetX, 1000); assert.equal(b0[0].targetY, 1000);
  assert.equal(b0[2].targetX, 1584); assert.equal(b0[2].targetY, 1584);
  assert.equal(b0[3].targetX, 1398); assert.equal(b0[3].targetY, 1398);
  assert.equal(b0[4].targetX, 1738); assert.equal(b0[4].targetY, 1738);
  assert.equal(b0[5].targetX, 754); assert.equal(b0[5].targetY, 754);
  assert.equal(b0[6].targetX, 754); assert.equal(b0[6].targetY, 754);
  // settled (a == b): the committed and live blocks agree
  assert.equal(b1[2].targetX, 1584); assert.equal(b1[3].targetX, 1398); assert.equal(b1[4].targetX, 1738);
  assert.equal(b1[5].targetX, 754); assert.equal(b1[6].targetX, 754);
});

test("D3b: the STBR blend (0x7c) and STEC preset (0x1404) decode from the golden records", { skip: !hasGolden && NO_FIXTURE }, () => {
  const d82 = decodeRecord(golden(82).subarray(0, REC.size), F4);
  const b82 = d82.layers.block0.layers;
  assert.equal(b82[5].blend, 5, "STBR(5,5) -> blend 5 (dodge)");
  assert.equal(b82[0].blend, -1, "the background is normal blend (-1)");
  assert.equal(b82[2].blend, -1); assert.equal(b82[6].blend, -1);
  assert.equal(b82[5].preset, 0, "no STEC on layer 5");

  const d83 = decodeRecord(golden(83).subarray(0, REC.size), F4);
  const b83 = d83.layers.block0.layers;
  assert.equal(b83[13].preset, 3, "STEC(13,3) -> preset 3");
  assert.equal(b83[13].blend, -1, "layer 13 is normal blend");

  const d84 = decodeRecord(golden(84).subarray(0, REC.size), F4);
  const b84 = d84.layers.block0.layers;
  assert.equal(b84[5].blend, 17, "STBR(5,17) -> blend 17");
  assert.equal(b84[6].blend, 17); assert.equal(b84[7].blend, 17);
  assert.equal(b84[1].blend, -1, "the background is normal blend");
});

test("D3b: the STMA motion decodes from slot 82 (track id, step, elapsed, pause)", { skip: !hasGolden && NO_FIXTURE }, () => {
  const d = decodeRecord(golden(82).subarray(0, REC.size), F4);
  const b0 = d.layers.block0.layers, b1 = d.layers.block1.layers;
  assert.equal(b0[2].motionTrack, 372); assert.equal(b0[2].motionStep, 0); assert.equal(b0[2].motionElapsed, 300); assert.equal(b0[2].motionPause, 0);
  assert.equal(b0[5].motionTrack, 370); assert.equal(b0[5].motionElapsed, 382, "layer 5 started earlier, so more elapsed");
  assert.equal(b1[2].motionTrack, 372); assert.equal(b1[2].motionElapsed, 0);
  assert.equal(b1[5].motionTrack, 370); assert.equal(b1[5].motionElapsed, 82);
  assert.equal(b0[1].motionTrack, 0, "inactive layer's motion is cleared");
});

test("D3b: the field table is well-formed and covers no overlapping bytes", () => {
  assert.equal(LAYER_FIELDS.length, 29);
  const spans = [];
  for (const f of LAYER_FIELDS) {
    const size = f.type === "f32" || f.type === "s32" || f.type === "u32" ? 4 : f.type === "s8" ? 1 : 2, stride = f.stride ?? size;
    for (let L = 0; L < LAYER_COUNT; L++) spans.push([f.off + stride * L, f.off + stride * L + size, f.name]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < spans.length; i++) {
    assert.ok(spans[i][0] >= spans[i - 1][1], `${spans[i][2]} overlaps ${spans[i - 1][2]} at ${spans[i][0]}`);
  }
});

test("decodeRecord reads the known fields of the golden records", { skip: !hasGolden && NO_FIXTURE }, () => {
  const d82 = decodeRecord(golden(82).subarray(0, REC.size), F4);
  assert.equal(d82.header.scriptNumber, 24); assert.equal(d82.header.posA, 2262); assert.equal(d82.header.posB, 2281);
  assert.equal(d82.msg, "$002081"); assert.equal(d82.vars.F110, 65); assert.equal(d82.vars.F022, 23);
  assert.equal(d82.voice, -1, "a message-wait record has no voice");
  const d84 = decodeRecord(golden(84).subarray(0, REC.size), F4);
  assert.notEqual(d84.voice, -1, "slot 84 carries a real voice, so voice is not always -1");
});

test("the writer is pinned to the F4B3318D build and its verified image hash", () => {
  assert.equal(BUILD_ID, "F4B3318D");
  assert.equal(IMAGE_SHA256, "ac6b01203d0e82e33c38ca9ef2fa0d55f1e55d851919196f9073cdafc41b7951");
  assert.ok(isTargetBuild("F4B3318D")); assert.ok(!isTargetBuild("94A8CBEE"));
});

// ---- Phase D2a: safe slot allocation ----------------------------------------------------------------------------------------------------
const occupy = (f, slot, marker = 0x3f2, used = 1) => { new DataView(f.buffer).setUint16(REC.first + slot * REC.stride, marker, true); new DataView(f.buffer).setUint16(REC.first + slot * REC.stride + 2, used, true); };

test("manual allocation uses the requested empty slot 0-99, and refuses an occupied or out-of-range one", () => {
  const f = file();
  assert.deepEqual(allocateSlot(f, "list", 7), { slot: 7 });
  occupy(f, 7);
  assert.deepEqual(allocateSlot(f, "list", 7), { error: "allocateSlot: manual slot 7 is occupied" });
  assert.deepEqual(allocateSlot(f, "list", 100), { error: "allocateSlot: a manual save needs a requested slot 0-99, got 100" });
  assert.deepEqual(allocateSlot(f, "list"), { error: "allocateSlot: a manual save needs a requested slot 0-99, got null" });
});

test("autosave picks the first empty (used-flag-0) slot in 100-138, reusing an emptied stamped slot", () => {
  const f = file();
  assert.deepEqual(allocateSlot(f, "auto"), { slot: 100 });
  occupy(f, 100); occupy(f, 101);
  assert.deepEqual(allocateSlot(f, "auto"), { slot: 102 });
  // an emptied slot keeps its older 0x3ed marker but is still reusable (used flag 0)
  new DataView(f.buffer).setUint16(REC.first + 102 * REC.stride, 0x3ed, true);
  assert.deepEqual(allocateSlot(f, "auto"), { slot: 102 });
  // a used slot with an older marker is not eligible
  occupy(f, 102, 0x3ed, 1);
  assert.deepEqual(allocateSlot(f, "auto"), { slot: 103 });
});

test("quick save uses slot 139 only when it is empty", () => {
  const f = file();
  assert.deepEqual(allocateSlot(f, "quick"), { slot: 139 });
  occupy(f, 139);
  assert.deepEqual(allocateSlot(f, "quick"), { error: "allocateSlot: quick save slot 139 is occupied" });
});

// ---- the occupancy structure of a real Eden save (111 used records + 29 emptied-but-stamped slots) ---------------------
// Mirrors the player's 2026 save: manual 0-84 and auto 100-124 used (marker 0x3f2, flag 1), quick 139 used, and manual
// 85-99 / auto 125-138 emptied but still carrying the older 0x3ed stamp (flag 0) — no slot has a 0 marker.
const edenLike = () => {
  const f = file(), dv = new DataView(f.buffer);
  const stamp = (slot, marker, used) => { dv.setUint16(REC.first + slot * REC.stride, marker, true); dv.setUint16(REC.first + slot * REC.stride + 2, used, true); };
  for (let s = 0; s <= 84; s++) stamp(s, 0x3f2, 1);
  for (let s = 85; s <= 99; s++) stamp(s, 0x3ed, 0);
  for (let s = 100; s <= 124; s++) stamp(s, 0x3f2, 1);
  for (let s = 125; s <= 138; s++) stamp(s, 0x3ed, 0);
  stamp(139, 0x3f2, 1);
  return f;
};

test("the allocator reuses emptied stamped slots and never touches used records (Eden-like file)", () => {
  const f = edenLike();
  assert.equal(slotFree(f, 5), false); assert.equal(slotFree(f, 84), false);
  assert.equal(slotFree(f, 85), true, "an emptied stamped manual slot is reusable");
  assert.equal(slotFree(f, 125), true, "an emptied stamped autosave slot is reusable");
  assert.equal(slotFree(f, 139), false, "the used quick slot is not reusable");
  assert.deepEqual(allocateSlot(f, "list", 85), { slot: 85 });
  assert.deepEqual(allocateSlot(f, "list", 5), { error: "allocateSlot: manual slot 5 is occupied" });
  assert.deepEqual(allocateSlot(f, "quick"), { error: "allocateSlot: quick save slot 139 is occupied" });
});

test("writing into an emptied stamped slot preserves every used record byte-for-byte", () => {
  const f = edenLike();
  const rec = encodeRecord({ snapshot: buildSnapshot({ vars: {}, profile: { byte: [], bit: [] }, posA: 0, posB: 0, msg: "" }), when: new Date(2024, 0, 1, 0, 0, 0) });
  const slot5 = f.slice(REC.first + 5 * REC.stride, REC.first + 5 * REC.stride + REC.size);
  const slot139 = f.slice(REC.first + 139 * REC.stride, REC.first + 139 * REC.stride + REC.size);
  const out = writeNativeRecord(f, 85, rec);
  assert.deepEqual([...out.subarray(REC.first + 5 * REC.stride, REC.first + 5 * REC.stride + REC.size)], [...slot5], "slot 5 is byte-for-byte untouched");
  assert.deepEqual([...out.subarray(REC.first + 139 * REC.stride, REC.first + 139 * REC.stride + REC.size)], [...slot139], "the quick slot 139 is byte-for-byte untouched");
  assert.equal(new DataView(out.buffer).getUint16(REC.first + 85 * REC.stride, true), 0x3f2, "slot 85 now carries the current marker");
  assert.equal(new DataView(out.buffer).getUint16(REC.first + 85 * REC.stride + 2, true), 1);
});

test("allocation fails safely when no eligible slot exists", () => {
  const f = file();
  for (let s = 100; s <= 138; s++) occupy(f, s);
  const before = f.slice();
  assert.deepEqual(allocateSlot(f, "auto"), { error: "allocateSlot: no empty automatic slot (100-138)" });
  assert.ok(f.every((v, i) => v === before[i]), "a failed allocation leaves the input untouched");
});

test("writing via the allocator preserves the input, every other record and all system data", () => {
  const f = file();
  for (let i = 0; i < REC.first; i++) f[i] = 0xab;                 // fill system data with a sentinel
  const other = REC.first + 50 * REC.stride; f[other] = 0x5a;      // an unrelated record's byte
  const before = f.slice();
  const rec = encodeRecord({ snapshot: buildSnapshot({ vars: {}, profile: { byte: [], bit: [] }, posA: 0, posB: 0, msg: "" }), when: new Date(2024, 0, 1, 0, 0, 0) });
  const alloc = allocateSlot(f, "list", 3);
  assert.deepEqual(alloc, { slot: 3 });
  const out = writeNativeRecord(f, alloc.slot, rec);               // no newest/lastSlot for this phase
  assert.ok(f.every((v, i) => v === before[i]), "the input is never changed");
  assert.equal(out[other], 0x5a, "an unrelated record is byte-identical");
  for (let i = 0; i < REC.first; i++) assert.equal(out[i], 0xab, `system data byte ${i} is byte-identical (newest/lastSlot untouched)`);
  assert.deepEqual([...out.subarray(REC.first + 3 * REC.stride, REC.first + 3 * REC.stride + REC.size)], [...rec], "the record is written to the allocated slot");
});

// ---- Phase D2d: metadata (newest / lastSlot) and the autosave rotation -----------------------------------------------------------------
const mkRec = (when, marker = 0x3f2, used = 1) => encodeRecord({ marker, used, ringCount: 1, snapshot: buildSnapshot({ vars: {}, profile: { byte: [], bit: [] }, posA: 0, posB: 0, msg: "" }), when });
const put = (f, slot, when, marker = 0x3f2, used = 1) => writeNativeRecord(f, slot, mkRec(when, marker, used));

test("newestRecord picks the max-date used record among 0-138 and excludes slot 139", () => {
  let f = file();
  f = put(f, 10, new Date(2024, 0, 1, 0, 0, 0));          // oldest
  f = put(f, 20, new Date(2025, 5, 15, 12, 0, 0));        // newest
  f = put(f, 30, new Date(2024, 11, 31, 23, 59, 59));     // middle
  f = put(f, 139, new Date(2026, 0, 1, 0, 0, 0));         // the very newest, but quick slot 139 is excluded
  assert.equal(newestRecord(f), 20);
});

test("newestRecord ignores empty records and returns 0 when none is used", () => {
  assert.equal(newestRecord(file()), 0);
  const f = put(file(), 5, new Date(2026, 0, 1, 0, 0, 0), 0x3f2, 0);   // marker set but used flag 0
  assert.equal(newestRecord(f), 0, "a used-0 record is not 'used'");
});

test("newestRecord breaks an equal date to the lower slot", () => {
  let f = file();
  f = put(f, 12, new Date(2024, 0, 1, 0, 0, 0));
  f = put(f, 77, new Date(2024, 0, 1, 0, 0, 0));   // same second
  assert.equal(newestRecord(f), 12);
});

test("setNewest and setLastSlot change only their two bytes and never mutate the input", () => {
  const f = file();
  for (let i = 0; i < REC.first; i++) f[i] = 0xab;
  const before = f.slice();
  const n = setNewest(f, 137);
  assert.ok(f.every((v, i) => v === before[i]), "input unchanged");
  assert.equal(n[NEWEST] | (n[NEWEST + 1] << 8), 137);
  assert.ok(n.every((v, i) => (i === NEWEST || i === NEWEST + 1) || v === before[i]), "only +0x161e changed");
  const l = setLastSlot(f, 42);
  assert.equal(l[LAST_SLOT] | (l[LAST_SLOT + 1] << 8), 42);
  assert.ok(l.every((v, i) => (i === LAST_SLOT || i === LAST_SLOT + 1) || v === before[i]), "only +0x1622 changed");
});

test("setNewest and setLastSlot reject out-of-range slots and malformed files", () => {
  assert.throws(() => setNewest(file(), 139), /0-138/);
  assert.throws(() => setNewest(file(), -1), /0-138/);
  assert.throws(() => setLastSlot(file(), 100), /0-99/);
  assert.throws(() => setNewest(new Uint8Array(FILE_SIZE - 1), 5), /0x3e7000/);
});

test("rotateAutosave shifts 100-137 to 101-138, writes slot 100, recomputes newest, and preserves everything else", () => {
  let f = file();
  for (let i = 0; i < REC.first; i++) f[i] = 0xab;                            // system sentinel
  const autos = [];
  for (let n = 100; n <= 138; n++) { autos[n] = mkRec(new Date(2023, 0, 1, 0, 0, n - 100)); f = put(f, n, new Date(2023, 0, 1, 0, 0, n - 100)); }
  f = put(f, 5, new Date(2024, 6, 1, 0, 0, 0));                              // a manual save
  f = put(f, 139, new Date(2024, 7, 1, 0, 0, 0));                            // a quick save
  const manual = f.slice(REC.first + 5 * REC.stride, REC.first + 5 * REC.stride + REC.size);
  const quick = f.slice(REC.first + 139 * REC.stride, REC.first + 139 * REC.stride + REC.size);
  const newRec = mkRec(new Date(2025, 0, 1, 0, 0, 0));                       // the new autosave (newest of all)
  const before = f.slice();
  const out = rotateAutosave(f, newRec);
  assert.ok(f.every((v, i) => v === before[i]), "input unchanged");
  assert.deepEqual([...out.subarray(REC.first + 100 * REC.stride, REC.first + 100 * REC.stride + REC.size)], [...newRec], "slot 100 = the new record");
  for (let n = 100; n <= 137; n++) {
    assert.deepEqual([...out.subarray(REC.first + (n + 1) * REC.stride, REC.first + (n + 1) * REC.stride + REC.size)], [...autos[n]], `old slot ${n} moved to ${n + 1}`);
  }
  assert.deepEqual([...out.subarray(REC.first + 5 * REC.stride, REC.first + 5 * REC.stride + REC.size)], [...manual], "manual slot 5 untouched");
  assert.deepEqual([...out.subarray(REC.first + 139 * REC.stride, REC.first + 139 * REC.stride + REC.size)], [...quick], "quick slot 139 untouched");
  assert.equal(newestRecord(out), 100);
  assert.equal(out[NEWEST] | (out[NEWEST + 1] << 8), 100, "+0x161e recomputed to the new autosave");
  for (let i = 0; i < REC.first; i++) if (i !== NEWEST && i !== NEWEST + 1) assert.equal(out[i], 0xab, `system byte +0x${i.toString(16)} preserved`);
});

test("rotateAutosave rejects a wrong-size file or record", () => {
  assert.throws(() => rotateAutosave(new Uint8Array(FILE_SIZE - 1), mkRec(new Date(2024, 0, 1))), /0x3e7000/);
  assert.throws(() => rotateAutosave(file(), new Uint8Array(1)), /0x7140/);
});

// ---- Phase D3a: manual native-save integration -----------------------------------------------------------------------------------------
test("manualNativeSave uses the strict manual allocator and reports the missing forward mapping", () => {
  const f = file();
  const rec = { script: 24, pc: 140, vars: {}, when: Date.now() };
  const out = manualNativeSave(rec, 7, f);
  assert.match(out.error, /manual native save not written/, "the gap is reported, never a broken write");
  assert.match(out.error, /the STEC colour \(tint\/mul\)/, "the report names the missing fields");
  occupy(f, 7);
  assert.deepEqual(manualNativeSave(rec, 7, f), { error: "allocateSlot: manual slot 7 is occupied" }, "occupied slot refused first");
  assert.deepEqual(manualNativeSave(rec, 100, f), { error: "allocateSlot: a manual save needs a requested slot 0-99, got 100" });
});

test("manualNativeSave never writes and never mutates the input", () => {
  const f = file();
  for (let i = 0; i < REC.first; i++) f[i] = 0xab;
  const before = f.slice();
  const out = manualNativeSave({ script: 24, pc: 140, vars: {}, when: Date.now() }, 7, f);
  assert.ok(f.every((v, i) => v === before[i]), "the input is unchanged");
  assert.match(out.error, /not written/);
  assert.match(manualNativeSave({}, 7, new Uint8Array(FILE_SIZE - 1)).error, /0x3e7000/, "a malformed file is rejected");
});

test("nativeSaveMissing lists the not-yet-implemented forward mappings", () => {
  const m = nativeSaveMissing({});
  assert.equal(m.length, MISSING_NATIVE_FIELDS.length);
  assert.ok(m.includes("the STEC colour (tint/mul): kept in the live record (+0x1cc), not the saved layer block, so it is not persisted"));
  assert.ok(m.includes("layer brightness/contrast (SNX2/SNX3, +0x1454/+0x1458) and rule/grain (STTR +0x8ec, STNS +0x13b4): the mappings are known but only the defaults appear in the golden fixtures"));
  assert.ok(m.includes("the STZ4 stretch / eighth-argument flag (the 'second scale', +0xa2) and non-zero effect structures"));
  assert.ok(m.includes("an explicit (STPV) layer pivot"));
  assert.ok(m.includes("the history block (+0x3ab0)"));
  assert.ok(m.includes("snapshot leading words (+0x00/+0x02)"));
  assert.ok(m.includes("the saved page's previous lines (+0x3684): the cross-scene backlog beyond the current message id"));
  assert.ok(m.includes("the text-window state (+0x3884-0x3914) and the delay slots (+0x3914)"));
  assert.ok(m.includes("the SE slot numbers (+0x26-0x4c): no SE name->number table is shipped"));
  assert.ok(!m.includes("layer blend"), "the blend is now mapped, so it is no longer missing");
});

// ---- Phase D4 Stage 1: native record assembly -------------------------------------------------------------------------------------------
const D4_PROFILE = { byte: [201, 202, 100], bit: [54, 28, 1118] };
const D4_IDS = { IMG0597: 604, IMG0116: 123, IMG0116_03_03: 4293 };
const D4_INFO = { IMG0597: [1380, 820, 1], IMG0116: [2560, 1440, 1], IMG0116_03_03: [2576, 1456, 1] };
const D4_RECOMP = () => ({
  posA: 2262, posB: 2281, scriptNumber: 24, zCurrent: 157 * 256 + 1,
  vars: { F110: 65, F022: 23, F201: 5 },
  committedLayers: [{ id: 0, image: "IMG0597", x: 240, y: 136, alpha: 255, rot: 0, link: -1, parent: -1 }],
  liveLayers: [{ id: 0, image: "IMG0597", x: 240, y: 136, alpha: 255, rot: 0, link: -1, parent: -1 }],
  audio: { bgm: { n: 59, vol: 1, loop: true }, lastMusic: 100 },
  msgId: 2081, when: new Date(2024, 0, 2, 3, 4, 5),
});

test("D4 Stage 1: assembleNativeRecord builds a complete 0x7140 record from the reconstructible fields", () => {
  const { record } = assembleNativeRecord(D4_RECOMP(), D4_PROFILE, D4_IDS, D4_INFO);
  assert.ok(record instanceof Uint8Array && record.length === REC.size, "the record is 0x7140 bytes");
  const d = decodeRecord(record, D4_PROFILE);
  assert.equal(d.marker, 0x3f2); assert.equal(d.used, 1);
  assert.equal(d.header.scriptNumber, 24); assert.equal(d.header.posA, 2262); assert.equal(d.header.posB, 2281);
  assert.equal(d.header.zCode, 157); assert.equal(d.header.zIndex, 1);
  assert.equal(d.header.leadingA, 0); assert.equal(d.header.leadingB, 0);
  assert.equal(d.msg, "$002081");
  assert.equal(d.vars.F110, 65); assert.equal(d.vars.F022, 23); assert.equal(d.vars.F201, 5);
  assert.equal(d.voice, -1, "voice is left unset");
  assert.equal(new Date(d.date.when).getFullYear(), 2024);
});

test("D4 Stage 1: a recomp layer with an STMA motion now encodes its motion slot", () => {
  const recomp = D4_RECOMP();
  recomp.committedLayers = [{ id: 2, image: "IMG0116", x: 0, y: 0, alpha: 255, rot: 0, motion: { id: 372, step: 0, held: null } }];
  recomp.liveLayers = [{ id: 2, image: "IMG0116", x: 0, y: 0, alpha: 255, rot: 0, motion: { id: 372, step: 0, held: null } }];
  const { record } = assembleNativeRecord(recomp, D4_PROFILE, D4_IDS, D4_INFO);
  assert.ok(record, "motion no longer blocks assembly");
  const d = decodeRecord(record, D4_PROFILE);
  const b0 = d.layers.block0.layers, b1 = d.layers.block1.layers;
  assert.equal(b0[2].motionTrack, 372); assert.equal(b0[2].motionStep, 0); assert.equal(b0[2].motionElapsed, 0); assert.equal(b0[2].motionPause, 0);
  assert.equal(b1[2].motionTrack, 372, "the live block carries the motion too");
  assert.equal(b0[0].motionTrack, 0, "a layer without motion is cleared");
});

test("D4 Stage 1: the snapshot holds the proven defaults for music/SE, text-window, delay slots and leading words", () => {
  const { record } = assembleNativeRecord(D4_RECOMP(), D4_PROFILE, D4_IDS, D4_INFO);
  const snap = record.subarray(REC.snap, REC.snap + SNAPSHOT_SIZE);
  const audio = decodeAudio(snap);
  assert.equal(audio.music, 59); assert.equal(audio.musicVol, 100);
  assert.ok(audio.se.every((v) => v === 0xffff), "SE slots are left none (no name -> number table)");
  assert.ok(snap.subarray(TEXT_STATE, DELAY_SLOTS).every((v) => v === 0), "text-window state is zero");
  const slot = Uint8Array.from([0, 0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0]);
  for (let i = 0; i < 20; i++) assert.deepEqual([...snap.subarray(DELAY_SLOTS + 20 * i, DELAY_SLOTS + 20 * (i + 1))], [...slot], `delay slot ${i} is the proven empty pattern`);
  const d = decodeLayerBlock(snap.subarray(LAYER_BLOCK_0, LAYER_BLOCK_1)).layers;
  assert.equal(d[0].image, 604, "the background layer is reconstructed");
  assert.equal(d[1].image, -1, "an unlisted slot stays inactive");
});

test("D4 Stage 1: assembleNativeRecord never mutates its inputs", () => {
  const recomp = D4_RECOMP();
  const profile = structuredClone(D4_PROFILE);
  const ids = { ...D4_IDS };
  const info = { ...D4_INFO };
  const recompBefore = JSON.stringify(recomp, (k, v) => (v instanceof Date ? v.toISOString() : v));
  const profileBefore = JSON.stringify(profile);
  const idsBefore = JSON.stringify(ids);
  const infoBefore = JSON.stringify(info);
  const { record } = assembleNativeRecord(recomp, profile, ids, info);
  assert.ok(record);
  assert.equal(JSON.stringify(recomp, (k, v) => (v instanceof Date ? v.toISOString() : v)), recompBefore, "recomp unchanged");
  assert.equal(JSON.stringify(profile), profileBefore, "profile unchanged");
  assert.equal(JSON.stringify(ids), idsBefore, "imageIds unchanged");
  assert.equal(JSON.stringify(info), infoBefore, "imageInfo unchanged");
});

test("D4 Stage 1: inserting the record into a copied file leaves unrelated records and system data untouched", () => {
  const f = new Uint8Array(FILE_SIZE);
  for (let i = 0; i < REC.first; i++) f[i] = 0xab;                 // system data sentinel
  const other = REC.first + 50 * REC.stride; f[other] = 0x5a;      // an unrelated record's byte
  const before = f.slice();
  const { record } = assembleNativeRecord(D4_RECOMP(), D4_PROFILE, D4_IDS, D4_INFO);
  const out = writeNativeRecord(f, 3, record);
  assert.ok(f.every((v, i) => v === before[i]), "the input file is unchanged");
  assert.equal(out[other], 0x5a, "an unrelated record is byte-identical");
  for (let i = 0; i < REC.first; i++) assert.equal(out[i], 0xab, "system data byte-identical");
  assert.deepEqual([...out.subarray(REC.first + 3 * REC.stride, REC.first + 3 * REC.stride + REC.size)], [...record], "the record is written to slot 3");
  assert.ok(out.subarray(REC.first + 3 * REC.stride + REC.size, REC.first + 4 * REC.stride).every((v) => v === 0), "the 0xc0 padding is zeroed");
});

test("D4 Stage 1: assembleNativeRecord returns a clear error when required source data is missing", () => {
  const base = () => ({ ...D4_RECOMP() });
  const bad = (mut) => Object.assign(base(), mut);
  assert.match(assembleNativeRecord(base(), null, D4_IDS, D4_INFO).error, /variable profile/);
  assert.match(assembleNativeRecord(base(), D4_PROFILE, null).error, /imageIds/);
  assert.match(assembleNativeRecord(bad({ posA: undefined }), D4_PROFILE, D4_IDS, D4_INFO).error, /posA\/posB/);
  assert.match(assembleNativeRecord(bad({ scriptNumber: undefined }), D4_PROFILE, D4_IDS, D4_INFO).error, /script number/);
  assert.match(assembleNativeRecord(bad({ vars: undefined }), D4_PROFILE, D4_IDS, D4_INFO).error, /variable state/);
  assert.match(assembleNativeRecord(bad({ committedLayers: undefined }), D4_PROFILE, D4_IDS, D4_INFO).error, /layer lists/);
  assert.match(assembleNativeRecord(bad({ when: undefined }), D4_PROFILE, D4_IDS, D4_INFO).error, /save time/);
  // an unsupported layer image fails the whole assembly (no guessed block)
  assert.match(assembleNativeRecord(bad({ committedLayers: [{ id: 0, image: "NOPE", x: 0, y: 0 }] }), D4_PROFILE, D4_IDS, D4_INFO).error, /layer state/);
});
