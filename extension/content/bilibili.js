import { parseDuration, parseCompactNumber } from "../core/text.js";
import { PROMOTION_CATEGORIES } from "../core/catalog.js";
import { parseContentLink, videoKey, authorIdFromLink, isAdLink, canonicalContentId } from "../core/video.js";

export function getScope(location) {
  if (location.hostname === "search.bilibili.com") return "search";
  if (location.hostname !== "www.bilibili.com") return null;
  if (location.pathname === "/" || location.pathname === "/index.html") return "home";
  if (/^\/video\//u.test(location.pathname)) return "related";
  if (/^\/v\/popular\/(?:(?:all|weekly)\/?|rank\/all\/?)$/u.test(location.pathname)) return "popular";
  return null;
}

const SELECTORS = {
  home: ".bili-video-card, .floor-single-card, .bili-live-card",
  search: ".bili-video-card, .video-item, .bili-live-card, .media-card",
  related: ".video-page-card-small, .recommend-list-v1 .video-page-card",
  popular: ".video-card, .rank-item"
};

const CATEGORY_ICONS = {
  bangumi: "bangumi",
  guochuang: "guochuang",
  tv: "tv",
  movie: "movie",
  documentary: "documentary",
  manga: "manga",
  cheese: "course",
  match: "match",
  esports: "match",
  game_match: "match",
  live: "live"
};

const PROMO_LABEL_TO_KEY = new Map(Object.entries(PROMOTION_CATEGORIES).map(([k, v]) => [v, k]));

const AD_BADGE_RE = /(广告|创作推广|商业推广|品牌推广)/u;
const VERTICAL_BADGE_RE = /竖屏/u;

function text(element) {
  return element?.getAttribute("title")?.trim() || element?.textContent?.trim() || "";
}

function promotionCategory(card) {
  const rawLabel = text(card.querySelector(".badge .floor-title, .media-card-content-head-title-tag, .floor-title, .badge"));
  const label = rawLabel.replace(/^[^\p{L}\p{N}]+/u, "").trim();
  if (PROMO_LABEL_TO_KEY.has(label)) return PROMO_LABEL_TO_KEY.get(label);
  const icon = card.querySelector('.badge [id^="channel-icon-"]')?.id?.slice("channel-icon-".length);
  return CATEGORY_ICONS[icon] || "";
}

function cardTitle(element) {
  const title = element?.getAttribute("title")?.trim();
  if (title) return title;
  if (!element?.querySelector(".living,.bili-live-card__info--living")) return text(element);
  const clone = element.cloneNode(true);
  clone.querySelectorAll(".living,.bili-live-card__info--living").forEach(node => node.remove());
  return text(clone);
}

function extractStats(card) {
  const statNodes = card.querySelectorAll(
    ".bili-video-card__stats--item, .video-stat .play-text, .video-stat .like-text, .stat-item, .playinfo .info-text"
  );
  let views = null;
  let danmaku = null;
  if (statNodes.length >= 1) {
    views = parseCompactNumber(statNodes[0].textContent);
  }
  if (statNodes.length >= 2) {
    danmaku = parseCompactNumber(statNodes[1].textContent);
  }
  return { views, danmaku };
}

function extractRcmdReason(card) {
  const node = card.querySelector(
    ".bili-video-card__info--icon-text, .bili-video-card__info--rcmd, .rcmd-tag, .reason, .bili-video-card__info--ad, .ad-badge"
  );
  return text(node).slice(0, 120);
}

const extractionCache = new WeakMap();

function quickFingerprint(card, scope) {
  const primaryLink = card.querySelector('a[href*="/video/"], a[href*="live.bilibili.com/"], a[href*="cm.bilibili.com"], a[href]');
  const href = primaryLink?.getAttribute("href") || "";
  const titleEl = card.querySelector(".bili-video-card__info--tit, .bili-live-card__info--tit, .info-container .title, .video-name, .info .title, h3, a.title");
  const titleSig = titleEl?.getAttribute("title") || titleEl?.textContent?.slice(0, 64) || "";
  const durEl = card.querySelector('.bili-video-card__stats__duration, .bili-video-card__stats--duration, span[class*="duration"], .duration, .length');
  const durSig = durEl?.textContent?.trim() || "";
  const spaceLink = card.querySelector('a[href*="space.bilibili.com/"]');
  const authorHref = spaceLink?.getAttribute("href") || "";
  const authorEl = card.querySelector(".bili-video-card__info--author, .bili-live-card__info--author, .up-name__text, .up-name, .upname .name");
  const authorSig = authorEl?.textContent?.trim().slice(0, 24) || "";
  return `${scope}\0${href}\0${titleSig}\0${durSig}\0${authorHref}\0${authorSig}`;
}

function extractFresh(card, scope) {
  const floorCard = card.matches(".floor-single-card");
  const liveCard = card.matches(".bili-live-card");
  const mediaCard = card.matches(".media-card");
  if (floorCard && card.querySelector(".floor-skeleton")) return null;

  const titleNode = floorCard
    ? card.querySelector(".info-container .title")
    : mediaCard
      ? card.querySelector(".media-card-content-head-title a[title], .media-card-content-head-title a[href]")
      : card.querySelector(".bili-live-card__info--tit, .bili-video-card__info--tit, .video-name, .info .title, h3, a.title");
  const subtitleNode = floorCard ? card.querySelector(".info-container .sub-title") : null;
  const subtitle = text(subtitleNode?.closest("p")) || text(subtitleNode);
  const title = cardTitle(titleNode) || (floorCard ? subtitle : "");

  const preferred = titleNode?.closest("a[href]") || titleNode?.querySelector("a[href]");
  const link = (parseContentLink(preferred?.getAttribute("href")) ? preferred : null)
    || card.querySelector(floorCard
      ? ".cover-container a[href]"
      : mediaCard
        ? ".media-card-image[href]"
        : '.bili-live-card__image--link, a[href*="/video/"], a[href*="live.bilibili.com/"], a[href*="cm.bilibili.com"]');

  const href = link?.getAttribute("href") || preferred?.getAttribute("href") || "";
  const videoId = parseContentLink(href)?.videoId || "";
  const rcmdReason = extractRcmdReason(card);

  const hasAdMarker = Boolean(
    isAdLink(href)
    || card.querySelector(".bili-video-card__info--ad, .ad-badge, .bili-video-card__info--creative-ad, svg.ad-icon")
    || AD_BADGE_RE.test(rcmdReason)
  );
  const isVertical = Boolean(
    card.querySelector(".bili-video-card__stats--vertical, .vertical-tag")
    || VERTICAL_BADGE_RE.test(rcmdReason)
  );
  const isLive = videoId.startsWith("live:");
  const isPromotion = floorCard || mediaCard || isLive || hasAdMarker;
  const category = hasAdMarker
    ? "ad"
    : isLive
      ? "live"
      : floorCard || mediaCard
        ? promotionCategory(card)
        : isVertical
          ? "vertical"
          : "";

  if (!title || (!isPromotion && !videoId) || (liveCard && !isLive)
    || (mediaCard && !/^(?:ep|ss)\d+$/u.test(videoId))) return null;

  let authorId = "";
  let authorLink = null;
  if (!mediaCard) {
    const spaceLink = card.querySelector('a[href*="space.bilibili.com/"]');
    if (spaceLink) {
      authorId = authorIdFromLink(spaceLink.getAttribute("href"));
      if (authorId) authorLink = spaceLink;
    }
    if (!authorId) {
      for (const a of card.querySelectorAll("a[href]")) {
        const uid = authorIdFromLink(a.getAttribute("href"));
        if (uid) { authorId = uid; authorLink = a; break; }
      }
    }
  }

  const authorNode = mediaCard ? null : card.querySelector(".upname .name, .up-name__text")
    || card.querySelector(".bili-live-card__info--author, .bili-video-card__info--author, .up-name, .upname, .author")
    || authorLink;

  const durationNode = card.querySelector('.bili-video-card__stats__duration, .bili-video-card__stats--duration, span[class*="duration"], .duration, .length');
  const { views, danmaku } = isLive || floorCard || mediaCard ? { views: null, danmaku: null } : extractStats(card);

  const wrapper = scope === "home"
    ? card.closest(".feed-card") || card.closest(".bili-feed-card")
    : scope === "search"
      ? card.closest(".video-list-item") || (card.parentElement?.matches(".col_3") ? card.parentElement : null)
      : null;
  const root = wrapper && wrapper.querySelectorAll(SELECTORS[scope]).length === 1 ? wrapper : card;

  const cleanTitle = title.slice(0, 512);
  return {
    card,
    root,
    key: videoKey({ videoId, category, title: cleanTitle }),
    site: "bilibili",
    scope,
    videoId: canonicalContentId(videoId),
    isPromotion,
    isAd: hasAdMarker,
    isVertical,
    category,
    subtitle,
    title: cleanTitle,
    authorName: text(authorNode).replace(/^UP主[:：]?\s*/u, "").slice(0, 100),
    authorId,
    duration: isLive ? null : parseDuration(durationNode?.textContent),
    views,
    danmaku,
    likes: null,
    pubdate: null,
    tid: null,
    tname: "",
    desc: "",
    rcmdReason,
    isFollowed: Boolean(rcmdReason.includes("已关注") || card.querySelector(".bili-video-card__info--followed")),
    tags: [],
    tagsReady: false
  };
}

function extractCached(card, scope) {
  const fp = quickFingerprint(card, scope);
  const cached = extractionCache.get(card);
  if (cached && cached.fp === fp && cached.parent === card.parentElement && cached.item?.root?.isConnected) {
    return cached.item;
  }
  const item = extractFresh(card, scope);
  if (item) extractionCache.set(card, { fp, parent: card.parentElement, item });
  else extractionCache.delete(card);
  return item;
}

/**
 * Merges network-intercepted rich metadata (tname, desc, views, danmaku, likes, pubdate,
 * rcmdReason, ad flags, tags) onto a DOM-extracted card item with zero extra requests.
 */
export function mergeNetworkMetadata(item, netMeta) {
  if (!netMeta) return item;
  const mergedTags = item.tags?.length ? item.tags : (netMeta.tags || []);
  return {
    ...item,
    authorId: item.authorId || netMeta.authorId || "",
    authorName: item.authorName || netMeta.authorName || "",
    duration: item.duration ?? netMeta.duration ?? null,
    views: item.views ?? netMeta.views ?? null,
    danmaku: item.danmaku ?? netMeta.danmaku ?? null,
    likes: item.likes ?? netMeta.likes ?? null,
    pubdate: item.pubdate ?? netMeta.pubdate ?? null,
    tid: item.tid ?? netMeta.tid ?? null,
    tname: item.tname || netMeta.tname || "",
    desc: item.desc || netMeta.desc || "",
    rcmdReason: item.rcmdReason || netMeta.rcmdReason || "",
    isFollowed: item.isFollowed || netMeta.isFollowed === true,
    isAd: item.isAd || netMeta.isAd === true,
    isVertical: item.isVertical || netMeta.isVertical === true,
    isPromotion: item.isPromotion || netMeta.isPromotion === true,
    category: item.category || netMeta.category || "",
    tags: mergedTags,
    tagsReady: item.tagsReady || netMeta.tagsReady === true
  };
}

export function collectItems(document, scope, networkMetaMap = null) {
  const selector = SELECTORS[scope];
  if (!selector) return [];
  const nodes = document.querySelectorAll(selector);
  const items = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const card = nodes[i];
    if (card.parentElement?.closest(selector)) continue;
    const base = extractCached(card, scope);
    if (!base) continue;
    const netMeta = networkMetaMap && base.videoId ? networkMetaMap.get(base.videoId) : null;
    items.push(netMeta ? mergeNetworkMetadata(base, netMeta) : base);
  }
  return items;
}

export function currentItem(card, scope, networkMetaMap = null) {
  if (!card?.isConnected || !SELECTORS[scope] || !card.matches(SELECTORS[scope])) return null;
  const item = extractFresh(card, scope);
  if (!item) return null;
  const netMeta = networkMetaMap && item.videoId ? networkMetaMap.get(item.videoId) : null;
  return netMeta ? mergeNetworkMetadata(item, netMeta) : item;
}

function nonExtensionClassesEqual(a, b) {
  const listA = String(a || "").split(/\s+/u).filter(c => c && !c.startsWith("feedsieve-"));
  const listB = String(b || "").split(/\s+/u).filter(c => c && !c.startsWith("feedsieve-"));
  if (listA.length !== listB.length) return false;
  if (listA.length === 0) return true;
  const setA = new Set(listA);
  for (let i = 0; i < listB.length; i += 1) {
    if (!setA.has(listB[i])) return false;
  }
  return true;
}

const CARD_CLASS_HINT_RE = /\b(?:bili-video-card|floor-single-card|bili-live-card|video-item|media-card|video-page-card-small|video-page-card|video-card|rank-item|feedsieve-card)\b/u;

export function isVideoMutation(mutation, scope) {
  const selector = SELECTORS[scope];
  if (!selector) return false;
  const target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
  if (!target) return false;

  if (mutation.type === "attributes" && mutation.attributeName === "class") {
    const currClass = target.getAttribute("class") || "";
    const oldClass = mutation.oldValue || "";
    if (nonExtensionClassesEqual(oldClass, currClass)) return false;
    if (CARD_CLASS_HINT_RE.test(oldClass) || CARD_CLASS_HINT_RE.test(currClass)) return true;
  }

  if (target.closest(selector)) return true;
  if (mutation.type !== "childList") return false;

  for (let i = 0; i < mutation.addedNodes.length; i += 1) {
    const node = mutation.addedNodes[i];
    if (node.nodeType === 1 && (node.matches(selector) || node.querySelector(selector))) return true;
  }
  for (let i = 0; i < mutation.removedNodes.length; i += 1) {
    const node = mutation.removedNodes[i];
    if (node.nodeType === 1 && (node.matches(selector) || node.querySelector(selector))) return true;
  }
  return false;
}

export const bilibili = {
  scope: getScope,
  collect: collectItems,
  isMutation: isVideoMutation,
  attributes: ["title", "href", "id", "class"]
};
