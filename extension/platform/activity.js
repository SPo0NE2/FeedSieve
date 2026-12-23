import { videoSnapshot, videoKey } from "../core/video.js";
import { PAGE_SCOPES } from "../core/catalog.js";

const TAG_CACHE_KEY = "tagCacheV2";
const MAX_TAG_CACHE_ENTRIES = 1500;

export function createActivity(chrome) {
  const sessions = chrome.storage.session;
  let pending = Promise.resolve();
  const serialize = operation => {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  };

  return {
    report(message, sender) {
      return serialize(async () => {
        if (!sender.tab || !/^https:\/\/(www|search)\.bilibili\.com\//u.test(sender.url || "")) return null;
        const report = {
          tabId: sender.tab.id,
          url: sender.url,
          time: Date.now(),
          seen: Number(message.seen) || 0,
          blocked: Number(message.blocked) || 0,
          preFiltered: Number(message.preFiltered) || 0,
          scope: Object.hasOwn(PAGE_SCOPES, message.scope || "") ? message.scope : null,
          stats: message.stats && typeof message.stats === "object" ? {
            elapsedMs: Number(message.stats.elapsedMs) || 0,
            activeRuleCount: Number(message.stats.activeRuleCount) || 0,
            indexedRuleCount: Number(message.stats.indexedRuleCount) || 0,
            networkHarvested: Number(message.stats.networkHarvested) || 0,
            dedupedCount: Number(message.stats.dedupedCount) || 0
          } : null,
          records: (Array.isArray(message.records) ? message.records : []).slice(0, 200).map(record => ({
            ...videoSnapshot(record),
            action: record.action === "allow" || record.action === "keep" ? record.action : "block",
            source: record.source === "network" ? "network" : "dom",
            ruleId: String(record.ruleId || "").slice(0, 80),
            ruleName: String(record.ruleName || "").slice(0, 100),
            reason: String(record.reason || "").slice(0, 600)
          })),
          feedSample: (Array.isArray(message.feedSample) ? message.feedSample : []).slice(0, 120).map(entry => ({
            ...videoSnapshot(entry),
            action: ["block", "allow", "keep"].includes(entry.action) ? entry.action : "keep",
            source: entry.source === "network" ? "network" : "dom",
            ruleId: String(entry.ruleId || "").slice(0, 80),
            ruleName: String(entry.ruleName || "").slice(0, 100),
            reason: String(entry.reason || "").slice(0, 600)
          }))
        };
        await sessions.set({ [`tab:${sender.tab.id}`]: report });
        const totalBlocked = report.blocked + report.preFiltered;
        await chrome.action.setBadgeText({ tabId: sender.tab.id, text: totalBlocked ? String(totalBlocked) : "" });
        await chrome.action.setBadgeBackgroundColor({ tabId: sender.tab.id, color: "#0f766e" });
        return null;
      });
    },

    async read() {
      const all = await sessions.get(null);
      return Object.entries(all).filter(([key]) => key.startsWith("tab:")).map(([, value]) => value);
    },

    async snapshot(tabId) {
      tabId = Number(tabId);
      if (!(await sessions.get(`tab:${tabId}`))[`tab:${tabId}`]) {
        throw new Error("页面已关闭或尚未加载过滤器，请刷新 B 站页面后重试。");
      }
      try {
        const response = await chrome.tabs.sendMessage(tabId, { type: "GET_SNAPSHOT" });
        if (!Array.isArray(response?.items)) throw new Error("页面未返回视频卡片。");
        const items = response.items.slice(0, 300).map(videoSnapshot).map(item => ({ ...item, key: videoKey(item) }));
        const keys = new Set(items.map(item => item.key));
        return {
          items,
          total: Math.max(items.length, Number(response.total) || 0),
          scope: Object.hasOwn(PAGE_SCOPES, response.scope || "") ? response.scope : null,
          temporaryAllowed: Array.isArray(response.temporaryAllowed)
            ? [...new Set(response.temporaryAllowed.filter(key => keys.has(key)))]
            : []
        };
      } catch {
        throw new Error("无法读取页面卡片，请刷新 B 站页面后重试。");
      }
    },

    async getTagCache(videoIds) {
      if (!Array.isArray(videoIds) || !videoIds.length) return {};
      const stored = (await sessions.get(TAG_CACHE_KEY))[TAG_CACHE_KEY] || {};
      const out = {};
      for (const id of videoIds.slice(0, 300)) {
        if (Object.hasOwn(stored, id)) {
          const rec = stored[id];
          out[id] = rec.tname ? { tags: rec.tags || [], tname: rec.tname } : (rec.tags || []);
        }
      }
      return out;
    },

    putTagCache(entries) {
      return serialize(async () => {
        if (!entries || typeof entries !== "object") return null;
        const stored = (await sessions.get(TAG_CACHE_KEY))[TAG_CACHE_KEY] || {};
        const now = Date.now();
        for (const [id, payload] of Object.entries(entries)) {
          if (!/^(?:BV[a-zA-Z0-9]{10}|av\d+)$/u.test(id)) continue;
          if (Array.isArray(payload)) {
            stored[id] = { tags: payload.slice(0, 30), tname: stored[id]?.tname || "", ts: now };
          } else if (payload && typeof payload === "object") {
            const tags = Array.isArray(payload.tags) ? payload.tags.slice(0, 30) : (stored[id]?.tags || []);
            const tname = typeof payload.tname === "string" && payload.tname ? payload.tname.slice(0, 60) : (stored[id]?.tname || "");
            stored[id] = { tags, tname, ts: now };
          }
        }
        const keys = Object.keys(stored);
        if (keys.length > MAX_TAG_CACHE_ENTRIES) {
          keys.sort((a, b) => (stored[a].ts || 0) - (stored[b].ts || 0));
          const evict = keys.length - MAX_TAG_CACHE_ENTRIES;
          for (let i = 0; i < evict; i += 1) delete stored[keys[i]];
        }
        await sessions.set({ [TAG_CACHE_KEY]: stored });
        return null;
      });
    },

    clear(tabId) {
      return serialize(async () => {
        await sessions.remove(`tab:${tabId}`);
        await chrome.action.setBadgeText({ tabId, text: "" });
      });
    }
  };
}
