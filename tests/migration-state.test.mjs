import assert from "node:assert/strict";
import { SCHEMA_VERSION, defaultState, validateState } from "../extension/core/model.js";
import { migrateV1State } from "../extension/core/migrate.js";
import { applyCommand } from "../extension/core/commands.js";
import { createStateStore } from "../extension/platform/state-store.js";
import { evaluateFeed } from "../extension/core/engine.js";

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

await test("完整 v1 (0.12.1) 状态无损迁移到 v2 并保留全部规则语义与配置档", () => {
  const v1State = {
    schemaVersion: 1,
    activeProfileId: "study",
    settings: {
      enabled: true,
      displayMode: "placeholder",
      scopes: { home: true, search: true, related: false, popular: true },
      dedupe: true,
      duplicateThreshold: 0.91,
      metadataAssistance: true,
      promotionCategories: ["bangumi", "live"],
      authorQuota: 2
    },
    rules: [
      { id: "r-kw", name: "关键词", type: "keywords", action: "block", enabled: true, site: "bilibili", keywords: ["八卦", "热搜"], exclude: ["科普"], match: "any" },
      { id: "r-up", name: "屏蔽UP", type: "author", action: "block", enabled: true, site: "bilibili", authorId: "12345", authorName: "营销号" },
      { id: "r-vid", name: "放行视频", type: "video", action: "allow", enabled: true, site: "bilibili", videoId: "BV1xx411c7mD" },
      { id: "r-sim", name: "相似标题", type: "similar", action: "block", enabled: true, site: "bilibili", sampleTitle: "十首必听的怀旧经典华语老歌", threshold: 0.75 },
      { id: "r-grp", name: "内容组", type: "content-group", action: "quota", limit: 2, enabled: true, site: "bilibili", samples: ["一口气看完三体原著全集解析"], keywords: ["三体"], exclude: ["官方"], threshold: 0.74 },
      { id: "r-top", name: "主题", type: "topic", action: "block", enabled: true, site: "bilibili", keywords: ["AI"], keywordMatch: "any", tags: ["科技"], tagMatch: "any", samples: [], evidenceMatch: "all", exclude: ["开源"], excludeTags: ["教程"], negativeSamples: [], threshold: 0.72, conditions: { minDuration: 300, scopes: ["home"] } },
      { id: "r-cat", name: "放行番剧", type: "promotion-category", action: "allow", enabled: false, site: "bilibili", categories: ["bangumi"] },
      { id: "r-mus", name: "歌单", type: "music-compilation", action: "block", enabled: true, site: "bilibili" }
    ],
    profiles: [
      {
        id: "default",
        name: "默认",
        settings: { enabled: true, displayMode: "collapse", scopes: { home: true, search: false, related: false, popular: false }, dedupe: true, duplicateThreshold: 0.9, metadataAssistance: false, promotionCategories: ["bangumi"], authorQuota: 0 },
        ruleEnabled: { "r-kw": true, "r-up": false, "r-vid": true, "r-sim": true, "r-grp": true, "r-top": true, "r-cat": true, "r-mus": true }
      },
      {
        id: "study",
        name: "学习",
        settings: { enabled: true, displayMode: "placeholder", scopes: { home: true, search: true, related: false, popular: true }, dedupe: true, duplicateThreshold: 0.91, metadataAssistance: true, promotionCategories: ["bangumi", "live"], authorQuota: 2 },
        ruleEnabled: { "r-kw": true, "r-up": true, "r-vid": true, "r-sim": true, "r-grp": true, "r-top": true, "r-cat": false, "r-mus": true }
      }
    ]
  };

  const v2 = validateState(v1State);
  assert.equal(v2.schemaVersion, SCHEMA_VERSION);
  assert.equal(v2.activeProfileId, "study");
  assert.equal(v2.profiles.length, 2);
  assert.equal(v2.rules.length, 8);
  assert.equal(v2.settings.dedupe.threshold, 0.91);
  assert.equal(v2.settings.metadata.enabled, true);

  const topicRule = v2.rules.find(r => r.id === "r-top");
  assert.equal(topicRule.matchMode, "all");
  assert.deepEqual(topicRule.filters.duration, { min: 300 });
  assert.deepEqual(topicRule.filters.scopes, ["home"]);
  assert.deepEqual(topicRule.exclude.tags, ["教程"]);

  // Verify migrated rules execute accurately!
  const res = evaluateFeed([
    { key: "1", site: "bilibili", scope: "home", videoId: "BV1xx411c7mD", title: "八卦热搜", authorId: "12345" },
    { key: "2", site: "bilibili", scope: "home", videoId: "BV2xx411c7mD", title: "最新AI评测", tags: ["科技"], tagsReady: true, duration: 400 }
  ], v2);
  assert.equal(res[0].action, "allow");
  assert.equal(res[1].action, "block");
  assert.equal(res[1].ruleId, "r-top");
});

await test("命令层：保存/撤销、批量启停/删除恢复、合并去重与配置档切换", () => {
  let state = defaultState();

  // Save with undo
  const saved = applyCommand(state, {
    type: "SAVE_RULE_WITH_UNDO",
    rule: { name: "测试规则", action: "block", match: { text: { terms: ["标题党"] } } }
  });
  state = saved.state;
  assert.equal(state.rules.length, 3);

  const undone = applyCommand(state, { type: "UNDO_SAVED_RULE", entry: saved.entry });
  assert.equal(undone.restored, 1);
  assert.equal(undone.state.rules.length, 2);

  // Merge deduplication (ignores keyword order & case/traditional differences)
  const s1 = applyCommand(defaultState(), {
    type: "SAVE_RULE",
    rule: { id: "a", name: "R1", action: "block", match: { text: { terms: ["游戏", "测评"] } } }
  }).state;
  const s2 = applyCommand(defaultState(), {
    type: "SAVE_RULE",
    rule: { id: "b", name: "R2", action: "block", match: { text: { terms: ["測評", "遊戲"] } } }
  }).state;
  const merged = applyCommand(s1, { type: "MERGE_STATE", state: s2 });
  assert.equal(merged.added, 0);
  assert.ok(merged.skipped >= 1);

  // Profiles isolate rule enabled flags
  const withP2 = applyCommand(s1, { type: "PROFILE", operation: "create", name: "专注" }).state;
  assert.equal(withP2.profiles.length, 2);
  const disabledInP2 = applyCommand(withP2, { type: "BULK_RULES", ids: ["a"], operation: "disable" }).state;
  assert.equal(disabledInP2.rules.find(r => r.id === "a").enabled, false);
  const backToDefault = applyCommand(disabledInP2, { type: "PROFILE", operation: "switch", id: "default" }).state;
  assert.equal(backToDefault.rules.find(r => r.id === "a").enabled, true);
});

await test("StateStore 并发串行化与自动落盘 v1->v2 迁移", async () => {
  let backing = {
    state: {
      schemaVersion: 1,
      settings: { enabled: true },
      rules: [{ id: "legacy-1", name: "旧词", type: "keywords", action: "block", enabled: true, site: "bilibili", keywords: ["营销"] }]
    }
  };
  const fakeStorage = {
    async get(key) { return { [key]: backing[key] ? structuredClone(backing[key]) : undefined }; },
    async set(patch) { Object.assign(backing, structuredClone(patch)); }
  };

  const store = createStateStore(fakeStorage);
  const initial = await store.read();
  assert.equal(initial.schemaVersion, 2);
  assert.equal(backing.state.schemaVersion, 2); // persisted migrated state

  // Concurrent writes execute serially without losing either write
  await Promise.all([
    store.execute({ type: "SAVE_RULE", rule: { id: "c1", name: "C1", match: { text: { terms: ["一"] } } } }),
    store.execute({ type: "SAVE_RULE", rule: { id: "c2", name: "C2", match: { text: { terms: ["二"] } } } })
  ]);
  const finalState = await store.read();
  assert.ok(finalState.rules.some(r => r.id === "c1"));
  assert.ok(finalState.rules.some(r => r.id === "c2"));
});

await test("CONSOLIDATE_RULES 安全合并同类零散规则且不破坏配置档/排除/冷却并支持撤销", () => {
  let state = defaultState();
  state = applyCommand(state, { type: "SAVE_RULE", rule: { id: "u1", name: "UP1", action: "block", match: { authors: { uids: ["101"] } } } }).state;
  state = applyCommand(state, { type: "SAVE_RULE", rule: { id: "u2", name: "UP2", action: "block", match: { authors: { uids: ["102"] } } } }).state;
  state = applyCommand(state, { type: "SAVE_RULE", rule: { id: "u3", name: "UP3", action: "block", match: { authors: { uids: ["103"] } } } }).state;
  state = applyCommand(state, { type: "SAVE_RULE", rule: { id: "k1", name: "K1", action: "block", match: { text: { terms: ["标题党"] } } } }).state;
  state = applyCommand(state, { type: "SAVE_RULE", rule: { id: "k2", name: "K2", action: "block", match: { text: { terms: ["震惊"] } } } }).state;
  // Rule with exclude must NOT be merged with simple keyword rules
  state = applyCommand(state, { type: "SAVE_RULE", rule: { id: "k-ex", name: "带排除", action: "block", match: { text: { terms: ["AI"] } }, exclude: { terms: ["教程"] } } }).state;

  const beforeCount = state.rules.length;
  const res = applyCommand(state, { type: "CONSOLIDATE_RULES" });
  assert.equal(res.mergedGroups, 2); // UID group (3->1) + keyword group (2->1)
  assert.equal(res.removedCount, 5);
  assert.equal(res.createdCount, 2);
  assert.equal(res.state.rules.length, beforeCount - 3);
  // Complex rule preserved untouched
  assert.ok(res.state.rules.some(r => r.id === "k-ex"));

  // Consolidated rules still match accurately
  const evalRes = evaluateFeed([
    { key: "1", site: "bilibili", scope: "home", videoId: "BV1aaaaaaaaa", title: "日常", authorId: "102" },
    { key: "2", site: "bilibili", scope: "home", videoId: "BV2aaaaaaaaa", title: "震惊全网", authorId: "999" }
  ], res.state);
  assert.equal(evalRes[0].action, "block");
  assert.equal(evalRes[1].action, "block");

  // Snapshot undo restores exact original ruleset
  const restored = applyCommand(res.state, { type: "IMPORT_STATE", state: res.snapshot }).state;
  assert.equal(restored.rules.length, beforeCount);
  assert.ok(restored.rules.some(r => r.id === "u2"));
});

await test("TOGGLE_QUICK_TAG 原子增删并发安全，并自动开启元数据补全与提速旧 delayMs", async () => {
  const base = defaultState();
  const legacy = validateState({
    ...base,
    settings: { ...base.settings, metadata: { ...base.settings.metadata, enabled: false, delayMs: 350 } }
  });
  let backing = { state: legacy };
  const fakeStorage = {
    async get(key) { return { [key]: backing[key] ? structuredClone(backing[key]) : undefined }; },
    async set(patch) { Object.assign(backing, structuredClone(patch)); }
  };
  const store = createStateStore(fakeStorage);
  await Promise.all([
    store.execute({ type: "TOGGLE_QUICK_TAG", token: "音乐" }),
    store.execute({ type: "TOGGLE_QUICK_TAG", token: "舞蹈" })
  ]);
  const next = await store.read();
  const quickRule = next.rules.find(r => r.id === "quick-zones-tags");
  assert.deepEqual(quickRule.match.tags.include, ["音乐", "舞蹈"]);
  assert.equal(next.settings.metadata.enabled, true);
  assert.equal(next.settings.metadata.delayMs, 30);
});

console.log(`\n${passed} migration & state tests passed.`);
