import {
  newId, validateRule, PAGE_SCOPES, PROMOTION_CATEGORIES, HEURISTICS, TEXT_FIELDS
} from "../core/model.js";
import { BILIBILI_ZONES, POPULAR_TAG_GROUPS } from "../core/bilibili-zones.js";
import { parseDuration, parseCompactNumber, terms } from "../core/text.js";
import { evaluateCompiledRule, compileRule, prepareItem } from "../core/compiler.js";
import { trialState, compareFeed } from "../core/trial.js";
import { request, element, showNotice, showErrorNotice } from "./shared.js";
import { renderTrialResults } from "./trial-results.js";

function numOrUndef(val, scale = 1, inputEl = null, label = "数值") {
  if (inputEl?.validity?.badInput) {
    throw new Error(`「${label}」输入的数字格式无效，请重新填写或清空。`);
  }
  const str = String(val ?? "").trim();
  if (!str) return undefined;
  const num = Number(str);
  if (!Number.isFinite(num)) throw new Error(`「${label}」请输入有效数字。`);
  return num * scale;
}

const RULE_PRESETS = {
  keyword: {
    name: "屏蔽营销关键词",
    action: "block",
    matchMode: "any",
    match: { text: { terms: ["震惊", "千万别"], mode: "any", fields: ["title"] } },
    exclude: { terms: ["科普", "教程"] },
    openSections: ["sec-text", "sec-exclude"]
  },
  zone: {
    name: "屏蔽指定 B 站分区 / 标签",
    action: "block",
    matchMode: "any",
    match: { tags: { include: ["音乐综合", "歌单"], mode: "any" } },
    openSections: ["sec-content"]
  },
  clipper: {
    name: "屏蔽切片与搬运号",
    action: "block",
    matchMode: "any",
    match: { authors: { patterns: ["切片", "搬运", "/精选|合集/i"] } },
    openSections: ["sec-author"]
  },
  lowview: {
    name: "屏蔽低播放量标题党",
    action: "block",
    matchMode: "any",
    match: { text: { terms: ["必看", "曝光", "内幕"], mode: "any", fields: ["title"] } },
    filters: { views: { max: 3000 }, duration: { max: 300 } },
    openSections: ["sec-text", "sec-filters"]
  },
  similar: {
    name: "相似标题组过滤",
    action: "block",
    matchMode: "any",
    match: { samples: { positive: ["在这里粘贴第一条参考标题（至少 6 个字）"], threshold: 0.74 } },
    openSections: ["sec-content"]
  },
  score: {
    name: "多证据加权过滤",
    action: "block",
    matchMode: "score",
    minScore: 2,
    match: {
      text: { terms: ["带货", "种草"], mode: "any", fields: ["title", "desc"] },
      tags: { include: ["测评", "开箱"], mode: "any" }
    },
    openSections: ["sec-text", "sec-content"]
  }
};

export function setupRuleEditor(getState, setState) {
  const dialog = document.querySelector("#rule-dialog");
  const form = document.querySelector("#rule-form");
  const errorBox = document.querySelector("#rule-error");
  const testOutput = document.querySelector("#rule-test-output");
  const trialOutput = document.querySelector("#rule-trial-output");
  const trialTabSelect = document.querySelector("#rule-trial-tab");
  const $ = id => document.querySelector(`#${id}`);

  let editingId = null;
  let returnFocus;
  let draftGen = 0;

  // Populate dynamic checkbox groups once
  const scopesBox = $("rf-scopes");
  scopesBox.replaceChildren(...Object.entries(PAGE_SCOPES).map(([key, label]) => {
    const wrap = element("label", undefined, "check-pill");
    const cb = element("input");
    cb.type = "checkbox";
    cb.value = key;
    wrap.append(cb, element("span", label));
    return wrap;
  }));

  const fieldsBox = $("rf-text-fields");
  fieldsBox.replaceChildren(...Object.entries(TEXT_FIELDS).map(([key, label]) => {
    const wrap = element("label", undefined, "check-pill");
    const cb = element("input");
    cb.type = "checkbox";
    cb.value = key;
    wrap.append(cb, element("span", label));
    return wrap;
  }));

  const catsBox = $("rf-categories");
  catsBox.replaceChildren(...Object.entries(PROMOTION_CATEGORIES).map(([key, label]) => {
    const wrap = element("label", undefined, "check-pill");
    const cb = element("input");
    cb.type = "checkbox";
    cb.value = key;
    wrap.append(cb, element("span", label));
    return wrap;
  }));

  const heuristicsBox = $("rf-heuristics");
  heuristicsBox.replaceChildren(...Object.entries(HEURISTICS).map(([key, info]) => {
    const wrap = element("label", undefined, "check-pill");
    const cb = element("input");
    cb.type = "checkbox";
    cb.value = key;
    wrap.title = info.description;
    wrap.append(cb, element("span", info.label));
    return wrap;
  }));

  // Quick Bilibili partition & popular tag chip inserter inside Rule Editor
  const zoneQuickBox = $("rf-zone-quick-picker");
  let quickZoneName = BILIBILI_ZONES[0].name;

  function toggleTagInTextarea(token) {
    const input = $("rf-tags");
    const list = terms(input.value);
    const idx = list.findIndex(t => t.toLowerCase() === token.toLowerCase());
    if (idx >= 0) list.splice(idx, 1);
    else list.push(token);
    input.value = list.join("\n");
    updateSectionBadges();
    renderZoneQuickPicker();
  }

  function renderZoneQuickPicker() {
    if (!zoneQuickBox) return;
    const currentSet = new Set(terms($("rf-tags").value).map(t => t.toLowerCase()));
    const bar = element("div", undefined, "zone-quick-bar");
    bar.append(element("span", "快捷点选 B 站分区：", "muted small"));

    const select = element("select");
    select.setAttribute("aria-label", "选择 B 站大分区");
    for (const z of BILIBILI_ZONES) {
      const opt = element("option", `${z.name}区（${z.subs.length} 个子分区）`);
      opt.value = z.name;
      select.append(opt);
    }
    const popularOpt = element("option", "热门高频标签");
    popularOpt.value = "__popular__";
    select.append(popularOpt);
    select.value = quickZoneName;
    select.addEventListener("change", () => {
      quickZoneName = select.value;
      renderZoneQuickPicker();
    });
    bar.append(select);

    const chips = element("div", undefined, "zone-chip-grid");
    if (quickZoneName === "__popular__") {
      for (const grp of POPULAR_TAG_GROUPS) {
        for (const tag of grp.tags.slice(0, 6)) {
          const active = currentSet.has(tag.toLowerCase());
          const btn = element("button", `${active ? "✓ " : "+ "}#${tag}`, `zone-chip${active ? " blocked" : ""}`);
          btn.type = "button";
          btn.addEventListener("click", () => toggleTagInTextarea(tag));
          chips.append(btn);
        }
      }
    } else {
      const zone = BILIBILI_ZONES.find(z => z.name === quickZoneName) || BILIBILI_ZONES[0];
      const wholeActive = currentSet.has(zone.name.toLowerCase());
      const wholeBtn = element("button", `${wholeActive ? "✓ " : "+ "}整个「${zone.name}」大分区`, `zone-chip${wholeActive ? " blocked" : ""}`);
      wholeBtn.type = "button";
      wholeBtn.addEventListener("click", () => toggleTagInTextarea(zone.name));
      chips.append(wholeBtn);

      for (const sub of zone.subs) {
        const subActive = currentSet.has(sub.name.toLowerCase());
        const btn = element("button", `${subActive ? "✓ " : "+ "}${sub.name}`, `zone-chip${subActive ? " blocked" : ""}`);
        btn.type = "button";
        btn.addEventListener("click", () => toggleTagInTextarea(sub.name));
        chips.append(btn);
      }
    }

    zoneQuickBox.replaceChildren(bar, chips);
  }
  $("rf-tags").addEventListener("input", renderZoneQuickPicker);

  function showFormError(error) {
    errorBox.textContent = error?.message || "规则格式有误，请检查后重试。";
    errorBox.hidden = false;
    errorBox.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function setBadge(id, count) {
    const el = $(id);
    if (!el) return;
    el.hidden = count === 0;
    el.textContent = `已填 ${count} 项`;
  }

  function updateSectionBadges() {
    const nonEmpty = id => $(id).value.trim() ? 1 : 0;
    setBadge("badge-text", nonEmpty("rf-terms") + nonEmpty("rf-regex"));
    setBadge("badge-author", nonEmpty("rf-author-uids") + nonEmpty("rf-author-names") + nonEmpty("rf-author-patterns"));
    setBadge(
      "badge-content",
      nonEmpty("rf-tags") + nonEmpty("rf-samples") + nonEmpty("rf-content-ids")
      + (catsBox.querySelectorAll("input:checked").length ? 1 : 0)
      + (heuristicsBox.querySelectorAll("input:checked").length ? 1 : 0)
    );
    setBadge("badge-exclude", nonEmpty("rf-ex-terms") + nonEmpty("rf-ex-regex") + nonEmpty("rf-ex-tags") + nonEmpty("rf-ex-samples"));
    const scopeUnchecked = scopesBox.querySelectorAll("input:not(:checked)").length > 0 ? 1 : 0;
    const numericFilled = ["rf-dur-min", "rf-dur-max", "rf-views-min", "rf-views-max", "rf-dm-min", "rf-dm-max", "rf-like-min", "rf-like-max"]
      .reduce((sum, id) => sum + nonEmpty(id), 0);
    setBadge("badge-filters", scopeUnchecked + numericFilled);
  }

  function syncConditionalVisibility() {
    const action = $("rf-action").value;
    const matchMode = $("rf-match-mode").value;
    $("rf-limit-wrap").hidden = action !== "quota";
    $("rf-cooldown-wrap").hidden = action !== "block";
    $("rf-score-wrap").hidden = matchMode !== "score";
    $("rf-threshold-label").textContent = `${$("rf-sample-threshold").value}%`;
    updateSectionBadges();
  }

  $("rf-action").addEventListener("change", syncConditionalVisibility);
  $("rf-match-mode").addEventListener("change", syncConditionalVisibility);
  $("rf-sample-threshold").addEventListener("input", syncConditionalVisibility);
  form.addEventListener("input", updateSectionBadges);
  form.addEventListener("change", updateSectionBadges);

  function fillForm(rule = null, openSections = null) {
    editingId = rule?.id || null;
    $("rule-dialog-title").textContent = rule && rule.id ? "编辑规则" : "新建规则";
    $("rf-preset-bar").hidden = Boolean(rule && rule.id);
    errorBox.hidden = true;
    testOutput.hidden = true;
    trialOutput.replaceChildren();

    $("rf-name").value = rule?.name || "";
    $("rf-action").value = rule?.action || "block";
    $("rf-priority").value = String(rule?.priority ?? 0);
    $("rf-limit").value = String(rule?.limit ?? 2);
    $("rf-match-mode").value = rule?.matchMode || "any";
    $("rf-min-score").value = String(rule?.minScore ?? 2);
    $("rf-cooldown").value = rule?.expiresAt ? "keep" : "none";
    $("rf-cooldown").dataset.existing = rule?.expiresAt ? String(rule.expiresAt) : "";

    const m = rule?.match || {};
    $("rf-terms").value = (m.text?.terms || []).join("\n");
    $("rf-regex").value = (m.text?.regex || []).map(r => `/${r.pattern}/${r.flags}`).join("\n");
    $("rf-text-mode").value = m.text?.mode || "any";
    const activeFields = new Set(m.text?.fields || ["title"]);
    fieldsBox.querySelectorAll("input").forEach(cb => { cb.checked = activeFields.has(cb.value); });

    $("rf-author-uids").value = (m.authors?.uids || []).join("\n");
    $("rf-author-names").value = (m.authors?.names || []).join("\n");
    $("rf-author-patterns").value = (m.authors?.patterns || []).join("\n");

    $("rf-tags").value = (m.tags?.include || []).join("\n");
    $("rf-tag-mode").value = m.tags?.mode || "any";

    $("rf-samples").value = (m.samples?.positive || []).join("\n");
    $("rf-sample-threshold").value = String(Math.round((m.samples?.threshold ?? 0.72) * 100));

    $("rf-content-ids").value = (m.contentIds || []).join("\n");

    const activeCats = new Set(m.categories || []);
    catsBox.querySelectorAll("input").forEach(cb => { cb.checked = activeCats.has(cb.value); });

    const activeHeur = new Set(m.heuristics || []);
    heuristicsBox.querySelectorAll("input").forEach(cb => { cb.checked = activeHeur.has(cb.value); });

    const ex = rule?.exclude || {};
    $("rf-ex-terms").value = (ex.terms || []).join("\n");
    $("rf-ex-regex").value = (ex.regex || []).map(r => `/${r.pattern}/${r.flags}`).join("\n");
    $("rf-ex-tags").value = (ex.tags || []).join("\n");
    $("rf-ex-samples").value = (ex.samples || []).join("\n");

    const f = rule?.filters || {};
    const activeScopes = f.scopes?.length ? new Set(f.scopes) : new Set(Object.keys(PAGE_SCOPES));
    scopesBox.querySelectorAll("input").forEach(cb => { cb.checked = activeScopes.has(cb.value); });
    $("rf-dur-min").value = f.duration?.min !== undefined ? String(Math.round((f.duration.min / 60) * 100) / 100) : "";
    $("rf-dur-max").value = f.duration?.max !== undefined ? String(Math.round((f.duration.max / 60) * 100) / 100) : "";
    $("rf-views-min").value = f.views?.min !== undefined ? String(f.views.min) : "";
    $("rf-views-max").value = f.views?.max !== undefined ? String(f.views.max) : "";
    $("rf-dm-min").value = f.danmaku?.min !== undefined ? String(f.danmaku.min) : "";
    $("rf-dm-max").value = f.danmaku?.max !== undefined ? String(f.danmaku.max) : "";
    $("rf-like-min").value = f.likeRatio?.min !== undefined ? String(Math.round(f.likeRatio.min * 1000) / 10) : "";
    $("rf-like-max").value = f.likeRatio?.max !== undefined ? String(Math.round(f.likeRatio.max * 1000) / 10) : "";

    // Auto-open sections that have data (or requested preset sections)
    const sectionMap = {
      "sec-text": Boolean(openSections ? openSections.includes("sec-text") : (!rule || m.text)),
      "sec-author": Boolean(openSections ? openSections.includes("sec-author") : m.authors),
      "sec-content": Boolean(openSections ? openSections.includes("sec-content") : (m.tags || m.samples || m.contentIds || m.categories || m.heuristics)),
      "sec-exclude": Boolean(openSections ? openSections.includes("sec-exclude") : rule?.exclude),
      "sec-filters": Boolean(openSections ? openSections.includes("sec-filters") : rule?.filters)
    };
    for (const [secId, shouldOpen] of Object.entries(sectionMap)) {
      const sec = $(secId);
      if (sec) sec.open = shouldOpen;
    }

    syncConditionalVisibility();
    renderZoneQuickPicker();
  }

  // Preset template click handlers
  $("rf-preset-bar").querySelectorAll("[data-preset]").forEach(btn => {
    btn.addEventListener("click", () => {
      const preset = RULE_PRESETS[btn.dataset.preset];
      if (preset) fillForm(preset, preset.openSections);
    });
  });

  function readDraft() {
    const action = $("rf-action").value;
    const matchMode = $("rf-match-mode").value;
    const match = {};

    const textTerms = $("rf-terms").value;
    const textRegex = $("rf-regex").value;
    const selectedFields = [...fieldsBox.querySelectorAll("input:checked")].map(cb => cb.value);
    if (textTerms.trim() || textRegex.trim()) {
      match.text = {
        terms: textTerms,
        regex: textRegex,
        mode: $("rf-text-mode").value,
        fields: selectedFields.length ? selectedFields : ["title"]
      };
    }

    const uids = $("rf-author-uids").value.trim();
    const names = $("rf-author-names").value.trim();
    const patterns = $("rf-author-patterns").value.trim();
    if (uids || names || patterns) {
      match.authors = {};
      if (uids) match.authors.uids = uids;
      if (names) match.authors.names = names;
      if (patterns) match.authors.patterns = patterns;
    }

    if ($("rf-tags").value.trim()) {
      match.tags = { include: $("rf-tags").value, mode: $("rf-tag-mode").value };
    }

    if ($("rf-samples").value.trim()) {
      match.samples = {
        positive: $("rf-samples").value,
        threshold: Number($("rf-sample-threshold").value) / 100
      };
    }

    if ($("rf-content-ids").value.trim()) {
      match.contentIds = $("rf-content-ids").value;
    }

    const cats = [...catsBox.querySelectorAll("input:checked")].map(cb => cb.value);
    if (cats.length) match.categories = cats;

    const heuristics = [...heuristicsBox.querySelectorAll("input:checked")].map(cb => cb.value);
    if (heuristics.length) match.heuristics = heuristics;

    const existing = editingId ? getState().rules.find(r => r.id === editingId) : null;

    const exclude = {};
    if ($("rf-ex-terms").value.trim()) exclude.terms = $("rf-ex-terms").value;
    if ($("rf-ex-regex").value.trim()) exclude.regex = $("rf-ex-regex").value;
    if ($("rf-ex-tags").value.trim()) exclude.tags = $("rf-ex-tags").value;
    if ($("rf-ex-samples").value.trim()) {
      exclude.samples = $("rf-ex-samples").value;
      exclude.sampleThreshold = existing?.exclude?.sampleThreshold ?? (Number($("rf-sample-threshold").value) / 100);
    }

    const filters = {};
    const scopes = [...scopesBox.querySelectorAll("input:checked")].map(cb => cb.value);
    if (!scopes.length) throw new Error("请至少选择一个生效页面范围。");
    if (scopes.length < Object.keys(PAGE_SCOPES).length) filters.scopes = scopes;

    const durMin = numOrUndef($("rf-dur-min").value, 60, $("rf-dur-min"), "最短时长");
    const durMax = numOrUndef($("rf-dur-max").value, 60, $("rf-dur-max"), "最长时长");
    if (durMin !== undefined || durMax !== undefined) filters.duration = { min: durMin, max: durMax };

    const viewsMin = numOrUndef($("rf-views-min").value, 1, $("rf-views-min"), "最少播放量");
    const viewsMax = numOrUndef($("rf-views-max").value, 1, $("rf-views-max"), "最多播放量");
    if (viewsMin !== undefined || viewsMax !== undefined) filters.views = { min: viewsMin, max: viewsMax };

    const dmMin = numOrUndef($("rf-dm-min").value, 1, $("rf-dm-min"), "最少弹幕数");
    const dmMax = numOrUndef($("rf-dm-max").value, 1, $("rf-dm-max"), "最多弹幕数");
    if (dmMin !== undefined || dmMax !== undefined) filters.danmaku = { min: dmMin, max: dmMax };

    const likeMin = numOrUndef($("rf-like-min").value, 0.01, $("rf-like-min"), "最低点赞率");
    const likeMax = numOrUndef($("rf-like-max").value, 0.01, $("rf-like-max"), "最高点赞率");
    if (likeMin !== undefined || likeMax !== undefined) filters.likeRatio = { min: likeMin, max: likeMax };
    if (existing?.filters?.pubAgeHours) filters.pubAgeHours = existing.filters.pubAgeHours;

    let expiresAt;
    if (action === "block") {
      const cd = $("rf-cooldown").value;
      if (cd === "keep" && $("rf-cooldown").dataset.existing) {
        expiresAt = Number($("rf-cooldown").dataset.existing);
      } else if (/^\d+$/u.test(cd)) {
        expiresAt = Date.now() + Number(cd) * 86400000;
      }
    }

    const priorityVal = numOrUndef($("rf-priority").value, 1, $("rf-priority"), "优先级") ?? 0;
    const minScoreVal = matchMode === "score"
      ? (numOrUndef($("rf-min-score").value, 1, $("rf-min-score"), "触发最低评分") ?? 2)
      : undefined;
    const limitVal = action === "quota"
      ? numOrUndef($("rf-limit").value, 1, $("rf-limit"), "每页最多保留条数")
      : undefined;

    return validateRule({
      id: editingId || newId(),
      name: $("rf-name").value.trim(),
      enabled: existing ? existing.enabled : true,
      action,
      priority: priorityVal,
      matchMode,
      ...(matchMode === "score" ? { minScore: minScoreVal } : {}),
      ...(existing?.weights ? { weights: existing.weights } : {}),
      ...(action === "quota" ? { limit: limitVal } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      match,
      ...(Object.keys(exclude).length ? { exclude } : {}),
      ...(Object.keys(filters).length ? { filters } : {})
    });
  }

  // Live single-item rule tester
  $("rule-test-btn").addEventListener("click", () => {
    errorBox.hidden = true;
    try {
      const rule = readDraft();
      const compiled = compileRule(rule);
      const sampleItem = {
        key: "test-sample",
        site: "bilibili",
        scope: $("rt-scope").value || "home",
        videoId: $("rt-vid").value.trim(),
        title: $("rt-title").value.trim(),
        authorName: $("rt-author").value.trim(),
        authorId: $("rt-uid").value.trim(),
        tname: $("rt-tname").value.trim(),
        tags: terms($("rt-tags").value),
        tagsReady: true,
        duration: parseDuration($("rt-duration").value),
        views: parseCompactNumber($("rt-views").value),
        isPromotion: Boolean($("rt-category").value),
        category: $("rt-category").value || "",
        isAd: $("rt-category").value === "ad",
        isVertical: $("rt-category").value === "vertical"
      };
      const detail = evaluateCompiledRule(prepareItem(sampleItem), compiled, { detailed: true });
      testOutput.hidden = false;
      if (detail.matched) {
        testOutput.className = "test-result hit";
        testOutput.textContent = `命中（${rule.action === "allow" ? "放行" : rule.action === "quota" ? "配额" : "屏蔽"}）：${detail.reason}`;
      } else if (detail.excludedBy) {
        testOutput.className = "test-result miss";
        testOutput.textContent = `未命中：已被排除条件跳过（${detail.excludedBy}）`;
      } else if (detail.skipped === "filters") {
        testOutput.className = "test-result miss";
        testOutput.textContent = "未命中：不满足页面范围或数值筛选条件（时长 / 播放量 / 弹幕 / 点赞率）";
      } else {
        testOutput.className = "test-result miss";
        testOutput.textContent = detail.score !== undefined
          ? `未命中：当前评分 ${detail.score}，未达到阈值 ${detail.minScore}`
          : "未命中：当前测试样例未触发此规则。";
      }
    } catch (error) {
      showFormError(error);
    }
  });

  // Live page trial with draft
  $("rule-trial-btn").addEventListener("click", async () => {
    errorBox.hidden = true;
    const ticket = ++draftGen;
    const btn = $("rule-trial-btn");
    btn.disabled = true;
    try {
      const rule = readDraft();
      if (!trialTabSelect.value) throw new Error("当前没有打开的 B 站页面可供试跑。");
      const snapshot = await request("GET_PAGE_SAMPLES", { tabId: trialTabSelect.value });
      if (ticket !== draftGen || !dialog.open) return;
      const current = getState();
      const proposed = trialState(current, { mode: "draft", rule });
      const diff = compareFeed(snapshot.items, current, proposed, new Set(snapshot.temporaryAllowed));
      renderTrialResults(trialOutput, diff, `草稿与当前全规则联合试跑（共 ${snapshot.items.length} 条卡片）`);
    } catch (error) {
      if (ticket === draftGen && dialog.open) {
        showFormError(error);
      }
    } finally {
      btn.disabled = false;
    }
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const submit = event.submitter || $("rule-save-btn");
    submit.disabled = true;
    errorBox.hidden = true;
    try {
      const rule = readDraft();
      const next = await request("SAVE_RULE", { rule });
      setState(next);
      dialog.close();
      showNotice(editingId ? `规则「${rule.name}」已更新。` : `已添加规则「${rule.name}」。`);
    } catch (error) {
      showFormError(error);
      if (error.code === "VERSION_MISMATCH") showErrorNotice(error);
    } finally {
      submit.disabled = false;
    }
  });

  for (const id of ["rule-close", "rule-cancel"]) {
    $(id).addEventListener("click", () => dialog.close());
  }
  dialog.addEventListener("close", () => {
    draftGen += 1;
    if (returnFocus?.isConnected) returnFocus.focus();
  });

  async function loadTrialTabs() {
    const reports = await request("GET_ACTIVITY");
    trialTabSelect.replaceChildren();
    for (const r of reports.filter(e => e.scope)) {
      const opt = element("option", `${PAGE_SCOPES[r.scope]} · 标签 ${r.tabId} (${r.seen} 条)`);
      opt.value = String(r.tabId);
      trialTabSelect.append(opt);
    }
    if (!trialTabSelect.options.length) {
      const opt = element("option", "暂无打开的 B 站页面");
      opt.value = "";
      trialTabSelect.append(opt);
    }
  }

  return {
    open(rule = null) {
      returnFocus = document.activeElement;
      draftGen += 1;
      fillForm(rule);
      dialog.showModal();
      loadTrialTabs().catch(() => {});
      $("rf-name").focus();
    },
    duplicate(rule) {
      const copy = structuredClone(rule);
      delete copy.id;
      copy.name = `${copy.name}（副本）`.slice(0, 100);
      this.open(copy);
    }
  };
}
