// nativesave.js - write a slot of the original (Switch) game in its native format, savedata000 (gamesave.js has the file layout; the layout
// constants here are the importer's, nativeslots.js). This is the reverse of the importer: the port's state becomes a native record. Pure
// (no DOM, no side effects) except the container writer, which always works on a copy and never touches the input.
//
// A native record (0x7140 bytes, slot n at 0x1800 + 0x7200 n, 0xc0 bytes of zero padding to the stride):
//   +0x0000  u16 version marker (0x3f2 current), +0x0002 u16 used flag (1), +0x0004 u16 history count (max(ring + 1, 1)), +0x0006 2 bytes 0
//   +0x0008  the snapshot, 0x3aa8 bytes (0x527f0 copies it; 0x5a910 writes it; 0x5baf0 restores it)
//   +0x3ab0  the history block, 0x3688 bytes (the first bytes of the record's backlog ring entry)
//   +0x7138  the date, 8 bytes: u16 year, then month, day, hour, minute, second, one byte of padding
// The snapshot's fields this phase writes (the importer's nativeslots.js reads the same offsets):
//   snap +0x08  u32 posA, snap +0x10 u32 posB   (the script position, written as the game reads it: `_NAME(args);`)
//   snap +0x3402 the fixed variable list (38 x s16), snap +0x3482 the bit variables, snap +0x3489 the byte variables
//   snap +0x3684 the message id as ASCII (`$nnnnnn`)
// The two 0x19b8 layer state blocks and the rest of the snapshot are NOT written here (Phase C); they stay zero for now.
import { REC, FIXED_VARS, varName } from "./nativeslots.js";
import { blurName, imageSize, defaultPivot } from "./transform.js";

export const FILE_SIZE = 0x3e7000;              // gamesave.js GAME.size
export const NEWEST = 0x161e, LAST_SLOT = 0x1622;   // gamesave.js GAME.newest / GAME.lastSlot
export const SNAPSHOT_SIZE = 0x3aa8;
export const HISTORY = REC.snap + SNAPSHOT_SIZE;    // 0x3ab0
export const HISTORY_SIZE = REC.date - HISTORY;     // 0x3688
// The one original-game build this writer targets, and its verified flat-image hash (web-dev/audit/native-slot-import.md): F4B3318D... is the
// tsukihimates-patched game = the project's audit build (marker 0x3f2, 42-entry bit table, image ids from web/assets/image_ids.json). Encode only
// for this build; refuse the others (94A8CBEE writes 0x3ed and is not fully documented).
export const BUILD_ID = "F4B3318D";
export const IMAGE_SHA256 = "ac6b01203d0e82e33c38ca9ef2fa0d55f1e55d851919196f9073cdafc41b7951";
export const isTargetBuild = (id) => id === BUILD_ID;
const POS_A = 8, POS_B = 0x10;
const VOICE = 0x35b8;   // snapshot: the voice (s32; -1 = none). The only non-zero field of the 0x35b5-0x3684 block in a plain message-wait save.

// The saved-page region (snapshot 0x3684..0x3aa8), as the restore 0x5baf0 reads it (disassembled):
//   0x3684..0x3884  PAGE_SIZE (0x200) bytes: the page — a run of null-terminated identifiers (the current message id, then the previous lines'
//                   ids with glue/keep markers), copied verbatim to the live page buffer 0x146ec28 on a load.
//   0x3884..0x38ae  per-channel delay bytes (two 20-byte signed tables read by the 0x3914 delay-slot loop) — raw for now.
//   0x38ae..0x3914  the text-window state (three small structs, all zero when the window is static/fully open) — raw for now.
//   0x3914..0x3aa4  the 20 delay slots, 0x14 bytes each (S39: what a delayed SE command still has to do) — raw for now.
//   0x3aa4..0x3aa8  4 bytes of zero padding.
export const PAGE_SIZE = 0x200;
export const TEXT_STATE = REC.msg + PAGE_SIZE;   // 0x3884
export const DELAY_SLOTS = 0x3914;

// The layer region (snapshot 0x50..0x3402), as the restore 0x5baf0 reads it (disassembled): two 0x19b8-byte layer state blocks and the
// motion slots. 0x5baf0 copies block 0 to the live state 0xae0250, block 1 to 0xae08d0, merges block 1 into block 0 (0x152730) and
// re-copies block 0. The blocks are the engine's own serialization of 40 layer records (image id, position, scale, rotation, alpha,
// blend, link, clip, colour, pivot, ...) with no image names or plain positions in them (web-dev/audit/native-slot-import.md: "not
// decoded"). Stage 4 splits them structurally and carries them raw; the per-layer field mapping is a separate, larger effort.
export const LAYER_BLOCK = 0x19b8;
export const LAYER_BLOCK_0 = 0x50;
export const LAYER_BLOCK_1 = LAYER_BLOCK_0 + LAYER_BLOCK;   // 0x1a08
export const MOTION_SLOTS = LAYER_BLOCK_1 + LAYER_BLOCK;    // 0x33c0: 8 motion slots (8 x 8 bytes) + one u16, to REC.fixed

const put16 = (b, o, v) => { b[o] = v & 255; b[o + 1] = (v >> 8) & 255; };
const put32 = (b, o, v) => { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; b[o + 2] = (v >>> 16) & 255; b[o + 3] = (v >>> 24) & 255; };

// The date the game writes (record +0x7138): year u16, then month, day, hour, minute, second, one pad byte.
export function encodeDate(when) {
  const b = new Uint8Array(8);
  const d = when instanceof Date ? when : new Date(when);
  put16(b, 0, d.getFullYear());
  b[2] = d.getMonth() + 1; b[3] = d.getDate(); b[4] = d.getHours(); b[5] = d.getMinutes(); b[6] = d.getSeconds(); b[7] = 0;
  return b;
}

// Where a script's command k stands, written as the text the game reads (`_NAME(args);`, a ZM message's name 7 characters, each label Z command
// put back): the command ends at `end` and starts at `start`, so a save of it has posA = start - 1 and posB = end (nativeslots.js nativeStop).
export function encodePositions(script, pc) {
  const { ops = [], zl = {}, zm = {} } = script || {};
  let off = 0, start = 0;
  for (let k = 0; k <= pc; k++) {
    for (const z of zl[k] || []) off += 1 + 7 + 1 + String(z[1] ?? "").length + 2;
    start = off;
    const o = ops[k];
    off += 1 + (k in zm ? 7 : String(o[0]).length) + 1 + o.slice(1).join(",").length + 2;
  }
  return { posA: start - 1, posB: off };
}

// The variables into the snapshot's three lists: the fixed list (38 x s16 in FIXED_VARS order), the byte variables (profile.byte), the bit
// variables (profile.bit). Byte values are 0-255, bit values 0 or 1; a variable the state does not hold is 0.
export function encodeVariables(vars, profile) {
  const fixed = new Int16Array(FIXED_VARS.length);
  FIXED_VARS.forEach((v, i) => { fixed[i] = Math.trunc(Number(vars?.[varName(v)]) || 0); });
  const bytes = new Uint8Array(profile?.byte?.length || 0);
  (profile?.byte || []).forEach((v, i) => { bytes[i] = Math.trunc(Number(vars?.[varName(v)]) || 0) & 0xff; });
  const bits = new Uint8Array(Math.ceil((profile?.bit?.length || 0) / 8));
  (profile?.bit || []).forEach((v, i) => { if (vars?.[varName(v)]) bits[i >> 3] |= 1 << (i & 7); });
  return { fixed, bytes, bits };
}

// A 0x3aa8 snapshot from the pieces this phase writes. msg is `$nnnnnn` (the leading $ is how the game stores it). The layer blocks and the
// rest stay zero.
export function buildSnapshot({ vars, profile, posA = 0, posB = 0, msg = "" } = {}) {
  const snap = new Uint8Array(SNAPSHOT_SIZE);
  const dv = new DataView(snap.buffer);
  put32(snap, POS_A, posA >>> 0); put32(snap, POS_B, posB >>> 0);
  const { fixed, bytes, bits } = encodeVariables(vars, profile);
  fixed.forEach((v, i) => dv.setInt16(REC.fixed + 2 * i, v, true));
  snap.set(bits, REC.bits);
  snap.set(bytes, REC.bytes);
  for (let i = 0; i < 16; i++) snap[REC.msg + i] = i < msg.length ? msg.charCodeAt(i) & 0x7f : 0;
  return snap;
}

// ---- the snapshot header (Phase D3a Stage 1) -----------------------------------------------------------------------------------------
// CONFIRMED forward mappings from the recomp's state (vm.js snapshot): the script number is `save.script`; posA/posB come from
// encodePositions(script, save.pc); the Z command's block and index are `save.zCurrent` packed as block x 256 + index (vm.js: 0xae0810 /
// 0xae0818), so the native +0x1a (code) is zCurrent >> 8 and +0x1c (index) is zCurrent & 0xff.

export const zCodeOf = (zCurrent) => (zCurrent == null ? 0 : zCurrent >> 8);
export const zIndexOf = (zCurrent) => (zCurrent == null ? 0 : zCurrent & 0xff);

// The native voice field (snapshot +0x35b8): -1 = none, else 0x0100_0000 | n for voice number n (slots 84/81 hold 0x010000C3 / 0x010000B8).
// The recomp keeps the voice NAME in save.voice; the name -> number lookup belongs to the audio stage, so this takes the number.
export const encodeVoice = (voiceNumber) => (voiceNumber == null ? -1 : 0x01000000 | Number(voiceNumber));

// The 0x50-byte snapshot header from its fields. leadingA/leadingB (the leading words, +0x00/+0x02) and the music/SE slots (+0x22..+0x50)
// are still carried raw: their meaning is not established (see the Stage 1 report), so they are not guessed here.
export function encodeHeader({ leadingA = 0, leadingB = 0, posA = 0, posB = 0, scriptNumber = 0, zCode = 0, zIndex = 0, flag1e = 0, flag1f = 0, recordType = 0, musicSe = null } = {}) {
  const out = new Uint8Array(0x50);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, leadingA, true); dv.setUint16(2, leadingB, true);
  dv.setUint32(8, posA >>> 0, true); dv.setUint32(0x10, posB >>> 0, true);
  dv.setUint16(0x18, scriptNumber, true); dv.setUint16(0x1a, zCode, true); dv.setUint16(0x1c, zIndex, true);
  out[0x1e] = flag1e; out[0x1f] = flag1f;
  dv.setUint16(0x20, recordType, true);
  if (musicSe) out.set(musicSe.subarray(0, 0x2e), 0x22);   // 0x22..0x50
  return out;
}

// Rebuild a snapshot from a decodeRecord result, re-writing the fields whose meaning is established (header, variables, voice, the page ids)
// and carrying the still-raw regions (layer state, music/SE slots, the voice/task block, the page's zero tail, the text-window/delay state)
// verbatim. Used by the golden round-trip to prove the established fields are recreated from decoded state, not copied.
export function rebuildSnapshot(d, profile) {
  const snap = new Uint8Array(SNAPSHOT_SIZE);
  const s = new DataView(snap.buffer);
  snap.set(encodeHeader({ ...d.header, flag1e: d.headerRaw[0x1e], flag1f: d.headerRaw[0x1f], musicSe: encodeAudio(decodeAudio(d.headerRaw)) }), 0);
  snap.set(encodeLayers(d.layers), LAYER_BLOCK_0);                // 0x50-0x3402: raw (two layer blocks + motion slots)
  const { fixed, bytes, bits } = encodeVariables(d.vars, profile);
  fixed.forEach((v, i) => s.setInt16(REC.fixed + 2 * i, v, true));
  snap.set(bits, REC.bits); snap.set(bytes, REC.bytes);           // 0x3402-0x35b5: variables
  snap.set(d.voiceTask, 0x35b5);                                  // 0x35b5-0x3684: raw, voice re-written
  s.setInt32(VOICE, d.voice, true);
  const page = encodePage({ ids: d.page.ids });                   // 0x3684-0x3884: the page ids re-created from decoded state
  snap.set(page, REC.msg);
  snap.set(d.page.rest, REC.msg + page.length);                   // the zero bytes after the run, carried
  snap.set(d.textState, TEXT_STATE);                              // 0x3884-0x3914: raw (per-channel delay bytes + text-window state)
  snap.set(d.delaySlots, DELAY_SLOTS);                            // 0x3914-0x3aa8: raw (the 20 delay slots + padding)
  return snap;
}

// ---- the music and SE slots (Phase D3a Stage 2) ---------------------------------------------------------------------------------------
// The snapshot header's audio slots (+0x22..+0x4e): the music number at +0x22 (0xffff = none), a music volume byte at +0x24, then one u16 per
// SE channel 0-19 at +0x26..+0x4c (0xffff = none), and a reserved u16 at +0x4e. CONFIRMED: +0x22 is the music number (slots 82/83/84 hold 59/35/57).
// PARTIAL: +0x24 (the music's volume, 100/80/60 in those slots) and the SE channel numbering (the recomp keeps SEs by name; the name -> number
// table belongs to a later stage), so those are carried as decoded u16 without a deeper interpretation.

export function decodeAudio(snapshot) {
  const s = new DataView(snapshot.buffer, snapshot.byteOffset, snapshot.length);
  const music = s.getUint16(0x22, true), musicVol = s.getUint16(0x24, true), reserved = s.getUint16(0x4e, true);
  const se = [];
  for (let ch = 0; ch < 20; ch++) se.push(s.getUint16(0x26 + 2 * ch, true));
  return { music, musicVol, se, reserved, raw: snapshot.subarray(0x22, 0x50) };
}

export function encodeAudio({ music = 0xffff, musicVol = 0, se = [], reserved = 0 } = {}) {
  const out = new Uint8Array(0x2e);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, music, true);
  dv.setUint16(2, musicVol, true);
  for (let ch = 0; ch < 20; ch++) dv.setUint16(4 + 2 * ch, se[ch] ?? 0xffff, true);
  dv.setUint16(0x2c, reserved, true);
  return out;
}

// The forward mapping from the recomp's audio snapshot (audio.js snapshot(): { bgm: { n, vol, loop }, se: [{ ch, name, vol, opts }], last, lastMusic })
// to the native slots. CONFIRMED: music = bgm.n (the 1-based music number, 0xffff = none); musicVol = lastMusic (the last scripted music volume,
// which persists after the music stops: slot 22 has music 0xffff but a volume 70). NOT yet mapped: the SE channels — the recomp keeps SEs by name
// and no name -> number table is shipped, so those slots are left 0xffff (none) rather than guessed.
export function encodeAudioFromRecomp(recompAudio) {
  const a = recompAudio || {};
  const se = [];
  // (later stage) for (const c of a.se || []) se[c.ch] = <SE name -> number lookup>;
  return encodeAudio({ music: a.bgm?.n ?? 0xffff, musicVol: a.lastMusic ?? 0, se, reserved: 0 });
}

// ---- the saved page (Phase D3a Stage 3) ----------------------------------------------------------------------------------------------
// The native saved page (snapshot +0x3684, PAGE_SIZE bytes) is a run of null-terminated identifiers: the current message id ("$nnnnnn"),
// then the previous lines' identifiers — message ids ("nnnnnn"), glued lines ("nnnnnn$nnnnnn"), @k keep markers ("k"), MSAD fragments, and
// empty entries for blank lines. The run ends at an empty entry followed by another null; the rest of the page region is zero. CONFIRMED: the
// first entry is the current message id (slots 82/83/84: $002081 / $001740 / $001929). PARTIAL: the later entries are a cross-scene backlog of
// the lines shown before the current one (slot 82's 002019/001928 are messages of earlier scripts 23/21), and their exact glue/keep encoding
// is not reproduced by the port (it derives the line from pc + script, not from this run), so they are carried as opaque strings, not guessed.

export function decodePage(snapshot) {
  const ids = [];
  let at = REC.msg;
  const end_ = TEXT_STATE;
  for (;;) {
    let stop = at;
    while (stop < end_ && snapshot[stop] !== 0) stop++;
    const s = String.fromCharCode(...snapshot.subarray(at, stop));
    ids.push(s);
    at = stop + 1;
    if (s === "" && (at >= end_ || snapshot[at] === 0)) break;   // the run ends at a blank entry followed by another null
    if (at >= end_) break;
  }
  return { ids, msgId: ids[0] || "", lines: ids.slice(1), rest: snapshot.subarray(at, end_) };
}

export function encodePage({ ids = [] } = {}) {
  const body = [];
  for (const s of ids) { for (let i = 0; i < s.length; i++) body.push(s.charCodeAt(i) & 0x7f); body.push(0); }
  return new Uint8Array(body);
}

// The forward mapping from the recomp's save (vm.js snapshot) to the native page. CONFIRMED: the current message id is the record's note
// (langsave.js noteLine -> the newest message number, "$nnnnnn"). NOT yet mapped: the previous lines' ids — the recomp keeps the page as plain
// text (`page`/`html`), not as the native run of line ids, and deriving that cross-scene backlog (with its glue/keep markers) is a later stage.
// So only the current id is written; the previous-line backlog is omitted rather than guessed. Takes the message id as a number or "$nnnnnn".
export function encodePageFromRecomp({ msgId } = {}) {
  const s = String(msgId ?? "").replace(/^\$/, "");
  const n = /^\d+$/.test(s) ? `$${s.padStart(6, "0")}` : "";
  return encodePage({ ids: [n] });
}

// ---- the layer blocks (Phase D3a Stage 4 / D3b) -------------------------------------------------------------------------------------
// The layer region (snapshot 0x50..0x3402) is two 0x19b8-byte layer state blocks (Structure-of-Arrays) and the motion slots. The save
// writer 0x5a910 memcpy's the two live SoA buffers *(0xae0250) and *(0xae08d0) straight into the snapshot; the restore 0x5baf0 copies them
// back and runs 0x5d3a0 to deserialize the SoA into the live AoS records (40 x 0x24c). Each SoA field is a 40-element array at a fixed
// offset inside the block. Phase D3b decoded the confirmed scalar fields (below); every other byte is carried raw.

// The confirmed fields of a 0x19b8 layer block. `off` is the byte offset of the 40-element array; `stride` the element spacing (== the
// type's size except the pivot, which sits in a stride-0x12 entry). Confirmed by the deserializer 0x5d3a0 against slots 82/83/84.
// `partial` = read as a scalar but not yet tied to a recomp field (zoom units); the pivot is a half-float kept as raw u16 bits so its
// NaN ("unset") patterns round-trip exactly.
export const LAYER_COUNT = 40;
export const LAYER_FIELDS = [
  { name: "image",    off: 0x04,   type: "s16" },               // image id (-1 = none; ids 604/123/4293 = IMG0597/IMG0116/IMG0116_03_03)
  { name: "blend",    off: 0x7c,   type: "s8"  },               // STBR blend number (0xff = -1 = normal; 0x62490 stores 0xff when n & 0xff is 0)
  { name: "x",        off: 0xa4,   type: "f32" },               // position x (script units)
  { name: "y",        off: 0x144,  type: "f32" },               // position y
  { name: "alpha",    off: 0x1e4,  type: "s16" },               // opacity 0-255
  { name: "z",        off: 0x234,  type: "s16" },               // depth (STCH arg 7: 2 for the background, 5886/5530/... for the busts)
  { name: "rot",      off: 0x284,  type: "s32" },               // rotation, hundredths of a degree
  { name: "zoomMode", off: 0x324,  type: "u16", partial: true },// zoom mode (1000 default)
  { name: "zoomX",    off: 0x374,  type: "f32", partial: true },// zoom x (on-screen width; unit not yet mapped)
  { name: "zoomY",    off: 0x414,  type: "f32", partial: true },// zoom y
  { name: "targetX",  off: 0x7d4,  type: "u16" },               // STZ4 zoom target x (1000 = natural; 0x5d3a0 -> 0x31f30)
  { name: "targetY",  off: 0x824,  type: "u16" },               // STZ4 zoom target y
  { name: "link",     off: 0x89c,  type: "s16" },               // link (0x37f50 "record +0x110")
  { name: "sbas",     off: 0x93c,  type: "u16" },               // SBAS parent
  { name: "soxyX",    off: 0x98c,  type: "u16" },               // SOXY x offset (pixels)
  { name: "soxyY",    off: 0x9dc,  type: "u16" },               // SOXY y offset
  { name: "clipX",    off: 0xa2c,  type: "u16", stride: 8 },    // panel clip left (STCH arg 13; signed, stored as u16 bits)
  { name: "clipY",    off: 0xa2e,  type: "u16", stride: 8 },    // panel clip top (STCH arg 14)
  { name: "clipW",    off: 0xa30,  type: "u16", stride: 8 },    // panel clip width (STCH arg 15, made even)
  { name: "clipH",    off: 0xa32,  type: "u16", stride: 8 },    // panel clip height (STCH arg 16, made even)
  { name: "border",   off: 0xb6c,  type: "u16" },               // panel feathered edge width (STCH arg 17)
  { name: "frame",    off: 0xbbc,  type: "s8"  },               // panel frame style (STCH arg 18)
  { name: "preset",   off: 0x1404, type: "u16" },               // STEC colour preset (0-82; 0 = none, 1 = silhouette, 2-82 grades)
  { name: "pivotX",   off: 0x16d6, type: "u16", stride: 0x12 }, // pivot x (s16 = -zoom; inactive layers stay 0 — the draw never reads them)
  { name: "pivotY",   off: 0x16d8, type: "u16", stride: 0x12 }, // pivot y (s16 = -zoom; inactive layers stay 0 — the draw never reads them)
  // The STMA motion slot (0x99620 -> 0xc34, stride 0xc): track id (u16), frame step (u16), elapsed frames (u32), pause (u8 bit 0).
  // The elapsed is reset to 0 on load (0x57450 clears the slot and 0x5d3a0 copies only the track id via 0x95958), so it is written 0.
  { name: "motionTrack",   off: 0xc34, type: "u16", stride: 0xc }, // STMA track id (0 = none)
  { name: "motionStep",    off: 0xc36, type: "u16", stride: 0xc }, // STMA 4th arg (frame step, negative -> 0)
  { name: "motionElapsed", off: 0xc38, type: "u32", stride: 0xc }, // frames elapsed (reset on load -> 0)
  { name: "motionPause",   off: 0xc3c, type: "s8",  stride: 0xc }, // pause flag (bit 0)
];
const LAYER_TYPE_SIZE = { s16: 2, u16: 2, s32: 4, f32: 4, s8: 1, u32: 4 };

function readScalar(dv, at, type) {
  switch (type) {
    case "s16": return dv.getInt16(at, true);
    case "u16": return dv.getUint16(at, true);
    case "s32": return dv.getInt32(at, true);
    case "u32": return dv.getUint32(at, true);
    case "f32": return dv.getFloat32(at, true);
    case "s8":  return dv.getInt8(at);
  }
}
function writeScalar(dv, at, type, v) {
  switch (type) {
    case "s16": dv.setInt16(at, v, true); break;
    case "u16": dv.setUint16(at, v, true); break;
    case "s32": dv.setInt32(at, v, true); break;
    case "u32": dv.setUint32(at, v, true); break;
    case "f32": dv.setFloat32(at, v, true); break;
    case "s8":  dv.setInt8(at, v); break;
  }
}

// Decode one 0x19b8 block into its 40 layers' confirmed fields, plus every byte not covered by those fields carried raw (the decoded
// field bytes are zeroed in `raw`; encodeLayerBlock writes them back). decodeLayerBlock -> encodeLayerBlock is byte-for-byte identical.
export function decodeLayerBlock(buffer) {
  if (!(buffer instanceof Uint8Array) || buffer.length !== LAYER_BLOCK) throw Error(`decodeLayerBlock: the block is ${buffer?.length ?? "not a Uint8Array"} bytes, not ${LAYER_BLOCK} (0x19b8)`);
  const dv = new DataView(buffer.buffer, buffer.byteOffset, buffer.length);
  const raw = buffer.slice();
  const layers = [];
  for (let L = 0; L < LAYER_COUNT; L++) {
    const layer = {};
    for (const f of LAYER_FIELDS) {
      const size = LAYER_TYPE_SIZE[f.type], at = f.off + (f.stride ?? size) * L;
      layer[f.name] = readScalar(dv, at, f.type);
      raw.fill(0, at, at + size);
    }
    layers.push(layer);
  }
  return { layers, raw };
}

// Reconstruct one 0x19b8 block from a decodeLayerBlock result: the raw bytes with the confirmed fields written back on top.
export function encodeLayerBlock({ layers, raw } = {}) {
  if (!(raw instanceof Uint8Array) || raw.length !== LAYER_BLOCK) throw Error(`encodeLayerBlock: raw must be a ${LAYER_BLOCK}-byte (0x19b8) Uint8Array`);
  if (!Array.isArray(layers) || layers.length !== LAYER_COUNT) throw Error(`encodeLayerBlock: layers must be ${LAYER_COUNT} entries`);
  const out = raw.slice();
  const dv = new DataView(out.buffer, out.byteOffset, out.length);
  for (let L = 0; L < LAYER_COUNT; L++) {
    for (const f of LAYER_FIELDS) {
      const size = LAYER_TYPE_SIZE[f.type], at = f.off + (f.stride ?? size) * L;
      writeScalar(dv, at, f.type, layers[L][f.name]);
    }
  }
  return out;
}

// Split the whole layer region (snapshot 0x50..0x3402) into the two decoded blocks and the raw motion slots.
export function decodeLayers(snapshot) {
  return {
    block0: decodeLayerBlock(snapshot.subarray(LAYER_BLOCK_0, LAYER_BLOCK_1)),
    block1: decodeLayerBlock(snapshot.subarray(LAYER_BLOCK_1, MOTION_SLOTS)),
    motionSlots: snapshot.subarray(MOTION_SLOTS, REC.fixed),   // 8 motion slots (8 x 8 bytes) + one u16
  };
}

// Reassemble the layer region (0x50..0x3402) from a decodeLayers result.
export function encodeLayers({ block0, block1, motionSlots } = {}) {
  const out = new Uint8Array(REC.fixed - LAYER_BLOCK_0);       // 0x50..0x3402
  if (block0) out.set(encodeLayerBlock(block0), 0);
  if (block1) out.set(encodeLayerBlock(block1), LAYER_BLOCK);
  if (motionSlots) out.set(motionSlots.subarray(0, REC.fixed - MOTION_SLOTS), LAYER_BLOCK * 2);
  return out;
}

// ---- the recomp -> native layer mapping (Phase D3b Step 3) --------------------------------------------------------------------------
// Recomp layer index == native layer index: the recomp keys layers by `id` (0-39, the script's layer number) and the native SoA arrays are
// indexed by the same layer number (the SBAS parent and STCH link stored in the block are layer numbers in 0-39; transform.js place() looks
// them up in a map keyed by `id`). So a recomp layer with `id` n maps to the native slot n.

// The unit conversions mirror transform.js ("x is script x / 2 and y is script y * 2/3"; "rotation 100 = one degree").
const ENGINE_X = 0.5, ENGINE_Y = 2 / 3;
// The native "zoom" (block 0x374/0x414) is really the picture's own PIVOT POINT in the 640 x 362 screen (the image table's +0x34/+0x38 =
// size x pivot fraction), which STCH cuts to whole units (0x60840 at 0x62024, fcvtzs) and stores at 0x374; the pivot field (0x16d6/0x16d8)
// holds its NEGATIVE. transform.js `place` converts script -> 640 x 362 units by [4/3, 362/272] (p6/size6), so the point is
// imageSize(info) x defaultPivot(info) x [4/3, 362/272]. The fractional part (pivotCuts, info[5]/info[6]) is subtracted first so the cut
// lands on the exact whole unit (the fractions are rounded to 5-6 decimals, so a raw truncate can be one unit off). pivot == -zoom for every
// class (A/L/M/S alike), not just A.
const NATIVE_X = 4 / 3, NATIVE_Y = 362 / 272;

// Map one recomp layer's CONFIRMED core fields onto a decoded layer slot (mutates `target`). Returns false when the image (name + blur
// suffix) is not in the table — the caller must then fail rather than write a layer with a stale image id.
function mapLayerCore(l, target, imageIds) {
  if (l.image) {
    const name = blurName(l.image, l.blurX, l.blurY);
    const id = imageIds[name];
    if (id === undefined) return false;   // the image (and its blur variant) is not in the table
    target.image = id;
  }
  if (l.x !== undefined) target.x = l.x * ENGINE_X;
  if (l.y !== undefined) target.y = l.y * ENGINE_Y;
  if (l.alpha !== undefined) target.alpha = l.alpha;
  if (l.z !== undefined) target.z = l.z;
  if (l.rot !== undefined) target.rot = l.rot;
  if (l.link !== undefined) target.link = l.link;
  if (l.parent !== undefined) target.sbas = l.parent >= 0 ? l.parent : 0xffff;
  if (l.clip) {
    // The panel clip (STCH args 13-16). The native keeps x/y as signed 16-bit and rounds the width/height down to even
    // (0x97b80), so ch 1431 -> 1430. Verified against the golden blocks.
    target.clipX = Math.trunc(l.clip[0]) & 0xffff;
    target.clipY = Math.trunc(l.clip[1]) & 0xffff;
    target.clipW = Math.trunc(l.clip[2]) & ~1;
    target.clipH = Math.trunc(l.clip[3]) & ~1;
  }
  if (l.border !== undefined) target.border = Math.trunc(l.border);
  if (l.frame !== undefined) target.frame = Math.trunc(l.frame);
  // STBR blend: the VM keeps 0 = normal, the native stores 0xff (-1) for normal (0x62490: "n & 0xff = 0 stores 0xff").
  if (l.blend !== undefined) { const b = Math.trunc(l.blend) & 0xff; target.blend = b === 0 ? -1 : b; }
  // STEC preset (effect): the colour grade 0-82 stored directly (0x3de0 -> state +0x1404).
  if (l.effect !== undefined) target.preset = Math.trunc(l.effect) & 0xffff;
  // The STCH scale (arg 5, 1000 = 100%), kept apart from STZ4's zoom: 0x60840 stores it at 0x324 (zoomMode). Default 1000.
  if (l.scale !== undefined) target.zoomMode = Math.trunc(l.scale);
  // The STMA motion (0xc34): track id + frame step + pause. The elapsed frame counter is reset to 0 on load (0x57450 clears the slot and
  // 0x5d3a0 copies only the track id), so it is written 0 rather than guessed from the recomp's millisecond clock.
  if (l.motion) {
    target.motionTrack = Math.trunc(l.motion.id) & 0xffff;
    target.motionStep = Math.max(0, Math.trunc(l.motion.step) || 0);
    target.motionElapsed = 0;
    target.motionPause = l.motion.held !== null ? 1 : 0;
  }
  return true;
}

// The recomp -> native conversion over an existing TEMPLATE block. `layers` is the recomp layer list; `rawTemplate` is a 0x19b8 block whose
// unmapped bytes are preserved verbatim; `imageIds` is the name -> id table. This template-preserving form is retained for the golden
// round-trip and the byte-exact tests; for generating new layers use encodeLayerBlockNeutral (template-independent, defaults the unmapped
// fields instead of carrying a possibly unrelated template's bytes). Returns the block, or null when the mapping cannot be done safely.
//
// CONFIRMED (written): image id (name + blur suffix -> id), x (x * 0.5), y (y * 2/3), alpha (0-255), rot (hundredths of a degree),
//   link (-1 = none), sbas (parent; 0xffff = none).
// NOT mapped (kept from the template): zoom x/y/mode, pivot, SOXY, blend, colour, clip, and the rest of the block.
export function encodeLayersFromRecomp(layers, rawTemplate, imageIds) {
  if (!(rawTemplate instanceof Uint8Array) || rawTemplate.length !== LAYER_BLOCK) return null;   // no valid template to preserve the unknown bytes
  if (!imageIds) return null;                                                                    // no image name -> id table
  const d = decodeLayerBlock(rawTemplate);
  for (const l of layers || []) {
    const i = l?.id;
    if (!Number.isInteger(i) || i < 0 || i >= LAYER_COUNT) return null;   // layer index is not a native slot
    if (!mapLayerCore(l, d.layers[i], imageIds)) return null;
  }
  return encodeLayerBlock(d);
}

// ---- the two-block layer construction (Phase D3b Step 4) ------------------------------------------------------------------------------
// The native keeps two layer blocks: block 0 = the committed/settled values (the tween `a`/from state), block 1 = the current/live sampled
// values (mid-transition). They are written independently — the two never share values implicitly. A native layer is inactive/absent when its
// image id is -1 (the draw tests the image first, so a -1 image draws nothing regardless of its other fields).

// Set the image id of every native slot not in `active` to -1 (inactive). This clears any layer the raw template still had on screen but the
// recomp state no longer has, so a removed character or background cannot stay visible as a stale layer. Only the confirmed "none" marker
// (-1) is written; every other byte of those slots is left exactly as the template had it.
//
// Relationship with the script re-run and the live-record `+0xc` field: on load the engine first re-runs the scene script (0x826f0/0x82c60),
// which re-establishes the script's layers (and sets the live record's picture handle at +0xc), then the deserializer 0x5d3a0 applies the
// block (which writes the image id to +0x14 but not +0xc). The draw skips a layer whose image is -1, and the link-orphan check (0x37f50 at
// 0x38010) treats a linked layer whose +0xc is 0 as empty. As long as the active set here matches exactly what the scene's re-run will
// establish — which encodeLayerBlocks/encodeLayerBlocksNeutral guarantee by mapping every recomp layer and clearing the rest — no stale
// layer survives. The +0xc caveat only arises if a layer were cleared here while the re-run established it, i.e. a caller bug, not this helper.
function clearInactiveLayers(block, active) {
  const dv = new DataView(block.buffer, block.byteOffset, block.length);
  for (let i = 0; i < LAYER_COUNT; i++) if (!active.has(i)) dv.setInt16(0x04 + 2 * i, -1, true);   // LAYER_FIELDS image: 0x04, s16, stride 2
  return block;
}

// ---- the template-independent layer construction (Phase D3c) ---------------------------------------------------------------------------
// A neutral 0x19b8 block: all 40 layers inactive with the engine's proven defaults, so newly generated layers never inherit scene-specific
// values from an unrelated template. Defaults (confirmed across slots 82/83/84): image -1, x/y 0, alpha 255, rot 0, zoomMode 1000, zoom 0,
// link -1, sbas 0xffff, SOXY 0, pivot 0, blend (0x7c) -1, and the block-level fields below. Every other unmapped byte is 0.
function neutralDecoded() {
  const layers = [];
  for (let L = 0; L < LAYER_COUNT; L++) layers.push({
    image: -1, blend: -1, x: 0, y: 0, alpha: 255, z: 0, rot: 0,
    zoomMode: 1000, zoomX: 0, zoomY: 0, targetX: 1000, targetY: 1000,
    link: -1, sbas: 0xffff, soxyX: 0, soxyY: 0,
    clipX: 0, clipY: 0, clipW: 0, clipH: 0, border: 0, frame: 0, preset: 0,
    pivotX: 0, pivotY: 0,
    motionTrack: 0, motionStep: 0, motionElapsed: 0, motionPause: 0,
  });
  const raw = new Uint8Array(LAYER_BLOCK);
  raw[0x00] = 0xff; raw[0x01] = 0xff;                     // block header (0x00, s16): the leading image id, -1 = none (0 would load BLACK)
  raw[0x19ac] = 0x78;                                      // block flag (0x19ac, s8): 120 = 0x78 (constant across the golden saves)
  for (let L = 0; L < LAYER_COUNT; L++) {
    raw[0x7c + L] = 0xff;                                  // blend = -1 (s8, stride 1)
    raw[0x4b4 + 2 * L] = 0xe8; raw[0x4b4 + 2 * L + 1] = 0x03;   // a per-layer zoom table (u16, stride 2) = 1000
    raw[0x784 + 2 * L] = 0xff; raw[0x784 + 2 * L + 1] = 0xff;   // a per-layer field (s16, stride 2) = -1 (motion/effect slots)
    raw[0x8ec + 2 * L] = 0xff; raw[0x8ec + 2 * L + 1] = 0xff;   // a per-layer field (s16, stride 2) = -1
    const b = 0x1454 + 0x10 * L;                           // per-layer scale/alpha factors: two float 1.0 (0 = invisible)
    raw[b] = 0; raw[b + 1] = 0; raw[b + 2] = 0x80; raw[b + 3] = 0x3f;
    raw[b + 4] = 0; raw[b + 5] = 0; raw[b + 6] = 0x80; raw[b + 7] = 0x3f;
    const p = 0x16da + 0x12 * L;                           // per-layer 6-byte state (stride 0x12), constant ff ff ff 00 00 00 (the STZ4 stretch/axes state)
    raw[p] = 0xff; raw[p + 1] = 0xff; raw[p + 2] = 0xff;   // bytes 3-5 stay 0
  }
  return { layers, raw };
}

// Build one 0x19b8 block from the recomp layer list over the neutral base (no template). Maps the confirmed fields (image -> id, x * 0.5,
// y * 2/3, alpha, rot, link, sbas, clip/border/frame, motion) and reconstructs the picture's pivot point (0x374/0x414, 0x16d6/0x16d8) from
// its image metadata — imageSize(info) x defaultPivot(info) in 640 x 362 units, cut to whole units, pivot = -zoom. `imageInfo` is the
// name -> image record table (stored size + pivot fractions, with the imageSizes exceptions already folded into the fractions, exactly as
// vm.js builds `gfx.images`). Returns null (never a guessed block) on a missing image table or image metadata, an out-of-range layer
// index, or an unknown image name.
//
// CONFIRMED (reconstructed): image, x, y, alpha, rot, link, sbas, clip/border/frame, motion, zoom/pivot (all size classes), the STZ4 zoom
//   target (0x7d4/0x824) when the recomp layer carries `targetX`/`targetY` (the tween destination; committed block = the FROM, live = the
//   destination — see the adapter), the STBR blend (0x7c) and the STEC preset (0x1404).
// DEFAULTS (proven): SOXY 0, zoomMode 1000, every constant-zero field 0.
// UNSUPPORTED (left at the neutral default, documented in MISSING_NATIVE_FIELDS): the STEC colour (tint/mul), brightness/contrast, rule/grain,
//   the STZ4 stretch / eighth-argument flag, non-zero effect structures, and an explicit (STPV) layer pivot.
export function encodeLayerBlockNeutral(layers, imageIds, imageInfo) {
  if (!imageIds) return null;
  const d = neutralDecoded();
  for (const l of layers || []) {
    const i = l?.id;
    if (!Number.isInteger(i) || i < 0 || i >= LAYER_COUNT) return null;   // layer index is not a native slot
    const t = d.layers[i];
    if (!mapLayerCore(l, t, imageIds)) return null;
    if (l.image) {
      const name = blurName(l.image, l.blurX, l.blurY);
      const info = imageInfo ? imageInfo[name] : null;
      if (!info) return null;                                            // no image metadata: the pivot point cannot be reconstructed
      const [sw, sh] = imageSize(info), [fx, fy] = defaultPivot(info);
      const cx = info[5] ?? 0, cy = info[6] ?? 0;                            // the pivot's fractional part (pivotCuts), to land the cut exactly
      const zoomX = Math.round((fx - cx) * sw * NATIVE_X), zoomY = Math.round((fy - cy) * sh * NATIVE_Y);
      t.zoomX = zoomX; t.zoomY = zoomY;
      t.pivotX = (-zoomX) & 0xffff; t.pivotY = (-zoomY) & 0xffff;        // the negative pivot, s16 in the u16 field
      // The STZ4 zoom target (0x5d3a0 snaps zoom to it with no tween via 0x31f30). Default 1000 (natural); the script's
      // STZ4 gives the active layer its own (e.g. 1584 for a 158.4% zoom). Left at 0 it would snap the layer to zero size.
      if (Number.isInteger(l.targetX)) t.targetX = l.targetX;
      if (Number.isInteger(l.targetY)) t.targetY = l.targetY;
    }
  }
  return encodeLayerBlock(d);
}

// Build both native layer blocks from the neutral base (no template): block 0 = committed values, block 1 = live values, independent. Any
// slot not present in `committed` or `live` stays inactive (image -1). Returns { block0, block1 } or null (same failure modes as
// encodeLayerBlockNeutral). This is the template-independent path — an unrelated template cannot leak values into the result.
export function encodeLayerBlocksNeutral(committed, live, imageIds, imageInfo) {
  if (!imageIds) return null;
  for (const l of [...(committed || []), ...(live || [])]) {
    if (l == null) continue;
    if (!Number.isInteger(l.id) || l.id < 0 || l.id >= LAYER_COUNT) return null;
  }
  const block0 = encodeLayerBlockNeutral(committed, imageIds, imageInfo);
  if (!block0) return null;
  const block1 = encodeLayerBlockNeutral(live, imageIds, imageInfo);
  if (!block1) return null;
  return { block0, block1 };
}

// Build both native layer blocks from the recomp's committed and live layer values, using encodeLayersFromRecomp for each block. `committed`
// and `live` are arrays of recomp layer objects (each `{ id, image, x, y, alpha, rot, blurX, blurY, link, parent, ... }`); `templates` is
// `{ block0, block1 }` raw 0x19b8 blocks (the unknown bytes come from these); `imageIds` is the name -> id table. The blocks are independent:
// block 0 holds the committed values, block 1 the live values, and the two never copy from one another. Any slot not present in `committed`
// or `live` is set inactive (image -1) in both blocks. Returns `{ block0, block1 }`, or null when a template, the image table, a layer index
// or an image name is invalid.
//
// SUPPORTED: committed vs live x/y/alpha/rot (and the shared image/link/sbas) for the layers that are present.
// UNSUPPORTED (kept from the templates, never guessed): zoom, pivot, SOXY, blend, colour, clip, and every unmapped byte.
export function encodeLayerBlocks(committed, live, templates, imageIds) {
  const b0 = templates?.block0, b1 = templates?.block1;
  if (!(b0 instanceof Uint8Array) || b0.length !== LAYER_BLOCK) return null;   // no valid committed template
  if (!(b1 instanceof Uint8Array) || b1.length !== LAYER_BLOCK) return null;   // no valid live template
  if (!imageIds) return null;                                                   // no image name -> id table
  const active = new Set();
  for (const l of [...(committed || []), ...(live || [])]) {
    if (l == null) continue;
    if (!Number.isInteger(l.id) || l.id < 0 || l.id >= LAYER_COUNT) return null; // layer index is not a native slot
    active.add(l.id);
  }
  const block0 = encodeLayersFromRecomp(committed, b0, imageIds);
  if (!block0) return null;
  const block1 = encodeLayersFromRecomp(live, b1, imageIds);
  if (!block1) return null;
  return { block0: clearInactiveLayers(block0, active), block1: clearInactiveLayers(block1, active) };
}

// ---- Stage 1: native record assembly (Phase D4) ---------------------------------------------------------------------------------------
// Assemble a complete 0x7140-byte native record from a recomp save's independently-reconstructible fields. Unsupported fields are left at
// their proven defaults, never guessed. The result is structurally valid (Eden loads it without freezing) but does NOT yet reproduce correct
// backlog/rewind, voice or looping SE.

// The engine's "empty" 068 delay slot (20 bytes, proven identical across every slot of the golden saves): every field -1 / 0.
const EMPTY_DELAY_SLOT = Uint8Array.from([0, 0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0]);
const DELAY_SLOTS_SIZE = 0x190;   // 20 slots x 20 bytes

function emptyDelaySlots() {
  const out = new Uint8Array(DELAY_SLOTS_SIZE);
  for (let i = 0; i < 20; i++) out.set(EMPTY_DELAY_SLOT, i * 20);
  return out;
}

// Assemble a 0x7140-byte native record. `recomp` carries the extracted save fields: { posA, posB, scriptNumber, zCurrent, vars,
// committedLayers, liveLayers, audio, msgId, when }. `profile` is the variable tables ({ byte, bit }); `imageIds` the name -> id table;
// `imageInfo` the name -> image record table (stored size + pivot fractions, imageSizes exceptions applied) used for the pivot point.
// Returns { record } (a 0x7140 Uint8Array) or { error }.
//
// CONSTRUCTED (independent): header — leading words 0 (provisional: the ring counter/index, not read by the restore), script position and
//   Z command, the music number and last music volume, the variables, the neutral layer blocks (D3b/D3c), the current message id, the date.
// DEFAULTS (proven): text-window state 0, the empty delay-slot pattern, the motion slots 0, record type 0 (a message wait).
// UNSUPPORTED, left unset (never guessed): voice (-1; no name -> number), the SE slots (0xffff; no name -> number), the previous-line
//   backlog (only the current message id is written), and the history block (a TEMPORARY copy of the current snapshot's first 0x3688 bytes —
//   it keeps the game from freezing but does NOT reproduce correct rewind / Quick Jump).
export function assembleNativeRecord(recomp, profile, imageIds, imageInfo) {
  const r = recomp || {};
  if (!profile || !Array.isArray(profile.byte) || !Array.isArray(profile.bit)) return { error: "assembleNativeRecord: a variable profile ({ byte, bit }) is required" };
  if (!imageIds) return { error: "assembleNativeRecord: an imageIds (name -> id) table is required" };
  if (!Number.isInteger(r.posA) || !Number.isInteger(r.posB)) return { error: "assembleNativeRecord: script positions posA/posB are required" };
  if (!Number.isInteger(r.scriptNumber)) return { error: "assembleNativeRecord: the script number is required" };
  if (!r.vars || typeof r.vars !== "object") return { error: "assembleNativeRecord: the variable state is required" };
  if (!Array.isArray(r.committedLayers) || !Array.isArray(r.liveLayers)) return { error: "assembleNativeRecord: the committed and live layer lists are required" };
  if (r.when == null) return { error: "assembleNativeRecord: a save time is required" };

  const layers = encodeLayerBlocksNeutral(r.committedLayers, r.liveLayers, imageIds, imageInfo);
  if (!layers) return { error: "assembleNativeRecord: the layer state could not be encoded (unknown image or missing image metadata)" };

  const snap = new Uint8Array(SNAPSHOT_SIZE);
  snap.set(encodeHeader({
    leadingA: 0, leadingB: 0,                       // provisional: not read by the restore
    posA: r.posA, posB: r.posB,
    scriptNumber: r.scriptNumber,
    zCode: zCodeOf(r.zCurrent), zIndex: zIndexOf(r.zCurrent),
    flag1e: 0, flag1f: 0, recordType: 0,
    musicSe: encodeAudioFromRecomp(r.audio),
  }), 0);
  snap.set(layers.block0, LAYER_BLOCK_0);           // 0x50..0x1a08
  snap.set(layers.block1, LAYER_BLOCK_1);           // 0x1a08..0x33c0  (motion slots 0x33c0..0x3402 stay 0)
  const dv = new DataView(snap.buffer);
  const { fixed, bytes, bits } = encodeVariables(r.vars, profile);
  fixed.forEach((v, i) => dv.setInt16(REC.fixed + 2 * i, v, true));
  snap.set(bits, REC.bits); snap.set(bytes, REC.bytes);
  dv.setInt32(VOICE, -1, true);                     // voice unset (no name -> number)
  snap.set(encodePageFromRecomp({ msgId: r.msgId }), REC.msg);
  snap.set(emptyDelaySlots(), DELAY_SLOTS);         // 0x3914: 20 empty delay slots (the text-window state above stays 0)

  const history = snap.slice(0, HISTORY_SIZE);      // temporary compatibility fallback, not a correct page-start record
  return { record: encodeRecord({ snapshot: snap, history, when: r.when }) };
}

// A 0x7140 record. marker (default the current version's 0x3f2), used (1) and ringCount (1) are the header; snapshot and history are the
// 0x3aa8 and 0x3688 blocks; when is the date. A history shorter than 0x3688 is zero-padded.
export function encodeRecord({ marker = REC.used, used = 1, ringCount = 1, snapshot, history = null, when, date = null } = {}) {
  if (!(snapshot instanceof Uint8Array) || snapshot.length !== SNAPSHOT_SIZE) throw Error("encodeRecord: snapshot must be a 0x3aa8 Uint8Array");
  const rec = new Uint8Array(REC.size);
  put16(rec, 0, marker); put16(rec, 2, used); put16(rec, 4, ringCount);
  rec.set(snapshot, REC.snap);
  if (history) rec.set(history.subarray(0, HISTORY_SIZE), HISTORY);
  rec.set(date instanceof Uint8Array && date.length === 8 ? date : encodeDate(when), REC.date);   // raw date bytes win, so a decode->encode round-trip is exact
  return rec;
}

// The record a file holds at slot n, as a 0x7140 Uint8Array (the stride's 0xc0 padding is not part of it).
export function readRecord(file, slot) {
  if (!(file instanceof Uint8Array) || file.length !== FILE_SIZE) throw Error(`readRecord: not a ${FILE_SIZE}-byte (0x3e7000) save file`);
  if (!Number.isInteger(slot) || slot < 0 || slot >= REC.count) throw Error(`readRecord: slot ${slot} out of range`);
  const at = REC.first + slot * REC.stride;
  return file.subarray(at, at + REC.size);
}

// ---- decoding (the reverse of encodeRecord, for the golden round-trip) -------------------------------------------------------------
// decodeRecord splits a record into its known fields and keeps every region whose meaning is not yet established as raw bytes, so that
// encodeRecord({ marker, used, ringCount, snapshot, history, date }) reproduces the record byte-for-byte. Field status below:
//   CONFIRMED = the value is read and its meaning is established; PARTIAL = read but only partly understood; UNKNOWN = carried raw only.

export function decodeDate(bytes) {
  const year = bytes[0] | (bytes[1] << 8);
  return { when: new Date(year, bytes[2] - 1, bytes[3], bytes[4], bytes[5], bytes[6]), year, month: bytes[2], day: bytes[3], hour: bytes[4], minute: bytes[5], second: bytes[6], pad: bytes[7], raw: bytes.subarray(0, 8) };
}

export function decodeRecord(record, profile) {
  if (!(record instanceof Uint8Array) || record.length !== REC.size) throw Error(`decodeRecord: the record is ${record?.length ?? "not a Uint8Array"} bytes, not ${REC.size} (0x7140)`);
  const dv = new DataView(record.buffer, record.byteOffset, REC.size);
  const marker = dv.getUint16(0, true), used = dv.getUint16(2, true), ringCount = dv.getUint16(4, true);
  const snapshot = record.subarray(REC.snap, REC.snap + SNAPSHOT_SIZE);   // the whole snapshot, carried verbatim
  const s = new DataView(snapshot.buffer, snapshot.byteOffset, SNAPSHOT_SIZE);
  // CONFIRMED: the script number (0x18) is the port's script index; posA/posB (0x08/0x10) are the script text offsets.
  // PARTIAL: zCode/zIndex (0x1a/0x1c) name the message's Z command (block/index, read for the read-state); recordType (0x20) 0 = a message wait.
  // UNKNOWN: leadingA/leadingB (0x00/0x02) and 0x22/0x24 (0xffff = none). Stable for a given save point, not yet mapped to port state.
  const header = {
    leadingA: s.getUint16(0, true), leadingB: s.getUint16(2, true),
    posA: s.getUint32(8, true), posB: s.getUint32(0x10, true),
    scriptNumber: s.getUint16(0x18, true), zCode: s.getUint16(0x1a, true), zIndex: s.getUint16(0x1c, true),
    flag1e: s.getUint8(0x1e), flag1f: s.getUint8(0x1f),
    recordType: s.getUint16(0x20, true),
  };
  // CONFIRMED: the variables — fixed list (38 x s16), byte table, bit table — read exactly as nativeslots.js reads them.
  const fixed = new Int16Array(FIXED_VARS.length);
  FIXED_VARS.forEach((v, i) => { fixed[i] = s.getInt16(REC.fixed + 2 * i, true); });
  const bytes = new Uint8Array(profile?.byte?.length || 0);
  (profile?.byte || []).forEach((v, i) => { bytes[i] = s.getUint8(REC.bytes + i); });
  const bits = new Uint8Array(Math.ceil((profile?.bit?.length || 0) / 8));
  bits.set(snapshot.subarray(REC.bits, REC.bits + bits.length));
  const vars = {};
  FIXED_VARS.forEach((v, i) => { if (fixed[i]) vars[varName(v)] = fixed[i]; });
  (profile?.byte || []).forEach((v, i) => { if (v >= 0 && v <= 1200 && bytes[i]) vars[varName(v)] = bytes[i]; });
  (profile?.bit || []).forEach((v, i) => { if (v >= 0 && v <= 1200 && ((bits[i >> 3] >> (i & 7)) & 1)) vars[varName(v)] = 1; });
  // CONFIRMED: the message id (0x3684), ASCII `$nnnnnn` (decimal, not hex).
  let msg = "";
  for (let i = 0; i < 16; i++) { const c = s.getUint8(REC.msg + i); if (c < 0x20 || c > 0x7e) break; msg += String.fromCharCode(c); }
  // PARTIAL: voice (0x35b8): -1 = none, 0x0100_0000 | n = voice n (slots 84/81 hold 0x010000C3 / 0x010000B8). The rest of 0x35b5-0x3684 is the
  // task bits and tables, which are 0 for a plain message-wait save.
  const voice = s.getInt32(VOICE, true);
  // CONFIRMED: the page (0x3684, PAGE_SIZE bytes): the current message id, then the previous lines' ids (see decodePage). PARTIAL: the later
  // entries are a cross-scene backlog with glue/keep markers the port does not reproduce — carried as opaque strings. The per-channel delay
  // bytes, the text-window state (0x3884-0x3914) and the delay slots (0x3914) are still raw.
  const page = decodePage(snapshot);
  return {
    marker, used, ringCount,
    date: decodeDate(record.subarray(REC.date, REC.date + 8)),
    header, vars, msg, voice, page,
    // raw regions, carried verbatim for a byte-exact round-trip
    snapshot,
    headerRaw: snapshot.subarray(0, 0x50),
    layers: decodeLayers(snapshot),                         // 0x50-0x3402: the two 0x19b8 layer blocks + motion slots (raw; see decodeLayers)
    voiceTask: snapshot.subarray(0x35b5, REC.msg),         // 0x35b5-0x3684: voice + task bits + tables
    textState: snapshot.subarray(TEXT_STATE, DELAY_SLOTS), // 0x3884-0x3914: per-channel delay bytes + text-window state (zero at a static window)
    delaySlots: snapshot.subarray(DELAY_SLOTS, SNAPSHOT_SIZE), // 0x3914-0x3aa8: the 20 delay slots + 4 bytes of padding
    history: record.subarray(HISTORY, HISTORY + HISTORY_SIZE),   // 0x3ab0-0x7138: the current page's ring entry
  };
}

// ---- safe slot allocation (Phase D2a) -------------------------------------------------------------------------------------------------
// A slot is available when its used flag is 0 (no save): the leftover version marker (0 from a fresh file, or 0x3ed an older build stamped
// on a slot it later emptied) is not an occupancy sign, so an emptied slot is reusable. A used slot (flag 1) is never overwritten.
// Allocation is pure: it picks a slot and reports a clear failure ({ error }), never writes. writeNativeRecord then writes the record into a
// copy. Manual saves use the explicitly requested slot 0-99 (a refusal never falls back to another slot); autosaves take the first empty
// slot of 100-138; the quick save uses 139 only when empty.
const RANGES = { list: [0, 99], auto: [100, 138], quick: [139, 139] };

export function slotFree(file, slot) {
  if (!(file instanceof Uint8Array) || file.length !== FILE_SIZE) throw Error("slotFree: not a 0x3e7000-byte save file");
  if (!Number.isInteger(slot) || slot < 0 || slot >= REC.count) throw Error(`slotFree: slot ${slot} out of range`);
  const at = REC.first + slot * REC.stride;
  const dv = new DataView(file.buffer, file.byteOffset + at, REC.stride);
  return dv.getUint16(2, true) === 0;   // free = the used flag is 0 (the version marker is a stamp, not occupancy)
}

export function allocateSlot(file, kind, requestedSlot = null) {
  if (!(file instanceof Uint8Array) || file.length !== FILE_SIZE) return { error: "allocateSlot: not a 0x3e7000-byte save file" };
  const range = RANGES[kind];
  if (!range) return { error: `allocateSlot: unknown save kind ${kind} (list, auto or quick)` };
  if (kind === "list") {
    if (!Number.isInteger(requestedSlot) || requestedSlot < range[0] || requestedSlot > range[1]) return { error: `allocateSlot: a manual save needs a requested slot 0-99, got ${requestedSlot}` };
    return slotFree(file, requestedSlot) ? { slot: requestedSlot } : { error: `allocateSlot: manual slot ${requestedSlot} is occupied` };
  }
  if (kind === "auto") {
    for (let s = range[0]; s <= range[1]; s++) if (slotFree(file, s)) return { slot: s };
    return { error: "allocateSlot: no empty automatic slot (100-138)" };
  }
  return slotFree(file, 139) ? { slot: 139 } : { error: "allocateSlot: quick save slot 139 is occupied" };
}

// Write a record into slot n of a COPY of the file, and return the copy. The input is never changed. Refuses (throws) on a wrong size, a slot
// out of range, a record of the wrong size, or a slot whose used flag is 1 (it already holds a save): a used native record is never
// overwritten. Only the slot's stride (record plus its zeroed 0xc0 padding) and, when asked, the documented system fields `newest` / `lastSlot`
// change; every other byte stays as it was.
export function writeNativeRecord(file, slot, record, { newest = null, lastSlot = null } = {}) {
  if (!(file instanceof Uint8Array) || file.length !== FILE_SIZE) throw Error(`writeNativeRecord: the file is ${file?.length ?? "not a Uint8Array"} bytes, not ${FILE_SIZE} (0x3e7000)`);
  if (!Number.isInteger(slot) || slot < 0 || slot >= REC.count) throw Error(`writeNativeRecord: slot ${slot} out of range`);
  if (!(record instanceof Uint8Array) || record.length !== REC.size) throw Error(`writeNativeRecord: the record is ${record?.length ?? "not a Uint8Array"} bytes, not ${REC.size} (0x7140)`);
  const at = REC.first + slot * REC.stride;
  const dv = new DataView(file.buffer, file.byteOffset + at, REC.stride);
  if (dv.getUint16(2, true) !== 0) {
    throw Error(`writeNativeRecord: slot ${slot} already holds a save (used ${dv.getUint16(2, true)}); not overwritten`);
  }
  const out = file.slice();
  out.set(record, at);
  out.fill(0, at + REC.size, at + REC.stride);
  if (newest !== null) put16(out, NEWEST, newest);
  if (lastSlot !== null) put16(out, LAST_SLOT, lastSlot);
  return out;
}

// ---- metadata: newest / lastSlot and the autosave rotation (Phase D2d) ----------------------------------------------------------------
// The game recomputes +0x161e (the record Continue loads) after each manual and automatic save as the used record among slots 0-138 with the
// greatest date (quick slot 139 excluded; ties to the lowest slot: 0x4ec60 mode 2). +0x1622 (the save list's last manual slot) is written from
// its live copy. These pure helpers mirror that; rotateAutosave also mirrors the game's autosave rotation (0x52aa0).

// The slot (0-138) of the used record with the greatest save date, or 0 when none is used. Pure.
export function newestRecord(file) {
  if (!(file instanceof Uint8Array) || file.length !== FILE_SIZE) throw Error(`newestRecord: the file is ${file?.length ?? "not a Uint8Array"} bytes, not ${FILE_SIZE} (0x3e7000)`);
  let best = 0, bestTime = -Infinity;
  for (let n = 0; n < 139; n++) {   // slots 0-138; the quick save 139 is excluded
    const at = REC.first + n * REC.stride;
    const dv = new DataView(file.buffer, file.byteOffset + at, REC.stride);
    if (dv.getUint16(2, true) < 1) continue;   // used flag 0 = empty/free (the game tests >= 1)
    const year = dv.getUint16(REC.date, true);
    const t = Date.UTC(year, dv.getUint8(REC.date + 2) - 1, dv.getUint8(REC.date + 3), dv.getUint8(REC.date + 4), dv.getUint8(REC.date + 5), dv.getUint8(REC.date + 6));
    if (t > bestTime) { bestTime = t; best = n; }   // strictly newer wins; scanning ascending keeps the lower slot on an equal date
  }
  return best;
}

export function setNewest(file, slot) {
  if (!(file instanceof Uint8Array) || file.length !== FILE_SIZE) throw Error(`setNewest: the file is ${file?.length ?? "not a Uint8Array"} bytes, not ${FILE_SIZE} (0x3e7000)`);
  if (!Number.isInteger(slot) || slot < 0 || slot > 138) throw Error(`setNewest: slot ${slot} out of range (0-138)`);
  const out = file.slice();
  put16(out, NEWEST, slot);
  return out;
}

export function setLastSlot(file, slot) {
  if (!(file instanceof Uint8Array) || file.length !== FILE_SIZE) throw Error(`setLastSlot: the file is ${file?.length ?? "not a Uint8Array"} bytes, not ${FILE_SIZE} (0x3e7000)`);
  if (!Number.isInteger(slot) || slot < 0 || slot > 99) throw Error(`setLastSlot: slot ${slot} out of range (0-99)`);
  const out = file.slice();
  put16(out, LAST_SLOT, slot);
  return out;
}

// The game's automatic save (0x52aa0): shifts slots 100-137 down to 101-138 (dropping the oldest at 138), writes the new record into slot 100
// and recomputes +0x161e. Pure: returns a copy; only the autosave region and +0x161e change. Does not reuse 0x3ed empties or touch the allocator.
export function rotateAutosave(file, record) {
  if (!(file instanceof Uint8Array) || file.length !== FILE_SIZE) throw Error(`rotateAutosave: the file is ${file?.length ?? "not a Uint8Array"} bytes, not ${FILE_SIZE} (0x3e7000)`);
  if (!(record instanceof Uint8Array) || record.length !== REC.size) throw Error(`rotateAutosave: the record is ${record?.length ?? "not a Uint8Array"} bytes, not ${REC.size} (0x7140)`);
  const out = file.slice();
  for (let n = 137; n >= 100; n--) {   // shift down top-first so a source is never overwritten before it is read
    const from = REC.first + n * REC.stride;
    out.set(out.subarray(from, from + REC.size), from + REC.stride);
    out.fill(0, from + REC.stride + REC.size, from + 2 * REC.stride);   // the shifted record's padding
  }
  const at = REC.first + 100 * REC.stride;
  out.set(record, at);
  out.fill(0, at + REC.size, at + REC.stride);
  return setNewest(out, newestRecord(out));
}

// ---- manual native-save integration (Phase D3a) --------------------------------------------------------------------------------------
// The recomp's manual save is a JSON snapshot (main.js makeSave -> vm.js savePoint: { script, pc, vars, layers, page, html, audio, ring, ... }).
// Writing the same save as a native record needs every field below to be produced from that snapshot. Most of the forward mapping is not
// implemented yet, so manualNativeSave refuses to write (an incomplete record freezes on load — proven in Eden) and reports exactly what is
// missing instead of writing a broken save.

// The forward mappings still to implement, with the native field each would fill. Stages 1-3 closed the header (Z code/index, voice encoding,
// music number); Phase D3b/D3c closed the layer records' confirmed fields (image, x/y, alpha, rot, link, sbas, zoom, pivot, clip/border/frame,
// the STMA motion slot and the STZ4 zoom target 0x7d4/0x824); Stage B closed the STBR blend (0x7c) and the STEC preset (0x1404), and the
// proven defaults for SOXY/zoomMode/constant-zero. What remains is the leading words, the name->number tables (SE and voice), the layer fields
// still lacking a confirmed mapping (the STZ4 stretch / eighth-argument flag, the STEC colour, brightness/contrast, rule/grain), the saved
// page's previous lines and its text-window/delay state, and the history block.
export const MISSING_NATIVE_FIELDS = [
  "snapshot leading words (+0x00/+0x02)",
  "the SE slot numbers (+0x26-0x4c): no SE name->number table is shipped",
  "the music volume (+0x24): mapped as lastMusic but not Eden-verified",
  "the voice number (+0x35b8): the recomp keeps the voice name, not the number",
  "the STEC colour (tint/mul): kept in the live record (+0x1cc), not the saved layer block, so it is not persisted",
  "layer brightness/contrast (SNX2/SNX3, +0x1454/+0x1458) and rule/grain (STTR +0x8ec, STNS +0x13b4): the mappings are known but only the defaults appear in the golden fixtures",
  "the STZ4 stretch / eighth-argument flag (the 'second scale', +0xa2) and non-zero effect structures",
  "an explicit (STPV) layer pivot",
  "the saved page's previous lines (+0x3684): the cross-scene backlog beyond the current message id",
  "the text-window state (+0x3884-0x3914) and the delay slots (+0x3914)",
  "the history block (+0x3ab0)",
];

// The native fields a recomp snapshot cannot yet be turned into. `rec` is accepted for a future granular check; today the answer is the whole
// list, because none of these mappings exist.
export function nativeSaveMissing(rec) {
  return [...MISSING_NATIVE_FIELDS];
}

// Write a manual save's native record. Uses the strict manual allocator (an explicitly requested, genuinely empty slot 0-99; no fallback, no
// 0x3ed reuse), and would then write the record and update newest/lastSlot — but until the forward mapping exists it refuses and reports the
// gap rather than writing an incomplete record. Never modifies the input.
export function manualNativeSave(rec, slot, file) {
  if (!(file instanceof Uint8Array) || file.length !== FILE_SIZE) return { error: `manualNativeSave: the file is ${file?.length ?? "not a Uint8Array"} bytes, not ${FILE_SIZE} (0x3e7000)` };
  const alloc = allocateSlot(file, "list", slot);
  if (alloc.error) return alloc;
  const missing = nativeSaveMissing(rec);
  return { error: `manual native save not written (slot ${slot}): the encoder cannot yet represent ${missing.join(", ")}` };
}
