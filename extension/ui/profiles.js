import { request, element, showNotice, bindAction } from "./shared.js";
import { isRuleActive } from "../core/model.js";

export function setupProfiles(getState, setState) {
  const dialog = document.querySelector("#profile-dialog");
  const picker = document.querySelector("#profile-select");
  const cardsContainer = document.querySelector("#profile-cards");
  let operation;
  let target;
  let returnFocus;

  const activateProfile = async id => {
    picker.disabled = true;
    try {
      setState(await request("PROFILE", { operation: "switch", id }));
      showNotice("已切换配置档，打开的页面会自动更新。", false, undefined, true);
    } catch (error) { render(); showNotice(error.message, true); }
    finally { picker.disabled = false; }
  };

  const switchProfile = event => activateProfile(event.target.value);

  function open(mode) {
    const state = getState();
    operation = mode;
    target = state.activeProfileId;
    returnFocus = document.activeElement;
    document.querySelector("#profile-dialog-title").textContent = mode === "create" ? "新建配置档" : "重命名配置档";
    document.querySelector("#profile-name").value = mode === "create" ? "" : state.profiles.find(profile => profile.id === target).name;
    document.querySelector("#profile-error").hidden = true;
    dialog.showModal();
    document.querySelector("#profile-name").focus();
  }

  function render() {
    const state = getState();
    picker.replaceChildren(...state.profiles.map(profile => {
      const option = element("option", profile.name);
      option.value = profile.id;
      return option;
    }));
    picker.value = state.activeProfileId;
    picker.disabled = false;
    const active = state.profiles.find(profile => profile.id === state.activeProfileId);
    document.querySelector("#profile-summary").textContent = `当前：${active.name} · 共 ${state.profiles.length} 个配置档`;
    document.querySelector("#profile-delete").disabled = state.profiles.length === 1;

    if (cardsContainer) {
      const now = Date.now();
      cardsContainer.replaceChildren(...state.profiles.map(profile => {
        const isCurrent = profile.id === state.activeProfileId;
        const card = element("button", undefined, `profile-card${isCurrent ? " active" : ""}`);
        card.type = "button";
        card.setAttribute("aria-pressed", String(isCurrent));
        const activeRules = state.rules.filter(rule => {
          const enabled = isCurrent ? rule.enabled : profile.ruleEnabled?.[rule.id] === true;
          return enabled && isRuleActive({ ...rule, enabled }, now);
        }).length;
        const activeScopes = Object.values(profile.settings.scopes).filter(Boolean).length;
        const head = element("div", undefined, "profile-card-name");
        head.append(element("span", profile.name));
        if (isCurrent) head.append(element("span", "当前", "pill"));
        const meta = element("span", `${activeRules} 条生效规则 · ${activeScopes} 个页面`, "profile-card-meta");
        card.append(head, meta);
        if (!isCurrent) {
          bindAction(card, () => activateProfile(profile.id));
        }
        return card;
      }));
    }
  }

  picker.addEventListener("change", switchProfile);
  document.querySelector("#profile-create").addEventListener("click", () => open("create"));
  document.querySelector("#profile-rename").addEventListener("click", () => open("rename"));
  document.querySelector("#profile-cancel").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { if (returnFocus?.isConnected) returnFocus.focus(); });
  document.querySelector("#profile-form").addEventListener("submit", async event => {
    event.preventDefault();
    const submit = event.submitter;
    submit.disabled = true;
    try {
      setState(await request("PROFILE", { operation, id: target, name: document.querySelector("#profile-name").value.trim() }));
      dialog.close();
      showNotice("配置档已保存。");
    } catch (error) {
      const node = document.querySelector("#profile-error");
      node.textContent = error.message;
      node.hidden = false;
    } finally { submit.disabled = false; }
  });
  bindAction(document.querySelector("#profile-delete"), async () => {
    const state = getState();
    const profile = state.profiles.find(candidate => candidate.id === state.activeProfileId);
    if (!confirm(`删除配置档「${profile.name}」？共用规则不会被删除。`)) return;
    setState(await request("PROFILE", { operation: "delete", id: profile.id }));
    showNotice("配置档已删除，共用规则保留。");
  });
  return { render };
}
