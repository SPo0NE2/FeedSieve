import { request, bindAction, showNotice, element } from "./shared.js";
import { getScope } from "../content/bilibili.js";
import { isRuleActive, PAGE_SCOPES } from "../core/model.js";
import { subscribeState } from "../platform/client.js";
import { initTheme, cycleThemeMode, getThemeMode } from "./theme.js";
import { icon } from "./icons.js";

initTheme();

const SCOPE_SHORT = { home: "首页", search: "搜索", related: "相关", popular: "热门" };

let state;
let activeTab;
const power = document.querySelector("#power");

function syncThemeIcon() {
  const mode = getThemeMode();
  const resolved = document.documentElement.dataset.theme || "light";
  const btn = document.querySelector("#popup-theme-btn");
  if (!btn) return;
  btn.replaceChildren(icon(resolved === "dark" ? "sun" : "moon", 15));
  btn.title = `当前：${mode === "system" ? "跟随系统" : mode === "dark" ? "深色" : "浅色"}（点击切换）`;
}
document.querySelector("#popup-theme-btn")?.addEventListener("click", () => cycleThemeMode());
window.addEventListener("feedsieve-theme-change", syncThemeIcon);
syncThemeIcon();

let renderRevision = 0;
async function render() {
  const ticket = ++renderRevision;
  const next = await request("GET_STATE");
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const activity = await request("GET_ACTIVITY");
  if (ticket !== renderRevision) return;
  state = next;

  let scope = null;
  try { scope = activeTab?.url ? getScope(new URL(activeTab.url)) : null; } catch {}
  const supported = Boolean(scope && state.settings.scopes[scope]);
  const report = activity.find(entry => entry.tabId === activeTab?.id);
  const totalBlocked = (report?.blocked ?? 0) + (report?.preFiltered ?? 0);

  document.querySelector("#status").textContent = state.settings.enabled ? "过滤已开启" : "过滤已暂停";
  document.querySelector("#popup-hero")?.classList.toggle("paused", !state.settings.enabled);
  const latency = report?.stats?.elapsedMs !== undefined ? ` · ${report.stats.elapsedMs}ms` : "";
  document.querySelector("#site-status").textContent = supported
    ? `当前页面 · B 站${PAGE_SCOPES[scope] || ""}${latency}`
    : scope ? `B 站${PAGE_SCOPES[scope]}（未在范围中启用）` : "当前页面未启用过滤";
  document.querySelector("#blocked").textContent = supported ? String(totalBlocked) : "—";
  const blockedSub = document.querySelector("#blocked-sub");
  if (blockedSub) {
    blockedSub.textContent = supported && (report?.preFiltered || 0) > 0
      ? `本页拦截（0ms:${report.preFiltered}）`
      : "本页已拦截";
  }
  document.querySelector("#rules").textContent = String(state.rules.filter(rule => isRuleActive(rule)).length);

  const shieldOn = state.settings.watchTimeShield?.enabled !== false;
  const shieldBtn = document.querySelector("#popup-shield-btn");
  if (shieldBtn) {
    shieldBtn.classList.toggle("active", shieldOn);
    shieldBtn.setAttribute("aria-pressed", String(shieldOn));
  }
  const lr = state.settings.learner || {};
  const learnerOn = lr.enabled !== false;
  const learnerBtn = document.querySelector("#popup-learner-btn");
  if (learnerBtn) {
    learnerBtn.classList.toggle("active", learnerOn);
    learnerBtn.setAttribute("aria-pressed", String(learnerOn));
  }
  const learnerBadge = document.querySelector("#popup-learner-badge");
  if (learnerBadge) {
    const cnt = lr.blockCount || 0;
    const minN = lr.minBlockSamples || 3;
    learnerBadge.textContent = !learnerOn ? "已关闭" : cnt >= minN ? `已学 ${cnt} 条` : `学习 ${cnt}/${minN}`;
  }

  const profiles = document.querySelector("#profile-select");
  profiles.replaceChildren(...state.profiles.map(profile => {
    const option = element("option", profile.name);
    option.value = profile.id;
    return option;
  }));
  profiles.value = state.activeProfileId;
  profiles.disabled = false;

  const activeScopes = Object.values(state.settings.scopes).filter(Boolean).length;
  const countNode = document.querySelector("#popup-scope-count");
  if (countNode) countNode.textContent = `${activeScopes} / ${Object.keys(PAGE_SCOPES).length}`;
  const pills = document.querySelector("#popup-scope-pills");
  if (pills) {
    pills.replaceChildren(...Object.entries(SCOPE_SHORT).map(([key, label]) => {
      const on = state.settings.scopes[key];
      const btn = element("button", label, on ? "active" : "");
      btn.type = "button";
      btn.setAttribute("aria-pressed", String(on));
      btn.title = `${on ? "点击关闭" : "点击开启"}「${PAGE_SCOPES[key]}」过滤`;
      bindAction(btn, async () => {
        await request("PATCH_SETTINGS", { patch: { scopes: { [key]: !state.settings.scopes[key] } } });
        await render();
      });
      return btn;
    }));
  }

  power.setAttribute("aria-pressed", String(state.settings.enabled));
  power.disabled = false;
  document.querySelector("#activity").disabled = !supported;
  const selectBtn = document.querySelector("#popup-select");
  if (selectBtn) selectBtn.disabled = !(supported && state.settings.enabled);
}

bindAction(power, async () => {
  await request("PATCH_SETTINGS", { patch: { enabled: !state.settings.enabled } });
  await render();
});
bindAction(document.querySelector("#manage"), () => request("OPEN_OPTIONS"));
bindAction(document.querySelector("#popup-shield-btn"), async () => {
  await request("PATCH_SETTINGS", { patch: { watchTimeShield: { enabled: !(state.settings.watchTimeShield?.enabled !== false) } } });
  await render();
});
bindAction(document.querySelector("#popup-learner-btn"), async () => {
  await request("PATCH_SETTINGS", { patch: { learner: { enabled: !(state.settings.learner?.enabled !== false) } } });
  await render();
});
document.querySelector("#profile-select").addEventListener("change", async event => {
  event.target.disabled = true;
  try { await request("PROFILE", { operation: "switch", id: event.target.value }); await render(); }
  catch (error) { await render(); showNotice(error.message, true); }
  finally { event.target.disabled = false; }
});
bindAction(document.querySelector("#activity"), async () => {
  await chrome.tabs.sendMessage(activeTab.id, { type: "SHOW_ACTIVITY" });
  window.close();
});
bindAction(document.querySelector("#popup-select"), async () => {
  const response = await chrome.tabs.sendMessage(activeTab.id, { type: "START_SELECTION" });
  if (!response?.ok) throw new Error(response?.error || "无法进入多选，请刷新 B 站页面后重试。");
  window.close();
});
subscribeState(() => render().catch(error => showNotice(error.message, true)),
  error => showNotice(error.message, true));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session") render().catch(error => showNotice(error.message, true));
});
render().catch(error => showNotice(error.message, true));
