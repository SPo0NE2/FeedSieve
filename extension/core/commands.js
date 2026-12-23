import { defaultState, validateState, validateRule, normalizeSettings, MAX_RULES, MAX_TERMS, PROMOTION_CATEGORIES } from "./model.js";
import { canonicalZoneToken } from "./bilibili-zones.js";
import { canonicalContentId } from "./video.js";
import { defaultLearnerModel, trainLearner } from "./learner.js";
import {
  mergeRules, operateRules, restoreRules, reviseRules,
  restoreRuleRevisions, removeExpiredRules, appendGroupSamples, undoSavedRule, consolidateRules
} from "./rule-operations.js";
import { operateProfile } from "./profiles.js";

const handlers = {
  PROFILE: (state, command) => ({ state: operateProfile(state, command.operation, command) }),
  MERGE_STATE: (state, command) => mergeRules(state, command.state),
  BULK_RULES: (state, command) => operateRules(state, command.ids, command.operation),
  RESTORE_RULES: (state, command) => restoreRules(state, command.entries),
  REVISE_RULES: (state, command, now) => reviseRules(
    state, command.ids, command.operation, { limit: command.limit, days: command.days }, now
  ),
  CLEAN_EXPIRED_RULES: (state, _command, now) => removeExpiredRules(state, now),
  RESTORE_RULE_REVISIONS: (state, command) => restoreRuleRevisions(state, command.entries),
  UNDO_SAVED_RULE: (state, command) => undoSavedRule(state, command.entry),
  CONSOLIDATE_RULES: state => consolidateRules(state),
  APPEND_SAMPLE: (state, command) => appendGroupSamples(state, command.id, [command.title]),
  APPEND_SAMPLES: (state, command) => appendGroupSamples(state, command.id, command.titles),
  PATCH_SETTINGS: (state, command) => {
    const patch = command.patch || {};
    state.settings = normalizeSettings({
      ...state.settings,
      ...patch,
      scopes: { ...state.settings.scopes, ...(patch.scopes || {}) },
      dedupe: typeof patch.dedupe === "object" && patch.dedupe !== null
        ? { ...state.settings.dedupe, ...patch.dedupe }
        : patch.dedupe !== undefined
          ? { ...state.settings.dedupe, enabled: patch.dedupe }
          : state.settings.dedupe,
      metadata: typeof patch.metadata === "object" && patch.metadata !== null
        ? { ...state.settings.metadata, ...patch.metadata }
        : state.settings.metadata,
      watchTimeShield: typeof patch.watchTimeShield === "object" && patch.watchTimeShield !== null
        ? { ...state.settings.watchTimeShield, ...patch.watchTimeShield }
        : state.settings.watchTimeShield,
      learner: typeof patch.learner === "object" && patch.learner !== null
        ? { ...state.settings.learner, ...patch.learner }
        : state.settings.learner
    });
    return { state };
  },
  TRAIN_LEARNER: (state, command) => {
    const label = command.label > 0 ? 1 : -1;
    const nextLearner = trainLearner(state.settings.learner, command.item, label, {
      incrementFeedback: command.feedbackSent === true,
      contrastiveItems: Array.isArray(command.contrastiveItems) ? command.contrastiveItems : []
    });
    state.settings = normalizeSettings({
      ...state.settings,
      learner: nextLearner
    });
    return { state, learner: nextLearner };
  },
  RECORD_DISLIKED_VIDEO: (state, command) => {
    const cid = canonicalContentId(command.videoId || command.item?.videoId || "");
    const ruleId = "quick-disliked-videos";
    let addedId = "";
    if (cid) {
      const idx = state.rules.findIndex(r => r.id === ruleId);
      const existing = idx >= 0 ? state.rules[idx] : null;
      const prevIds = existing?.match?.contentIds ? [...existing.match.contentIds] : [];
      if (!prevIds.includes(cid)) {
        prevIds.push(cid);
        addedId = cid;
      }
      // Keep most recent 200 disliked video IDs in ONE tidy consolidated rule
      const trimmed = prevIds.slice(-200);
      const nextRule = validateRule({
        id: ruleId,
        name: existing?.name || "已标记不想看的内容",
        enabled: true,
        action: "block",
        matchMode: "any",
        match: { contentIds: trimmed }
      });
      if (idx >= 0) state.rules[idx] = nextRule;
      else if (state.rules.length < MAX_RULES) state.rules.push(nextRule);
    }
    const nextLearner = command.item
      ? trainLearner(state.settings.learner, command.item, 1, {
          incrementFeedback: command.feedbackSent === true,
          contrastiveItems: Array.isArray(command.contrastiveItems) ? command.contrastiveItems : []
        })
      : state.settings.learner;
    state.settings = normalizeSettings({
      ...state.settings,
      learner: nextLearner
    });
    return { state, learner: nextLearner, addedId, ruleId };
  },
  UNDO_DISLIKED_VIDEO: (state, command) => {
    const cid = canonicalContentId(command.videoId || "");
    const ruleId = command.ruleId || "quick-disliked-videos";
    if (cid) {
      const idx = state.rules.findIndex(r => r.id === ruleId);
      if (idx >= 0) {
        const existing = state.rules[idx];
        const filtered = (existing.match?.contentIds || []).filter(id => id !== cid);
        if (!filtered.length) state.rules.splice(idx, 1);
        else {
          state.rules[idx] = validateRule({
            ...existing,
            match: { contentIds: filtered }
          });
        }
      }
    }
    if (command.item) {
      state.settings = normalizeSettings({
        ...state.settings,
        learner: trainLearner(state.settings.learner, command.item, -1)
      });
    }
    return { state };
  },
  RESET_LEARNER: state => {
    const prev = state.settings.learner || defaultLearnerModel();
    const fresh = defaultLearnerModel();
    state.settings = normalizeSettings({
      ...state.settings,
      learner: { ...fresh, enabled: prev.enabled, threshold: prev.threshold, feedbackSent: prev.feedbackSent }
    });
    return { state };
  },
  SET_PROMOTION_CATEGORY: (state, command) => {
    if (!Object.hasOwn(PROMOTION_CATEGORIES, command.category || "")) {
      throw new Error("不支持的特殊推荐类型。");
    }
    const categories = new Set(state.settings.promotionCategories);
    if (command.enabled) categories.add(command.category);
    else categories.delete(command.category);
    state.settings.promotionCategories = [...categories];
    return { state };
  },
  SAVE_RULE: (state, command) => {
    const rule = validateRule(command.rule);
    const index = state.rules.findIndex(candidate => candidate.id === rule.id);
    if (index >= 0) state.rules[index] = rule;
    else {
      if (state.rules.length >= MAX_RULES) throw new Error(`最多支持 ${MAX_RULES} 条规则。`);
      state.rules.push(rule);
    }
    return { state };
  },
  SAVE_RULE_WITH_UNDO: (state, command) => {
    const before = state.rules.find(rule => rule.id === command.rule?.id) || null;
    const saved = validateState(handlers.SAVE_RULE(state, command).state);
    const after = saved.rules.find(rule => rule.id === command.rule?.id) || saved.rules.at(-1);
    return {
      state: saved,
      entry: {
        before,
        after,
        profileId: saved.activeProfileId,
        profileEnabled: Object.fromEntries(saved.profiles.map(p => [p.id, p.ruleEnabled[after.id]]))
      }
    };
  },
  DELETE_RULE: (state, command) => {
    state.rules = state.rules.filter(rule => rule.id !== command.id);
    return { state };
  },
  TOGGLE_QUICK_TAG: (state, command) => {
    const token = String(command.token || "").trim();
    const norm = canonicalZoneToken(token);
    if (!norm) throw new Error("分区或标签不能为空。");
    const ruleId = String(command.ruleId || "quick-zones-tags");
    const idx = state.rules.findIndex(r => r.id === ruleId);
    const existingRule = idx >= 0 ? state.rules[idx] : null;
    const list = existingRule?.match?.tags?.include ? [...existingRule.match.tags.include] : [];
    const pos = list.findIndex(t => canonicalZoneToken(t) === norm);

    if (pos >= 0) {
      list.splice(pos, 1);
      if (list.length === 0) {
        state.rules = state.rules.filter(r => r.id !== ruleId);
      } else {
        state.rules[idx] = validateRule({
          ...existingRule,
          enabled: true,
          match: { tags: { include: list, mode: "any" } }
        });
      }
      return { state, action: "removed", autoEnabledMeta: false };
    }

    if (list.length >= MAX_TERMS) {
      throw new Error(`快捷分区/标签屏蔽已达上限（${MAX_TERMS} 项），请通过「新建规则」拆分为独立规则。`);
    }
    list.push(token);
    const nextRule = validateRule({
      id: ruleId,
      name: existingRule?.name || "B 站分区 / 标签快捷屏蔽",
      enabled: true,
      action: "block",
      matchMode: "any",
      match: { tags: { include: list, mode: "any" } }
    });
    if (idx >= 0) state.rules[idx] = nextRule;
    else {
      if (state.rules.length >= MAX_RULES) throw new Error(`最多支持 ${MAX_RULES} 条规则。`);
      state.rules.push(nextRule);
    }

    let autoEnabledMeta = false;
    if (!state.settings.metadata.enabled || state.settings.metadata.delayMs >= 150) {
      autoEnabledMeta = !state.settings.metadata.enabled;
      state.settings = normalizeSettings({
        ...state.settings,
        metadata: {
          ...state.settings.metadata,
          enabled: true,
          delayMs: state.settings.metadata.delayMs >= 150 ? 30 : state.settings.metadata.delayMs
        }
      });
    }
    return { state, action: "added", autoEnabledMeta };
  }
};

const stateResponses = new Set([
  "PROFILE", "PATCH_SETTINGS", "SET_PROMOTION_CATEGORY",
  "SAVE_RULE", "DELETE_RULE", "IMPORT_STATE", "RESET_STATE", "RESET_LEARNER"
]);

export function applyCommand(current, command, now = Date.now()) {
  if (command.type === "IMPORT_STATE") return { state: validateState(command.state) };
  if (command.type === "RESET_STATE") return { state: defaultState() };
  if (!Object.hasOwn(handlers, command.type)) throw new Error("未知操作。");
  const state = validateState(current);
  if (command.expectedState !== undefined
    && JSON.stringify(state) !== JSON.stringify(validateState(command.expectedState))) {
    const error = new Error("配置已更改，请重新试跑后再应用。");
    error.code = "STATE_CHANGED";
    throw error;
  }
  const result = handlers[command.type](state, command, now);
  return { ...result, state: validateState(result.state) };
}

export function commandResponse(command, result) {
  return stateResponses.has(command.type) ? result.state : result;
}
