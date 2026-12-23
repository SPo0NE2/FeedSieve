import { bound, extractTitleTokens, normalizeAuthorName, normalizeTag } from "./text.js";
import { detectTitleTemplates, TEMPLATE_LABELS } from "./similarity.js";
import { parentZoneOf, resolveZoneName } from "./bilibili-zones.js";

const MAX_WEIGHTS = 400;
const WEIGHT_CAP = 4.5;
const LEARNING_RATE = 0.55;
const L2_DECAY = 0.015;

export const FEATURE_PREFIX_LABELS = Object.freeze({
  dur: "时长",
  views: "播放",
  dmrate: "弹幕率",
  likerate: "点赞率",
  cross: "异常组合",
  tpl: "标题模板",
  zone: "分区",
  pzone: "大分区",
  tag: "标签",
  up: "UP主",
  upsuf: "UP后缀",
  tok: "关键词"
});

const HUMAN_LABELS = Object.freeze({
  "dur:<5m": "时长 < 5 分",
  "dur:5-15m": "时长 5–15 分",
  "dur:15-25m": "时长 15–25 分",
  "dur:25-60m": "时长 25–60 分",
  "dur:1-2h": "时长 1–2 小时",
  "dur:>=2h": "时长 ≥ 2 小时",
  "views:<5k": "播放 < 5 千",
  "views:5k-2w": "播放 5 千–2 万",
  "views:2w-5w": "播放 2–5 万",
  "views:5w-20w": "播放 5–20 万",
  "views:>=20w": "播放 ≥ 20 万",
  "dmrate:zero": "0 弹幕",
  "dmrate:ultra-low": "弹幕率 < 0.08%",
  "dmrate:low": "弹幕率 0.08–0.25%",
  "dmrate:normal": "弹幕率正常",
  "likerate:ultra-low": "点赞率 < 0.5%",
  "likerate:low": "点赞率 0.5–1.5%",
  "likerate:normal": "点赞率 1.5–4%",
  "likerate:high": "点赞率 ≥ 4%",
  "cross:long+lowview": "未关注长视频+低播",
  "cross:ultralong+lowview": "未关注超长+冷启",
  "cross:long+lowdm": "长视频+极低弹幕率",
  "tpl:track-list": "曲目连排模板",
  "tpl:season-range": "多季超长模板",
  "tpl:audio-quote": "氛围歌单金句模板",
  "tpl:quoted-sentence": "引号金句结构",
  "tpl:bracket-prefix": "方括号前缀结构"
});

const FEATURE_SCALES = Object.freeze({
  cross: 1.35,
  tpl: 1.25,
  zone: 1.38,
  pzone: 1.05,
  tag: 1.48,
  dur: 0.85,
  views: 0.75,
  dmrate: 0.95,
  likerate: 0.95,
  upsuf: 1.25,
  tok: 0.92,
  up: 0.65
});

// Tighter positive (block-side) weight caps for generic surface/healthy-engagement cues so
// one-class block-only training NEVER learns "high views / normal engagement / 【】 = block",
// while still allowing strong negative (keep-side) protection weights.
const GENERIC_POS_CAPS = Object.freeze({
  "tpl:bracket-prefix": 0.45,
  "tpl:quoted-sentence": 0.95,
  "dur:<5m": 0.8,
  "dur:5-15m": 0.8,
  "dur:15-25m": 0.95,
  "views:<5k": 1.35,
  "views:5k-2w": 1.15,
  "views:2w-5w": 0.95,
  "views:5w-20w": 0.35,
  "views:>=20w": 0.25,
  "dmrate:normal": 0.3,
  "likerate:normal": 0.3,
  "likerate:high": 0.2
});

function posCap(feat) {
  return Object.hasOwn(GENERIC_POS_CAPS, feat) ? GENERIC_POS_CAPS[feat] : WEIGHT_CAP;
}

function sigmoid(x) {
  if (x >= 20) return 1;
  if (x <= -20) return 0;
  return 1 / (1 + Math.exp(-x));
}

export function formatFeatureLabel(key) {
  if (Object.hasOwn(HUMAN_LABELS, key)) return HUMAN_LABELS[key];
  const colon = key.indexOf(":");
  if (colon <= 0) return key;
  const prefix = key.slice(0, colon);
  const val = key.slice(colon + 1);
  const prefixLabel = FEATURE_PREFIX_LABELS[prefix] || prefix;
  return `${prefixLabel}「${val}」`;
}

/**
 * Extracts multi-modal sparse features from a Bilibili feed item:
 * statistical buckets (duration, views, danmaku rate, watch-time cross signals),
 * structural templates, official partition / parent zone, tags, author suffix, and title tokens.
 */
export function extractItemFeatures(item) {
  if (!item || typeof item !== "object") return [];
  const feats = new Set();

  const dur = Number.isFinite(item.duration) ? item.duration : null;
  const views = Number.isFinite(item.views) ? item.views : null;
  const dm = Number.isFinite(item.danmaku) ? item.danmaku : null;
  const isFollowed = item.isFollowed === true || String(item.rcmdReason || "").includes("已关注");

  if (dur !== null) {
    if (dur < 300) feats.add("dur:<5m");
    else if (dur < 900) feats.add("dur:5-15m");
    else if (dur < 1500) feats.add("dur:15-25m");
    else if (dur < 3600) feats.add("dur:25-60m");
    else if (dur < 7200) feats.add("dur:1-2h");
    else feats.add("dur:>=2h");
  }

  if (views !== null) {
    if (views < 5000) feats.add("views:<5k");
    else if (views < 20000) feats.add("views:5k-2w");
    else if (views < 50000) feats.add("views:2w-5w");
    else if (views < 200000) feats.add("views:5w-20w");
    else feats.add("views:>=20w");
  }

  let dmRatio = null;
  if (dm !== null && views !== null && views >= 200) {
    dmRatio = dm / views;
    if (dm === 0) feats.add("dmrate:zero");
    else if (dmRatio < 0.0008) feats.add("dmrate:ultra-low");
    else if (dmRatio < 0.0025) feats.add("dmrate:low");
    else feats.add("dmrate:normal");
  }

  const likes = Number.isFinite(item.likes) ? item.likes : null;
  if (likes !== null && views !== null && views >= 500) {
    const likeRatio = likes / views;
    if (likeRatio < 0.005) feats.add("likerate:ultra-low");
    else if (likeRatio < 0.015) feats.add("likerate:low");
    else if (likeRatio < 0.04) feats.add("likerate:normal");
    else feats.add("likerate:high");
  }

  // Cross-interaction features capturing RecSys exploit patterns
  if (!isFollowed && dur !== null && views !== null) {
    if (dur >= 1500 && views < 50000) feats.add("cross:long+lowview");
    if (dur >= 7200 && views < 100000) feats.add("cross:ultralong+lowview");
    if (dur >= 1500 && dmRatio !== null && dmRatio < 0.0008) feats.add("cross:long+lowdm");
  }

  // Structural title templates
  const rawTitle = String(item.title || "");
  for (const tpl of detectTitleTemplates(rawTitle)) {
    const short = tpl.startsWith("__tpl:") ? tpl.slice(6) : tpl;
    feats.add(`tpl:${short}`);
  }
  if (/[“"「『][^”"」』]{4,60}[”"」』]?/u.test(rawTitle)) feats.add("tpl:quoted-sentence");
  if (/^\s*[【\[（(][^】\]）)]{1,14}[】\]）)]/u.test(rawTitle)) feats.add("tpl:bracket-prefix");

  // Partition & parent zone (auto-resolves empty/ambiguous "综合" via tid)
  const resolvedZone = resolveZoneName(item.tname, item.tid);
  if (resolvedZone) {
    const z = normalizeTag(resolvedZone);
    if (z) {
      feats.add(`zone:${z}`);
      const pz = parentZoneOf(z);
      if (pz && pz !== z) feats.add(`pzone:${pz}`);
    }
  }

  // Public tags
  if (Array.isArray(item.tags)) {
    for (const tag of item.tags.slice(0, 15)) {
      const nt = normalizeTag(tag);
      if (nt && nt.length <= 24) feats.add(`tag:${nt}`);
    }
  }

  // Author suffix & normalized author
  const normAuthor = normalizeAuthorName(item.authorName || "");
  if (normAuthor) {
    feats.add(`up:${normAuthor.slice(0, 24)}`);
    const suffixMatch = normAuthor.match(/(歌单|音乐|music|bgm|电台|合集|切片|搬运|解说|盘点|说事|漫剧|推文)$/iu);
    if (suffixMatch) feats.add(`upsuf:${suffixMatch[1].toLowerCase()}`);
  }

  // Title tokens (up to 8 discriminative tokens)
  for (const tok of extractTitleTokens(rawTitle, 8)) {
    const nt = normalizeTag(tok);
    if (nt && nt.length >= 2 && nt.length <= 16) {
      feats.add(`tok:${nt}`);
    }
  }

  return [...feats];
}

export function defaultLearnerModel() {
  return {
    enabled: true,
    threshold: 0.78,
    minBlockSamples: 3,
    bias: -0.95,
    blockCount: 0,
    keepCount: 0,
    weights: {},
    feedbackSent: 0,
    dailyStats: [] // [{ date: "YYYY-MM-DD", seen, blocked, feedbackSent }]
  };
}

export function normalizeLearnerModel(input = {}) {
  const base = defaultLearnerModel();
  if (!input || typeof input !== "object") return base;

  const cleanWeights = {};
  if (input.weights && typeof input.weights === "object") {
    const entries = Object.entries(input.weights)
      .filter(([k, v]) => typeof k === "string" && k.length > 1 && k.length <= 48 && Number.isFinite(Number(v)) && Math.abs(Number(v)) >= 0.02)
      .sort((a, b) => Math.abs(Number(b[1])) - Math.abs(Number(a[1])))
      .slice(0, MAX_WEIGHTS);
    for (const [k, v] of entries) {
      cleanWeights[k] = Math.round(bound(Number(v), 0, -WEIGHT_CAP, WEIGHT_CAP) * 1000) / 1000;
    }
  }

  const dailyStats = Array.isArray(input.dailyStats)
    ? input.dailyStats
        .filter(d => d && typeof d.date === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(d.date))
        .slice(-30)
        .map(d => ({
          date: d.date,
          seen: Math.max(0, Math.round(Number(d.seen) || 0)),
          blocked: Math.max(0, Math.round(Number(d.blocked) || 0)),
          feedbackSent: Math.max(0, Math.round(Number(d.feedbackSent) || 0))
        }))
    : [];

  return {
    enabled: input.enabled !== false,
    threshold: Math.round(bound(input.threshold, base.threshold, 0.6, 0.96) * 100) / 100,
    minBlockSamples: Math.round(bound(input.minBlockSamples, base.minBlockSamples, 1, 20)),
    bias: Math.round(bound(input.bias, base.bias, -4, 4) * 1000) / 1000,
    blockCount: Math.max(0, Math.round(Number(input.blockCount) || 0)),
    keepCount: Math.max(0, Math.round(Number(input.keepCount) || 0)),
    weights: cleanWeights,
    feedbackSent: Math.max(0, Math.round(Number(input.feedbackSent) || 0)),
    dailyStats
  };
}

/**
 * Predicts probability in [0, 1] that the user wants to block this item, along with
 * top positive & negative feature contributions for transparent explainability.
 */
export function scoreWithLearner(item, model) {
  if (!model || !model.enabled || !item) return null;
  if (item.scope === "search" || item.isPromotion || item.category === "live") return null;
  if (item.isFollowed === true || String(item.rcmdReason || "").includes("已关注")) return null;
  if ((model.blockCount || 0) < (model.minBlockSamples || 3)) return null;

  const features = extractItemFeatures(item);
  if (!features.length) return null;

  const weights = model.weights || {};
  let logit = Number(model.bias) || 0;
  const positiveHits = [];
  const negativeHits = [];

  for (let i = 0; i < features.length; i += 1) {
    const f = features[i];
    const w = weights[f];
    if (!w) continue;
    logit += w;
    if (w > 0) positiveHits.push({ feature: f, weight: w });
    else negativeHits.push({ feature: f, weight: w });
  }

  const prob = sigmoid(logit);
  positiveHits.sort((a, b) => b.weight - a.weight);
  negativeHits.sort((a, b) => a.weight - b.weight);

  return {
    prob,
    logit,
    matched: prob >= model.threshold && positiveHits.length >= 2,
    topPositive: positiveHits.slice(0, 3),
    topNegative: negativeHits.slice(0, 2)
  };
}

export function evaluateLearner(item, model) {
  const scored = scoreWithLearner(item, model);
  if (!scored || !scored.matched) return null;
  const pct = Math.round(scored.prob * 100);
  const reasons = scored.topPositive.map(x => formatFeatureLabel(x.feature)).join(" + ");
  return `本地自学习模型（置信度 ${pct}%）：${reasons}`;
}

/**
 * Checks whether an active trained learner relies on `tag:*` or `zone:*` / `pzone:*` weights,
 * so `evaluateFeedDetailed` automatically queues 60ms parallel metadata fetches for the learner!
 */
export function learnerMetadataNeeds(model) {
  if (!model || !model.enabled || (model.blockCount || 0) < (model.minBlockSamples || 3)) {
    return { needTags: false, needZone: false };
  }
  let needTags = false;
  let needZone = false;
  for (const [k, w] of Object.entries(model.weights || {})) {
    if (Number(w) < 0.35) continue;
    if (k.startsWith("tag:")) needTags = true;
    else if (k.startsWith("zone:") || k.startsWith("pzone:")) needZone = true;
    if (needTags && needZone) break;
  }
  return { needTags, needZone };
}

/**
 * Online SGD update on regularized logistic loss with anti-drift bias control and
 * optional in-page contrastive negative sampling (`contrastiveItems`).
 * `label === 1` -> user blocked / disliked this video.
 * `label === -1` -> user allowed / rescued this video (1.5x corrective boost to eliminate false positives fast!).
 * When blocking (`label === 1`), passing 1–3 visibly kept non-spam cards from the same screen as
 * `contrastiveItems` applies a soft `-0.22x` contrastive update that automatically cancels out
 * generic shared features (like `【】` brackets) while sharpening true spam discriminators.
 */
export function trainLearner(
  currentModel,
  item,
  label,
  { incrementFeedback = false, dateStr = null, contrastiveItems = [] } = {}
) {
  const model = normalizeLearnerModel(currentModel);
  const nextWeights = { ...model.weights };
  let nextBias = model.bias;

  const applyStep = (sampleItem, targetY, stepLr, allowPositiveBias) => {
    const features = extractItemFeatures(sampleItem);
    if (!features.length) return;
    let logit = nextBias;
    for (const f of features) logit += nextWeights[f] || 0;
    const prob = sigmoid(logit);
    const err = targetY - prob;
    for (const f of features) {
      const colon = f.indexOf(":");
      const prefix = colon > 0 ? f.slice(0, colon) : "";
      const scale = FEATURE_SCALES[prefix] || 1;
      const maxPos = posCap(f);
      const prev = nextWeights[f] || 0;
      const updated = prev * (1 - L2_DECAY) + stepLr * scale * err;
      nextWeights[f] = Math.round(bound(updated, 0, -WEIGHT_CAP, maxPos) * 1000) / 1000;
    }
    const maxBias = allowPositiveBias ? 0.5 : -0.25;
    nextBias = Math.round(bound(nextBias + stepLr * 0.18 * err, -0.95, -3, maxBias) * 1000) / 1000;
  };

  const y = label > 0 ? 1 : 0;
  const lr = label > 0 ? LEARNING_RATE : LEARNING_RATE * 1.5;
  const balancedKeep = model.keepCount >= Math.max(2, Math.floor(model.blockCount * 0.5));
  applyStep(item, y, lr, balancedKeep);

  // In-page contrastive negative sampling when blocking: cancels out shared generic features
  if (label > 0 && Array.isArray(contrastiveItems) && contrastiveItems.length) {
    for (const ctxItem of contrastiveItems.slice(0, 3)) {
      if (!ctxItem || ctxItem.videoId === item?.videoId) continue;
      applyStep(ctxItem, 0, LEARNING_RATE * 0.28, false);
    }
  }

  const today = dateStr || new Date().toISOString().slice(0, 10);
  const dailyStats = [...model.dailyStats];
  let dayRec = dailyStats.find(d => d.date === today);
  if (!dayRec) {
    dayRec = { date: today, seen: 0, blocked: 0, feedbackSent: 0 };
    dailyStats.push(dayRec);
  }
  if (incrementFeedback) dayRec.feedbackSent += 1;

  return normalizeLearnerModel({
    ...model,
    bias: nextBias,
    blockCount: model.blockCount + (label > 0 ? 1 : 0),
    keepCount: model.keepCount + (label < 0 ? 1 : 0),
    feedbackSent: model.feedbackSent + (incrementFeedback ? 1 : 0),
    weights: nextWeights,
    dailyStats
  });
}

/**
 * Returns the strongest positive (block-leaning) and negative (keep-leaning) learned features
 * for transparent display in the Dashboard UI.
 */
export function summarizeLearnedFeatures(model, limit = 10) {
  const entries = Object.entries(model?.weights || {})
    .map(([feature, weight]) => ({ feature, label: formatFeatureLabel(feature), weight: Number(weight) }))
    .filter(x => Number.isFinite(x.weight) && Math.abs(x.weight) >= 0.15);

  const blockFeatures = entries
    .filter(x => x.weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, limit);
  const keepFeatures = entries
    .filter(x => x.weight < 0)
    .sort((a, b) => a.weight - b.weight)
    .slice(0, limit);

  return { blockFeatures, keepFeatures };
}
