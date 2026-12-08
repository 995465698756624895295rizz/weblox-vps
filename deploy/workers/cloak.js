// Tab cloak and panic key.
//
// Why this is a separate file instead of part of host.js: the launcher is upstream's
// code, edited only through exact-string anchors, so a self-contained script that the
// build copies and index.html loads first cannot be broken by a fork update. It also
// runs on both the launcher page and the engine page, because both are index.html.
//
// Ctrl+Alt+C opens the settings. The disguise rewrites the tab title and icon and keeps
// them applied while it is on.
//
// Both the panel and the panic page are real modal <dialog>s. The game sheet is itself
// `:modal`, so anything at a z-index — an overlay or a floating panel — sits underneath
// it in the top layer and disappears exactly when it matters. A modal dialog stacks
// above it, makes the rest of the page inert, and keeps Tab and screen readers inside.
//
// This changes what the tab says. It does not change what the network sees, and it is
// not a filter bypass: the page still has to load and the address bar still names the
// host.
(() => {
  const STORE = "blox.cloak";
  const SETTINGS_COMBO = { key: "c", ctrl: true, alt: true, shift: false };

  const DOC_ICON =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%234285f4'/%3E%3Crect x='9' y='6' width='14' height='20' rx='2' fill='%23fff'/%3E%3Cg fill='%234285f4'%3E%3Crect x='12' y='11' width='8' height='1.6' rx='.8'/%3E%3Crect x='12' y='15' width='8' height='1.6' rx='.8'/%3E%3Crect x='12' y='19' width='5' height='1.6' rx='.8'/%3E%3C/g%3E%3C/svg%3E";
  const CLASS_ICON =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%230f9d58'/%3E%3Crect x='8' y='8' width='16' height='16' rx='2' fill='%23fff'/%3E%3Cg fill='%230f9d58'%3E%3Crect x='11' y='12' width='10' height='1.6' rx='.8'/%3E%3Crect x='11' y='16' width='10' height='1.6' rx='.8'/%3E%3Crect x='11' y='20' width='6' height='1.6' rx='.8'/%3E%3C/g%3E%3C/svg%3E";
  const DRIVE_ICON =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%23fbbc04'/%3E%3Cpath d='M12 7h8l8 14h-8z' fill='%23fff' opacity='.92'/%3E%3Cpath d='M12 7 4 21l4 7 8-14z' fill='%23fff' opacity='.72'/%3E%3Cpath d='M8 28h16l4-7H12z' fill='%23fff' opacity='.55'/%3E%3C/svg%3E";

  const PRESETS = {
    none: { label: "Roblox (off)", title: "", icon: "" },
    classes: { label: "Classes", title: "Classes", icon: CLASS_ICON },
    docs: { label: "Google Docs", title: "Untitled document - Google Docs", icon: DOC_ICON },
    drive: { label: "Google Drive", title: "My Drive - Google Drive", icon: DRIVE_ICON },
    study: { label: "Study Guide", title: "Study Guide - Chapter 4", icon: DOC_ICON },
  };

  const PANIC_KEYS = {
    "ctrl+shift+x": { label: "Ctrl + Shift + X", ctrl: true, alt: false, shift: true, key: "x" },
    "ctrl+shift+z": { label: "Ctrl + Shift + Z", ctrl: true, alt: false, shift: true, key: "z" },
    "alt+shift+x": { label: "Alt + Shift + X", ctrl: false, alt: true, shift: true, key: "x" },
    esc: { label: "Esc twice", esc: true },
  };

  const DEFAULTS = { preset: "none", panic: "ctrl+shift+x", customTitle: "" };

  // Every selector is scoped to its own dialog: these rules are global once injected, and
  // an unscoped `#cloak-panic` once turned an unrelated form control into a full-screen box.
  const STYLE = `
    dialog#cloak-panic { position: fixed; inset: 0; width: 100vw; height: 100vh; max-width: none; max-height: none;
      margin: 0; padding: 0; border: 0; overflow: auto; background: #f8f9fa; color: #202124;
      font: 15px/1.6 "Segoe UI", Roboto, Arial, sans-serif; }
    dialog#cloak-panic::backdrop { background: #f8f9fa; }
    dialog#cloak-panic .sheet { max-width: 720px; margin: 0 auto; padding: 64px 40px 120px; background: #fff;
      min-height: 100vh; box-shadow: 0 1px 3px rgba(60,64,67,.18); }
    dialog#cloak-panic h1 { margin: 0 0 6px; font-size: 26px; font-weight: 600; }
    dialog#cloak-panic .sub { margin: 0 0 28px; color: #5f6368; font-size: 13px; }
    dialog#cloak-panic h2 { margin: 26px 0 8px; font-size: 17px; font-weight: 600; }
    dialog#cloak-panic p { margin: 0 0 12px; }
    dialog#cloak-panic li { margin: 0 0 6px 20px; }
    dialog#cloak-panel { position: fixed; inset: auto 16px 16px auto; margin: 0; padding: 16px; border: 1px solid #dadce0;
      max-width: none; max-height: none; width: min(320px, calc(100vw - 32px)); border-radius: 12px; background: #fff;
      color: #202124; box-shadow: 0 12px 32px rgba(0,0,0,.22); font: 13px/1.45 "Segoe UI", Roboto, Arial, sans-serif; }
    dialog#cloak-panel::backdrop { background: rgba(0,0,0,.12); }
    dialog#cloak-panel h2 { margin: 0 0 4px; font-size: 15px; font-weight: 600; }
    dialog#cloak-panel p.note { margin: 0 0 14px; color: #5f6368; font-size: 11px; }
    dialog#cloak-panel label { display: grid; gap: 5px; margin-bottom: 12px; font-weight: 600; font-size: 12px; }
    dialog#cloak-panel select, dialog#cloak-panel input { width: 100%; padding: 7px 9px; border: 1px solid #dadce0;
      border-radius: 8px; background: #fff; color: inherit; font: inherit; }
    dialog#cloak-panel .row { display: flex; gap: 8px; margin-top: 4px; }
    dialog#cloak-panel button { flex: 1; padding: 8px 12px; border: 0; border-radius: 8px; background: #1a73e8; color: #fff;
      font: inherit; font-weight: 600; cursor: pointer; }
    dialog#cloak-panel button.secondary { background: #e8eaed; color: #202124; }
    dialog#cloak-panel kbd { padding: 1px 5px; border: 1px solid #dadce0; border-bottom-width: 2px; border-radius: 4px;
      background: #f8f9fa; font: 11px ui-monospace, monospace; }`;

  const GUIDE = `
      <div class="sheet">
        <h1>Cell Structure and Function</h1>
        <p class="sub">Biology 1 &middot; Chapter 4 notes &middot; updated this morning</p>
        <h2>1. The cell membrane</h2>
        <p>The membrane is a phospholipid bilayer: two sheets of phospholipids with their water-loving heads
        facing out and their water-fearing tails facing each other. Proteins embedded in the layer move
        laterally, which is why the model is called a fluid mosaic.</p>
        <ul>
          <li>Passive transport: diffusion and osmosis, no energy required.</li>
          <li>Active transport: against the concentration gradient, requires ATP.</li>
          <li>Bulk transport: endocytosis brings material in, exocytosis sends it out.</li>
        </ul>
        <h2>2. Organelles to know</h2>
        <p>Mitochondria carry out aerobic respiration and have their own DNA. Ribosomes assemble proteins,
        free in the cytoplasm or bound to the rough endoplasmic reticulum. The Golgi apparatus modifies,
        sorts and packages proteins into vesicles. Lysosomes hold hydrolytic enzymes and digest waste.
        Chloroplasts, in plant cells only, carry out photosynthesis.</p>
        <h2>3. Review questions</h2>
        <ol>
          <li>Explain why a cell placed in distilled water swells and may burst.</li>
          <li>Compare the roles of the rough and smooth endoplasmic reticulum.</li>
          <li>Why are mitochondria and chloroplasts thought to have once been free-living bacteria?</li>
        </ol>
        <p>Answer these in your notebook before Friday. The unit test covers chapters 3 and 4.</p>
      </div>`;

  const read = () => {
    try {
      const stored = JSON.parse(localStorage.getItem(STORE) || "{}");
      return { ...DEFAULTS, ...(stored && typeof stored === "object" ? stored : {}) };
    } catch {
      return { ...DEFAULTS };
    }
  };
  const write = (next) => {
    try {
      localStorage.setItem(STORE, JSON.stringify(next));
    } catch {}
  };

  let settings = read();
  let icon = document.querySelector('link[rel~="icon"]');
  const originalIcon = icon ? icon.getAttribute("href") : null;
  // Two separate facts, and only one owner each: the title the page wants, and the title
  // this script last wrote. Sharing them made a preset switch look like the page renaming
  // the tab, so "off" restored the previous disguise.
  let appTitle = document.title;
  let ourTitle = null;
  let panicPage = null;
  let panel = null;
  let lastEscape = 0;
  let queued = false;

  function ensureStyle() {
    if (document.getElementById("cloak-style")) return;
    const style = document.createElement("style");
    style.id = "cloak-style";
    style.textContent = STYLE;
    document.head.append(style);
  }

  // ---- tab disguise ---------------------------------------------------------

  function disguise() {
    if (settings.customTitle) return { title: settings.customTitle, icon: PRESETS[settings.preset]?.icon || DOC_ICON };
    const preset = PRESETS[settings.preset] ?? PRESETS.none;
    return preset.title ? { title: preset.title, icon: preset.icon } : null;
  }

  function applyIcon(href) {
    if (!href) return;
    if (!icon) {
      icon = document.createElement("link");
      icon.rel = "icon";
      document.head.append(icon);
    }
    if (icon.getAttribute("href") !== href) icon.setAttribute("href", href);
  }

  function apply() {
    queued = false;
    const wanted = disguise();
    if (!wanted) return;
    if (document.title !== wanted.title) {
      // Anything that is not this script's own last write came from the page.
      if (document.title && document.title !== ourTitle) appTitle = document.title;
      document.title = wanted.title;
      ourTitle = wanted.title;
    }
    applyIcon(wanted.icon);
  }

  function restore() {
    if (appTitle && document.title !== appTitle) document.title = appTitle;
    if (icon && originalIcon) icon.setAttribute("href", originalIcon);
    ourTitle = null;
  }

  function schedule() {
    if (queued) return;
    queued = true;
    queueMicrotask(apply);
  }

  // Nothing in the launcher or the engine renames the tab today, but a disguise a future
  // version can overwrite is not a disguise, and the observer costs nothing.
  new MutationObserver(schedule).observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
  });

  // ---- dialogs --------------------------------------------------------------

  function closeDialog(dialog) {
    if (dialog?.open) dialog.close();
    dialog?.remove();
  }

  function panicNode() {
    if (panicPage) return panicPage;
    ensureStyle();
    panicPage = document.createElement("dialog");
    panicPage.id = "cloak-panic";
    panicPage.setAttribute("aria-label", "Study guide");
    panicPage.innerHTML = GUIDE;
    document.body.append(panicPage);
    // Escape must not reveal the page, and a forgotten key needs a way out that a teacher
    // would not recognise as one.
    panicPage.addEventListener("cancel", (event) => event.preventDefault());
    let taps = 0;
    let since = 0;
    panicPage.querySelector("h1").addEventListener("click", () => {
      const now = Date.now();
      taps = now - since < 700 ? taps + 1 : 1;
      since = now;
      if (taps >= 3) {
        taps = 0;
        hidePanic();
      }
    });
    return panicPage;
  }

  function showPanic() {
    const page = panicNode();
    if (!page.open) page.showModal();
  }

  function hidePanic() {
    if (panicPage?.open) panicPage.close();
  }

  function closePanel() {
    if (!panel) return;
    const node = panel;
    panel = null;
    closeDialog(node);
  }

  function openPanel() {
    if (panel) return closePanel();
    ensureStyle();
    panel = document.createElement("dialog");
    panel.id = "cloak-panel";
    panel.setAttribute("aria-label", "Tab cloak settings");
    panel.innerHTML = `
      <h2>Tab cloak</h2>
      <p class="note">Disguises this tab. <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>C</kbd> opens and closes this panel.</p>
      <label>Tab looks like
        <select id="cloak-preset">
          ${Object.entries(PRESETS).map(([id, preset]) => `<option value="${id}">${preset.label}</option>`).join("")}
        </select>
      </label>
      <label>Custom title (overrides the preset)
        <input id="cloak-title" placeholder="Leave empty to use the preset" />
      </label>
      <label>Panic key
        <select id="cloak-panic-key">
          ${Object.entries(PANIC_KEYS).map(([id, key]) => `<option value="${id}">${key.label}</option>`).join("")}
        </select>
      </label>
      <div class="row">
        <button id="cloak-save" type="button">Save</button>
        <button id="cloak-close" class="secondary" type="button">Close</button>
      </div>`;
    document.body.append(panel);
    panel.showModal();

    const preset = panel.querySelector("#cloak-preset");
    const title = panel.querySelector("#cloak-title");
    const panic = panel.querySelector("#cloak-panic-key");
    preset.value = settings.preset in PRESETS ? settings.preset : "none";
    title.value = settings.customTitle || "";
    panic.value = settings.panic in PANIC_KEYS ? settings.panic : DEFAULTS.panic;

    // Escape closes the panel; without this the element would stay closed but remembered,
    // and the next Ctrl+Alt+C would only clear it.
    panel.addEventListener("cancel", (event) => {
      event.preventDefault();
      closePanel();
    });
    // A click on the backdrop lands on the dialog itself, outside its box.
    panel.addEventListener("click", (event) => {
      const box = panel.getBoundingClientRect();
      const outside =
        event.target === panel &&
        (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom);
      if (outside) closePanel();
    });
    panel.querySelector("#cloak-save").addEventListener("click", () => {
      const wasOn = Boolean(disguise());
      settings = { ...settings, preset: preset.value, customTitle: title.value.trim(), panic: panic.value };
      write(settings);
      apply();
      if (wasOn && !disguise()) restore();
      closePanel();
    });
    panel.querySelector("#cloak-close").addEventListener("click", closePanel);
  }

  // ---- keys -----------------------------------------------------------------

  function matches(combo, event) {
    if (combo.esc) return false;
    return (
      Boolean(combo.ctrl) === event.ctrlKey &&
      Boolean(combo.alt) === event.altKey &&
      Boolean(combo.shift) === event.shiftKey &&
      event.key.toLowerCase() === combo.key
    );
  }

  window.addEventListener(
    "keydown",
    (event) => {
      if (matches(SETTINGS_COMBO, event)) {
        // The combo also has to work while a game sheet is modal, when the page is inert.
        event.preventDefault();
        return openPanel();
      }
      const combo = PANIC_KEYS[settings.panic] ?? PANIC_KEYS[DEFAULTS.panic];
      if (combo.esc) {
        if (event.key !== "Escape") return;
        const now = Date.now();
        if (now - lastEscape < 500) {
          lastEscape = 0;
          event.preventDefault();
          if (panicPage?.open) hidePanic();
          else showPanic();
        } else {
          lastEscape = now;
        }
        return;
      }
      if (!matches(combo, event)) return;
      // The engine uses the same modifier keys for its own shortcuts; this is the one
      // thing in the page that must win.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (panicPage?.open) hidePanic();
      else showPanic();
    },
    true,
  );

  // A cloak chosen in another tab of this origin arrives here too.
  window.addEventListener("storage", (event) => {
    if (event.key !== STORE) return;
    settings = read();
    if (disguise()) apply();
    else restore();
  });

  apply();
})();
