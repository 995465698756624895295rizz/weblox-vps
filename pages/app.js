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
    return navigator.serviceWorker.controller;
  }

  // The mirror marks card art loading="lazy", and the intersection that would load it
  // never fires inside a proxied document, so every card stayed blank. Eager loading is
  // cheap here — the thumbnails are already sized for the cards — and it works.
  const observed = new WeakSet();
  const eagerImages = (win) => {
    if (!win || observed.has(win)) return;
    observed.add(win);
    try {
      const doc = win.document;
      let queued = false;
      const fix = () => {
        queued = false;
        doc.querySelectorAll('img[loading="lazy"]').forEach((img) => { img.loading = "eager"; });
      };
      const schedule = () => {
        if (queued) return;
        queued = true;
        // One pass per frame: the feed adds its cards in dozens of separate mutations.
        (win.requestAnimationFrame ?? setTimeout)(fix);
      };
      fix();
      new win.MutationObserver(schedule).observe(doc.documentElement, { childList: true, subtree: true });
    } catch {
      // A page in another origin cannot be reached; nothing to do.
    }
  };

  // `frame.go()` resolves when the navigation is issued, not when a document arrives,
  // so the frame's own first load is what says the mirror is actually there.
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

  // Scramjet reports a request it could not complete through this hook. Without it a
  // blocked relay is indistinguishable from a slow page.
  const relayErrorPlugin = (onError) => {
    const Base = $scramjetController.ManagedPlugin;
    if (!Base) return null;
    class RelayErrors extends Base {
      constructor() {
        super("blox-relay-errors", []);
      }
      install(frame) {
        super.install(frame);
        try {
          this.tap(frame.hooks.error.request, (context) => {
            onError(context?.error instanceof Error ? context.error : new Error(String(context?.error ?? "request failed")));
          });
        } catch {
          // A hook this controller version does not expose: the load timeout still covers it.
        }
      }
    }
    return new RelayErrors();
  };

  // A document that loads is not the mirror: an error page loads too. Both mirror pages
  // (launcher and game) are the same shell, which loads `host.js`; the launcher also
  // builds `.home` once it runs.
  const isMirror = (doc) => !!doc && (!!doc.querySelector(".home") || !!doc.querySelector('script[src*="host.js"]'));

  const waitForMirror = (timeoutMs) => new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const tick = () => {
      let doc = null;
      try {
        doc = frameEl.contentDocument;
      } catch {
        doc = null;
      }
      if (isMirror(doc)) return resolve(true);
      if (Date.now() > deadline) return resolve(false);
      setTimeout(tick, 200);
    };
    tick();
  });

  async function boot() {
    if (!window.$scramjetController || !window.LibcurlTransport) {
      throw new Error("The proxy bundles did not load. Run `bun install && bun vendor.mjs` in deploy/pages, then reload.");
    }
    if (!cfg.target || !cfg.wisp) {
      throw new Error("pages/config.js must set both target and wisp.");
    }

    setState("Starting the proxy worker…", "busy");
    const worker = await serviceWorker();

    // ?wisp= and ?target= are test hooks, so a relay or another mirror can be tried
    // without editing config.js.
    const params = new URL(location.href).searchParams;
    const wisp = params.get("wisp") || cfg.wisp;
    const target = params.get("target") || cfg.target;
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

    const plugins = [new $scramjetUtils.HttpCachePlugin()];
    const relayErrors = relayErrorPlugin((error) => {
      if (ready) return setState("A request failed", "bad");
      fail(new Error(`The relay at ${wisp} could not load ${target}: ${error.message}`));
    });
    if (relayErrors) plugins.push(relayErrors);

    const frame = controller.createFrame(frameEl, { plugins });

    frameEl.addEventListener("load", () => eagerImages(frameEl.contentWindow));

    setState("Loading the mirror…", "busy");
    const loaded = firstFrameLoad(25000);
    await frame.go(target);
    if (!(await loaded)) {
      throw new Error(`The mirror did not load from ${target} through ${wisp} in 25 seconds. Try again, or point pages/config.js at another relay.`);
    }
    // A relay error may have failed this boot while the load was pending; success now
    // would paint "Proxied" over the failure card.
    if (failed) return;
    if (!(await waitForMirror(25000))) {
      throw new Error(`The page loaded but the mirror did not render. ${target} did not answer with the mirror (relay ${wisp}).`);
    }
    if (failed) return;
    eagerImages(frameEl.contentWindow);
    ready = true;
    document.body.classList.add("ready");
    document.body.classList.remove("failed");
    setState("Proxied through Scramjet", "ok");
  }

  document.getElementById("reload").addEventListener("click", () => location.reload());
  boot().catch(fail);
})();
