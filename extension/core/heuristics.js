import { cleanText, normalizeTitle, normalizePhrase } from "./text.js";

const MUSIC_EXCLUDED_RE = /(乐理|解析|分析|解读|教学|教程|学唱|电影|小说|书评|读书|影视|电视剧|演奏教程|编曲教程|混音教程)/u;
const MUSIC_COMPILATION_WORD_1 = /(老歌|金曲|歌曲|音乐|热歌|情歌|粤语|经典|怀旧|伤感|dj|车载|华语|欧美|日系|古风|纯音乐|bgm)/iu;
const MUSIC_COMPILATION_WORD_2 = /(合集|串烧|连播|精选|歌单|连听|循环|首|小时|分钟|一口气听)/u;
const COMPILATION_TAG_RE = /^(?:精选|推荐|每日|日推|宝藏|超长|超超长|超超超长|长|emo|车载|怀旧|经典)?歌单$|^(?:音乐|歌曲|老歌|金曲|音乐精选|纯音乐)合集$|^(?:歌曲|音乐|dj)?串烧$|^(?:九)?宫格音乐$|^音乐连播$/iu;

const AD_REASON_RE = /(创作推广|商业推广|品牌推广|广告|赞助|推广)/u;

/**
 * Detects long music compilations / song medleys while excluding music lessons,
 * analysis, film reviews, and live streams.
 */
export function musicCompilationEvidence(item) {
  if (item.category === "live" || String(item.videoId || "").startsWith("live:")) return null;
  const title = normalizePhrase(item.title || "");
  const tags = Array.isArray(item.tags) ? item.tags.slice(0, 30).map(tag => normalizePhrase(cleanText(tag, 100))) : [];
  const tname = normalizePhrase(item.tname || "");

  if (MUSIC_EXCLUDED_RE.test(title) || tags.some(tag => MUSIC_EXCLUDED_RE.test(tag))) return null;

  const tracks = [...String(item.title || "").matchAll(/《([^》]{1,30})》/gu)];
  const outside = normalizeTitle(String(item.title || "").replace(/《[^》]*》/gu, ""));
  const listedLength = tracks.reduce((total, match) => total + normalizeTitle(match[1]).length, 0);
  const mostlyList = tracks.length >= 3 && outside.length <= Math.max(16, listedLength * 0.65);

  const explicitCompilation = MUSIC_COMPILATION_WORD_1.test(title) && MUSIC_COMPILATION_WORD_2.test(title);
  const long = Number.isFinite(item.duration) && item.duration >= 600;
  const unknownDuration = item.duration === null || item.duration === undefined;

  const compilationTags = tags.filter(tag => COMPILATION_TAG_RE.test(normalizeTitle(tag)));
  if (long && compilationTags.length) {
    return `公开标签：${compilationTags.join("、")} + 10 分钟以上，疑似歌曲合集`;
  }
  if (mostlyList && (long || (unknownDuration && tracks.length >= 4))) {
    return `${tracks.length} 个书名号曲目 + ${long ? "10 分钟以上" : "连续列表标题"}，疑似长歌单`;
  }
  if (explicitCompilation && long) {
    return tname ? `音乐合集措辞（${tname}）+ 10 分钟以上，疑似歌曲串烧` : "音乐合集措辞 + 10 分钟以上，疑似歌曲串烧";
  }
  return null;
}

export function musicCompilationNeedsTags(item) {
  if (item.category === "live" || String(item.videoId || "").startsWith("live:")) return false;
  return Number.isFinite(item.duration) && item.duration >= 600 && !musicCompilationEvidence(item);
}

/**
 * Detects explicit ads, business promotions, and "创作推广" cards.
 */
export function adPromotionEvidence(item) {
  if (item.isAd === true || item.category === "ad") {
    return "商业广告 / 推广卡片";
  }
  const reason = normalizePhrase(item.rcmdReason || "");
  if (reason && AD_REASON_RE.test(reason)) {
    return `推荐标记：${item.rcmdReason}`;
  }
  return null;
}

export const HEURISTIC_EVALUATORS = Object.freeze({
  "music-compilation": {
    match: musicCompilationEvidence,
    needsTags: musicCompilationNeedsTags
  },
  "ad-promotion": {
    match: adPromotionEvidence,
    needsTags: () => false
  }
});
