// gamesave.js writeSystem: the system-data merge — what it preserves and what it changes (Phase D2b1).
// writeSystem(state, base) copies the base's native header and merges the port's progress into it without taking anything away, so a native
// export keeps the original game's own fields. These tests pin that down byte for byte.
import test from "node:test";
import assert from "node:assert/strict";

const { GAME, DEFAULT_CONFIG, writeSystem, readSystem } = await import("../../web/app/js/gamesave.js");

const read = new Uint8Array(GAME.readBlocks); read[0] = 3; read[7] = 200;
const STATE = {
  settings: { textSpeed: 20, readSpeed: 5, autoPage: 4000, autoClick: 1500, skipRead: true, voiceOn: false, voiceStop: false, wholeUnread: true, wholeRead: false, skipConfirm: true,
    fastForward: "full", fadeUnread: false, fadeRead: true },
  volumes: { bgm: 0.55, se: 0.2, sys: 0, bgmMute: true, seMute: false, sysMute: true, chars: Array.from({ length: 19 }, (_, i) => 30 + i), charOn: Array.from({ length: 19 }, (_, i) => i !== 5) },
  globals: { G002: 5, G005: 3, G008: 389, G069: 1, G499: 65535 },
  flow: { started: [1, 2, 485, 575], completed: [1, 557], secondary: [564, 565, 1267] },
  seen: [0, 9, 2834, 0xc7f], music: [1, 2, 95, 0x417], movies: ["op1_arc", "op2_ciel"], readBlocks: read,
};
const fileOf = (sys) => { const f = new Uint8Array(GAME.size); f.set(sys); return f; };
// The three undocumented gaps between the documented system-data parts.
const GAPS = [[GAME.read + GAME.readBlocks, GAME.newest], [GAME.newest + 2, GAME.lastSlot], [GAME.choices + GAME.choiceBytes, GAME.system]];

test("a fresh header (no valid base) has the documented stamp, hasSystem and default config, and nothing else", () => {
  const sys = writeSystem({});
  assert.equal(sys[0] | (sys[1] << 8), 0x3ed, "the first word is 0x3ed");
  assert.equal(sys[2] | (sys[3] << 8), 1, "hasSystem = 1");
  assert.deepEqual([...sys.subarray(GAME.config, GAME.config + GAME.configSize)], [...DEFAULT_CONFIG]);
  for (let i = GAME.globals; i < GAME.system; i++) assert.equal(sys[i], 0, `+0x${i.toString(16)} is zero`);
});

test("over a base, writeSystem preserves the stamp, hasSystem, newest, lastSlot, choice bits and the three gaps", () => {
  const base = new Uint8Array(GAME.size); base.set(writeSystem({}));
  base[0] = 0; base[1] = 0;                                   // a save begun on this build: stamp 0 (not 0x3ed)
  base[2] = 1; base[3] = 0;                                   // hasSystem 1
  new DataView(base.buffer).setUint16(GAME.newest, 85, true);
  new DataView(base.buffer).setUint16(GAME.lastSlot, 42, true);
  base[GAME.choices + 5] = 0x81;                              // a choice bit
  for (const [lo, hi] of GAPS) for (let i = lo; i < hi; i++) base[i] = 0x3c;
  const sys = writeSystem(STATE, base);
  assert.equal(sys[0] | (sys[1] << 8), 0, "the stamp stays 0");
  assert.equal(sys[2] | (sys[3] << 8), 1, "hasSystem stays 1");
  assert.equal(sys[GAME.newest] | (sys[GAME.newest + 1] << 8), 85);
  assert.equal(sys[GAME.lastSlot] | (sys[GAME.lastSlot + 1] << 8), 42);
  assert.equal(sys[GAME.choices + 5], 0x81);
  for (const [lo, hi] of GAPS) for (let i = lo; i < hi; i++) assert.equal(sys[i], 0x3c, `gap byte +0x${i.toString(16)} preserved`);
});

test("writeSystem preserves untracked globals and config fields it has no setting for", () => {
  const base = new Uint8Array(GAME.size); base.set(writeSystem({}));
  new DataView(base.buffer).setUint16(GAME.globals + 2 * 31, 77, true);   // G031, not in STATE.globals
  base[GAME.config + 0x28] = 9;                                            // a config byte the port has no setting for
  const sys = writeSystem(STATE, base);
  assert.equal(sys[GAME.globals + 2 * 31] | (sys[GAME.globals + 2 * 31 + 1] << 8), 77, "G031 untouched");
  assert.equal(sys[GAME.config + 0x28], 9, "the config byte untouched");
  assert.equal(readSystem(fileOf(sys)).globals.G031, 77, "and reads back");
});

test("writeSystem ORs flowchart, movie and seen/music bits and takes the maximum read mark", () => {
  const base = new Uint8Array(GAME.size);
  base.set(writeSystem({ ...STATE, globals: { G002: 1, G031: 77 }, flow: { started: [3], completed: [3], secondary: [600] }, seen: [44], music: [7], movies: [], readBlocks: Uint8Array.of(9, 0, 0, 0, 0, 0, 0, 1) }));
  const got = readSystem(fileOf(writeSystem(STATE, base)));
  assert.deepEqual(got.flow.started, [1, 2, 3, 485, 575], "the base's scene 3 stays; the port's are added");
  assert.deepEqual(got.seen, [0, 9, 44, 2834, 0xc7f], "the base's picture 44 stays");
  assert.deepEqual(got.music, [1, 2, 7, 95, 0x417], "the base's music 7 stays");
  assert.deepEqual(got.movies, ["op1_arc", "op2_ciel"]);
  assert.equal(got.readBlocks[0], 9, "the base's higher read mark wins");
  assert.equal(got.readBlocks[7], 200, "the port's higher read mark wins");
});

test("writeSystem never modifies the base input", () => {
  const base = new Uint8Array(GAME.size); base.set(writeSystem({}));
  for (let i = 0; i < GAME.system; i++) base[i] = 0x5a + (i & 3);
  const before = base.slice();
  writeSystem(STATE, base);
  assert.ok(base.every((v, i) => v === before[i]), "the base bytes are untouched");
});

test("byte-level: every system byte outside the merge region stays identical to the base", () => {
  const base = new Uint8Array(GAME.size);
  for (let i = 0; i < GAME.system; i++) base[i] = 0x5a + (i & 3);
  const sys = writeSystem(STATE, base);
  const mergeEnd = GAME.read + GAME.readBlocks;   // 0x161b: config + globals + seen + read is the only writable region
  for (let i = 0; i < GAME.system; i++) {
    if (i >= GAME.config && i < mergeEnd) continue;
    assert.equal(sys[i], base[i], `system byte +0x${i.toString(16)} is preserved`);
  }
});
