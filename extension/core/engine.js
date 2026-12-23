import { PROMOTION_CATEGORIES } from "./catalog.js";
import { NearDuplicateIndex } from "./similarity.js";
import { evaluateWatchTimeShield } from "./watch-time-shield.js";
import { evaluateLearner, learnerMetadataNeeds } from "./learner.js";
import {
  prepareItem, compileRuleset, evaluateCompiledRule,
  compiledRuleNeedsMetadata, compiledRuleNeedsTags, passesFilters
} from "./compiler.js";

export { normalizeTitle, normalizePhrase, parseDuration, parseCompactNumber, extractEpisodeMarker } from "./text.js";
export { titleSimilarity, buildSimilarityProfile, detectTitleTemplates, TEMPLATE_LABELS } from "./similarity.js";
export { musicCompilationEvidence, adPromotionEvidence, clickbaitMarketingEvidence, longRecapSpamEvidence } from "./heuristics.js";
export { evaluateWatchTimeShield, analyzeFeedDiagnostics, SHIELD_PRESETS } from "./watch-time-shield.js";
export { extractItemFeatures, scoreWithLearner, evaluateLearner, trainLearner, summarizeLearnedFeatures } from "./learner.js";
export { compileRuleset, prepareItem } from "./compiler.js";

function findBestBucketMatch(prepared, bucket) {
  let best = null;
  let bestReason = "";

  const considerList = list => {
    if (!list) return;
    for (const compiled of list) {
      if (best && (compiled.priority < best.priority || (compiled.priority === best.priority && compiled.order > best.order))) {
        break; // list is sorted by priority DESC, order ASC
      }
      if (!passesFilters(prepared, compiled)) continue;
      // Indexed single-clause rules with no exclusions already match by key!
      const reason = evaluateCompiledRule(prepared, compiled);
      if (reason) {
        best = compiled;
        bestReason = reason;
        break;
      }
    }
  };

  if (prepared.canonicalId) considerList(bucket.contentIds.get(prepared.canonicalId));
  if (prepared.authorId) considerList(bucket.authorUids.get(prepared.authorId));
  if (prepared.normAuthor) considerList(bucket.authorNames.get(prepared.normAuthor));
  if (prepared.isPromotion && prepared.category) considerList(bucket.categories.get(prepared.category));
  if (prepared.isAd) considerList(bucket.categories.get("ad"));
  if (prepared.isVertical) considerList(bucket.categories.get("vertical"));

  // Inverted 2-gram prefix index for pure CJK title keyword rules
  if (bucket.titleBigrams.size > 0) {
    const compact = prepared.getFieldText("title").compact;
    if (compact.length >= 2) {
      const checked = new Set();
      for (let i = 0; i <= compact.length - 2; i += 1) {
        const list = bucket.titleBigrams.get(compact.slice(i, i + 2));
        if (!list) continue;
        for (const compiled of list) {
          if (checked.has(compiled)) continue;
          checked.add(compiled);
          if (best && (compiled.priority < best.priority || (compiled.priority === best.priority && compiled.order > best.order))) {
            continue;
          }
          const reason = evaluateCompiledRule(prepared, compiled);
          if (reason) {
            best = compiled;
            bestReason = reason;
          }
        }
      }
    }
  }

  // Inverted top-gram + structural-template index for pure similarity-sample rules
  if (bucket.samplePostings.size > 0) {
    const profile = prepared.getSimProfile();
    const candidates = new Set();

    if (profile.templates?.length) {
      for (let i = 0; i < profile.templates.length; i += 1) {
        const list = bucket.samplePostings.get(profile.templates[i]);
        if (!list) continue;
        for (let j = 0; j < list.length; j += 1) candidates.add(list[j]);
      }
    }

    if (profile.topGrams.length > 0) {
      for (let i = 0; i < profile.topGrams.length; i += 1) {
        const list = bucket.samplePostings.get(profile.topGrams[i]);
        if (!list) continue;
        for (let j = 0; j < list.length; j += 1) candidates.add(list[j]);
      }
    }

    for (const compiled of candidates) {
      if (best && (compiled.priority < best.priority || (compiled.priority === best.priority && compiled.order > best.order))) {
        continue;
      }
      const reason = evaluateCompiledRule(prepared, compiled);
      if (reason) {
        best = compiled;
        bestReason = reason;
      }
    }
  }

  for (const compiled of bucket.general) {
    if (best && (compiled.priority < best.priority || (compiled.priority === best.priority && compiled.order > best.order))) {
      break;
    }
    const reason = evaluateCompiledRule(prepared, compiled);
    if (reason) {
      best = compiled;
      bestReason = reason;
      break;
    }
  }

  return best
    ? { action: best.action, ruleId: best.id, ruleName: best.name, reason: bestReason, priority: best.priority }
    : null;
}

function findAllQuotaMatches(prepared, bucket) {
  const matched = [];
  const seen = new Set();

  const scanList = list => {
    if (!list) return;
    for (const compiled of list) {
      if (seen.has(compiled.id)) continue;
      const reason = evaluateCompiledRule(prepared, compiled);
      if (reason) {
        seen.add(compiled.id);
        matched.push(compiled);
      }
    }
  };

  if (prepared.canonicalId) scanList(bucket.contentIds.get(prepared.canonicalId));
  if (prepared.authorId) scanList(bucket.authorUids.get(prepared.authorId));
  if (prepared.normAuthor) scanList(bucket.authorNames.get(prepared.normAuthor));
  if (prepared.isPromotion && prepared.category) scanList(bucket.categories.get(prepared.category));
  if (prepared.isAd) scanList(bucket.categories.get("ad"));
  if (prepared.isVertical) scanList(bucket.categories.get("vertical"));
  if (bucket.titleBigrams.size > 0) {
    const compact = prepared.getFieldText("title").compact;
    for (let i = 0; i <= compact.length - 2; i += 1) {
      scanList(bucket.titleBigrams.get(compact.slice(i, i + 2)));
    }
  }
  if (bucket.samplePostings.size > 0) {
    const profile = prepared.getSimProfile();
    for (let i = 0; i < (profile.templates?.length || 0); i += 1) {
      scanList(bucket.samplePostings.get(profile.templates[i]));
    }
    for (let i = 0; i < profile.topGrams.length; i += 1) {
      scanList(bucket.samplePostings.get(profile.topGrams[i]));
    }
  }
  scanList(bucket.general);

  return matched;
}

/**
 * Evaluates a single item against allow and block rules (stateless, no dedupe/quota).
 */
export function evaluateItem(item, stateOrCompiled, now = Date.now()) {
  const ruleset = stateOrCompiled?.buckets ? stateOrCompiled : compileRuleset(stateOrCompiled, now);
  const prepared = item?.raw ? item : prepareItem(item, now);

  const allowed = findBestBucketMatch(prepared, ruleset.buckets.allow);
  if (allowed) return allowed;

  const blocked = findBestBucketMatch(prepared, ruleset.buckets.block);
  if (blocked) return blocked;

  return { action: "keep", reason: "" };
}

/**
 * Checks whether a single item still needs async tag lookup.
 */
export function needsMetadata(item, stateOrCompiled, temporaryAllowed = new Set(), now = Date.now()) {
  const ruleset = stateOrCompiled?.buckets ? stateOrCompiled : compileRuleset(stateOrCompiled, now);
  if (!ruleset.settings.enabled || !ruleset.settings.metadata?.enabled || (!ruleset.hasTagRules && !ruleset.hasPartitionRules)) return false;
  if (temporaryAllowed.has(item.key)) return false;

  const prepared = item?.raw ? item : prepareItem(item, now);
  if (prepared.isPromotion || !/^(?:BV[a-zA-Z0-9]{10}|av\d+)$/u.test(prepared.canonicalId)) {
    return false;
  }

  const base = evaluateItem(prepared, ruleset, now);
  if (base.action === "allow") return false;
  if (base.action === "block") {
    return ruleset.tagAwareAllow.some(c => compiledRuleNeedsTags(prepared, c));
  }
  return ruleset.tagAwareAllow.some(c => compiledRuleNeedsTags(prepared, c))
    || ruleset.tagAwareOther.some(c => compiledRuleNeedsTags(prepared, c));
}

function collectMetaRequirement(prepared, rules) {
  let needTags = false;
  let needZone = false;
  for (let i = 0; i < rules.length; i += 1) {
    const req = compiledRuleNeedsMetadata(prepared, rules[i]);
    if (req.needTags) needTags = true;
    if (req.needZone) needZone = true;
    if (needTags && needZone) break;
  }
  return { needTags, needZone };
}

/**
 * Single-pass high-speed feed evaluation.
 * Simultaneously evaluates allow/block/promotion/near-dedupe/quota/authorQuota AND collects
 * metadata lookup candidates without double-evaluating rules!
 */
export function evaluateFeedDetailed(items, stateOrCompiled, temporaryAllowed = new Set(), now = Date.now()) {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const ruleset = stateOrCompiled?.buckets ? stateOrCompiled : compileRuleset(stateOrCompiled, now);
  const settings = ruleset.settings;

  const dedupeEnabled = settings.dedupe?.enabled !== false;
  const dedupeThreshold = settings.dedupe?.threshold ?? 0.88;
  const dedupeIndex = dedupeEnabled ? new NearDuplicateIndex(settings.dedupe?.windowSize ?? 200) : null;

  const hasQuotaRules = ruleset.buckets.quota.general.length > 0 || ruleset.buckets.quota.indexedCount > 0;
  const quotaCounts = hasQuotaRules ? new Map() : null;
  const authorCounts = settings.authorQuota > 0 ? new Map() : null;
  const learnerMeta = learnerMetadataNeeds(settings.learner);
  const wantMetadata = Boolean(
    settings.enabled
    && settings.metadata?.enabled
    && (ruleset.hasTagRules || ruleset.hasPartitionRules || learnerMeta.needTags || learnerMeta.needZone)
  );

  const results = new Array(items.length);
  const metadataCandidates = [];
  const pushMetaCandidate = (item, req) => {
    if (req.needTags || req.needZone) {
      metadataCandidates.push({ ...item, __needTags: req.needTags, __needZone: req.needZone });
    }
  };
  let blockedCount = 0;
  let allowedCount = 0;
  let dedupedCount = 0;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!settings.enabled || temporaryAllowed.has(item.key)) {
      results[i] = { action: "keep", reason: "" };
      continue;
    }

    const prepared = prepareItem(item, now);

    // 1. Allow rules (highest precedence)
    const allowed = findBestBucketMatch(prepared, ruleset.buckets.allow);
    if (allowed) {
      allowedCount += 1;
      if (dedupeIndex) dedupeIndex.add(prepared);
      results[i] = allowed;
      continue;
    }

    // 2. Block rules
    const blocked = findBestBucketMatch(prepared, ruleset.buckets.block);
    if (blocked) {
      blockedCount += 1;
      results[i] = blocked;
      // Still queue metadata if a tag/zone-based ALLOW rule might rescue this blocked item
      if (wantMetadata && ruleset.tagAwareAllow.length) {
        pushMetaCandidate(item, collectMetaRequirement(prepared, ruleset.tagAwareAllow));
      }
      continue;
    }

    // 3. Global special recommendation / ad / vertical category toggles
    const promoHit = (prepared.isPromotion && ruleset.promotionCategorySet.has(prepared.category) && prepared.category)
      || (prepared.isAd && ruleset.promotionCategorySet.has("ad") && "ad")
      || (prepared.isVertical && ruleset.promotionCategorySet.has("vertical") && "vertical")
      || "";
    if (promoHit) {
      blockedCount += 1;
      results[i] = {
        action: "block",
        ruleId: `system-promotion:${promoHit}`,
        ruleName: `特殊推荐 · ${PROMOTION_CATEGORIES[promoHit]}`,
        reason: `特殊推荐类型：${PROMOTION_CATEGORIES[promoHit]}`
      };
      if (wantMetadata && ruleset.tagAwareAllow.length) {
        pushMetaCandidate(item, collectMetaRequirement(prepared, ruleset.tagAwareAllow));
      }
      continue;
    }

    // 3b. Statistical Watch-Time Exploit Shield (0-request unfollowed long-duration cold-start / zero-engagement guard)
    const shieldReason = evaluateWatchTimeShield(prepared.raw, settings.watchTimeShield);
    if (shieldReason) {
      blockedCount += 1;
      results[i] = {
        action: "block",
        ruleId: "system-watchtime-shield",
        ruleName: "时长套利反制",
        reason: shieldReason
      };
      if (wantMetadata && ruleset.tagAwareAllow.length) {
        pushMetaCandidate(item, collectMetaRequirement(prepared, ruleset.tagAwareAllow));
      }
      continue;
    }

    // 3c. Adaptive Local Online Multi-Feature Learner (Phase 3: generalizes from user's blocks/allows)
    const learnerReason = evaluateLearner(prepared.raw, settings.learner);
    if (learnerReason) {
      blockedCount += 1;
      results[i] = {
        action: "block",
        ruleId: "system-learner",
        ruleName: "本地自学习模型",
        reason: learnerReason
      };
      if (wantMetadata && ruleset.tagAwareAllow.length) {
        pushMetaCandidate(item, collectMetaRequirement(prepared, ruleset.tagAwareAllow));
      }
      continue;
    }

    // 4. High-speed indexed near-duplicate detection
    if (dedupeIndex) {
      const dup = dedupeIndex.findDuplicate(prepared, dedupeThreshold);
      if (dup) {
        blockedCount += 1;
        dedupedCount += 1;
        results[i] = {
          action: "block",
          ruleId: "system-dedupe",
          ruleName: "同页去重",
          reason: dup.reason
        };
        if (wantMetadata && ruleset.tagAwareAllow.length) {
          pushMetaCandidate(item, collectMetaRequirement(prepared, ruleset.tagAwareAllow));
        }
        continue;
      }
    }

    // 5. Rule quotas
    const matchedQuotas = hasQuotaRules ? findAllQuotaMatches(prepared, ruleset.buckets.quota) : null;
    if (matchedQuotas?.length) {
      let exhausted = null;
      for (const qRule of matchedQuotas) {
        const qKey = `${prepared.site}\0${prepared.scope}\0${qRule.id}`;
        if ((quotaCounts.get(qKey) || 0) >= qRule.limit) {
          exhausted = qRule;
          break;
        }
      }
      if (exhausted) {
        blockedCount += 1;
        results[i] = {
          action: "block",
          ruleId: exhausted.id,
          ruleName: exhausted.name,
          reason: `内容配额：当前页面已保留 ${exhausted.limit} 条匹配推荐`
        };
        if (wantMetadata && ruleset.tagAwareAllow.length) {
          pushMetaCandidate(item, collectMetaRequirement(prepared, ruleset.tagAwareAllow));
        }
        continue;
      }
    }

    // 6. Per-author quota
    const authorToken = prepared.authorId ? `id:${prepared.authorId}`
      : prepared.normAuthor ? `name:${prepared.normAuthor}` : "";
    const authorKey = authorToken && authorCounts ? `${prepared.site}\0${prepared.scope}\0${authorToken}` : "";
    if (authorKey && (authorCounts.get(authorKey) || 0) >= settings.authorQuota) {
      blockedCount += 1;
      results[i] = {
        action: "block",
        ruleId: "system-author-quota",
        ruleName: "同 UP 主配额",
        reason: `同 UP 主配额：当前页面已保留 ${settings.authorQuota} 条来自「${prepared.authorName || prepared.authorId}」的推荐`
      };
      if (wantMetadata && ruleset.tagAwareAllow.length) {
        pushMetaCandidate(item, collectMetaRequirement(prepared, ruleset.tagAwareAllow));
      }
      continue;
    }

    // Item is retained: update counters & dedupe index
    if (matchedQuotas?.length) {
      for (const qRule of matchedQuotas) {
        const qKey = `${prepared.site}\0${prepared.scope}\0${qRule.id}`;
        quotaCounts.set(qKey, (quotaCounts.get(qKey) || 0) + 1);
      }
    }
    if (authorKey) {
      authorCounts.set(authorKey, (authorCounts.get(authorKey) || 0) + 1);
    }
    if (dedupeIndex) dedupeIndex.add(prepared);

    // Collect metadata candidate with exact per-field requirement (needTags / needZone)
    if (wantMetadata) {
      const reqAllow = ruleset.tagAwareAllow.length ? collectMetaRequirement(prepared, ruleset.tagAwareAllow) : { needTags: false, needZone: false };
      const reqOther = ruleset.tagAwareOther.length ? collectMetaRequirement(prepared, ruleset.tagAwareOther) : { needTags: false, needZone: false };
      const learnerEligible = !prepared.isPromotion
        && !prepared.isLive
        && prepared.scope !== "search"
        && !prepared.raw.isFollowed
        && /^(?:BV[a-zA-Z0-9]{10}|av\d+)$/u.test(prepared.canonicalId);
      const learnerNeedTags = learnerEligible && learnerMeta.needTags && !prepared.tagsReady;
      const learnerNeedZone = learnerEligible && learnerMeta.needZone && !prepared.raw.tname;
      pushMetaCandidate(item, {
        needTags: reqAllow.needTags || reqOther.needTags || learnerNeedTags,
        needZone: reqAllow.needZone || reqOther.needZone || learnerNeedZone
      });
    }

    results[i] = { action: "keep", reason: "" };
  }

  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
  return {
    results,
    metadataCandidates,
    hasPartitionRules: ruleset.hasPartitionRules || learnerMeta.needZone,
    stats: {
      elapsedMs: Math.round((t1 - t0) * 100) / 100,
      scannedItems: items.length,
      blockedCount,
      allowedCount,
      dedupedCount,
      activeRuleCount: ruleset.activeRuleCount,
      indexedRuleCount: ruleset.indexedRuleCount
    }
  };
}

/**
 * Standard array-returning feed evaluation wrapper.
 */
export function evaluateFeed(items, stateOrCompiled, temporaryAllowed = new Set(), now = Date.now()) {
  return evaluateFeedDetailed(items, stateOrCompiled, temporaryAllowed, now).results;
}

/**
 * Diagnostic explainer for the Rule Tester UI: tests one item against all active rules
 * and returns detailed match/exclusion traces.
 */
export function explainItem(item, state, now = Date.now()) {
  const ruleset = compileRuleset(state, now);
  const prepared = prepareItem(item, now);
  const traces = [];

  const collectBucket = b => [
    ...b.general,
    ...b.contentIds.values(),
    ...b.authorUids.values(),
    ...b.authorNames.values(),
    ...b.categories.values(),
    ...b.titleBigrams.values(),
    ...b.samplePostings.values()
  ].flat();

  const allCompiled = [...new Set([
    ...collectBucket(ruleset.buckets.allow),
    ...collectBucket(ruleset.buckets.block),
    ...collectBucket(ruleset.buckets.quota)
  ])];

  for (const compiled of allCompiled) {
    const detail = evaluateCompiledRule(prepared, compiled, { detailed: true });
    if (detail.matched || detail.excludedBy) {
      traces.push({
        ruleId: compiled.id,
        ruleName: compiled.name,
        action: compiled.action,
        priority: compiled.priority,
        ...detail
      });
    }
  }

  const decision = evaluateFeed([item], ruleset, new Set(), now)[0];
  return { decision, traces };
}
