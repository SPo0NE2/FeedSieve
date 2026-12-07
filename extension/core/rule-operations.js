import { MAX_RULES, MAX_SAMPLES, PAGE_SCOPES, newId, validateRule, validateState, sampleTitles } from "./model.js";
import { normalizeTitle, normalizePhrase, normalizeTag, normalizeAuthorName } from "./text.js";
import { canonicalContentId } from "./video.js";

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .filter(k => value[k] !== undefined)
        .sort()
        .map(key => [key, stableValue(value[key])])
    );
  }
  return value;
}

export function ruleIdentity(input) {
  const rule = validateRule(input);
  const { id, name, enabled, ...identity } = structuredClone(rule);
  const m = identity.match;
  if (m.contentIds) m.contentIds = [...new Set(m.contentIds.map(canonicalContentId))];
  if (m.authors) {
    if (m.authors.names) m.authors.names = [...new Set(m.authors.names.map(normalizeAuthorName))];
    if (m.authors.patterns) m.authors.patterns = [...new Set(m.authors.patterns.map(normalizePhrase))];
  }
  if (m.text) {
    if (m.text.terms) m.text.terms = [...new Set(m.text.terms.map(normalizePhrase))];
  }
  if (m.tags?.include) m.tags.include = [...new Set(m.tags.include.map(normalizeTag))];
  if (m.samples?.positive) m.samples.positive = [...new Set(m.samples.positive.map(normalizeTitle))];

  if (identity.exclude) {
    if (identity.exclude.terms) identity.exclude.terms = [...new Set(identity.exclude.terms.map(normalizePhrase))];
    if (identity.exclude.tags) identity.exclude.tags = [...new Set(identity.exclude.tags.map(normalizeTag))];
    if (identity.exclude.samples) identity.exclude.samples = [...new Set(identity.exclude.samples.map(normalizeTitle))];
  }

  if (identity.filters?.scopes?.length === Object.keys(PAGE_SCOPES).length) {
    delete identity.filters.scopes;
    if (!Object.keys(identity.filters).length) delete identity.filters;
  }
  return JSON.stringify(stableValue(identity));
}

export function mergeRules(current, imported) {
  const state = validateState(current);
  const incoming = validateState(imported);
  const identities = new Set(state.rules.map(ruleIdentity));
  const usedIds = new Set(state.rules.map(rule => rule.id));
  let added = 0;
  let skipped = 0;
  let remapped = 0;
  for (const rule of incoming.rules) {
    const identity = ruleIdentity(rule);
    if (identities.has(identity)) {
      skipped += 1;
      continue;
    }
    if (state.rules.length >= MAX_RULES) throw new Error(`合并后超过 ${MAX_RULES} 条规则，请减少导入数量。`);
    if (usedIds.has(rule.id)) {
      do { rule.id = newId(); } while (usedIds.has(rule.id));
      remapped += 1;
    }
    state.rules.push(rule);
    identities.add(identity);
    usedIds.add(rule.id);
    added += 1;
  }
  return { state: validateState(state), added, skipped, remapped };
}

export function operateRules(current, ids, operation) {
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_RULES
    || ids.some(id => typeof id !== "string")) throw new Error("请先选择需要操作的规则。");
  if (!["enable", "disable", "delete"].includes(operation)) throw new Error("不支持的批量操作。");
  const state = validateState(current);
  const selected = new Set(ids);
  const removed = [];
  let affected = 0;
  state.rules = state.rules.filter((rule, index) => {
    if (!selected.has(rule.id)) return true;
    if (operation === "delete") {
      removed.push({
        rule,
        index,
        profileEnabled: Object.fromEntries(state.profiles.map(p => [p.id, p.ruleEnabled[rule.id]]))
      });
      affected += 1;
      return false;
    }
    const enabled = operation === "enable";
    if (rule.enabled !== enabled) affected += 1;
    rule.enabled = enabled;
    return true;
  });
  return { state: validateState(state), affected, removed };
}

export function restoreRules(current, entries) {
  if (!Array.isArray(entries) || entries.length > MAX_RULES) throw new Error("撤销数据无效。");
  const state = validateState(current);
  const candidates = entries.map(entry => ({
    rule: validateRule(entry.rule),
    profileEnabled: entry.profileEnabled,
    index: Number.isInteger(entry.index) && entry.index >= 0 ? entry.index : state.rules.length
  })).sort((a, b) => a.index - b.index);
  const usedIds = new Set(state.rules.map(r => r.id));
  const pending = [];
  for (const entry of candidates) {
    if (usedIds.has(entry.rule.id)) continue;
    usedIds.add(entry.rule.id);
    pending.push(entry);
  }
  if (state.rules.length + pending.length > MAX_RULES) {
    throw new Error(`恢复后超过 ${MAX_RULES} 条规则，请先删除部分规则。`);
  }
  for (const entry of pending) {
    for (const profile of state.profiles) {
      profile.ruleEnabled[entry.rule.id] = entry.profileEnabled?.[profile.id] === true;
    }
    if (entry.profileEnabled) entry.rule.enabled = entry.profileEnabled[state.activeProfileId] === true;
    state.rules.splice(Math.min(entry.index, state.rules.length), 0, entry.rule);
  }
  return { state: validateState(state), restored: pending.length, skipped: entries.length - pending.length };
}

export function removeExpiredRules(current, now = Date.now()) {
  const state = validateState(current);
  const ids = state.rules.filter(rule => rule.expiresAt !== undefined && rule.expiresAt <= now).map(rule => rule.id);
  return ids.length ? operateRules(state, ids, "delete") : { state, affected: 0, removed: [] };
}

export function appendGroupSamples(current, id, titles) {
  if (!Array.isArray(titles) || !titles.length || titles.length > MAX_SAMPLES
    || titles.some(t => typeof t !== "string")) {
    throw new Error(`请选择 1 到 ${MAX_SAMPLES} 个有效标题样本。`);
  }
  const state = validateState(current);
  const index = state.rules.findIndex(rule => rule.id === id && ["block", "quota"].includes(rule.action)
    && Boolean(rule.match?.samples?.positive?.length));
  if (index < 0) throw new Error("目标相似样本规则已删除或不再适用，请重新选择。");
  const previous = state.rules[index];
  const combined = sampleTitles([...previous.match.samples.positive, ...sampleTitles(titles)]);
  const revised = validateRule({
    ...previous,
    match: {
      ...previous.match,
      samples: { ...previous.match.samples, positive: combined }
    }
  });
  const added = combined.length - previous.match.samples.positive.length;
  state.rules[index] = revised;
  return {
    state: validateState(state),
    previous,
    added,
    unchanged: added === 0,
    revisions: added ? [{ before: previous, after: revised }] : []
  };
}

export function reviseRules(current, ids, operation, options = {}, now = Date.now()) {
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_RULES
    || ids.some(id => typeof id !== "string")) throw new Error("请先选择需要调整的规则。");
  if (!["quota", "block", "cooldown", "extend-cooldown", "permanent"].includes(operation)) {
    throw new Error("不支持的规则调整。");
  }
  if (["cooldown", "extend-cooldown"].includes(operation) && ![1, 7, 30].includes(options.days)) {
    throw new Error("请选择 1、7 或 30 天。");
  }
  if (operation === "quota" && (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 100)) {
    throw new Error("配额需要是 1 到 100 之间的整数。");
  }
  const state = validateState(current);
  const selected = new Set(ids);
  const revisions = [];
  let skipped = 0;
  state.rules = state.rules.map(rule => {
    if (!selected.has(rule.id)) return rule;
    if (rule.action === "allow"
      || (["extend-cooldown", "permanent"].includes(operation) && rule.expiresAt === undefined)) {
      skipped += 1;
      return rule;
    }
    const draft = structuredClone(rule);
    delete draft.limit;
    delete draft.expiresAt;
    draft.action = operation === "quota" ? "quota" : "block";
    if (operation === "quota") draft.limit = options.limit;
    if (["cooldown", "extend-cooldown"].includes(operation)) {
      const start = operation === "extend-cooldown" ? Math.max(now, rule.expiresAt) : now;
      draft.expiresAt = start + options.days * 86400000;
    }
    const revised = validateRule(draft);
    if (ruleIdentity(revised) !== ruleIdentity(rule)) revisions.push({ before: rule, after: revised });
    return revised;
  });
  return { state: validateState(state), affected: revisions.length, skipped, revisions };
}

export function restoreRuleRevisions(current, entries) {
  if (!Array.isArray(entries) || entries.length > MAX_RULES) throw new Error("撤销数据无效。");
  const state = validateState(current);
  const candidates = entries.map(entry => {
    const before = validateRule(entry.before);
    const after = validateRule(entry.after);
    if (before.id !== after.id) throw new Error("撤销规则编号不一致。");
    return { before, after };
  });
  if (new Set(candidates.map(e => e.before.id)).size !== candidates.length) {
    throw new Error("撤销规则编号重复。");
  }
  let restored = 0;
  for (const entry of candidates) {
    const index = state.rules.findIndex(r => r.id === entry.after.id);
    if (index < 0) continue;
    const rule = state.rules[index];
    if (JSON.stringify({ ...rule, enabled: entry.after.enabled }) !== JSON.stringify(entry.after)) continue;
    state.rules[index] = { ...entry.before, enabled: rule.enabled };
    restored += 1;
  }
  return { state: validateState(state), restored, skipped: entries.length - restored };
}

export function undoSavedRule(current, entry) {
  if (!entry || typeof entry.profileId !== "string" || !entry.profileEnabled
    || typeof entry.profileEnabled !== "object") throw new Error("撤销数据无效。");
  const after = validateRule(entry.after);
  const before = entry.before ? validateRule(entry.before) : null;
  if (before && before.id !== after.id) throw new Error("撤销规则编号不一致。");
  const state = validateState(current);
  const index = state.rules.findIndex(r => r.id === after.id);
  const origin = state.profiles.find(p => p.id === entry.profileId);
  const unchanged = index >= 0 && JSON.stringify({ ...state.rules[index], enabled: after.enabled }) === JSON.stringify(after);
  if (!unchanged || !origin) return { state, restored: 0, skipped: 1 };
  if (!before) {
    if (state.profiles.some(p => p.ruleEnabled[after.id] !== (entry.profileEnabled[p.id] === true))) {
      return { state, restored: 0, skipped: 1 };
    }
    state.rules.splice(index, 1);
  } else {
    if (origin.ruleEnabled[after.id] !== entry.profileEnabled[origin.id]) return { state, restored: 0, skipped: 1 };
    origin.ruleEnabled[after.id] = before.enabled;
    state.rules[index] = {
      ...before,
      enabled: state.activeProfileId === origin.id ? before.enabled : state.rules[index].enabled
    };
  }
  return { state: validateState(state), restored: 1, skipped: 0 };
}

/**
 * Classifies a simple rule for safe consolidation.
 * Only consolidates rules with identical action, priority, enabled status across all profiles,
 * no cooldown, no exclusions, no numeric filters, same scopes, and a single compatible match bucket.
 */
function consolidationBucketKey(rule, profiles) {
  if (rule.action === "quota" || rule.expiresAt !== undefined) return null;
  if (rule.exclude || rule.matchMode === "all" || rule.matchMode === "score") return null;
  const f = rule.filters;
  if (f && (f.duration || f.views || f.danmaku || f.likeRatio || f.pubAgeHours)) return null;
  const keys = Object.keys(rule.match || {});
  if (keys.length !== 1) return null;
  const only = keys[0];

  let bucket = null;
  if (only === "contentIds") bucket = "contentIds";
  else if (only === "authors" && rule.match.authors.uids && !rule.match.authors.names && !rule.match.authors.patterns) bucket = "authorUids";
  else if (only === "authors" && rule.match.authors.names && !rule.match.authors.uids && !rule.match.authors.patterns) bucket = "authorNames";
  else if (only === "authors" && rule.match.authors.patterns && !rule.match.authors.uids && !rule.match.authors.names) bucket = "authorPatterns";
  else if (only === "text" && rule.match.text.mode !== "all" && !rule.match.text.regex?.length && rule.match.text.fields?.length === 1 && rule.match.text.fields[0] === "title") bucket = "titleTerms";
  else if (only === "tags" && rule.match.tags.mode !== "all") bucket = "tags";
  else return null;

  const scopesSig = f?.scopes ? [...f.scopes].sort().join(",") : "*";
  const profileSig = profiles.map(p => `${p.id}:${p.ruleEnabled[rule.id] === true ? 1 : 0}`).join("|");
  return `${bucket}\0${rule.action}\0${rule.priority || 0}\0${scopesSig}\0${profileSig}`;
}

const BUCKET_LABELS = {
  contentIds: "内容编号",
  authorUids: "UP 主 UID",
  authorNames: "UP 主昵称",
  authorPatterns: "UP 主模式",
  titleTerms: "标题关键词",
  tags: "分区与标签"
};

const BUCKET_CAPS = {
  contentIds: 50,
  authorUids: 50,
  authorNames: 50,
  authorPatterns: 30,
  titleTerms: 60,
  tags: 60
};

/**
 * Previews or applies safe consolidation of scattered single-type rules into clean merged collections.
 * Returns `{ state, mergedGroups, removedCount, createdCount, snapshot }` where `snapshot` allows 1-click undo.
 */
export function consolidateRules(current) {
  const state = validateState(current);
  const snapshot = structuredClone(state);
  const groups = new Map();

  for (const rule of state.rules) {
    const key = consolidationBucketKey(rule, state.profiles);
    if (!key) continue;
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(rule);
  }

  const removableIds = new Set();
  const createdRules = [];
  const createdProfileMap = new Map();
  let mergedGroups = 0;

  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    const bucket = key.split("\0")[0];
    const cap = BUCKET_CAPS[bucket] || 50;
    const first = list[0];
    const actionLabel = first.action === "allow" ? "放行" : "屏蔽";

    // Merge values in chunks respecting per-rule capacity limits
    let values = [];
    const seen = new Set();
    const pushUnique = (val, normFn) => {
      const k = normFn(val);
      if (!k || seen.has(k)) return;
      seen.add(k);
      values.push(val);
    };

    for (const r of list) {
      if (bucket === "contentIds") r.match.contentIds.forEach(v => pushUnique(v, canonicalContentId));
      else if (bucket === "authorUids") r.match.authors.uids.forEach(v => pushUnique(v, x => x));
      else if (bucket === "authorNames") r.match.authors.names.forEach(v => pushUnique(v, normalizeAuthorName));
      else if (bucket === "authorPatterns") r.match.authors.patterns.forEach(v => pushUnique(v, normalizePhrase));
      else if (bucket === "titleTerms") r.match.text.terms.forEach(v => pushUnique(v, normalizePhrase));
      else if (bucket === "tags") r.match.tags.include.forEach(v => pushUnique(v, normalizeTag));
    }

    const chunks = [];
    for (let i = 0; i < values.length; i += cap) chunks.push(values.slice(i, i + cap));
    if (chunks.length >= list.length) continue; // No net reduction

    mergedGroups += 1;
    for (const r of list) removableIds.add(r.id);

    chunks.forEach((chunk, idx) => {
      const match = {};
      if (bucket === "contentIds") match.contentIds = chunk;
      else if (bucket === "authorUids") match.authors = { uids: chunk };
      else if (bucket === "authorNames") match.authors = { names: chunk };
      else if (bucket === "authorPatterns") match.authors = { patterns: chunk };
      else if (bucket === "titleTerms") match.text = { terms: chunk, mode: "any", fields: ["title"] };
      else if (bucket === "tags") match.tags = { include: chunk, mode: "any" };

      const suffix = chunks.length > 1 ? ` #${idx + 1}` : "";
      const mergedRule = validateRule({
        id: newId(),
        name: `${BUCKET_LABELS[bucket]}${actionLabel}合集（${chunk.length} 项）${suffix}`,
        enabled: first.enabled,
        action: first.action,
        priority: first.priority,
        matchMode: "any",
        match,
        ...(first.filters ? { filters: structuredClone(first.filters) } : {})
      });
      createdRules.push({ rule: mergedRule, insertBeforeId: first.id });
      createdProfileMap.set(
        mergedRule.id,
        Object.fromEntries(state.profiles.map(p => [p.id, p.ruleEnabled[first.id] === true]))
      );
    });
  }

  if (!removableIds.size) {
    return { state, mergedGroups: 0, removedCount: 0, createdCount: 0, snapshot: null };
  }

  const nextRules = [];
  const inserted = new Set();
  for (const rule of state.rules) {
    for (const entry of createdRules) {
      if (entry.insertBeforeId === rule.id && !inserted.has(entry.rule.id)) {
        nextRules.push(entry.rule);
        inserted.add(entry.rule.id);
      }
    }
    if (!removableIds.has(rule.id)) nextRules.push(rule);
  }
  for (const entry of createdRules) {
    if (!inserted.has(entry.rule.id)) nextRules.push(entry.rule);
  }

  state.rules = nextRules;
  for (const profile of state.profiles) {
    for (const [ruleId, map] of createdProfileMap) {
      profile.ruleEnabled[ruleId] = map[profile.id] === true;
    }
  }

  return {
    state: validateState(state),
    mergedGroups,
    removedCount: removableIds.size,
    createdCount: createdRules.length,
    snapshot
  };
}

