import { canonicalContentId, parseContentLink, isAdLink } from "./video.js";
import { parseDuration, parseCompactNumber } from "./text.js";
import { resolveZoneName } from "./bilibili-zones.js";

const FEED_API_PATTERNS = [
  { scope: "home", kind: "home-rcmd", re: /\/x\/web-interface\/(?:wbi\/)?index\/top\/(?:feed\/)?rcmd(?:\?|$)/u },
  { scope: "popular", kind: "popular", re: /\/x\/web-interface\/popular(?:\/series\/one)?(?:\?|$)/u },
  { scope: "popular", kind: "ranking", re: /\/x\/web-interface\/ranking\/v2(?:\?|$)/u },
  { scope: "related", kind: "related", re: /\/x\/web-interface\/archive\/related(?:\?|$)/u },
  { scope: "related", kind: "view-detail", re: /\/x\/web-interface\/(?:wbi\/)?view\/detail(?:\?|$)/u },
  { scope: "search", kind: "search-all", re: /\/x\/web-interface\/(?:wbi\/)?search\/all\/v2(?:\?|$)/u },
  { scope: "search", kind: "search-type", re: /\/x\/web-interface\/(?:wbi\/)?search\/type(?:\?|$)/u }
];

export function matchFeedApi(url) {
  if (!url || typeof url !== "string") return null;
  for (const entry of FEED_API_PATTERNS) {
    if (entry.re.test(url)) return { scope: entry.scope, kind: entry.kind };
  }
  return null;
}

function stripHtmlTags(str) {
  return String(str || "").replace(/<[^>]*>/gu, "").replace(/&amp;/gu, "&")
    .replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, '"').replace(/&#39;/gu, "'").trim();
}

function mapGotoCategory(goto, businessInfo) {
  if (businessInfo?.is_ad || businessInfo?.is_ad_loc || goto === "ad") return "ad";
  if (goto === "live") return "live";
  if (goto === "vertical_av") return "vertical";
  if (goto === "ogv" || goto === "bangumi") return "bangumi";
  if (goto === "cheese") return "course";
  if (goto === "manga") return "manga";
  if (goto === "match" || goto === "esports" || businessInfo?.card_type === "match") return "match";
  return "";
}

function normalizeRawArchive(raw, scope) {
  if (!raw || typeof raw !== "object") return null;
  const bvid = raw.bvid || (typeof raw.uri === "string" ? parseContentLink(raw.uri)?.videoId : "") || "";
  const aid = raw.aid || (raw.goto === "av" || raw.goto === "vertical_av" ? raw.id : "");
  let videoId = canonicalContentId(bvid || (aid ? `av${aid}` : ""));
  if (!videoId && raw.goto === "live" && raw.room_info?.room_id) {
    videoId = `live:${raw.room_info.room_id}`;
  }
  if (!videoId && raw.roomid) {
    videoId = `live:${raw.roomid}`;
  }
  if (!videoId && typeof raw.arcurl === "string") {
    videoId = parseContentLink(raw.arcurl)?.videoId || "";
  }
  if (!videoId) return null;

  const isAd = Boolean(
    raw.is_ad || raw.is_ad_loc || raw.business_info?.is_ad || raw.business_info?.is_ad_loc
    || raw.goto === "ad" || isAdLink(raw.uri) || isAdLink(raw.business_info?.url)
  );
  const isVertical = raw.goto === "vertical_av";
  const category = mapGotoCategory(raw.goto, raw.business_info);
  const isPromotion = isAd || Boolean(category && category !== "vertical");

  const stat = raw.stat || {};
  const views = parseCompactNumber(stat.view ?? raw.play);
  const danmaku = parseCompactNumber(stat.danmaku ?? raw.video_review ?? raw.danmaku);
  const likes = parseCompactNumber(stat.like ?? raw.like);
  const duration = parseDuration(raw.duration);

  const rawTags = typeof raw.tag === "string" && raw.tag.trim()
    ? raw.tag.split(/[,，]/u).map(t => t.trim()).filter(Boolean).slice(0, 30)
    : [];

  const rcmdReason = typeof raw.rcmd_reason === "string"
    ? raw.rcmd_reason.trim()
    : String(raw.rcmd_reason?.content || "").trim();

  return {
    scope,
    videoId,
    title: stripHtmlTags(raw.title || ""),
    authorName: String(raw.owner?.name || raw.author || raw.room_info?.uname || "").trim().slice(0, 100),
    authorId: String(raw.owner?.mid || raw.mid || raw.room_info?.uid || "").trim().slice(0, 24),
    duration,
    views,
    danmaku,
    likes,
    pubdate: Number.isFinite(Number(raw.pubdate)) ? Number(raw.pubdate) : null,
    tid: Number.isFinite(Number(raw.tid)) && Number(raw.tid) > 0 ? Number(raw.tid) : null,
    tname: resolveZoneName(raw.tname || raw.typename, raw.tid),
    desc: stripHtmlTags(raw.desc || raw.description || "").slice(0, 512),
    rcmdReason: rcmdReason.slice(0, 120),
    isFollowed: Boolean(raw.is_followed || rcmdReason.includes("已关注")),
    isAd,
    isVertical,
    isPromotion,
    category,
    tags: rawTags,
    tagsReady: rawTags.length > 0
  };
}

/**
 * Extracts normalized rich metadata records from a Bilibili feed/search/popular/related JSON payload.
 */
export function extractNetworkMetadata(url, payload) {
  const api = matchFeedApi(url);
  if (!api || !payload || typeof payload !== "object" || payload.code !== 0) return [];
  const data = payload.data;
  if (!data) return [];

  let list = [];
  if (api.kind === "home-rcmd" && Array.isArray(data.item)) {
    list = data.item;
  } else if ((api.kind === "popular" || api.kind === "ranking") && Array.isArray(data.list)) {
    list = data.list;
  } else if (api.kind === "related" && Array.isArray(data)) {
    list = data;
  } else if (api.kind === "view-detail" && Array.isArray(data.Related)) {
    list = data.Related;
  } else if (api.kind === "search-all" && Array.isArray(data.result)) {
    for (const group of data.result) {
      if (group?.result_type === "video" && Array.isArray(group.data)) {
        list.push(...group.data);
      }
    }
  } else if (api.kind === "search-type" && Array.isArray(data.result)) {
    list = data.result;
  }

  const items = [];
  for (const raw of list) {
    const normalized = normalizeRawArchive(raw, api.scope);
    if (normalized) items.push(normalized);
  }
  return items;
}

/**
 * Builds a minimal, pure-JSON configuration snapshot for `page-bridge.js` (`world: "MAIN"`).
 * Only includes safe, stateless fast-path rules (contentIds, author UIDs, categories, ads)
 * so network pre-filtering is ultra-fast (<0.2ms) and never breaks Bilibili hydration.
 */
export function buildBridgeConfig(state) {
  const s = state.settings;
  const allowIds = [];
  const allowUids = [];
  const blockIds = [];
  const blockUids = [];
  const now = Date.now();
  let hasComplexAllow = false;
  let fastMusic = false;
  let fastRecap = false;

  for (const rule of state.rules) {
    if (!rule.enabled || (rule.expiresAt !== undefined && rule.expiresAt <= now)) continue;
    const keys = Object.keys(rule.match || {});
    if (rule.action === "allow") {
      const simpleAllow = !rule.exclude && !rule.filters && rule.matchMode !== "all" && rule.matchMode !== "score"
        && keys.length === 1
        && (keys[0] === "contentIds"
          || (keys[0] === "authors" && rule.match.authors.uids && !rule.match.authors.names && !rule.match.authors.patterns));
      if (!simpleAllow) {
        hasComplexAllow = true;
        continue;
      }
      if (keys[0] === "contentIds") allowIds.push(...rule.match.contentIds);
      else allowUids.push(...rule.match.authors.uids);
      continue;
    }
    if (rule.exclude || rule.filters || rule.matchMode === "all" || rule.matchMode === "score") continue;
    if (rule.action === "block" && rule.match?.heuristics?.length) {
      if (rule.match.heuristics.includes("music-compilation")) fastMusic = true;
      if (rule.match.heuristics.includes("long-recap-spam")) fastRecap = true;
    }
    if (keys.length !== 1) continue;
    const only = keys[0];
    if (rule.action === "block") {
      if (only === "contentIds") blockIds.push(...rule.match.contentIds);
      if (only === "authors" && rule.match.authors.uids && !rule.match.authors.names && !rule.match.authors.patterns) {
        blockUids.push(...rule.match.authors.uids);
      }
    }
  }

  return {
    enabled: Boolean(s.enabled),
    harvest: Boolean(s.metadata?.networkIntercept !== false),
    preFilter: Boolean(
      !hasComplexAllow
      && s.enabled
      && s.displayMode === "collapse"
      && s.metadata?.networkIntercept !== false
      && s.metadata?.preFilterNetwork !== false
    ),
    scopes: { ...s.scopes },
    promotionCategories: [...(s.promotionCategories || [])],
    watchTimeShield: s.watchTimeShield ? { ...s.watchTimeShield } : { enabled: false },
    learner: s.learner?.enabled && (s.learner.blockCount || 0) >= (s.learner.minBlockSamples || 3)
      ? {
          enabled: true,
          threshold: s.learner.threshold ?? 0.78,
          bias: s.learner.bias ?? -0.35,
          weights: { ...(s.learner.weights || {}) }
        }
      : { enabled: false },
    fastHeuristics: { music: fastMusic, recap: fastRecap },
    allowIds: [...new Set(allowIds)],
    allowUids: [...new Set(allowUids)],
    blockIds: [...new Set(blockIds)],
    blockUids: [...new Set(blockUids)]
  };
}
