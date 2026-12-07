// Buffer early NET_META / NET_PREFILTERED messages from page-bridge.js (document_start)
// while content/main.js finishes dynamic ESM loading so zero first-screen metadata is lost.
const earlyBuffer = [];
window.__FEEDSIEVE_EARLY_BUFFER__ = earlyBuffer;
const earlyListener = event => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const msg = event.data;
  if (msg && (msg.__feedsieve === "NET_META" || msg.__feedsieve === "NET_PREFILTERED")) {
    if (earlyBuffer.length < 200) earlyBuffer.push(msg);
  }
};
window.addEventListener("message", earlyListener);
window.__FEEDSIEVE_RELEASE_EARLY__ = () => {
  window.removeEventListener("message", earlyListener);
  const copy = earlyBuffer.splice(0, earlyBuffer.length);
  delete window.__FEEDSIEVE_EARLY_BUFFER__;
  delete window.__FEEDSIEVE_RELEASE_EARLY__;
  return copy;
};

import(chrome.runtime.getURL("content/main.js")).catch(error => {
  window.removeEventListener("message", earlyListener);
  console.warn("[FeedSieve] 加载失败，请刷新页面。", error);
});
