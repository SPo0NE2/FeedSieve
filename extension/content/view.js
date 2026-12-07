import { bindAsyncAction } from "../platform/actions.js";

export function createView() {
  const host = document.createElement("div");
  host.id = "feedsieve-host";
  const shadow = host.attachShadow({ mode: "open" });

  const media = window.matchMedia?.("(prefers-color-scheme: dark)");
  let themeMode = "system";
  const applyTheme = mode => {
    themeMode = ["light", "dark", "system"].includes(mode) ? mode : "system";
    const resolved = themeMode === "system" ? (media?.matches ? "dark" : "light") : themeMode;
    host.dataset.theme = resolved;
  };
  applyTheme("system");
  try {
    chrome?.storage?.local?.get("uiTheme").then?.(stored => {
      if (stored?.uiTheme) applyTheme(stored.uiTheme);
    }).catch?.(() => {});
    chrome?.storage?.onChanged?.addListener?.((changes, area) => {
      if (area === "local" && changes.uiTheme?.newValue) applyTheme(changes.uiTheme.newValue);
    });
  } catch {}
  media?.addEventListener?.("change", () => { if (themeMode === "system") applyTheme("system"); });

  shadow.innerHTML = `
    <style>
      :host {
        all: initial;
        --bg: #f5f7f8;
        --surface: #ffffff;
        --surface-hover: #f8fafb;
        --surface-inset: #f1f5f7;
        --surface-glass: rgba(255, 255, 255, 0.88);
        --text: #0f172a;
        --text-secondary: #334155;
        --muted: #64748b;
        --border: rgba(15, 23, 42, 0.09);
        --border-strong: rgba(15, 23, 42, 0.16);
        --primary: #0d7a6b;
        --primary-hover: #0a6357;
        --primary-soft: rgba(13, 122, 107, 0.10);
        --primary-border: rgba(13, 122, 107, 0.28);
        --danger: #dc2626;
        --danger-bg: #fef2f2;
        --danger-border: #fecaca;
        --backdrop: rgba(15, 23, 42, 0.44);
        --shadow-sm: 0 2px 10px -2px rgba(15, 23, 42, 0.08);
        --shadow-lg: 0 24px 64px -12px rgba(15, 23, 42, 0.26);
        --select-arrow: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='15' height='15' viewBox='0 0 24 24' fill='none' stroke='%2364748b' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
        color-scheme: light;
        font: 13.5px/1.55 "PingFang SC", "Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif;
        color: var(--text);
        -webkit-font-smoothing: antialiased;
      }
      :host([data-theme="dark"]) {
        --bg: #0e1218;
        --surface: #161c26;
        --surface-hover: #1e2736;
        --surface-inset: #11161f;
        --surface-glass: rgba(22, 28, 38, 0.90);
        --text: #f1f5f9;
        --text-secondary: #cbd5e1;
        --muted: #94a3b8;
        --border: rgba(255, 255, 255, 0.09);
        --border-strong: rgba(255, 255, 255, 0.17);
        --primary: #14b8a6;
        --primary-hover: #2dd4bf;
        --primary-soft: rgba(20, 184, 166, 0.14);
        --primary-border: rgba(45, 212, 191, 0.34);
        --danger: #fb7185;
        --danger-bg: rgba(244, 63, 94, 0.14);
        --danger-border: rgba(251, 113, 133, 0.30);
        --backdrop: rgba(3, 6, 12, 0.68);
        --shadow-sm: 0 4px 16px rgba(0, 0, 0, 0.34);
        --shadow-lg: 0 28px 80px rgba(0, 0, 0, 0.65);
        --select-arrow: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='15' height='15' viewBox='0 0 24 24' fill='none' stroke='%2394a3b8' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
        color-scheme: dark;
      }
      * { box-sizing: border-box; }
      button, input, select, textarea { font: inherit; color: inherit; }
      button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        cursor: pointer;
        border: 1px solid var(--border-strong);
        background: var(--surface);
        color: var(--text);
        border-radius: 10px;
        padding: 8px 13px;
        min-height: 36px;
        font-size: 13px;
        font-weight: 550;
        line-height: 1.3;
        text-align: left;
        transition: background 0.15s ease, border-color 0.15s ease, transform 0.12s ease, box-shadow 0.15s ease;
      }
      button:hover:not(:disabled) {
        background: var(--surface-hover);
        border-color: var(--primary-border);
      }
      button:active:not(:disabled) { transform: scale(0.99); }
      button:disabled { opacity: 0.45; cursor: not-allowed; }
      button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible {
        outline: 2px solid var(--primary);
        outline-offset: 2px;
      }
      .primary {
        background: var(--primary);
        color: #ffffff;
        border-color: transparent;
        box-shadow: 0 1px 2px rgba(13, 122, 107, 0.28);
      }
      :host([data-theme="dark"]) .primary { color: #04201c; font-weight: 650; }
      .primary:hover:not(:disabled) {
        background: var(--primary-hover);
        border-color: transparent;
      }
      #launcher {
        position: fixed;
        right: 22px;
        bottom: 24px;
        z-index: 2147483600;
        border: 1px solid var(--border-strong);
        border-radius: 999px;
        padding: 9px 16px;
        min-height: 38px;
        background: var(--surface-glass);
        backdrop-filter: blur(16px);
        -webkit-backdrop-filter: blur(16px);
        color: var(--text);
        box-shadow: 0 8px 28px -4px rgba(15, 23, 42, 0.18), 0 1px 3px rgba(15, 23, 42, 0.08);
        font-size: 13px;
        font-weight: 650;
        font-variant-numeric: tabular-nums;
      }
      #launcher:hover {
        border-color: var(--primary-border);
        transform: translateY(-1px);
        box-shadow: 0 12px 32px -4px rgba(13, 122, 107, 0.24);
      }
      [hidden] { display: none !important; }
      @keyframes fsDialogIn {
        from { opacity: 0; transform: translateY(8px) scale(0.985); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      dialog {
        width: min(600px, calc(100vw - 28px));
        max-height: 86vh;
        overflow-y: auto;
        padding: 0;
        border: 1px solid var(--border-strong);
        border-radius: 18px;
        box-shadow: var(--shadow-lg);
        background: var(--bg);
        color: var(--text);
        font: 13.5px/1.55 "PingFang SC", "Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif;
      }
      dialog[open] { animation: fsDialogIn 0.16s cubic-bezier(0.22, 1, 0.36, 1); }
      dialog::backdrop {
        background: var(--backdrop);
        backdrop-filter: blur(5px);
      }
      header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 16px 22px;
        border-bottom: 1px solid var(--border);
        position: sticky;
        top: 0;
        z-index: 2;
        background: var(--surface-glass);
        backdrop-filter: blur(14px);
      }
      h2 { margin: 0; font-size: 17px; font-weight: 700; letter-spacing: -0.015em; }
      #close {
        border-color: transparent;
        background: transparent;
        color: var(--muted);
        padding: 6px 10px;
        min-height: 32px;
      }
      #close:hover { background: var(--surface-inset); color: var(--text); border-color: transparent; }
      #body { padding: 18px 22px 22px; overflow-wrap: anywhere; }
      p { margin: 0 0 12px; }
      .muted { color: var(--muted); }
      .small { font-size: 12px; }
      .stack { display: grid; gap: 9px; }
      .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
      .action-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
        margin-bottom: 14px;
      }
      .action-grid button {
        justify-content: flex-start;
        padding: 10px 13px;
        min-height: 42px;
        white-space: normal;
        line-height: 1.35;
      }
      .section-label {
        font-size: 11.5px;
        font-weight: 650;
        color: var(--muted);
        letter-spacing: 0.04em;
        margin: 12px 0 8px;
      }
      .card {
        padding: 14px 16px;
        border: 1px solid var(--border);
        border-radius: 13px;
        background: var(--surface);
        box-shadow: var(--shadow-sm);
        margin-bottom: 12px;
      }
      .context-card {
        padding: 13px 15px;
        border: 1px solid var(--primary-border);
        border-left: 3.5px solid var(--primary);
        border-radius: 12px;
        background: var(--surface);
        margin-bottom: 14px;
      }
      .context-card strong {
        display: block;
        font-size: 14px;
        font-weight: 650;
        line-height: 1.45;
      }
      .context-meta {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        margin-top: 7px;
      }
      .pill {
        display: inline-flex;
        align-items: center;
        padding: 2px 8px;
        border-radius: 999px;
        background: var(--primary-soft);
        border: 1px solid var(--primary-border);
        color: var(--primary);
        font-size: 11.5px;
        font-weight: 600;
      }
      .pill.neutral {
        background: var(--surface-inset);
        border-color: var(--border);
        color: var(--muted);
      }
      input, select, textarea {
        display: block;
        width: 100%;
        margin: 5px 0 10px;
        padding: 9px 12px;
        min-height: 38px;
        border: 1px solid var(--border-strong);
        border-radius: 10px;
        background: var(--surface);
        color: var(--text);
        font-size: 13px;
      }
      input:focus, select:focus, textarea:focus {
        border-color: var(--primary);
        box-shadow: 0 0 0 3px var(--primary-soft);
        outline: none;
      }
      select {
        appearance: none;
        padding-right: 32px;
        background-image: var(--select-arrow);
        background-repeat: no-repeat;
        background-position: right 10px center;
      }
      select option { background: var(--surface); color: var(--text); }
      label { display: block; font-size: 12.5px; font-weight: 650; color: var(--text-secondary); }
      #feedsieve-action-error {
        color: var(--danger);
        background: var(--danger-bg);
        border-color: var(--danger-border);
        font-weight: 550;
      }
      #toast {
        position: fixed;
        bottom: 76px;
        right: 22px;
        z-index: 2147483646;
        max-width: min(430px, calc(100vw - 28px));
        padding: 11px 15px;
        background: #0f172a;
        color: #f8fafc;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 13px;
        box-shadow: var(--shadow-lg);
        display: flex;
        gap: 12px;
        align-items: center;
        font-size: 13px;
      }
      #toast button {
        flex-shrink: 0;
        padding: 4px 11px;
        min-height: 30px;
        font-size: 12px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.16);
        border-color: rgba(255, 255, 255, 0.24);
        color: #ffffff;
      }
      #toast button:hover { background: rgba(255, 255, 255, 0.28); }
      details summary { cursor: pointer; font-weight: 650; margin-bottom: 8px; }
      #feedsieve-selection-bar {
        position: fixed;
        bottom: 22px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 2147483601;
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
        max-width: calc(100vw - 28px);
        width: max-content;
        padding: 10px 14px;
        border: 1px solid var(--primary-border);
        border-radius: 15px;
        background: var(--surface-glass);
        backdrop-filter: blur(18px);
        -webkit-backdrop-filter: blur(18px);
        box-shadow: var(--shadow-lg);
      }
      #feedsieve-selection-bar strong {
        min-width: 155px;
        font-size: 13px;
        color: var(--primary);
        font-variant-numeric: tabular-nums;
      }
      #feedsieve-selection-bar button { min-height: 33px; padding: 6px 12px; font-size: 12.5px; }
      @media (max-width: 680px) {
        .action-grid { grid-template-columns: 1fr; }
        #feedsieve-selection-bar { width: calc(100vw - 28px); bottom: 14px; }
        #feedsieve-selection-bar strong { flex-basis: 100%; }
        :host([data-selecting]) #launcher { bottom: 155px; right: 14px; }
      }
      @media (prefers-reduced-motion: reduce) {
        * { transition: none !important; animation: none !important; }
      }
    </style>
    <button id="launcher" hidden aria-label="打开 FeedSieve 内容过滤面板">内容滤镜</button>
    <dialog aria-labelledby="heading"><header><h2 id="heading">内容滤镜</h2><button id="close" aria-label="关闭过滤面板">关闭</button></header><div id="body"></div></dialog>
    <div id="toast" hidden role="status"></div>`;
  document.documentElement.append(host);
  const launcher = shadow.querySelector("#launcher");
  const dialog = shadow.querySelector("dialog");
  const body = shadow.querySelector("#body");
  const toast = shadow.querySelector("#toast");
  let generation = 0;
  let lastFocused;
  let toastTimer;
  const element = (tag, content, className) => {
    const node = document.createElement(tag);
    if (content !== undefined && content !== null) node.textContent = content;
    if (className) node.className = className;
    return node;
  };
  const clearError = () => body.querySelector("#feedsieve-action-error")?.remove();
  function showError(error) {
    clearError();
    if (!dialog.open) { notify(error.message); return; }
    const node = element("p", error.message, "card");
    node.id = "feedsieve-action-error";
    node.setAttribute("role", "alert");
    body.prepend(node);
  }
  function button(label, handler, className = "") {
    const control = element("button", label, className);
    control.type = "button";
    let actionGeneration;
    bindAsyncAction(control, handler, {
      before: () => { actionGeneration = generation; clearError(); },
      onError: error => { if (actionGeneration === generation) showError(error); }
    });
    return control;
  }
  function notify(message, undo) {
    clearTimeout(toastTimer);
    toast.replaceChildren(element("span", message));
    if (typeof undo === "function") {
      toast.append(button("撤销", undo));
    } else if (undo && typeof undo.onClick === "function") {
      toast.append(button(undo.label || "撤销", undo.onClick));
    }
    toast.hidden = false;
    toastTimer = setTimeout(() => { toast.hidden = true; }, 10000);
  }
  function openDialog(title) {
    generation += 1;
    shadow.querySelector("#heading").textContent = title;
    body.replaceChildren();
    if (!dialog.open) {
      lastFocused = document.activeElement;
      dialog.showModal();
    }
  }
  function closeDialog() {
    generation += 1;
    if (dialog.open) dialog.close();
    if (lastFocused?.isConnected) lastFocused.focus();
  }
  shadow.querySelector("#close").addEventListener("click", closeDialog);
  dialog.addEventListener("close", () => { generation += 1; });
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeDialog();
  });
  return { host, shadow, launcher, dialog, body, element, button, notify, showError, showDialogError: showError, openDialog, closeDialog };
}
