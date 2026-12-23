import { bound, normalizePhrase } from "./text.js";

export const SHIELD_PRESETS = Object.freeze({
  relaxed: Object.freeze({
    label: "宽松",
    desc: "仅拦 30 分钟以上且播放 < 2 万，或弹幕率 < 0.05% 的挂机长视频",
    minDurationSec: 1800,
    maxLowViews: 20000,
    maxDanmakuRatio: 0.0005,
    maxLowDanmakuCount: 20,
    ultraLongSec: 7200,
    ultraLongMaxViews: 50000
  }),
  balanced: Object.freeze({
    label: "平衡（推荐）",
    desc: "拦截未关注且 ≥ 25 分钟的低播（< 5 万）或超低弹幕率（< 0.08%）视频，以及 ≥ 2 小时冷启漫剧",
    minDurationSec: 1500,
    maxLowViews: 50000,
    maxDanmakuRatio: 0.0008,
    maxLowDanmakuCount: 30,
    ultraLongSec: 7200,
    ultraLongMaxViews: 100000
  }),
  strict: Object.freeze({
    label: "激进",
    desc: "拦截未关注且 ≥ 20 分钟的中低播（< 10 万）或低弹幕率（< 0.15%）视频，以及 ≥ 1.5 小时漫剧",
    minDurationSec: 1200,
    maxLowViews: 100000,
    maxDanmakuRatio: 0.0015,
    maxLowDanmakuCount: 50,
    ultraLongSec: 5400,
    ultraLongMaxViews: 200000
  })
});

const COURSE_PROTECT_RE = /(公开课|课程|教程|教学|讲座|发布会|纪录片|全流程|完整流程|全剧情|剧情流程|实况|有声书|播客|访谈|对谈|对话|圆桌|论坛|实录|庭审|音乐会|演唱会|交响乐|深度解析|人物弧光|影评|剧评|书评|拉片|科普|精讲|评测|拆解|源码|指南|编程|零基础|入门|精通|全栈|相声|评书|脱口秀|自习室|学习陪伴|study\s*with\s*me|比赛回放|联赛)/iu;

export function normalizeWatchTimeShield(input = {}) {
  if (!input || typeof input !== "object") input = {};
  const presetKey = Object.hasOwn(SHIELD_PRESETS, input.preset || "") ? input.preset : "balanced";
  const base = SHIELD_PRESETS[presetKey];
  return {
    enabled: input.enabled !== false,
    preset: input.preset === "custom" ? "custom" : presetKey,
    protectFollowed: input.protectFollowed !== false,
    protectCourses: input.protectCourses !== false,
    minDurationSec: Math.round(bound(input.minDurationSec, base.minDurationSec, 300, 14400)),
    maxLowViews: Math.round(bound(input.maxLowViews, base.maxLowViews, 1000, 500000)),
    maxDanmakuRatio: Math.round(bound(input.maxDanmakuRatio, base.maxDanmakuRatio, 0, 0.05) * 100000) / 100000,
    maxLowDanmakuCount: Math.round(bound(input.maxLowDanmakuCount, base.maxLowDanmakuCount, 1, 200)),
    ultraLongSec: Math.round(bound(input.ultraLongSec, base.ultraLongSec, 1800, 36000)),
    ultraLongMaxViews: Math.round(bound(input.ultraLongMaxViews, base.ultraLongMaxViews, 5000, 1000000))
  };
}

function fmtDur(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
    : `${m}:${String(r).padStart(2, "0")}`;
}

function fmtNum(n) {
  if (n >= 1e8) return `${(n / 1e8).toFixed(1)}亿`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万`;
  return String(Math.round(n));
}

/**
 * Evaluates whether a feed item exhibits Bilibili's "Watch-Time Exploit" statistical fingerprint
 * (unfollowed long-duration cold-start / ultra-low-engagement background-listening or AI-recap spam).
 * Runs in O(1) with ZERO external requests; automatically skips `scope === "search"`.
 */
export function evaluateWatchTimeShield(item, config) {
  if (!config || !config.enabled || !item) return null;
  if (item.scope === "search") return null;
  if (item.isPromotion || item.category === "live" || String(item.videoId || "").startsWith("live:")) return null;

  const duration = Number.isFinite(item.duration) ? item.duration : null;
  if (duration === null || duration < config.minDurationSec) return null;

  const rcmdReason = String(item.rcmdReason || "");
  if (config.protectFollowed && (item.isFollowed === true || rcmdReason.includes("已关注"))) {
    return null;
  }

  const title = normalizePhrase(item.title || "");
  if (config.protectCourses && title && COURSE_PROTECT_RE.test(title)) {
    return null;
  }

  const views = Number.isFinite(item.views) ? item.views : null;
  const danmaku = Number.isFinite(item.danmaku) ? item.danmaku : null;
  const likes = Number.isFinite(item.likes) ? item.likes : null;

  // High-engagement shield: protects legitimate mid-size (>=15k views) long gameplay/commentary videos
  // with healthy audience interaction, normalized for duration (danmaku/min & danmaku/view-hour) so
  // multi-hour AI comic dumps and passive songlists never spoof engagement.
  const dmRatio = views !== null && views >= 1000 && danmaku !== null ? danmaku / views : null;
  const likeRatio = views !== null && views >= 1000 && likes !== null ? likes / views : null;
  const durMin = duration / 60;
  const durHours = duration / 3600;
  const dmPerMin = danmaku !== null && durMin > 0 ? danmaku / durMin : null;
  const dmPerViewHour = dmRatio !== null && durHours > 0 ? dmRatio / durHours : null;

  let strongEngagement = false;
  if (views !== null && views >= 15000) {
    if (likeRatio !== null) {
      strongEngagement = (
        (likeRatio >= 0.032 && (dmRatio === null || dmRatio >= 0.0012))
        || (
          likeRatio >= 0.018
          && dmRatio !== null && dmRatio >= 0.003
          && danmaku >= 45
          && dmPerMin >= 1.8
          && dmPerViewHour >= 0.0045
        )
      );
    } else if (duration < config.ultraLongSec) {
      strongEngagement = (
        dmRatio !== null && dmRatio >= 0.0055
        && danmaku >= 80
        && dmPerMin >= 2.5
        && dmPerViewHour >= 0.006
      );
    }
  }

  // Trigger 1: Ultra-long cold-start (e.g. >= 2 hours with < 100k views -> multi-season AI comic/novel dumps)
  if (duration >= config.ultraLongSec && views !== null && views < config.ultraLongMaxViews && !strongEngagement) {
    return `时长套利反制：未关注超长视频（${fmtDur(duration)}）仅 ${fmtNum(views)} 播放，疑似漫剧/挂机合集`;
  }

  // Trigger 2: Long low-views cold-start (always catches <15k true cold-start; catches 15k..maxLowViews unless strongly engaged)
  if (views !== null && views < config.maxLowViews && (views < 15000 || !strongEngagement)) {
    return `时长套利反制：未关注长视频（${fmtDur(duration)}）仅 ${fmtNum(views)} 播放（冷启矩阵特征）`;
  }

  // Trigger 3: Long ultra-low danmaku density (e.g. >= 25 min, 100k views / 6 danmaku -> background-listening playlist)
  if (
    dmRatio !== null
    && danmaku < config.maxLowDanmakuCount
    && config.maxDanmakuRatio > 0
    && dmRatio < config.maxDanmakuRatio
  ) {
    const pct = (dmRatio * 100).toFixed(3).replace(/0+$/u, "").replace(/\.$/u, "");
    return `时长套利反制：${fmtDur(duration)} 长视频极低弹幕密度（${danmaku}/${fmtNum(views)}，${pct}%），疑似挂机歌单`;
  }

  // Trigger 4: Long ultra-low like ratio (< 0.4% likes/views on >= 5k views -> passive background audio/bot views)
  if (
    views !== null && views >= 5000
    && likeRatio !== null && likeRatio < 0.004
    && (dmRatio === null || dmRatio < 0.002)
  ) {
    const pct = (likeRatio * 100).toFixed(2);
    return `时长套利反制：${fmtDur(duration)} 长视频极低点赞率（${pct}%），疑似挂机/低质合集`;
  }

  return null;
}

/**
 * Reverse-engineering diagnostics over all captured cards on a Bilibili page
 * (both kept, DOM-blocked, and 0ms network pre-filtered).
 */
export function analyzeFeedDiagnostics(entries = [], shieldConfig = null) {
  const durBuckets = [
    { key: "short", label: "< 10 分", total: 0, blocked: 0 },
    { key: "mid", label: "10–25 分", total: 0, blocked: 0 },
    { key: "playlist", label: "25–60 分（歌单高发）", total: 0, blocked: 0 },
    { key: "long", label: "1–2 小时", total: 0, blocked: 0 },
    { key: "recap", label: "≥ 2 小时（漫剧高发）", total: 0, blocked: 0 }
  ];
  const viewBuckets = [
    { key: "v1", label: "< 1 万", total: 0, blocked: 0 },
    { key: "v2", label: "1–5 万", total: 0, blocked: 0 },
    { key: "v3", label: "5–20 万", total: 0, blocked: 0 },
    { key: "v4", label: "≥ 20 万", total: 0, blocked: 0 }
  ];

  const zoneCounts = new Map();
  const tagCounts = new Map();
  const reasonCounts = new Map();

  let total = 0;
  let blocked = 0;
  let preFiltered = 0;
  let exploitHits = 0;
  let missingTname = 0;
  let withTags = 0;
  let followedCount = 0;

  const bumpMap = (map, key, isBlocked) => {
    if (!key) return;
    let rec = map.get(key);
    if (!rec) {
      rec = { name: key, total: 0, blocked: 0, kept: 0 };
      map.set(key, rec);
    }
    rec.total += 1;
    if (isBlocked) rec.blocked += 1;
    else rec.kept += 1;
  };

  for (const item of entries) {
    if (!item || typeof item !== "object") continue;
    total += 1;
    const isBlocked = item.action === "block";
    if (isBlocked) blocked += 1;
    if (item.source === "network") preFiltered += 1;
    if (item.isFollowed) followedCount += 1;
    if (!item.tname) missingTname += 1;
    if (item.tags?.length) withTags += 1;

    if (
      item.ruleId === "system-watchtime-shield"
      || item.ruleId === "net-watchtime-shield"
      || (shieldConfig && evaluateWatchTimeShield(item, shieldConfig))
    ) {
      exploitHits += 1;
    }

    if (Number.isFinite(item.duration)) {
      const idx = item.duration < 600 ? 0
        : item.duration < 1500 ? 1
        : item.duration < 3600 ? 2
        : item.duration < 7200 ? 3 : 4;
      durBuckets[idx].total += 1;
      if (isBlocked) durBuckets[idx].blocked += 1;
    }

    if (Number.isFinite(item.views)) {
      const idx = item.views < 10000 ? 0
        : item.views < 50000 ? 1
        : item.views < 200000 ? 2 : 3;
      viewBuckets[idx].total += 1;
      if (isBlocked) viewBuckets[idx].blocked += 1;
    }

    if (item.tname) bumpMap(zoneCounts, item.tname, isBlocked);
    if (Array.isArray(item.tags)) {
      for (const t of item.tags) bumpMap(tagCounts, t, isBlocked);
    }
    if (item.rcmdReason) bumpMap(reasonCounts, item.rcmdReason, isBlocked);
  }

  const topOf = (map, cap = 10) => [...map.values()]
    .sort((a, b) => b.total - a.total || b.kept - a.kept)
    .slice(0, cap);

  return {
    total,
    blocked,
    kept: total - blocked,
    preFiltered,
    exploitHits,
    missingTname,
    withTags,
    followedCount,
    durBuckets,
    viewBuckets,
    topZones: topOf(zoneCounts, 10),
    topTags: topOf(tagCounts, 16),
    topRcmdReasons: topOf(reasonCounts, 8)
  };
}
