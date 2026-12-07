const STORAGE_KEY = "feedsieve-theme";
const CHROME_KEY = "uiTheme";
const VALID = new Set(["system", "light", "dark"]);
const media = window.matchMedia?.("(prefers-color-scheme: dark)");

function normalize(value) {
  return VALID.has(value) ? value : "system";
}

function resolve(mode) {
  if (mode === "light" || mode === "dark") return mode;
  return media?.matches ? "dark" : "light";
}

export function getThemeMode() {
  try { return normalize(localStorage.getItem(STORAGE_KEY)); }
  catch { return "system"; }
}

function apply(mode) {
  const normalized = normalize(mode);
  const resolved = resolve(normalized);
  document.documentElement.dataset.themeMode = normalized;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
  window.dispatchEvent(new CustomEvent("feedsieve-theme-change", { detail: { mode: normalized, resolved } }));
  return { mode: normalized, resolved };
}

export function setThemeMode(mode) {
  const normalized = normalize(mode);
  try { localStorage.setItem(STORAGE_KEY, normalized); } catch {}
  try { chrome?.storage?.local?.set({ [CHROME_KEY]: normalized }).catch?.(() => {}); } catch {}
  return apply(normalized);
}

export function cycleThemeMode() {
  const current = getThemeMode();
  const next = current === "light" ? "dark" : current === "dark" ? "system" : "light";
  return setThemeMode(next);
}

export function initTheme() {
  apply(getThemeMode());
  try {
    chrome?.storage?.local?.get(CHROME_KEY).then?.(stored => {
      const saved = stored?.[CHROME_KEY];
      if (VALID.has(saved) && saved !== getThemeMode()) {
        try { localStorage.setItem(STORAGE_KEY, saved); } catch {}
        apply(saved);
      }
    }).catch?.(() => {});
    chrome?.storage?.onChanged?.addListener?.((changes, area) => {
      if (area === "local" && changes[CHROME_KEY]?.newValue) {
        const next = normalize(changes[CHROME_KEY].newValue);
        try { localStorage.setItem(STORAGE_KEY, next); } catch {}
        apply(next);
      }
    });
  } catch {}
  media?.addEventListener?.("change", () => {
    if (getThemeMode() === "system") apply("system");
  });
}
