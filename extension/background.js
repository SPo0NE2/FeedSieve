import { createStateStore } from "./platform/state-store.js";
import { createActivity } from "./platform/activity.js";
import { APP_VERSION, PROTOCOL_VERSION, PROMOTION_CATEGORIES, PAGE_SCOPES } from "./core/catalog.js";

const store = createStateStore(chrome.storage.local);
const activity = createActivity(chrome);

const queries = {
  GET_RUNTIME_INFO: () => ({
    version: APP_VERSION,
    protocol: PROTOCOL_VERSION,
    categories: Object.keys(PROMOTION_CATEGORIES),
    scopes: Object.keys(PAGE_SCOPES)
  }),
  GET_STATE: () => store.read(),
  OPEN_OPTIONS: () => chrome.runtime.openOptionsPage(),
  REPORT: (message, sender) => activity.report(message, sender),
  GET_ACTIVITY: () => activity.read(),
  GET_PAGE_SAMPLES: message => activity.snapshot(message.tabId),
  GET_TAG_CACHE: message => activity.getTagCache(message.videoIds),
  PUT_TAG_CACHE: message => activity.putTagCache(message.entries)
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !message?.type) return false;
  if ((message.protocol !== undefined && message.protocol !== PROTOCOL_VERSION)
    || (message.version !== undefined && message.version !== APP_VERSION)) {
    sendResponse({
      ok: false,
      code: "VERSION_MISMATCH",
      error: "界面与后台版本不一致。请重新加载扩展，再刷新 B 站页面并重新打开规则管理；原有规则会保留。"
    });
    return false;
  }
  const operation = Object.hasOwn(queries, message.type)
    ? queries[message.type](message, sender)
    : store.execute(message);

  Promise.resolve(operation).then(
    data => sendResponse({ ok: true, data }),
    error => sendResponse({
      ok: false,
      error: error.message || "操作失败，请重试。",
      code: error.code,
      field: error.field
    })
  );
  return true;
});

chrome.tabs.onRemoved.addListener(tabId => activity.clear(tabId).catch(() => {}));
chrome.tabs.onUpdated.addListener((tabId, changes) => {
  if (changes.status === "loading") activity.clear(tabId).catch(() => {});
});
