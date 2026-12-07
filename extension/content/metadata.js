import { canonicalContentId } from "../core/video.js";
import { zoneNameFromTid } from "../core/bilibili-zones.js";

/**
 * High-efficiency metadata & tag loader with:
 * 1. Cross-page session LRU cache hydration (via background `GET_TAG_CACHE` / `PUT_TAG_CACHE`)
 * 2. Passive network metadata store (populated by `page-bridge.js` with 0 extra requests)
 * 3. Viewport-prioritized, rate-limited, fail-safe Bilibili tag fetcher
 */
export function createMetadataLoader({
  onChange,
  onError,
  fetch: fetchData = globalThis.fetch,
  readRemoteCache = null,
  writeRemoteCache = null,
  delay = 350,
  limit = 60
} = {}) {
  const tagCache = new Map(); // videoId -> string[]
  const netCache = new Map(); // videoId -> network metadata object
  const attempted = new Set();
  const remoteChecked = new Set();
  const pendingWrites = {};

  let queue = [];
  let enabled = false;
  let running = false;
  let stopped = false;
  let notified = false;
  let generation = 0;
  let controller;
  let currentDelay = delay;
  let currentLimit = limit;
  let flushTimer;

  const eligible = item => !item.isPromotion && /^(?:BV[a-zA-Z0-9]{10}|av\d+)$/u.test(item.videoId || "");

  function scheduleCacheFlush() {
    if (!writeRemoteCache || flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = undefined;
      const keys = Object.keys(pendingWrites);
      if (!keys.length) return;
      const batch = {};
      for (const k of keys) {
        batch[k] = pendingWrites[k];
        delete pendingWrites[k];
      }
      Promise.resolve(writeRemoteCache(batch)).catch(() => {});
    }, 600);
  }

  async function hydrateFromRemote(ids, currentGeneration) {
    if (!readRemoteCache || !ids.length) return;
    const toCheck = ids.filter(id => !tagCache.has(id) && !remoteChecked.has(id));
    if (!toCheck.length) return;
    for (const id of toCheck) remoteChecked.add(id);
    try {
      const hits = await readRemoteCache(toCheck);
      if (currentGeneration !== generation || !enabled || !hits) return;
      let changed = false;
      for (const [id, tags] of Object.entries(hits)) {
        if (Array.isArray(tags) && !tagCache.has(id)) {
          tagCache.set(id, tags);
          attempted.add(id);
          changed = true;
        }
      }
      if (changed) onChange();
    } catch {}
  }

  async function pump() {
    if (running || !enabled || stopped) return;
    running = true;
    const currentGeneration = generation;
    try {
      while (enabled && !stopped && currentGeneration === generation && queue.length) {
        const videoId = queue.shift();
        if (tagCache.has(videoId) || attempted.has(videoId)) continue;
        attempted.add(videoId);
        controller = new AbortController();
        const timeout = setTimeout(() => controller?.abort(), 6000);
        try {
          const parameter = videoId.startsWith("BV")
            ? `bvid=${encodeURIComponent(videoId)}`
            : `aid=${videoId.slice(2)}`;
          const response = await fetchData(`https://api.bilibili.com/x/tag/archive/tags?${parameter}`, {
            credentials: "omit",
            signal: controller.signal,
            referrerPolicy: "no-referrer"
          });
          if ([403, 412, 429].includes(response.status)) stopped = true;
          if (!response.ok) throw new Error("标签暂时无法读取。");
          const result = await response.json();
          if ([-352, -412, -509].includes(result.code)) stopped = true;
          if (result.code !== 0 || !Array.isArray(result.data)) throw new Error("标签暂时无法读取。");
          if (currentGeneration === generation && enabled) {
            const cleanTags = [...new Set(
              result.data
                .map(tag => tag?.tag_name)
                .filter(tag => typeof tag === "string")
                .map(tag => tag.trim().slice(0, 100))
                .filter(Boolean)
            )].slice(0, 30);
            tagCache.set(videoId, cleanTags);
            pendingWrites[videoId] = cleanTags;
            scheduleCacheFlush();
            onChange();
          }
        } catch (error) {
          if (error.name === "AbortError" && currentGeneration === generation && !enabled) {
            attempted.delete(videoId);
          }
          if (currentGeneration === generation && enabled && !notified) {
            notified = true;
            onError?.(error);
          }
        } finally {
          clearTimeout(timeout);
          controller = undefined;
        }
        if (enabled && !stopped && currentGeneration === generation && queue.length) {
          await new Promise(resolve => setTimeout(resolve, currentDelay));
        }
      }
    } finally {
      running = false;
      if (enabled && !stopped && queue.length) void pump();
    }
  }

  function applyCached(items, active) {
    return items.map(item => {
      if (!active) return { ...item, tags: item.tags || [], tagsReady: Boolean(item.tagsReady) };
      const cid = canonicalContentId(item.videoId);
      const cachedTags = tagCache.get(cid);
      if (cachedTags !== undefined) {
        return {
          ...item,
          tags: item.tags?.length ? [...new Set([...item.tags, ...cachedTags])].slice(0, 30) : cachedTags,
          tagsReady: true
        };
      }
      return { ...item, tags: item.tags || [], tagsReady: Boolean(item.tagsReady) };
    });
  }

  return {
    netCache,

    ingestNetworkItems(items) {
      if (!Array.isArray(items) || !items.length) return 0;
      let added = 0;
      for (const entry of items) {
        const id = canonicalContentId(entry?.videoId);
        if (!id) continue;
        const resolvedTname = String(entry.tname || zoneNameFromTid(entry.tid) || "").trim().slice(0, 60);
        netCache.set(id, { ...entry, videoId: id, tname: resolvedTname });
        if (Array.isArray(entry.tags) && entry.tags.length && !tagCache.has(id)) {
          tagCache.set(id, entry.tags.slice(0, 30));
          pendingWrites[id] = entry.tags.slice(0, 30);
          scheduleCacheFlush();
        }
        added += 1;
      }
      // Keep netCache bounded to 1000 items
      if (netCache.size > 1000) {
        const drop = netCache.size - 1000;
        let i = 0;
        for (const k of netCache.keys()) {
          netCache.delete(k);
          if (++i >= drop) break;
        }
      }
      return added;
    },

    cached: applyCached,

    /**
     * Queues tag lookups for pre-selected candidate items (returned directly by `evaluateFeedDetailed`
     * so we NEVER double-evaluate rules!).
     */
    scheduleLookup(candidates, active, options = {}) {
      enabled = active;
      if (Number.isFinite(options.delayMs)) currentDelay = Math.max(150, options.delayMs);
      if (Number.isFinite(options.maxPerPage)) currentLimit = Math.max(10, options.maxPerPage);

      if (!enabled) {
        queue = [];
        controller?.abort();
        return;
      }
      if (stopped || !candidates.length) return;

      const validIds = [];
      const seen = new Set();
      for (const item of candidates) {
        if (!eligible(item)) continue;
        const id = canonicalContentId(item.videoId);
        if (!id || seen.has(id) || tagCache.has(id)) continue;
        seen.add(id);
        validIds.push(id);
      }

      if (!validIds.length) return;

      // Hydrate from cross-page session cache first!
      const gen = generation;
      void hydrateFromRemote(validIds, gen).then(() => {
        if (gen !== generation || !enabled || stopped) return;
        const currentSet = new Set(validIds);
        queue = queue.filter(id => currentSet.has(id) && !tagCache.has(id));
        for (const id of validIds) {
          if (attempted.size + queue.length >= currentLimit) break;
          if (!tagCache.has(id) && !attempted.has(id) && !queue.includes(id)) {
            queue.push(id);
          }
        }
        void pump();
      });
    },

    /**
     * On-demand metadata lookup for a single video (used when the user clicks "滤" on a card).
     * Fetches official partition (`tname`/`tid`) and tags in parallel, caching both locally.
     */
    async fetchVideoMeta(videoId) {
      const cid = canonicalContentId(videoId);
      if (!/^(?:BV[a-zA-Z0-9]{10}|av\d+)$/u.test(cid)) return null;

      const existingNet = netCache.get(cid);
      const existingTags = tagCache.get(cid);
      if (existingNet?.tname && existingTags !== undefined) {
        return { tname: existingNet.tname, tags: existingTags };
      }

      const param = cid.startsWith("BV")
        ? `bvid=${encodeURIComponent(cid)}`
        : `aid=${cid.slice(2)}`;
      const localController = new AbortController();
      const timeout = setTimeout(() => localController.abort(), 5000);

      let tname = existingNet?.tname || "";
      let tags = existingTags ? [...existingTags] : null;

      try {
        const tasks = [];
        if (!tname) {
          tasks.push(
            fetchData(`https://api.bilibili.com/x/web-interface/view?${param}`, {
              credentials: "omit",
              signal: localController.signal,
              referrerPolicy: "no-referrer"
            })
              .then(r => (r.ok ? r.json() : null))
              .then(json => {
                if (json?.code === 0 && json.data) {
                  tname = String(json.data.tname || zoneNameFromTid(json.data.tid) || "").trim().slice(0, 60);
                  const merged = {
                    ...(netCache.get(cid) || {}),
                    videoId: cid,
                    tname,
                    desc: netCache.get(cid)?.desc || String(json.data.desc || "").slice(0, 512)
                  };
                  netCache.set(cid, merged);
                }
              })
              .catch(() => {})
          );
        }
        if (tags === null) {
          tasks.push(
            fetchData(`https://api.bilibili.com/x/tag/archive/tags?${param}`, {
              credentials: "omit",
              signal: localController.signal,
              referrerPolicy: "no-referrer"
            })
              .then(r => (r.ok ? r.json() : null))
              .then(json => {
                if (json?.code === 0 && Array.isArray(json.data)) {
                  tags = [...new Set(
                    json.data
                      .map(t => t?.tag_name)
                      .filter(t => typeof t === "string")
                      .map(t => t.trim().slice(0, 100))
                      .filter(Boolean)
                  )].slice(0, 30);
                  tagCache.set(cid, tags);
                  attempted.add(cid);
                  pendingWrites[cid] = tags;
                  scheduleCacheFlush();
                }
              })
              .catch(() => {})
          );
        }
        await Promise.all(tasks);
        if (tname || tags?.length) onChange?.();
        return { tname, tags: tags || [] };
      } finally {
        clearTimeout(timeout);
      }
    },

    /**
     * Route change: cancels in-flight queue and resets per-page throttle counter,
     * while PRESERVING `tagCache` and `netCache` for instant cross-page hits!
     */
    routeChanged() {
      generation += 1;
      stopped = false;
      notified = false;
      controller?.abort();
      queue = [];
      attempted.clear();
    },

    reset() {
      generation += 1;
      enabled = false;
      stopped = false;
      notified = false;
      controller?.abort();
      clearTimeout(flushTimer);
      flushTimer = undefined;
      queue = [];
      tagCache.clear();
      netCache.clear();
      attempted.clear();
      remoteChecked.clear();
    }
  };
}
