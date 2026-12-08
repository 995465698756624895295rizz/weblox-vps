// Automatic render resolution.
//
// The engine sizes its drawing buffer from the canvas's client size times
// `getEffectiveDevicePixelRatio()` on the loader context, and re-applies that whenever the
// window or the display changes. It always asks for the full display resolution, which on a
// weak machine — a school Chromebook is the case this was built for — is the difference
// between a smooth game and a slideshow.
//
// This watches the real frame rate and moves a scale between 50% and 100% of the display
// resolution, through the engine's own hooks: the same multiplier for the size, and
// `update_pixel_ratio` to apply it. The engine keeps ownership of the canvas — nothing here
// writes canvas.width behind its back, so a WebGL/WebGPU context is never resized without
// the engine knowing.
//
// ?scale=off turns it off; ?scale=0.75 pins a fixed scale. window.__bloxResolution reports the
// current state, and window.__bloxSetResolution(0.6) sets it by hand.
(() => {
  const params = new URLSearchParams(location.search);
  const requested = params.get("scale");
  if (requested === "off") return;

  const MIN = 0.5;
  const MAX = 1;
  const LOW_FPS = 45;
  const HIGH_FPS = 57;

  const clamp = (value) => Math.min(MAX, Math.max(MIN, Math.round(value * 100) / 100));
  const wanted = requested && requested !== "auto" ? Number(requested) : NaN;
  // ?scale=0.75 starts at that scale and stays there; anything unreadable behaves like auto.
  const pin = Number.isFinite(wanted) ? clamp(wanted) : null;

  const state = { scale: pin ?? 1, fps: 0, width: 0, height: 0, engine: false, pinned: pin !== null };
  let originalRatio = null;
  let wrapped = null;

  function publish() {
    window.__bloxResolution = { ...state };
    window.dispatchEvent(new CustomEvent("blox:resolution", { detail: { ...state } }));
  }

  function loaderContext() {
    return window.__wasmLoaderContext;
  }

  // The loader defines these once it starts the player, which happens after the session
  // check, so the wrap waits for the function instead of assuming it is there.
  function install() {
    const context = loaderContext();
    if (!context || typeof context.getEffectiveDevicePixelRatio !== "function") return false;
    // Install, and keep checking: if the loader ever replaces its function, the hook is gone
    // and the scale would silently stop reaching the canvas.
    if (context.__bloxResolutionHooked && context.getEffectiveDevicePixelRatio === wrapped) return true;
    originalRatio = context.getEffectiveDevicePixelRatio.bind(context);
    wrapped = () => {
      try {
        const base = originalRatio();
        return Number.isFinite(base) && base > 0 ? base * state.scale : base;
      } catch {
        // A hook must never be the reason the engine cannot size its canvas.
        return originalRatio();
      }
    };
    context.getEffectiveDevicePixelRatio = wrapped;
    context.__bloxResolutionHooked = true;
    state.engine = true;
    // Nothing to tell the engine while the scale is still its own 1x.
    if (state.scale !== 1) apply();
    else publish();
    return true;
  }

  function apply() {
    const canvas = document.getElementById("canvas");
    if (canvas) {
      state.width = canvas.width;
      state.height = canvas.height;
    }
    const context = loaderContext();
    if (state.engine && context) {
      try {
        context.update_pixel_ratio?.(context.getEffectiveDevicePixelRatio());
        context.applyPendingResize?.();
      } catch {}
    }
    publish();
  }

  window.__bloxSetResolution = (value) => {
    state.scale = clamp(Number(value) || 1);
    state.pinned = true;
    apply();
    return state.scale;
  };

  const poll = setInterval(install, 1000);
  setTimeout(() => clearInterval(poll), 30 * 60 * 1000);

  // The whole decision, kept pure so it can be checked without a running engine: given the
  // current scale and the last few one-second frame counts, what should the scale be?
  function decide(current, samples, now, lastRaiseAt) {
    if (samples.length < 2) return { scale: current, raised: false };
    // The worst of the last few windows, so one hitch does not drop the resolution.
    const steady = Math.min(...samples);
    if (steady < LOW_FPS && current > MIN) return { scale: clamp(current * 0.85), raised: false };
    // Raising is slower than dropping: a machine that just got comfortable should not be
    // pushed back into trouble every few seconds.
    if (samples.length === 3 && steady > HIGH_FPS && current < MAX && now - lastRaiseAt > 10000) {
      return { scale: clamp(current * 1.1), raised: true };
    }
    return { scale: current, raised: false };
  }
  window.__bloxResolutionTest = { decide, MIN, MAX };

  // Frame-rate sampling. Only while the tab is visible and the canvas is really on screen:
  // a backgrounded tab is throttled to about 1 fps and would otherwise look like a machine
  // that cannot keep up.
  let since = 0;
  let frames = 0;
  const recent = [];
  let lastRaise = 0;

  function tick(now) {
    requestAnimationFrame(tick);
    if (state.pinned) return;
    const canvas = document.getElementById("canvas");
    const running =
      canvas && canvas.clientWidth > 0 && canvas.clientHeight > 0 && document.visibilityState === "visible";
    if (!running) {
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
    if (elapsed < 2000) return;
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
      apply();
    }
  }

  window.addEventListener("resize", () => {
    // The engine re-sizes itself; this only keeps the reported numbers honest.
    const canvas = document.getElementById("canvas");
    if (canvas) {
      state.width = canvas.width;
      state.height = canvas.height;
    }
    publish();
  });

  requestAnimationFrame(tick);
  install();
  publish();
})();
