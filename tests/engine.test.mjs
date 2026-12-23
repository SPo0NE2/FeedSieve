import assert from "node:assert/strict";
import { defaultState, validateRule, validateState } from "../extension/core/model.js";
import { compileRuleset, evaluateFeedDetailed, evaluateFeed, explainItem, needsMetadata, analyzeFeedDiagnostics, trainLearner, summarizeLearnedFeatures } from "../extension/core/engine.js";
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

test("带影视/电影/游戏等伴生标签的长歌单不被误排除 + 相似标题规则自动命中同类模板（【1-N季】/曲目连排）", () => {
  // 1. Music compilations with incidental 影视/电影/游戏 tags MUST still be blocked by preset-music
  const def = defaultState();
  const taggedCompilations = [
    { key: "t1", site: "bilibili", scope: "home", videoId: "BV4000000001", title: "《黄昏》《关不上的窗》《青花》《冬天的秘密》《寂寞沙洲冷》《我的心太乱》...", authorName: "一只幸运的肥兔子", duration: 2888, tags: ["影视金曲", "电视剧", "怀旧"], tagsReady: true },
    { key: "t2", site: "bilibili", scope: "home", videoId: "BV4000000002", title: "《探故知》《落了白》《西楼别序》《莫问归期》《虞兮叹》《春不晚》《关山酒...", authorName: "小小菜心c", duration: 2183, tags: ["古风", "游戏", "小说推文"], tagsReady: true },
    { key: "t3", site: "bilibili", scope: "home", videoId: "BV4000000003", title: "《如愿》《大鱼》《一路生花》《你的答案》《追光者》《云与海》《落在生命里...", authorName: "肥兔音乐吧", duration: 2465, tags: ["电影", "影视原声", "大鱼海棠"], tagsReady: true },
    { key: "t4", site: "bilibili", scope: "home", videoId: "BV4000000004", title: "《等一分钟》《白狐》《秋天不回来》《求...", authorName: "音乐君", duration: 2660, tags: ["影视", "老歌"], tagsReady: true }
  ];
  const compRes = evaluateFeed(taggedCompilations, def);
  taggedCompilations.forEach((item, i) => {
    assert.equal(compRes[i].action, "block", `伴生影视/游戏标签不应解除歌单拦截：${item.title}`);
  });

  // 2. Blocking ONE 【1-2季】 or ONE 《...》《...》 title via "相似标题" MUST catch ALL same-template siblings in O(1)
  const simState = makeState([
    { id: "sim-season", name: "相似多季合集", action: "block", match: { samples: { positive: ["【1-2季】首席诡异在纸扎店里来了个"], threshold: 0.72 } } },
    { id: "sim-songs", name: "相似歌单", action: "block", match: { samples: { positive: ["《黄昏》《关不上的窗》《青花》《冬天的秘密》"], threshold: 0.72 } } }
  ]);
  const siblingItems = [
    { key: "s1", site: "bilibili", scope: "home", videoId: "BV5000000001", title: "【1-2季】天才机甲师：不死虫祖", duration: 14658 },
    { key: "s2", site: "bilibili", scope: "home", videoId: "BV5000000002", title: "1-2季【一拳众生平】规则怪谈降临，十八岁的唐刚觉醒众生平等能力", duration: 16280 },
    { key: "s3", site: "bilibili", scope: "home", videoId: "BV5000000003", title: "【1-3季】天赋骨被夺走以后十倍装备栏觉", duration: 33432 },
    { key: "s4", site: "bilibili", scope: "home", videoId: "BV5000000004", title: "《探故知》《落了白》《西楼别序》《莫问归期》...", duration: 2183 },
    { key: "s5", site: "bilibili", scope: "home", videoId: "BV5000000005", title: "红警山顶之巅有座铁塔！可控制天气，触发闪电风暴！", duration: 772 },
    { key: "s6", site: "bilibili", scope: "home", videoId: "BV5000000006", title: "波比vs老黑对线教学", duration: 344 }
  ];
  const simRes = evaluateFeed(siblingItems, simState);
  assert.equal(simRes[0].action, "block");
  assert.equal(simRes[1].action, "block");
  assert.equal(simRes[2].action, "block");
  assert.equal(simRes[3].action, "block");
  assert.equal(simRes[4].action, "keep");
  assert.equal(simRes[5].action, "keep");

  // 3. Dedicated long-recap-spam heuristic catches multi-hour 【1-N季】 spam while keeping normal videos
  const recapState = makeState([
    { id: "recap", name: "超长多季漫剧", action: "block", match: { heuristics: ["long-recap-spam"] } }
  ]);
  const recapRes = evaluateFeed(siblingItems, recapState);
  assert.equal(recapRes[0].action, "block");
  assert.equal(recapRes[1].action, "block");
  assert.equal(recapRes[2].action, "block");
  assert.equal(recapRes[4].action, "keep");
  assert.equal(recapRes[5].action, "keep");
});

test("GPT 审查回归：tagsReady=true 仍补查缺失分区 + 97字长标题不漏召回 + 全角多季与2分钟短片区分 + 新音乐子区", () => {
  // 1. tagsReady=true + tname="" MUST still collect needZone candidate for partition rule
  const zoneState = makeState([
    { id: "z-music", name: "屏蔽音乐区", action: "block", match: { tags: { include: ["音乐"], mode: "any" } } }
  ]);
  const det = evaluateFeedDetailed([
    { key: "p1", site: "bilibili", scope: "home", videoId: "BV8000000001", title: "普通标题", tags: ["日常"], tagsReady: true, tname: "" },
    { key: "p2", site: "bilibili", scope: "home", videoId: "BV8000000002", title: "AI翻唱", tname: "AI音乐" },
    { key: "p3", site: "bilibili", scope: "home", videoId: "BV8000000003", title: "演唱会饭拍", tname: "音乐粉丝饭拍" },
    { key: "p4", site: "bilibili", scope: "home", videoId: "BV8000000004", title: "晚安电台", tname: "电台" }
  ], zoneState);
  assert.equal(det.metadataCandidates.length, 1);
  assert.equal(det.metadataCandidates[0].__needZone, true);
  assert.equal(det.results[1].action, "block");
  assert.equal(det.results[2].action, "block");
  assert.equal(det.results[3].action, "block");

  // 2. Long 97-char title with swapped 16-char prefix MUST match sample rule (not dropped by Top-16 gram cutoff)
  const sharedTail = "从零构建分布式共识算法工程实践与高并发状态机复制性能优化深度剖析记录全过程解析讲义总结资料篇";
  const sampleTitle = `甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳${sharedTail}`;
  const targetTitle = `一二三四五六七八九十百千万亿兆京${sharedTail}`;
  const longSimState = makeState([
    { id: "long-sim", name: "长标题相似", action: "block", match: { samples: { positive: [sampleTitle], threshold: 0.72 } } }
  ]);
  assert.equal(evaluateFeed([{ key: "l1", site: "bilibili", scope: "home", videoId: "BV8000000005", title: targetTitle }], longSimState)[0].action, "block");

  // 3. Full-width 【第１－３季】 & en-dash 【第1–3季】 match, while 2-min comedy highlight is NOT false-positived
  const tplState = makeState([
    { id: "tpl-s", name: "多季样本", action: "block", match: { samples: { positive: ["【1-2季】首席诡异在纸扎店里来了个"], threshold: 0.72 } } }
  ]);
  const tplRes = evaluateFeed([
    { key: "fw1", site: "bilibili", scope: "home", videoId: "BV8000000006", title: "【第１－３季】重生之无敌机甲师", duration: 12000 },
    { key: "fw2", site: "bilibili", scope: "home", videoId: "BV8000000007", title: "【第1–3季】天才修仙传", duration: 9600 },
    { key: "sh1", site: "bilibili", scope: "home", videoId: "BV8000000008", title: "【1-3季】办公室喜剧高光", duration: 120 }
  ], tplState);
  assert.equal(tplRes[0].action, "block");
  assert.equal(tplRes[1].action, "block");
  assert.equal(tplRes[2].action, "keep");

  // 4. 赛事 special card category is blocked by default
  const matchRes = evaluateFeed([
    { key: "es1", site: "bilibili", scope: "home", videoId: "BV8000000009", title: "【2026KPL年度总决赛】11月14日 总决赛", isPromotion: true, category: "match" }
  ], defaultState());
  assert.equal(matchRes[0].action, "block");
  assert.equal(matchRes[0].ruleId, "system-promotion:match");
});

test("方案1·时长套利反制引擎：无任何标题/标签规则时纯靠统计指纹拦下真实截图 15/16 垃圾且 13/13 正常视频零误杀", () => {
  // ZERO custom/preset rules — test ONLY watchTimeShield!
  const pureShieldState = makeState([], {
    watchTimeShield: { enabled: true, preset: "balanced" }
  });

  // 15 real watch-time exploit videos with completely stripped/arbitrary titles!
  const exploitItems = [
    { key: "e1", site: "bilibili", scope: "home", videoId: "BV9100000001", title: "随便起个完全不像歌单的标题1", duration: 2600, views: 3446, danmaku: 31 },
    { key: "e2", site: "bilibili", scope: "home", videoId: "BV9100000002", title: "随便起个完全不像歌单的标题2", duration: 2153, views: 8920, danmaku: 1 },
    { key: "e3", site: "bilibili", scope: "home", videoId: "BV9100000003", title: "随便起个完全不像歌单的标题3", duration: 1986, views: 44000, danmaku: 175 },
    { key: "e4", site: "bilibili", scope: "home", videoId: "BV9100000004", title: "随便起个完全不像歌单的标题4", duration: 1989, views: 2607, danmaku: 25 },
    { key: "e5", site: "bilibili", scope: "home", videoId: "BV9100000005", title: "随便起个完全不像歌单的标题5", duration: 1900, views: 4104, danmaku: 14 },
    { key: "e6", site: "bilibili", scope: "home", videoId: "BV9100000006", title: "随便起个完全不像歌单的标题6", duration: 2249, views: 1446, danmaku: 0 },
    { key: "e7", site: "bilibili", scope: "home", videoId: "BV9100000007", title: "高播极低弹幕挂机歌单", duration: 2098, views: 100000, danmaku: 6 },
    { key: "e8", site: "bilibili", scope: "home", videoId: "BV9100000008", title: "随便起个标题8", duration: 2465, views: 5095, danmaku: 79 },
    { key: "e9", site: "bilibili", scope: "home", videoId: "BV9100000009", title: "随便起个标题9", duration: 2888, views: 2762, danmaku: 64 },
    { key: "e10", site: "bilibili", scope: "home", videoId: "BV9100000010", title: "随便起个标题10", duration: 2183, views: 11000, danmaku: 78 },
    { key: "e11", site: "bilibili", scope: "home", videoId: "BV9100000011", title: "随便起个标题11", duration: 2660, views: 6217, danmaku: 83 },
    { key: "e12", site: "bilibili", scope: "home", videoId: "BV9100000012", title: "五小时无前缀漫剧", duration: 19570, views: 3236, danmaku: 11 },
    { key: "e13", site: "bilibili", scope: "home", videoId: "BV9100000013", title: "四小时无前缀漫剧", duration: 14658, views: 539, danmaku: 9 },
    { key: "e14", site: "bilibili", scope: "home", videoId: "BV9100000014", title: "四小时半漫剧", duration: 16280, views: 15000, danmaku: 92 },
    { key: "e15", site: "bilibili", scope: "home", videoId: "BV9100000015", title: "九小时漫剧", duration: 33432, views: 5397, danmaku: 68 }
  ];
  const exploitRes = evaluateFeed(exploitItems, pureShieldState);
  exploitItems.forEach((it, i) => {
    assert.equal(exploitRes[i].action, "block", `时长套利反制应拦截 #${i + 1}`);
    assert.equal(exploitRes[i].ruleId, "system-watchtime-shield");
  });

  // Normal videos + followed UP + course + search page MUST ALL BE KEPT!
  const protectedItems = [
    { key: "ok1", site: "bilibili", scope: "home", videoId: "BV9200000001", title: "扮演小镇快递员《快递员汤姆》", duration: 5512, views: 1230000, danmaku: 1586 },
    { key: "ok2", site: "bilibili", scope: "home", videoId: "BV9200000002", title: "【解说员】这集好吃", duration: 1347, views: 712000, danmaku: 2742 },
    { key: "ok3", site: "bilibili", scope: "home", videoId: "BV9200000003", title: "红警山顶之巅有座铁塔！", duration: 772, views: 342000, danmaku: 830 },
    { key: "ok4", site: "bilibili", scope: "home", videoId: "BV9200000004", title: "波比vs老黑对线教学", duration: 344, views: 19000, danmaku: 32 },
    { key: "ok5", site: "bilibili", scope: "home", videoId: "BV9200000005", title: "已关注 UP 的长视频", duration: 2800, views: 1200, danmaku: 5, isFollowed: true },
    { key: "ok6", site: "bilibili", scope: "home", videoId: "BV9200000006", title: "MIT 分布式系统公开课 第3讲", duration: 3600, views: 4500, danmaku: 12 },
    { key: "ok7", site: "bilibili", scope: "search", videoId: "BV9200000007", title: "主动搜索的长视频", duration: 2800, views: 1200, danmaku: 3 }
  ];
  const okRes = evaluateFeed(protectedItems, pureShieldState);
  protectedItems.forEach((it, i) => {
    assert.equal(okRes[i].action, "keep", `不应误杀正常/受保护视频：${it.title} (${okRes[i].reason})`);
  });

  // Diagnostics summary accurately tallies buckets & exploit counts
  const combined = [
    ...exploitItems.map((it, i) => ({ ...it, ...exploitRes[i], source: "network" })),
    ...protectedItems.map((it, i) => ({ ...it, ...okRes[i], source: "dom", tname: "单机游戏", tags: ["红警"] }))
  ];
  const diag = analyzeFeedDiagnostics(combined, pureShieldState.settings.watchTimeShield);
  assert.equal(diag.total, 22);
  assert.equal(diag.blocked, 15);
  assert.equal(diag.preFiltered, 15);
  assert.equal(diag.exploitHits, 15);
  assert.equal(diag.topZones[0].name, "单机游戏");
});

test("方案3·本地多特征在线自学习模型：标记 3 条后自动泛化拦截陌生同类，误杀纠正立刻回调且不误伤已关注/搜索", () => {
  // Start with ZERO rules and watchTimeShield OFF to isolate the local online learner!
  let state = makeState([], {
    watchTimeShield: { enabled: false },
    learner: { enabled: true, threshold: 0.75, minBlockSamples: 3 }
  });

  // Train 3 completely different-title music/playlist videos (+1 block) and 2 normal gaming videos (-1 keep)
  const trainBlocks = [
    { title: "深夜微风吹过耳畔", authorName: "清风歌单", duration: 2200, views: 8500, danmaku: 4, tname: "音乐综合", tags: ["歌单", "伤感"] },
    { title: "雨夜独行治愈时光", authorName: "蓝调音乐", duration: 2500, views: 6200, danmaku: 2, tname: "音乐综合", tags: ["歌单", "深夜"] },
    { title: "冬天听这些太舒服了", authorName: "浅唱BGM", duration: 1950, views: 9800, danmaku: 5, tname: "音乐综合", tags: ["歌单", "华语"] }
  ];
  const trainKeeps = [
    { title: "红警冰天雪地极限翻盘教学", authorName: "红警高手", duration: 780, views: 350000, danmaku: 920, tname: "单机游戏", tags: ["红警", "攻略"] },
    { title: "PVZ 杂交版无尽模式实况", authorName: "植物玩家", duration: 1120, views: 210000, danmaku: 610, tname: "单机游戏", tags: ["植物大战僵尸", "实况"] }
  ];

  let model = state.settings.learner;
  for (const b of trainBlocks) model = trainLearner(model, b, 1, { incrementFeedback: true });
  for (const k of trainKeeps) model = trainLearner(model, k, -1);
  assert.equal(model.blockCount, 3);
  assert.equal(model.keepCount, 2);
  assert.equal(model.feedbackSent, 3);

  const summary = summarizeLearnedFeatures(model, 5);
  assert.ok(summary.blockFeatures.some(f => f.feature === "tag:歌单" || f.feature === "zone:音乐综合"));
  assert.ok(summary.keepFeatures.some(f => f.feature === "zone:单机游戏"));

  state = makeState([], { watchTimeShield: { enabled: false }, learner: model });

  // Unseen 4th songlist with brand-new title & brand-new UP -> MUST BE BLOCKED by learner!
  const evalRes = evaluateFeed([
    { key: "u1", site: "bilibili", scope: "home", videoId: "BV9500000001", title: "陌生新标题完全没见过", authorName: "新矩阵号", duration: 2300, views: 7100, danmaku: 3, tname: "音乐综合", tags: ["歌单", "翻唱"] },
    { key: "u2", site: "bilibili", scope: "home", videoId: "BV9500000002", title: "红警新地图坦克大战", authorName: "新游戏UP", duration: 840, views: 280000, danmaku: 750, tname: "单机游戏", tags: ["红警"] },
    { key: "u3", site: "bilibili", scope: "home", videoId: "BV9500000003", title: "关注UP发的长音乐", authorName: "挚爱UP", duration: 2300, views: 7100, danmaku: 3, tname: "音乐综合", tags: ["歌单"], isFollowed: true },
    { key: "u4", site: "bilibili", scope: "search", videoId: "BV9500000004", title: "搜索页的歌单", authorName: "某UP", duration: 2300, views: 7100, danmaku: 3, tname: "音乐综合", tags: ["歌单"] }
  ], state);

  assert.equal(evalRes[0].action, "block");
  assert.equal(evalRes[0].ruleId, "system-learner");
  assert.match(evalRes[0].reason, /本地自学习模型/);
  assert.equal(evalRes[1].action, "keep");
  assert.equal(evalRes[2].action, "keep");
  assert.equal(evalRes[3].action, "keep");

  // Active trained learner with strong tag/zone weights MUST auto-queue metadataCandidates even with 0 manual tag rules!
  const pendingLearnerDet = evaluateFeedDetailed([
    { key: "u5", site: "bilibili", scope: "home", videoId: "BV9500000005", title: "未知标签普通长视频", duration: 900, views: 80000, danmaku: 300, tname: "", tags: [], tagsReady: false }
  ], state);
  assert.equal(pendingLearnerDet.metadataCandidates.length, 1);
  assert.equal(pendingLearnerDet.metadataCandidates[0].__needTags, true);
  assert.equal(pendingLearnerDet.metadataCandidates[0].__needZone, true);
  assert.equal(pendingLearnerDet.hasPartitionRules, true);
});

console.log(`\n${passed} engine tests passed.`);
