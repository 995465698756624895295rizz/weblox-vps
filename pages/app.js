// Boot the GitHub Pages shell: register the worker, let it take control (which is
// also what makes this document cross-origin isolated), then load the mirror in
// the frame.
(() => {
  "use strict";

  const cfg = window.WEBLOX_PROXY || {};
  const base = new URL("./", location.href);
  const frameEl = document.getElementById("frame");
  const dot = document.getElementById("dot");
  const stateEl = document.getElementById("state");
  const bootTitle = document.getElementById("boot-title");
  const bootText = document.getElementById("boot-text");
  const bootDetail = document.getElementById("boot-detail");
  const BOOT_KEY = "weblox.boot";
  let ready = false;
  let failed = false;

  const setState = (text, kind) => {
    stateEl.textContent = text;
    dot.className = `dot ${kind}`;
  };

  const fail = (error) => {
    if (failed) return;
    failed = true;
    const message = error instanceof Error ? error.message : String(error);
    document.body.classList.remove("ready");
    document.body.classList.add("failed");
    bootTitle.textContent = "Weblox could not start";
    bootText.textContent = message;
    bootDetail.textContent = error instanceof Error && error.stack ? error.stack.split("\n")[1]?.trim() ?? "" : "";
    setState(message, "bad");
    // A failed boot must not leave the retry guard set, or every later reload of
    // this tab throws before it tries again.
    sessionStorage.removeItem(BOOT_KEY);
    console.error("[weblox-pages]", error);
  };

  // A worker only starts controlling loads after it is active, and this page needs
  // its COOP/COEP reply before it can be isolated. Reload once per reason, and fail
  // instead of looping if the reload did not fix it.
  const reloadOnce = (reason, message) => {
    if (sessionStorage.getItem(BOOT_KEY) === reason) throw new Error(message);
    sessionStorage.setItem(BOOT_KEY, reason);
    location.reload();
  };

  async function serviceWorker() {
    if (!window.isSecureContext) {
      throw new Error("The proxy needs HTTPS (or localhost): service workers are disabled here.");
    }
    if (!("serviceWorker" in navigator)) {
      throw new Error("This browser has no service worker support, so the proxy cannot run.");
    }
    await navigator.serviceWorker.register(new URL("sw.js", base), {
      scope: base.pathname,
      type: "classic",
      updateViaCache: "none",
    });
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await Promise.race([
        new Promise((resolve) => {
          navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true });
        }),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
      reloadOnce("controller", "The proxy worker is installed but not controlling this page. Reload it.");
    }
    if (!window.crossOriginIsolated) {
      reloadOnce("isolation", "This browser did not grant cross-origin isolation, so the WebAssembly engine cannot start here.");
    }
    sessionStorage.removeItem(BOOT_KEY);
  }

  // The frame's own first load is what says the mirror is actually there.
  const firstFrameLoad = (timeoutMs) => new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      frameEl.removeEventListener("load", onLoad);
      resolve(ok);
    };
    const onLoad = () => finish(true);
    frameEl.addEventListener("load", onLoad);
    setTimeout(() => finish(false), timeoutMs);
  });

  async function boot() {
    if (!cfg.target) {
      throw new Error("pages/config.js must set target.");
    }

    setState("Starting the proxy worker…", "busy");
    await serviceWorker();

    // The mirror is a full page with its own proxy, so load it directly. The old
    // Scramjet wrapper needed a public relay, and the public relay is not reliable.
    const params = new URL(location.href).searchParams;
    const target = params.get("target") || cfg.target;
    setState("Loading the mirror…", "busy");
    const loaded = firstFrameLoad(25000);
    frameEl.src = target;
    if (!(await loaded)) {
      throw new Error(`The mirror did not load from ${target} in 25 seconds.`);
    }
    if (failed) return;
    ready = true;
    document.body.classList.add("ready");
    document.body.classList.remove("failed");
    setState("Loaded", "ok");
  }

  document.getElementById("helper").addEventListener("click", () => {
    window.open("https://github.com/995465698756624895295rizz/weblox-vps/tree/main/extension", "_blank", "noopener");
  });
  document.getElementById("reload").addEventListener("click", () => location.reload());
  boot().catch(fail);
})();
