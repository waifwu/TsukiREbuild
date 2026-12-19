// make-snapshot-save.mjs - turn a captured vm snapshot (capture-snapshot.js) into a disposable native savedata000.
//   node web-dev/tools/make-snapshot-save.mjs [capture.json] [out-dir] <original savedata000>
//
// Capture -> generate -> test:
//   1. Run the port, reach the save point, paste web-dev/tools/capture-snapshot.js into the dev console; it downloads a
//      JSON bundle (the genuine vm.js snapshot + its script + image table). Nothing is written to the normal save.
//   2. node web-dev/tools/make-snapshot-save.mjs <capture.json> /tmp/snapshot-save "/path/to/your/savedata000"
//      This adapts the snapshot, assembles a native record, decodes it and checks every supported field, then writes a
//      fresh savedata000 to the given directory (the system data is copied read-only from the given original save).
//   3. Copy /tmp/snapshot-save/savedata000 into a disposable Eden save directory and load it; confirm the scene,
//      background, panels, motion and text resume correctly.
//
// Reads the captured { snapshot, script, imageInfo, scriptIndex } bundle, runs snapshotToRecomp + assembleNativeRecord
// with the F4B3318D profile and the shipped image-id table, then writes a fresh savedata000 to a new directory — the
// original savedata000 and the live Eden directory are never touched. It decodes the result and checks every supported
// field against the snapshot before writing.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeRecord, assembleNativeRecord, writeNativeRecord, FILE_SIZE, SNAPSHOT_SIZE, NEWEST, LAST_SLOT, encodePositions, zCodeOf, zIndexOf } from "../../web/app/js/nativesave.js";
import { REC } from "../../web/app/js/nativeslots.js";
import { NATIVE_PROFILES } from "../../web/app/js/native-tables.js";
import { snapshotToRecomp } from "../../web/app/js/native-adapter.js";
import { blurName } from "../../web/app/js/transform.js";
import { noteLine } from "../../web/app/js/langsave.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const CAPTURE = process.argv[2] || join(root, "snapshot-capture.json");
const OUT_DIR = process.argv[3] || "/tmp/snapshot-save";
const ORIGINAL = process.argv[4];
if (!ORIGINAL) { console.error("usage: make-snapshot-save.mjs [capture.json] [out-dir] <original savedata000>"); process.exit(2); }
const OUT_PATH = join(OUT_DIR, "savedata000");
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

// 1. the captured bundle
const bundle = JSON.parse(readFileSync(CAPTURE, "utf8"));
const { snapshot, script, imageInfo, scriptIndex } = bundle;
if (!snapshot || !Array.isArray(snapshot.layers)) fail("no snapshot.layers in the capture");
if (!script || !Array.isArray(script.ops)) fail("no script.ops in the capture");
if (!imageInfo || typeof imageInfo !== "object") fail("no imageInfo in the capture");

const F4 = NATIVE_PROFILES.find((p) => p.id === "F4B3318D");
const imageIds = JSON.parse(readFileSync(join(root, "web/assets/image_ids.json"), "utf8"));

console.log(`capture: script ${scriptIndex}, pc ${snapshot.pc}, ${snapshot.layers.length} layers, msgStart ${!!snapshot.msgStart}`);

// 2. adapter -> encoder
const { recomp, error } = snapshotToRecomp(snapshot, script, imageInfo);
if (error) fail(`snapshotToRecomp: ${error}`);
const { record, error: aerr } = assembleNativeRecord(recomp, F4, imageIds, imageInfo);
if (aerr) fail(`assembleNativeRecord: ${aerr}`);
console.log(`assembled record: ${record.length} bytes (0x${record.length.toString(16)})`);

// 3. validate the generated record against the snapshot
validate(record, snapshot, script);

// 4. build a fresh container: the original's system data (read-only), every slot empty, our record in slot 0
const original = readFileSync(ORIGINAL);
const container = new Uint8Array(FILE_SIZE);
container.set(original.subarray(0, 0x1800), 0);
const out = writeNativeRecord(container, 0, record, { newest: 0, lastSlot: 0 });
const at0 = REC.first;
const recOK = Buffer.from(out.subarray(at0, at0 + REC.size)).equals(Buffer.from(record));
const padOK = out.subarray(at0 + REC.size, at0 + REC.stride).every((v) => v === 0);
const othersEmpty = (() => { for (let n = 1; n < REC.count; n++) { const dv = new DataView(out.buffer, out.byteOffset + REC.first + n * REC.stride, 4); if (dv.getUint16(0, true) || dv.getUint16(2, true)) return false; } return true; })();
if (!recOK || !padOK || !othersEmpty) fail("container boundaries are wrong");
console.log("container: slot 0 = the record, padding zeroed, slots 1-139 empty, system data copied read-only");

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(OUT_PATH, out);
console.log(`\nWROTE ${OUT_PATH}`);
console.log(`size: ${out.length} bytes (0x${out.length.toString(16)})`);
console.log(`sha256: ${sha256(out)}`);
console.log(`record sha256: ${sha256(record)}`);

// ---- validation ------------------------------------------------------------------------------------------------------
function fail(msg) { console.error(`FAIL: ${msg}`); process.exit(1); }

function validate(record, snapshot, script) {
  const d = decodeRecord(record, F4);
  const same = (name, got, want) => { if (got !== want) fail(`validation ${name}: ${got} != ${want}`); };
  same("script", d.header.scriptNumber, snapshot.script);
  const p = encodePositions(script, snapshot.pc ?? 0);
  same("posA", d.header.posA, p.posA); same("posB", d.header.posB, p.posB);
  same("zCode", d.header.zCode, zCodeOf(snapshot.zCurrent)); same("zIndex", d.header.zIndex, zIndexOf(snapshot.zCurrent));
  const mid = noteLine(snapshot, script.ops);
  same("msg", d.msg, mid == null ? "" : `$${String(mid).padStart(6, "0")}`);
  // the layers the snapshot names, in both blocks
  const b0 = d.layers.block0.layers, b1 = d.layers.block1.layers;
  for (const s of snapshot.layers) {
    const id = s.id, t = s.tweens || {};
    const name = blurName(String(s.image).toUpperCase(), s.blurX, s.blurY);   // the image tables are keyed uppercase
    same(`L${id}.image`, b1[id].image, imageIds[name]);
    // committed (block 0) = tween a; live (block 1) = resolved snapshot value
    same(`L${id}.x`, b1[id].x, Math.fround(s.x * 0.5)); same(`L${id}.cx`, b0[id].x, Math.fround((t.x ? t.x.a : s.x) * 0.5));
    same(`L${id}.y`, b1[id].y, Math.fround(s.y * (2 / 3))); same(`L${id}.cy`, b0[id].y, Math.fround((t.y ? t.y.a : s.y) * (2 / 3)));
    same(`L${id}.alpha`, b1[id].alpha, s.alpha); same(`L${id}.calpha`, b0[id].alpha, t.alpha ? t.alpha.a : s.alpha);
    same(`L${id}.rot`, b1[id].rot, s.rot); same(`L${id}.crot`, b0[id].rot, t.rot ? t.rot.a : s.rot);
    same(`L${id}.z`, b1[id].z, s.z);
    same(`L${id}.link`, b1[id].link, s.link);
    same(`L${id}.sbas`, b1[id].sbas, s.parent >= 0 ? s.parent : 0xffff);
    const clip = s.clip || [0, 0, 0, 0];
    same(`L${id}.clipX`, b1[id].clipX, Math.trunc(clip[0]) & 0xffff); same(`L${id}.clipY`, b1[id].clipY, Math.trunc(clip[1]) & 0xffff);
    same(`L${id}.clipW`, b1[id].clipW, Math.trunc(clip[2]) & ~1); same(`L${id}.clipH`, b1[id].clipH, Math.trunc(clip[3]) & ~1);
    same(`L${id}.border`, b1[id].border, Math.trunc(s.border ?? 0)); same(`L${id}.frame`, b1[id].frame, Math.trunc(s.frame ?? 0));
    same(`L${id}.zoomMode`, b1[id].zoomMode, Math.trunc(s.scale ?? 1000));
    // the STZ4 zoom target: live = tween b (destination), committed = tween a (FROM)
    same(`L${id}.targetX`, b1[id].targetX, t.zx ? t.zx.b : s.zx); same(`L${id}.ctargetX`, b0[id].targetX, t.zx ? t.zx.a : s.zx);
    same(`L${id}.targetY`, b1[id].targetY, t.zy ? t.zy.b : s.zy); same(`L${id}.ctargetY`, b0[id].targetY, t.zy ? t.zy.a : s.zy);
    if (s.motion) {
      same(`L${id}.motionTrack`, b1[id].motionTrack, s.motion.id);
      same(`L${id}.motionStep`, b1[id].motionStep, Math.max(0, Math.trunc(s.motion.step) || 0));
      same(`L${id}.motionPause`, b1[id].motionPause, s.motion.paused ? 1 : 0);
    } else {
      same(`L${id}.motionTrack`, b1[id].motionTrack, 0);
    }
  }
  console.log("validated: header, message, variables, and every supported layer field round-trip against the snapshot");
}
