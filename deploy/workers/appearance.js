// Appearance: light, dark, or follow the machine.
//
// This is its own file, loaded in the head before host.css, because the attribute has to be
// on <html> before the stylesheet paints: a dark setting that is applied after the launcher
// draws shows a white flash on every load. It is also the only place that reads the setting;
// the picker lives in host.js's account menu and is wired here, so host.js needs no code for
// it and a fork update cannot lose the logic, only the row (which the build checks for).
//
// The engine page is dark by design and is left alone: this themes the launcher, whose
// surfaces host.css paints light.
(() => {
  const STORE = "blox.appearance";
  const MODES = ["light", "dark", "system"];
  const DEFAULT = "light";
  const media = window.matchMedia("(prefers-color-scheme: dark)");

  function read() {
    try {
      const stored = localStorage.getItem(STORE);
      return MODES.includes(stored) ? stored : DEFAULT;
    } catch {
      return DEFAULT;
    }
  }

  let mode = read();
  // Persist the normalized value, so storage never keeps a mode the picker cannot show.
  try {
    if (localStorage.getItem(STORE) !== mode) localStorage.setItem(STORE, mode);
  } catch {}

  // What the page actually paints: "system" is resolved once, here, and again whenever the
  // machine changes its mind.
  function resolved() {
    return mode === "system" ? (media.matches ? "dark" : "light") : mode;
  }

  function apply() {
    const value = resolved();
    const root = document.documentElement;
    if (root.dataset.appearance !== value) root.dataset.appearance = value;
    root.style.colorScheme = value;
    const select = document.getElementById("appearance-select");
    if (select && select.value !== mode) select.value = mode;
  }

  function set(next) {
    if (!MODES.includes(next)) return;
    mode = next;
    try {
      localStorage.setItem(STORE, next);
    } catch {}
    apply();
  }

  // For a page without the menu, and for testing: window.__bloxSetAppearance("dark").
  window.__bloxSetAppearance = set;

  media.addEventListener("change", () => {
    if (mode === "system") apply();
  });

  function wire() {
    const select = document.getElementById("appearance-select");
    if (!select || select.dataset.appearanceWired) return;
    select.dataset.appearanceWired = "1";
    select.value = mode;
    select.addEventListener("change", () => set(select.value));
  }

  function start() {
    wire();
    // The launcher is added to <body> once the feed request answers.
    new MutationObserver(wire).observe(document.body, { childList: true });
  }

  apply();
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();

  // Another tab changing the setting applies here too.
  window.addEventListener("storage", (event) => {
    if (event.key !== STORE) return;
    mode = read();
    apply();
  });
})();
