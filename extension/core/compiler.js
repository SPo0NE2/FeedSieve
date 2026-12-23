import { PROMOTION_CATEGORIES, HEURISTICS } from "./catalog.js";
import { isRuleActive } from "./model.js";
import {
  normalizePhrase, normalizeTitle, normalizeTag, normalizeAuthorName,
  compileTerm, matchCompiledTerm, compileRegexList, parseRegexEntry,
  extractEpisodeMarker
} from "./text.js";
import { buildSimilarityProfile, profileSimilarity, TEMPLATE_LABELS } from "./similarity.js";
import { canonicalContentId } from "./video.js";
import { HEURISTIC_EVALUATORS } from "./heuristics.js";
import { parentZoneOf, canonicalZoneToken, isKnownBilibiliZone, resolveZoneName } from "./bilibili-zones.js";

/**
 * Prepares a feed item ONCE for repeated evaluation across all rules and deduplication.
 * Expensive features (normalized fields, tag sets, similarity profile, episode marker)
 * are computed lazily and memoized on the prepared wrapper.
 */
export function prepareItem(item, now = Date.now()) {
  const canonicalId = canonicalContentId(item.videoId);
  const isLive = item.category === "live" || canonicalId.startsWith("live:");
  const normAuthor = normalizeAuthorName(item.authorName);
  const likeRatio = Number.isFinite(item.views) && item.views > 0 && Number.isFinite(item.likes)
    ? item.likes / item.views
    : null;
  const pubAgeHours = Number.isFinite(item.pubdate) && item.pubdate > 0
    ? Math.max(0, (now / 1000 - item.pubdate) / 3600)
    : null;

  const fieldCache = new Map();
  let tagSet;
  let simProfile;
  let episode;
  let authorPrepared;

  return {
    raw: item,
    key: item.key,
    site: item.site || "bilibili",
    scope: item.scope || "home",
    title: item.title || "",
    canonicalId,
    isLive,
    isPromotion: item.isPromotion === true,
    isAd: item.isAd === true,
    isVertical: item.isVertical === true,
    category: item.category || "",
    authorId: item.authorId ? String(item.authorId) : "",
    authorName: item.authorName || "",
    normAuthor,
    duration: Number.isFinite(item.duration) ? item.duration : null,
    views: Number.isFinite(item.views) ? item.views : null,
    danmaku: Number.isFinite(item.danmaku) ? item.danmaku : null,
    likes: Number.isFinite(item.likes) ? item.likes : null,
    likeRatio,
    pubAgeHours,
    tagsReady: item.tagsReady === true,

    getAuthorPrepared() {
      if (!authorPrepared) {
        authorPrepared = {
          phrase: normAuthor,
          compact: normalizeTitle(item.authorName || "")
        };
      }
      return authorPrepared;
    },

    getFieldText(field) {
      let cached = fieldCache.get(field);
      if (!cached) {
        const rawText = String(item[field] || "");
        cached = {
          raw: rawText,
          phrase: normalizePhrase(rawText),
          compact: normalizeTitle(rawText)
        };
        fieldCache.set(field, cached);
      }
      return cached;
    },

    getTagSet() {
      if (!tagSet) {
        tagSet = new Set();
        if (Array.isArray(item.tags)) {
          for (const tag of item.tags) {
            const norm = canonicalZoneToken(tag);
            if (norm) tagSet.add(norm);
            const rawNorm = normalizeTag(tag);
            if (rawNorm) tagSet.add(rawNorm);
          }
        }
        const resolvedZone = resolveZoneName(item.tname, item.tid);
        if (resolvedZone) {
          const zone = canonicalZoneToken(resolvedZone);
          if (zone) tagSet.add(zone);
          const rawZone = normalizeTag(resolvedZone);
          if (rawZone) tagSet.add(rawZone);
          const parent = parentZoneOf(resolvedZone);
          if (parent) tagSet.add(parent);
        }
        if (item.tname && item.tname !== resolvedZone) {
          const rawZone = normalizeTag(item.tname);
          if (rawZone) tagSet.add(rawZone);
        }
      }
      return tagSet;
    },

    getEpisode() {
      if (episode === undefined) {
        episode = extractEpisodeMarker(item.title || "");
      }
      return episode;
    },

    getSimProfile() {
      if (!simProfile) {
        simProfile = buildSimilarityProfile(item.title || "");
      }
      return simProfile;
    }
  };
}

function checkRange(value, range) {
  if (!range) return true;
  if (value === null || value === undefined || !Number.isFinite(value)) return false;
  if (range.min !== undefined && value < range.min) return false;
  if (range.max !== undefined && value > range.max) return false;
  return true;
}

function compileAuthorPatterns(patterns = []) {
  const compiled = [];
  for (const raw of patterns) {
    if (raw.startsWith("/") && raw.lastIndexOf("/") > 0) {
      const parsed = parseRegexEntry(raw);
      if (parsed?.pattern) {
        const list = compileRegexList([parsed]);
        if (list.length) compiled.push({ kind: "regex", regex: list[0].regex, raw });
      }
    } else {
      compiled.push({ kind: "term", term: compileTerm(raw), raw });
    }
  }
  return compiled;
}

/**
 * Compiles a single v2 rule into a fast executable descriptor with precomputed
 * sets, regexes, term matchers, and similarity profiles.
 */
export function compileRule(rule, orderIndex = 0) {
  const m = rule.match || {};
  const f = rule.filters || null;
  const ex = rule.exclude || null;

  const scopes = f?.scopes?.length ? new Set(f.scopes) : null;
  const contentIds = m.contentIds?.length ? new Set(m.contentIds.map(canonicalContentId)) : null;

  const authorUids = m.authors?.uids?.length ? new Set(m.authors.uids) : null;
  const authorNames = m.authors?.names?.length ? new Set(m.authors.names.map(normalizeAuthorName)) : null;
  const authorPatterns = m.authors?.patterns?.length ? compileAuthorPatterns(m.authors.patterns) : null;
  const hasAuthors = Boolean(authorUids || authorNames || authorPatterns?.length);

  const text = m.text && (m.text.terms?.length || m.text.regex?.length)
    ? {
        mode: m.text.mode === "all" ? "all" : "any",
        fields: m.text.fields?.length ? m.text.fields : ["title"],
        terms: (m.text.terms || []).map(compileTerm),
        regex: compileRegexList(m.text.regex || [])
      }
    : null;

  const tags = m.tags?.include?.length
    ? {
        mode: m.tags.mode === "all" ? "all" : "any",
        include: [...new Set(m.tags.include.map(canonicalZoneToken).filter(Boolean))]
      }
    : null;

  const samples = m.samples?.positive?.length
    ? {
        threshold: m.samples.threshold ?? 0.72,
        positive: m.samples.positive.map((raw, idx) => ({
          index: idx,
          raw,
          profile: buildSimilarityProfile(raw)
        }))
      }
    : null;

  const categories = m.categories?.length ? new Set(m.categories) : null;

  const heuristics = m.heuristics?.length
    ? m.heuristics
        .filter(id => Object.hasOwn(HEURISTIC_EVALUATORS, id))
        .map(id => ({ id, label: HEURISTICS[id]?.label || id, ...HEURISTIC_EVALUATORS[id] }))
    : null;

  const exclude = ex
    ? {
        terms: (ex.terms || []).map(compileTerm),
        regex: compileRegexList(ex.regex || []),
        tags: ex.tags?.length ? new Set(ex.tags.map(canonicalZoneToken).filter(Boolean)) : null,
        samples: ex.samples?.length
          ? ex.samples.map(raw => ({ raw, profile: buildSimilarityProfile(raw) }))
          : null,
        sampleThreshold: ex.sampleThreshold ?? 0.72
      }
    : null;

  const weights = {
    contentIds: rule.weights?.contentIds ?? 3,
    authors: rule.weights?.authors ?? 2,
    text: rule.weights?.text ?? 1,
    tags: rule.weights?.tags ?? 1,
    samples: rule.weights?.samples ?? 1,
    categories: rule.weights?.categories ?? 2,
    heuristics: rule.weights?.heuristics ?? 2
  };

  const activeClauses = [];
  if (contentIds) activeClauses.push("contentIds");
  if (hasAuthors) activeClauses.push("authors");
  if (text) activeClauses.push("text");
  if (tags) activeClauses.push("tags");
  if (samples) activeClauses.push("samples");
  if (categories) activeClauses.push("categories");
  if (heuristics) activeClauses.push("heuristics");

  const usesTags = Boolean(
    tags
    || exclude?.tags?.size
    || heuristics?.some(h => h.id === "music-compilation" || h.id === "long-recap-spam")
  );
  const usesPartition = Boolean(
    tags?.include?.some(isKnownBilibiliZone)
    || (exclude?.tags?.size && [...exclude.tags].some(isKnownBilibiliZone))
    || heuristics?.some(h => h.id === "music-compilation")
  );
  const usesOnlyPartitions = Boolean(
    usesPartition
    && (!tags || tags.include.every(isKnownBilibiliZone))
    && (!exclude?.tags?.size || [...exclude.tags].every(isKnownBilibiliZone))
    && !heuristics?.length
  );

  // Determine if this rule can be placed into an O(1) / inverted index instead of linear scan
  let indexKind = null;
  if (activeClauses.length === 1 && !exclude && rule.matchMode !== "score") {
    const only = activeClauses[0];
    if (only === "contentIds") indexKind = "contentIds";
    else if (only === "authors" && authorUids && !authorNames && !authorPatterns?.length) indexKind = "authorUids";
    else if (only === "authors" && authorNames && !authorUids && !authorPatterns?.length) indexKind = "authorNames";
    else if (only === "categories") indexKind = "categories";
    else if (only === "samples" && samples?.positive?.every(s => s.profile.topGrams.length > 0 || s.profile.templates?.length > 0)) indexKind = "samples";
    else if (
      only === "text" && text && text.mode === "any" && text.regex.length === 0
      && text.fields.length === 1 && text.fields[0] === "title"
      && text.terms.length > 0 && text.terms.every(t => !t.hasLatin && t.compact.length >= 2)
    ) {
      indexKind = "titleTerms";
    }
  }

  return {
    rule,
    id: rule.id,
    name: rule.name,
    action: rule.action,
    priority: rule.priority || 0,
    order: orderIndex,
    limit: rule.limit,
    matchMode: rule.matchMode || "any",
    minScore: rule.minScore ?? 2,
    scopes,
    filters: f,
    contentIds,
    authorUids,
    authorNames,
    authorPatterns,
    hasAuthors,
    text,
    tags,
    samples,
    categories,
    heuristics,
    exclude,
    weights,
    activeClauses,
    usesTags,
    usesPartition,
    usesOnlyPartitions,
    indexKind
  };
}

/**
 * Checks O(1) structural and numeric pre-filters before running text/similarity matchers.
 */
export function passesFilters(prepared, compiled) {
  if (compiled.scopes && !compiled.scopes.has(prepared.scope)) return false;
  const f = compiled.filters;
  if (!f) return true;
  if (f.duration && !checkRange(prepared.duration, f.duration)) return false;
  if (f.views && !checkRange(prepared.views, f.views)) return false;
  if (f.danmaku && !checkRange(prepared.danmaku, f.danmaku)) return false;
  if (f.likeRatio && !checkRange(prepared.likeRatio, f.likeRatio)) return false;
  if (f.pubAgeHours && !checkRange(prepared.pubAgeHours, f.pubAgeHours)) return false;
  return true;
}

function checkExcluded(prepared, compiled) {
  const ex = compiled.exclude;
  if (!ex) return null;

  if (ex.terms.length || ex.regex.length) {
    const fields = compiled.text?.fields || ["title"];
    for (const field of fields) {
      const ft = prepared.getFieldText(field);
      if (!ft.phrase) continue;
      for (const term of ex.terms) {
        if (matchCompiledTerm(ft, term)) return `排除词「${term.raw}」`;
      }
      for (const rx of ex.regex) {
        if (rx.regex.test(ft.phrase)) return `排除正则 ${rx.raw}`;
      }
    }
  }

  if (ex.tags?.size) {
    const itemTags = prepared.getTagSet();
    for (const tag of ex.tags) {
      if (itemTags.has(tag)) return `排除标签「${tag}」`;
    }
    // Safety invariant: wait if exclude.tags needs tags or partition that hasn't arrived yet!
    const needsZoneEx = [...ex.tags].some(isKnownBilibiliZone) && !prepared.raw.tname;
    const needsTagEx = [...ex.tags].some(t => !isKnownBilibiliZone(t)) && !prepared.tagsReady && !prepared.raw.tags?.length;
    if (needsZoneEx || needsTagEx) {
      return "__PENDING_TAGS__";
    }
  }

  if (ex.samples?.length) {
    const itemProfile = prepared.getSimProfile();
    for (const sample of ex.samples) {
      const sim = profileSimilarity(itemProfile, sample.profile, ex.sampleThreshold);
      if (sim >= ex.sampleThreshold) {
        return `保留样本相似度 ${Math.round(sim * 100)}%`;
      }
    }
  }

  return null;
}

function evalTextClause(prepared, textCfg) {
  const fields = textCfg.fields;
  const matchedTerms = [];
  const matchedRegex = [];

  for (const term of textCfg.terms) {
    let hit = false;
    for (const field of fields) {
      const ft = prepared.getFieldText(field);
      if (ft.compact && matchCompiledTerm(ft, term)) {
        hit = true;
        break;
      }
    }
    if (hit) matchedTerms.push(term.raw);
    else if (textCfg.mode === "all") return null;
  }

  for (const rx of textCfg.regex) {
    let hit = false;
    for (const field of fields) {
      const ft = prepared.getFieldText(field);
      if (ft.phrase && rx.regex.test(ft.phrase)) {
        hit = true;
        break;
      }
    }
    if (hit) matchedRegex.push(rx.raw);
    else if (textCfg.mode === "all") return null;
  }

  const totalHits = matchedTerms.length + matchedRegex.length;
  const totalReq = textCfg.terms.length + textCfg.regex.length;
  const ok = textCfg.mode === "all" ? totalHits === totalReq : totalHits > 0;
  if (!ok) return null;

  const bits = [];
  if (matchedTerms.length) bits.push(`文本：${matchedTerms.join("、")}`);
  if (matchedRegex.length) bits.push(`正则：${matchedRegex.join("、")}`);
  return bits.join(" + ");
}

function evalAuthorClause(prepared, compiled) {
  if (compiled.authorUids && prepared.authorId && compiled.authorUids.has(prepared.authorId)) {
    return `UP 主：${prepared.authorName || prepared.authorId}`;
  }
  if (compiled.authorNames && prepared.normAuthor && compiled.authorNames.has(prepared.normAuthor)) {
    return `UP 主：${prepared.authorName}`;
  }
  if (compiled.authorPatterns?.length && prepared.normAuthor) {
    const ap = prepared.getAuthorPrepared();
    for (const pat of compiled.authorPatterns) {
      if (pat.kind === "regex" && pat.regex.test(ap.phrase)) {
        return `UP 主模式：${prepared.authorName} (${pat.raw})`;
      }
      if (pat.kind === "term" && matchCompiledTerm(ap, pat.term)) {
        return `UP 主模式：${prepared.authorName} (${pat.raw})`;
      }
    }
  }
  return null;
}

function evalTagsClause(prepared, tagsCfg) {
  const itemTags = prepared.getTagSet();
  if (!itemTags.size) return null;
  const matched = [];
  for (const tag of tagsCfg.include) {
    if (itemTags.has(tag)) matched.push(tag);
    else if (tagsCfg.mode === "all") return null;
  }
  const ok = tagsCfg.mode === "all" ? matched.length === tagsCfg.include.length : matched.length > 0;
  return ok ? `标签/分区：${matched.join("、")}` : null;
}

function evalSamplesClause(prepared, samplesCfg) {
  const itemProfile = prepared.getSimProfile();
  let best = null;
  for (const sample of samplesCfg.positive) {
    const sim = profileSimilarity(itemProfile, sample.profile, samplesCfg.threshold, {
      allowTemplate: true,
      duration: prepared.duration
    });
    if (sim >= samplesCfg.threshold && (!best || sim > best.sim)) {
      const sharedTpl = itemProfile.templates?.find(t => sample.profile.templates?.includes(t)) || "";
      const tplAllowed = sharedTpl && (sharedTpl !== "__tpl:season-range" || prepared.duration === null || prepared.duration >= 1200);
      best = { index: sample.index, sim, sharedTpl: tplAllowed ? sharedTpl : "" };
    }
  }
  if (!best) return null;
  if (best.sharedTpl && TEMPLATE_LABELS[best.sharedTpl]) {
    return `样本 ${best.index + 1} 同类标题匹配（${TEMPLATE_LABELS[best.sharedTpl]}）`;
  }
  return `样本 ${best.index + 1} 相似度 ${Math.round(best.sim * 100)}%`;
}

function evalHeuristicsClause(prepared, heuristics) {
  for (const h of heuristics) {
    const reason = h.match(prepared.raw);
    if (reason) return reason;
  }
  return null;
}

/**
 * Evaluates a single compiled rule against a prepared item.
 * Returns `{ matched: boolean, reason: string, score?: number, excludedBy?: string }`.
 */
export function evaluateCompiledRule(prepared, compiled, { detailed = false } = {}) {
  if (!passesFilters(prepared, compiled)) {
    return detailed ? { matched: false, reason: "", skipped: "filters" } : null;
  }

  const excludedBy = checkExcluded(prepared, compiled);
  if (excludedBy) {
    return detailed ? { matched: false, reason: "", excludedBy } : null;
  }

  // Numeric-filter-only rule (no match clauses)
  if (!compiled.activeClauses.length) {
    const reason = "满足数值筛选条件";
    return detailed ? { matched: true, reason, clauses: [reason] } : reason;
  }

  const mode = compiled.matchMode;
  const reasons = [];
  let score = 0;

  for (const clause of compiled.activeClauses) {
    let hitReason = null;
    if (clause === "contentIds") {
      if (prepared.canonicalId && compiled.contentIds.has(prepared.canonicalId)) {
        hitReason = `内容编号：${prepared.canonicalId}`;
      }
    } else if (clause === "authors") {
      hitReason = evalAuthorClause(prepared, compiled);
    } else if (clause === "text") {
      hitReason = evalTextClause(prepared, compiled.text);
    } else if (clause === "tags") {
      hitReason = evalTagsClause(prepared, compiled.tags);
    } else if (clause === "samples") {
      hitReason = evalSamplesClause(prepared, compiled.samples);
    } else if (clause === "categories") {
      if (prepared.isPromotion && compiled.categories.has(prepared.category)) {
        hitReason = `特殊推荐：${PROMOTION_CATEGORIES[prepared.category]}`;
      } else if (compiled.categories.has("ad") && prepared.isAd) {
        hitReason = `特殊推荐：${PROMOTION_CATEGORIES.ad}`;
      } else if (compiled.categories.has("vertical") && prepared.isVertical) {
        hitReason = `特殊推荐：${PROMOTION_CATEGORIES.vertical}`;
      }
    } else if (clause === "heuristics") {
      hitReason = evalHeuristicsClause(prepared, compiled.heuristics);
    }

    if (hitReason) {
      reasons.push(hitReason);
      if (mode === "any" && !detailed) {
        return hitReason;
      }
      if (mode === "score") {
        score += compiled.weights[clause] || 1;
        if (!detailed && score >= compiled.minScore) {
          return `${reasons.join(" + ")}（评分 ${Math.round(score * 10) / 10}）`;
        }
      }
    } else if (mode === "all") {
      return detailed ? { matched: false, reason: "", missingClause: clause } : null;
    }
  }

  if (mode === "any") {
    const matched = reasons.length > 0;
    const reason = reasons.join(" + ");
    return detailed ? { matched, reason, clauses: reasons } : (matched ? reason : null);
  }
  if (mode === "all") {
    const matched = reasons.length === compiled.activeClauses.length;
    const reason = reasons.join(" + ");
    return detailed ? { matched, reason, clauses: reasons } : (matched ? reason : null);
  }
  // score mode
  const matched = score >= compiled.minScore;
  const reason = matched ? `${reasons.join(" + ")}（评分 ${Math.round(score * 10) / 10}）` : "";
  return detailed ? { matched, reason, score, minScore: compiled.minScore, clauses: reasons } : (matched ? reason : null);
}

/**
 * Determines independently whether a compiled rule still needs async `tags` and/or `tname` (partition)
 * for a prepared item. Never lets `tagsReady=true` suppress a missing `tname` lookup!
 */
export function compiledRuleNeedsMetadata(prepared, compiled) {
  const none = { needTags: false, needZone: false };
  if ((!compiled.usesTags && !compiled.usesPartition) || prepared.isPromotion) return none;
  if (!/^(?:BV[a-zA-Z0-9]{10}|av\d+)$/u.test(prepared.canonicalId)) return none;
  if (!passesFilters(prepared, compiled)) return none;

  const missingTags = !prepared.tagsReady;
  const missingZone = !prepared.raw.tname;
  if (!missingTags && !missingZone) return none;

  // If already excluded by title/sample (without needing tags/zone), no point fetching
  if (compiled.exclude) {
    const exWithoutTags = { ...compiled, exclude: { ...compiled.exclude, tags: null } };
    if (checkExcluded(prepared, exWithoutTags)) return none;
  }

  // If rule has matchMode === "all", check whether all non-tag clauses already match
  if (compiled.matchMode === "all") {
    for (const clause of compiled.activeClauses) {
      if (clause === "tags" || clause === "heuristics") continue;
      const single = { ...compiled, activeClauses: [clause], exclude: null, matchMode: "all" };
      if (!evaluateCompiledRule(prepared, single)) return none;
    }
  }

  // If rule ONLY has exclude.tags (not include tags/heuristics), only fetch if positive clauses already match
  if (!compiled.tags && !compiled.heuristics && compiled.exclude?.tags?.size) {
    const withoutExcludeTags = { ...compiled, exclude: { ...compiled.exclude, tags: null } };
    if (!evaluateCompiledRule(prepared, withoutExcludeTags)) return none;
  }

  let needTags = false;
  let needZone = false;

  if (compiled.heuristics?.length) {
    if (missingTags && compiled.heuristics.some(h => h.needsTags(prepared.raw))) needTags = true;
    if (missingZone && compiled.heuristics.some(h => h.needsZone?.(prepared.raw))) needZone = true;
  }

  if (compiled.tags) {
    const hasZoneTarget = compiled.tags.include.some(isKnownBilibiliZone);
    const hasNonZoneTarget = compiled.tags.include.some(t => !isKnownBilibiliZone(t));
    if (missingZone && hasZoneTarget) needZone = true;
    // Also fetch tags for non-zone targets (or if user wrote a zone name that might also appear as a public tag)
    if (missingTags && (hasNonZoneTarget || !hasZoneTarget)) needTags = true;
  }

  if (compiled.exclude?.tags?.size) {
    const exList = [...compiled.exclude.tags];
    if (missingZone && exList.some(isKnownBilibiliZone)) needZone = true;
    if (missingTags && exList.some(t => !isKnownBilibiliZone(t))) needTags = true;
  }

  return { needTags, needZone };
}

/**
 * Backwards-compatible boolean helper: true if a compiled rule needs either tags or partition.
 */
export function compiledRuleNeedsTags(prepared, compiled) {
  const req = compiledRuleNeedsMetadata(prepared, compiled);
  return req.needTags || req.needZone;
}

function createActionBucket() {
  return {
    contentIds: new Map(),
    authorUids: new Map(),
    authorNames: new Map(),
    categories: new Map(),
    titleBigrams: new Map(),
    samplePostings: new Map(),
    general: [],
    indexedCount: 0,
    tagRules: []
  };
}

function addToIndex(map, key, compiled) {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  list.push(compiled);
}

function sortPriority(a, b) {
  return b.priority - a.priority || a.order - b.order;
}

const compiledCache = new WeakMap();

/**
 * Compiles all active rules in `state` into O(1) hash buckets + sorted general rule lists.
 * Cached by `state` object reference until the earliest cooldown expiration.
 */
export function compileRuleset(state, now = Date.now()) {
  const cached = compiledCache.get(state);
  if (cached && (cached.nextExpiry === Infinity || now < cached.nextExpiry)) {
    return cached.ruleset;
  }

  const buckets = {
    allow: createActionBucket(),
    block: createActionBucket(),
    quota: createActionBucket()
  };

  let nextExpiry = Infinity;
  let activeRuleCount = 0;
  let indexedRuleCount = 0;
  const tagAwareAllow = [];
  const tagAwareOther = [];
  let hasPartitionRules = false;

  state.rules.forEach((rule, index) => {
    if (!rule.enabled) return;
    if (rule.expiresAt !== undefined) {
      if (rule.expiresAt <= now) return;
      if (rule.expiresAt < nextExpiry) nextExpiry = rule.expiresAt;
    }

    const compiled = compileRule(rule, index);
    activeRuleCount += 1;

    const bucket = buckets[rule.action];
    if (compiled.usesTags) {
      bucket.tagRules.push(compiled);
      if (rule.action === "allow") tagAwareAllow.push(compiled);
      else tagAwareOther.push(compiled);
    }
    if (compiled.usesPartition) hasPartitionRules = true;

    if (compiled.indexKind === "contentIds") {
      for (const cid of compiled.contentIds) addToIndex(bucket.contentIds, cid, compiled);
      bucket.indexedCount += 1;
      indexedRuleCount += 1;
    } else if (compiled.indexKind === "authorUids") {
      for (const uid of compiled.authorUids) addToIndex(bucket.authorUids, uid, compiled);
      bucket.indexedCount += 1;
      indexedRuleCount += 1;
    } else if (compiled.indexKind === "authorNames") {
      for (const name of compiled.authorNames) addToIndex(bucket.authorNames, name, compiled);
      bucket.indexedCount += 1;
      indexedRuleCount += 1;
    } else if (compiled.indexKind === "categories") {
      for (const cat of compiled.categories) addToIndex(bucket.categories, cat, compiled);
      bucket.indexedCount += 1;
      indexedRuleCount += 1;
    } else if (compiled.indexKind === "titleTerms") {
      const prefixes = new Set();
      for (const term of compiled.text.terms) prefixes.add(term.compact.slice(0, 2));
      for (const bi of prefixes) addToIndex(bucket.titleBigrams, bi, compiled);
      bucket.indexedCount += 1;
      indexedRuleCount += 1;
    } else if (compiled.indexKind === "samples") {
      const grams = new Set();
      for (const s of compiled.samples.positive) {
        for (const g of s.profile.topGrams) grams.add(g);
        for (const t of s.profile.templates || []) grams.add(t);
      }
      for (const g of grams) addToIndex(bucket.samplePostings, g, compiled);
      bucket.indexedCount += 1;
      indexedRuleCount += 1;
    } else {
      bucket.general.push(compiled);
    }
  });

  // Sort every bucket by priority DESC, then original order ASC
  for (const bucket of Object.values(buckets)) {
    bucket.general.sort(sortPriority);
    for (const list of bucket.contentIds.values()) list.sort(sortPriority);
    for (const list of bucket.authorUids.values()) list.sort(sortPriority);
    for (const list of bucket.authorNames.values()) list.sort(sortPriority);
    for (const list of bucket.categories.values()) list.sort(sortPriority);
    for (const list of bucket.titleBigrams.values()) list.sort(sortPriority);
    for (const list of bucket.samplePostings.values()) list.sort(sortPriority);
  }

  const ruleset = {
    state,
    settings: state.settings,
    promotionCategorySet: new Set(state.settings.promotionCategories || []),
    buckets,
    activeRuleCount,
    indexedRuleCount,
    hasTagRules: tagAwareAllow.length > 0 || tagAwareOther.length > 0,
    hasPartitionRules,
    tagAwareAllow,
    tagAwareOther,
    nextExpiry
  };

  compiledCache.set(state, { nextExpiry, ruleset });
  return ruleset;
}
