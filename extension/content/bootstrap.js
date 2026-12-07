import(chrome.runtime.getURL("content/main.js")).catch(error => {
  console.warn("[FeedSieve] 加载失败，请刷新页面。", error);
});
