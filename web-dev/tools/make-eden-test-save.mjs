// make-eden-test-save.mjs - build a disposable native save (savedata000) for manual Eden validation of assembleNativeRecord.
// Reads a copy of a real save (read-only), reverse-engineers a known-good recomp save point from golden slot 82 (scene 65,
// all-A-class layers: IMG0597 background + IMG0116 characters + IMG0116_03_03 blur), assembles its native record, validates
// structure + container boundaries, and writes the result to the chosen output directory (default /tmp/eden-test-save).
//
//   node web-dev/tools/make-eden-test-save.mjs "/path/to/your/savedata000" [--out /tmp/eden-test-save]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeRecord, decodeAudio, assembleNativeRecord, writeNativeRecord, FILE_SIZE, SNAPSHOT_SIZE, NEWEST, LAST_SLOT } from "../../web/app/js/nativesave.js";
import { REC } from "../../web/app/js/nativeslots.js";
import { NATIVE_PROFILES } from "../../web/app/js/native-tables.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const opt = (name, or) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : or; };
const ORIGINAL = args[0];
if (!ORIGINAL) { console.error("usage: make-eden-test-save.mjs <savedata000> [--out DIR]"); process.exit(2); }
const OUT_DIR = opt("--out", "/tmp/eden-test-save");
const OUT_PATH = join(OUT_DIR, "savedata000");

const sha256 = (b) => createHash("sha256").update(b).digest("hex");

// 1. read the original (read-only) and its slot 82 record
const original = readFileSync(ORIGINAL);
console.log(`original save: ${ORIGINAL}`);
console.log(`original sha256: ${sha256(original)}`);

const F4 = NATIVE_PROFILES.find((p) => p.id === "F4B3318D");
const slot82 = original.subarray(0x1800 + 82 * 0x7200, 0x1800 + 82 * 0x7200 + 0x7140);
const d = decodeRecord(slot82, F4);

// 2. reverse-engineer the recomp save point (image ids -> names, engine units -> script units)
const imageIds = JSON.parse(readFileSync(join(root, "web/assets/image_ids.json"), "utf8"));
const rev = {};
for (const [k, v] of Object.entries(imageIds)) rev[v] = k;

// 2b. the image records the encoder reads for the pivot point, exactly as vm.js builds gfx.images: images.json [w, h, flag],
// then system.json pivots (fractions) and pivotCuts, then the imageSizes exceptions folded into the pivot fractions.
const images = JSON.parse(readFileSync(join(root, "web/assets/images.json"), "utf8"));
const system = JSON.parse(readFileSync(join(root, "web/assets/system.json"), "utf8"));
const imageInfo = {};
for (const [name, info] of Object.entries(images)) imageInfo[name] = info.slice();
for (const [name, [ax, ay]] of Object.entries(system.pivots || {})) {
  const info = imageInfo[name];
  if (info) imageInfo[name] = [info[0], info[1], info[2], ax, ay];
}
for (const [name, [cx, cy]] of Object.entries(system.pivotCuts || {})) {
  const info = imageInfo[name];
  if (info) imageInfo[name] = [info[0], info[1], info[2], info[3] ?? 0.5, info[4] ?? 0.5, cx, cy];
}
for (const [name, [tw, th]] of Object.entries(system.imageSizes || {})) {
  const info = imageInfo[name];
  if (info) {
    info[3] = (info[3] ?? 0.5) * tw / info[0];
    info[4] = (info[4] ?? 0.5) * th / info[1];
  }
}

const toRecomp = (block) => block.layers
  .map((L, i) => {
    if (L.image < 0) return null;
    return {
      id: i,
      image: rev[L.image],
      x: L.x * 2,                    // engine x -> script x
      y: L.y * 1.5,                  // engine y -> script y (x 3/2)
      zx: Math.round(L.zoomX * 1000 / 640),
      zy: Math.round(L.zoomY * 1000 / 362),
      targetX: L.targetX, targetY: L.targetY,   // the STZ4 zoom target (0x7d4/0x824)
      alpha: L.alpha, z: L.z, rot: L.rot,
      link: L.link, parent: L.sbas === 0xffff ? -1 : L.sbas,
      // the panel: clip (x/y sign-extended, width/height as stored), border, frame
      clip: L.clipW !== 0 || L.clipH !== 0 ? [(L.clipX << 16) >> 16, (L.clipY << 16) >> 16, L.clipW, L.clipH] : null,
      border: L.border, frame: L.frame,
      // the STMA motion (track id + step + pause). The elapsed frame counter is reset on load, so it is not carried.
      motion: L.motionTrack !== 0 ? { id: L.motionTrack, step: L.motionStep, held: L.motionPause ? 1 : null } : null,
    };
  })
  .filter(Boolean);

const recomp = {
  posA: d.header.posA, posB: d.header.posB,
  scriptNumber: d.header.scriptNumber,
  zCurrent: d.header.zCode * 256 + d.header.zIndex,
  vars: d.vars,
  committedLayers: toRecomp(d.layers.block0),
  liveLayers: toRecomp(d.layers.block1),
  audio: { bgm: { n: 59 }, lastMusic: 100 },
  msgId: d.msg.replace(/^\$/, ""),
  when: d.date.when,
};

console.log(`recomp save point: script ${recomp.scriptNumber}, scene F110=${recomp.vars.F110}, message ${recomp.msgId}, ${recomp.committedLayers.length} layers`);
console.log(`  layers: ${recomp.committedLayers.map((l) => `${l.image}@${l.id}`).join(", ")}`);

// 3. assemble the native record
const { record, error } = assembleNativeRecord(recomp, F4, imageIds, imageInfo);
if (error) { console.error(`ASSEMBLY FAILED: ${error}`); process.exit(1); }
console.log(`assembled record: ${record.length} bytes`);

// 4. validate the record against slot 82's reconstructible fields
const a = decodeRecord(record, F4);
const same = (name, got, want) => {
  if (got !== want) { console.error(`MISMATCH ${name}: assembled ${got} != golden ${want}`); process.exit(1); }
  return got;
};
same("script", a.header.scriptNumber, d.header.scriptNumber);
same("posA", a.header.posA, d.header.posA);
same("posB", a.header.posB, d.header.posB);
same("zCode", a.header.zCode, d.header.zCode);
same("zIndex", a.header.zIndex, d.header.zIndex);
same("msg", a.msg, d.msg);
same("F110", a.vars.F110, d.vars.F110);
same("F022", a.vars.F022, d.vars.F022);
const aSnap = record.subarray(REC.snap, REC.snap + SNAPSHOT_SIZE);
same("music", decodeAudio(aSnap).music, 59);
same("musicVol", decodeAudio(aSnap).musicVol, 100);
for (let i = 0; i < 40; i++) {
  const A = a.layers.block0.layers[i], G = d.layers.block0.layers[i];
  same(`L${i}.image`, A.image, G.image);
  if (G.image < 0) continue;   // inactive layers keep stale x/y/zoom/pivot in the golden; the neutral path defaults them
  same(`L${i}.x`, A.x, G.x);
  same(`L${i}.y`, A.y, G.y);
  same(`L${i}.alpha`, A.alpha, G.alpha);
  same(`L${i}.z`, A.z, G.z);
  same(`L${i}.rot`, A.rot, G.rot);
  same(`L${i}.zoomX`, A.zoomX, G.zoomX);
  same(`L${i}.zoomY`, A.zoomY, G.zoomY);
  same(`L${i}.pivotX`, A.pivotX, G.pivotX);
  same(`L${i}.pivotY`, A.pivotY, G.pivotY);
  same(`L${i}.targetX`, A.targetX, G.targetX);
  same(`L${i}.targetY`, A.targetY, G.targetY);
  same(`L${i}.clipX`, A.clipX, G.clipX);
  same(`L${i}.clipY`, A.clipY, G.clipY);
  same(`L${i}.clipW`, A.clipW, G.clipW);
  same(`L${i}.clipH`, A.clipH, G.clipH);
  same(`L${i}.border`, A.border, G.border);
  same(`L${i}.frame`, A.frame, G.frame);
  same(`L${i}.motionTrack`, A.motionTrack, G.motionTrack);
  same(`L${i}.motionStep`, A.motionStep, G.motionStep);
  same(`L${i}.motionPause`, A.motionPause, G.motionPause);
  same(`L${i}.motionElapsed`, A.motionElapsed, 0);   // the native resets elapsed on load, so the encoder writes 0 (not the golden's 300/382)
}
console.log("validated: all reconstructible fields (header, message, music, variables, layers) match golden slot 82");

// 5. build the container: valid system data from the original, empty records, the assembled record in slot 0
const container = new Uint8Array(FILE_SIZE);
container.set(original.subarray(0, 0x1800), 0);   // system data (config/flags/newest/lastSlot)
const out = writeNativeRecord(container, 0, record, { newest: 0, lastSlot: 0 });

// 6. validate container boundaries
const at0 = REC.first + 0 * REC.stride;
const recOK = Buffer.from(out.subarray(at0, at0 + REC.size)).equals(Buffer.from(record));
const padOK = out.subarray(at0 + REC.size, at0 + REC.stride).every((v) => v === 0);
const otherSlotsEmpty = (() => {
  for (let n = 1; n < REC.count; n++) {
    const at = REC.first + n * REC.stride;
    const dv = new DataView(out.buffer, out.byteOffset + at, REC.stride);
    if (dv.getUint16(0, true) !== 0 || dv.getUint16(2, true) !== 0) return false;
  }
  return true;
})();
const sysOK = (() => {
  for (let i = 0; i < 0x1800; i++) {
    if (i === NEWEST || i === NEWEST + 1 || i === LAST_SLOT || i === LAST_SLOT + 1) continue;   // set to 0 for slot 0
    if (out[i] !== original[i]) return false;
  }
  return true;
})();
if (!recOK) { console.error("container: slot 0 record mismatch"); process.exit(1); }
if (!padOK) { console.error("container: slot 0 padding not zeroed"); process.exit(1); }
if (!otherSlotsEmpty) { console.error("container: other slots are not empty"); process.exit(1); }
if (!sysOK) { console.error("container: system data differs from the original"); process.exit(1); }
if (out[NEWEST] !== 0 || out[NEWEST + 1] !== 0 || out[LAST_SLOT] !== 0 || out[LAST_SLOT + 1] !== 0) { console.error("container: newest/lastSlot not zeroed"); process.exit(1); }
console.log("container boundaries: slot 0 = the assembled record, padding zeroed, slots 1-139 empty, system data intact (newest/lastSlot -> 0)");

// 7. write the test artifact
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(OUT_PATH, out);
console.log(`\nWROTE ${OUT_PATH}`);
console.log(`size: ${out.length} bytes (0x${out.length.toString(16)})`);
console.log(`sha256: ${sha256(out)}`);
console.log(`record sha256: ${sha256(record)}`);
