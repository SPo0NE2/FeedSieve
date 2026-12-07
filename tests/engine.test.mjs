import assert from "node:assert/strict";
import { defaultState, validateRule, validateState } from "../extension/core/model.js";
import { compileRuleset, evaluateFeedDetailed, evaluateFeed, explainItem, needsMetadata } from "../extension/core/engine.js";
import { trialState, compareFeed } from "../extension/core/trial.js";

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

function makeState(rules, settingsPatch = {}) {
  const base = defaultState();
  return validateState({
    ...base,
    settings: { ...base.settings, ...settingsPatch },
    rules: rules.map(validateRule)
  });
}

test("O(1) 哈希索引规则正确分类并高速命中", () => {
  const state = makeState([
    { id: "r1", name: "封禁UP", action: "block", match: { authors: { uids: ["10086"] } } },
    { id: "r2", name: "放行视频", action: "allow", match: { contentIds: ["BV1xx411c7mD"] } },
    { id: "r3", name: "关键词", action: "block", match: { text: { terms: ["抽奖"] } } }
  ]);
  const compiled = compileRuleset(state);
  assert.equal(compiled.indexedRuleCount, 3);
  assert.equal(compiled.activeRuleCount, 3);

  const items = [
    { key: "k1", site: "bilibili", scope: "home", videoId: "BV1xx411c7mD", title: "抽奖活动", authorId: "10086", authorName: "A" },
    { key: "k2", site: "bilibili", scope: "home", videoId: "BV2xx411c7mD", title: "普通视频", authorId: "10086", authorName: "A" },
    { key: "k3", site: "bilibili", scope: "home", videoId: "BV3xx411c7mD", title: "正常分享", authorId: "20000", authorName: "B" }
  ];
  const res = evaluateFeed(items, compiled);
  // Allow overrides block
  assert.equal(res[0].action, "allow");
  assert.equal(res[0].ruleId, "r2");
  // Indexed UID block
  assert.equal(res[1].action, "block");
  assert.equal(res[1].ruleId, "r1");
  // Kept
  assert.equal(res[2].action, "keep");
});

test("优先级排序决定同动作命中顺序", () => {
  const state = makeState([
    { id: "low", name: "低优规则", action: "block", priority: 0, match: { text: { terms: ["测试"] } } },
    { id: "high", name: "高优规则", action: "block", priority: 50, match: { text: { terms: ["测试"] } } }
  ]);
  const res = evaluateFeed([{ key: "k1", site: "bilibili", scope: "home", videoId: "BV1aaaaaaaaa", title: "这是测试视频" }], state);
  assert.equal(res[0].ruleId, "high");
});

test("UP 主名称模式与正则匹配 + 多字段文本匹配", () => {
  const state = makeState([
    { id: "clip", name: "屏蔽切片号", action: "block", match: { authors: { patterns: ["切片", "/官方搬运|精选合集/i"] } } },
    { id: "desc-rule", name: "简介带推广", action: "block", match: { text: { terms: ["私信领取"], fields: ["title", "desc"] } } }
  ]);
  const items = [
    { key: "1", site: "bilibili", scope: "home", videoId: "BV1aaaaaaaaa", title: "日常片段", authorName: "某某游戏切片站" },
    { key: "2", site: "bilibili", scope: "home", videoId: "BV2aaaaaaaaa", title: "日常片段", authorName: "每日精选合集君" },
    { key: "3", site: "bilibili", scope: "home", videoId: "BV3aaaaaaaaa", title: "干货分享", desc: "关注后私信领取课程", authorName: "普通人" }
  ];
  const res = evaluateFeed(items, state);
  assert.equal(res[0].action, "block");
  assert.equal(res[1].action, "block");
  assert.equal(res[2].action, "block");
});

test("数值前置过滤（播放量、时长、点赞率）与加权评分模式", () => {
  const state = makeState([
    {
      id: "low-view-spam",
      name: "低播标题党",
      action: "block",
      match: { text: { terms: ["震惊", "必看"] } },
      filters: { views: { max: 2000 }, duration: { max: 180 } }
    },
    {
      id: "score-rule",
      name: "多证据加权过滤",
      action: "block",
      matchMode: "score",
      minScore: 3,
      weights: { text: 2, tags: 1.5, authors: 2 },
      match: {
        text: { terms: ["带货"] },
        tags: { include: ["测评"] },
        authors: { patterns: ["严选"] }
      }
    }
  ]);

  const items = [
    // Low views & short -> blocked
    { key: "1", site: "bilibili", scope: "home", videoId: "BV1aaaaaaaaa", title: "震惊！必看秘籍", views: 500, duration: 90 },
    // High views -> passes numeric filter -> kept
    { key: "2", site: "bilibili", scope: "home", videoId: "BV2aaaaaaaaa", title: "震惊！必看秘籍", views: 50000, duration: 90 },
    // Score = 2 (text) + 1.5 (tags) = 3.5 >= 3 -> blocked
    { key: "3", site: "bilibili", scope: "home", videoId: "BV3aaaaaaaaa", title: "今日带货好物", tname: "测评", authorName: "小王" },
    // Score = 2 (text only) < 3 -> kept
    { key: "4", site: "bilibili", scope: "home", videoId: "BV4aaaaaaaaa", title: "今日带货好物", tname: "知识", authorName: "小王" }
  ];

  const res = evaluateFeed(items, state);
  assert.equal(res[0].action, "block");
  assert.equal(res[1].action, "keep");
  assert.equal(res[2].action, "block");
  assert.match(res[2].reason, /评分 3\.5/);
  assert.equal(res[3].action, "keep");
});

test("排除标签未就绪保护 + 单趟 metadataCandidates 收集", () => {
  const state = makeState([
    {
      id: "topic-ai",
      name: "屏蔽营销AI但保留硬核教程",
      action: "block",
      match: { text: { terms: ["AI"] } },
      exclude: { tags: ["开源教程"] }
    }
  ], { metadata: { enabled: true, networkIntercept: true, preFilterNetwork: false, maxPerPage: 60, delayMs: 350 } });

  // tagsReady = false -> should NOT prematurely block, and MUST be added to metadataCandidates!
  const pendingItem = { key: "1", site: "bilibili", scope: "home", videoId: "BV1aaaaaaaaa", title: "AI Agent 实战", tags: [], tagsReady: false };
  const detail1 = evaluateFeedDetailed([pendingItem], state);
  assert.equal(detail1.results[0].action, "keep");
  assert.equal(detail1.metadataCandidates.length, 1);
  assert.equal(needsMetadata(pendingItem, state), true);

  // Once tagsReady = true with excluded tag -> still kept
  const excludedItem = { ...pendingItem, tags: ["开源教程"], tagsReady: true };
  assert.equal(evaluateFeed([excludedItem], state)[0].action, "keep");

  // Once tagsReady = true with non-excluded tag -> blocked!
  const blockedItem = { ...pendingItem, tags: ["数码"], tagsReady: true };
  assert.equal(evaluateFeed([blockedItem], state)[0].action, "block");
});

test("智能识别器：长歌单排除教程，广告识别器捕获创作推广", () => {
  const state = defaultState();
  const items = [
    { key: "1", site: "bilibili", scope: "home", videoId: "BV1aaaaaaaaa", title: "20首经典怀旧老歌合集一口气听完", duration: 1800 },
    { key: "2", site: "bilibili", scope: "home", videoId: "BV2aaaaaaaaa", title: "经典老歌和弦乐理分析教程", duration: 1800 },
    { key: "3", site: "bilibili", scope: "home", videoId: "BV3aaaaaaaaa", title: "超好用的耳机推荐", rcmdReason: "创作推广", duration: 300 }
  ];
  const res = evaluateFeed(items, state);
  assert.equal(res[0].action, "block");
  assert.equal(res[0].ruleId, "preset-music");
  assert.equal(res[1].action, "keep");
  assert.equal(res[2].action, "block");
  assert.equal(res[2].ruleId, "preset-ad");
});

test("配额、同 UP 主配额、explainItem 与整页试跑 compareFeed", () => {
  const state = makeState([
    { id: "q1", name: "游戏配额", action: "quota", limit: 1, match: { text: { terms: ["原神"] } } }
  ], { authorQuota: 1 });

  const items = [
    { key: "1", site: "bilibili", scope: "home", videoId: "BV1aaaaaaaaa", title: "原神版本前瞻", authorId: "100", authorName: "UP1" },
    { key: "2", site: "bilibili", scope: "home", videoId: "BV2aaaaaaaaa", title: "原神深渊攻略", authorId: "200", authorName: "UP2" },
    { key: "3", site: "bilibili", scope: "home", videoId: "BV3aaaaaaaaa", title: "日常Vlog", authorId: "100", authorName: "UP1" }
  ];

  const res = evaluateFeed(items, state);
  assert.equal(res[0].action, "keep");
  assert.equal(res[1].action, "block"); // rule quota hit
  assert.equal(res[1].ruleId, "q1");
  assert.equal(res[2].action, "block"); // authorQuota hit
  assert.equal(res[2].ruleId, "system-author-quota");

  // explainItem diagnostic trace
  const exp = explainItem(items[0], state);
  assert.equal(exp.traces.length, 1);
  assert.equal(exp.traces[0].ruleId, "q1");

  // compareFeed trial disabling q1 restores item[1]
  const proposed = trialState(state, { mode: "disable", ids: ["q1"] });
  const diff = compareFeed(items, state, proposed);
  assert.equal(diff.restored, 1);
  assert.equal(diff.newlyBlocked, 0);
});

console.log(`\n${passed} engine tests passed.`);
