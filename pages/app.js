// Boot the GitHub Pages shell: register the worker, let it take control (which is
// also what makes this document cross-origin isolated), then hand the mirror to
// Scramjet and put it in the frame.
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

  const setState = (text, kind) => {
    stateEl.textContent = text;
    dot.className = `dot ${kind}`;
  };

  const fail = (error) => {
    const message = error instanceof Error ? error.message : String(error);
    document.body.classList.remove("ready");
    document.body.classList.add("failed");
    bootTitle.textContent = "Weblox could not start";
    bootText.textContent = message;
    bootDetail.textContent = error instanceof Error && error.stack ? error.stack.split("\n")[1]?.trim() ?? "" : "";
    setState(message, "bad");
    console.error("[weblox-pages]", error);
  };

  // A worker only starts controlling loads after it is active, and this page needs
  // its COOP/COEP reply before it can be isolated. Reload once per reason, and fail
  // instead of looping if the reload did not fix it.
  const reloadOnce = (reason, message) => {
    const key = "weblox.boot";
    if (sessionStorage.getItem(key) === reason) throw new Error(message);
    sessionStorage.setItem(key, reason);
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
      await new Promise((resolve) => {
        navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true });
      });
      reloadOnce("controller", "The proxy worker is installed but not controlling this page. Reload it.");
    }
    if (!window.crossOriginIsolated) {
      reloadOnce("isolation", "This browser did not grant cross-origin isolation, so the WebAssembly engine cannot start here.");
    }
    sessionStorage.removeItem("weblox.boot");
    return navigator.serviceWorker.controller;
  }

  // The mirror marks card art loading="lazy", and the intersection that would load it
  // never fires inside a proxied document, so every card stayed blank. Eager loading is
  // cheap here — the thumbnails are already sized for the cards — and it works.
  const eagerImages = (win) => {
    try {
      const doc = win.document;
      const fix = () => doc.querySelectorAll('img[loading="lazy"]').forEach((img) => { img.loading = "eager"; });
      fix();
      new win.MutationObserver(fix).observe(doc.documentElement, { childList: true, subtree: true });
    } catch {
      // A page in another origin cannot be reached; nothing to do.
    }
  };

  async function boot() {
    if (!window.$scramjetController || !window.LibcurlTransport) {
      throw new Error("The proxy bundles did not load. Run `bun vendor.mjs` in deploy/pages, then reload.");
    }
    if (!cfg.target || !cfg.wisp) {
      throw new Error("pages/config.js must set both target and wisp.");
    }

    setState("Starting the proxy worker…", "busy");
    const worker = await serviceWorker();

    // ?wisp= is a test hook, so a relay can be tried without editing config.js.
    const wisp = new URL(location.href).searchParams.get("wisp") || cfg.wisp;
    setState("Connecting to the relay…", "busy");
    const transport = new LibcurlTransport.LibcurlClient({ wisp });
    if (typeof transport.init === "function") await transport.init();

    const path = (p) => new URL(p, base).pathname;
    const { Controller } = $scramjetController;
    const controller = new Controller({
      serviceworker: worker,
      transport,
      config: {
        prefix: path("~/sj/"),
        scramjetPath: path("vendor/scramjet/scramjet.js"),
        wasmPath: path("vendor/scramjet/scramjet.wasm"),
        injectPath: path("vendor/controller/controller.inject.js"),
      },
    });
    await controller.wait();

    const frame = controller.createFrame(frameEl, {
      plugins: [
        new $scramjetUtils.HttpCachePlugin(),
        new $scramjetUtils.UrlWatcherPlugin(() => {}),
      ],
    });

    frameEl.addEventListener("load", () => eagerImages(frameEl.contentWindow));

    setState("Loading the mirror…", "busy");
    await frame.go(cfg.target);
    eagerImages(frameEl.contentWindow);
    document.body.classList.add("ready");
    document.body.classList.remove("failed");
    setState("Proxied through Scramjet", "ok");
  }

  document.getElementById("reload").addEventListener("click", () => location.reload());
  window.addEventListener("online", () => setState("Back online", "ok"));

  boot().catch(fail);
})();
