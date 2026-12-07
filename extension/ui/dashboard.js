import {
  PAGE_SCOPES, PROMOTION_CATEGORIES, RULE_ACTIONS, SCHEMA_VERSION, validateRule
} from "../core/model.js";
import {
  BILIBILI_ZONES, POPULAR_TAG_GROUPS, SCENARIO_PACKS,
  canonicalZoneToken, isKnownBilibiliZone
} from "../core/bilibili-zones.js";
import { compileRuleset } from "../core/compiler.js";
import { consolidateRules } from "../core/rule-operations.js";
import { terms, validateRegexList } from "../core/text.js";
import { buildCardRuleDraft } from "../core/rule-drafts.js";
import { subscribeState } from "../platform/client.js";
import { initTheme, cycleThemeMode, getThemeMode } from "./theme.js";
import { icon } from "./icons.js";
import { request, element, showNotice, showErrorNotice, bindAction, describeRule, ruleKindTag } from "./shared.js";
import { setupRuleEditor } from "./rule-editor.js";
import { setupProfiles } from "./profiles.js";
import { setupRevisions } from "./revisions.js";
import { setupPageTrial } from "./page-trial.js";

initTheme();

// Hydrate all declarative [data-icon] placeholders with crisp inline SVGs
document.querySelectorAll("[data-icon]").forEach(slot => {
  const name = slot.dataset.icon;
  const size = slot.classList.contains("setting-icon") ? 17 : slot.classList.contains("nav-icon") ? 16 : 15;
  slot.replaceChildren(icon(name, size));
});
for (const closeId of ["rule-close", "revision-close", "trial-close"]) {
  document.querySelector(`#${closeId}`)?.replaceChildren(icon("x", 16));
}

const SCOPE_ICONS = { home: "home", search: "search", related: "play", popular: "flame" };
const QA_PLACEHOLDERS = {
  keywords: "例如：AI, 鬼畜, 搬运（繁简通用，逗号分隔多项）",
  regex: "例如：/第\\d+次.*破防/iu",
  "author-uid": "输入 UID 或粘贴 space.bilibili.com/12345 链接",
  "author-pattern": "例如：切片, 搬运, /官方|精选/i",
  tag: "例如：鬼畜调教, 情感, 科技（自动匹配分区）",
  video: "输入 BV 号、av 号、live:房间号或完整视频链接"
};

const RULE_CATEGORIES = [
  { key: "all", label: "全部", icon: "layers" },
  { key: "text", label: "文本与正则", icon: "search" },
  { key: "authors", label: "UP 主", icon: "user" },
  { key: "tags", label: "标签与分区", icon: "tag" },
  { key: "samples", label: "相似标题组", icon: "dedupe" },
  { key: "contentIds", label: "内容编号", icon: "play" },
  { key: "special", label: "特殊与智能", icon: "sparkles" },
  { key: "combo", label: "组合与数值", icon: "sliders" }
];

function classifyRuleCategory(rule) {
  const keys = Object.keys(rule.match || {});
  if (keys.length === 0 || keys.length > 1) return "combo";
  const only = keys[0];
  if (only === "text") return "text";
  if (only === "authors") return "authors";
  if (only === "tags") return "tags";
  if (only === "samples") return "samples";
  if (only === "contentIds") return "contentIds";
  if (only === "categories" || only === "heuristics") return "special";
  return "combo";
}

let state = null;
let activityReports = [];
const selectedRuleIds = new Set();
let currentTab = "overview";
let activeKindFilter = "all";
let groupedView = true;
let importMode = "replace";
let zonePickerTab = "zones";
let selectedParentZone = BILIBILI_ZONES[0].name;

const $ = id => document.querySelector(`#${id}`);

const setState = next => {
  state = next;
  renderAll();
};

const editor = setupRuleEditor(() => state, setState);
const profiles = setupProfiles(() => state, setState);
const revisions = setupRevisions(() => state, setState);
const pageTrial = setupPageTrial(() => state, setState);

const TAB_META = {
  overview: ["概览与引擎", "预编译索引引擎 + 网络层元数据捕获 + 繁简词边界高精度筛选"],
  rules: ["规则库", "按类别归类管理，支持一键合并零散同类规则、批量调整与整页试跑"],
  activity: ["实时拦截", "按命中规则归类展示各标签页的拦截明细与占比，支持一键放行或停用规则"],
  settings: ["配置档与数据", "多场景配置档隔离、v2/v1 JSON 无损备份迁移与快捷热键"]
};
const TAB_ORDER = ["overview", "rules", "activity", "settings"];

function switchTab(tab) {
  currentTab = tab;
  document.querySelectorAll(".nav-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.tab === tab);
  });
  document.querySelectorAll(".tab-panel").forEach(panel => {
    panel.hidden = panel.id !== `tab-${tab}`;
  });
  const [title, sub] = TAB_META[tab] || TAB_META.overview;
  $("page-title").textContent = title;
  $("page-subtitle").textContent = sub;
  if (tab === "activity") void refreshActivity();
}

document.querySelectorAll(".nav-btn").forEach(btn => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

// Dashboard keyboard ergonomics: `/` search, `N` new rule, `1-4` tabs, `Esc` clear selection
window.addEventListener("keydown", event => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (document.querySelector("dialog[open]")) return;
  const tag = event.target?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target?.isContentEditable) {
    if (event.key === "Escape") event.target.blur();
    return;
  }
  if (event.key === "/") {
    event.preventDefault();
    if (currentTab !== "rules") switchTab("rules");
    $("rules-search").focus();
    $("rules-search").select();
  } else if (event.key.toLowerCase() === "n") {
    event.preventDefault();
    editor.open(null);
  } else if (["1", "2", "3", "4"].includes(event.key)) {
    event.preventDefault();
    switchTab(TAB_ORDER[Number(event.key) - 1]);
  } else if (event.key === "Escape" && selectedRuleIds.size) {
    selectedRuleIds.clear();
    renderRules();
  }
});

function renderThemeButton() {
  const mode = getThemeMode();
  const iconName = mode === "dark" ? "moon" : mode === "light" ? "sun" : "monitor";
  const label = mode === "system" ? "主题：跟随系统" : mode === "dark" ? "主题：深色模式" : "主题：浅色模式";
  $("theme-toggle").replaceChildren(icon(iconName, 15), element("span", label));
}
$("theme-toggle").addEventListener("click", () => {
  cycleThemeMode();
  renderThemeButton();
});
window.addEventListener("feedsieve-theme-change", renderThemeButton);
renderThemeButton();

$("btn-new-rule").addEventListener("click", () => editor.open(null));
$("btn-page-trial").addEventListener("click", () => pageTrial.open([...selectedRuleIds], "current"));

$("qa-kind").addEventListener("change", e => {
  $("qa-input").placeholder = QA_PLACEHOLDERS[e.target.value] || "输入过滤内容";
});

// Overview quick-add form
$("quick-add-form").addEventListener("submit", async event => {
  event.preventDefault();
  const kind = $("qa-kind").value;
  const raw = $("qa-input").value.trim();
  const act = $("qa-action").value;
  if (!raw) return;
  try {
    const action = act.startsWith("quota-") ? "quota" : act === "allow" ? "allow" : "block";
    const limit = act.startsWith("quota-") ? Number(act.slice(6)) : undefined;
    const expiresAt = act.startsWith("cooldown-") ? Date.now() + Number(act.slice(9)) * 86400000 : undefined;
    const match = {};
    if (kind === "keywords") match.text = { terms: terms(raw), mode: "any", fields: ["title"] };
    else if (kind === "regex") match.text = { regex: validateRegexList([raw]), mode: "any", fields: ["title"] };
    else if (kind === "author-uid") match.authors = { uids: raw };
    else if (kind === "author-pattern") match.authors = { patterns: terms(raw) };
    else if (kind === "tag") match.tags = { include: terms(raw), mode: "any" };
    else if (kind === "video") match.contentIds = raw;

    const rule = validateRule({
      action,
      ...(limit !== undefined ? { limit } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      match
    });
    const next = await request("SAVE_RULE", { rule });
    setState(next);
    $("qa-input").value = "";
    showNotice(`已快速添加规则「${rule.name}」。`);
  } catch (error) {
    showErrorNotice(error);
  }
});

// Overview global controls
$("kpi-toggle").addEventListener("change", async e => {
  try { setState(await request("PATCH_SETTINGS", { patch: { enabled: e.target.checked } })); }
  catch (err) { showErrorNotice(err); renderOverview(); }
});
$("ov-display-mode").addEventListener("change", async e => {
  try { setState(await request("PATCH_SETTINGS", { patch: { displayMode: e.target.value } })); }
  catch (err) { showErrorNotice(err); renderOverview(); }
});
$("ov-author-quota").addEventListener("change", async e => {
  try { setState(await request("PATCH_SETTINGS", { patch: { authorQuota: Number(e.target.value) || 0 } })); }
  catch (err) { showErrorNotice(err); renderOverview(); }
});
$("ov-dedupe").addEventListener("change", async e => {
  try { setState(await request("PATCH_SETTINGS", { patch: { dedupe: { enabled: e.target.checked } } })); }
  catch (err) { showErrorNotice(err); renderOverview(); }
});
$("ov-dedupe-threshold").addEventListener("input", e => {
  $("ov-dedupe-label").textContent = `${e.target.value}%`;
});
$("ov-dedupe-threshold").addEventListener("change", async e => {
  try { setState(await request("PATCH_SETTINGS", { patch: { dedupe: { threshold: Number(e.target.value) / 100 } } })); }
  catch (err) { showErrorNotice(err); renderOverview(); }
});
$("ov-net-intercept").addEventListener("change", async e => {
  try { setState(await request("PATCH_SETTINGS", { patch: { metadata: { networkIntercept: e.target.checked } } })); }
  catch (err) { showErrorNotice(err); renderOverview(); }
});
$("ov-net-prefilter").addEventListener("change", async e => {
  try { setState(await request("PATCH_SETTINGS", { patch: { metadata: { preFilterNetwork: e.target.checked } } })); }
  catch (err) { showErrorNotice(err); renderOverview(); }
});
$("ov-tag-api").addEventListener("change", async e => {
  try { setState(await request("PATCH_SETTINGS", { patch: { metadata: { enabled: e.target.checked } } })); }
  catch (err) { showErrorNotice(err); renderOverview(); }
});

function buildTile(iconName, label, active, onClick) {
  const btn = element("button", undefined, `tile-btn${active ? " active" : ""}`);
  btn.type = "button";
  btn.setAttribute("aria-pressed", String(active));
  btn.append(icon(iconName, 16), element("span", label), icon("check", 14, "tile-check"));
  bindAction(btn, onClick);
  return btn;
}

function renderOverview() {
  const s = state.settings;
  const compiled = compileRuleset(state);
  const activeProfile = state.profiles.find(p => p.id === state.activeProfileId);

  $("engine-hero").classList.toggle("paused", !s.enabled);
  $("kpi-status").textContent = s.enabled ? "过滤引擎运行中" : "过滤已暂停";
  $("hero-profile-line").textContent = `当前配置档：${activeProfile?.name || "默认"} · 规则保存在本机 · Schema v2`;
  $("kpi-toggle").checked = s.enabled;

  const ratio = compiled.activeRuleCount
    ? Math.round((compiled.indexedRuleCount / compiled.activeRuleCount) * 100)
    : 100;
  $("kpi-rules").textContent = `${compiled.activeRuleCount} / ${compiled.indexedRuleCount}`;
  $("kpi-index-ratio").textContent = `${ratio}% 命中 O(1)/倒排索引`;

  const domBlocked = activityReports.reduce((sum, r) => sum + (r.blocked || 0), 0);
  const netBlocked = activityReports.reduce((sum, r) => sum + (r.preFiltered || 0), 0);
  const harvested = activityReports.reduce((sum, r) => sum + (r.stats?.networkHarvested || 0), 0);
  const latestWithStats = [...activityReports].sort((a, b) => (b.time || 0) - (a.time || 0)).find(r => r.stats);

  $("kpi-blocked").textContent = String(domBlocked + netBlocked);
  $("kpi-prefilter").textContent = `DOM ${domBlocked} · 网络层 ${netBlocked}`;
  $("kpi-latency").textContent = latestWithStats ? `${latestWithStats.stats.elapsedMs} ms` : "—";
  $("kpi-harvested-num").textContent = String(harvested);
  $("nav-activity-count").textContent = String(domBlocked + netBlocked);

  const scopeEntries = Object.entries(PAGE_SCOPES);
  const activeScopesCount = scopeEntries.filter(([k]) => s.scopes[k]).length;
  $("ov-scope-count").textContent = `${activeScopesCount} / ${scopeEntries.length}`;
  $("overview-scopes").replaceChildren(...scopeEntries.map(([key, label]) =>
    buildTile(SCOPE_ICONS[key] || "layers", label, s.scopes[key] === true, async () => {
      setState(await request("PATCH_SETTINGS", { patch: { scopes: { [key]: !s.scopes[key] } } }));
    })
  ));

  const promoSet = new Set(s.promotionCategories);
  $("ov-promo-count").textContent = `${promoSet.size} / ${Object.keys(PROMOTION_CATEGORIES).length} 已开启`;
  $("overview-promotions").replaceChildren(...Object.entries(PROMOTION_CATEGORIES).map(([key, label]) =>
    buildTile(key, label, promoSet.has(key), async () => {
      setState(await request("SET_PROMOTION_CATEGORY", { category: key, enabled: !promoSet.has(key) }));
    })
  ));

  $("ov-display-mode").value = s.displayMode;
  $("ov-author-quota").value = String(s.authorQuota);
  $("ov-dedupe").checked = s.dedupe.enabled;
  $("ov-dedupe-slider-row").hidden = !s.dedupe.enabled;
  $("ov-dedupe-threshold").value = String(Math.round(s.dedupe.threshold * 100));
  $("ov-dedupe-label").textContent = `${Math.round(s.dedupe.threshold * 100)}%`;
  $("ov-net-intercept").checked = s.metadata.networkIntercept;
  $("ov-net-prefilter").checked = s.metadata.preFilterNetwork;
  $("ov-net-prefilter").disabled = !s.metadata.networkIntercept;
  $("ov-tag-api").checked = s.metadata.enabled;
  renderZonePicker();
}

const QUICK_ZONE_RULE_ID = "quick-zones-tags";
const ZP_HINTS = {
  zones: "点选任意 B 站大分区（自动覆盖全部子分区）或具体子分区即可一键切换屏蔽，无需手动记名称。",
  tags: "点选高频公开标签即可一键加入屏蔽；启用标签后会自动开启公开标签补全（带跨页缓存与限速保护）。",
  packs: "针对 B 站常见干扰场景打包的组合规则（含升级版多信号智能算法，不依赖标签也能精准识别长歌单）。"
};

document.querySelectorAll("#zone-picker-tabs [data-zp-tab]").forEach(btn => {
  btn.addEventListener("click", () => {
    zonePickerTab = btn.dataset.zpTab;
    document.querySelectorAll("#zone-picker-tabs [data-zp-tab]").forEach(b => {
      b.classList.toggle("active", b.dataset.zpTab === zonePickerTab);
    });
    if ($("zone-picker-hint")) $("zone-picker-hint").textContent = ZP_HINTS[zonePickerTab] || "";
    renderZonePicker();
  });
});

function getActiveBlockedTagTokens() {
  const tokens = new Set();
  const now = Date.now();
  for (const rule of state.rules) {
    if (!rule.enabled || rule.action !== "block") continue;
    if (rule.expiresAt !== undefined && rule.expiresAt <= now) continue;
    if (rule.matchMode === "all" || rule.matchMode === "score") continue;
    if (rule.exclude || rule.filters) continue;
    const include = rule.match?.tags?.include;
    if (!include?.length || rule.match.tags.mode === "all") continue;
    for (const tag of include) {
      const norm = canonicalZoneToken(tag);
      if (norm) tokens.add(norm);
    }
  }
  return tokens;
}

async function toggleQuickZoneOrTag(token, isZone = false) {
  const norm = canonicalZoneToken(token);
  const existingRule = state.rules.find(r => r.id === QUICK_ZONE_RULE_ID);
  const existingList = existingRule?.match?.tags?.include ? [...existingRule.match.tags.include] : [];
  const idx = existingList.findIndex(t => canonicalZoneToken(t) === norm);

  if (idx >= 0) {
    existingList.splice(idx, 1);
    if (existingList.length === 0) {
      setState(await request("DELETE_RULE", { id: QUICK_ZONE_RULE_ID }));
    } else {
      const updated = validateRule({
        ...existingRule,
        enabled: true,
        match: { tags: { include: existingList, mode: "any" } }
      });
      setState(await request("SAVE_RULE", { rule: updated }));
    }
    showNotice(`已取消屏蔽「${token}」。`);
    return;
  }

  // If already blocked by another custom rule, navigate to rules tab with search
  const activeTokens = getActiveBlockedTagTokens();
  if (activeTokens.has(norm)) {
    showNotice(`「${token}」已在其他自定义规则中生效，请在「规则库」中调整。`);
    return;
  }

  existingList.push(token);
  const nextRule = validateRule({
    id: QUICK_ZONE_RULE_ID,
    name: existingRule?.name || "B 站分区 / 标签快捷屏蔽",
    enabled: true,
    action: "block",
    matchMode: "any",
    match: { tags: { include: existingList, mode: "any" } }
  });
  let nextState = await request("SAVE_RULE", { rule: nextRule });

  // Automatically enable public tag API when user clicks a non-zone tag (or if desired)
  let autoEnabledTagApi = false;
  if (!isZone && !isKnownBilibiliZone(token) && !nextState.settings.metadata?.enabled) {
    nextState = await request("PATCH_SETTINGS", {
      patch: { metadata: { ...nextState.settings.metadata, enabled: true } }
    });
    autoEnabledTagApi = true;
  }

  setState(nextState);
  showNotice(
    autoEnabledTagApi
      ? `已屏蔽标签「${token}」，并自动开启公开标签 API 补全。`
      : isZone
        ? `已一键屏蔽 B 站分区「${token}」。`
        : `已一键屏蔽标签「${token}」。`
  );
}

function renderZonePicker() {
  const body = $("zone-picker-body");
  if (!body || !state) return;

  const blockedTokens = getActiveBlockedTagTokens();

  if (zonePickerTab === "zones") {
    const strip = element("div", undefined, "zone-parent-strip");
    for (const zone of BILIBILI_ZONES) {
      const parentNorm = canonicalZoneToken(zone.name);
      const wholeBlocked = blockedTokens.has(parentNorm);
      const subBlockedCount = zone.subs.filter(s => blockedTokens.has(canonicalZoneToken(s.name))).length;
      const hasAny = wholeBlocked || subBlockedCount > 0;
      const btn = element(
        "button",
        undefined,
        `zone-parent-btn${selectedParentZone === zone.name ? " selected" : ""}${hasAny ? " has-blocked" : ""}`
      );
      btn.type = "button";
      if (hasAny) btn.append(element("span", undefined, "zone-parent-dot"));
      const countText = wholeBlocked ? "全区" : subBlockedCount > 0 ? `${subBlockedCount}` : "";
      btn.append(element("span", countText ? `${zone.name} · ${countText}` : zone.name));
      btn.addEventListener("click", () => {
        selectedParentZone = zone.name;
        renderZonePicker();
      });
      strip.append(btn);
    }

    const activeZone = BILIBILI_ZONES.find(z => z.name === selectedParentZone) || BILIBILI_ZONES[0];
    const parentNorm = canonicalZoneToken(activeZone.name);
    const wholeBlocked = blockedTokens.has(parentNorm);

    const detail = element("div", undefined, "zone-detail-card");
    const head = element("div", undefined, "zone-detail-head");
    const titleWrap = element("div");
    titleWrap.append(
      element("strong", `${activeZone.name}区（${activeZone.subs.length} 个子分区）`),
      element("span", wholeBlocked ? " · 已整区屏蔽" : " · 点击下方分区切换", "muted small")
    );
    const wholeBtn = element(
      "button",
      wholeBlocked ? `✓ 已屏蔽整个「${activeZone.name}」大分区（点击取消）` : `一键屏蔽整个「${activeZone.name}」大分区`,
      wholeBlocked ? "danger small" : "primary small"
    );
    wholeBtn.type = "button";
    bindAction(wholeBtn, () => toggleQuickZoneOrTag(activeZone.name, true));
    head.append(titleWrap, wholeBtn);

    const chips = element("div", undefined, "zone-chip-grid");
    for (const sub of activeZone.subs) {
      const subNorm = canonicalZoneToken(sub.name);
      const subBlocked = blockedTokens.has(subNorm);
      const chipClass = subBlocked ? "zone-chip blocked" : wholeBlocked ? "zone-chip covered" : "zone-chip";
      const prefix = subBlocked ? "✓ " : wholeBlocked ? "已含 · " : "+ ";
      const chip = element("button", `${prefix}${sub.name}`, chipClass);
      chip.type = "button";
      chip.title = wholeBlocked && !subBlocked
        ? `已被「${activeZone.name}」大分区覆盖`
        : `点击${subBlocked ? "取消屏蔽" : "屏蔽"}子分区「${sub.name}」`;
      bindAction(chip, () => toggleQuickZoneOrTag(sub.name, true));
      chips.append(chip);
    }

    detail.append(head, chips);
    body.replaceChildren(strip, detail);
    return;
  }

  if (zonePickerTab === "tags") {
    const stack = element("div", undefined, "tag-group-stack");
    for (const grp of POPULAR_TAG_GROUPS) {
      const row = element("div", undefined, "tag-group-row");
      row.append(element("span", grp.group, "tag-group-title"));
      const chips = element("div", undefined, "zone-chip-grid");
      for (const tag of grp.tags) {
        const isBlocked = blockedTokens.has(canonicalZoneToken(tag));
        const chip = element("button", `${isBlocked ? "✓ " : "+ "}#${tag}`, `zone-chip${isBlocked ? " blocked" : ""}`);
        chip.type = "button";
        bindAction(chip, () => toggleQuickZoneOrTag(tag, false));
        chips.append(chip);
      }
      row.append(chips);
      stack.append(row);
    }
    body.replaceChildren(stack);
    return;
  }

  // Scenario Preset Packs
  const grid = element("div", undefined, "pack-grid");
  for (const pack of SCENARIO_PACKS) {
    const existing = state.rules.find(r => r.id === pack.id);
    const active = Boolean(existing?.enabled);
    const card = element("div", undefined, `pack-card${active ? " installed" : ""}`);
    const top = element("div");
    top.append(element("strong", pack.name), element("p", pack.desc));
    const foot = element("div", undefined, "row between");
    foot.append(element("span", active ? "运行中" : existing ? "已停用" : "未添加", `pill${active ? "" : " neutral"}`));
    const btn = element("button", active ? "停用" : existing ? "重新启用" : "一键启用", active ? "small" : "primary small");
    btn.type = "button";
    bindAction(btn, async () => {
      if (existing) {
        const op = active ? "disable" : "enable";
        const res = await request("BULK_RULES", { ids: [pack.id], operation: op });
        setState(res.state);
        showNotice(active ? `已停用场景包「${pack.name}」。` : `已启用场景包「${pack.name}」。`);
      } else {
        const rule = validateRule({ id: pack.id, ...pack.rule });
        const next = await request("SAVE_RULE", { rule });
        setState(next);
        showNotice(`已一键启用「${pack.name}」。`);
      }
    });
    foot.append(btn);
    card.append(top, foot);
    grid.append(card);
  }
  body.replaceChildren(grid);
}

// Rules list, category chips, grouped view & consolidation
function filteredRules(ignoreKind = false) {
  const q = $("rules-search").value.trim().toLowerCase();
  const act = $("rules-filter-action").value;
  const st = $("rules-filter-status").value;
  const sort = $("rules-sort").value;
  const now = Date.now();

  let list = state.rules.filter(rule => {
    if (!ignoreKind && activeKindFilter !== "all" && classifyRuleCategory(rule) !== activeKindFilter) return false;
    if (act !== "all" && rule.action !== act) return false;
    const expired = rule.expiresAt !== undefined && rule.expiresAt <= now;
    if (st === "active" && (!rule.enabled || expired)) return false;
    if (st === "disabled" && rule.enabled) return false;
    if (st === "expired" && !expired) return false;
    if (q) {
      const hay = `${rule.name} ${describeRule(rule, now)} ${ruleKindTag(rule)}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (sort === "priority") list = [...list].sort((a, b) => (b.priority || 0) - (a.priority || 0));
  else if (sort === "name") list = [...list].sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  return list;
}

function syncBulkBar() {
  const validIds = new Set(state.rules.map(r => r.id));
  for (const id of [...selectedRuleIds]) {
    if (!validIds.has(id)) selectedRuleIds.delete(id);
  }
  const bar = $("bulk-bar");
  bar.hidden = selectedRuleIds.size === 0;
  $("bulk-count").textContent = `已选 ${selectedRuleIds.size} 条`;
}

function buildRuleCard(rule, now) {
  const expired = rule.expiresAt !== undefined && rule.expiresAt <= now;
  const isActive = rule.enabled && !expired;
  const card = element("article", undefined, `rule-item action-${rule.action}${isActive ? "" : " muted-card"}`);

  const left = element("div", undefined, "rule-left");
  const cb = element("input", undefined, "rule-check");
  cb.type = "checkbox";
  cb.checked = selectedRuleIds.has(rule.id);
  cb.setAttribute("aria-label", `选择规则 ${rule.name}`);
  cb.addEventListener("change", () => {
    if (cb.checked) selectedRuleIds.add(rule.id);
    else selectedRuleIds.delete(rule.id);
    syncBulkBar();
  });

  const info = element("div", undefined, "rule-info");
  const head = element("div", undefined, "row");
  head.append(
    element("strong", rule.name),
    element("span", RULE_ACTIONS[rule.action], `pill ${rule.action}`),
    element("span", ruleKindTag(rule), "pill neutral")
  );
  if (expired) head.append(element("span", "已到期", "pill neutral"));

  info.append(head, element("p", describeRule(rule, now), "muted small"));
  left.append(cb, info);

  const actions = element("div", undefined, "rule-actions");

  const toggleWrap = element("label", undefined, "toggle");
  toggleWrap.title = rule.enabled ? "点击停用此规则" : "点击启用此规则";
  const toggleInput = element("input");
  toggleInput.type = "checkbox";
  toggleInput.checked = rule.enabled;
  toggleInput.setAttribute("aria-label", `${rule.enabled ? "停用" : "启用"}规则 ${rule.name}`);
  toggleInput.addEventListener("change", async () => {
    try {
      const res = await request("BULK_RULES", { ids: [rule.id], operation: toggleInput.checked ? "enable" : "disable" });
      setState(res.state);
    } catch (err) { showErrorNotice(err); renderRules(); }
  });
  toggleWrap.append(toggleInput, element("span", undefined, "toggle-track"));

  const editBtn = element("button", undefined, "icon-btn subtle-icon");
  editBtn.type = "button";
  editBtn.title = "编辑规则";
  editBtn.setAttribute("aria-label", "编辑规则");
  editBtn.append(icon("edit", 15));
  editBtn.addEventListener("click", () => editor.open(rule));

  const dupBtn = element("button", undefined, "icon-btn subtle-icon");
  dupBtn.type = "button";
  dupBtn.title = "复制规则";
  dupBtn.setAttribute("aria-label", "复制规则");
  dupBtn.append(icon("copy", 15));
  dupBtn.addEventListener("click", () => editor.duplicate(rule));

  const delBtn = element("button", undefined, "icon-btn danger-ghost");
  delBtn.type = "button";
  delBtn.title = "删除规则";
  delBtn.setAttribute("aria-label", "删除规则");
  delBtn.append(icon("trash", 15));
  bindAction(delBtn, async () => {
    const res = await request("BULK_RULES", { ids: [rule.id], operation: "delete" });
    setState(res.state);
    showNotice(`已删除规则「${rule.name}」。`, false, async () => {
      const undone = await request("RESTORE_RULES", { entries: res.removed });
      setState(undone.state);
      showNotice(`已恢复 ${undone.restored} 条规则。`);
    });
  });

  actions.append(toggleWrap, editBtn, dupBtn, delBtn);
  card.append(left, actions);
  return card;
}

function renderKindChips() {
  const baseList = filteredRules(true);
  const counts = new Map();
  for (const r of baseList) {
    const k = classifyRuleCategory(r);
    counts.set(k, (counts.get(k) || 0) + 1);
  }

  $("rules-kind-chips").replaceChildren(...RULE_CATEGORIES.map(cat => {
    const count = cat.key === "all" ? baseList.length : (counts.get(cat.key) || 0);
    if (cat.key !== "all" && count === 0 && activeKindFilter !== cat.key) return null;
    const btn = element("button", undefined, `cat-chip${activeKindFilter === cat.key ? " active" : ""}`);
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", String(activeKindFilter === cat.key));
    btn.append(icon(cat.icon, 14), element("span", cat.label), element("span", String(count), "cat-chip-count"));
    btn.addEventListener("click", () => {
      activeKindFilter = cat.key;
      renderRules();
    });
    return btn;
  }).filter(Boolean));
}

function renderRules() {
  const now = Date.now();
  renderKindChips();
  const list = filteredRules(false);
  const expiredCount = state.rules.filter(r => r.expiresAt !== undefined && r.expiresAt <= now).length;
  $("nav-rules-count").textContent = String(state.rules.length);
  $("rules-summary").textContent = `显示 ${list.length} / 共 ${state.rules.length} 条规则`;

  const cleanBtn = $("btn-clean-expired");
  cleanBtn.hidden = expiredCount === 0;
  cleanBtn.textContent = `清理 ${expiredCount} 条已到期规则`;

  // Preview consolidation savings dynamically!
  const preview = consolidateRules(state);
  const consolidateBtn = $("btn-consolidate");
  const netSaved = preview.removedCount - preview.createdCount;
  consolidateBtn.hidden = netSaved <= 0;
  if (netSaved > 0) {
    consolidateBtn.replaceChildren(
      icon("sparkles", 14),
      element("span", `整理合并同类（可精简 ${netSaved} 条）`)
    );
  }

  const groupBtn = $("btn-toggle-group");
  groupBtn.textContent = groupedView ? "分组视图：开" : "分组视图：关";
  groupBtn.setAttribute("aria-pressed", String(groupedView));

  syncBulkBar();

  const container = $("rules-list");
  if (!list.length) {
    const empty = element("div", undefined, "empty-state");
    const ico = element("span", undefined, "empty-state-icon");
    ico.append(icon("rules", 22));
    const cta = element("button", undefined, "primary");
    cta.type = "button";
    cta.append(icon("plus", 15), element("span", "新建第一条规则"));
    cta.addEventListener("click", () => editor.open(null));
    empty.append(
      ico,
      element("strong", state.rules.length ? "没有匹配的规则" : "规则库为空"),
      element("p", state.rules.length ? "尝试清空搜索词或切换上方分类标签。" : "创建关键词、正则、UP 主或相似度规则，打造清爽的 B 站信息流。", "muted small"),
      ...(!state.rules.length ? [cta] : [])
    );
    container.replaceChildren(empty);
    return;
  }

  // Grouped collapsible view when viewing "all" (or when > 1 category exists)
  const useGroups = groupedView && activeKindFilter === "all";
  if (!useGroups) {
    container.replaceChildren(...list.map(r => buildRuleCard(r, now)));
    return;
  }

  const buckets = new Map();
  for (const r of list) {
    const k = classifyRuleCategory(r);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(r);
  }

  const sections = [];
  for (const cat of RULE_CATEGORIES) {
    if (cat.key === "all") continue;
    const groupRules = buckets.get(cat.key);
    if (!groupRules?.length) continue;

    const details = element("details", undefined, "rule-group");
    details.open = true;

    const activeCount = groupRules.filter(r => r.enabled && !(r.expiresAt !== undefined && r.expiresAt <= now)).length;
    const summary = element("summary", undefined, "rule-group-head");
    const titleSpan = element("span", undefined, "rule-group-title");
    titleSpan.append(
      icon(cat.icon, 15),
      element("span", cat.label),
      element("span", `${activeCount}/${groupRules.length} 生效`, "pill neutral")
    );

    const groupOps = element("div", undefined, "row");
    const selAllBtn = element("button", "全选本组", "small-btn ghost");
    selAllBtn.type = "button";
    selAllBtn.addEventListener("click", e => {
      e.preventDefault();
      e.stopPropagation();
      const allSelected = groupRules.every(r => selectedRuleIds.has(r.id));
      for (const r of groupRules) {
        if (allSelected) selectedRuleIds.delete(r.id);
        else selectedRuleIds.add(r.id);
      }
      renderRules();
    });

    const toggleGroupBtn = element("button", activeCount > 0 ? "停用本组" : "启用本组", "small-btn ghost");
    toggleGroupBtn.type = "button";
    toggleGroupBtn.addEventListener("click", async e => {
      e.preventDefault();
      e.stopPropagation();
      try {
        const op = activeCount > 0 ? "disable" : "enable";
        const res = await request("BULK_RULES", { ids: groupRules.map(r => r.id), operation: op });
        setState(res.state);
        showNotice(`已${op === "enable" ? "启用" : "停用"}「${cat.label}」分组的 ${res.affected} 条规则。`);
      } catch (err) { showErrorNotice(err); }
    });

    groupOps.append(selAllBtn, toggleGroupBtn);
    summary.append(titleSpan, groupOps);

    const body = element("div", undefined, "rule-group-body");
    body.append(...groupRules.map(r => buildRuleCard(r, now)));
    details.append(summary, body);
    sections.push(details);
  }

  container.replaceChildren(...sections);
}

for (const id of ["rules-search", "rules-filter-action", "rules-filter-status", "rules-sort"]) {
  $(id).addEventListener(id === "rules-search" ? "input" : "change", renderRules);
}

$("btn-toggle-group").addEventListener("click", () => {
  groupedView = !groupedView;
  renderRules();
});

bindAction($("btn-consolidate"), async () => {
  const res = await request("CONSOLIDATE_RULES");
  if (!res.removedCount) {
    showNotice("当前没有可合并的同类零散规则。");
    return;
  }
  setState(res.state);
  const saved = res.removedCount - res.createdCount;
  showNotice(
    `已将 ${res.removedCount} 条零散规则安全合并为 ${res.createdCount} 条合集规则（精简 ${saved} 条）。`,
    false,
    res.snapshot ? async () => {
      const restored = await request("IMPORT_STATE", { state: res.snapshot });
      setState(restored);
      showNotice("已撤销同类合并，恢复原有规则列表。");
    } : undefined
  );
});

$("bulk-select-all").addEventListener("click", () => {
  for (const r of filteredRules(false)) selectedRuleIds.add(r.id);
  renderRules();
});
$("bulk-clear").addEventListener("click", () => {
  selectedRuleIds.clear();
  renderRules();
});
bindAction($("bulk-enable"), async () => {
  const res = await request("BULK_RULES", { ids: [...selectedRuleIds], operation: "enable" });
  setState(res.state);
  showNotice(`已启用 ${res.affected} 条规则。`);
});
bindAction($("bulk-disable"), async () => {
  const res = await request("BULK_RULES", { ids: [...selectedRuleIds], operation: "disable" });
  setState(res.state);
  showNotice(`已停用 ${res.affected} 条规则。`);
});
$("bulk-revise").addEventListener("click", () => revisions.open([...selectedRuleIds]));
$("bulk-trial").addEventListener("click", () => pageTrial.open([...selectedRuleIds], "disable"));
$("bulk-export").addEventListener("click", () => {
  const chosen = state.rules.filter(r => selectedRuleIds.has(r.id));
  if (!chosen.length) return;
  const payload = {
    schemaVersion: SCHEMA_VERSION,
    settings: state.settings,
    rules: chosen
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `feedsieve-selected-${chosen.length}rules.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showNotice(`已导出所选 ${chosen.length} 条规则，可直接通过「导入合并规则」分享复用。`);
});
bindAction($("bulk-delete"), async () => {
  if (!confirm(`确定删除所选 ${selectedRuleIds.size} 条规则？删除后可立即撤销。`)) return;
  const res = await request("BULK_RULES", { ids: [...selectedRuleIds], operation: "delete" });
  selectedRuleIds.clear();
  setState(res.state);
  showNotice(`已删除 ${res.affected} 条规则。`, false, async () => {
    const undone = await request("RESTORE_RULES", { entries: res.removed });
    setState(undone.state);
    showNotice(`已恢复 ${undone.restored} 条规则。`);
  });
});
bindAction($("btn-clean-expired"), async () => {
  const res = await request("CLEAN_EXPIRED_RULES");
  setState(res.state);
  showNotice(`已清理 ${res.affected} 条到期规则。`, false, res.removed.length ? async () => {
    const undone = await request("RESTORE_RULES", { entries: res.removed });
    setState(undone.state);
  } : undefined);
});

// Activity tab — grouped by matched rule with proportional bar & 1-click rule disable!
async function refreshActivity() {
  try {
    activityReports = await request("GET_ACTIVITY");
    renderOverview();
    renderActivity();
  } catch (err) {
    showErrorNotice(err);
  }
}

function renderActivity() {
  const box = $("activity-list");
  if (!activityReports.length) {
    const empty = element("div", undefined, "empty-state");
    const ico = element("span", undefined, "empty-state-icon");
    ico.append(icon("activity", 22));
    empty.append(
      ico,
      element("strong", "暂无活跃的 B 站标签页"),
      element("p", "打开或刷新任意 B 站首页、搜索页、热门或视频页，实时拦截与耗时数据将自动同步到这里。", "muted small")
    );
    box.replaceChildren(empty);
    return;
  }

  box.replaceChildren(...activityReports.map(report => {
    const panel = element("article", undefined, "panel");
    const total = (report.blocked || 0) + (report.preFiltered || 0);
    const head = element("div", undefined, "panel-head");
    const titleWrap = element("div", undefined, "panel-head-title");
    titleWrap.append(icon(SCOPE_ICONS[report.scope] || "globe", 17), element("h2", `B 站${PAGE_SCOPES[report.scope] || "页面"} · 标签 #${report.tabId}`));
    const badges = element("div", undefined, "row");
    badges.append(
      element("span", `已拦截 ${total}`, total ? "pill block" : "pill neutral"),
      element("span", `扫描 ${report.seen || 0} 条`, "pill neutral")
    );
    if (report.stats) badges.append(element("span", `${report.stats.elapsedMs} ms`, "pill"));
    head.append(titleWrap, badges);
    panel.append(head);

    if (!report.records?.length) {
      panel.append(element("p", "本页暂无拦截项。", "muted small"));
      return panel;
    }

    // Group records by ruleId for clear visual summary
    const groups = new Map();
    for (const rec of report.records) {
      const id = rec.ruleId || "unknown";
      let g = groups.get(id);
      if (!g) {
        g = { ruleId: id, ruleName: rec.ruleName || "匹配规则", items: [] };
        groups.set(id, g);
      }
      g.items.push(rec);
    }
    const sorted = [...groups.values()].sort((a, b) => b.items.length - a.items.length);
    const denom = report.records.length || 1;

    const stack = element("div", undefined, "stack");
    for (const [idx, grp] of sorted.entries()) {
      const details = element("details", undefined, "activity-group");
      if (idx === 0) details.open = true;

      const pct = Math.round((grp.items.length / denom) * 100);
      const summary = element("summary");
      const topRow = element("div", undefined, "row between");
      const titleRow = element("div", undefined, "row");
      titleRow.append(
        element("strong", grp.ruleName),
        element("span", `${grp.items.length} 条 · ${pct}%`, "pill block")
      );

      const userRule = state.rules.find(r => r.id === grp.ruleId);
      if (userRule && userRule.enabled) {
        const disableBtn = element("button", "停用此规则", "small-btn ghost");
        disableBtn.type = "button";
        disableBtn.addEventListener("click", async e => {
          e.preventDefault();
          e.stopPropagation();
          try {
            const res = await request("BULK_RULES", { ids: [userRule.id], operation: "disable" });
            setState(res.state);
            showNotice(`已停用规则「${userRule.name}」。`, false, async () => {
              const re = await request("BULK_RULES", { ids: [userRule.id], operation: "enable" });
              setState(re.state);
            });
          } catch (err) { showErrorNotice(err); }
        });
        topRow.append(titleRow, disableBtn);
      } else {
        topRow.append(titleRow);
      }

      const track = element("div", undefined, "activity-bar-track");
      const fill = element("div", undefined, "activity-bar-fill");
      fill.style.width = `${Math.max(4, pct)}%`;
      track.append(fill);
      summary.append(topRow, track);

      const body = element("div", undefined, "activity-group-body");
      for (const rec of grp.items.slice(0, 30)) {
        const row = element("div", undefined, "rule-item action-block");
        const info = element("div", undefined, "rule-info");
        info.append(
          element("strong", rec.title || rec.videoId),
          element("p", `${rec.authorName ? `UP：${rec.authorName} · ` : ""}${rec.reason}`, "muted small")
        );
        const btns = element("div", undefined, "row");
        if (rec.videoId) {
          const allowVid = element("button", "放行此内容", "small-btn");
          allowVid.type = "button";
          bindAction(allowVid, async () => {
            const rule = buildCardRuleDraft("video", rec, { action: "allow" });
            setState(await request("SAVE_RULE", { rule }));
            showNotice("已添加内容放行规则。");
          });
          btns.append(allowVid);
        }
        if (rec.authorId || rec.authorName) {
          const allowUp = element("button", "放行 UP 主", "small-btn");
          allowUp.type = "button";
          bindAction(allowUp, async () => {
            const rule = buildCardRuleDraft("author", rec, { action: "allow" });
            setState(await request("SAVE_RULE", { rule }));
            showNotice(`已放行 UP 主「${rec.authorName || rec.authorId}」。`);
          });
          btns.append(allowUp);
        }
        row.append(info, btns);
        body.append(row);
      }
      details.append(summary, body);
      stack.append(details);
    }

    panel.append(stack);
    return panel;
  }));
}

bindAction($("btn-refresh-activity"), refreshActivity);

// Export / Import / Merge / Reset
$("btn-export").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `feedsieve-v2-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

$("btn-import-replace").addEventListener("click", () => {
  importMode = "replace";
  $("file-import").click();
});
$("btn-import-merge").addEventListener("click", () => {
  importMode = "merge";
  $("file-import").click();
});
$("file-import").addEventListener("change", async event => {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const wasV1 = parsed?.schemaVersion === 1;
    if (importMode === "merge") {
      const res = await request("MERGE_STATE", { state: parsed });
      setState(res.state);
      showNotice(`${wasV1 ? "已自动迁移 v1 备份并" : ""}合并完成：新增 ${res.added} 条，跳过重复 ${res.skipped} 条。`);
    } else {
      if (!confirm("导入将覆盖当前所有规则和配置档，确认继续？")) return;
      const next = await request("IMPORT_STATE", { state: parsed });
      setState(next);
      showNotice(wasV1 ? "已自动无损迁移 v1 备份并覆盖配置。" : "配置已导入。");
    }
  } catch (err) {
    showErrorNotice(err);
  }
});

bindAction($("btn-reset"), async () => {
  if (!confirm("恢复默认配置将清空所有自定义规则和配置档，确认继续？")) return;
  setState(await request("RESET_STATE"));
  showNotice("已恢复默认配置。");
});

function renderAll() {
  if (!state) return;
  profiles.render();
  revisions.render();
  pageTrial.stateChanged();
  renderOverview();
  renderRules();
}

subscribeState(setState, showErrorNotice);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session") void refreshActivity();
});

state = await request("GET_STATE");
await refreshActivity();
renderAll();
