import { describeRule, ruleKindTag } from "../core/model.js";
import { bindAsyncAction } from "../platform/actions.js";

export { describeRule, ruleKindTag };
export { request } from "../platform/client.js";

export function element(tag, content, className = "") {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

export function showNotice(message, error = false, undo, preserveUndo = false) {
  const node = document.querySelector("#notice");
  if (!node) return;
  if (preserveUndo && !node.hidden && showNotice.undo) undo = showNotice.undo;
  showNotice.undo = undo;
  node.replaceChildren(element("span", message));
  if (undo) {
    const control = element("button", "撤销");
    control.type = "button";
    bindAction(control, undo);
    node.append(control);
  }
  node.hidden = false;
  node.classList.toggle("error", error);
  node.setAttribute("role", error ? "alert" : "status");
  clearTimeout(showNotice.timer);
  showNotice.timer = setTimeout(() => {
    node.hidden = true;
    showNotice.undo = undefined;
  }, undo ? 15000 : 7000);
}

export function showErrorNotice(error) {
  showNotice(error.message, true);
  if (error.code !== "VERSION_MISMATCH") return;
  const control = element("button", "重新加载扩展");
  control.type = "button";
  control.addEventListener("click", () => {
    if (!confirm("重新加载 FeedSieve 扩展？现有规则和设置会保留。加载后请刷新 B 站页面，并重新打开规则管理。")) return;
    chrome.runtime.reload();
  });
  document.querySelector("#notice")?.append(control);
  clearTimeout(showNotice.timer);
}

export function bindAction(control, action) {
  return bindAsyncAction(control, action, { onError: showErrorNotice });
}
