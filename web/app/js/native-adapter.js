// native-adapter.js - project a vm.js snapshot (the JSON save) onto the native encoder's recomp contract.
//
// The native encoder (nativesave.js assembleNativeRecord) takes an already-normalised `recomp` object. This module is the
// missing first half: it turns the real vm.js snapshot shape into that contract, with the committed/live split the two native
// layer blocks need. Pure (no DOM, no side effects); it never writes a file.
//
// Mapped (confirmed in the read-only investigation):
//   script position pc -> posA/posB (encodePositions); script -> scriptNumber; zCurrent; vars; when.
//   layer: image, blurX/blurY, x, y, alpha, rot, z, link, parent, clip, border, frame, scale (STCH arg 5 -> 0x324 zoomMode),
//          motion (id, step, paused -> held), STZ4 zoom target (zx/zy -> 0x7d4/0x824), blend (STBR -> 0x7c), effect (STEC
//          preset -> 0x1404).
//   audio: bgm + lastMusic; message id via noteLine (the current line's number).
// The committed (block 0) layer value of the tweened properties (x, y, alpha, rot) is the tween's FROM (`a`); the live
// (block 1) value is the resolved snapshot value (Value.at(now)). The STZ4 target is the tween's destination (Value.b) live
// and its FROM (Value.a) committed — the native keeps the target in both blocks, never the resolved mid-zoom. Everything else
// is shared.
// NOT mapped (deferred, never guessed): stretch, the STEC colour (tint/mul), SNX2/SNX3 brightness/contrast, STTR rule,
// STNS grain, an explicit STPV pivot, cut, base.
import { blurName } from "./transform.js";
import { encodePositions } from "./nativesave.js";
import { noteLine } from "./langsave.js";

// The layer properties a script tween moves; their committed value is the tween's `a` (FROM), the live value the resolved one.
const TWEENED = ["x", "y", "alpha", "rot"];

// The story-flow variables a native record carries that the port keeps in the flowchart (flowchart-model.js), not in
// vars: the current scene in F110, the scenes on this play's path in F201 + n / 8 (RTST), and the lines along the path
// in F600 + (f - 564) / 8. A save made before the flowchart was persisted has no flow, so the scene falls back to the
// script's last RTST before pc (vm.js restore derives it the same way).
function flowVars(snapshot, script) {
  const out = {}, flow = snapshot.flow;
  if (flow && Number.isInteger(flow.current)) out.F110 = flow.current;
  else {
    const rtst = script?.ops?.slice(0, snapshot.pc).findLast((o) => o[0] === "RTST");
    if (rtst != null) out.F110 = Number(rtst[1]);
  }
  const setBits = (list, base, offset) => {
    for (const n of list || []) {
      const v = n - offset;
      if (v < 0) continue;
      out[`F${base + (v >> 3)}`] = (out[`F${base + (v >> 3)}`] || 0) | (1 << (v & 7));
    }
  };
  if (flow) {
    setBits(flow.path, 201, 0);        // the scenes on the path
    setBits(flow.secondary, 600, 564); // the lines along the path
  }
  return out;
}

// Map a vm.js snapshot ({ script, pc, zCurrent, vars, layers, page, audio, when, msgStart, ... }) plus the script it stands
// in ({ ops, zl, zm }) to the recomp contract. `imageInfo` (the name -> image-record table, gfx.images shape) validates each
// layer's picture up front so a missing picture is reported here rather than as an opaque encoder failure.
export function snapshotToRecomp(snapshot, script, imageInfo) {
  const s = snapshot || {};
  if (!Array.isArray(s.layers)) return { error: "snapshotToRecomp: a snapshot.layers list is required" };
  if (!script || !Array.isArray(script.ops)) return { error: "snapshotToRecomp: a script { ops } is required" };

  const { posA, posB } = encodePositions(script, s.pc ?? 0);

  const toLayer = (state, committed) => {
    const t = state.tweens || {};
    // the vm snapshot keeps the script's image name (lowercase); the image tables are keyed uppercase, so normalise
    const image = state.image ? String(state.image).toUpperCase() : state.image;
    if (image && imageInfo) {
      const name = blurName(image, state.blurX, state.blurY);
      if (!imageInfo[name]) return { error: `snapshotToRecomp: no image metadata for ${name}` };
    }
    const layer = {
      id: state.id,
      image,
      blurX: state.blurX,
      blurY: state.blurY,
      z: state.z,
      link: state.link,
      parent: state.parent,
      clip: state.clip,
      border: state.border,
      frame: state.frame,
      scale: state.scale,
      blend: state.blend,       // STBR blend (0 = normal; the encoder turns 0 into the native -1)
      effect: state.effect,     // STEC colour preset (0-82)
      motion: state.motion ? { id: state.motion.id, step: state.motion.step, held: state.motion.paused ? 1 : null } : null,
    };
    for (const k of TWEENED) layer[k] = committed ? (t[k] ? t[k].a : state[k]) : state[k];
    // The STZ4 zoom target (native 0x7d4/0x824) is the tween's destination (Value.b), not the resolved mid-zoom: the native
    // keeps block 0 = the target the transition started from (Value.a) and block 1 = the destination (Value.b). A settled
    // layer has a == b. (The resolved mid-zoom itself is not stored — a native load snaps the zoom to its target.)
    layer.targetX = committed ? (t.zx ? t.zx.a : state.zx) : (t.zx ? t.zx.b : state.zx);
    layer.targetY = committed ? (t.zy ? t.zy.a : state.zy) : (t.zy ? t.zy.b : state.zy);
    return layer;
  };

  const committedLayers = [], liveLayers = [];
  for (const l of s.layers) {
    const c = toLayer(l, true);
    if (c.error) return { error: c.error };
    const v = toLayer(l, false);
    if (v.error) return { error: v.error };
    committedLayers.push(c);
    liveLayers.push(v);
  }

  return {
    recomp: {
      posA, posB,
      scriptNumber: s.script,
      zCurrent: s.zCurrent,
      vars: (() => {
        const vars = { ...(s.vars || {}) };
        const flow = flowVars(s, script);
        if (vars.F110 == null && flow.F110 != null) vars.F110 = flow.F110;
        for (const [k, v] of Object.entries(flow)) if (k !== "F110") vars[k] = (vars[k] || 0) | v;
        return vars;
      })(),
      committedLayers, liveLayers,
      audio: { bgm: s.audio?.bgm, lastMusic: s.audio?.lastMusic },
      msgId: noteLine(s, script.ops),
      when: s.when,
    },
  };
}
