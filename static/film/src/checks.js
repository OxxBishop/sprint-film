// Lightweight platform capability checks inside Forge's sandboxed iframe.
// Note: Day-1 blob Worker and WebAssembly CSP probes were removed so Forge Custom UI
// never emits intentional CSP violation console errors on load (see test/csp-no-wasm.test.mjs).
export function platformChecks(report) {
  report('fullscreen', !!document.fullscreenEnabled, document.fullscreenEnabled ? 'Fullscreen API allowed in iframe' : 'iframe lacks allow=fullscreen');

  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    report('audio', true, `AudioContext ${ac.state} (resumes on first click)`);
    window.__sfAudio = ac;
  } catch (e) { report('audio', false, e.message); }
}
