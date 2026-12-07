import { element } from "./shared.js";
import { PROMOTION_CATEGORIES } from "../core/model.js";

const actionNames = { block: "拦截", allow: "优先放行", keep: "保留" };
const changeNames = { blocked: "新增拦截", restored: "恢复保留", reason: "原因变化", unchanged: "无变化" };
const changePills = { blocked: "block", restored: "allow", reason: "quota", unchanged: "neutral" };

export function renderTrialResults(container, comparison, title) {
  container.replaceChildren();
  const summary = element("div", undefined, "trial-counts");
  for (const [value, label, tone] of [
    [`${comparison.before.blocked} → ${comparison.after.blocked}`, "拦截数量 · 当前 → 试跑", ""],
    [comparison.newlyBlocked, "新增拦截", comparison.newlyBlocked ? " tone-block" : ""],
    [comparison.restored, "恢复保留", comparison.restored ? " tone-restore" : ""]
  ]) {
    const card = element("div", undefined, `stat${tone}`);
    card.append(element("strong", String(value)), element("span", label));
    summary.append(card);
  }
  container.append(element("p", title, "preview-summary"), summary,
    element("p", `已读取 ${comparison.after.total} 条 · 试跑保留 ${comparison.after.kept} 条 · 优先放行 ${comparison.after.allowed} 条 · ${comparison.reasonChanged} 条原因变化`, "muted small tabular"));
  if (comparison.reasons.length) {
    const details = element("details", undefined, "editor-section");
    details.append(element("summary", "命中来源 · 当前 → 试跑"));
    const rows = element("div", undefined, "detail-body trial-reasons");
    for (const reason of comparison.reasons) {
      const row = element("div", undefined, "row between");
      row.append(element("span", `${actionNames[reason.action]} · ${reason.name}`),
        element("strong", `${reason.before} → ${reason.after}`, "tabular"));
      rows.append(row);
    }
    details.append(rows);
    container.append(details);
  }
  const filters = element("div", undefined, "trial-filters");
  const search = element("input");
  search.type = "search";
  search.placeholder = "搜索标题、UP 主或原因";
  search.setAttribute("aria-label", "搜索试跑结果");
  const filter = element("select");
  filter.setAttribute("aria-label", "筛选试跑变化");
  for (const [value, name] of [
    ["changes", "仅有变化"], ["all", "全部卡片"], ["blocked", "新增拦截"], ["restored", "恢复保留"],
    ["reason", "原因变化"], ["after-blocked", "试跑拦截"], ["after-kept", "试跑保留"]
  ]) {
    const option = element("option", name);
    option.value = value;
    filter.append(option);
  }
  filter.value = comparison.entries.some(entry => entry.change !== "unchanged") ? "changes" : "all";
  filters.append(search, filter);
  const list = element("div", undefined, "stack trial-list");
  const pagination = element("div", undefined, "trial-pages");
  const previous = element("button", "上一页");
  const next = element("button", "下一页");
  previous.type = "button";
  next.type = "button";
  const count = element("span", "", "muted small tabular");
  pagination.append(previous, count, next);
  container.append(filters, list, pagination);
  let pageIndex = 0;
  const render = () => {
    const query = search.value.trim().toLowerCase();
    const matching = comparison.entries.filter(entry => {
      const mode = filter.value;
      const included = mode === "all" || (mode === "changes" ? entry.change !== "unchanged"
        : mode === "after-blocked" ? entry.after.action === "block"
          : mode === "after-kept" ? entry.after.action !== "block" : entry.change === mode);
      return included && `${entry.item.title} ${entry.item.authorName} ${entry.before.ruleName || ""} ${entry.before.reason} ${entry.after.ruleName || ""} ${entry.after.reason}`
        .toLowerCase().includes(query);
    });
    const pages = Math.max(1, Math.ceil(matching.length / 30));
    pageIndex = Math.min(pageIndex, pages - 1);
    list.replaceChildren();
    for (const entry of matching.slice(pageIndex * 30, (pageIndex + 1) * 30)) {
      const changedClass = entry.change !== "unchanged" ? ` changed change-${entry.change}` : "";
      const card = element("article", undefined, `trial-entry${changedClass}`);
      const heading = element("div", undefined, "row between");
      heading.append(element("strong", entry.item.title),
        element("span", changeNames[entry.change], `pill ${changePills[entry.change] || "neutral"}`));
      card.append(heading, element("p", entry.item.isPromotion ? PROMOTION_CATEGORIES[entry.item.category] || "特殊推荐"
        : entry.item.authorName || "未知 UP 主"));
      const sides = element("div", undefined, "trial-sides");
      for (const [name, result] of [["当前", entry.before], ["试跑", entry.after]]) {
        const side = element("div", undefined, "trial-side");
        side.append(element("strong", `${name} · ${actionNames[result.action]}`),
          element("p", result.ruleName ? `${result.ruleName} · ${result.reason}` : "未被拦截；包含临时放行或未启用过滤的情况。"));
        sides.append(side);
      }
      card.append(sides);
      list.append(card);
    }
    if (!matching.length) list.append(element("p", "没有符合筛选条件的卡片。", "muted small"));
    previous.disabled = pageIndex === 0;
    next.disabled = pageIndex >= pages - 1;
    count.textContent = `${matching.length} 条结果 · ${pageIndex + 1} / ${pages} 页`;
  };
  for (const [control, event] of [[search, "input"], [filter, "change"]]) {
    control.addEventListener(event, () => { pageIndex = 0; render(); });
  }
  previous.addEventListener("click", () => { pageIndex -= 1; render(); });
  next.addEventListener("click", () => { pageIndex += 1; render(); });
  render();
}
