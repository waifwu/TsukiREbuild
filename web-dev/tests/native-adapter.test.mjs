// native-adapter.test.mjs - the vm.js snapshot -> native encoder contract adapter.
// node --test web-dev/tests/native-adapter.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { snapshotToRecomp } from "../../web/app/js/native-adapter.js";
import { assembleNativeRecord, decodeRecord, decodeLayerBlock } from "../../web/app/js/nativesave.js";
import { NATIVE_PROFILES } from "../../web/app/js/native-tables.js";

const F4 = NATIVE_PROFILES.find((p) => p.id === "F4B3318D");

// The script the snapshot stands in (same shape as encodePositions/nativeStop consume).
const SCRIPT = { ops: [["RTST", "65"], ["WNTY", "1"], ["MSG", "$002081"], ["WKST", "F823", "eq", "0"]], zl: { 1: [[1, "LBL"]] }, zm: { 2: 0 } };

// A synthetic vm.js layer state. `tweens` carries the Value snapshots ({ a, b, ms, elapsed, ease }); `x`/`y`/... are the
// resolved (Value.at(now)) values. A mid-tween layer has tweens.x.a != x.
const tween = (a, b = a, ms = 0) => ({ a, b, ms, elapsed: 0, ease: 0 });
const layer = (id, image, over = {}) => ({
  id, image,
  x: 240, y: 136, alpha: 255, rot: 0, zx: 1000, zy: 1000, blurX: 0, blurY: 0,
  z: id * 10, blend: 0, effect: 0,
  parent: -1, link: -1, pivot: null, clip: null, border: 0, frame: 0, clipRot: 0, absolute: false, offset: null,
  scale: 1000, stretch: false, cut: false, base: null,
  motion: null,
  tweens: { x: tween(240), y: tween(136), alpha: tween(255), rot: tween(0), zx: tween(1000), zy: tween(1000) },
  ...over,
});

const IMAGE_IDS = { IMG0597: 604, IMG0116: 123 };
const IMAGE_INFO = { IMG0597: [1380, 820, 1], IMG0116: [2560, 1440, 1] };
const PROFILE = { byte: [201, 202], bit: [54] };

const snapshot = () => ({
  script: 24, pc: 2, zCurrent: 157 * 256 + 1, vars: { F110: 65, F022: 23, F201: 5 },
  layers: [
    layer(0, "IMG0597"),
    layer(2, "IMG0116", { x: 200, y: 150, alpha: 128, rot: 500, tweens: { x: tween(195, 200), y: tween(200, 150), alpha: tween(255, 128), rot: tween(0, 500), zx: tween(1000), zy: tween(1000) } }),
  ],
  page: [], audio: { bgm: { n: 59, vol: 1, loop: true }, se: [], last: [], lastMusic: 100 },
  when: 1700000000000, msgStart: true,
});

test("snapshotToRecomp maps the confirmed fields and the committed/live split", () => {
  const { recomp, error } = snapshotToRecomp(snapshot(), SCRIPT, IMAGE_INFO);
  assert.ok(!error, error);
  assert.equal(recomp.scriptNumber, 24);
  assert.equal(recomp.zCurrent, 157 * 256 + 1);
  assert.deepEqual(recomp.vars, { F110: 65, F022: 23, F201: 5 });
  // pc 2 -> posA/posB via encodePositions (the MSG command's span)
  assert.equal(recomp.posA, 10 + 14 + 9 - 1);
  assert.equal(recomp.posB, 10 + 14 + 9 + 18);
  // message id from noteLine (the MSG at pc 2)
  assert.equal(recomp.msgId, 2081);
  assert.equal(recomp.audio.bgm.n, 59);
  assert.equal(recomp.audio.lastMusic, 100);
  assert.equal(recomp.when, 1700000000000);

  const committed = recomp.committedLayers, live = recomp.liveLayers;
  assert.equal(committed.length, 2); assert.equal(live.length, 2);
  // layer 0: untweened, committed == live
  assert.equal(committed[0].id, 0); assert.equal(committed[0].image, "IMG0597");
  assert.equal(committed[0].x, 240); assert.equal(live[0].x, 240);
  assert.equal(committed[0].scale, 1000);
  // layer 2: mid-tween, committed = tween a, live = resolved
  assert.equal(committed[1].x, 195); assert.equal(live[1].x, 200, "live x is the resolved value");
  assert.equal(committed[1].alpha, 255); assert.equal(live[1].alpha, 128, "live alpha is the resolved value");
  assert.equal(committed[1].rot, 0); assert.equal(live[1].rot, 500);
  // shared (non-tweened) fields are the same in both
  assert.equal(committed[1].z, 20); assert.equal(live[1].z, 20);
  assert.equal(committed[1].link, -1); assert.equal(committed[1].parent, -1);
});

test("snapshotToRecomp maps motion (id, step, paused -> held)", () => {
  const s = snapshot();
  s.layers[1].motion = { id: 372, elapsed: 300, paused: true, base: {}, captured: null, step: 0 };
  const { recomp } = snapshotToRecomp(s, SCRIPT, IMAGE_INFO);
  assert.deepEqual(recomp.liveLayers[1].motion, { id: 372, step: 0, held: 1 });
  s.layers[1].motion.paused = false;
  assert.deepEqual(snapshotToRecomp(s, SCRIPT, IMAGE_INFO).recomp.liveLayers[1].motion, { id: 372, step: 0, held: null });
});

test("snapshotToRecomp through assembleNativeRecord writes zoomMode (scale) and the pivot point", () => {
  // a non-1000 STCH scale (750) and a panel + motion, to exercise every confirmed field end to end
  const s = snapshot();
  s.layers[1].scale = 750;
  s.layers[1].clip = [-10, -176, 642, 1431];
  s.layers[1].border = 15;
  s.layers[1].frame = 1;
  s.layers[1].motion = { id: 372, elapsed: 0, paused: false, base: {}, captured: null, step: 0 };
  const { recomp } = snapshotToRecomp(s, SCRIPT, IMAGE_INFO);
  const { record } = assembleNativeRecord(recomp, PROFILE, IMAGE_IDS, IMAGE_INFO);
  assert.ok(record);
  const d = decodeRecord(record, PROFILE);
  const L = d.layers.block0.layers;
  assert.equal(L[0].image, 604, "IMG0597 background");
  assert.equal(L[2].image, 123, "IMG0116");
  assert.equal(L[2].zoomMode, 750, "scale -> 0x324 zoomMode");
  assert.equal(L[0].zoomMode, 1000, "default scale is 1000");
  assert.equal(L[2].zoomX, 640); assert.equal(L[2].zoomY, 362, "the pivot point, not the scale-scaled size");
  assert.equal(L[2].pivotX, (-640) & 0xffff);
  assert.equal(L[2].clipW, 642); assert.equal(L[2].clipH, 1430);
  assert.equal(L[2].border, 15); assert.equal(L[2].frame, 1);
  assert.equal(L[2].motionTrack, 372); assert.equal(L[2].motionStep, 0); assert.equal(L[2].motionPause, 0);
});

test("snapshotToRecomp maps the STZ4 zoom target (0x7d4/0x824) with the committed/live split", () => {
  // settled STZ4 (a == b): both blocks carry the destination
  const settled = snapshot();
  settled.layers[1].tweens.zx = tween(1584);   // a = b = 1584 (STZ4 with no duration)
  settled.layers[1].tweens.zy = tween(1398);
  const s = snapshotToRecomp(settled, SCRIPT, IMAGE_INFO).recomp;
  assert.equal(s.committedLayers[1].targetX, 1584, "committed target");
  assert.equal(s.committedLayers[1].targetY, 1398);
  assert.equal(s.liveLayers[1].targetX, 1584, "live target");
  assert.equal(s.liveLayers[1].targetY, 1398);
  // the natural default: a layer with no STZ4 keeps target 1000
  assert.equal(s.committedLayers[0].targetX, 1000);
  assert.equal(s.liveLayers[0].targetY, 1000);

  // mid-tween STZ4 (a != b): committed = FROM, live = destination
  const mid = snapshot();
  mid.layers[1].tweens.zx = tween(1000, 1584, 3000);
  mid.layers[1].tweens.zy = tween(1000, 1398, 3000);
  const m = snapshotToRecomp(mid, SCRIPT, IMAGE_INFO).recomp;
  assert.equal(m.committedLayers[1].targetX, 1000, "committed target is the tween FROM");
  assert.equal(m.liveLayers[1].targetX, 1584, "live target is the destination");
  assert.equal(m.committedLayers[1].targetY, 1000);
  assert.equal(m.liveLayers[1].targetY, 1398);
});

test("snapshotToRecomp through assembleNativeRecord writes the STZ4 target to 0x7d4/0x824", () => {
  const s = snapshot();
  s.layers[1].tweens.zx = tween(1000, 1584, 3000);   // mid-tween: committed 1000, live 1584
  s.layers[1].tweens.zy = tween(1000, 1398, 3000);
  const { recomp } = snapshotToRecomp(s, SCRIPT, IMAGE_INFO);
  const { record } = assembleNativeRecord(recomp, PROFILE, IMAGE_IDS, IMAGE_INFO);
  assert.ok(record);
  const d = decodeRecord(record, PROFILE);
  const b0 = d.layers.block0.layers, b1 = d.layers.block1.layers;
  assert.equal(b0[2].targetX, 1000); assert.equal(b1[2].targetX, 1584, "live block holds the destination");
  assert.equal(b0[2].targetY, 1000); assert.equal(b1[2].targetY, 1398);
  assert.equal(b0[0].targetX, 1000, "a layer with no STZ4 keeps the natural target");
  assert.equal(b1[0].targetY, 1000);
});

test("snapshotToRecomp reports a clear error for a missing picture and missing layers", () => {
  assert.match(snapshotToRecomp({}, SCRIPT, IMAGE_INFO).error, /layers list/);
  assert.match(snapshotToRecomp(snapshot(), null, IMAGE_INFO).error, /script/);
  const s = snapshot();
  s.layers[1].image = "IMG_NOPE";
  assert.match(snapshotToRecomp(s, SCRIPT, IMAGE_INFO).error, /no image metadata for IMG_NOPE/);
});

test("snapshotToRecomp maps the STBR blend (0x7c) and STEC preset (0x1404)", () => {
  const s = snapshot();
  s.layers[1].blend = 5;      // STBR(layer, 5) -> dodge
  s.layers[1].effect = 3;     // STEC(layer, 3) -> a colour grade
  const { recomp } = snapshotToRecomp(s, SCRIPT, IMAGE_INFO);
  assert.equal(recomp.liveLayers[1].blend, 5, "the raw VM blend is passed through");
  assert.equal(recomp.liveLayers[1].effect, 3, "the STEC preset is passed through");
  assert.equal(recomp.committedLayers[0].blend, 0, "a layer with no STBR keeps blend 0 (normal)");
  assert.equal(recomp.liveLayers[0].effect, 0, "a layer with no STEC keeps preset 0 (none)");
});

test("snapshotToRecomp through assembleNativeRecord writes blend (0x7c) and preset (0x1404)", () => {
  const s = snapshot();
  s.layers[1].blend = 5;      // -> native blend 5
  s.layers[0].blend = 0;      // -> native -1 (normal)
  s.layers[1].effect = 3;     // -> native preset 3
  const { recomp } = snapshotToRecomp(s, SCRIPT, IMAGE_INFO);
  const { record } = assembleNativeRecord(recomp, PROFILE, IMAGE_IDS, IMAGE_INFO);
  assert.ok(record);
  const d = decodeRecord(record, PROFILE);
  const b0 = d.layers.block0.layers, b1 = d.layers.block1.layers;
  assert.equal(b0[2].blend, 5, "blend 5 written as-is");
  assert.equal(b1[2].blend, 5);
  assert.equal(b0[0].blend, -1, "VM blend 0 becomes the native -1 (normal)");
  assert.equal(b0[2].preset, 3, "the STEC preset is written");
  assert.equal(b0[0].preset, 0, "a layer with no STEC keeps preset 0");
});

test("snapshotToRecomp is pure (does not mutate its inputs)", () => {
  const s = snapshot();
  const before = JSON.stringify(s);
  const { recomp } = snapshotToRecomp(s, SCRIPT, IMAGE_INFO);
  assert.ok(recomp);
  assert.equal(JSON.stringify(s), before, "the snapshot is unchanged");
});

test("snapshotToRecomp derives the scene (F110) from flow.current or the last RTST", () => {
  // a genuine vm snapshot keeps the scene in the flowchart, not in vars
  const s = snapshot();
  delete s.vars.F110;
  s.flow = { current: 51 };
  assert.equal(snapshotToRecomp(s, SCRIPT, IMAGE_INFO).recomp.vars.F110, 51, "from flow.current");
  // a snapshot whose vars already carry F110 keeps it (a synthetic round-trip)
  const s2 = snapshot();
  s2.flow = { current: 51 };
  assert.equal(snapshotToRecomp(s2, SCRIPT, IMAGE_INFO).recomp.vars.F110, 65, "vars.F110 wins");
  // no flow: the last RTST before pc
  const s3 = snapshot();
  delete s3.vars.F110;
  delete s3.flow;
  assert.equal(snapshotToRecomp(s3, SCRIPT, IMAGE_INFO).recomp.vars.F110, 65, "from RTST 65 at pc 0");
});

test("snapshotToRecomp normalises lowercase script image names to the uppercase tables", () => {
  const s = snapshot();
  s.layers[0].image = "img0597";   // the scripts spell image names in lowercase; the tables are uppercase
  const { recomp } = snapshotToRecomp(s, SCRIPT, IMAGE_INFO);
  assert.equal(recomp.liveLayers[0].image, "IMG0597");
  assert.equal(recomp.committedLayers[0].image, "IMG0597");
});

test("snapshotToRecomp maps the flow path and secondary lines to F201+/F600+ bits", () => {
  const s = snapshot();
  delete s.vars.F110;
  s.flow = { path: [51, 48], secondary: [605, 608], current: 51 };
  const vars = snapshotToRecomp(s, SCRIPT, IMAGE_INFO).recomp.vars;
  assert.equal(vars.F110, 51, "current scene");
  assert.equal(vars.F207 & 0x08, 0x08, "scene 51 -> F207 bit 3");
  assert.equal(vars.F207 & 0x01, 0x01, "scene 48 -> F207 bit 0");
  assert.equal(vars.F605 & 0x02, 0x02, "line 605 -> F605 bit 1 (605-564=41, 41>>3=5, bit 1)");
  assert.equal(vars.F605 & 0x10, 0x10, "line 608 -> F605 bit 4 (44, bit 4)");
});
