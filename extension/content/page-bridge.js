/**
 * FeedSieve v2.0 Page Bridge (runs in MAIN world at document_start).
 *
 * Responsibilities:
 * 1. Passively harvest rich JSON metadata (zone/tname, desc, views, danmaku, likes,
 *    pubdate, rcmd_reason, ad flags, search tags) from Bilibili feed/search/popular/related APIs
 *    with ZERO extra network requests.
 * 2. Optionally pre-filter confirmed hard-blocked items (ads, blocked UIDs/BV IDs, disabled
 *    special card categories) before Vue/React renders them for 0ms zero-flicker filtering.
 *
 * Fail-safe guarantee: any error transparently falls back to the original unmodified response.
 */
(() => {
  if (window.__FEEDSIEVE_BRIDGE_V2__) return;
  window.__FEEDSIEVE_BRIDGE_V2__ = true;

  const ORIGIN = window.location.origin;
  const API_MATCHERS = [
    { scope: "home", kind: "home-rcmd", re: /\/x\/web-interface\/(?:wbi\/)?index\/top\/(?:feed\/)?rcmd(?:\?|$)/ },
    { scope: "popular", kind: "popular", re: /\/x\/web-interface\/popular(?:\/series\/one)?(?:\?|$)/ },
    { scope: "popular", kind: "ranking", re: /\/x\/web-interface\/ranking\/v2(?:\?|$)/ },
    { scope: "related", kind: "related", re: /\/x\/web-interface\/archive\/related(?:\?|$)/ },
    { scope: "related", kind: "view-detail", re: /\/x\/web-interface\/(?:wbi\/)?view\/detail(?:\?|$)/ },
    { scope: "search", kind: "search-all", re: /\/x\/web-interface\/(?:wbi\/)?search\/all\/v2(?:\?|$)/ },
    { scope: "search", kind: "search-type", re: /\/x\/web-interface\/(?:wbi\/)?search\/type(?:\?|$)/ }
  ];

  let config = {
    enabled: false,
    harvest: true,
    preFilter: false,
    scopes: { home: true, search: false, related: false, popular: false },
    promotionCategories: new Set(),
    allowIds: new Set(),
    allowUids: new Set(),
    blockIds: new Set(),
    blockUids: new Set()
  };

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== ORIGIN) return;
    const msg = event.data;
    if (!msg || msg.__feedsieve !== "NET_CONFIG" || !msg.config) return;
    const c = msg.config;
    config = {
      enabled: Boolean(c.enabled),
      harvest: c.harvest !== false,
      preFilter: Boolean(c.preFilter),
      scopes: c.scopes || { home: true, search: false, related: false, popular: false },
      promotionCategories: new Set(c.promotionCategories || []),
      allowIds: new Set(c.allowIds || []),
      allowUids: new Set(c.allowUids || []),
      blockIds: new Set(c.blockIds || []),
      blockUids: new Set(c.blockUids || [])
    };
  });

  function matchApi(url) {
    if (typeof url !== "string") return null;
    for (let i = 0; i < API_MATCHERS.length; i += 1) {
      if (API_MATCHERS[i].re.test(url)) return API_MATCHERS[i];
    }
    return null;
  }

  function canonicalId(raw) {
    const bvid = raw.bvid || "";
    if (/^bv[a-zA-Z0-9]{10}$/i.test(bvid)) return "BV" + bvid.slice(2);
    const aid = raw.aid || ((raw.goto === "av" || raw.goto === "vertical_av") ? raw.id : "");
    if (aid && /^\d+$/.test(String(aid))) return "av" + aid;
    if (raw.goto === "live" && raw.room_info?.room_id) return "live:" + raw.room_info.room_id;
    if (raw.roomid) return "live:" + raw.roomid;
    return "";
  }

  function stripHtml(str) {
    return String(str || "").replace(/<[^>]*>/g, "").trim();
  }

  function categoryOf(raw) {
    const bi = raw.business_info;
    if (raw.is_ad || raw.is_ad_loc || bi?.is_ad || bi?.is_ad_loc || raw.goto === "ad") return "ad";
    if (raw.goto === "live") return "live";
    if (raw.goto === "vertical_av") return "vertical";
    if (raw.goto === "ogv" || raw.goto === "bangumi") return "bangumi";
    if (raw.goto === "cheese") return "course";
    if (raw.goto === "manga") return "manga";
    if (raw.goto === "match" || raw.goto === "esports" || bi?.card_type === "match") return "match";
    return "";
  }

  function extractItem(raw, scope) {
    if (!raw || typeof raw !== "object") return null;
    const videoId = canonicalId(raw);
    if (!videoId) return null;
    const cat = categoryOf(raw);
    const isAd = cat === "ad";
    const isVertical = cat === "vertical";
    const stat = raw.stat || {};
    const rawTags = typeof raw.tag === "string" && raw.tag.trim()
      ? raw.tag.split(/[,，]/).map(t => t.trim()).filter(Boolean).slice(0, 30)
      : [];
    return {
      scope,
      videoId,
      title: stripHtml(raw.title || "").slice(0, 512),
      authorName: String(raw.owner?.name || raw.author || raw.room_info?.uname || "").trim().slice(0, 100),
      authorId: String(raw.owner?.mid || raw.mid || raw.room_info?.uid || "").trim().slice(0, 24),
      duration: typeof raw.duration === "number" ? raw.duration : null,
      views: typeof (stat.view ?? raw.play) === "number" ? (stat.view ?? raw.play) : null,
      danmaku: typeof (stat.danmaku ?? raw.video_review) === "number" ? (stat.danmaku ?? raw.video_review) : null,
      likes: typeof (stat.like ?? raw.like) === "number" ? (stat.like ?? raw.like) : null,
      pubdate: typeof raw.pubdate === "number" ? raw.pubdate : null,
      tid: Number.isFinite(Number(raw.tid)) ? Number(raw.tid) : null,
      tname: String(raw.tname || raw.typename || "").trim().slice(0, 60),
      desc: stripHtml(raw.desc || raw.description || "").slice(0, 512),
      rcmdReason: String(typeof raw.rcmd_reason === "string" ? raw.rcmd_reason : raw.rcmd_reason?.content || "").trim().slice(0, 120),
      isAd,
      isVertical,
      isPromotion: isAd || Boolean(cat && cat !== "vertical"),
      category: cat,
      tags: rawTags,
      tagsReady: rawTags.length > 0
    };
  }

  function shouldPreFilter(meta) {
    if (!meta) return null;
    if (config.allowIds.has(meta.videoId) || (meta.authorId && config.allowUids.has(meta.authorId))) {
      return null;
    }
    if (config.blockIds.has(meta.videoId)) return { ruleId: "net-id", ruleName: "网络层预过滤", reason: `内容编号：${meta.videoId}` };
    if (meta.authorId && config.blockUids.has(meta.authorId)) {
      return { ruleId: "net-uid", ruleName: "网络层预过滤", reason: `UP 主：${meta.authorName || meta.authorId}` };
    }
    if (meta.category && config.promotionCategories.has(meta.category)) {
      return { ruleId: `system-promotion:${meta.category}`, ruleName: `特殊推荐 · ${meta.category}`, reason: `网络层预拦截：${meta.category}` };
    }
    return null;
  }

  function processPayload(api, json, harvestOnly = false) {
    if (!json || typeof json !== "object" || json.code !== 0 || !json.data) return { modified: false, json };
    const harvested = [];
    const preFiltered = [];
    const canPreFilter = !harvestOnly && config.preFilter && config.enabled && config.scopes[api.scope] && (api.kind === "home-rcmd" || api.kind === "popular" || api.kind === "related");

    const filterArray = arr => {
      if (!Array.isArray(arr)) return arr;
      const kept = [];
      for (let i = 0; i < arr.length; i += 1) {
        const raw = arr[i];
        const meta = extractItem(raw, api.scope);
        if (meta) harvested.push(meta);
        if (canPreFilter && meta) {
          const hit = shouldPreFilter(meta);
          if (hit) {
            preFiltered.push({ ...meta, ...hit });
            continue;
          }
        }
        kept.push(raw);
      }
      // Safety floor: never return an empty list if original had items (prevents Bilibili "no more data" state)
      if (canPreFilter && arr.length > 0 && kept.length === 0) {
        preFiltered.length = 0;
        return arr;
      }
      return kept;
    };

    let modified = false;
    if (api.kind === "home-rcmd" && Array.isArray(json.data.item)) {
      const next = filterArray(json.data.item);
      if (next.length !== json.data.item.length) {
        json.data.item = next;
        modified = true;
      }
    } else if ((api.kind === "popular" || api.kind === "ranking") && Array.isArray(json.data.list)) {
      const next = filterArray(json.data.list);
      if (next.length !== json.data.list.length) {
        json.data.list = next;
        modified = true;
      }
    } else if (api.kind === "related" && Array.isArray(json.data)) {
      const next = filterArray(json.data);
      if (next.length !== json.data.length) {
        json.data = next;
        modified = true;
      }
    } else if (api.kind === "view-detail" && Array.isArray(json.data.Related)) {
      filterArray(json.data.Related);
    } else if (api.kind === "search-all" && Array.isArray(json.data.result)) {
      for (const group of json.data.result) {
        if (group?.result_type === "video" && Array.isArray(group.data)) {
          filterArray(group.data);
        }
      }
    } else if (api.kind === "search-type" && Array.isArray(json.data.result)) {
      filterArray(json.data.result);
    }

    if (config.harvest && harvested.length) {
      window.postMessage({ __feedsieve: "NET_META", version: 2, items: harvested }, ORIGIN);
    }
    if (preFiltered.length) {
      window.postMessage({ __feedsieve: "NET_PREFILTERED", version: 2, items: preFiltered }, ORIGIN);
    }
    return { modified, json };
  }

  // Wrap window.fetch
  const nativeFetch = window.fetch;
  if (typeof nativeFetch === "function") {
    window.fetch = function feedsieveFetch(input, init) {
      const url = typeof input === "string" ? input : input?.url || "";
      const api = matchApi(url);
      if (!api || (!config.harvest && !config.preFilter)) {
        return nativeFetch.apply(this, arguments);
      }
      return nativeFetch.apply(this, arguments).then(response => {
        try {
          if (!response || !response.ok) return response;
          const ct = response.headers.get("content-type") || "";
          if (!ct.includes("application/json")) return response;
          const clone = response.clone();
          // Harvest-only fast path: return the original response immediately (0ms added latency!)
          if (!config.preFilter || !config.enabled) {
            void clone.json().then(json => processPayload(api, json, true)).catch(() => {});
            return response;
          }
          return clone.json().then(json => {
            const { modified, json: nextJson } = processPayload(api, json, false);
            if (!modified) return response;
            return new Response(JSON.stringify(nextJson), {
              status: response.status,
              statusText: response.statusText,
              headers: response.headers
            });
          }).catch(() => response);
        } catch {
          return response;
        }
      });
    };
  }

  // Wrap XMLHttpRequest for passive metadata harvesting
  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function feedsieveOpen(method, url) {
    this.__fsApi = matchApi(typeof url === "string" ? url : String(url || ""));
    return nativeOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function feedsieveSend() {
    if (this.__fsApi && config.harvest) {
      this.addEventListener("load", () => {
        try {
          if (this.status !== 200 || (this.responseType && this.responseType !== "text" && this.responseType !== "json")) return;
          const json = this.responseType === "json" ? this.response : JSON.parse(this.responseText);
          processPayload(this.__fsApi, json, true);
        } catch {}
      });
    }
    return nativeSend.apply(this, arguments);
  };

  // Harvest initial SSR card metadata from window.__INITIAL_STATE__ (0 extra requests!)
  function harvestInitialState() {
    try {
      if (!config.harvest) return;
      const init = window.__INITIAL_STATE__;
      if (!init || typeof init !== "object") return;
      const scope = window.location.hostname === "search.bilibili.com"
        ? "search"
        : window.location.pathname.startsWith("/video/")
          ? "related"
          : window.location.pathname.startsWith("/v/popular")
            ? "popular"
            : "home";
      const candidates = [];
      const collectArr = arr => {
        if (!Array.isArray(arr)) return;
        for (let i = 0; i < arr.length && candidates.length < 150; i += 1) {
          const item = extractItem(arr[i], scope);
          if (item) candidates.push(item);
        }
      };
      collectArr(init.related);
      collectArr(init.recommendList);
      collectArr(init.popularList);
      collectArr(init.rankList);
      collectArr(init.feedData?.item);
      collectArr(init.rcmdData?.item);
      if (candidates.length) {
        window.postMessage({ __feedsieve: "NET_META", version: 2, items: candidates }, ORIGIN);
      }
    } catch {}
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", harvestInitialState, { once: true });
  } else {
    harvestInitialState();
  }
})();
