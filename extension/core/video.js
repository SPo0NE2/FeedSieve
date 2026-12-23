import { PROMOTION_CATEGORIES, PAGE_SCOPES } from "./catalog.js";

export function isContentId(value) {
  return /^(BV[a-zA-Z0-9]{10}|av\d+|(?:ep|ss|mc)\d+|cheese:(?:ep|ss)\d+|live:[1-9]\d*)$/iu.test(value);
}

export function canonicalContentId(value) {
  const contentId = String(value || "").trim();
  if (!contentId) return "";
  return /^bv/iu.test(contentId) ? contentId.replace(/^bv/iu, "BV") : contentId.toLowerCase();
}

export function authorIdFromLink(value) {
  let url;
  try { url = new URL(value, "https://www.bilibili.com/"); }
  catch { return ""; }
  if (!["https:", "http:"].includes(url.protocol) || url.hostname !== "space.bilibili.com"
    || url.username || url.password || url.port) return "";
  return url.pathname.match(/^\/(\d+)(?:\/|$)/u)?.[1] || "";
}

export function parseContentLink(value) {
  if (!value) return null;
  let url;
  try { url = new URL(value, "https://www.bilibili.com/"); }
  catch { return null; }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) return null;
  if (url.hostname === "www.bilibili.com" || url.hostname === "m.bilibili.com") {
    const video = url.pathname.match(/^\/video\/(BV[a-zA-Z0-9]{10}|av\d+)(?:\/|$)/iu);
    if (video) return { videoId: canonicalContentId(video[1]) };
    const program = url.pathname.match(/^\/bangumi\/play\/((?:ep|ss)\d+)(?:\/|$)/iu);
    if (program) return { videoId: program[1].toLowerCase() };
    const course = url.pathname.match(/^\/cheese\/play\/((?:ep|ss)\d+)(?:\/|$)/iu);
    if (course) return { videoId: `cheese:${course[1].toLowerCase()}` };
  }
  if (url.hostname === "manga.bilibili.com") {
    const manga = url.pathname.match(/^\/(?:m\/)?detail\/(mc\d+)(?:\/|$)/iu);
    if (manga) return { videoId: manga[1].toLowerCase() };
  }
  if (url.hostname === "live.bilibili.com") {
    const room = url.pathname.match(/^\/([1-9]\d*)(?:\/|$)/u);
    if (room) return { videoId: `live:${room[1]}` };
  }
  return null;
}

export function isAdLink(value) {
  if (!value) return false;
  try {
    const url = new URL(value, "https://www.bilibili.com/");
    return url.hostname === "cm.bilibili.com" || url.hostname.endsWith(".cm.bilibili.com")
      || url.searchParams.has("ad_extra") || url.pathname.startsWith("/cm/");
  } catch {
    return false;
  }
}

export function contentIdFromInput(value) {
  const input = String(value || "").trim();
  const parsed = parseContentLink(input);
  return parsed ? parsed.videoId : canonicalContentId(input);
}

export function contentUrlFromId(value) {
  const videoId = canonicalContentId(value);
  if (/^(BV[a-zA-Z0-9]{10}|av\d+)$/iu.test(videoId)) return `https://www.bilibili.com/video/${videoId}`;
  if (/^(?:ep|ss)\d+$/iu.test(videoId)) return `https://www.bilibili.com/bangumi/play/${videoId}`;
  if (/^cheese:(?:ep|ss)\d+$/iu.test(videoId)) return `https://www.bilibili.com/cheese/play/${videoId.slice(7)}`;
  if (/^mc\d+$/iu.test(videoId)) return `https://manga.bilibili.com/detail/${videoId}`;
  if (/^live:[1-9]\d*$/iu.test(videoId)) return `https://live.bilibili.com/${videoId.slice(5)}`;
  return "";
}

export function videoKey(item) {
  const id = canonicalContentId(item.videoId);
  return id ? `bilibili:${id}` : `bilibili:floor:${item.category || ""}:${String(item.title || "").slice(0, 120)}`;
}

function finiteOrNull(value, min = 0) {
  const num = Number(value);
  return Number.isFinite(num) && num >= min ? num : null;
}

export function videoSnapshot(item) {
  const tags = Array.isArray(item.tags)
    ? [...new Set(item.tags.filter(t => typeof t === "string").map(t => t.trim().slice(0, 100)).filter(Boolean))].slice(0, 30)
    : [];
  const tname = String(item.tname || "").trim().slice(0, 60);
  return {
    site: "bilibili",
    scope: Object.hasOwn(PAGE_SCOPES, item.scope || "") ? item.scope : "home",
    videoId: canonicalContentId(item.videoId || "").slice(0, 40),
    title: String(item.title || "").slice(0, 512),
    authorName: String(item.authorName || "").slice(0, 100),
    authorId: String(item.authorId || "").slice(0, 24),
    duration: finiteOrNull(item.duration, 0),
    views: finiteOrNull(item.views, 0),
    danmaku: finiteOrNull(item.danmaku, 0),
    likes: finiteOrNull(item.likes, 0),
    pubdate: finiteOrNull(item.pubdate, 0),
    tid: finiteOrNull(item.tid, 1),
    tname,
    desc: String(item.desc || "").slice(0, 512),
    rcmdReason: String(item.rcmdReason || "").slice(0, 120),
    isFollowed: item.isFollowed === true,
    isPromotion: item.isPromotion === true,
    isAd: item.isAd === true,
    isVertical: item.isVertical === true,
    category: Object.hasOwn(PROMOTION_CATEGORIES, item.category || "") ? item.category : "",
    subtitle: String(item.subtitle || "").slice(0, 512),
    tags,
    tagsReady: item.tagsReady === true
  };
}
