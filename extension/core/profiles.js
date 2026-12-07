import { MAX_PROFILES, newId, validateState } from "./model.js";
import { cleanText } from "./text.js";

function profileName(value) {
  const name = cleanText(value, 40);
  if (!name) throw new Error("请填写配置档名称。");
  return name;
}

export function operateProfile(current, operation, options = {}) {
  const state = validateState(current);
  if (operation === "create") {
    if (state.profiles.length >= MAX_PROFILES) throw new Error(`最多支持 ${MAX_PROFILES} 个配置档。`);
    const name = profileName(options.name);
    if (state.profiles.some(p => p.name === name)) throw new Error("配置档名称已存在。");
    const source = state.profiles.find(p => p.id === state.activeProfileId);
    const id = newId();
    state.profiles.push({
      id,
      name,
      settings: structuredClone(source.settings),
      ruleEnabled: { ...source.ruleEnabled }
    });
    state.activeProfileId = id;
    return validateState(state);
  }
  if (operation === "switch") {
    const target = state.profiles.find(p => p.id === options.id);
    if (!target) throw new Error("未找到对应配置档。");
    state.activeProfileId = target.id;
    state.settings = structuredClone(target.settings);
    state.rules = state.rules.map(rule => ({ ...rule, enabled: target.ruleEnabled[rule.id] === true }));
    return validateState(state);
  }
  if (operation === "rename") {
    const target = state.profiles.find(p => p.id === options.id);
    if (!target) throw new Error("未找到对应配置档。");
    const name = profileName(options.name);
    if (state.profiles.some(p => p.id !== target.id && p.name === name)) throw new Error("配置档名称已存在。");
    target.name = name;
    return validateState(state);
  }
  if (operation === "delete") {
    if (state.profiles.length <= 1) throw new Error("至少保留一个配置档。");
    const index = state.profiles.findIndex(p => p.id === options.id);
    if (index < 0) throw new Error("未找到对应配置档。");
    state.profiles.splice(index, 1);
    if (state.activeProfileId === options.id) {
      const next = state.profiles[Math.max(0, index - 1)];
      state.activeProfileId = next.id;
      state.settings = structuredClone(next.settings);
      state.rules = state.rules.map(rule => ({ ...rule, enabled: next.ruleEnabled[rule.id] === true }));
    }
    return validateState(state);
  }
  throw new Error("不支持的配置档操作。");
}
