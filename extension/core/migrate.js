import { SCHEMA_VERSION, PAGE_SCOPES, DEFAULT_PROMOTION_CATEGORIES } from "./catalog.js";
import { cleanText, bound, terms, sampleTitles } from "./text.js";
import { canonicalContentId, contentIdFromInput, authorIdFromLink } from "./video.js";

function convertConditionsToFilters(conditions) {
  if (!conditions || typeof conditions !== "object") return undefined;
  const filters = {};
  if (Array.isArray(conditions.scopes) && conditions.scopes.length
    && conditions.scopes.length < Object.keys(PAGE_SCOPES).length) {
    filters.scopes = [...new Set(conditions.scopes.filter(s => Object.hasOwn(PAGE_SCOPES, s)))];
  }
  const duration = {};
  if (Number.isFinite(Number(conditions.minDuration))) duration.min = Math.round(Number(conditions.minDuration));
  if (Number.isFinite(Number(conditions.maxDuration))) duration.max = Math.round(Number(conditions.maxDuration));
  if (Object.keys(duration).length) filters.duration = duration;
  return Object.keys(filters).length ? filters : undefined;
}

/**
 * Losslessly migrates a single v1 rule into the unified v2 rule model.
 */
export function migrateV1Rule(old) {
  if (!old || typeof old !== "object") throw new Error("旧规则数据无效。");
  const base = {
    id: cleanText(old.id, 80) || crypto.randomUUID(),
    name: cleanText(old.name, 100),
    enabled: old.enabled !== false,
    action: ["allow", "quota"].includes(old.action) ? old.action : "block",
    priority: 0,
    matchMode: "any",
    match: {}
  };
  if (base.action === "quota" && old.limit !== undefined) base.limit = old.limit;
  if (base.action === "block" && old.expiresAt !== undefined) base.expiresAt = old.expiresAt;

  const filters = convertConditionsToFilters(old.conditions);
  if (filters) base.filters = filters;

  switch (old.type) {
    case "keywords": {
      const kw = terms(old.keywords);
      if (kw.length) {
        base.match.text = { terms: kw, mode: old.match === "all" ? "all" : "any", fields: ["title"] };
      }
      const ex = terms(old.exclude);
      if (ex.length) base.exclude = { terms: ex };
      break;
    }
    case "author": {
      const authors = {};
      const uid = authorIdFromLink(old.authorId) || cleanText(old.authorId, 24);
      const name = cleanText(old.authorName, 100);
      if (uid) authors.uids = [uid];
      else if (name) authors.names = [name];
      base.match.authors = authors;
      break;
    }
    case "video": {
      const vid = canonicalContentId(contentIdFromInput(old.videoId));
      if (vid) base.match.contentIds = [vid];
      break;
    }
    case "similar": {
      const sample = cleanText(old.sampleTitle);
      base.match.samples = {
        positive: sample ? [sample] : [],
        threshold: bound(old.threshold, 0.72, 0.5, 0.98)
      };
      break;
    }
    case "content-group": {
      const positive = Array.isArray(old.samples) && old.samples.length ? sampleTitles(old.samples) : [];
      const kw = terms(old.keywords);
      const ex = terms(old.exclude);
      if (positive.length) {
        base.match.samples = { positive, threshold: bound(old.threshold, 0.72, 0.5, 0.98) };
      }
      if (kw.length) {
        base.match.text = { terms: kw, mode: "any", fields: ["title"] };
      }
      if (ex.length) base.exclude = { terms: ex };
      break;
    }
    case "topic": {
      base.matchMode = old.evidenceMatch === "all" ? "all" : "any";
      const kw = terms(old.keywords);
      const tagList = terms(old.tags);
      const positive = Array.isArray(old.samples) && old.samples.length ? sampleTitles(old.samples) : [];
      if (kw.length) base.match.text = { terms: kw, mode: old.keywordMatch === "all" ? "all" : "any", fields: ["title"] };
      if (tagList.length) base.match.tags = { include: tagList, mode: old.tagMatch === "all" ? "all" : "any" };
      if (positive.length) base.match.samples = { positive, threshold: bound(old.threshold, 0.72, 0.5, 0.98) };

      const exclude = {};
      const exTerms = terms(old.exclude);
      const exTags = terms(old.excludeTags);
      const negSamples = Array.isArray(old.negativeSamples) && old.negativeSamples.length ? sampleTitles(old.negativeSamples) : [];
      if (exTerms.length) exclude.terms = exTerms;
      if (exTags.length) exclude.tags = exTags;
      if (negSamples.length) {
        exclude.samples = negSamples;
        exclude.sampleThreshold = bound(old.threshold, 0.72, 0.5, 0.98);
      }
      if (Object.keys(exclude).length) base.exclude = exclude;
      break;
    }
    case "promotion-category": {
      base.match.categories = Array.isArray(old.categories) ? [...old.categories] : [];
      break;
    }
    case "music-compilation": {
      base.match.heuristics = ["music-compilation"];
      break;
    }
    default:
      throw new Error(`无法迁移未知的旧规则类型：${old.type}`);
  }
  return base;
}

function migrateV1Settings(old = {}) {
  if (!old || typeof old !== "object") old = {};
  return {
    enabled: typeof old.enabled === "boolean" ? old.enabled : true,
    displayMode: old.displayMode === "placeholder" ? "placeholder" : "collapse",
    scopes: old.scopes && typeof old.scopes === "object" ? { ...old.scopes } : undefined,
    dedupe: {
      enabled: typeof old.dedupe === "boolean" ? old.dedupe : true,
      threshold: bound(old.duplicateThreshold, 0.88, 0.72, 0.98),
      windowSize: 200
    },
    promotionCategories: Array.isArray(old.promotionCategories)
      ? [...old.promotionCategories]
      : [...DEFAULT_PROMOTION_CATEGORIES],
    authorQuota: Math.round(bound(old.authorQuota, 0, 0, 100)),
    metadata: {
      enabled: old.metadataAssistance === true,
      networkIntercept: true,
      preFilterNetwork: false,
      maxPerPage: 60,
      delayMs: 350
    }
  };
}

/**
 * Losslessly migrates an entire v1 state payload (settings, rules, all profiles) to v2.
 */
export function migrateV1State(input) {
  if (!input || input.schemaVersion !== 1 || !Array.isArray(input.rules)) {
    throw new Error("不是有效的 FeedSieve v1 配置文件。");
  }
  const rules = input.rules.map(migrateV1Rule);
  const settings = migrateV1Settings(input.settings);
  const profiles = Array.isArray(input.profiles) && input.profiles.length
    ? input.profiles.map(profile => ({
        id: profile.id,
        name: profile.name,
        settings: migrateV1Settings(profile.settings),
        ruleEnabled: profile.ruleEnabled && typeof profile.ruleEnabled === "object" ? { ...profile.ruleEnabled } : {}
      }))
    : [{ id: "default", name: "默认", settings, ruleEnabled: Object.fromEntries(rules.map(r => [r.id, r.enabled])) }];

  return {
    schemaVersion: SCHEMA_VERSION,
    settings,
    rules,
    activeProfileId: input.activeProfileId ?? profiles[0].id,
    profiles
  };
}
