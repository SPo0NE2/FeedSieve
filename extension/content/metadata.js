import { canonicalContentId } from "../core/video.js";
import { zoneNameFromTid } from "../core/bilibili-zones.js";

const SESSION_META_KEY = "feedsieve:meta:v2";
const MAX_LOCAL_CACHE = 800;

function safeSessionStorage() {
  try {
    return globalThis.sessionStorage || null;
  } catch {
    return null;
  }
}

/**
 * High-speed parallel metadata & tag loader:
 * 1. Synchronous L1 sessionStorage cache (<0.5ms on reload / back-navigation, SecurityError-safe)
 * 2. Cross-tab L2 session cache hydration (via background `GET_TAG_CACHE` / `PUT_TAG_CACHE`)
 * 3. Passive network metadata store (populated by `page-bridge.js` with 0 extra requests)
 * 4. Viewport-prioritized parallel worker pool (default concurrency=6 over HTTP/2)
 * 5. Independent tag & partition (`tname`) commit, failure isolation, and per-endpoint circuit breakers
 */
export function createMetadataLoader({
  onChange,
  onError,
  fetch: fetchData = globalThis.fetch,
  readRemoteCache = null,
  writeRemoteCache = null,
  delay = 30,
  limit = 80,
  concurrency = 6,
  useSessionStorage = true
} = {}) {
  const tagCache = new Map(); // videoId -> string[]
  const zoneCache = new Map(); // videoId -> string (tname)
  const netCache = new Map(); // videoId -> network metadata object
  const attemptedTags = new Set(); // Only actual network fetch attempts (NOT L2 cache hits!)
  const attemptedZone = new Set();
  const remoteChecked = new Set();
  const pendingWrites = {};
  const activeTagControllers = new Set();
  const activeZoneControllers = new Set();

  let queue = []; // Array<{ id: string, needTags: boolean, needZone: boolean }>
  let queuedMap = new Map(); // id -> task
  let enabled = false;
  let activeWorkers = 0;
  let tagsStopped = false;
  let zoneStopped = false;
  let notified = false;
  let generation = 0;
  let scheduleSeq = 0;
  let currentDelay = delay;
  let currentLimit = limit;
  let currentConcurrency = Math.max(1, Math.min(10, concurrency));
  let flushTimer;
  let changeTimer;
  let sessionSaveTimer;

  // Hydrate L1 synchronous sessionStorage cache (<0.5ms, fully protected against blocked storage)
  if (useSessionStorage) {
    try {
      const ss = safeSessionStorage();
      const raw = ss?.getItem(SESSION_META_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          for (const [id, entry] of Object.entries(parsed)) {
            if (Array.isArray(entry)) {
              tagCache.set(id, entry);
            } else if (entry && typeof entry === "object") {
              if (Array.isArray(entry.t)) tagCache.set(id, entry.t);
              if (typeof entry.z === "string" && entry.z) zoneCache.set(id, entry.z);
            }
          }
        }
      }
    } catch {}
  }

  const eligible = item => !item.isPromotion && /^(?:BV[a-zA-Z0-9]{10}|av\d+)$/u.test(item.videoId || "");

  function scheduleChange() {
    if (!onChange || changeTimer) return;
    changeTimer = setTimeout(() => {
      changeTimer = undefined;
      onChange();
    }, 16);
  }

  function scheduleSessionSave() {
    if (!useSessionStorage || sessionSaveTimer) return;
    sessionSaveTimer = setTimeout(() => {
      sessionSaveTimer = undefined;
      try {
        const ss = safeSessionStorage();
        if (!ss) return;
        const out = {};
        const allIds = [...new Set([...tagCache.keys(), ...zoneCache.keys()])];
        const start = Math.max(0, allIds.length - MAX_LOCAL_CACHE);
        let count = 0;
        for (let i = start; i < allIds.length; i += 1) {
          const id = allIds[i];
          const hasTags = tagCache.has(id);
          const z = zoneCache.get(id) || "";
          if (hasTags && z) out[id] = { t: tagCache.get(id), z };
          else if (hasTags) out[id] = tagCache.get(id);
          else if (z) out[id] = { z };
          count += 1;
        }
        if (count > 0) ss.setItem(SESSION_META_KEY, JSON.stringify(out));
      } catch {}
    }, 450);
  }

  function scheduleCacheFlush() {
    scheduleSessionSave();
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
    }, 450);
  }

  function abortSet(set) {
    for (const ctrl of set) {
      try { ctrl.abort(); } catch {}
    }
    set.clear();
  }

  function abortAllInFlight() {
    abortSet(activeTagControllers);
    abortSet(activeZoneControllers);
  }

  function tripTagBreaker() {
    tagsStopped = true;
    abortSet(activeTagControllers);
    if (zoneStopped) {
      queue = [];
      queuedMap.clear();
    }
  }

  function tripZoneBreaker() {
    zoneStopped = true;
    abortSet(activeZoneControllers);
    if (tagsStopped) {
      queue = [];
      queuedMap.clear();
    }
  }

  function queueWriteEntry(videoId, { tags, tname }) {
    const prev = pendingWrites[videoId];
    if (Array.isArray(prev)) {
      pendingWrites[videoId] = {
        tags: tags !== undefined ? tags : prev,
        ...(tname ? { tname } : {})
      };
    } else if (prev && typeof prev === "object") {
      pendingWrites[videoId] = {
        ...(tags !== undefined ? { tags } : (prev.tags !== undefined ? { tags: prev.tags } : {})),
        ...(tname ? { tname } : (prev.tname ? { tname: prev.tname } : {}))
      };
    } else if (tags !== undefined && tname) {
      pendingWrites[videoId] = { tags, tname };
    } else if (tags !== undefined) {
      pendingWrites[videoId] = tags;
    } else if (tname) {
      pendingWrites[videoId] = { tname };
    }
    scheduleCacheFlush();
  }

  function applyRemoteHit(id, payload) {
    if (Array.isArray(payload)) {
      if (!tagCache.has(id)) {
        tagCache.set(id, payload);
        return true;
      }
      return false;
    }
    if (payload && typeof payload === "object") {
      let changed = false;
      if (Array.isArray(payload.tags) && !tagCache.has(id)) {
        tagCache.set(id, payload.tags);
        changed = true;
      }
      if (typeof payload.tname === "string" && payload.tname && !zoneCache.has(id)) {
        zoneCache.set(id, payload.tname);
        changed = true;
      }
      return changed;
    }
    return false;
  }

  async function hydrateFromRemote(ids, currentGeneration) {
    if (!readRemoteCache || !ids.length) return;
    const toCheck = ids.filter(id => !remoteChecked.has(id) && (!tagCache.has(id) || !zoneCache.has(id)));
    if (!toCheck.length) return;
    for (const id of toCheck) remoteChecked.add(id);
    try {
      const hits = await readRemoteCache(toCheck);
      if (currentGeneration !== generation || !enabled || !hits) return;
      let changed = false;
      for (const [id, payload] of Object.entries(hits)) {
        if (applyRemoteHit(id, payload)) changed = true;
      }
      if (changed) {
        scheduleSessionSave();
        onChange?.();
      }
    } catch {}
  }

  async function fetchOne(task, currentGeneration) {
    const { id: videoId } = task;
    const wantTags = task.needTags && !tagsStopped && !tagCache.has(videoId) && !attemptedTags.has(videoId);
    const wantZone = task.needZone && !zoneStopped && !zoneCache.has(videoId) && !netCache.get(videoId)?.tname && !attemptedZone.has(videoId);
    if (!wantTags && !wantZone) return;

    if (wantTags) attemptedTags.add(videoId);
    if (wantZone) attemptedZone.add(videoId);

    const parameter = videoId.startsWith("BV")
      ? `bvid=${encodeURIComponent(videoId)}`
      : `aid=${videoId.slice(2)}`;

    const ops = [];
    let fetchedTags = null; // null = failed/not requested; string[] = succeeded (even if [])
    let fetchedTname = "";
    let tagError = null;

    if (wantTags) {
      const ctrl = new AbortController();
      activeTagControllers.add(ctrl);
      const timer = setTimeout(() => ctrl.abort(), 4500);
      ops.push(
        fetchData(`https://api.bilibili.com/x/tag/archive/tags?${parameter}`, {
          credentials: "omit",
          signal: ctrl.signal,
          referrerPolicy: "no-referrer"
        })
          .then(async response => {
            if ([403, 412, 429].includes(response.status)) {
              tripTagBreaker();
              throw new Error("标签暂时无法读取。");
            }
            if (!response.ok) throw new Error("标签暂时无法读取。");
            const result = await response.json();
            if ([-352, -412, -509].includes(result.code)) {
              tripTagBreaker();
              throw new Error("标签暂时无法读取。");
            }
            if (result.code !== 0 || !Array.isArray(result.data)) throw new Error("标签暂时无法读取。");
            fetchedTags = [...new Set(
              result.data
                .map(tag => tag?.tag_name)
                .filter(tag => typeof tag === "string")
                .map(tag => tag.trim().slice(0, 100))
                .filter(Boolean)
            )].slice(0, 30);
          })
          .catch(error => {
            tagError = error;
            if (error?.name === "AbortError" && currentGeneration === generation && !enabled) {
              attemptedTags.delete(videoId);
            }
          })
          .finally(() => {
            clearTimeout(timer);
            activeTagControllers.delete(ctrl);
          })
      );
    }

    if (wantZone) {
      const ctrl = new AbortController();
      activeZoneControllers.add(ctrl);
      const timer = setTimeout(() => ctrl.abort(), 4500);
      ops.push(
        fetchData(`https://api.bilibili.com/x/web-interface/view?${parameter}`, {
          credentials: "omit",
          signal: ctrl.signal,
          referrerPolicy: "no-referrer"
        })
          .then(async response => {
            if ([403, 412, 429].includes(response.status)) {
              tripZoneBreaker();
              return;
            }
            if (!response.ok) return;
            const result = await response.json();
            if ([-352, -412, -509].includes(result.code)) {
              tripZoneBreaker();
              return;
            }
            if (result.code === 0 && result.data) {
              fetchedTname = String(result.data.tname || zoneNameFromTid(result.data.tid) || "").trim().slice(0, 60);
            }
          })
          .catch(error => {
            if (error?.name === "AbortError" && currentGeneration === generation && !enabled) {
              attemptedZone.delete(videoId);
            }
          })
          .finally(() => {
            clearTimeout(timer);
            activeZoneControllers.delete(ctrl);
          })
      );
    }

    await Promise.all(ops);

    if (currentGeneration === generation && enabled) {
      let updated = false;
      if (fetchedTags !== null) {
        tagCache.set(videoId, fetchedTags);
        updated = true;
      }
      if (fetchedTname) {
        zoneCache.set(videoId, fetchedTname);
        const prevNet = netCache.get(videoId) || { videoId };
        netCache.set(videoId, { ...prevNet, tname: prevNet.tname || fetchedTname });
        updated = true;
      }
      if (updated) {
        queueWriteEntry(videoId, {
          tags: fetchedTags !== null ? fetchedTags : undefined,
          tname: fetchedTname || undefined
        });
        scheduleChange();
      }
      if (tagError && !notified) {
        notified = true;
        onError?.(tagError);
      }
    }
  }

  function spawnWorkers(targetGeneration) {
    while (
      enabled && !(tagsStopped && zoneStopped) && targetGeneration === generation
      && activeWorkers < currentConcurrency && queue.length > 0
    ) {
      const task = queue.shift();
      queuedMap.delete(task.id);
      activeWorkers += 1;
      void (async () => {
        try {
          await fetchOne(task, targetGeneration);
          if (enabled && !(tagsStopped && zoneStopped) && targetGeneration === generation && queue.length > 0 && currentDelay > 0) {
            await new Promise(resolve => setTimeout(resolve, currentDelay));
          }
        } finally {
          activeWorkers -= 1;
          // Always wake workers for the CURRENT generation so route changes never starve the pool!
          if (enabled && !(tagsStopped && zoneStopped) && queue.length > 0) {
            spawnWorkers(generation);
          }
        }
      })();
    }
  }

  function viewportDistance(item) {
    const el = item?.card || item?.root;
    if (!el || typeof el.getBoundingClientRect !== "function" || typeof globalThis.window === "undefined") {
      return 1e6;
    }
    try {
      const rect = el.getBoundingClientRect();
      const vh = globalThis.window.innerHeight || 900;
      if (rect.bottom >= -120 && rect.top <= vh + 320) return Math.max(0, rect.top);
      return 10000 + Math.abs(rect.top);
    } catch {
      return 1e6;
    }
  }

  function applyCached(items, active) {
    return items.map(item => {
      const cid = canonicalContentId(item.videoId);
      const cachedZone = zoneCache.get(cid) || "";
      const tname = item.tname || cachedZone;
      if (!active) {
        return tname !== item.tname
          ? { ...item, tname, tags: item.tags || [], tagsReady: Boolean(item.tagsReady) }
          : { ...item, tags: item.tags || [], tagsReady: Boolean(item.tagsReady) };
      }
      const cachedTags = tagCache.get(cid);
      if (cachedTags !== undefined) {
        return {
          ...item,
          tname,
          tags: item.tags?.length ? [...new Set([...item.tags, ...cachedTags])].slice(0, 30) : cachedTags,
          tagsReady: true
        };
      }
      return { ...item, tname, tags: item.tags || [], tagsReady: Boolean(item.tagsReady) };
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
        if (resolvedTname && !zoneCache.has(id)) {
          zoneCache.set(id, resolvedTname);
        }
        if (Array.isArray(entry.tags) && entry.tags.length && !tagCache.has(id)) {
          const clean = entry.tags.slice(0, 30);
          tagCache.set(id, clean);
          queueWriteEntry(id, { tags: clean, tname: resolvedTname || undefined });
        }
        added += 1;
      }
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
     * Queues viewport-prioritized parallel tag / partition lookups for pre-selected
     * candidate items returned directly by `evaluateFeedDetailed`.
     */
    scheduleLookup(candidates, active, options = {}) {
      enabled = active;
      if (Number.isFinite(options.delayMs)) currentDelay = Math.max(0, options.delayMs);
      if (Number.isFinite(options.maxPerPage)) currentLimit = Math.max(10, options.maxPerPage);
      if (Number.isFinite(options.concurrency)) currentConcurrency = Math.max(1, Math.min(10, options.concurrency));
      const fallbackNeedZone = options.needPartition === true;

      if (!enabled) {
        queue = [];
        queuedMap.clear();
        abortAllInFlight();
        return;
      }
      if ((tagsStopped && zoneStopped) || !candidates.length) return;

      const prioritized = [];
      const seen = new Map();
      for (let i = 0; i < candidates.length; i += 1) {
        const item = candidates[i];
        if (!eligible(item)) continue;
        const id = canonicalContentId(item.videoId);
        if (!id) continue;

        const hasTags = tagCache.has(id) || item.tagsReady === true;
        const hasZone = Boolean(item.tname || zoneCache.get(id) || netCache.get(id)?.tname);
        const itemWantsTags = item.__needTags !== undefined ? Boolean(item.__needTags) : true;
        const itemWantsZone = item.__needZone !== undefined ? Boolean(item.__needZone) : fallbackNeedZone;

        const needTags = !tagsStopped && itemWantsTags && !hasTags;
        const needZone = !zoneStopped && itemWantsZone && !hasZone;
        if (!needTags && !needZone) continue;

        const prev = seen.get(id);
        if (prev) {
          prev.needTags = prev.needTags || needTags;
          prev.needZone = prev.needZone || needZone;
          continue;
        }
        const entry = {
          id,
          needTags,
          needZone,
          dist: viewportDistance(item),
          order: i
        };
        seen.set(id, entry);
        prioritized.push(entry);
      }

      if (!prioritized.length) return;
      prioritized.sort((a, b) => a.dist - b.dist || a.order - b.order);

      const validIds = prioritized.map(p => p.id);
      const gen = generation;
      const seq = ++scheduleSeq;

      const hydratePromise = hydrateFromRemote(validIds, gen);
      const startFetching = () => {
        if (gen !== generation || seq !== scheduleSeq || !enabled || (tagsStopped && zoneStopped)) return;
        const currentSet = new Set(validIds);
        queue = queue.filter(task => currentSet.has(task.id));
        queuedMap = new Map(queue.map(t => [t.id, t]));

        for (const entry of prioritized) {
          const budgetUsed = Math.max(attemptedTags.size, attemptedZone.size) + queue.length;
          if (budgetUsed >= currentLimit) break;
          const missingTags = entry.needTags && !tagsStopped && !tagCache.has(entry.id) && !attemptedTags.has(entry.id);
          const missingZone = entry.needZone && !zoneStopped && !zoneCache.has(entry.id) && !netCache.get(entry.id)?.tname && !attemptedZone.has(entry.id);
          if (!missingTags && !missingZone) continue;

          const existing = queuedMap.get(entry.id);
          if (existing) {
            existing.needTags = existing.needTags || missingTags;
            existing.needZone = existing.needZone || missingZone;
          } else {
            const task = { id: entry.id, needTags: missingTags, needZone: missingZone };
            queue.push(task);
            queuedMap.set(entry.id, task);
          }
        }
        spawnWorkers(gen);
      };

      if (readRemoteCache) {
        void Promise.race([
          hydratePromise,
          new Promise(resolve => setTimeout(resolve, 45))
        ]).then(startFetching);
      } else {
        startFetching();
      }
    },

    /**
     * On-demand metadata lookup for a single video (used when the user clicks "滤" on a card).
     * Fetches official partition (`tname`/`tid`) and tags in parallel; commits each field independently
     * and NEVER caches `tags: []` when the tag request failed.
     */
    async fetchVideoMeta(videoId) {
      const cid = canonicalContentId(videoId);
      if (!/^(?:BV[a-zA-Z0-9]{10}|av\d+)$/u.test(cid)) return null;

      const existingTname = netCache.get(cid)?.tname || zoneCache.get(cid) || "";
      const existingTags = tagCache.get(cid);
      if (existingTname && existingTags !== undefined) {
        return { tname: existingTname, tags: existingTags };
      }

      const param = cid.startsWith("BV")
        ? `bvid=${encodeURIComponent(cid)}`
        : `aid=${cid.slice(2)}`;
      const localController = new AbortController();
      const timeout = setTimeout(() => localController.abort(), 5000);

      let tname = existingTname;
      let tags = existingTags !== undefined ? [...existingTags] : null;
      let fetchedTname = "";
      let fetchedTags = null;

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
                  fetchedTname = String(json.data.tname || zoneNameFromTid(json.data.tid) || "").trim().slice(0, 60);
                  if (fetchedTname) {
                    tname = fetchedTname;
                    zoneCache.set(cid, fetchedTname);
                  }
                  const merged = {
                    ...(netCache.get(cid) || {}),
                    videoId: cid,
                    tname: tname || netCache.get(cid)?.tname || "",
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
                  fetchedTags = [...new Set(
                    json.data
                      .map(t => t?.tag_name)
                      .filter(t => typeof t === "string")
                      .map(t => t.trim().slice(0, 100))
                      .filter(Boolean)
                  )].slice(0, 30);
                  tags = fetchedTags;
                  tagCache.set(cid, fetchedTags);
                  attemptedTags.add(cid);
                }
              })
              .catch(() => {})
          );
        }
        await Promise.all(tasks);
        if (fetchedTname || fetchedTags !== null) {
          queueWriteEntry(cid, {
            tags: fetchedTags !== null ? fetchedTags : undefined,
            tname: fetchedTname || undefined
          });
          scheduleChange();
        }
        return { tname, tags: tags || [] };
      } finally {
        clearTimeout(timeout);
      }
    },

    /**
     * Route change: cancels in-flight queue and resets per-page throttle counters,
     * while PRESERVING `tagCache`, `zoneCache`, and `netCache` for instant cross-page hits!
     */
    routeChanged() {
      generation += 1;
      scheduleSeq += 1;
      tagsStopped = false;
      zoneStopped = false;
      notified = false;
      abortAllInFlight();
      queue = [];
      queuedMap.clear();
      attemptedTags.clear();
      attemptedZone.clear();
    },

    reset() {
      generation += 1;
      scheduleSeq += 1;
      enabled = false;
      tagsStopped = false;
      zoneStopped = false;
      notified = false;
      abortAllInFlight();
      clearTimeout(flushTimer);
      clearTimeout(changeTimer);
      clearTimeout(sessionSaveTimer);
      flushTimer = undefined;
      changeTimer = undefined;
      sessionSaveTimer = undefined;
      queue = [];
      queuedMap.clear();
      tagCache.clear();
      zoneCache.clear();
      netCache.clear();
      attemptedTags.clear();
      attemptedZone.clear();
      remoteChecked.clear();
    }
  };
}
