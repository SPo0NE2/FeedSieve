import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import { defaultState, validateRule, validateState } from "../extension/core/model.js";
import { evaluateFeed, evaluateFeedDetailed, compileRuleset, trainLearner, scoreWithLearner } from "../extension/core/engine.js";
import { applyCommand } from "../extension/core/commands.js";
import { parseDuration, extractEpisodeMarker } from "../extension/core/text.js";
import { NearDuplicateIndex } from "../extension/core/similarity.js";
import { prepareItem } from "../extension/core/compiler.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_PATH = path.resolve(__dirname, "../extension/content/page-bridge.js");

let passed = 0;
async function test(name, fn) {
  await fn();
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

await test("B 站实网时长格式全覆盖：单数字秒数(3:9/121:8/441:2)与超长4位分钟数(1197:28/5855:8/9363:13)", () => {
  assert.equal(parseDuration("3:9"), 189);
  assert.equal(parseDuration("12:0"), 720);
  assert.equal(parseDuration("90:2"), 5402);
  assert.equal(parseDuration("121:8"), 7268);
  assert.equal(parseDuration("441:2"), 26462);
  assert.equal(parseDuration("1197:28"), 71848);
  assert.equal(parseDuration("5855:8"), 351308);
  assert.equal(parseDuration("9363:13"), 561793);
  assert.equal(parseDuration("01:65:00"), null);
  assert.equal(parseDuration("12:60"), null);
  assert.equal(parseDuration(""), null);
});

await test("分集与日期标识防误去重：01/02 黑神话分P 与 12月21日/22日 每日回放互不误杀，真实搬运仍去重", () => {
  const ep1 = "01《黑神话：悟空》全流程、剧情讲解梳理、4K最高画质攻略【第一回：火照黑云】01";
  const ep2 = "02《黑神话：悟空》全流程、剧情讲解梳理、4K最高画质攻略【第一回：火照黑云】02";
  assert.notEqual(extractEpisodeMarker(ep1), extractEpisodeMarker(ep2));

  const d1 = "【纯净】【Doinb】直播回放12月21日:快乐直播 !!!!!!!!!!!!";
  const d2 = "【纯净】【Doinb】直播回放12月22日:快乐直播 !!!!!!!!!!!!";
  assert.notEqual(extractEpisodeMarker(d1), extractEpisodeMarker(d2));

  const idx = new NearDuplicateIndex(50);
  idx.add(prepareItem({ key: "1", site: "bilibili", videoId: "BV8100000001", title: ep1 }));
  assert.equal(idx.findDuplicate(prepareItem({ key: "2", site: "bilibili", videoId: "BV8100000002", title: ep2 }), 0.84), null);

  idx.add(prepareItem({ key: "3", site: "bilibili", videoId: "BV8100000003", title: d1 }));
  assert.equal(idx.findDuplicate(prepareItem({ key: "4", site: "bilibili", videoId: "BV8100000004", title: d2 }), 0.84), null);
});

await test("多专题实网防误杀回归：自习室无音乐/音乐现场演唱会/相声专辑/深度访谈/全栈编程/有声书/黑神话全剧情", () => {
  const base = defaultState();
  const fullAlg = makeState([
    ...base.rules,
    { id: "pack-long-recap", name: "超长漫剧", action: "block", match: { heuristics: ["long-recap-spam"] } },
    { id: "pack-clickbait", name: "营销号", action: "block", match: { heuristics: ["clickbait-marketing"] } }
  ], { watchTimeShield: { enabled: true, preset: "balanced" }, dedupe: { enabled: false } });

  const mustKeep = [
    { key: "k1", site: "bilibili", scope: "home", videoId: "BV8200000001", title: "【4小时自习室】学习陪伴 | 真实声音｜无音乐 | Study with me", duration: 14532, views: 28523, danmaku: 63, likes: 529, tname: "校园学习" },
    { key: "k2", site: "bilibili", scope: "home", videoId: "BV8200000002", title: "“我想把「陈婧霏」变成一个形容词”｜陈婧霏 三小时深度访谈｜声外之物 第八集", duration: 11116, views: 60564, danmaku: 77, likes: 1768, tname: "乐评盘点" },
    { key: "k3", site: "bilibili", scope: "home", videoId: "BV8200000003", title: "【孟鹤堂周九良】爆笑相声专辑 《选择题》《我的代表作》《搭档之争》等", duration: 4460, views: 1738338, danmaku: 5720, likes: 15027, tname: "搞笑" },
    { key: "k4", site: "bilibili", scope: "home", videoId: "BV8200000004", title: "[Dolby 杜比/1080 60p画质修复] 单依纯『纯妹妹2.0』完整版", duration: 9692, views: 59970, danmaku: 451, likes: 4985, tname: "音乐现场" },
    { key: "k5", site: "bilibili", scope: "home", videoId: "BV8200000005", title: "企业家圆桌对话：科技创新与产业升级 | 第四届雁栖湖论坛实录", duration: 1739, views: 13890, danmaku: 11, likes: 75, tname: "财经商业" },
    { key: "k6", site: "bilibili", scope: "home", videoId: "BV8200000006", title: "最新Python全栈开发从入门到精通", duration: 561793, views: 45000, danmaku: 300, likes: 2200, tname: "计算机技术" },
    { key: "k7", site: "bilibili", scope: "home", videoId: "BV8200000007", title: "有声书《一本书看懂地缘世界》完整版 全球政治势力全解析", duration: 18486, views: 12000, danmaku: 20, likes: 400, tname: "人文历史" },
    { key: "k8", site: "bilibili", scope: "home", videoId: "BV8200000008", title: "【完结】黑神话：悟空 全剧情流程 沉浸式收集 全结局", duration: 28000, views: 42000, danmaku: 180, likes: 1500, tname: "单机游戏" }
  ];
  const keepRes = evaluateFeed(mustKeep, fullAlg);
  mustKeep.forEach((it, i) => {
    assert.equal(keepRes[i].action, "keep", `不应误杀：${it.title} (${keepRes[i].reason})`);
  });

  const mustBlock = [
    // Unicode fancy font "𝑷𝒍𝒂𝒚𝒍𝒊𝒔𝒕" without tags!
    { key: "b1", site: "bilibili", scope: "home", videoId: "BV8300000001", title: "𝑷𝒍𝒂𝒚𝒍𝒊𝒔𝒕🤎我们太倔强 连天都不忍再反对🍂", duration: 3035, views: 366244, danmaku: 854, likes: 11171, tname: "音乐综合" },
    // 【1-2季 完结版】 with trailing modifier inside bracket
    { key: "b2", site: "bilibili", scope: "home", videoId: "BV8300000002", title: "【1-2季 完结版】这是最离谱搞笑的系统漫剧！", duration: parseDuration("441:2"), views: 11162, danmaku: 18, likes: 120, tname: "影视剪辑" },
    // 2h+ gufeng recap whose search duration was "121:8"
    { key: "b3", site: "bilibili", scope: "home", videoId: "BV8300000003", title: "一口气看完古风甜宠漫剧【长夜既明】1—30", duration: parseDuration("121:8"), views: 15703, danmaku: 22, likes: 240, tname: "影视杂谈" }
  ];
  const blockRes = evaluateFeed(mustBlock, fullAlg);
  mustBlock.forEach((it, i) => {
    assert.equal(blockRes[i].action, "block", `应当拦截：${it.title}`);
  });
});

await test("复杂规则组合矩阵：allow 覆盖屏蔽/套利/模型 + matchMode=all + 冷却到期 + 多配置档隔离", () => {
  const now = Date.now();
  let model = defaultState().settings.learner;
  const spamSample = { scope: "home", videoId: "BV8400000099", title: "【emo】测试歌单", duration: 2200, views: 5000, danmaku: 1, tname: "音乐综合", tags: ["歌单", "emo"] };
  for (let i = 0; i < 4; i += 1) model = trainLearner(model, spamSample, 1);

  let state = makeState([
    // Allow overrides EVERYTHING (block rules, watchTimeShield, and trained learner!)
    { id: "allow-fav", name: "放行挚爱UP", action: "allow", match: { authors: { uids: ["77777"] } } },
    // matchMode = all with text + tags + numeric filter + exclude
    {
      id: "all-strict",
      name: "严格组合规则",
      action: "block",
      matchMode: "all",
      match: { text: { terms: ["测评"] }, tags: { include: ["数码"] } },
      filters: { views: { max: 10000 } },
      exclude: { terms: ["开源"], tags: ["硬核评测"] }
    },
    // Expired cooldown MUST NOT block
    { id: "expired-cd", name: "已过期冷却", action: "block", expiresAt: now - 60000, match: { text: { terms: ["旧话题"] } } },
    // Active cooldown MUST block
    { id: "active-cd", name: "生效中冷却", action: "block", expiresAt: now + 86400000, match: { text: { terms: ["新话题"] } } }
  ], { watchTimeShield: { enabled: true, preset: "balanced" }, learner: model });

  const items = [
    // Matches preset-music + watchTimeShield + learner, BUT allowed by allow-fav UID 77777!
    { key: "c1", site: "bilibili", scope: "home", videoId: "BV8400000001", title: "【emo】歌单合集", authorId: "77777", duration: 2200, views: 4000, danmaku: 1, tname: "音乐综合", tags: ["歌单", "emo"], tagsReady: true },
    // Matches ALL conditions of all-strict -> block
    { key: "c2", site: "bilibili", scope: "home", videoId: "BV8400000002", title: "手机测评水军", views: 3000, tname: "数码", tags: ["数码"], tagsReady: true },
    // Excluded by tag 硬核评测 -> keep
    { key: "c3", site: "bilibili", scope: "home", videoId: "BV8400000003", title: "手机测评深度", authorName: "极客湾", views: 3000, tname: "数码", tags: ["数码", "硬核评测"], tagsReady: true },
    // Excluded by term 开源 -> keep
    { key: "c4", site: "bilibili", scope: "home", videoId: "BV8400000004", title: "开源工具测评", views: 3000, tname: "数码", tags: ["数码"], tagsReady: true },
    // Fails numeric views max -> keep
    { key: "c5", site: "bilibili", scope: "home", videoId: "BV8400000005", title: "热门手机测评", views: 50000, tname: "数码", tags: ["数码"], tagsReady: true },
    // Expired cooldown -> keep
    { key: "c6", site: "bilibili", scope: "home", videoId: "BV8400000006", title: "旧话题讨论", views: 20000 },
    // Active cooldown -> block
    { key: "c7", site: "bilibili", scope: "home", videoId: "BV8400000007", title: "新话题讨论", views: 20000 }
  ];
  const res = evaluateFeed(items, state, new Set(), now);
  assert.equal(res[0].action, "allow");
  assert.equal(res[0].ruleId, "allow-fav");
  assert.equal(res[1].action, "block");
  assert.equal(res[1].ruleId, "all-strict");
  assert.equal(res[2].action, "keep");
  assert.equal(res[3].action, "keep");
  assert.equal(res[4].action, "keep");
  assert.equal(res[5].action, "keep");
  assert.equal(res[6].action, "block");
  assert.equal(res[6].ruleId, "active-cd");

  // Multi-profile isolation: create Profile B, disable active-cd in B, switch back to A -> still active in A!
  state = applyCommand(state, { type: "PROFILE", operation: "create", name: "工作档" }).state;
  const profB = state.activeProfileId;
  state = applyCommand(state, { type: "BULK_RULES", ids: ["active-cd"], operation: "disable" }).state;
  assert.equal(evaluateFeed([items[6]], state, new Set(), now)[0].action, "keep");
  state = applyCommand(state, { type: "PROFILE", operation: "switch", id: state.profiles[0].id }).state;
  assert.notEqual(state.activeProfileId, profB);
  assert.equal(evaluateFeed([items[6]], state, new Set(), now)[0].action, "block");
});

await test("连续 10 次标记 + 2 次误杀纠偏稳定性：权重有界无爆炸，纠偏后立刻放行且不破坏原有垃圾召回", () => {
  let model = defaultState().settings.learner;
  const contrastive = [
    { videoId: "BV85k0000001", title: "【红警】正常实况", duration: 800, views: 200000, danmaku: 700, likes: 9000, tname: "单机游戏", tags: ["红警"] },
    { videoId: "BV85k0000002", title: "【科技】芯片拆解", duration: 900, views: 150000, danmaku: 500, likes: 7500, tname: "数码", tags: ["数码"] },
    { videoId: "BV85k0000003", title: "【美食】家常菜教程", duration: 600, views: 180000, danmaku: 600, likes: 8000, tname: "美食制作", tags: ["美食"] }
  ];

  // 10 consecutive spam blocks
  for (let i = 1; i <= 10; i += 1) {
    model = trainLearner(model, {
      videoId: `BV85s00000${String(i).padStart(2, "0")}`,
      title: `【emo】深夜伤感老歌合集第${i}弹`,
      authorName: `听风歌单${i}`,
      duration: 2100 + i * 60,
      views: 4000 + i * 500,
      danmaku: 2,
      likes: 40,
      tname: "音乐综合",
      tags: ["歌单", "emo", "伤感"]
    }, 1, { contrastiveItems: contrastive });
  }

  // Verify ALL weights stay strictly within [-4.5, 4.5] and no NaN
  for (const [k, w] of Object.entries(model.weights)) {
    assert.ok(Number.isFinite(w) && Math.abs(w) <= 4.5, `权重越界 ${k}=${w}`);
  }
  assert.ok(model.bias <= -0.25);

  // Rescue a borderline classical piano video twice (-1 keep)
  const classical = {
    scope: "home", videoId: "BV85r0000001", title: "肖邦夜曲完整钢琴演奏现场", authorName: "古典音乐厅",
    duration: 1800, views: 18000, danmaku: 40, likes: 900, tname: "演奏", tags: ["古典音乐", "钢琴"]
  };
  model = trainLearner(model, classical, -1);
  model = trainLearner(model, classical, -1);

  assert.equal(scoreWithLearner(classical, model)?.matched, false, "2次纠偏后古典钢琴必须放行");
  const unseenSpam = {
    scope: "home", videoId: "BV85u0000001", title: "【深夜】伤感回忆音乐合集", authorName: "蓝调歌单",
    duration: 2300, views: 6000, danmaku: 1, likes: 35, tname: "音乐综合", tags: ["歌单", "伤感"]
  };
  assert.equal(scoreWithLearner(unseenSpam, model)?.matched, true, "纠偏不应破坏同类歌单召回");
});

await test("极端畸形与原型污染模糊测试（Fuzzing）：空值/NaN/20KB标题/Emoji/原型链键名永不抛错", () => {
  const state = defaultState();
  const compiled = compileRuleset(state);
  const protoWords = ["__proto__", "constructor", "prototype", "toString", "valueOf", "hasOwnProperty"];
  const hugeTitle = "【测试】" + "A《歌》".repeat(4000);
  const weirdItems = [
    null,
    undefined,
    {},
    { key: "f1", site: "bilibili", scope: "home", videoId: "", title: "", duration: NaN, views: Infinity, danmaku: -5, likes: -1 },
    { key: "f2", site: "bilibili", scope: "home", videoId: "BV8600000001", title: hugeTitle, authorName: "__proto__", tname: "constructor", tags: protoWords, tagsReady: true },
    { key: "f3", site: "bilibili", scope: "home", videoId: "BV8600000002", title: "\u202e反转文本🔥👨‍👩‍👧‍👦\u200b\ufeff\0", duration: 0, views: 0, danmaku: 0, likes: 0, tags: ["", null, 123, "__proto__"] },
    { key: "f4", site: "bilibili", scope: "search", videoId: "live:12345", title: "直播间", category: "live", isPromotion: true }
  ];

  // Must never throw on evaluateFeedDetailed or trainLearner!
  const safeList = weirdItems.filter(x => x && typeof x === "object");
  const out = evaluateFeedDetailed(safeList, compiled);
  assert.equal(out.results.length, safeList.length);

  let lr = state.settings.learner;
  for (const it of weirdItems) {
    lr = trainLearner(lr, it, 1, { contrastiveItems: [null, it] });
    scoreWithLearner(it, lr);
  }
  assert.equal(({}).polluted, undefined);
});

await test("page-bridge.js 搜索页 SSR (window.__pinia.searchResponse) 零请求采集 + 字符串时长解析", () => {
  const bridgeSrc = fs.readFileSync(BRIDGE_PATH, "utf8");
  const posted = [];
  const sandbox = {
    window: null,
    document: { readyState: "complete", addEventListener() {} },
    XMLHttpRequest: function MockXHR() {},
    Response,
    Headers,
    setTimeout: () => 0,
    Math, Number, String, Boolean, Array, Object, Set, RegExp, JSON
  };
  sandbox.XMLHttpRequest.prototype = { open() {}, send() {} };
  sandbox.window = {
    location: { origin: "https://search.bilibili.com", hostname: "search.bilibili.com", pathname: "/all" },
    addEventListener() {},
    postMessage(msg) { posted.push(msg); },
    fetch: async () => new Response("{}"),
    __pinia: {
      searchResponse: {
        searchAllResponse: {
          _value: {
            result: [
              {
                result_type: "video",
                data: [
                  { bvid: "BV8700000001", title: "测试<em class='keyword'>红警</em>实况", author: "红警玩家", mid: 12345, duration: "121:8", play: 85000, video_review: 320, like: 3600, typename: "单机游戏", tag: "红警,单机游戏,怀旧" }
                ]
              }
            ]
          }
        }
      }
    }
  };

  vm.runInNewContext(bridgeSrc, sandbox);
  const netMsg = posted.find(m => m.__feedsieve === "NET_META");
  assert.ok(netMsg, "搜索页 SSR 应自动发出 NET_META");
  assert.equal(netMsg.items.length, 1);
  assert.equal(netMsg.items[0].videoId, "BV8700000001");
  assert.equal(netMsg.items[0].title, "测试红警实况");
  assert.equal(netMsg.items[0].duration, 7268);
  assert.equal(netMsg.items[0].tname, "单机游戏");
  assert.deepEqual(Array.from(netMsg.items[0].tags), ["红警", "单机游戏", "怀旧"]);
});

console.log(`\n${passed} stress & fuzz tests passed.`);
