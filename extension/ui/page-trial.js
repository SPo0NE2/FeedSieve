import { request, element, showNotice } from "./shared.js";
import { PAGE_SCOPES } from "../core/model.js";
import { trialState, compareFeed } from "../core/trial.js";
import { renderTrialResults } from "./trial-results.js";

export function setupPageTrial(getState, setState) {
  const dialog = document.querySelector("#trial-dialog");
  const results = document.querySelector("#trial-results");
  const apply = document.querySelector("#trial-apply");
  const mode = document.querySelector("#trial-mode");
  const tabs = document.querySelector("#trial-tab");
  const profiles = document.querySelector("#trial-profile");
  const errorNode = document.querySelector("#trial-error");
  const run = document.querySelector("#trial-run");
  let selectedIds = [];
  let returnFocus;
  let generation = 0;
  let expiryTimer;
  let completed;

  const invalidate = (text = "选择或配置已更改，请重新读取页面并试跑。") => {
    generation += 1;
    clearTimeout(expiryTimer);
    completed = undefined;
    apply.disabled = true;
    if (results.children.length) results.replaceChildren(element("p", text, "muted small"));
  };
  const syncProfiles = () => {
    const selected = profiles.value;
    const state = getState();
    profiles.replaceChildren(...state.profiles.map(profile => {
      const option = element("option", profile.name);
      option.value = profile.id;
      return option;
    }));
    profiles.value = state.profiles.some(profile => profile.id === selected) ? selected : state.activeProfileId;
  };
  const fields = () => {
    document.querySelector("#trial-profile-field").hidden = mode.value !== "profile";
    document.querySelector("#trial-selection").textContent = selectedIds.length
      ? `本次选中 ${selectedIds.length} 条规则；仅比较启停，不修改规则内容。` : "未选择规则，可试跑当前配置或比较配置档。";
    apply.hidden = mode.value === "current";
    apply.textContent = mode.value === "profile" ? "切换到此配置档" : mode.value === "enable" ? "启用所选规则" : "停用所选规则";
  };
  const loadTabs = async () => {
    const ticket = generation;
    const reports = await request("GET_ACTIVITY");
    if (!dialog.open || ticket !== generation) return;
    const selected = tabs.value;
    tabs.replaceChildren();
    for (const report of reports.filter(entry => entry.scope)) {
      const option = element("option", `${PAGE_SCOPES[report.scope]} · 标签 ${report.tabId}${report.seen ? ` · ${report.seen} 条` : " · 按需读取"}`);
      option.value = String(report.tabId);
      tabs.append(option);
    }
    if (!tabs.options.length) {
      const option = element("option", "暂无页面，请打开或刷新 B 站");
      option.value = "";
      tabs.append(option);
    } else if ([...tabs.options].some(option => option.value === selected)) tabs.value = selected;
  };
  const showError = error => { errorNode.textContent = error.message; errorNode.hidden = false; };
  for (const control of [mode, tabs, profiles]) control.addEventListener("change", () => { invalidate(); fields(); });
  for (const id of ["trial-close", "trial-cancel"]) document.querySelector(`#${id}`).addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    invalidate();
    if (returnFocus?.isConnected) returnFocus.focus();
  });
  document.querySelector("#trial-refresh").addEventListener("click", async event => {
    invalidate("页面列表已刷新，请重新读取页面。");
    event.target.disabled = true;
    try { await loadTabs(); } catch (error) { showError(error); }
    finally { event.target.disabled = false; }
  });
  run.addEventListener("click", async () => {
    invalidate();
    const ticket = generation;
    errorNode.hidden = true;
    run.disabled = true;
    try {
      if (!tabs.value) throw new Error("暂无可试跑页面，请打开或刷新 B 站后刷新页面列表。");
      const scenario = { mode: mode.value, ids: selectedIds, profileId: profiles.value };
      const snapshot = await request("GET_PAGE_SAMPLES", { tabId: tabs.value });
      const current = await request("GET_STATE");
      if (ticket !== generation || !dialog.open) return;
      const proposed = trialState(current, scenario);
      const comparison = compareFeed(snapshot.items, current, proposed, new Set(snapshot.temporaryAllowed));
      renderTrialResults(results, comparison, `当前配置与试跑对比${snapshot.total > snapshot.items.length
        ? ` · 页面共 ${snapshot.total} 条，仅比较前 ${snapshot.items.length} 条` : ""}`);
      completed = { current, proposed, scenario };
      apply.disabled = scenario.mode === "profile"
        ? scenario.profileId === current.activeProfileId
        : !["enable", "disable"].includes(scenario.mode) || !current.rules.some(rule => selectedIds.includes(rule.id)
          && rule.enabled !== (scenario.mode === "enable"));
      const now = Date.now();
      const expirations = [...current.rules, ...proposed.rules].filter(rule => rule.expiresAt > now).map(rule => rule.expiresAt);
      if (expirations.length) expiryTimer = setTimeout(() => invalidate("冷却状态已变化，请重新试跑。"),
        Math.min(2147483647, Math.max(1, Math.min(...expirations) - now + 25)));
    } catch (error) { if (ticket === generation && dialog.open) showError(error); }
    finally { run.disabled = false; }
  });
  apply.addEventListener("click", async () => {
    const trial = completed;
    if (!trial) return;
    apply.disabled = true;
    try {
      if (!confirm(trial.scenario.mode === "profile" ? "切换配置档？打开的页面会重新过滤。"
        : "应用所选规则的启停调整？打开的页面会重新过滤。")) return;
      const response = trial.scenario.mode === "profile"
        ? await request("PROFILE", { operation: "switch", id: trial.scenario.profileId, expectedState: trial.current })
        : await request("BULK_RULES", { ids: selectedIds, operation: trial.scenario.mode, expectedState: trial.current });
      dialog.close();
      setState(response.state || response);
      showNotice("试跑调整已应用。");
    } catch (error) { invalidate("配置已更改，请重新试跑。"); showError(error); }
    finally { if (completed === trial) apply.disabled = false; }
  });
  return {
    open(ids = [], initialMode = "current") {
      selectedIds = [...ids];
      returnFocus = document.activeElement;
      results.replaceChildren();
      errorNode.hidden = true;
      invalidate();
      for (const option of mode.options) option.disabled = ["enable", "disable"].includes(option.value) && !ids.length;
      mode.value = initialMode;
      syncProfiles();
      fields();
      dialog.showModal();
      loadTabs().catch(showError);
      mode.focus();
    },
    stateChanged() {
      if (dialog.open) { invalidate(); syncProfiles(); fields(); }
    }
  };
}
