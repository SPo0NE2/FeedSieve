import {
  SCHEMA_VERSION, MAX_RULES, MAX_PROFILES, MAX_SAMPLES,
  PAGE_SCOPES, DEFAULT_SCOPES, PROMOTION_CATEGORIES, DEFAULT_PROMOTION_CATEGORIES,
  HEURISTICS, TEXT_FIELDS, RULE_ACTIONS, MATCH_MODES
} from "./catalog.js";
import { normalizeWatchTimeShield } from "./watch-time-shield.js";
import { normalizeLearnerModel } from "./learner.js";
import { cleanText, bound, terms, sampleTitles, validateRegexList, parseRegexEntry } from "./text.js";
import { canonicalContentId, contentIdFromInput, isContentId, authorIdFromLink } from "./video.js";
import { migrateV1State } from "./migrate.js";

export * from "./catalog.js";
export { terms, sampleTitles } from "./text.js";

export function newId() {
  return crypto.randomUUID();
}

function fail(message, field, code = "INVALID_RULE") {
  const error = new Error(message);
  error.code = code;
  if (field) error.field = field;
  throw error;
}

function validateRange(input, { minAllowed = 0, maxAllowed = 1e12, integer = false, label = "范围", field } = {}) {
  if (!input || typeof input !== "object") return undefined;
  const out = {};
  for (const boundKey of ["min", "max"]) {
    const raw = input[boundKey];
    if (raw === undefined || raw === null || raw === "") continue;
    const num = Number(raw);
    if (!Number.isFinite(num) || num < minAllowed || num > maxAllowed) {
      fail(`${label}需在 ${minAllowed} 到 ${maxAllowed} 之间。`, field);
    }
    out[boundKey] = integer ? Math.round(num) : Math.round(num * 10000) / 10000;
  }
  if (out.min !== undefined && out.max !== undefined && out.min > out.max) {
    fail(`${label}下限不能大于上限。`, field);
  }
  return Object.keys(out).length ? out : undefined;
}

function validateMatchBlock(rawMatch = {}) {
  if (!rawMatch || typeof rawMatch !== "object") return {};
  const match = {};

  // 1. Content IDs
  if (rawMatch.contentIds !== undefined) {
    const rawList = Array.isArray(rawMatch.contentIds)
      ? rawMatch.contentIds
      : String(rawMatch.contentIds ?? "").split(/[\n,，]/u);
    const ids = [];
    const seen = new Set();
    for (const raw of rawList) {
      const cleaned = cleanText(raw, 120);
      if (!cleaned) continue;
      const cid = contentIdFromInput(cleaned);
      if (!isContentId(cid)) {
        fail(`无效的内容编号或链接：${cleaned}`, "contentIds");
      }
      const canon = canonicalContentId(cid);
      if (!seen.has(canon)) {
        seen.add(canon);
        ids.push(canon);
      }
    }
    if (ids.length > 50) fail("单条规则最多支持 50 个内容编号。", "contentIds");
    if (ids.length) match.contentIds = ids;
  }

  // 2. Authors (UIDs, exact names, or patterns/regexes)
  if (rawMatch.authors && typeof rawMatch.authors === "object") {
    const authors = {};
    if (rawMatch.authors.uids !== undefined) {
      const rawUids = Array.isArray(rawMatch.authors.uids)
        ? rawMatch.authors.uids
        : String(rawMatch.authors.uids ?? "").split(/[\n,，]/u);
      const uids = [];
      const seen = new Set();
      for (const raw of rawUids) {
        const str = cleanText(raw, 120);
        if (!str) continue;
        const parsed = authorIdFromLink(str) || str;
        if (!/^\d{1,24}$/u.test(parsed)) {
          fail(`无效的 UP 主 UID 或空间链接：${str}`, "authorUids");
        }
        if (!seen.has(parsed)) {
          seen.add(parsed);
          uids.push(parsed);
        }
      }
      if (uids.length > 50) fail("单条规则最多支持 50 个 UP 主 UID。", "authorUids");
      if (uids.length) authors.uids = uids;
    }
    if (rawMatch.authors.names !== undefined) {
      const rawNames = Array.isArray(rawMatch.authors.names)
        ? rawMatch.authors.names
        : String(rawMatch.authors.names ?? "").split(/\r?\n/u);
      const names = [...new Set(rawNames.map(n => cleanText(n, 100)).filter(Boolean))].slice(0, 50);
      if (names.length) authors.names = names;
    }
    if (rawMatch.authors.patterns !== undefined) {
      const rawPatterns = Array.isArray(rawMatch.authors.patterns)
        ? rawMatch.authors.patterns
        : String(rawMatch.authors.patterns ?? "").split(/\r?\n/u);
      const patterns = [];
      for (const raw of rawPatterns) {
        const cleaned = cleanText(raw, 160);
        if (!cleaned) continue;
        if (cleaned.startsWith("/") && cleaned.lastIndexOf("/") > 0) {
          validateRegexList([cleaned]);
        }
        if (!patterns.includes(cleaned)) patterns.push(cleaned);
        if (patterns.length > 30) fail("单条规则最多支持 30 个 UP 主名称模式。", "authorPatterns");
      }
      if (patterns.length) authors.patterns = patterns;
    }
    if (Object.keys(authors).length) match.authors = authors;
  }

  // 3. Text (terms + regex + fields)
  if (rawMatch.text && typeof rawMatch.text === "object") {
    const text = {};
    const termList = rawMatch.text.terms !== undefined ? terms(rawMatch.text.terms) : [];
    const regexList = rawMatch.text.regex !== undefined ? validateRegexList(rawMatch.text.regex) : [];
    if (termList.length) text.terms = termList;
    if (regexList.length) text.regex = regexList;
    if (termList.length || regexList.length) {
      text.mode = rawMatch.text.mode === "all" ? "all" : "any";
      const rawFields = Array.isArray(rawMatch.text.fields) ? rawMatch.text.fields : ["title"];
      const fields = [...new Set(rawFields.filter(f => Object.hasOwn(TEXT_FIELDS, f)))];
      text.fields = fields.length ? fields : ["title"];
      match.text = text;
    }
  }

  // 4. Tags / Zones
  if (rawMatch.tags && typeof rawMatch.tags === "object") {
    const include = rawMatch.tags.include !== undefined ? terms(rawMatch.tags.include) : [];
    if (include.length) {
      match.tags = {
        include,
        mode: rawMatch.tags.mode === "all" ? "all" : "any"
      };
    }
  }

  // 5. Samples (weighted title similarity)
  if (rawMatch.samples && typeof rawMatch.samples === "object") {
    const positive = rawMatch.samples.positive !== undefined
      ? sampleTitles(rawMatch.samples.positive)
      : [];
    if (positive.length) {
      match.samples = {
        positive,
        threshold: bound(rawMatch.samples.threshold, 0.72, 0.5, 0.98)
      };
    }
  }

  // 6. Special card categories
  if (rawMatch.categories !== undefined) {
    const rawCats = Array.isArray(rawMatch.categories) ? rawMatch.categories : [];
    if (rawCats.some(c => !Object.hasOwn(PROMOTION_CATEGORIES, c))) {
      fail("包含不支持的特殊推荐类型。", "categories");
    }
    const categories = [...new Set(rawCats)];
    if (categories.length) match.categories = categories;
  }

  // 7. Built-in heuristics
  if (rawMatch.heuristics !== undefined) {
    const rawH = Array.isArray(rawMatch.heuristics) ? rawMatch.heuristics : [];
    if (rawH.some(h => !Object.hasOwn(HEURISTICS, h))) {
      fail("包含不支持的智能识别器。", "heuristics");
    }
    const heuristics = [...new Set(rawH)];
    if (heuristics.length) match.heuristics = heuristics;
  }

  return match;
}

function validateExcludeBlock(rawExclude) {
  if (!rawExclude || typeof rawExclude !== "object") return undefined;
  const exclude = {};
  if (rawExclude.terms !== undefined) {
    const list = terms(rawExclude.terms);
    if (list.length) exclude.terms = list;
  }
  if (rawExclude.regex !== undefined) {
    const list = validateRegexList(rawExclude.regex);
    if (list.length) exclude.regex = list;
  }
  if (rawExclude.tags !== undefined) {
    const list = terms(rawExclude.tags);
    if (list.length) exclude.tags = list;
  }
  if (rawExclude.samples !== undefined) {
    const list = sampleTitles(rawExclude.samples);
    if (list.length) {
      exclude.samples = list;
      exclude.sampleThreshold = bound(rawExclude.sampleThreshold, 0.72, 0.5, 0.98);
    }
  }
  return Object.keys(exclude).length ? exclude : undefined;
}

function validateFiltersBlock(rawFilters) {
  if (!rawFilters || typeof rawFilters !== "object") return undefined;
  const filters = {};
  if (rawFilters.scopes !== undefined) {
    if (!Array.isArray(rawFilters.scopes) || !rawFilters.scopes.length
      || rawFilters.scopes.some(s => !Object.hasOwn(PAGE_SCOPES, s))) {
      fail("请至少选择一个有效的生效页面范围。", "scopes");
    }
    const unique = [...new Set(rawFilters.scopes)];
    if (unique.length < Object.keys(PAGE_SCOPES).length) {
      filters.scopes = unique;
    }
  }
  const duration = validateRange(rawFilters.duration, { minAllowed: 0, maxAllowed: 604800, integer: true, label: "时长（秒）", field: "duration" });
  if (duration) filters.duration = duration;
  const views = validateRange(rawFilters.views, { minAllowed: 0, maxAllowed: 1e10, integer: true, label: "播放量", field: "views" });
  if (views) filters.views = views;
  const danmaku = validateRange(rawFilters.danmaku, { minAllowed: 0, maxAllowed: 1e9, integer: true, label: "弹幕数", field: "danmaku" });
  if (danmaku) filters.danmaku = danmaku;
  const likeRatio = validateRange(rawFilters.likeRatio, { minAllowed: 0, maxAllowed: 1, integer: false, label: "点赞率", field: "likeRatio" });
  if (likeRatio) filters.likeRatio = likeRatio;
  const pubAgeHours = validateRange(rawFilters.pubAgeHours, { minAllowed: 0, maxAllowed: 200000, integer: true, label: "发布时长（小时）", field: "pubAgeHours" });
  if (pubAgeHours) filters.pubAgeHours = pubAgeHours;

  return Object.keys(filters).length ? filters : undefined;
}

function validateWeights(rawWeights) {
  if (!rawWeights || typeof rawWeights !== "object") return undefined;
  const keys = ["contentIds", "authors", "text", "tags", "samples", "categories", "heuristics"];
  const weights = {};
  for (const key of keys) {
    if (rawWeights[key] === undefined || rawWeights[key] === null || rawWeights[key] === "") continue;
    const val = Number(rawWeights[key]);
    if (!Number.isFinite(val) || val < 0.1 || val > 20) {
      fail("权重需在 0.1 到 20 之间。", "weights");
    }
    weights[key] = Math.round(val * 100) / 100;
  }
  return Object.keys(weights).length ? weights : undefined;
}

export function validateRule(input) {
  if (!input || typeof input !== "object") {
    fail("规则数据格式无效。", "rule");
  }
  const action = Object.hasOwn(RULE_ACTIONS, input.action) ? input.action : "block";
  const matchMode = Object.hasOwn(MATCH_MODES, input.matchMode) ? input.matchMode : "any";
  const match = validateMatchBlock(input.match);
  const exclude = validateExcludeBlock(input.exclude);
  const filters = validateFiltersBlock(input.filters);

  const hasNumericFilter = Boolean(filters && (filters.duration || filters.views || filters.danmaku || filters.likeRatio || filters.pubAgeHours));
  if (!Object.keys(match).length && !hasNumericFilter) {
    fail("请至少设置一种匹配条件（关键词、正则、UP 主、标签、样本、内容编号、类型或数值筛选）。", "match");
  }

  const rule = {
    id: cleanText(input.id || newId(), 80),
    name: cleanText(input.name || inferRuleName(match, filters), 100),
    enabled: input.enabled !== false,
    action,
    priority: Math.round(bound(input.priority, 0, -100, 100)),
    matchMode,
    match
  };

  if (exclude) rule.exclude = exclude;
  if (filters) rule.filters = filters;

  if (matchMode === "score") {
    const minScore = Number(input.minScore ?? 2);
    if (!Number.isFinite(minScore) || minScore < 0.1 || minScore > 100) {
      fail("加权模式阈值需在 0.1 到 100 之间。", "minScore");
    }
    rule.minScore = Math.round(minScore * 100) / 100;
    const weights = validateWeights(input.weights);
    if (weights) rule.weights = weights;
  }

  if (action === "quota") {
    const limit = Number(input.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      fail("配额必须是 1 到 100 之间的整数。", "limit");
    }
    rule.limit = limit;
  }

  if (action === "block" && input.expiresAt !== undefined && input.expiresAt !== null) {
    if (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= 0 || input.expiresAt > 8640000000000000) {
      fail("冷却到期时间无效。", "expiresAt");
    }
    rule.expiresAt = input.expiresAt;
  }

  return rule;
}

export function inferRuleName(match = {}, filters) {
  if (match.heuristics?.length) {
    return match.heuristics.map(h => HEURISTICS[h]?.label || h).join(" / ").slice(0, 80);
  }
  if (match.authors?.names?.length) return `UP 主：${match.authors.names[0]}`.slice(0, 80);
  if (match.authors?.uids?.length) return `UP 主 UID ${match.authors.uids[0]}`.slice(0, 80);
  if (match.authors?.patterns?.length) return `UP 主模式：${match.authors.patterns[0]}`.slice(0, 80);
  if (match.contentIds?.length) return `内容：${match.contentIds[0]}`.slice(0, 80);
  if (match.text?.terms?.length) return `关键词：${match.text.terms.slice(0, 2).join(" / ")}`.slice(0, 80);
  if (match.text?.regex?.length) return `正则：${match.text.regex[0].pattern}`.slice(0, 80);
  if (match.tags?.include?.length) return `标签：${match.tags.include.slice(0, 2).join(" / ")}`.slice(0, 80);
  if (match.samples?.positive?.length) return `相似组：${match.samples.positive[0].slice(0, 22)}`;
  if (match.categories?.length) return `特殊推荐：${match.categories.map(c => PROMOTION_CATEGORIES[c]).join(" / ")}`.slice(0, 80);
  if (filters?.views) return "播放量条件筛选";
  if (filters?.duration) return "时长条件筛选";
  return "自定义过滤规则";
}

export function describeRule(rule, now = Date.now()) {
  const parts = [];
  const m = rule.match || {};
  if (m.contentIds?.length) parts.push(`编号：${m.contentIds.slice(0, 2).join("、")}${m.contentIds.length > 2 ? ` 等 ${m.contentIds.length} 项` : ""}`);
  if (m.authors?.uids?.length) parts.push(`UID ${m.authors.uids.slice(0, 2).join("、")}`);
  if (m.authors?.names?.length) parts.push(`UP：${m.authors.names.slice(0, 2).join(" / ")}`);
  if (m.authors?.patterns?.length) parts.push(`UP 模式：${m.authors.patterns.slice(0, 2).join(" / ")}`);
  if (m.text?.terms?.length) {
    const modeLabel = m.text.mode === "all" ? "同时含" : "含任一";
    parts.push(`文本${modeLabel}：${m.text.terms.slice(0, 3).join(" / ")}${m.text.terms.length > 3 ? "…" : ""}`);
  }
  if (m.text?.regex?.length) parts.push(`${m.text.regex.length} 条正则`);
  if (m.tags?.include?.length) parts.push(`标签${m.tags.mode === "all" ? "全含" : ""}：${m.tags.include.slice(0, 3).join(" / ")}`);
  if (m.samples?.positive?.length) parts.push(`${m.samples.positive.length} 个样本 · ≥${Math.round((m.samples.threshold ?? 0.72) * 100)}%`);
  if (m.categories?.length) parts.push(`类型：${m.categories.map(c => PROMOTION_CATEGORIES[c]).join(" / ")}`);
  if (m.heuristics?.length) parts.push(m.heuristics.map(h => HEURISTICS[h]?.label || h).join(" / "));

  if (rule.matchMode === "all" && parts.length > 1) parts.unshift("全部满足");
  if (rule.matchMode === "score") parts.unshift(`加权 ≥${rule.minScore}`);

  if (rule.exclude) {
    const ex = [];
    if (rule.exclude.terms?.length) ex.push(`排除词 ${rule.exclude.terms.length}`);
    if (rule.exclude.regex?.length) ex.push(`排除正则 ${rule.exclude.regex.length}`);
    if (rule.exclude.tags?.length) ex.push(`排除标签 ${rule.exclude.tags.length}`);
    if (rule.exclude.samples?.length) ex.push(`保留样本 ${rule.exclude.samples.length}`);
    if (ex.length) parts.push(ex.join(" / "));
  }

  const f = rule.filters;
  if (f) {
    if (f.duration?.min !== undefined) parts.push(`≥${Math.round((f.duration.min / 60) * 10) / 10}分`);
    if (f.duration?.max !== undefined) parts.push(`≤${Math.round((f.duration.max / 60) * 10) / 10}分`);
    if (f.views?.min !== undefined) parts.push(`播放≥${f.views.min}`);
    if (f.views?.max !== undefined) parts.push(`播放≤${f.views.max}`);
    if (f.danmaku?.min !== undefined) parts.push(`弹幕≥${f.danmaku.min}`);
    if (f.danmaku?.max !== undefined) parts.push(`弹幕≤${f.danmaku.max}`);
    if (f.likeRatio?.min !== undefined) parts.push(`点赞率≥${Math.round(f.likeRatio.min * 1000) / 10}%`);
    if (f.likeRatio?.max !== undefined) parts.push(`点赞率≤${Math.round(f.likeRatio.max * 1000) / 10}%`);
    if (f.scopes?.length) parts.push(f.scopes.map(s => PAGE_SCOPES[s]).join("/"));
  }

  if (rule.action === "quota") parts.push(`配额 ${rule.limit} 条/页`);
  if (rule.priority) parts.push(`优先级 ${rule.priority > 0 ? `+${rule.priority}` : rule.priority}`);
  if (rule.expiresAt !== undefined) {
    parts.push(rule.expiresAt <= now ? "冷却已到期" : `冷却至 ${new Date(rule.expiresAt).toLocaleString("zh-CN")}`);
  }
  return parts.join(" · ");
}

export function normalizeSettings(input = {}) {
  if (!input || typeof input !== "object") input = {};
  const dedupeInput = typeof input.dedupe === "object" && input.dedupe !== null
    ? input.dedupe
    : { enabled: input.dedupe, threshold: input.duplicateThreshold };
  const metaInput = typeof input.metadata === "object" && input.metadata !== null
    ? input.metadata
    : { enabled: input.metadataAssistance };

  return {
    enabled: typeof input.enabled === "boolean" ? input.enabled : true,
    displayMode: input.displayMode === "placeholder" ? "placeholder" : "collapse",
    scopes: Object.fromEntries(
      Object.entries(DEFAULT_SCOPES).map(([key, fallback]) => [
        key,
        typeof input.scopes?.[key] === "boolean" ? input.scopes[key] : fallback
      ])
    ),
    dedupe: {
      enabled: typeof dedupeInput.enabled === "boolean" ? dedupeInput.enabled : true,
      threshold: bound(dedupeInput.threshold, 0.88, 0.72, 0.98),
      windowSize: Math.round(bound(dedupeInput.windowSize, 200, 30, 500))
    },
    promotionCategories: Array.isArray(input.promotionCategories)
      ? [...new Set(input.promotionCategories.filter(c => Object.hasOwn(PROMOTION_CATEGORIES, c)))]
      : [...DEFAULT_PROMOTION_CATEGORIES],
    authorQuota: Math.round(bound(input.authorQuota, 0, 0, 100)),
    watchTimeShield: normalizeWatchTimeShield(input.watchTimeShield),
    learner: normalizeLearnerModel(input.learner),
    metadata: {
      enabled: metaInput.enabled !== false,
      networkIntercept: metaInput.networkIntercept !== false,
      preFilterNetwork: metaInput.preFilterNetwork !== false,
      maxPerPage: Math.round(bound(metaInput.maxPerPage, 80, 10, 200)),
      delayMs: Math.round(bound(metaInput.delayMs, 30, 0, 2000))
    }
  };
}

export function isRuleActive(rule, now = Date.now()) {
  return rule.enabled && (rule.expiresAt === undefined || rule.expiresAt > now);
}

export function defaultState() {
  return validateState({
    schemaVersion: SCHEMA_VERSION,
    settings: normalizeSettings(),
    rules: [
      validateRule({
        id: "preset-music",
        name: "长歌单 / 歌曲串烧",
        action: "block",
        match: { heuristics: ["music-compilation"] }
      }),
      validateRule({
        id: "preset-ad",
        name: "广告与创作推广",
        action: "block",
        match: { heuristics: ["ad-promotion"] }
      })
    ]
  });
}

export function validateState(input) {
  if (!input || typeof input !== "object") {
    fail("规则文件格式不受支持，请选择 FeedSieve 导出的 JSON 文件。", "state", "INVALID_STATE");
  }
  // Transparent lossless migration from legacy v1 configs!
  if (input.schemaVersion === 1) {
    return validateState(migrateV1State(input));
  }
  if (input.schemaVersion !== SCHEMA_VERSION || !Array.isArray(input.rules)) {
    fail("规则文件版本不受支持，请选择 FeedSieve v1 或 v2 导出的文件。", "state", "INVALID_STATE");
  }
  if (input.rules.length > MAX_RULES) {
    fail(`最多支持 ${MAX_RULES} 条规则。`, "rules", "INVALID_STATE");
  }

  const rules = input.rules.map(validateRule);
  if (new Set(rules.map(r => r.id)).size !== rules.length) {
    fail("规则 ID 重复，请检查导入文件。", "rules", "INVALID_STATE");
  }

  const settings = normalizeSettings(input.settings);
  const rawProfiles = input.profiles === undefined
    ? [{ id: "default", name: "默认", settings, ruleEnabled: {} }]
    : input.profiles;

  if (!Array.isArray(rawProfiles) || !rawProfiles.length || rawProfiles.length > MAX_PROFILES) {
    fail(`需要保留 1 到 ${MAX_PROFILES} 个配置档。`, "profiles", "INVALID_STATE");
  }

  const profiles = rawProfiles.map(profile => {
    if (!profile || !cleanText(profile.id, 80) || !cleanText(profile.name, 40)) {
      fail("配置档名称或编号无效。", "profiles", "INVALID_STATE");
    }
    return {
      id: cleanText(profile.id, 80),
      name: cleanText(profile.name, 40),
      settings: normalizeSettings(profile.settings),
      ruleEnabled: Object.fromEntries(rules.map(rule => [rule.id, profile.ruleEnabled?.[rule.id] === true]))
    };
  });

  if (new Set(profiles.map(p => p.id)).size !== profiles.length
    || new Set(profiles.map(p => p.name)).size !== profiles.length) {
    fail("配置档名称或编号重复。", "profiles", "INVALID_STATE");
  }

  const activeProfileId = input.activeProfileId ?? profiles[0].id;
  const active = profiles.find(p => p.id === activeProfileId);
  if (!active) fail("当前配置档不存在。", "activeProfileId", "INVALID_STATE");

  active.settings = settings;
  active.ruleEnabled = Object.fromEntries(rules.map(rule => [rule.id, rule.enabled]));

  return {
    schemaVersion: SCHEMA_VERSION,
    settings,
    rules,
    activeProfileId,
    profiles
  };
}

export function ruleKindTag(rule) {
  const m = rule.match || {};
  const activeKeys = Object.keys(m);
  if (activeKeys.length > 1) return "组合规则";
  const only = activeKeys[0];
  switch (only) {
    case "contentIds": return "内容编号";
    case "authors": return "UP 主";
    case "text": return m.text?.regex?.length && !m.text?.terms?.length ? "正则" : "文本";
    case "tags": return "标签 / 分区";
    case "samples": return "相似标题";
    case "categories": return "特殊类型";
    case "heuristics": return "智能识别";
    default: return "数值条件";
  }
}

export { parseRegexEntry };
