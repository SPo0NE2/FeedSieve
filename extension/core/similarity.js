import { normalizePhrase, normalizeTitle } from "./text.js";

/**
 * Common Bilibili boilerplate wrapper tags & low-information clickbait fillers.
 * Stripped/down-weighted during similarity extraction so unrelated videos sharing
 * templates like "【4K完整版】一口气看完..." don't falsely collide, while reuploads
 * with different quality tags still match accurately.
 */
const BOILERPLATE_ATOM = "(?:完整版|高清|超清|蓝光|4k|8k|2k|1080p|720p|60fps|120fps|60帧|120帧|高码率|杜比|无损|中字|双语|熟肉|生肉|官方|官中|mv|纯享版|纯享|合集|精编版|剪辑|搬运|转载|自制|原创|首发|独家|最新|重制|修复|ai修复|无水印|竖屏|横屏|hdr|full|uhd|hd)";
const BRACKET_BOILERPLATE_RE = new RegExp(`[【\\[（(]\\s*(?:${BOILERPLATE_ATOM}[\\s/+·-]*){1,4}[】\\]）)]`, "gu");

const INLINE_NOISE_RE = /\b(?:1080p|720p|2160p|4k|8k|60fps|120fps|hdr|uhd|hd|mp4|bv[a-z0-9]{10})\b|一口气看完|全网最全|建议收藏|千万别|万字解析|深度解析|全程高能|一定要看|太强了|真香|必看/gu;

const STOP_GRAMS = new Set([
  "的视", "视频", "怎么", "什么", "一个", "这个", "那个", "居然", "竟然",
  "真的", "太强", "一口", "口气", "气看", "看完", "全网", "最全", "完整",
  "整版", "高清", "超清", "官方", "最新", "合集", "教学", "教程", "分享",
  "推荐", "盘点", "汇总", "来了", "竟然", "居然", "为什么", "如何"
]);

const LATIN_TOKEN_RE = /[a-z][a-z0-9_+#.-]{1,24}/gu;

const TEMPLATE_TRACK_LIST_RE = /《[^》]{1,30}》/gu;
const TEMPLATE_TRUNC_TRACK_RE = /《([^》]{1,30})(?:\.{2,3}|…)?\s*$/u;
const TEMPLATE_SEASON_RANGE_RE = /(?:[【\[（(]\s*(?:第?\s*\d+\s*[-~～–—至到]\s*\d+\s*[季部集话期]|全\s*\d+\s*[季集话]|第[一二三四五六七八九十]+季全)\s*[】\]）)]|(?:^|\s)第?\s*\d+\s*[-~～–—至到]\s*\d+\s*[季部]\s*[【\[（(])/u;
const TEMPLATE_AUDIO_QUOTE_BRACKET_RE = /[【\[（(]\s*(?:emo|深夜emo|hi-?res|hires|无损|flac|古风|伤感|深夜|治愈|失眠|助眠|纯音乐|轻音乐|歌单|宝藏[^\s】\]）)]{0,8}|[^\s】\]）)]{1,6}(?:歌单|音乐|emo))\s*[】\]）)]/iu;
const TEMPLATE_QUOTE_RE = /[“"「『][^”"」』]{4,60}[”"」』]?/u;

export const TEMPLATE_LABELS = Object.freeze({
  "__tpl:track-list": "曲目连排歌单模板（《…》《…》）",
  "__tpl:season-range": "多季/多集超长合集模板（【1-N季】）",
  "__tpl:audio-quote": "氛围歌单金句模板（【emo/Hi-Res/古风】“…”）"
});

const TEMPLATE_SCORES = Object.freeze({
  "__tpl:track-list": 0.9,
  "__tpl:season-range": 0.86,
  "__tpl:audio-quote": 0.85
});

/**
 * Extracts high-precision structural title templates so user-created "屏蔽相似标题" rules
 * can match sibling videos of the exact same spam template even with 0 overlapping words.
 */
export function detectTitleTemplates(rawTitle) {
  const source = String(rawTitle || "");
  if (!source) return [];
  const normalized = normalizePhrase(source);
  const found = [];

  // 1. Track list template: 3+ `《...》` (including truncated trailing `《...`)
  const closed = source.match(TEMPLATE_TRACK_LIST_RE) || [];
  const rest = source.replace(TEMPLATE_TRACK_LIST_RE, "");
  const hasTrunc = TEMPLATE_TRUNC_TRACK_RE.test(rest);
  const trackCount = closed.length + (hasTrunc ? 1 : 0);
  if (trackCount >= 3) {
    const cleanRest = hasTrunc ? rest.replace(TEMPLATE_TRUNC_TRACK_RE, "") : rest;
    if (normalizeTitle(cleanRest).length <= 20 || trackCount >= 4) {
      found.push("__tpl:track-list");
    }
  }

  // 2. Multi-season / multi-episode recap template: handles full-width digits & en/em dashes via normalized phrase
  if (TEMPLATE_SEASON_RANGE_RE.test(normalized) || TEMPLATE_SEASON_RANGE_RE.test(source)) {
    found.push("__tpl:season-range");
  }

  // 3. Bracketed mood/audio playlist + quoted sentence: 【emo】“...”, 【Hi-Res】“...”
  if (TEMPLATE_AUDIO_QUOTE_BRACKET_RE.test(source) && TEMPLATE_QUOTE_RE.test(source)) {
    found.push("__tpl:audio-quote");
  }

  return found;
}

/**
 * Removes high-frequency Bilibili boilerplate wrappers while preserving core subject matter.
 * Falls back to the full normalized title if stripping leaves fewer than 4 characters.
 */
export function stripTitleBoilerplate(title) {
  const phrase = normalizePhrase(title);
  if (!phrase) return "";
  const stripped = phrase
    .replace(BRACKET_BOILERPLATE_RE, " ")
    .replace(INLINE_NOISE_RE, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const compactStripped = normalizeTitle(stripped);
  if (compactStripped.length >= 4) {
    return stripped;
  }
  return phrase;
}

/**
 * Builds a reusable precomputed SimilarityProfile for a title.
 * Computed ONCE per feed item or rule sample and reused across all comparisons.
 */
export function buildSimilarityProfile(title) {
  const fullCompact = normalizeTitle(title);
  const corePhrase = stripTitleBoilerplate(title);
  const coreCompact = normalizeTitle(corePhrase);
  const activeCompact = coreCompact.length >= 4 ? coreCompact : fullCompact;
  const chars = Array.from(activeCompact);
  const len = chars.length;

  const gramWeights = new Map();
  let totalWeight = 0;

  if (len >= 2) {
    // Use bigrams for all titles + trigrams for titles >= 10 chars for higher phrase precision
    const addGram = (gram, baseWeight) => {
      const weight = STOP_GRAMS.has(gram) ? baseWeight * 0.25 : baseWeight;
      const prev = gramWeights.get(gram) || 0;
      // Diminishing weight on repeated identical grams (sublinear TF)
      const delta = prev === 0 ? weight : weight * 0.35;
      gramWeights.set(gram, prev + delta);
      totalWeight += delta;
    };

    const biWeight = len >= 12 ? 0.55 : 1.0;
    for (let i = 0; i <= len - 2; i += 1) {
      addGram(chars[i] + chars[i + 1], biWeight);
    }
    if (len >= 10) {
      for (let i = 0; i <= len - 3; i += 1) {
        addGram(chars[i] + chars[i + 1] + chars[i + 2], 0.85);
      }
    }
  }

  // Extract Latin/alphanumeric tokens (e.g., "elden", "ring", "gpt4", "python")
  const tokens = new Set();
  for (const match of corePhrase.matchAll(LATIN_TOKEN_RE)) {
    const token = match[0];
    if (token.length >= 2) tokens.add(token);
  }

  // Pick top discriminative grams for fast inverted-index candidate retrieval
  // Keep up to 48 grams (and full bigrams via indexGrams) so long 80-100 char titles never miss posting candidates
  const topGrams = [];
  if (gramWeights.size > 0) {
    const entries = [...gramWeights.entries()]
      .filter(([g]) => !STOP_GRAMS.has(g))
      .sort((a, b) => b[1] - a[1] || (b[0].length - a[0].length));
    const cap = Math.min(entries.length, 48);
    for (let i = 0; i < cap; i += 1) {
      topGrams.push(entries[i][0]);
    }
  }

  const templates = detectTitleTemplates(title);

  return {
    fullCompact,
    coreCompact: activeCompact,
    len,
    totalWeight,
    gramWeights,
    tokens,
    topGrams,
    templates
  };
}

/**
 * Computes weighted hybrid similarity in [0, 1] between two precomputed profiles.
 * Uses O(1) mathematical upper-bound pruning when `minThreshold > 0`.
 * When `options.allowTemplate === true` (user-created similar-title sample rules),
 * matching a high-precision structural template (e.g., track-list or 【1-2季】 recap)
 * also catches same-kind sibling titles with zero character overlap.
 */
export function profileSimilarity(a, b, minThreshold = 0, options = null) {
  if (!a || !b) return 0;

  let templateSim = 0;
  if (options?.allowTemplate && a.templates?.length && b.templates?.length) {
    const duration = Number.isFinite(options?.duration) ? options.duration : null;
    for (let i = 0; i < a.templates.length; i += 1) {
      const tpl = a.templates[i];
      if (!b.templates.includes(tpl)) continue;
      // Guard season-range template against short (<20min) comedy/highlight clips
      if (tpl === "__tpl:season-range" && duration !== null && duration < 1200) continue;
      const s = TEMPLATE_SCORES[tpl] || 0.85;
      if (s > templateSim) templateSim = s;
    }
  }

  if (!a.len || !b.len) return templateSim;
  if (a.fullCompact === b.fullCompact || (a.coreCompact.length >= 6 && a.coreCompact === b.coreCompact)) {
    return 1;
  }
  if (!a.totalWeight || !b.totalWeight) return templateSim;

  // Mathematical upper bound for weighted Dice: 2 * min(wA, wB) / (wA + wB)
  // Allow tiny headroom (0.9) for token Jaccard blend when Latin tokens exist.
  const maxDice = (2 * Math.min(a.totalWeight, b.totalWeight)) / (a.totalWeight + b.totalWeight);
  const hasTokenBlend = a.tokens.size > 0 && b.tokens.size > 0;
  const maxPossible = hasTokenBlend ? maxDice * 0.82 + 0.18 : maxDice;
  if (minThreshold > 0 && maxPossible < minThreshold) return templateSim;

  // Iterate over the smaller map for O(min(|A|, |B|))
  const [smaller, larger] = a.gramWeights.size <= b.gramWeights.size
    ? [a.gramWeights, b.gramWeights]
    : [b.gramWeights, a.gramWeights];

  let sharedWeight = 0;
  for (const [gram, wSmall] of smaller) {
    const wLarge = larger.get(gram);
    if (wLarge !== undefined) {
      sharedWeight += wSmall < wLarge ? wSmall : wLarge;
    }
  }

  const weightedDice = (2 * sharedWeight) / (a.totalWeight + b.totalWeight);

  if (!hasTokenBlend) {
    return Math.max(weightedDice, templateSim);
  }

  let sharedTokens = 0;
  const [smallTok, largeTok] = a.tokens.size <= b.tokens.size
    ? [a.tokens, b.tokens]
    : [b.tokens, a.tokens];
  for (const tok of smallTok) {
    if (largeTok.has(tok)) sharedTokens += 1;
  }
  const unionTokens = a.tokens.size + b.tokens.size - sharedTokens;
  const tokenJaccard = unionTokens > 0 ? sharedTokens / unionTokens : 0;

  return Math.max(weightedDice * 0.82 + tokenJaccard * 0.18, templateSim);
}

/**
 * Convenience function for one-off title similarity comparison.
 */
export function titleSimilarity(first, second, minThreshold = 0, options = null) {
  return profileSimilarity(buildSimilarityProfile(first), buildSimilarityProfile(second), minThreshold, options);
}

/**
 * High-speed sliding-window near-duplicate index.
 * - O(1) exact canonical contentId check via Set
 * - Inverted n-gram posting index to narrow near-duplicate candidates from O(W) to O(k) (k << W)
 */
export class NearDuplicateIndex {
  constructor(windowSize = 180) {
    this.windowSize = Math.max(10, windowSize);
    this.seenIds = new Set();
    this.entries = []; // ring/queue of retained { seq, id, site, title, isLive, episode, profile }
    this.postings = new Map(); // gram -> Set<entry>
    this.seq = 0;
  }

  findDuplicate(prepared, threshold = 0.9) {
    if (prepared.canonicalId && this.seenIds.has(`${prepared.site}:${prepared.canonicalId}`)) {
      // Find the matching entry for readable reason
      for (let i = this.entries.length - 1; i >= 0; i -= 1) {
        const entry = this.entries[i];
        if (entry.site === prepared.site && entry.id === prepared.canonicalId) {
          return { entry, reason: `与「${entry.title}」内容编号相同，保留先出现的一条` };
        }
      }
      return { entry: { title: prepared.title }, reason: "同页重复内容，保留先出现的一条" };
    }

    if (prepared.isLive) return null;
    const profile = prepared.getSimProfile();
    if (profile.fullCompact.length < 10) return null;

    // Candidate retrieval via inverted gram index
    const minHits = profile.topGrams.length >= 6 ? 2 : 1;
    const hitCounts = new Map();
    for (const gram of profile.topGrams) {
      const bucket = this.postings.get(gram);
      if (!bucket) continue;
      for (const entry of bucket) {
        hitCounts.set(entry, (hitCounts.get(entry) || 0) + 1);
      }
    }

    const episode = prepared.getEpisode();
    for (const [entry, hits] of hitCounts) {
      if (hits < minHits) continue;
      if (entry.site !== prepared.site || entry.isLive) continue;
      if (entry.episode !== episode) continue;
      const sim = profileSimilarity(profile, entry.profile, threshold);
      if (sim >= threshold) {
        return {
          entry,
          similarity: sim,
          reason: `与「${entry.title}」相似度 ${Math.round(sim * 100)}%，保留先出现的一条`
        };
      }
    }

    return null;
  }

  add(prepared) {
    const id = prepared.canonicalId;
    if (id) this.seenIds.add(`${prepared.site}:${id}`);

    const profile = prepared.isLive ? null : prepared.getSimProfile();
    const entry = {
      seq: ++this.seq,
      id,
      site: prepared.site,
      title: prepared.title,
      isLive: prepared.isLive,
      episode: prepared.getEpisode(),
      profile
    };
    this.entries.push(entry);

    if (profile && profile.fullCompact.length >= 10) {
      for (const gram of profile.topGrams) {
        let bucket = this.postings.get(gram);
        if (!bucket) {
          bucket = new Set();
          this.postings.set(gram, bucket);
        }
        bucket.add(entry);
      }
    }

    // Evict oldest entry beyond sliding window
    if (this.entries.length > this.windowSize) {
      const oldest = this.entries.shift();
      if (oldest.profile) {
        for (const gram of oldest.profile.topGrams) {
          const bucket = this.postings.get(gram);
          if (bucket) {
            bucket.delete(oldest);
            if (!bucket.size) this.postings.delete(gram);
          }
        }
      }
    }
  }
}
