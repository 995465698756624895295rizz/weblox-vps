// Tab cloak and panic key, with the settings screen the launcher's account menu opens.
//
// Why this is a separate file instead of part of host.js: the launcher is upstream's
// code, edited only through exact-string anchors, so a self-contained script that the
// build copies and index.html loads first cannot be broken by a fork update. It also
// runs on both the launcher page and the engine page, because both are index.html.
//
// Ctrl+Alt+C opens the screen from anywhere; the account menu has a row for it on the
// launcher, because a hotkey nobody was told about is not a user interface. The screen
// previews the tab, applies a choice as it is made, and keeps it while it is on.
//
// Both the screen and the panic page are real modal <dialog>s. The game sheet is itself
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

  const ROBLOX_ICON =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Cg transform='rotate(-9 16 16)'%3E%3Crect x='3' y='3' width='26' height='26' rx='6' fill='%23e2231a'/%3E%3Crect x='11' y='11' width='10' height='10' rx='2' fill='%23fff'/%3E%3C/g%3E%3C/svg%3E";
  const DOC_ICON =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%234285f4'/%3E%3Crect x='9' y='6' width='14' height='20' rx='2' fill='%23fff'/%3E%3Cg fill='%234285f4'%3E%3Crect x='12' y='11' width='8' height='1.6' rx='.8'/%3E%3Crect x='12' y='15' width='8' height='1.6' rx='.8'/%3E%3Crect x='12' y='19' width='5' height='1.6' rx='.8'/%3E%3C/g%3E%3C/svg%3E";
  const CLASS_ICON =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%230f9d58'/%3E%3Crect x='8' y='8' width='16' height='16' rx='2' fill='%23fff'/%3E%3Cg fill='%230f9d58'%3E%3Crect x='11' y='12' width='10' height='1.6' rx='.8'/%3E%3Crect x='11' y='16' width='10' height='1.6' rx='.8'/%3E%3Crect x='11' y='20' width='6' height='1.6' rx='.8'/%3E%3C/g%3E%3C/svg%3E";
  const DRIVE_ICON =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%23fbbc04'/%3E%3Cpath d='M12 7h8l8 14h-8z' fill='%23fff' opacity='.92'/%3E%3Cpath d='M12 7 4 21l4 7 8-14z' fill='%23fff' opacity='.72'/%3E%3Cpath d='M8 28h16l4-7H12z' fill='%23fff' opacity='.55'/%3E%3C/svg%3E";

  const PRESETS = {
    none: { label: "Off", note: "", title: "", icon: "" },
    classes: { label: "Classes", note: "Classes", title: "Classes", icon: CLASS_ICON },
    docs: { label: "Google Docs", note: "Untitled document - Google Docs", title: "Untitled document - Google Docs", icon: DOC_ICON },
    drive: { label: "Google Drive", note: "My Drive - Google Drive", title: "My Drive - Google Drive", icon: DRIVE_ICON },
    study: { label: "Study guide", note: "Study Guide - Chapter 4", title: "Study Guide - Chapter 4", icon: DOC_ICON },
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
    dialog#cloak-ui { width: min(720px, calc(100vw - 24px)); max-width: none; max-height: min(92vh, 780px);
      margin: auto; padding: 0; border: 0; border-radius: 18px; overflow: hidden; color: #14151a; background: #fff;
      box-shadow: 0 24px 64px rgba(8, 12, 20, 0.3); font: 14px/1.5 "Builder Sans", "Segoe UI", Roboto, Arial, sans-serif; }
    dialog#cloak-ui::backdrop { background: rgba(10, 12, 16, 0.44); }
    dialog#cloak-ui[open] { animation: cloak-in 0.16s ease-out both; }
    @keyframes cloak-in { from { opacity: 0; transform: translateY(6px) scale(0.99); } }
    @media (prefers-reduced-motion: reduce) { dialog#cloak-ui[open] { animation: none; } }
    dialog#cloak-ui .ck-shell { display: flex; flex-direction: column; max-height: inherit; }
    dialog#cloak-ui .ck-head { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-start; padding: 18px 20px 15px; }
    dialog#cloak-ui .ck-badge { display: grid; place-items: center; width: 42px; height: 42px; flex: none;
      border-radius: 13px; background: var(--ck-soft); color: var(--ck-accent); font-size: 17px; }
    dialog#cloak-ui .ck-head-text { flex: 1 1 220px; min-width: 0; }
    dialog#cloak-ui h1 { margin: 0 0 2px; font-size: 19px; font-weight: 750; letter-spacing: -0.2px; }
    dialog#cloak-ui .ck-head-text p { margin: 0; color: #68707d; font-size: 12.5px; }
    dialog#cloak-ui .ck-head-text kbd { padding: 1px 4px; }
    dialog#cloak-ui .ck-x { display: grid; place-items: center; width: 32px; height: 32px; flex: none;
      border: 0; border-radius: 50%; background: #f2f3f5; color: #3d4148; font: inherit; font-size: 13px; cursor: pointer; }
    dialog#cloak-ui .ck-x:hover { background: #e6e7ea; }
    dialog#cloak-ui .ck-body { display: grid; gap: 20px; padding: 2px 20px 6px; overflow: auto; }
    dialog#cloak-ui h2 { margin: 0 0 9px; font-size: 12px; font-weight: 750; letter-spacing: 0.06em;
      text-transform: uppercase; color: #68707d; }
    dialog#cloak-ui .ck-section-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
    dialog#cloak-ui .ck-state { padding: 2px 9px; border-radius: 999px; background: #f2f3f5; color: #5b6270;
      font-size: 11px; font-weight: 700; }
    dialog#cloak-ui .ck-state.on { background: var(--ck-soft); color: var(--ck-accent); }
    dialog#cloak-ui .ck-chip { display: flex; align-items: center; gap: 7px; max-width: 250px; flex: 0 1 auto;
      margin-left: auto; padding: 7px 10px; border: 1px solid #e6e8eb; border-radius: 9px; background: #f5f6f8;
      color: #3c4043; font-size: 12px; }
    dialog#cloak-ui .ck-chip img { width: 14px; height: 14px; flex: none; border-radius: 2px; }
    dialog#cloak-ui .ck-chip span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    dialog#cloak-ui .ck-tiles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    dialog#cloak-ui .ck-keys { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    dialog#cloak-ui .ck-tile { position: relative; display: grid; grid-template-columns: auto minmax(0, 1fr) auto;
      gap: 10px; align-items: center; padding: 9px 11px; border: 1px solid #e3e5e9; border-radius: 12px;
      background: #fff; cursor: pointer; transition: background-color 0.14s ease, border-color 0.14s ease; }
    dialog#cloak-ui .ck-tile:hover { background: #f7f8fa; }
    dialog#cloak-ui .ck-tile > input { position: absolute; width: 1px; height: 1px; opacity: 0; }
    dialog#cloak-ui .ck-tile:has(input:checked) { border-color: var(--ck-accent); background: var(--ck-soft);
      box-shadow: inset 0 0 0 1px var(--ck-accent); }
    dialog#cloak-ui .ck-tile:has(input:focus-visible) { outline: 2px solid var(--ck-accent); outline-offset: 2px; }
    dialog#cloak-ui .ck-swatch { display: grid; place-items: center; width: 30px; height: 30px; flex: none;
      border-radius: 9px; background: #f1f3f4; color: #5b6270; font-size: 12px; }
    dialog#cloak-ui .ck-swatch img { width: 17px; height: 17px; border-radius: 2px; }
    dialog#cloak-ui .ck-tile:has(input:checked) .ck-swatch { background: #fff; }
    dialog#cloak-ui .ck-text { min-width: 0; display: grid; }
    dialog#cloak-ui .ck-text b { font-size: 13px; font-weight: 650; }
    dialog#cloak-ui .ck-text small { color: #68707d; font-size: 11px; overflow: hidden; white-space: nowrap;
      text-overflow: ellipsis; }
    dialog#cloak-ui .ck-check { color: var(--ck-accent); font-size: 12px; opacity: 0; }
    dialog#cloak-ui .ck-tile:has(input:checked) .ck-check { opacity: 1; }
    dialog#cloak-ui .ck-tile-custom { grid-column: 1 / -1; align-items: start; }
    dialog#cloak-ui .ck-tile-custom input[type="text"] { margin-top: 5px; width: 100%; padding: 6px 9px;
      border: 1px solid #dadce0; border-radius: 8px; background: #fff; color: inherit; font: inherit; font-size: 13px; }
    dialog#cloak-ui .ck-tile-custom input[type="text"]:focus { outline: 2px solid var(--ck-accent); outline-offset: 1px; }
    dialog#cloak-ui .ck-keys .ck-tile { padding: 8px 11px; }
    dialog#cloak-ui .ck-keys .ck-text b { font-weight: 600; font-size: 12.5px; }
    dialog#cloak-ui .ck-after { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
    dialog#cloak-ui .ck-try { display: inline-flex; align-items: center; gap: 7px; padding: 7px 12px; border: 1px solid #e1e3e8;
      border-radius: 999px; background: #fff; color: inherit; font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
    dialog#cloak-ui .ck-try:hover { background: #f2f3f5; }
    dialog#cloak-ui .ck-try-note { color: #68707d; font-size: 11.5px; }
    dialog#cloak-ui .ck-foot { display: flex; align-items: center; gap: 14px; padding: 13px 20px 15px;
      border-top: 1px solid #eef0f3; background: #fbfbfc; }
    dialog#cloak-ui .ck-foot p { margin: 0; color: #68707d; font-size: 11.5px; line-height: 1.45; }
    dialog#cloak-ui .ck-done { margin-left: auto; flex: none; padding: 9px 20px; border: 0; border-radius: 10px;
      background: var(--ck-accent); color: #fff; font: inherit; font-weight: 650; cursor: pointer; }
    dialog#cloak-ui .ck-done:hover { filter: brightness(0.94); }
    dialog#cloak-ui kbd { padding: 1px 5px; border: 1px solid #dadce0; border-bottom-width: 2px; border-radius: 4px;
      background: #f8f9fa; font: 11px ui-monospace, monospace; color: #3c4043; }
    .cloak-entry-key { margin-left: auto; color: #68707d; font-size: 11px; font-weight: 600; }
    @media (max-width: 680px) {
      dialog#cloak-ui .ck-tiles, dialog#cloak-ui .ck-keys { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    @media (max-width: 620px) {
      dialog#cloak-ui .ck-chip { order: 4; flex-basis: 100%; max-width: none; margin-left: 0; }
    }
    @media (max-width: 430px) {
      dialog#cloak-ui .ck-tiles, dialog#cloak-ui .ck-keys { grid-template-columns: 1fr; }
      dialog#cloak-ui .ck-foot { flex-wrap: wrap; }
    }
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
    dialog#cloak-panic li { margin: 0 0 6px 20px; }`;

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

  // Anything stored is taken only if the screen can show it: an id from an older build, or a
  // hand-edited string, falls back to the default instead of leaving storage disagreeing with
  // the checked tile.
  const read = () => {
    try {
      const stored = JSON.parse(localStorage.getItem(STORE) || "{}");
      const source = stored && typeof stored === "object" ? stored : {};
      return {
        preset: PRESETS[source.preset] ? source.preset : DEFAULTS.preset,
        panic: PANIC_KEYS[source.panic] ? source.panic : DEFAULTS.panic,
        customTitle: typeof source.customTitle === "string" ? source.customTitle : "",
      };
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
  // Persist the normalized copy so storage never keeps an id the screen cannot show.
  write(settings);
  let icon = document.querySelector('link[rel~="icon"]');
  const originalIcon = icon ? icon.getAttribute("href") : null;
  // Read once, never overwritten: nothing in the launcher or the engine renames the tab
  // today, so this is what "off" has to put back. Updating it from the live title made a
  // preset switch look like the page renaming itself, and off restored the old disguise.
  const appTitle = document.title;
  let panicPage = null;
  let ui = null;
  let closeUi = null;
  let returnFocus = null;
  let lastEscape = 0;

  function ensureStyle() {
    if (document.getElementById("cloak-style")) return;
    const style = document.createElement("style");
    style.id = "cloak-style";
    style.textContent = STYLE;
    document.head.append(style);
  }

  // ---- tab disguise ---------------------------------------------------------

  function presetOf(id) {
    return PRESETS[id] ?? PRESETS.none;
  }

  function disguise() {
    // The field keeps what was typed, trailing space and all; only the title that reaches the
    // tab is trimmed.
    const title = settings.customTitle.trim();
    if (title) return { title, icon: presetOf(settings.preset).icon || DOC_ICON };
    const preset = presetOf(settings.preset);
    return preset.title ? { title: preset.title, icon: preset.icon } : null;
  }

  // What the tab reads as, including the page's own title for "off", so the preview can show
  // every choice without applying one.
  function reading() {
    return disguise() ?? { title: appTitle || "Roblox", icon: originalIcon || ROBLOX_ICON };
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
    const wanted = disguise();
    if (!wanted) return;
    if (document.title !== wanted.title) document.title = wanted.title;
    applyIcon(wanted.icon);
  }

  function restore() {
    if (appTitle && document.title !== appTitle) document.title = appTitle;
    if (icon && originalIcon) icon.setAttribute("href", originalIcon);
  }

  // One call after any change: the tab follows the screen, and the choice is kept.
  function commit() {
    write(settings);
    if (disguise()) apply();
    else restore();
    paint();
  }

  // ---- the settings screen --------------------------------------------------

  // One tile for all three groups: presets and panic keys differ only in name and icon, and
  // the custom tile is this plus a field. The checked state is derived in paint(), so every
  // tile is written the same way and cannot drift from it.
  function radioTile({ group, id, name, note = "", swatch, checked = false, extra = "" }) {
    return `
      <label class="ck-tile${extra ? " ck-tile-custom" : ""}">
        <input type="radio" name="${group}" value="${id}"${checked ? " checked" : ""}>
        <span class="ck-swatch">${swatch}</span>
        <span class="ck-text"><b>${name}</b>${note ? `<small title="${note}">${note}</small>` : ""}${extra}</span>
        <i class="fa-solid fa-check ck-check" aria-hidden="true"></i>
      </label>`;
  }

  function buildUi() {
    const dialog = document.createElement("dialog");
    dialog.id = "cloak-ui";
    dialog.setAttribute("aria-labelledby", "ck-title");
    const presetSwatch = (id) => (PRESETS[id]?.icon ? `<img src="${PRESETS[id].icon}" alt="">` : `<img src="${ROBLOX_ICON}" alt="">`);
    dialog.innerHTML = `
      <div class="ck-shell">
        <header class="ck-head">
          <span class="ck-badge" aria-hidden="true"><i class="fa-solid fa-mask"></i></span>
          <div class="ck-head-text">
            <h1 id="ck-title">Tab cloak</h1>
            <p>Choose what this tab reads as. <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>C</kbd> opens this anywhere.</p>
          </div>
          <div class="ck-chip" aria-hidden="true"><img id="ck-tab-icon" alt=""><span id="ck-tab-title"></span></div>
          <button type="button" class="ck-x" aria-label="Close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        </header>
        <div class="ck-body">
          <section>
            <div class="ck-section-head">
              <h2>Disguise</h2>
              <span class="ck-state" id="ck-state" role="status"></span>
            </div>
            <div class="ck-tiles" role="radiogroup" aria-label="Disguise">
              ${Object.entries(PRESETS)
                .map(([id, preset]) =>
                  radioTile({
                    group: "ck-preset",
                    id,
                    name: preset.label,
                    // "Off" restores whatever the page's own title is, so say it rather than
                    // describing it: the fork's title is not a Roblox one.
                    note: id === "none" ? appTitle || preset.note : preset.note,
                    swatch: presetSwatch(id),
                    checked: id === "none",
                  }),
                )
                .join("")}
              ${radioTile({
                group: "ck-preset",
                id: "custom",
                name: "Custom title",
                swatch: '<i class="fa-solid fa-pen" aria-hidden="true"></i>',
                extra:
                  '<input id="ck-custom" type="text" maxlength="64" placeholder="Type the title to show" autocomplete="off" spellcheck="false" aria-label="Custom tab title">',
              })}
            </div>
          </section>
          <section>
            <h2>Panic key</h2>
            <div class="ck-tiles ck-keys" role="radiogroup" aria-label="Panic key">
              ${Object.entries(PANIC_KEYS)
                .map(([id, key]) => radioTile({ group: "ck-panic", id, name: key.label, swatch: '<i class="fa-solid fa-keyboard" aria-hidden="true"></i>' }))
                .join("")}
            </div>
            <div class="ck-after">
              <button type="button" class="ck-try"><i class="fa-solid fa-eye-slash" aria-hidden="true"></i>Show the panic screen</button>
              <span class="ck-try-note">The same key brings the page back.</span>
            </div>
          </section>
        </div>
        <footer class="ck-foot">
          <p>Applies as you pick. Only the tab's title and icon change, never the page or the address bar.</p>
          <button type="button" class="ck-done">Done</button>
        </footer>
      </div>`;
    return dialog;
  }

  function paint() {
    if (!ui) return;
    const wanted = reading();
    const tabTitle = ui.querySelector("#ck-tab-title");
    const tabIcon = ui.querySelector("#ck-tab-icon");
    if (tabTitle.textContent !== wanted.title) tabTitle.textContent = wanted.title;
    tabIcon.src = wanted.icon || ROBLOX_ICON;
    const state = ui.querySelector("#ck-state");
    const on = Boolean(disguise());
    state.textContent = on ? "Disguised" : "Off";
    state.setAttribute("aria-label", on ? "Tab cloak on" : "Tab cloak off");
    state.classList.toggle("on", on);
    const chosen = settings.customTitle.trim() ? "custom" : PRESETS[settings.preset] && settings.preset !== "none" ? settings.preset : "none";
    for (const radio of ui.querySelectorAll('input[name="ck-preset"]')) radio.checked = radio.value === chosen;
    const custom = ui.querySelector("#ck-custom");
    // Never rewrite the field while it has focus: the stored title is trimmed, so writing it
    // back would eat the space between two words as it is typed and move the caret to the end.
    if (document.activeElement !== custom && custom.value !== settings.customTitle) custom.value = settings.customTitle;
    const panic = ui.querySelector(`input[name="ck-panic"][value="${settings.panic}"]`);
    if (panic && !panic.checked) panic.checked = true;
    if (!panic) {
      const first = ui.querySelector('input[name="ck-panic"]');
      if (first) first.checked = true;
    }
  }

  function openUi() {
    if (ui) return;
    ensureStyle();
    returnFocus = document.activeElement;
    const home = document.querySelector(".home");
    const styles = home ? getComputedStyle(home) : null;
    const accent = styles?.getPropertyValue("--accent").trim() || "#00a2ff";
    const soft = styles?.getPropertyValue("--accent-soft").trim() || "#e6f5ff";
    ui = buildUi();
    ui.style.setProperty("--ck-accent", accent);
    ui.style.setProperty("--ck-soft", soft);
    document.body.append(ui);
    ui.showModal();
    paint();

    const self = ui;
    const close = () => {
      if (ui !== self) return;
      ui = null;
      closeUi = null;
      // The Escape that closed this must not count as the first tap of a double-Esc panic.
      lastEscape = 0;
      if (self.open) self.close();
      self.remove();
      // The entry that opened this is inside a menu that is now hidden, so focus comes back
      // to the button that owns the menu rather than to the top of the page.
      const target = returnFocus?.isConnected && returnFocus.offsetParent !== null ? returnFocus : document.querySelector(".account-button");
      if (target && typeof target.focus === "function") target.focus();
    };
    closeUi = close;
    self.addEventListener("cancel", (event) => {
      event.preventDefault();
      close();
    });
    self.addEventListener("click", (event) => {
      if (ui !== self) return;
      // A click on the backdrop lands on the dialog itself, outside its box.
      const box = self.getBoundingClientRect();
      const outside =
        event.target === self &&
        (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom);
      if (outside) close();
    });
    self.querySelector(".ck-x").addEventListener("click", close);
    self.querySelector(".ck-done").addEventListener("click", close);
    self.querySelector(".ck-try").addEventListener("click", () => showPanic());
    for (const radio of self.querySelectorAll('input[name="ck-preset"]')) {
      radio.addEventListener("change", () => {
        if (radio.value === "custom") {
          // Nothing to apply until there is a title; repaint now so the tile does not sit
          // checked while the tab still shows the previous choice.
          if (!settings.customTitle.trim()) paint();
          self.querySelector("#ck-custom").focus();
          return;
        }
        settings = { ...settings, preset: radio.value, customTitle: "" };
        commit();
      });
    }
    self.querySelector("#ck-custom").addEventListener("input", (event) => {
      settings = { ...settings, customTitle: event.target.value };
      commit();
    });
    for (const radio of self.querySelectorAll('input[name="ck-panic"]')) {
      radio.addEventListener("change", () => {
        settings = { ...settings, panic: radio.value };
        commit();
      });
    }
    // The checked tile is the obvious place to start; focusing a tile also shows the
    // accent ring, which tells a keyboard user the group takes arrow keys.
    const checked = self.querySelector('input[name="ck-preset"]:checked');
    if (checked) checked.focus({ preventScroll: true });
  }

  // ---- the launcher's account menu ------------------------------------------

  // The hotkey alone is not a user interface, so the account menu gets a row that opens
  // the same screen. host.js builds that menu after the feed arrives, hence the observer.
  function mountEntry() {
    const menu = document.querySelector(".account-menu");
    if (!menu || menu.querySelector(".cloak-entry")) return;
    const entry = document.createElement("button");
    entry.type = "button";
    entry.className = "account-menu-action cloak-entry";
    entry.innerHTML = '<i class="fa-solid fa-mask" aria-hidden="true"></i>Tab cloak<span class="cloak-entry-key">Ctrl+Alt+C</span>';
    entry.addEventListener("click", () => {
      menu.hidden = true;
      const account = document.querySelector(".account-button");
      if (account) account.setAttribute("aria-expanded", "false");
      openUi();
    });
    // The cloak and the theme both describe this browser, not the account, so they get their
    // own heading inside the menu the launcher already has.
    const group = document.createElement("p");
    group.className = "account-menu-title cloak-group";
    group.textContent = "This browser";
    const theme = menu.querySelector(".theme-picker");
    menu.insertBefore(group, theme || null);
    menu.insertBefore(entry, theme || null);
  }

  // ---- dialogs --------------------------------------------------------------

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
        if (closeUi) closeUi();
        else openUi();
        return;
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
    paint();
  });

  apply();
  new MutationObserver(mountEntry).observe(document.body, { childList: true });
  mountEntry();
})();
