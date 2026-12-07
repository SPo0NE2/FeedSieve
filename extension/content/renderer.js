export function createRenderer(
  view,
  selection,
  actions,
  temporaryAllowed,
  schedule
) {
  const openCardMenu = typeof actions === "function" ? actions : actions.openCardMenu;
  const quickBlockAuthor = typeof actions === "object" ? actions.quickBlockAuthor : null;
  const quickKeyword = typeof actions === "object" ? actions.quickKeyword : null;

  const records = new Map();

  function reset(record) {
    record.root.classList.remove("feedsieve-hidden", "feedsieve-placeholder");
    record.explanation?.remove();
    record.explanation = null;
    record.selectionControl = null;
    record.displaySignature = "";
  }

  function remove(record) {
    reset(record);
    record.dock.remove();
    record.root.classList.remove("feedsieve-selected");
    record.card.classList.remove("feedsieve-card", "feedsieve-special");
  }

  function update(item, result, state, showFiltered) {
    let record = records.get(item.root);
    if (record && record.card !== item.card) {
      remove(record);
      records.delete(item.root);
      record = null;
    }

    if (!record) {
      const dock = view.element("div", "", "feedsieve-dock");
      const trigger = view.element("button", "滤", "feedsieve-trigger");
      trigger.type = "button";

      const blockUpBtn = view.element("button", "×UP", "feedsieve-mini");
      blockUpBtn.type = "button";
      blockUpBtn.title = "一键屏蔽该 UP 主（支持撤销）";

      const kwBtn = view.element("button", "×词", "feedsieve-mini feedsieve-mini-kw");
      kwBtn.type = "button";
      kwBtn.title = "快速按标题分词 / 关键词屏蔽";

      dock.append(trigger, blockUpBtn, kwBtn);
      record = { root: item.root, card: item.card, item, dock, trigger, blockUpBtn, kwBtn };

      trigger.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        if (selection.active) selection.toggle(record.item);
        else if (event.altKey) selection.start(record.item);
        else openCardMenu(record.item);
      });

      blockUpBtn.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        if (quickBlockAuthor) void quickBlockAuthor(record.item);
        else openCardMenu(record.item);
      });

      kwBtn.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        if (quickKeyword) quickKeyword(record.item);
        else openCardMenu(record.item);
      });

      records.set(item.root, record);
    }

    record.item = item;
    item.card.classList.add("feedsieve-card");
    item.card.classList.toggle("feedsieve-special", item.isPromotion);
    item.root.classList.toggle("feedsieve-selected", selection.active && selection.has(item));
    record.dock.dataset.selecting = String(selection.active);
    record.blockUpBtn.hidden = !(item.authorId || item.authorName);
    if (item.authorName) {
      record.blockUpBtn.title = `一键屏蔽 UP 主「${item.authorName}」（支持撤销）`;
    }

    selection.decorate(item, record.trigger);
    selection.decorate(item, record.selectionControl);
    if (!record.dock.isConnected) item.card.append(record.dock);

    const displayMode = result.action !== "block"
      ? "keep"
      : !showFiltered && !selection.active && state.settings.displayMode === "collapse"
        ? "collapse"
        : "placeholder";
    const signature = JSON.stringify([item.key, displayMode, result.reason, selection.active]);
    const intact = displayMode === "keep"
      ? !item.root.classList.contains("feedsieve-hidden") && !item.root.classList.contains("feedsieve-placeholder")
      : displayMode === "collapse"
        ? item.root.classList.contains("feedsieve-hidden")
        : item.root.classList.contains("feedsieve-placeholder") && record.explanation?.isConnected;
    if (signature === record.displaySignature && intact) return;

    reset(record);
    record.displaySignature = signature;
    if (result.action !== "block") return;
    if (displayMode === "collapse") {
      item.root.classList.add("feedsieve-hidden");
      return;
    }

    item.root.classList.add("feedsieve-placeholder");
    const explanation = view.element("div", "", "feedsieve-explanation");
    explanation.append(view.element("strong", `FeedSieve · ${result.ruleName || "已过滤"}`), view.element("span", result.reason));
    const actionsRow = view.element("div", "", "feedsieve-explanation-actions");
    if (selection.active) {
      record.selectionControl = selection.selectionControl(item);
      actionsRow.append(record.selectionControl);
    }
    actionsRow.append(view.button("本页临时放行", () => {
      temporaryAllowed.add(item.key);
      schedule();
    }));
    explanation.append(actionsRow);
    item.root.append(explanation);
    record.explanation = explanation;
  }

  return {
    render(items, results, state, showFiltered) {
      const roots = new Set(state.settings.enabled ? items.map(item => item.root) : []);
      for (const [root, record] of records) {
        if (!root.isConnected || !roots.has(root)) {
          remove(record);
          records.delete(root);
        }
      }
      if (state.settings.enabled) {
        items.forEach((item, index) => update(item, results[index], state, showFiltered));
      }
    },
    clear() {
      for (const record of records.values()) remove(record);
      records.clear();
    }
  };
}
