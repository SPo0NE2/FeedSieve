import { CardSelection } from "../core/card-selection.js";
import { MAX_SAMPLES, newId, sampleTitles, terms, validateRule } from "../core/model.js";
import { videoSnapshot } from "../core/video.js";
import { appendGroupSamples } from "../core/rule-operations.js";
import { compareFeed, trialState } from "../core/trial.js";

export function setupCardSelection({ getState, getItems, temporaryAllowed, request, setState, ui }) {
  const selection = new CardSelection();
  const bar = ui.element("div");
  bar.id = "feedsieve-selection-bar";
  bar.hidden = true;
  const count = ui.element("strong");
  const review = ui.button("处理所选", openBatch, "primary");
  bar.append(
    count,
    review,
    ui.button("清空选择", () => {
      selection.clear();
      sync();
      ui.schedule();
    }),
    ui.button("退出多选", stop)
  );
  ui.shadow.append(bar);

  let active = false;
  let batchOpen = false;
  let batchInvalidation;
  let pageSignature = "";

  function sync() {
    bar.hidden = !active;
    count.textContent = `多选推荐 · 已选 ${selection.size} / ${MAX_SAMPLES}`;
    review.disabled = selection.size === 0;
    ui.shadow.host.toggleAttribute("data-selecting", active);
  }

  function stop() {
    active = false;
    selection.clear();
    batchOpen = false;
    batchInvalidation = undefined;
    sync();
    ui.schedule();
  }

  function start(item) {
    active = true;
    if (item && !selection.has(item)) selection.toggle(item);
    ui.closeDialog();
    batchOpen = false;
    sync();
    ui.schedule();
  }

  function toggle(item) {
    try { selection.toggle(item); }
    catch (error) { ui.notify(error.message); }
    sync();
    ui.schedule();
  }

  function decorate(item, control) {
    if (!control) return;
    if (active) {
      const selected = selection.has(item);
      control.textContent = selected ? "已选" : "选";
      control.title = selected ? "取消选择这条推荐" : "选择这条推荐";
      control.setAttribute("aria-label", `选择推荐：${item.title}`);
      control.setAttribute("aria-pressed", String(selected));
    } else {
      control.textContent = "滤";
      control.title = "FeedSieve：快捷过滤与规则创建";
      control.setAttribute("aria-label", "设置这个视频的内容过滤规则");
      control.removeAttribute("aria-pressed");
    }
  }

  function openBatch() {
    if (!selection.size) { ui.notify("请先选择推荐。"); return; }
    ui.openDialog("处理所选推荐");
    batchOpen = true;
    const selected = selection.items();
    const basis = JSON.stringify(selected);
    const originalProfile = getState().activeProfileId;
    const draftId = newId();

    ui.body.append(
      ui.element("p", `已选 ${selected.length} 条推荐，将作为一组相似标题样本处理。`, "muted"),
      ui.element("p", "同组配额共用一个数量，放行规则依然优先。", "muted small")
    );

    const samplesBox = ui.element("details", "", "card");
    samplesBox.append(ui.element("summary", "查看所选标题"));
    for (const item of selected) samplesBox.append(ui.element("p", item.title, "small"));
    ui.body.append(samplesBox);

    const field = (id, labelText, value = "", tag = "input") => {
      const wrapper = ui.element("div");
      const label = ui.element("label", labelText);
      const control = ui.element(tag);
      control.id = id;
      control.value = value;
      label.htmlFor = id;
      wrapper.append(label, control);
      ui.body.append(wrapper);
      return { wrapper, control };
    };

    const choose = (entry, choices, value) => {
      for (const [k, label] of choices) {
        const option = ui.element("option", label);
        option.value = k;
        entry.control.append(option);
      }
      entry.control.value = value;
    };

    const groups = getState().rules.filter(
      rule => ["block", "quota"].includes(rule.action) && rule.match?.samples?.positive?.length
    );
    const mode = field("batch-mode", "处理方式", "new", "select");
    choose(mode, [
      ["new", "新建相似样本规则"],
      ...(groups.length ? [["append", "补充到已有相似样本规则"]] : []),
      ["allow", "本页临时放行所选"]
    ], "new");

    const groupField = field("batch-group", "目标相似规则", "", "select");
    choose(
      groupField,
      groups.map(g => [g.id, `${g.name}（${g.match.samples.positive.length}/${MAX_SAMPLES} 样本）`]),
      groups[0]?.id || ""
    );

    const nameField = field("batch-name", "规则名称", `相似组 · ${selected[0].title.slice(0, 14)}`);
    const treatment = field("batch-treatment", "触发动作", "block", "select");
    choose(treatment, [
      ["block", "一直屏蔽"],
      ["cooldown-7", "冷却 7 天"],
      ["cooldown-30", "冷却 30 天"],
      ["quota-2", "每页最多保留 2 条"],
      ["quota-1", "每页最多保留 1 条"]
    ], "block");

    const keywordsField = field("batch-keywords", "补充关键词（可选，逗号或换行分隔）");
    const excludeField = field("batch-exclude", "排除词（可选）");
    const thresholdField = field("batch-threshold", "相似度阈值（50-98%）", "72");
    thresholdField.control.type = "number";
    thresholdField.control.min = "50";
    thresholdField.control.max = "98";

    const previewOut = ui.element("div", "", "card");
    previewOut.hidden = true;
    ui.body.append(previewOut);

    const syncVisibility = () => {
      const m = mode.control.value;
      const isNew = m === "new";
      const isAppend = m === "append";
      groupField.wrapper.hidden = !isAppend;
      nameField.wrapper.hidden = !isNew;
      treatment.wrapper.hidden = !isNew;
      keywordsField.wrapper.hidden = !isNew;
      excludeField.wrapper.hidden = !isNew;
      thresholdField.wrapper.hidden = !isNew;
      previewOut.hidden = true;
    };
    mode.control.addEventListener("change", syncVisibility);
    syncVisibility();

    const buildProposed = () => {
      const current = getState();
      if (current.activeProfileId !== originalProfile) throw new Error("配置档已切换，请重新打开。");
      if (JSON.stringify(selection.items()) !== basis) throw new Error("所选卡片已变化，请重新打开。");
      const titles = sampleTitles(selected.map(item => item.title));
      if (mode.control.value === "append") {
        return appendGroupSamples(current, groupField.control.value, titles).state;
      }
      const t = treatment.control.value;
      const action = t.startsWith("quota-") ? "quota" : "block";
      const limit = t.startsWith("quota-") ? Number(t.slice(6)) : undefined;
      const expiresAt = t.startsWith("cooldown-") ? Date.now() + Number(t.slice(9)) * 86400000 : undefined;
      const kw = terms(keywordsField.control.value);
      const ex = terms(excludeField.control.value);
      const threshold = Math.min(98, Math.max(50, Number(thresholdField.control.value) || 72)) / 100;

      const rule = validateRule({
        id: draftId,
        name: nameField.control.value.trim() || `相似组 · ${titles[0].slice(0, 14)}`,
        action,
        ...(limit !== undefined ? { limit } : {}),
        ...(expiresAt !== undefined ? { expiresAt } : {}),
        match: {
          samples: { positive: titles, threshold },
          ...(kw.length ? { text: { terms: kw, mode: "any", fields: ["title"] } } : {})
        },
        ...(ex.length ? { exclude: { terms: ex } } : {})
      });
      return trialState(current, { mode: "draft", rule });
    };

    const previewBtn = ui.button("预览整页影响", () => {
      try {
        if (mode.control.value === "allow") {
          previewOut.textContent = `将在当前页面临时放行所选 ${selected.length} 条推荐。`;
          previewOut.hidden = false;
          return;
        }
        const proposed = buildProposed();
        const pageItems = getItems().map(item => ({ ...videoSnapshot(item), key: item.key }));
        const diff = compareFeed(pageItems, getState(), proposed, temporaryAllowed);
        previewOut.textContent = `当前页共 ${diff.before.total} 条：新增拦截 ${diff.newlyBlocked} 条，恢复 ${diff.restored} 条，预计总拦截 ${diff.after.blocked} 条。`;
        previewOut.hidden = false;
      } catch (error) {
        ui.showDialogError(error);
      }
    });

    const saveBtn = ui.button("确认应用", async () => {
      try {
        const m = mode.control.value;
        if (m === "allow") {
          const added = [];
          for (const item of selected) {
            if (!temporaryAllowed.has(item.key)) {
              temporaryAllowed.add(item.key);
              added.push(item.key);
            }
          }
          stop();
          ui.closeDialog();
          ui.notify(`已在本页临时放行 ${added.length} 条推荐。`, {
            label: "撤销",
            onClick: () => {
              for (const k of added) temporaryAllowed.delete(k);
              ui.schedule();
            }
          });
          return;
        }

        const titles = sampleTitles(selected.map(item => item.title));
        if (m === "append") {
          const response = await request("APPEND_SAMPLES", { id: groupField.control.value, titles });
          setState(response.state);
          stop();
          ui.closeDialog();
          ui.notify(
            response.unchanged ? "所选标题已在该规则样本中。" : `已补充 ${response.added} 条样本。`,
            response.revisions?.length
              ? {
                  label: "撤销",
                  onClick: async () => {
                    const undone = await request("RESTORE_RULE_REVISIONS", { entries: response.revisions });
                    setState(undone.state);
                  }
                }
              : undefined
          );
          return;
        }

        const proposed = buildProposed();
        const rule = proposed.rules.find(r => r.id === draftId);
        const saved = await request("SAVE_RULE_WITH_UNDO", { rule });
        setState(saved.state);
        stop();
        ui.closeDialog();
        ui.notify(`已创建规则「${rule.name}」。`, {
          label: "撤销",
          onClick: async () => {
            const undone = await request("UNDO_SAVED_RULE", { entry: saved.entry });
            setState(undone.state);
          }
        });
      } catch (error) {
        ui.showDialogError(error);
      }
    }, "primary");

    const actions = ui.element("div", "", "actions");
    actions.append(previewBtn, saveBtn);
    ui.body.append(actions);

    batchInvalidation = () => {
      if (batchOpen) {
        saveBtn.disabled = true;
        previewBtn.disabled = true;
      }
    };
  }

  return {
    get active() { return active; },
    start,
    stop,
    toggle,
    has: item => selection.has(item),
    decorate,
    selectionControl(item) {
      const btn = ui.button(selection.has(item) ? "已选" : "选", () => toggle(item));
      decorate(item, btn);
      return btn;
    },
    update(items) {
      if (!active) return;
      const sig = items.map(i => `${i.key}:${i.title}`).join("\n");
      if (sig !== pageSignature) {
        pageSignature = sig;
        if (selection.reconcile(items)) {
          sync();
          batchInvalidation?.();
        }
      }
    },
    stateChanged(profileChanged) {
      if (profileChanged && active) stop();
    },
    dialogClosed() {
      batchOpen = false;
      batchInvalidation = undefined;
    }
  };
}
