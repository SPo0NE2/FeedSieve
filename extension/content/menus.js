import { PROMOTION_CATEGORIES } from "../core/catalog.js";
import { parentZoneOf } from "../core/bilibili-zones.js";
import { detectTitleTemplates, TEMPLATE_LABELS } from "../core/similarity.js";
import { scoreWithLearner, formatFeatureLabel } from "../core/learner.js";
import { buildCardRuleDraft } from "../core/rule-drafts.js";
import { terms, extractTitleTokens } from "../core/text.js";
import { videoSnapshot } from "../core/video.js";
import { triggerNativeDislike } from "./dislike-feedback.js";
import { request } from "../platform/client.js";

function formatCompact(n) {
  if (!Number.isFinite(n)) return "";
  if (n >= 1e8) return `${(n / 1e8).toFixed(1)}亿`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万`;
  return String(n);
}

function formatDuration(sec) {
  if (!Number.isFinite(sec)) return "";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

export function createMenus({
  getState, setState, getItems, getResults, getStats, getPreFiltered,
  selection, temporaryAllowed, view, schedule,
  getCurrentItem, fetchVideoMeta, getShowFiltered, setShowFiltered
}) {
  async function ensureTagApiEnabledIfNeeded() {
    const cur = getState();
    if (!cur) return false;
    const needsEnable = !cur.settings.metadata?.enabled;
    const needsSpeedup = (cur.settings.metadata?.delayMs ?? 350) >= 150;
    if (!needsEnable && !needsSpeedup) return false;
    try {
      const next = await request("PATCH_SETTINGS", {
        patch: {
          metadata: {
            ...cur.settings.metadata,
            enabled: true,
            ...(needsSpeedup ? { delayMs: 30 } : {})
          }
        }
      });
      setState(next);
      return needsEnable;
    } catch {
      return false;
    }
  }
  function pickContrastiveKept(excludeItem, maxCount = 2) {
    const allItems = getItems?.() || [];
    const allResults = getResults?.() || [];
    const kept = [];
    for (let i = 0; i < allItems.length && kept.length < maxCount; i += 1) {
      const candidate = allItems[i];
      const res = allResults[i];
      if (!candidate || candidate.isPromotion || candidate.category === "live") continue;
      if (excludeItem && candidate.videoId && candidate.videoId === excludeItem.videoId) continue;
      if (res && res.action !== "keep" && res.action !== "allow") continue;
      kept.push(videoSnapshot(candidate));
    }
    return kept;
  }

  function trainFromItem(item, label, feedbackSent = false) {
    if (!item || item.isPromotion) return;
    void request("TRAIN_LEARNER", {
      item: videoSnapshot(item),
      label,
      feedbackSent,
      contrastiveItems: label > 0 ? pickContrastiveKept(item, 3) : []
    }).then(res => {
      if (res?.state) setState(res.state);
    }).catch(() => {});
  }

  async function saveWithUndo(rule, successMessage, close = true, feedbackItem = null) {
    const saved = await request("SAVE_RULE_WITH_UNDO", { rule });
    setState(saved.state);
    if (close) view.closeDialog();
    if (feedbackItem) {
      trainFromItem(feedbackItem, rule.action === "allow" ? -1 : 1, false);
    }
    view.notify(successMessage, {
      label: "撤销",
      onClick: async () => {
        const undone = await request("UNDO_SAVED_RULE", { entry: saved.entry });
        setState(undone.state);
        view.notify(undone.restored ? "已撤销刚添加的规则。" : "该规则已被修改，未覆盖。");
      }
    });
  }

  function assertCardFresh(original) {
    const fresh = getCurrentItem(original);
    if (!fresh || fresh.videoId !== original.videoId || fresh.title !== original.title) {
      throw new Error("这条推荐卡片内容已更新，请重新点击「滤」操作。");
    }
    return fresh;
  }

  /**
   * 0-modal instant "不想看此类" from card hover micro-button (`×厌`) or card menu:
   * triggers Bilibili native dislike while hover is still active, trains local learner with
   * in-page contrastive sampling, records video in ONE tidy consolidated rule, and offers Undo.
   */
  async function quickDislikeSimilar(item, fromDialog = false) {
    let dimmedCard = null;
    try {
      const fresh = assertCardFresh(item);
      if (fromDialog) view.closeDialog();
      // Instant 0ms tactile feedback while native dislike triggers (never hides DOM before click!)
      if (fresh.card?.style) {
        dimmedCard = fresh.card;
        dimmedCard.style.transition = "opacity 90ms ease";
        dimmedCard.style.opacity = "0.28";
      }
      const fb = await triggerNativeDislike(fresh.card);
      const snap = videoSnapshot(fresh);
      const res = await request("RECORD_DISLIKED_VIDEO", {
        videoId: fresh.videoId,
        item: snap,
        feedbackSent: fb.sent,
        contrastiveItems: pickContrastiveKept(fresh, 3)
      });
      if (dimmedCard?.style) {
        dimmedCard.style.opacity = "";
        dimmedCard.style.transition = "";
      }
      if (res?.state) setState(res.state);
      const cnt = res?.learner?.blockCount || 0;
      const minN = res?.learner?.minBlockSamples || 3;
      const learnHint = cnt >= minN
        ? `本地模型已学习 ${cnt} 条样本并生效`
        : `本地模型已学习 ${cnt}/${minN} 条样本`;
      view.notify(`${fb.reason}（${learnHint}）`, {
        label: "撤销屏蔽",
        onClick: async () => {
          const undone = await request("UNDO_DISLIKED_VIDEO", {
            videoId: res?.addedId || fresh.videoId,
            ruleId: res?.ruleId,
            item: snap
          });
          if (undone?.state) setState(undone.state);
          view.notify("已撤销屏蔽并回调本地模型权重。");
        }
      });
    } catch (error) {
      if (dimmedCard?.style) {
        dimmedCard.style.opacity = "";
        dimmedCard.style.transition = "";
      }
      if (fromDialog) view.showDialogError(error);
      else view.notify(error.message || "操作失败，请重试。");
    }
  }

  /**
   * 0-modal instant block UP from card hover micro-button, with 1-click undo Toast.
   */
  async function quickBlockAuthor(item) {
    try {
      const fresh = assertCardFresh(item);
      if (!fresh.authorId && !fresh.authorName) return;
      const rule = buildCardRuleDraft("author", fresh);
      await saveWithUndo(rule, `已秒屏蔽 UP 主「${fresh.authorName || fresh.authorId}」。`, false, fresh);
    } catch (error) {
      view.notify(error.message || "屏蔽失败，请重试。");
    }
  }

  function openKeywordSubmenu(item, showBack = true) {
    view.openDialog("按关键词 / 冷却过滤");
    const ctx = view.element("div", "", "context-card");
    ctx.append(view.element("strong", item.title));
    view.body.append(ctx);

    const kwLabel = view.element("label", "关键词（点选下方词块自动填入，或手动输入；繁简通用，英文自动词边界）");
    const kwInput = view.element("textarea");
    kwInput.rows = 2;
    kwInput.placeholder = "例如：AI，鬼畜，切片（按 Ctrl+Enter 快速保存）";

    // Smart clickable title token chips!
    const tokens = extractTitleTokens(item.title, 12);
    const chipWrap = view.element("div", "", "row");
    chipWrap.style.margin = "4px 0 10px";
    if (tokens.length) {
      for (const tok of tokens) {
        const chip = view.button(`+ ${tok}`, () => {
          const current = terms(kwInput.value);
          const idx = current.findIndex(t => t.toLowerCase() === tok.toLowerCase());
          if (idx >= 0) {
            current.splice(idx, 1);
            chip.textContent = `+ ${tok}`;
            chip.classList.remove("primary");
          } else {
            current.push(tok);
            chip.textContent = `✓ ${tok}`;
            chip.classList.add("primary");
          }
          kwInput.value = current.join("，");
          kwInput.focus();
        });
        chip.style.minHeight = "28px";
        chip.style.padding = "4px 10px";
        chip.style.fontSize = "12px";
        chip.style.borderRadius = "999px";
        chipWrap.append(chip);
      }
    }

    const exLabel = view.element("label", "排除词（可选）");
    const exInput = view.element("input");
    exInput.placeholder = "包含这些词时不拦截";
    const modeLabel = view.element("label", "触发动作");
    const modeSelect = view.element("select");
    for (const [val, text] of [
      ["block", "永久屏蔽"],
      ["cooldown-1", "话题冷却 1 天"],
      ["cooldown-7", "话题冷却 7 天"],
      ["cooldown-30", "话题冷却 30 天"],
      ["quota-2", "每页最多保留 2 条"]
    ]) {
      const opt = view.element("option", text);
      opt.value = val;
      modeSelect.append(opt);
    }

    const doSave = async () => {
      try {
        const fresh = assertCardFresh(item);
        const list = terms(kwInput.value);
        if (!list.length) throw new Error("请至少点选或输入一个关键词。");
        const exList = terms(exInput.value);
        const m = modeSelect.value;
        const action = m.startsWith("quota-") ? "quota" : "block";
        const limit = m.startsWith("quota-") ? Number(m.slice(6)) : undefined;
        const expiresAt = m.startsWith("cooldown-") ? Date.now() + Number(m.slice(9)) * 86400000 : undefined;
        const rule = buildCardRuleDraft("keywords", fresh, {
          terms: list,
          action,
          limit,
          expiresAt,
          exclude: exList.length ? { terms: exList } : undefined
        });
        await saveWithUndo(rule, `已添加关键词规则「${rule.name}」。`);
      } catch (error) {
        view.showDialogError(error);
      }
    };

    kwInput.addEventListener("keydown", e => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        void doSave();
      }
    });

    const saveBtn = view.button("保存规则", doSave, "primary");
    const actions = view.element("div", "", "row");
    if (showBack) actions.append(view.button("返回", () => openCardMenu(item)));
    actions.append(saveBtn);
    view.body.append(kwLabel, ...(tokens.length ? [chipWrap] : []), kwInput, exLabel, exInput, modeLabel, modeSelect, actions);
    kwInput.focus();
  }

  function openAuthorPatternSubmenu(item) {
    view.openDialog("按 UP 主名称模式屏蔽");
    const ctx = view.element("div", "", "context-card");
    ctx.append(view.element("strong", `当前 UP 主：${item.authorName}`));
    view.body.append(ctx);

    const label = view.element("label", "名称关键词或正则（例如：切片、搬运、/精选|合集/i）");
    const input = view.element("input");
    input.value = item.authorName || "";

    const saveBtn = view.button("保存 UP 主模式规则", async () => {
      try {
        const fresh = assertCardFresh(item);
        const pattern = input.value.trim();
        if (!pattern) throw new Error("请填写 UP 主名称关键词或正则表达式。");
        const rule = buildCardRuleDraft("author-pattern", fresh, { pattern });
        await saveWithUndo(rule, `已添加 UP 主模式规则「${pattern}」。`);
      } catch (error) {
        view.showDialogError(error);
      }
    }, "primary");

    const actions = view.element("div", "", "row");
    actions.append(view.button("返回", () => openCardMenu(item)), saveBtn);
    view.body.append(label, input, actions);
    input.focus();
  }

  function openCardMenu(item) {
    const state = getState();
    if (!state) return;
    view.openDialog("快捷过滤");

    const ctx = view.element("div", "", "context-card");
    ctx.append(view.element("strong", item.title));
    const metaRow = view.element("div", "", "context-meta");
    if (item.authorName) metaRow.append(view.element("span", `UP · ${item.authorName}`, "pill neutral"));
    if (item.tname) metaRow.append(view.element("span", item.tname, "pill"));
    if (Number.isFinite(item.duration)) metaRow.append(view.element("span", formatDuration(item.duration), "pill neutral"));
    if (Number.isFinite(item.views)) metaRow.append(view.element("span", `${formatCompact(item.views)} 播放`, "pill neutral"));
    if (item.rcmdReason) metaRow.append(view.element("span", item.rcmdReason, "pill"));
    if (item.category) metaRow.append(view.element("span", PROMOTION_CATEGORIES[item.category] || item.category, "pill"));
    const learnerPreview = scoreWithLearner(item, state.settings.learner);
    if (learnerPreview) {
      metaRow.append(view.element("span", `模型评分 ${Math.round(learnerPreview.prob * 100)}%`, "pill neutral"));
    }
    if (metaRow.children.length) ctx.append(metaRow);
    if (learnerPreview?.topPositive?.length) {
      const featHint = view.element(
        "p",
        `模型倾向依据：${learnerPreview.topPositive.map(x => formatFeatureLabel(x.feature)).join(" · ")}`,
        "muted small"
      );
      featHint.style.margin = "6px 0 0";
      ctx.append(featHint);
    }
    if (item.tags?.length) {
      const tagLine = view.element("p", `标签：${item.tags.slice(0, 6).join(" · ")}`, "muted small");
      tagLine.style.margin = "8px 0 0";
      ctx.append(tagLine);
    }
    view.body.append(ctx);

    view.body.append(view.element("div", "快速屏蔽与画像纠偏", "section-label"));
    const grid = view.element("div", "", "action-grid");

    if (!item.isPromotion && item.videoId) {
      grid.append(view.button("不想看此类（秒屏蔽 + 反馈 B 站）", () => quickDislikeSimilar(item, true), "primary"));
    }

    if (item.authorId || item.authorName) {
      grid.append(view.button(`屏蔽 UP 主「${(item.authorName || item.authorId).slice(0, 12)}」`, async () => {
        try {
          const fresh = assertCardFresh(item);
          const rule = buildCardRuleDraft("author", fresh);
          await saveWithUndo(rule, `已屏蔽 UP 主「${fresh.authorName || fresh.authorId}」。`, true, fresh);
        } catch (error) { view.showDialogError(error); }
      }));

      if (item.authorName) {
        grid.append(view.button("按 UP 主模式 / 正则屏蔽…", () => openAuthorPatternSubmenu(item)));
      }
    }

    grid.append(view.button("按标题分词 / 冷却屏蔽…", () => openKeywordSubmenu(item, true)));

    if ((item.title.match(/[\p{L}\p{N}]/gu) || []).length >= 6) {
      const detectedTemplates = detectTitleTemplates(item.title);
      const tplHint = detectedTemplates.length ? TEMPLATE_LABELS[detectedTemplates[0]] : "";
      grid.append(view.button(
        tplHint ? `屏蔽同类标题（${tplHint.split("（")[0]}）` : "屏蔽相似标题（样本组）",
        async () => {
          try {
            const fresh = assertCardFresh(item);
            const rule = buildCardRuleDraft("similar", fresh);
            await saveWithUndo(
              rule,
              tplHint ? `已创建同类标题屏蔽规则（自动识别：${tplHint}）。` : "已创建相似标题屏蔽规则。",
              true,
              fresh
            );
          } catch (error) { view.showDialogError(error); }
        }
      ));
    }

    if (item.videoId) {
      grid.append(view.button("屏蔽此条内容", async () => {
        try {
          const fresh = assertCardFresh(item);
          const rule = buildCardRuleDraft("video", fresh);
          await saveWithUndo(rule, "已屏蔽该条内容。");
        } catch (error) { view.showDialogError(error); }
      }));
    }

    if (item.category && Object.hasOwn(PROMOTION_CATEGORIES, item.category)) {
      grid.append(view.button(`屏蔽所有「${PROMOTION_CATEGORIES[item.category]}」`, async () => {
        try {
          const fresh = assertCardFresh(item);
          const next = await request("SET_PROMOTION_CATEGORY", { category: fresh.category, enabled: true });
          setState(next);
          view.closeDialog();
          view.notify(`已开启屏蔽「${PROMOTION_CATEGORIES[fresh.category]}」。`);
        } catch (error) { view.showDialogError(error); }
      }));
    }

    view.body.append(grid);

    // Live Bilibili partition & public tags section (with on-demand fetch if missing on homepage card)
    const isArchiveVideo = /^(?:BV[a-zA-Z0-9]{10}|av\d+)$/u.test(item.videoId || "");
    if (isArchiveVideo || item.tname || item.tags?.length) {
      view.body.append(view.element("div", "按 B 站分区 / 标签一键屏蔽", "section-label"));
      const zoneTagBox = view.element("div", "", "stack");
      zoneTagBox.style.gap = "8px";
      view.body.append(zoneTagBox);

      const selectedTags = new Set();
      const renderZoneAndTags = (tname, tagsList) => {
        if (!zoneTagBox.isConnected) return;
        zoneTagBox.replaceChildren();
        const zoneRow = view.element("div", "", "row");
        if (tname) {
          const parentZone = parentZoneOf(tname);
          zoneRow.append(view.button(`屏蔽子分区「${tname}」`, async () => {
            try {
              const fresh = assertCardFresh(item);
              const rule = buildCardRuleDraft("tag", fresh, { tags: [tname] });
              const autoEnabled = await ensureTagApiEnabledIfNeeded();
              await saveWithUndo(rule, autoEnabled ? `已屏蔽「${tname}」分区，并自动开启分区/标签补全。` : `已屏蔽「${tname}」分区。`);
            } catch (error) { view.showDialogError(error); }
          }));
          if (parentZone && parentZone !== tname.toLowerCase()) {
            const parentDisplay = parentZone;
            zoneRow.append(view.button(`屏蔽整个「${parentDisplay}」大分区`, async () => {
              try {
                const fresh = assertCardFresh(item);
                const rule = buildCardRuleDraft("tag", fresh, { tags: [parentDisplay] });
                const autoEnabled = await ensureTagApiEnabledIfNeeded();
                await saveWithUndo(rule, autoEnabled ? `已屏蔽「${parentDisplay}」大分区，并自动开启分区/标签补全。` : `已屏蔽「${parentDisplay}」大分区（含全部子分区）。`);
              } catch (error) { view.showDialogError(error); }
            }));
          }
          zoneTagBox.append(zoneRow);
        }

        if (tagsList?.length) {
          const tagRow = view.element("div", "", "row");
          const applyRow = view.element("div", "", "row");
          const applyBtn = view.button("屏蔽所选标签", async () => {
            try {
              if (!selectedTags.size) throw new Error("请先点选至少一个标签。");
              const fresh = assertCardFresh(item);
              const picked = [...selectedTags];
              const rule = buildCardRuleDraft("tag", fresh, { tags: picked });
              const autoEnabled = await ensureTagApiEnabledIfNeeded();
              await saveWithUndo(
                rule,
                autoEnabled
                  ? `已屏蔽标签「${picked.join("、")}」，并自动开启公开标签补全。`
                  : `已屏蔽标签「${picked.join("、")}」。`,
                true,
                fresh
              );
            } catch (error) { view.showDialogError(error); }
          }, "primary");

          const syncApplyBtn = () => {
            applyBtn.hidden = selectedTags.size === 0;
            applyBtn.textContent = `一键屏蔽所选 ${selectedTags.size} 个标签`;
          };
          syncApplyBtn();

          for (const tag of tagsList.slice(0, 12)) {
            const active = selectedTags.has(tag);
            const chip = view.button(`${active ? "✓" : "+"} #${tag}`, () => {
              if (selectedTags.has(tag)) {
                selectedTags.delete(tag);
                chip.textContent = `+ #${tag}`;
                chip.classList.remove("primary");
              } else {
                selectedTags.add(tag);
                chip.textContent = `✓ #${tag}`;
                chip.classList.add("primary");
              }
              syncApplyBtn();
            }, active ? "primary" : "");
            chip.style.minHeight = "28px";
            chip.style.padding = "4px 10px";
            chip.style.fontSize = "12px";
            chip.style.borderRadius = "999px";
            tagRow.append(chip);
          }
          applyRow.append(applyBtn);
          zoneTagBox.append(tagRow, applyRow);
        } else if (!tname) {
          zoneTagBox.append(view.element("p", "暂未读取到此视频的分区或公开标签。", "muted small"));
        }
      };

      if (item.tname || item.tags?.length) {
        renderZoneAndTags(item.tname, item.tags);
      }
      if (isArchiveVideo && fetchVideoMeta && (!item.tname || !item.tags?.length)) {
        if (!zoneTagBox.children.length) {
          zoneTagBox.append(view.element("p", "正在读取此视频的 B 站分区与标签…", "muted small"));
        }
        void fetchVideoMeta(item.videoId).then(meta => {
          if (!meta) {
            if (!item.tname && !item.tags?.length) renderZoneAndTags("", []);
            return;
          }
          const finalTname = meta.tname || item.tname || "";
          const finalTags = meta.tags?.length ? meta.tags : (item.tags || []);
          // Also enrich header pills if tname wasn't shown initially
          if (finalTname && !item.tname && metaRow.isConnected) {
            metaRow.append(view.element("span", finalTname, "pill"));
          }
          renderZoneAndTags(finalTname, finalTags);
        });
      }
    }

    view.body.append(view.element("div", "更多操作与放行", "section-label"));
    const extras = view.element("div", "", "row");

    const sampleGroups = state.rules.filter(
      r => ["block", "quota"].includes(r.action) && r.match?.samples?.positive?.length
    );
    if (sampleGroups.length && (item.title.match(/[\p{L}\p{N}]/gu) || []).length >= 6) {
      const target = sampleGroups[0];
      extras.append(view.button(`追加样本到「${target.name.slice(0, 14)}」`, async () => {
        try {
          const fresh = assertCardFresh(item);
          const res = await request("APPEND_SAMPLE", { id: target.id, title: fresh.title });
          setState(res.state);
          view.closeDialog();
          view.notify(res.unchanged ? "该标题已存在于样本组中。" : `已追加样本到「${target.name}」。`);
        } catch (error) { view.showDialogError(error); }
      }));
    }

    extras.append(view.button("加入页面多选 (Alt+点滤)", () => selection.start(item)));

    if (item.authorId || item.authorName) {
      extras.append(view.button("始终放行 UP 主", async () => {
        try {
          const fresh = assertCardFresh(item);
          const rule = buildCardRuleDraft("author", fresh, { action: "allow" });
          await saveWithUndo(rule, `已放行 UP 主「${fresh.authorName || fresh.authorId}」。`, true, fresh);
        } catch (error) { view.showDialogError(error); }
      }));
    }

    if (!item.isPromotion) {
      extras.append(view.button("教模型：喜欢此类 (+正样本)", async () => {
        try {
          const fresh = assertCardFresh(item);
          const trained = await request("TRAIN_LEARNER", { item: videoSnapshot(fresh), label: -1, feedbackSent: false });
          if (trained?.state) setState(trained.state);
          view.closeDialog();
          view.notify(`已向本地模型记录偏好样本（已学 ${trained?.learner?.keepCount || 1} 条保留偏好）。`);
        } catch (error) { view.showDialogError(error); }
      }));
    }

    view.body.append(extras);
  }

  /**
   * Activity panel grouped by matched rule with 1-click group allow / rule disable!
   */
  function openActivity() {
    const state = getState();
    if (!state) return;
    const items = getItems();
    const results = getResults();
    const stats = getStats?.();
    const preFiltered = getPreFiltered?.() || [];
    const blockedPairs = items
      .map((item, idx) => ({ item, result: results[idx] }))
      .filter(pair => pair.result?.action === "block");

    view.openDialog("本页内容滤镜活动");

    const headerCard = view.element("div", "", "context-card");
    const profile = state.profiles.find(p => p.id === state.activeProfileId);
    const totalBlocked = blockedPairs.length + preFiltered.length;
    headerCard.append(view.element("strong", `已拦截 ${totalBlocked} 条推荐`));
    const badges = view.element("div", "", "context-meta");
    badges.append(
      view.element("span", `配置档 · ${profile?.name || "默认"}`, "pill"),
      view.element("span", `DOM ${blockedPairs.length} / 网络层 ${preFiltered.length}`, "pill neutral")
    );
    if (stats) {
      badges.append(
        view.element("span", `耗时 ${stats.elapsedMs} ms`, "pill neutral"),
        view.element("span", `索引 ${stats.indexedRuleCount}/${stats.activeRuleCount}`, "pill neutral")
      );
    }
    headerCard.append(badges);
    view.body.append(headerCard);

    const toolbar = view.element("div", "", "row");
    toolbar.style.marginBottom = "12px";
    const showFiltered = getShowFiltered();
    toolbar.append(
      view.button(showFiltered ? "恢复隐藏已过滤项 (Alt+Shift+F)" : "临时透视拦截占位 (Alt+Shift+F)", () => {
        setShowFiltered(!showFiltered);
        schedule();
        openActivity();
      }),
      view.button("多选推荐 (Alt+Shift+S)", () => selection.start()),
      view.button("打开管理台", () => {
        void request("OPEN_OPTIONS");
        view.closeDialog();
      }, "primary")
    );
    view.body.append(toolbar);

    if (!blockedPairs.length && !preFiltered.length) {
      view.body.append(view.element("p", "当前页面暂未拦截任何推荐。", "muted"));
      return;
    }

    // Group DOM-blocked entries by ruleId for effortless scanning & batch management
    const ruleGroups = new Map();
    for (const pair of blockedPairs) {
      const id = pair.result.ruleId || "unknown";
      let grp = ruleGroups.get(id);
      if (!grp) {
        grp = {
          ruleId: id,
          ruleName: pair.result.ruleName || "匹配规则",
          isUserRule: !id.startsWith("system-") && !id.startsWith("net-"),
          entries: []
        };
        ruleGroups.set(id, grp);
      }
      grp.entries.push(pair);
    }

    const sortedGroups = [...ruleGroups.values()].sort((a, b) => b.entries.length - a.entries.length);
    if (sortedGroups.length) {
      view.body.append(view.element("div", `按命中规则归类（共 ${sortedGroups.length} 组 · ${blockedPairs.length} 条）`, "section-label"));
      for (const [idx, grp] of sortedGroups.entries()) {
        const details = view.element("details", "", "card");
        if (idx === 0) details.open = true;

        const summary = view.element("summary");
        summary.style.display = "flex";
        summary.style.alignItems = "center";
        summary.style.justifyContent = "space-between";
        summary.style.gap = "8px";
        const pct = totalBlocked ? Math.round((grp.entries.length / totalBlocked) * 100) : 0;
        summary.append(
          view.element("span", grp.ruleName),
          view.element("span", `${grp.entries.length} 条 · ${pct}%`, "pill")
        );
        details.append(summary);

        // Quick group-level actions!
        const grpBar = view.element("div", "", "row");
        grpBar.style.marginBottom = "10px";
        grpBar.append(view.button("本组全部临时放行", () => {
          for (const { item } of grp.entries) temporaryAllowed.add(item.key);
          schedule();
          openActivity();
          view.notify(`已临时放行「${grp.ruleName}」拦截的 ${grp.entries.length} 条推荐。`);
        }));
        if (grp.isUserRule && state.rules.some(r => r.id === grp.ruleId && r.enabled)) {
          grpBar.append(view.button("停用此规则", async () => {
            try {
              const res = await request("BULK_RULES", { ids: [grp.ruleId], operation: "disable" });
              setState(res.state);
              openActivity();
              view.notify(`已停用规则「${grp.ruleName}」。`, {
                label: "撤销",
                onClick: async () => {
                  const re = await request("BULK_RULES", { ids: [grp.ruleId], operation: "enable" });
                  setState(re.state);
                }
              });
            } catch (error) { view.showDialogError(error); }
          }));
        }
        details.append(grpBar);

        for (const { item, result } of grp.entries.slice(0, 30)) {
          const itemBox = view.element("div", "", "stack");
          itemBox.style.padding = "8px 0";
          itemBox.style.borderTop = "1px solid var(--border)";
          itemBox.style.gap = "4px";
          itemBox.append(
            view.element("strong", item.title),
            view.element("span", `${item.authorName ? `UP：${item.authorName} · ` : ""}${result.reason}`, "muted small")
          );
          const rowActions = view.element("div", "", "row");
          rowActions.append(
            view.button("临时放行", () => {
              temporaryAllowed.add(item.key);
              schedule();
              openActivity();
            }),
            view.button("误杀纠正（教模型）", () => {
              temporaryAllowed.add(item.key);
              trainFromItem(item, -1, false);
              schedule();
              openActivity();
              view.notify("已放行并向本地模型记录一条正样本纠正。");
            }),
            ...(item.videoId ? [view.button("永久放行视频", async () => {
              try {
                const rule = buildCardRuleDraft("video", item, { action: "allow" });
                await saveWithUndo(rule, "已添加内容放行规则并纠正本地模型。", true, item);
              } catch (error) { view.showDialogError(error); }
            })] : []),
            ...(item.authorId || item.authorName ? [view.button("放行 UP 主", async () => {
              try {
                const rule = buildCardRuleDraft("author", item, { action: "allow" });
                await saveWithUndo(rule, `已放行 UP 主「${item.authorName || item.authorId}」并纠正本地模型。`, true, item);
              } catch (error) { view.showDialogError(error); }
            })] : [])
          );
          itemBox.append(rowActions);
          details.append(itemBox);
        }

        view.body.append(details);
      }
    }

    if (preFiltered.length) {
      const netDetails = view.element("details", "", "card");
      const netSum = view.element("summary");
      netSum.style.display = "flex";
      netSum.style.justifyContent = "space-between";
      netSum.append(view.element("span", "网络层渲染前预拦截"), view.element("span", `${preFiltered.length} 条`, "pill neutral"));
      netDetails.append(netSum);
      for (const item of preFiltered.slice(0, 30)) {
        const line = view.element("p", `${item.title || item.videoId} · ${item.reason}`, "muted small");
        line.style.margin = "6px 0 0";
        netDetails.append(line);
      }
      view.body.append(netDetails);
    }
  }

  return { openCardMenu, openKeywordSubmenu, quickBlockAuthor, quickDislikeSimilar, openActivity };
}
