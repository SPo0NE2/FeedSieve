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

test("升级版长歌单算法：无标签无分区时精准拦截 emo/Hi-Res/古风/曲目连排/音乐号，且正常视频零误杀", () => {
  const state = defaultState();
  // Real leaked videos from Bilibili homepage (NO tags, NO tname!)
  const leakedCompilations = [
    { key: "m1", site: "bilibili", scope: "home", videoId: "BV1000000001", title: "【许嵩】精选歌单合集《清明雨上》《千百度》《素颜》《断桥残雪》《雅俗共赏...", authorName: "精选Music", duration: 2600 },
    { key: "m2", site: "bilibili", scope: "home", videoId: "BV1000000002", title: "【emo】“淤青是不会消失的 我偶尔摸摸膝盖还是会痛”", authorName: "略懂听风", duration: 2153 },
    { key: "m3", site: "bilibili", scope: "home", videoId: "BV1000000003", title: "【Hi-Res】“天冷了，又到了听罗生门的季节”", authorName: "五分荷包蛋", duration: 1986 },
    { key: "m4", site: "bilibili", scope: "home", videoId: "BV1000000004", title: "【宝藏古风音乐】“捻过花 煮了白 月下举杯敬沧海”", authorName: "清越音乐", duration: 1820 },
    { key: "m5", site: "bilibili", scope: "home", videoId: "BV1000000005", title: "【重制版】45分钟热门音乐合集", authorName: "音符杂货店", duration: 2736 },
    { key: "m6", site: "bilibili", scope: "home", videoId: "BV1000000006", title: "《鸳鸯戏》《探故知》《红昭愿》《牵丝戏》《春庭雪》《半壶纱》《琵琶行》《...", authorName: "扒谱狂魔", duration: 1989 },
    { key: "m7", site: "bilibili", scope: "home", videoId: "BV1000000007", title: "《成都》《南山南》《理想三旬》《七月上》《多情种》《白羊》《安和桥》《虚...", authorName: "心蓝BGM", duration: 1900 },
    { key: "m8", site: "bilibili", scope: "home", videoId: "BV1000000008", title: "深夜emo音乐合集~我期待的不是雪而且有你的冬天", authorName: "茉莉歌单", duration: 2249 },
    { key: "m9", site: "bilibili", scope: "home", videoId: "BV1000000009", title: "【古风歌单】“虚度浮生一场梦，辜负人间几度春”", authorName: "青衫客", duration: 2098 }
  ];
  const musicRes = evaluateFeed(leakedCompilations, state);
  leakedCompilations.forEach((item, idx) => {
    assert.equal(musicRes[idx].action, "block", `应当拦截歌单视频：${item.title}`);
    assert.equal(musicRes[idx].ruleId, "preset-music");
  });

  // Normal homepage videos (including long 1.5h game video with 《...》) MUST NOT be false-positived
  const normalVideos = [
    { key: "n1", site: "bilibili", scope: "home", videoId: "BV2000000001", title: "窥视你的人偶妈妈回来了！《Time for Bed》隐藏关卡讲解", authorName: "陈子豪大喇叭", duration: 702 },
    { key: "n2", site: "bilibili", scope: "home", videoId: "BV2000000002", title: "【解说员】这集好吃", authorName: "women51", duration: 1347 },
    { key: "n3", site: "bilibili", scope: "home", videoId: "BV2000000003", title: "下酒菜商用大袋美食试吃！都是大排档里的销冠，结果到手值不值？", authorName: "食吃货", duration: 525 },
    { key: "n4", site: "bilibili", scope: "home", videoId: "BV2000000004", title: "恩师再度发起水友挑战赛，只需坚持一百秒即可获得胜利，整场打下来就输了一把", authorName: "木叶的秋战况", duration: 1128 },
    { key: "n5", site: "bilibili", scope: "home", videoId: "BV2000000005", title: "扮演小镇快递员，但你可以阴暗地偷窥每个人的秘密《快递员汤姆》", authorName: "蹦蹦跳跳", duration: 5512 },
    { key: "n6", site: "bilibili", scope: "home", videoId: "BV2000000006", title: "萨莉亚11月冬季新品菜单全买一遍", authorName: "美食博主", duration: 624 },
    { key: "n7", site: "bilibili", scope: "home", videoId: "BV2000000007", title: "【总督少校?】丛林 VS 暗影，弹珠出兵大战", authorName: "战略玩家", duration: 1097 }
  ];
  const normalRes = evaluateFeed(normalVideos, state);
  normalVideos.forEach((item, idx) => {
    assert.equal(normalRes[idx].action, "keep", `不应误杀正常视频：${item.title} (${normalRes[idx].reason})`);
  });
});

test("B 站大分区自动覆盖子分区 + 营销号震惊体识别器", () => {
  const state = makeState([
    { id: "zone-music", name: "屏蔽音乐区", action: "block", match: { tags: { include: ["音乐区"], mode: "any" } } },
    { id: "clickbait", name: "屏蔽营销号", action: "block", match: { heuristics: ["clickbait-marketing"] } }
  ]);
  const items = [
    { key: "z1", site: "bilibili", scope: "home", videoId: "BV3000000001", title: "随便一首歌", tname: "音乐综合" },
    { key: "z2", site: "bilibili", scope: "home", videoId: "BV3000000002", title: "吉他翻唱", tname: "翻唱" },
    { key: "z3", site: "bilibili", scope: "home", videoId: "BV3000000003", title: "通关实况", tname: "单机游戏" },
    { key: "z4", site: "bilibili", scope: "home", videoId: "BV3000000004", title: "震惊！全网疯传的真相大白了！", authorName: "热点观察室" },
    { key: "z5", site: "bilibili", scope: "home", videoId: "BV3000000005", title: "震惊！手把手源码拆解深入科普原理教程", authorName: "技术大牛" }
  ];
  const res = evaluateFeed(items, state);
  assert.equal(res[0].action, "block");
  assert.equal(res[1].action, "block");
  assert.equal(res[2].action, "keep");
  assert.equal(res[3].action, "block");
  assert.equal(res[3].ruleId, "clickbait");
  assert.equal(res[4].action, "keep");
});

console.log(`\n${passed} engine tests passed.`);
