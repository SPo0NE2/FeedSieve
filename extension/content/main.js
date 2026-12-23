import { bilibili, currentItem } from "./bilibili.js";
import { evaluateFeedDetailed } from "../core/engine.js";
import { isRuleActive, validateState } from "../core/model.js";
import { videoSnapshot } from "../core/video.js";
import { buildBridgeConfig } from "../core/network-parser.js";
import { request, subscribeState } from "../platform/client.js";
import { setupCardSelection } from "./selection.js";
import { createView } from "./view.js";
import { createMenus } from "./menus.js";
import { createRenderer } from "./renderer.js";
import { createPageRuntime } from "./runtime.js";
import { createMetadataLoader } from "./metadata.js";

const view = createView();
const temporaryAllowed = new Set();
let state;
let items = [];
let results = [];
let lastStats = null;
let preFilteredItems = [];
let showFiltered = false;
let lastReport = "";

const schedule = () => runtime.schedule();

const metadata = createMetadataLoader({
  onChange: schedule,
  onError: () => view.notify("公开标签暂时无法读取，仍按标题与网络元数据正常过滤。"),
  readRemoteCache: videoIds => request("GET_TAG_CACHE", { videoIds }),
  writeRemoteCache: entries => request("PUT_TAG_CACHE", { entries })
});

function syncBridgeConfig() {
  if (!state) return;
  try {
    const config = buildBridgeConfig(state);
    // Disable preFilter when user explicitly toggles showFiltered or selection mode
    if (showFiltered || selection.active) config.preFilter = false;
    window.postMessage({ __feedsieve: "NET_CONFIG", config }, window.location.origin);
  } catch {}
}

function handleBridgeMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.__feedsieve === "NET_META" && Array.isArray(msg.items)) {
    const added = metadata.ingestNetworkItems(msg.items);
    if (added > 0 && state?.settings.enabled) schedule();
  } else if (msg.__feedsieve === "NET_PREFILTERED" && Array.isArray(msg.items)) {
    for (const entry of msg.items) {
      if (preFilteredItems.length < 200) preFilteredItems.push(entry);
    }
    schedule();
  }
}

// Receive passive network metadata & pre-filtered telemetry from page-bridge.js (MAIN world)
window.addEventListener("message", event => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  handleBridgeMessage(event.data);
});

// Replay any early NET_META messages captured by bootstrap.js during document_start
if (typeof window.__FEEDSIEVE_RELEASE_EARLY__ === "function") {
  for (const earlyMsg of window.__FEEDSIEVE_RELEASE_EARLY__()) {
    handleBridgeMessage(earlyMsg);
  }
}

const readCurrentItem = card => {
  const current = currentItem(card, bilibili.scope(location), metadata.netCache);
  return current ? metadata.cached([current], Boolean(state?.settings.metadata?.enabled))[0] : null;
};

const setState = next => {
  const profileChanged = state?.activeProfileId !== next.activeProfileId;
  state = next;
  syncBridgeConfig();
  selection.stateChanged(profileChanged);
  schedule();
};

const selection = setupCardSelection({
  getState: () => state,
  getItems: () => items,
  temporaryAllowed,
  request,
  setState,
  ui: { ...view, schedule }
});
view.dialog.addEventListener("close", () => selection.dialogClosed());

const menus = createMenus({
  getState: () => state,
  setState,
  getItems: () => items,
  getResults: () => results,
  getStats: () => lastStats,
  getPreFiltered: () => preFilteredItems,
  selection,
  temporaryAllowed,
  view,
  schedule,
  getCurrentItem: item => readCurrentItem(item.card),
  fetchVideoMeta: videoId => metadata.fetchVideoMeta(videoId),
  getShowFiltered: () => showFiltered,
  setShowFiltered: value => {
    showFiltered = value;
    syncBridgeConfig();
  }
});

const renderer = createRenderer(
  view,
  selection,
  {
    openCardMenu: item => {
      const current = readCurrentItem(item.card);
      if (current) menus.openCardMenu(current);
      else view.notify("这条推荐已变化，请刷新后重试。");
    },
    quickBlockAuthor: item => {
      const current = readCurrentItem(item.card);
      if (current) return menus.quickBlockAuthor(current);
      view.notify("这条推荐已变化，请刷新后重试。");
    },
    quickDislike: item => {
      const current = readCurrentItem(item.card);
      if (current) return menus.quickDislikeSimilar(current, false);
      view.notify("这条推荐已变化，请刷新后重试。");
    },
    quickKeyword: item => {
      const current = readCurrentItem(item.card);
      if (current) menus.openKeywordSubmenu(current, false);
      else view.notify("这条推荐已变化，请刷新后重试。");
    },
    rescueFeedback: item => {
      void request("TRAIN_LEARNER", { item: videoSnapshot(item), label: -1, feedbackSent: false })
        .then(res => {
          if (res?.state) setState(res.state);
          view.notify("已放行并向本地自学习模型记录正样本纠正。");
        })
        .catch(() => {});
    }
  },
  temporaryAllowed,
  schedule
);

const runtime = createPageRuntime({
  adapter: bilibili,
  window,
  document,
  onError: error => {
    view.launcher.textContent = "内容滤镜 · 请刷新页面";
    view.showError(error);
  },
  routeChanged: () => {
    view.closeDialog();
    selection.stop();
    temporaryAllowed.clear();
    preFilteredItems = [];
    showFiltered = false;
    lastReport = "";
    metadata.routeChanged();
    syncBridgeConfig();
  },
  scan: () => {
    if (!state) return;
    const scope = bilibili.scope(location);
    const active = Boolean(scope && state.settings.scopes[scope]);
    const useTagApi = Boolean(active && state.settings.enabled && state.settings.metadata?.enabled);

    const collected = active
      ? bilibili.collect(document, scope, state.settings.metadata?.networkIntercept !== false ? metadata.netCache : null)
      : [];
    items = metadata.cached(collected, useTagApi);

    if (selection.active && (!active || !state.settings.enabled)) selection.stop();
    selection.update(items);

    const evaluation = evaluateFeedDetailed(items, state, temporaryAllowed);
    results = evaluation.results;
    lastStats = { ...evaluation.stats, networkHarvested: metadata.netCache.size };

    // Single-pass viewport-prioritized parallel metadata lookup (zero double evaluation!)
    metadata.scheduleLookup(evaluation.metadataCandidates, useTagApi, {
      delayMs: state.settings.metadata?.delayMs,
      maxPerPage: state.settings.metadata?.maxPerPage,
      concurrency: 6,
      needPartition: evaluation.hasPartitionRules
    });

    renderer.render(items, results, state, showFiltered);

    const domBlocked = evaluation.stats.blockedCount;
    const totalBlocked = domBlocked + preFilteredItems.length;
    view.launcher.hidden = !active;
    view.launcher.textContent = state.settings.enabled
      ? `内容滤镜 · 已拦截 ${totalBlocked}`
      : "内容滤镜 · 已暂停";

    const expirations = state.rules
      .filter(rule => isRuleActive(rule) && rule.expiresAt !== undefined)
      .map(rule => rule.expiresAt);
    runtime.expiresAt(expirations.length ? Math.min(...expirations) : undefined);
    if (state.rules.some(rule => rule.expiresAt !== undefined && rule.expiresAt <= Date.now())) {
      syncBridgeConfig();
    }

    return {
      seen: items.length,
      blocked: domBlocked,
      preFiltered: preFilteredItems.length,
      scope,
      stats: lastStats,
      records: [
        ...items.flatMap((item, index) => (results[index].action === "block"
          ? [{ ...videoSnapshot(item), ...results[index], source: "dom" }]
          : [])),
        ...preFilteredItems.slice(0, 60).map(entry => ({ ...entry, action: "block", source: "network" }))
      ],
      feedSample: [
        ...items.slice(0, 60).map((item, index) => ({
          ...videoSnapshot(item),
          action: results[index]?.action || "keep",
          ruleId: results[index]?.ruleId || "",
          ruleName: results[index]?.ruleName || "",
          reason: results[index]?.reason || "",
          source: "dom"
        })),
        ...preFilteredItems.slice(0, 60).map(entry => ({
          ...videoSnapshot(entry),
          action: "block",
          ruleId: entry.ruleId || "net-prefilter",
          ruleName: entry.ruleName || "网络层预过滤",
          reason: entry.reason || "",
          source: "network"
        }))
      ]
    };
  },
  publish: async report => {
    if (!report) return;
    const signature = JSON.stringify({
      seen: report.seen,
      blocked: report.blocked,
      preFiltered: report.preFiltered,
      scope: report.scope,
      sampleCount: report.feedSample.length,
      metaCount: report.feedSample.filter(x => x.tname || x.tags?.length).length,
      ids: report.records.map(r => `${r.videoId}:${r.ruleId}`)
    });
    if (signature !== lastReport) {
      await request("REPORT", report);
      lastReport = signature;
    }
  }
});

view.launcher.addEventListener("click", menus.openActivity);
subscribeState(setState, view.showError);

// Convenient non-intrusive keyboard shortcuts on Bilibili pages (Alt+Shift+F/S/A/P)
window.addEventListener("keydown", event => {
  if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return;
  const tag = event.target?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target?.isContentEditable) return;
  const scope = bilibili.scope(location);
  if (!state || !scope || !state.settings.scopes[scope]) return;

  const key = event.key.toLowerCase();
  if (key === "f") {
    event.preventDefault();
    showFiltered = !showFiltered;
    syncBridgeConfig();
    schedule();
    view.notify(showFiltered ? "已临时透视被拦截项（再按 Alt+Shift+F 恢复隐藏）" : "已恢复隐藏被拦截项。");
  } else if (key === "s") {
    event.preventDefault();
    if (selection.active) selection.stop();
    else if (state.settings.enabled) selection.start();
  } else if (key === "a") {
    event.preventDefault();
    if (view.dialog.open) view.closeDialog();
    else menus.openActivity();
  } else if (key === "p") {
    event.preventDefault();
    void request("PATCH_SETTINGS", { patch: { enabled: !state.settings.enabled } }).then(next => {
      setState(next);
      view.notify(next.settings.enabled ? "已恢复内容过滤。" : "已暂停内容过滤。");
    }).catch(view.showError);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message.type === "SHOW_ACTIVITY") menus.openActivity();
  if (message.type === "START_SELECTION") {
    const scope = bilibili.scope(location);
    const active = Boolean(scope && state?.settings.enabled && state.settings.scopes[scope]);
    if (active) selection.start();
    sendResponse({ ok: active, error: active ? undefined : "当前页面未启用过滤，请先开启对应页面范围。" });
  }
  if (message.type === "GET_SNAPSHOT") {
    const scope = bilibili.scope(location);
    const current = metadata.cached(
      scope ? bilibili.collect(document, scope, metadata.netCache) : [],
      Boolean(state?.settings.metadata?.enabled)
    );
    const sampled = current.slice(0, 300);
    sendResponse({
      items: sampled.map(videoSnapshot),
      total: current.length,
      scope,
      temporaryAllowed: sampled.filter(item => temporaryAllowed.has(item.key)).map(item => item.key)
    });
  }
});

// Ultra-fast cold boot: read chrome.storage.local directly (<10ms, zero SW wake-up wait!),
// then sync with background SW asynchronously to guarantee v1->v2 migration & consistency.
async function fastBootState() {
  try {
    const stored = await chrome.storage.local.get("state");
    if (stored?.state && stored.state.schemaVersion === 2) {
      return validateState(stored.state);
    }
  } catch {}
  return request("GET_STATE");
}

state = await fastBootState();
syncBridgeConfig();
await runtime.start();
// Background sync in case storage needed migration or updated during boot
void request("GET_STATE").then(fresh => {
  if (fresh && JSON.stringify(fresh) !== JSON.stringify(state)) {
    setState(fresh);
  }
}).catch(() => {});
