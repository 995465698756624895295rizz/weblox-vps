// Automatic render resolution.
//
// The player sizes its drawing buffer from the canvas's client size times
// `getEffectiveDevicePixelRatio()`, and it always asks for the full display resolution. On a
// weak machine — a school Chromebook is the case this was built for — that is the difference
// between a smooth game and a slideshow.
//
// This moves a scale between 50% and 100% of the display resolution from the frame rate it
// measures, and asks the player to recompute the buffer afterwards. Two details make that
// more than a multiplier nobody reads:
//
//   - the player resizes only when its own ResizeObserver has seen the canvas box change, so
//     a scale change moves the box by one pixel and puts it back on the next frame;
//   - the size it asks for comes from `getEffectiveDevicePixelRatio()`, which is wrapped here
//     to include the scale. Nothing writes canvas.width behind the player's back.
//
// Sampling waits until the loading overlay is gone, so the 100 MB engine load does not look
// like a machine that cannot keep up, and it only runs while the tab is visible.
//
// ?scale=off disables it, ?scale=0.75 pins a scale, and ?scale=auto is the default. The
// pin is kept in localStorage because starting a game replaces the query string. At runtime
// window.__bloxSetResolution(0.6) pins and persists one, and window.__bloxSetResolution("auto")
// hands it back to the frame rate. window.__bloxResolution reports the current state.
(() => {
  const STORE = "blox.scale";
  const MIN = 0.5;
  const MAX = 1;
  const LOW_FPS = 45;
  const HIGH_FPS = 57;
  const WINDOW_MS = 1000;
  const RAISE_GAP_MS = 10000;

  const clamp = (value) => Math.min(MAX, Math.max(MIN, Math.round(value * 100) / 100));

  function preference() {
    const requested = new URLSearchParams(location.search).get("scale");
    if (requested === "off") return { off: true, scale: null };
    if (requested && requested !== "auto") {
      const pinned = Number(requested);
      if (Number.isFinite(pinned)) return { off: false, scale: clamp(pinned) };
    }
    if (requested === "auto") return { off: false, scale: null };
    try {
      const stored = localStorage.getItem(STORE);
      if (stored && stored !== "auto") {
        const pinned = Number(stored);
        if (Number.isFinite(pinned)) return { off: false, scale: clamp(pinned) };
      }
    } catch {}
    return { off: false, scale: null };
  }

  const chosen = preference();
  if (chosen.off) return;

  const state = { scale: chosen.scale ?? 1, fps: 0, engine: false, pinned: chosen.scale !== null };
  let originalRatio = null;
  let wrapped = null;

  function loaderContext() {
    return window.__wasmLoaderContext;
  }

  function report() {
    window.__bloxResolution = { ...state };
  }

  // The whole decision, kept pure so it can be checked without a running player: given the
  // current scale and the last few one-second frame counts, what should the scale be?
  function decide(current, samples, now, lastRaiseAt) {
    if (samples.length < 2) return { scale: current, raised: false };
    // The worst of the last few windows, so one hitch does not drop the resolution.
    const steady = Math.min(...samples);
    if (steady < LOW_FPS && current > MIN) return { scale: clamp(current * 0.85), raised: false };
    // Raising is slower than dropping: a machine that just got comfortable should not be
    // pushed back into trouble every few seconds.
    if (samples.length === 3 && steady > HIGH_FPS && current < MAX && now - lastRaiseAt > RAISE_GAP_MS) {
      return { scale: clamp(current * 1.1), raised: true };
    }
    return { scale: current, raised: false };
  }
  window.__bloxResolutionTest = { decide, MIN, MAX };

  // Ask the player to recompute the drawing buffer at the current scale.
  function resizeBuffer() {
    const context = loaderContext();
    const canvas = document.getElementById("canvas");
    if (!state.engine || !context || !canvas) return;
    try {
      context.update_pixel_ratio?.(context.getEffectiveDevicePixelRatio());
    } catch {}
    // Its ResizeObserver is the only thing that sets the pending flag, so move the box by a
    // pixel and restore it next frame; the player then sizes the buffer twice and lands on
    // the full size at the new scale.
    // A viewport unit, not a percentage: the canvas's parent has an automatic height, so a
    // percentage would resolve against nothing and could collapse the box for a frame.
    const inline = canvas.style.height;
    canvas.style.height = "calc(100vh - 1px)";
    requestAnimationFrame(() => {
      canvas.style.height = inline;
      try {
        context.update_pixel_ratio?.(context.getEffectiveDevicePixelRatio());
      } catch {}
    });
  }

  function install() {
    const context = loaderContext();
    if (!context || typeof context.getEffectiveDevicePixelRatio !== "function") return false;
    // Keep checking: if the player ever replaces its function, the hook is gone and the scale
    // would silently stop reaching the buffer.
    if (context.__bloxResolutionHooked && context.getEffectiveDevicePixelRatio === wrapped) return true;
    originalRatio = context.getEffectiveDevicePixelRatio.bind(context);
    wrapped = () => {
      try {
        const base = originalRatio();
        return Number.isFinite(base) && base > 0 ? base * state.scale : base;
      } catch {
        // A hook must never be the reason the player cannot size its canvas.
        return originalRatio();
      }
    };
    context.getEffectiveDevicePixelRatio = wrapped;
    context.__bloxResolutionHooked = true;
    state.engine = true;
    report();
    if (state.scale !== 1) resizeBuffer();
    return true;
  }

  window.__bloxSetResolution = (value) => {
    if (value === "auto" || value == null) {
      state.pinned = false;
      state.scale = 1;
      try {
        localStorage.removeItem(STORE);
      } catch {}
    } else {
      state.pinned = true;
      state.scale = clamp(Number(value));
      try {
        localStorage.setItem(STORE, String(state.scale));
      } catch {}
    }
    report();
    resizeBuffer();
    return state.scale;
  };

  const poll = setInterval(install, 1000);
  setTimeout(() => clearInterval(poll), 30 * 60 * 1000);

  function rendering() {
    const overlay = document.getElementById("loading-overlay");
    return document.visibilityState === "visible" && (!overlay || overlay.hidden);
  }

  let since = 0;
  let frames = 0;
  const recent = [];
  let lastRaise = 0;

  function tick(now) {
    requestAnimationFrame(tick);
    if (state.pinned) return;
    const canvas = document.getElementById("canvas");
    if (!canvas || canvas.clientWidth === 0 || canvas.clientHeight === 0 || !rendering()) {
      since = 0;
      frames = 0;
      recent.length = 0;
      return;
    }
    if (!since) {
      since = now;
      frames = 0;
      return;
    }
    frames += 1;
    const elapsed = now - since;
    if (elapsed < WINDOW_MS) return;
    const fps = Math.round((frames * 1000) / elapsed);
    since = now;
    frames = 0;
    recent.push(fps);
    if (recent.length > 3) recent.shift();
    state.fps = fps;
    const next = decide(state.scale, recent, now, lastRaise);
    if (next.scale !== state.scale) {
      state.scale = next.scale;
      if (next.raised) lastRaise = now;
      report();
      resizeBuffer();
    }
  }

  requestAnimationFrame(tick);
  install();
  report();
})();
