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
//     a scale change gives the canvas a class that is one pixel shorter and takes it off again
//     on the next frame (a class, not an inline style, so overlapping nudges cannot capture
//     their own transient value as the baseline);
//   - the size it asks for comes from `getEffectiveDevicePixelRatio()`, which is wrapped here
//     to include the scale. Nothing writes canvas.width behind the player's back.
//
// The thresholds follow the display rather than assuming 60 Hz: the page measures its own
// refresh rate once and treats 75% of it as slow and 95% as fast, so a 30 Hz panel is not
// mistaken for a machine that cannot keep up. Sampling waits until the loading overlay is
// gone (the 100 MB engine load is not a slow machine) and only runs while the tab is visible;
// nothing runs at all until the player exists, so the launcher page costs a single timer.
//
// ?scale=off disables it, ?scale=0.75 pins a scale, and ?scale=auto is the default. The pin is
// kept in localStorage because starting a game replaces the query string. At runtime
// window.__bloxSetResolution(0.6) pins and persists one, window.__bloxSetResolution("auto")
// hands it back to the frame rate, and window.__bloxResolution reports the current state.
(() => {
  const STORE = "blox.scale";
  const MIN = 0.5;
  const MAX = 1;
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

  const state = {
    scale: chosen.scale ?? 1,
    fps: 0,
    refresh: 0,
    engine: false,
    pinned: chosen.scale !== null,
  };
  let refresh = 60;
  let originalRatio = null;
  let wrapped = null;
  let started = false;
  let nudging = false;

  function loaderContext() {
    return window.__wasmLoaderContext;
  }

  function report() {
    window.__bloxResolution = { ...state };
  }

  // The display's own rate, so a 30 Hz panel is not read as a struggling machine.
  function slowFps() {
    return Math.max(20, Math.round(refresh * 0.75));
  }
  function fastFps() {
    return Math.max(24, Math.round(refresh * 0.95));
  }

  // The whole decision, kept pure so it can be checked without a running player: given the
  // current scale and the last few one-second frame counts, what should the scale be?
  function decide(current, samples, now, lastRaiseAt) {
    if (samples.length < 2) return { scale: current, raised: false };
    // The worst of the last few windows, so one hitch does not drop the resolution.
    const steady = Math.min(...samples);
    if (steady < slowFps() && current > MIN) return { scale: clamp(current * 0.85), raised: false };
    // Raising is slower than dropping: a machine that just got comfortable should not be
    // pushed back into trouble every few seconds.
    if (samples.length === 3 && steady > fastFps() && current < MAX && now - lastRaiseAt > RAISE_GAP_MS) {
      return { scale: clamp(current * 1.1), raised: true };
    }
    return { scale: current, raised: false };
  }
  window.__bloxResolutionTest = {
    decide,
    slowFps,
    fastFps,
    // So the thresholds can be checked for a panel the test machine does not have.
    setRefresh: (hz) => {
      if (!Number.isFinite(hz) || hz < 24 || hz > 240) return refresh;
      refresh = hz;
      state.refresh = hz;
      report();
      return refresh;
    },
  };

  // One measurement of the panel's refresh rate; a handful of frames, then it stops.
  function probeRefresh(tries = 0) {
    if (document.visibilityState !== "visible") {
      if (tries < 60) setTimeout(() => probeRefresh(tries + 1), 1000);
      return;
    }
    let first = 0;
    let last = 0;
    let frames = 0;
    const step = (now) => {
      if (!first) first = now;
      frames += 1;
      last = now;
      if (frames < 30) {
        requestAnimationFrame(step);
        return;
      }
      const hz = Math.round(((frames - 1) * 1000) / (last - first));
      if (Number.isFinite(hz) && hz >= 24 && hz <= 240) {
        refresh = hz;
        state.refresh = hz;
        report();
      }
    };
    requestAnimationFrame(step);
  }

  // Ask the player to recompute the drawing buffer at the current scale.
  function resizeBuffer() {
    const context = loaderContext();
    const canvas = document.getElementById("canvas");
    if (!state.engine || !context || !canvas) return;
    try {
      context.update_pixel_ratio?.(context.getEffectiveDevicePixelRatio());
    } catch {}
    // Its ResizeObserver is the only thing that sets the pending flag, so shrink the box by a
    // pixel and let it grow back next frame; the player then sizes the buffer twice and lands
    // on the full size at the new scale. A second nudge while one is in flight has nothing to
    // do — the box is already changed and the player will read the current ratio.
    if (nudging) return;
    nudging = true;
    canvas.classList.add("blox-resize-probe");
    requestAnimationFrame(() => {
      canvas.classList.remove("blox-resize-probe");
      nudging = false;
      try {
        const context2 = loaderContext();
        context2?.update_pixel_ratio?.(context2.getEffectiveDevicePixelRatio());
      } catch {}
    });
  }

  function ensureProbeStyle() {
    if (document.getElementById("blox-resize-style")) return;
    const style = document.createElement("style");
    style.id = "blox-resize-style";
    // A viewport unit, not a percentage: the canvas's parent has an automatic height, so a
    // percentage would resolve against nothing and could collapse the box for a frame.
    style.textContent = "#canvas.blox-resize-probe { height: calc(100vh - 1px) !important; }";
    document.head.append(style);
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
    ensureProbeStyle();
    state.engine = true;
    report();
    if (state.scale !== 1) resizeBuffer();
    if (!started) {
      started = true;
      requestAnimationFrame(tick);
    }
    return true;
  }

  window.__bloxSetResolution = (value) => {
    const numeric = value === "auto" || value == null ? NaN : Number(value);
    if (!Number.isFinite(numeric)) {
      // "auto", a missing value and an unreadable one all mean "let the frame rate decide".
      state.pinned = false;
      state.scale = 1;
      try {
        localStorage.removeItem(STORE);
      } catch {}
    } else {
      state.pinned = true;
      state.scale = clamp(numeric);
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
  install();
  report();
  probeRefresh();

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
})();
