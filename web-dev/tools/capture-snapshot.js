// capture-snapshot.js - developer-only browser console snippet. Paste into the dev console while the port is at the
// save point you want, then run it. It downloads { snapshot, script, imageInfo, scriptIndex } for make-snapshot-save.mjs.
// It only READS window.vm (already exposed by main.js); it changes nothing and writes nothing to the normal save.
(() => {
  const vm = window.vm;
  if (!vm || !vm.savePoint) { console.error("capture: no vm / savePoint (is a story running and at a wait/choice?)"); return; }
  if (!vm.script || !Array.isArray(vm.script.ops)) { console.error("capture: no current script"); return; }
  if (!vm.gfx || !vm.gfx.images) { console.error("capture: no image table"); return; }
  const bundle = {
    snapshot: vm.savePoint,
    script: vm.script,
    imageInfo: vm.gfx.images,
    scriptIndex: vm.scriptIndex,
  };
  const name = `snapshot-${vm.scriptIndex}-pc${vm.savePoint.pc}.json`;
  const blob = new Blob([JSON.stringify(bundle)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
  console.log(`captured ${name}: script ${vm.scriptIndex}, pc ${vm.savePoint.pc}, ${vm.savePoint.layers.length} layers`);
})();
