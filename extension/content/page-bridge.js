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
    watchTimeShield: { enabled: false },
    learner: { enabled: false },
    fastHeuristics: { music: false, recap: false },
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
      watchTimeShield: c.watchTimeShield || { enabled: false },
      learner: c.learner || { enabled: false },
      fastHeuristics: c.fastHeuristics || { music: false, recap: false },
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

  function parseDur(v) {
    if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
    const str = String(v ?? "").trim();
    const m = str.match(/^(?:(\d+):)?(\d{1,5}):(\d{1,2})$/);
    if (!m) return null;
    const h = Number(m[1] || 0), min = Number(m[2]), sec = Number(m[3]);
    if (sec > 59 || (m[1] && min > 59)) return null;
    return h * 3600 + min * 60 + sec;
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
    const rcmdReason = String(typeof raw.rcmd_reason === "string" ? raw.rcmd_reason : raw.rcmd_reason?.content || "").trim().slice(0, 120);
    return {
      scope,
      videoId,
      title: stripHtml(raw.title || "").slice(0, 512),
      authorName: String(raw.owner?.name || raw.author || raw.room_info?.uname || "").trim().slice(0, 100),
      authorId: String(raw.owner?.mid || raw.mid || raw.room_info?.uid || "").trim().slice(0, 24),
      duration: parseDur(raw.duration),
      views: typeof (stat.view ?? raw.play) === "number" ? (stat.view ?? raw.play) : null,
      danmaku: typeof (stat.danmaku ?? raw.video_review) === "number" ? (stat.danmaku ?? raw.video_review) : null,
      likes: typeof (stat.like ?? raw.like) === "number" ? (stat.like ?? raw.like) : null,
      pubdate: typeof raw.pubdate === "number" ? raw.pubdate : null,
      tid: Number.isFinite(Number(raw.tid)) && Number(raw.tid) > 0 ? Number(raw.tid) : null,
      tname: String(raw.tname || raw.typename || "").trim().slice(0, 60),
      desc: stripHtml(raw.desc || raw.description || "").slice(0, 512),
      rcmdReason,
      isFollowed: Boolean(raw.is_followed || rcmdReason.includes("已关注")),
      isAd,
      isVertical,
      isPromotion: isAd || Boolean(cat && cat !== "vertical"),
      category: cat,
      tags: rawTags,
      tagsReady: rawTags.length > 0
    };
  }

  const COURSE_PROTECT_RE = /(公开课|课程|教程|教学|讲座|发布会|纪录片|全流程|完整流程|全剧情|剧情流程|实况|有声书|播客|访谈|对谈|对话|圆桌|论坛|实录|庭审|音乐会|演唱会|交响乐|深度解析|人物弧光|影评|剧评|书评|拉片|科普|精讲|评测|拆解|源码|指南|编程|零基础|入门|精通|全栈|相声|评书|脱口秀|自习室|学习陪伴|study\s*with\s*me|比赛回放|联赛)/i;
  const FAST_MUSIC_EX_RE = /(无音乐|自习室|学习陪伴|study\s*with\s*me|白噪音|访谈|播客|对谈|圆桌|相声|评书|脱口秀|乐理|和弦|教学|教程|学唱|解说|讲解|通关|实况|攻略|试吃|测评|评测|开箱|纪录片|演唱会|音乐会|书评|书单|影评|剧评|拉片|影史|番剧|新番|动漫|盘点|排行|对比)/i;
  const FAST_MUSIC_PHRASE_RE = /(歌单|playlist|音乐合集|歌曲合集|老歌合集|热歌合集|金曲合集|热门音乐|宝藏.{0,6}音乐|音乐串烧|歌曲串烧|emo合集|emo音乐|经典全收录|歌曲全收录|金曲全集|纯享合集)/i;
  const FAST_MUSIC_BRACKET_RE = /[【\[（(]\s*(?:emo|深夜emo|hi-?res|hires|无损|flac|古风|伤感|失眠|助眠|纯音乐|歌单|[^\s】\]）)]{1,6}(?:歌单|音乐))\s*[】\]）)]/i;
  const FAST_RECAP_RE = /(?:[【\[（(]\s*(?:第?\s*\d+\s*[-~～–—至到]\s*\d+\s*[季部集话期](?:\s*(?:完结版?|完整版?|超长版?|全集|合集|纯享))?|全\s*\d+\s*[季集话])\s*[】\]）)]|(?:^|\s)第?\s*\d+\s*[-~～–—至到]\s*\d+\s*[季部]\s*[【\[（(])/;
  const FAST_FULL_SERIES_RE = /[【\[（(]\s*(?:全集|完整合集|超长合集|一口气看完|完整版合集|全\d+集)\s*[】\]）)]/;
  const FAST_SHUANGWEN_RE = /(觉醒|诡异|怪谈|系统|重生|穿越|无敌|天赋|机甲|修仙|宗门|末世|爽文|漫剧|沙雕动画|有声漫画|动态漫|纸扎|虫祖|装备栏|一口气看完)/;
  const FAST_NUM_TRACK_RE = /(?:^|[\s|/])0?[1-9][.、]\s*[\u4e00-\u9fffA-Za-z0-9]{2,14}/g;
  const FAST_STANDALONE_QUOTE_RE = /^\s*[“"「『][^”"」』]{6,50}[”"」』]\s*$/;

  function fmtDur(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
  }
  function fmtNum(n) {
    if (n >= 1e8) return `${(n / 1e8).toFixed(1)}亿`;
    if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万`;
    return String(Math.round(n));
  }

  function evalFastWatchTimeShield(meta) {
    const cfg = config.watchTimeShield;
    if (!cfg || !cfg.enabled || meta.scope === "search" || meta.isPromotion || meta.category === "live") return null;
    if (meta.duration === null || meta.duration < cfg.minDurationSec) return null;
    if (cfg.protectFollowed && meta.isFollowed) return null;
    if (cfg.protectCourses && COURSE_PROTECT_RE.test(meta.title)) return null;
    const dmRatio = meta.views !== null && meta.views >= 1000 && meta.danmaku !== null ? meta.danmaku / meta.views : null;
    const likeRatio = meta.views !== null && meta.views >= 1000 && meta.likes !== null ? meta.likes / meta.views : null;
    const durMin = meta.duration / 60;
    const durHours = meta.duration / 3600;
    const dmPerMin = meta.danmaku !== null && durMin > 0 ? meta.danmaku / durMin : null;
    const dmPerViewHour = dmRatio !== null && durHours > 0 ? dmRatio / durHours : null;
    let strongEngagement = false;
    if (meta.views !== null && meta.views >= 15000) {
      if (likeRatio !== null) {
        strongEngagement = (
          (likeRatio >= 0.032 && (dmRatio === null || dmRatio >= 0.0012))
          || (likeRatio >= 0.018 && dmRatio !== null && dmRatio >= 0.003 && meta.danmaku >= 45 && dmPerMin >= 1.8 && dmPerViewHour >= 0.0045)
        );
      } else if (meta.duration < cfg.ultraLongSec) {
        strongEngagement = dmRatio !== null && dmRatio >= 0.0055 && meta.danmaku >= 80 && dmPerMin >= 2.5 && dmPerViewHour >= 0.006;
      }
    }
    if (meta.duration >= cfg.ultraLongSec && meta.views !== null && meta.views < cfg.ultraLongMaxViews && !strongEngagement) {
      return `0ms 时长套利反制：未关注超长视频（${fmtDur(meta.duration)}）仅 ${fmtNum(meta.views)} 播放`;
    }
    if (meta.views !== null && meta.views < cfg.maxLowViews && (meta.views < 15000 || !strongEngagement)) {
      return `0ms 时长套利反制：未关注长视频（${fmtDur(meta.duration)}）仅 ${fmtNum(meta.views)} 播放`;
    }
    if (dmRatio !== null && meta.danmaku < cfg.maxLowDanmakuCount && cfg.maxDanmakuRatio > 0 && dmRatio < cfg.maxDanmakuRatio) {
      return `0ms 时长套利反制：${fmtDur(meta.duration)} 长视频极低弹幕密度（${meta.danmaku}/${fmtNum(meta.views)}）`;
    }
    if (meta.views !== null && meta.views >= 5000 && likeRatio !== null && likeRatio < 0.004 && (dmRatio === null || dmRatio < 0.002)) {
      return `0ms 时长套利反制：${fmtDur(meta.duration)} 长视频极低点赞率（${(likeRatio * 100).toFixed(2)}%）`;
    }
    return null;
  }

  function evalFastLearner(meta) {
    const lr = config.learner;
    if (!lr || !lr.enabled || !lr.weights || meta.scope === "search" || meta.isPromotion || meta.category === "live" || meta.isFollowed) {
      return null;
    }
    const feats = [];
    const dur = meta.duration;
    const views = meta.views;
    const dm = meta.danmaku;
    const likes = meta.likes;
    if (dur !== null) {
      if (dur < 300) feats.push("dur:<5m");
      else if (dur < 900) feats.push("dur:5-15m");
      else if (dur < 1500) feats.push("dur:15-25m");
      else if (dur < 3600) feats.push("dur:25-60m");
      else if (dur < 7200) feats.push("dur:1-2h");
      else feats.push("dur:>=2h");
    }
    if (views !== null) {
      if (views < 5000) feats.push("views:<5k");
      else if (views < 20000) feats.push("views:5k-2w");
      else if (views < 50000) feats.push("views:2w-5w");
      else if (views < 200000) feats.push("views:5w-20w");
      else feats.push("views:>=20w");
    }
    let dmRatio = null;
    if (dm !== null && views !== null && views >= 200) {
      dmRatio = dm / views;
      if (dm === 0) feats.push("dmrate:zero");
      else if (dmRatio < 0.0008) feats.push("dmrate:ultra-low");
      else if (dmRatio < 0.0025) feats.push("dmrate:low");
      else feats.push("dmrate:normal");
    }
    if (likes !== null && views !== null && views >= 500) {
      const lRatio = likes / views;
      if (lRatio < 0.005) feats.push("likerate:ultra-low");
      else if (lRatio < 0.015) feats.push("likerate:low");
      else if (lRatio < 0.04) feats.push("likerate:normal");
      else feats.push("likerate:high");
    }
    if (dur !== null && views !== null) {
      if (dur >= 1500 && views < 50000) feats.push("cross:long+lowview");
      if (dur >= 7200 && views < 100000) feats.push("cross:ultralong+lowview");
      if (dur >= 1500 && dmRatio !== null && dmRatio < 0.0008) feats.push("cross:long+lowdm");
    }
    if ((meta.title.match(/《[^》]{1,30}》/g) || []).length >= 3) feats.push("tpl:track-list");
    if (FAST_RECAP_RE.test(meta.title)) feats.push("tpl:season-range");
    const hasQuoted = /[“"「『][^”"」』]{4,60}[”"」』]?/.test(meta.title);
    if (hasQuoted) feats.push("tpl:quoted-sentence");
    if (hasQuoted && FAST_MUSIC_BRACKET_RE.test(meta.title)) feats.push("tpl:audio-quote");
    if (/^\s*[【\[（(][^】\]）)]{1,14}[】\]）)]/.test(meta.title)) feats.push("tpl:bracket-prefix");
    if (meta.authorName) {
      const suf = meta.authorName.trim().toLowerCase().match(/(歌单|音乐|music|bgm|电台|合集|切片|搬运|解说|盘点|说事|漫剧|推文)$/);
      if (suf) feats.push("upsuf:" + suf[1]);
    }
    if (meta.tname) feats.push("zone:" + meta.tname.toLowerCase());
    if (Array.isArray(meta.tags)) {
      for (let i = 0; i < meta.tags.length && i < 12; i += 1) {
        feats.push("tag:" + meta.tags[i].toLowerCase());
      }
    }
    let logit = Number.isFinite(Number(lr.bias)) ? Number(lr.bias) : -0.95;
    let posHits = 0;
    for (let i = 0; i < feats.length; i += 1) {
      const w = lr.weights[feats[i]];
      if (!w) continue;
      logit += w;
      if (w > 0) posHits += 1;
    }
    if (posHits < 2) return null;
    const prob = logit >= 20 ? 1 : logit <= -20 ? 0 : 1 / (1 + Math.exp(-logit));
    if (prob >= (lr.threshold ?? 0.78)) {
      return `0ms 本地自学习模型命中（置信度 ${Math.round(prob * 100)}%）`;
    }
    return null;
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
    if (!meta.isFollowed && !meta.isPromotion && meta.scope !== "search") {
      if (config.fastHeuristics?.music && !FAST_MUSIC_EX_RE.test(meta.title)) {
        const closed = (meta.title.match(/《[^》]{1,30}》/g) || []).length;
        const numbered = (meta.title.match(FAST_NUM_TRACK_RE) || []).length;
        const long8 = meta.duration !== null && meta.duration >= 480;
        const standaloneQuoteLow = meta.duration !== null && meta.duration >= 720
          && FAST_STANDALONE_QUOTE_RE.test(meta.title)
          && ((meta.views !== null && meta.views < 30000) || (meta.danmaku !== null && meta.danmaku < 10));
        if (((closed >= 3 || numbered >= 3) && long8) || (long8 && FAST_MUSIC_PHRASE_RE.test(meta.title)) || (meta.duration >= 600 && FAST_MUSIC_BRACKET_RE.test(meta.title)) || standaloneQuoteLow) {
          return { ruleId: "preset-music", ruleName: "长歌单 / 歌曲串烧（0ms）", reason: "0ms 网络层识别：长歌单/音乐合集特征" };
        }
      }
      if (
        config.fastHeuristics?.recap
        && !COURSE_PROTECT_RE.test(meta.title)
        && meta.duration >= 2400
        && (FAST_RECAP_RE.test(meta.title) || (FAST_FULL_SERIES_RE.test(meta.title) && FAST_SHUANGWEN_RE.test(meta.title)))
      ) {
        return { ruleId: "pack-long-recap", ruleName: "超长多季合集（0ms）", reason: "0ms 网络层识别：多季超长漫剧/爽文合集" };
      }
    }
    const shieldHit = evalFastWatchTimeShield(meta);
    if (shieldHit) {
      return { ruleId: "net-watchtime-shield", ruleName: "时长套利反制（0ms）", reason: shieldHit };
    }
    const learnerHit = evalFastLearner(meta);
    if (learnerHit) {
      return { ruleId: "net-learner", ruleName: "本地自学习模型（0ms）", reason: learnerHit };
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

  // Harvest initial SSR card metadata from BOTH window.__INITIAL_STATE__ AND window.__pinia.feed (0 extra requests!)
  let ssrHarvested = false;
  function harvestInitialState() {
    try {
      if (!config.harvest || ssrHarvested) return;
      const scope = window.location.hostname === "search.bilibili.com"
        ? "search"
        : window.location.pathname.startsWith("/video/")
          ? "related"
          : window.location.pathname.startsWith("/v/popular")
            ? "popular"
            : "home";
      const candidates = [];
      const seenIds = new Set();
      const pushItem = raw => {
        if (!raw || typeof raw !== "object" || candidates.length >= 150) return;
        const item = extractItem(raw, scope);
        if (item && !seenIds.has(item.videoId)) {
          seenIds.add(item.videoId);
          candidates.push(item);
        }
      };
      const collectArr = arr => {
        if (!Array.isArray(arr)) return;
        for (let i = 0; i < arr.length && candidates.length < 150; i += 1) pushItem(arr[i]);
      };

      const init = window.__INITIAL_STATE__;
      if (init && typeof init === "object") {
        collectArr(init.related);
        collectArr(init.recommendList);
        collectArr(init.popularList);
        collectArr(init.rankList);
        collectArr(init.feedData?.item);
        collectArr(init.rcmdData?.item);
      }

      // Walk Vue 3 Pinia stores (homepage `feed` + search `searchResponse` / `searchTypeResponse`)
      const piniaRoots = [
        window.__pinia?.feed,
        window.__pinia?.searchResponse,
        window.__pinia?.searchTypeResponse
      ].filter(r => r && typeof r === "object");
      if (piniaRoots.length) {
        const visited = new Set();
        const walk = (node, depth) => {
          if (!node || typeof node !== "object" || depth > 6 || visited.has(node) || candidates.length >= 150) return;
          visited.add(node);
          const unwrapped = "_value" in node ? node._value : node;
          if (!unwrapped || typeof unwrapped !== "object") return;
          if (Array.isArray(unwrapped)) {
            for (let i = 0; i < unwrapped.length && i < 80; i += 1) {
              const el = unwrapped[i];
              if (el && typeof el === "object") {
                if ((el.bvid || el.aid || el.room_info?.room_id) && (el.owner || el.author || el.stat || el.duration !== undefined)) pushItem(el);
                else walk(el, depth + 1);
              }
            }
            return;
          }
          if (unwrapped.bvid && (unwrapped.owner || unwrapped.author || unwrapped.stat || unwrapped.duration !== undefined)) {
            pushItem(unwrapped);
            return;
          }
          const keys = Object.keys(unwrapped);
          for (let i = 0; i < keys.length && i < 30; i += 1) {
            const k = keys[i];
            if (k.startsWith("__v_")) continue;
            walk(unwrapped[k], depth + 1);
          }
        };
        for (const root of piniaRoots) walk(root, 0);
      }

      if (candidates.length) {
        ssrHarvested = true;
        window.postMessage({ __feedsieve: "NET_META", version: 2, items: candidates }, ORIGIN);
      }
    } catch {}
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      harvestInitialState();
      setTimeout(harvestInitialState, 350);
    }, { once: true });
  } else {
    harvestInitialState();
    setTimeout(harvestInitialState, 350);
  }
})();
