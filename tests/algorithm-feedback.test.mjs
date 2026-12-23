import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import { defaultState, validateRule, validateState } from "../extension/core/model.js";
import { evaluateFeed, scoreWithLearner, trainLearner } from "../extension/core/engine.js";
import { resolveZoneName, zoneNameFromTid, parentZoneOf } from "../extension/core/bilibili-zones.js";
import { applyCommand } from "../extension/core/commands.js";
import { triggerNativeDislike } from "../extension/content/dislike-feedback.js";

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

await test("纯算法对抗矩阵：编号曲目/全收录/纯金句歌单 + 全集爽文漫剧，同时保护深度解析与正常视频", () => {
  const state = defaultState();

  const mustBlock = [
    // Numbered tracklist without 《》
    { key: "a1", site: "bilibili", scope: "home", videoId: "BV1a00000001", title: "01.清明雨上 02.素颜 03.断桥残雪 04.雅俗共赏", duration: 1400, views: 80000, danmaku: 300 },
    // Explicit full collection phrase
    { key: "a2", site: "bilibili", scope: "home", videoId: "BV1a00000002", title: "周杰伦经典全收录 无损音质 40分钟连播", duration: 2400, views: 120000, danmaku: 450 },
    // Standalone poetic quote playlist (>=12m + low views / near-zero danmaku)
    { key: "a3", site: "bilibili", scope: "home", videoId: "BV1a00000003", title: "“后来我们连再见都没好好说”", duration: 1080, views: 4200, danmaku: 0 },
    // 【全集】 + shuangwen cue (>=40m)
    { key: "a4", site: "bilibili", scope: "home", videoId: "BV1a00000004", title: "【全集】末世降临，我囤了百亿物资打造安全屋", duration: 5400, views: 180000, danmaku: 400 },
    { key: "a5", site: "bilibili", scope: "home", videoId: "BV1a00000005", title: "【完整合集】重生之无敌宗门系统觉醒", duration: 3100, views: 90000, danmaku: 210 }
  ];

  // Enable pack-long-recap to test full built-in pure-algorithm stack
  const recapRule = { id: "pack-long-recap", name: "超长多季漫剧", action: "block", match: { heuristics: ["long-recap-spam"] } };
  const fullState = makeState([...state.rules, recapRule], { watchTimeShield: { enabled: true, preset: "balanced" } });

  const blockRes = evaluateFeed(mustBlock, fullState);
  mustBlock.forEach((item, idx) => {
    assert.equal(blockRes[idx].action, "block", `应拦截对抗样本：${item.title}`);
  });

  const mustKeep = [
    // Deep analysis with 【1-3季】 prefix MUST be protected
    { key: "k1", site: "bilibili", scope: "home", videoId: "BV1k00000001", title: "【1-3季】绝命毒师 深度解析与人物弧光分析", duration: 2520, views: 450000, danmaku: 1800, likes: 22000 },
    // Short standalone poetic quote (<12m) MUST NOT be blocked
    { key: "k2", site: "bilibili", scope: "home", videoId: "BV1k00000002", title: "“后来我们连再见都没好好说”", duration: 200, views: 4200, danmaku: 0 },
    // High-view normal video with standalone quote MUST NOT be blocked
    { key: "k3", site: "bilibili", scope: "home", videoId: "BV1k00000003", title: "“那年夏天的风终究吹散了所有人”", duration: 1080, views: 350000, danmaku: 1200, likes: 18000 },
    // Numbered tutorial list MUST NOT be blocked
    { key: "k4", site: "bilibili", scope: "home", videoId: "BV1k00000004", title: "01.环境搭建 02.核心原理 03.工程实战 完整教程", duration: 2400, views: 120000, danmaku: 500, likes: 6200 },
    // Full series public lecture MUST NOT be blocked
    { key: "k5", site: "bilibili", scope: "home", videoId: "BV1k00000005", title: "【全集】MIT 线性代数公开课完整版", duration: 9000, views: 42000, danmaku: 380, likes: 2400 }
  ];

  const keepRes = evaluateFeed(mustKeep, fullState);
  mustKeep.forEach((item, idx) => {
    assert.equal(keepRes[idx].action, "keep", `不应误杀正常/深度内容：${item.title} (${keepRes[idx].reason})`);
  });
});

await test("时长套利反制引擎：时长归一化高互动保护（放行优质中腰部长视频）+ 极低点赞率 Trigger 4 精准拦截", () => {
  const pureShield = makeState([], { watchTimeShield: { enabled: true, preset: "balanced" } });

  const engagingMidLong = [
    // 32 min, 2.8w views, 95 dm, 1100 likes (3.93% like rate) -> KEEP!
    { key: "g1", site: "bilibili", scope: "home", videoId: "BV2g00000001", title: "《红警2》冰天雪地 1v7 冷酷电脑极限防守", duration: 1920, views: 28000, danmaku: 95, likes: 1100 },
    // 45 min, 3.2w views, 260 dm (0.81%, 5.78 dm/min), likes unknown (DOM-only) -> KEEP!
    { key: "g2", site: "bilibili", scope: "home", videoId: "BV2g00000002", title: "艾尔登法环 无伤全Boss挑战记录", duration: 2700, views: 32000, danmaku: 260 },
    // 28 min, 2.2w views, 90 dm (0.41%, 3.2 dm/min), 550 likes (2.5%) -> KEEP!
    { key: "g3", site: "bilibili", scope: "home", videoId: "BV2g00000003", title: "峡谷之巅上单对线复盘实录", duration: 1680, views: 22000, danmaku: 90, likes: 550 }
  ];
  const keepRes = evaluateFeed(engagingMidLong, pureShield);
  engagingMidLong.forEach((it, i) => {
    assert.equal(keepRes[i].action, "keep", `高互动中腰部长视频应被保护：${it.title} (${keepRes[i].reason})`);
  });

  const passiveSpam = [
    // Trigger 4: >= 5w views (passes low-view check) BUT 0.19% like rate + 0.10% dm rate -> BLOCK!
    { key: "p1", site: "bilibili", scope: "home", videoId: "BV2p00000001", title: "无关键词纯挂机背景音频", duration: 2100, views: 80000, danmaku: 80, likes: 150 },
    // 40 min, 4w views, 180 dm (song-name spam), ONLY 120 likes (0.3% like rate) -> BLOCK!
    { key: "p2", site: "bilibili", scope: "home", videoId: "BV2p00000002", title: "无关键词歌单测试", duration: 2400, views: 40000, danmaku: 180, likes: 120 },
    // 4.5h AI comic dump with 15k views & 92 dm (only 0.34 dm/min!) -> MUST NOT spoof strongEngagement -> BLOCK!
    { key: "p3", site: "bilibili", scope: "home", videoId: "BV2p00000003", title: "超长无前缀漫剧测试", duration: 16280, views: 15000, danmaku: 92 },
    // Cold-start <1.5w views even with moderate likes -> BLOCK!
    { key: "p4", site: "bilibili", scope: "home", videoId: "BV2p00000004", title: "冷启长视频", duration: 2200, views: 4500, danmaku: 20, likes: 180 }
  ];
  const blockRes = evaluateFeed(passiveSpam, pureShield);
  passiveSpam.forEach((it, i) => {
    assert.equal(blockRes[i].action, "block", `挂机低质长视频应被拦截：${it.title}`);
    assert.equal(blockRes[i].ruleId, "system-watchtime-shield");
  });
});

await test("单类屏蔽防漂移 + 同屏对比负采样：仅点 3 次屏蔽（0 次放行）也能精准拦截歌单且不误杀【方括号】正常视频", () => {
  let model = defaultState().settings.learner;
  const keptOnScreen = [
    { videoId: "BV3k00000001", title: "【红警2】冰天雪地极限翻盘", authorName: "红警大湿", duration: 1100, views: 180000, danmaku: 620, likes: 7800, tname: "单机游戏", tags: ["红警"] },
    { videoId: "BV3k00000002", title: "【PVZ杂交版】无尽模式冲关", authorName: "植物玩家", duration: 1320, views: 140000, danmaku: 480, likes: 6200, tname: "单机游戏", tags: ["植物大战僵尸"] }
  ];

  const blockedClicks = [
    { videoId: "BV3b00000001", title: "【emo】“淤青是不会消失的”", authorName: "听风歌单", duration: 2150, views: 8900, danmaku: 2, likes: 60, tname: "音乐综合", tags: ["歌单", "伤感"] },
    { videoId: "BV3b00000002", title: "【古风】“虚度浮生一场梦”", authorName: "清越音乐", duration: 2340, views: 6400, danmaku: 3, likes: 45, tname: "音乐综合", tags: ["歌单", "古风"] },
    { videoId: "BV3b00000003", title: "【伤感】“熬过这个冬天就好了”", authorName: "蓝调BGM", duration: 2080, views: 7200, danmaku: 1, likes: 50, tname: "音乐综合", tags: ["歌单", "emo"] }
  ];

  // ONLY positive (+1) clicks, ZERO manual keep clicks!
  for (const item of blockedClicks) {
    model = trainLearner(model, item, 1, { contrastiveItems: keptOnScreen, incrementFeedback: true });
  }

  assert.equal(model.blockCount, 3);
  assert.equal(model.keepCount, 0);
  assert.ok(model.bias <= -0.25, `单类训练偏置不应正漂移，当前 bias=${model.bias}`);
  assert.ok((model.weights["tpl:bracket-prefix"] || 0) <= 0.45, `泛化方括号前缀权重应被对比抵消/封顶，当前=${model.weights["tpl:bracket-prefix"]}`);

  // Also test blocking 3 high-view normal-engagement videos: views:>=20w / dmrate:normal / likerate:high MUST stay strictly capped (<= 0.30)!
  let popModel = defaultState().settings.learner;
  for (let i = 1; i <= 3; i += 1) {
    popModel = trainLearner(popModel, {
      videoId: `BV3p0000000${i}`, title: `某热门话题 ${i}`, duration: 600, views: 500000, danmaku: 2000, likes: 30000, tags: ["特定话题"]
    }, 1, { contrastiveItems: keptOnScreen });
  }
  assert.ok((popModel.weights["views:>=20w"] || 0) <= 0.25, `views:>=20w 正权重应严格封顶，当前=${popModel.weights["views:>=20w"]}`);
  assert.ok((popModel.weights["dmrate:normal"] || 0) <= 0.3, `dmrate:normal 正权重应严格封顶，当前=${popModel.weights["dmrate:normal"]}`);
  assert.ok((popModel.weights["likerate:high"] || 0) <= 0.2, `likerate:high 正权重应严格封顶，当前=${popModel.weights["likerate:high"]}`);

  // Unseen songlist with brand new title & UP -> BLOCKED
  const unseenSpam = {
    scope: "home", videoId: "BV3u00000001", title: "【深夜】“风吹过夏天的尽头”", authorName: "星河歌单",
    duration: 2250, views: 5800, danmaku: 2, likes: 40, tname: "音乐综合", tags: ["歌单", "怀旧"]
  };
  const spamScore = scoreWithLearner(unseenSpam, model);
  assert.equal(spamScore.matched, true, `陌生同类歌单应命中模型，prob=${spamScore?.prob}`);

  // Unseen 【】 bracket gameplay & comedy videos -> KEPT!
  const unseenGood1 = {
    scope: "home", videoId: "BV3u00000002", title: "【红警2】核弹井防守 1v7", authorName: "新红警UP",
    duration: 1850, views: 35000, danmaku: 140, likes: 1400, tname: "单机游戏", tags: ["红警"]
  };
  const unseenGood2 = {
    scope: "home", videoId: "BV3u00000003", title: "【搞笑】室友半夜偷吃泡面翻车现场", authorName: "快乐源泉",
    duration: 480, views: 42000, danmaku: 130, likes: 1900, tname: "搞笑", tags: ["搞笑"]
  };
  const goodScore1 = scoreWithLearner(unseenGood1, model);
  const goodScore2 = scoreWithLearner(unseenGood2, model);
  assert.equal(goodScore1.matched, false, `【红警2】不应被单类模型误杀，prob=${goodScore1?.prob}`);
  assert.equal(goodScore2.matched, false, `【搞笑】不应被单类模型误杀，prob=${goodScore2?.prob}`);
});

await test("原子命令 RECORD_DISLIKED_VIDEO / UNDO_DISLIKED_VIDEO：多条不喜欢自动收敛为 1 条规则并支持完整撤销", () => {
  let state = defaultState();
  const initialCount = state.rules.length;
  const keptCtx = [{ videoId: "BV4k00000001", title: "【红警】正常视频", duration: 700, views: 200000, danmaku: 600 }];

  for (let i = 1; i <= 3; i += 1) {
    const res = applyCommand(state, {
      type: "RECORD_DISLIKED_VIDEO",
      videoId: `BV4d0000000${i}`,
      item: {
        videoId: `BV4d0000000${i}`,
        title: `【emo】测试歌单 ${i}`,
        authorName: "某歌单",
        duration: 2100,
        views: 5000,
        danmaku: 2
      },
      feedbackSent: i <= 2,
      contrastiveItems: keptCtx
    });
    state = res.state;
  }

  // Must create ONLY ONE consolidated rule instead of 3 cluttered single-BV rules!
  assert.equal(state.rules.length, initialCount + 1);
  const tidyRule = state.rules.find(r => r.id === "quick-disliked-videos");
  assert.ok(tidyRule);
  assert.deepEqual(tidyRule.match.contentIds, ["BV4d00000001", "BV4d00000002", "BV4d00000003"]);
  assert.equal(state.settings.learner.blockCount, 3);
  assert.equal(state.settings.learner.feedbackSent, 2);

  // Undo 1 item -> keeps 2 IDs & rolls back learner with keepCount=1
  state = applyCommand(state, {
    type: "UNDO_DISLIKED_VIDEO",
    videoId: "BV4d00000002",
    item: { videoId: "BV4d00000002", title: "【emo】测试歌单 2", duration: 2100, views: 5000, danmaku: 2 }
  }).state;
  assert.deepEqual(state.rules.find(r => r.id === "quick-disliked-videos").match.contentIds, ["BV4d00000001", "BV4d00000003"]);
  assert.equal(state.settings.learner.keepCount, 1);

  // Undo remaining 2 -> deletes tidy rule completely
  state = applyCommand(state, { type: "UNDO_DISLIKED_VIDEO", videoId: "BV4d00000001" }).state;
  state = applyCommand(state, { type: "UNDO_DISLIKED_VIDEO", videoId: "BV4d00000003" }).state;
  assert.equal(state.rules.find(r => r.id === "quick-disliked-videos"), undefined);
});

await test("原生不感兴趣反馈模块：悬停唤醒隐藏按钮 + 优先选择「不想看此类」+ 未登录诚实降级不虚报", async () => {
  // Minimal DOM mock supporting mouseenter visibility toggle, popover options, and overlay verification
  const makeEl = ({ text = "", visible = false, classes = [], onClick = null } = {}) => {
    const el = {
      isConnected: true,
      textContent: text,
      children: [],
      _visible: visible,
      _classes: new Set(classes),
      _listeners: new Map(),
      addEventListener(ev, fn) { this._listeners.set(ev, fn); },
      dispatchEvent(ev) { this._listeners.get(ev.type)?.(ev); },
      getBoundingClientRect() { return this._visible ? { width: 24, height: 24 } : { width: 0, height: 0 }; },
      closest() { return null; },
      click() { onClick?.(el); }
    };
    return el;
  };

  const origMouseEvent = globalThis.MouseEvent;
  const origGetComputedStyle = globalThis.getComputedStyle;
  globalThis.MouseEvent = class MockMouseEvent { constructor(type) { this.type = type; } };
  globalThis.getComputedStyle = el => ({ display: el._visible ? "block" : "none", visibility: el._visible ? "visible" : "hidden" });

  try {
    // Scenario 1: Hover reveals trigger -> click opens popover with generic + category options -> chooses category option -> confirms overlay
    let popoverNodes = [];
    const overlay1 = makeEl({ visible: false });
    const optGeneric = makeEl({ text: "不感兴趣", visible: true });
    let chosenOption = "";
    const optCategory = makeEl({
      text: "不想看此类内容",
      visible: true,
      onClick() { chosenOption = "不想看此类内容"; overlay1._visible = true; }
    });
    const trigger1 = makeEl({
      visible: false,
      onClick() { popoverNodes = [optGeneric, optCategory]; }
    });
    const wrap1 = makeEl({ visible: true });
    wrap1.addEventListener("mouseenter", () => { trigger1._visible = true; });
    const card1 = {
      isConnected: true,
      dispatchEvent() {},
      querySelector(sel) {
        if (sel === ".bili-video-card__wrap") return wrap1;
        if (sel === ".bili-video-card__info--no-interest") return trigger1;
        if (sel === ".bili-video-card__no-interest") return overlay1;
        return null;
      }
    };
    const doc1 = {
      querySelectorAll(sel) {
        return sel === ".bili-popover li" ? popoverNodes : [];
      }
    };

    const res1 = await triggerNativeDislike(card1, doc1);
    assert.equal(res1.sent, true);
    assert.equal(res1.verified, true);
    assert.equal(res1.label, "不想看此类内容");
    assert.equal(chosenOption, "不想看此类内容");

    // Scenario 2: Logged-out card where `.bili-video-card__info--no-interest` stays display:none after hover -> MUST report sent=false honestly!
    const triggerHidden = makeEl({ visible: false });
    const wrapHidden = makeEl({ visible: true });
    const cardHidden = {
      isConnected: true,
      dispatchEvent() {},
      querySelector(sel) {
        if (sel === ".bili-video-card__wrap") return wrapHidden;
        if (sel === ".bili-video-card__info--no-interest") return triggerHidden;
        return null;
      }
    };
    const docEmpty = { querySelectorAll() { return []; } };
    const res2 = await triggerNativeDislike(cardHidden, docEmpty);
    assert.equal(res2.sent, false);
    assert.match(res2.reason, /未登录/);

    // Scenario 3: Definitely logged-out Bilibili session (cookie without DedeUserID) MUST 0ms fast-exit without clicking trigger!
    let triggerClickedWhenLoggedOut = false;
    const triggerVisible = makeEl({ visible: true, onClick() { triggerClickedWhenLoggedOut = true; } });
    const cardLoggedOut = {
      isConnected: true,
      dispatchEvent() {},
      querySelector(sel) { return sel === ".bili-video-card__info--no-interest" ? triggerVisible : null; }
    };
    const docLoggedOut = {
      cookie: "buvid3=abc123; b_nut=1700000000",
      location: { hostname: "www.bilibili.com" },
      querySelector(sel) { return sel.includes("header-login-entry") ? {} : null; },
      querySelectorAll() { return []; }
    };
    const t0 = Date.now();
    const res3 = await triggerNativeDislike(cardLoggedOut, docLoggedOut);
    assert.equal(res3.sent, false);
    assert.equal(triggerClickedWhenLoggedOut, false, "未登录时不得误点 B 站原生按钮诱发登录弹窗");
    assert.ok(Date.now() - t0 < 50, "未登录应 0ms 快速返回");
    assert.match(res3.reason, /未登录/);
  } finally {
    globalThis.MouseEvent = origMouseEvent;
    globalThis.getComputedStyle = origGetComputedStyle;
  }
});

await test("0ms 网络层 page-bridge.js 与核心引擎一致性：首屏前直接剔除垃圾并保护高互动中腰部长视频", async () => {
  const bridgeSrc = fs.readFileSync(BRIDGE_PATH, "utf8");
  const posted = [];
  const listeners = [];

  const feedItems = [
    // 1. Numbered tracklist -> 0ms fast music block
    { bvid: "BV5000000001", title: "01.清明雨上 02.素颜 03.断桥残雪", duration: 1500, owner: { mid: 1, name: "某UP" }, stat: { view: 90000, danmaku: 300, like: 3200 } },
    // 2. 【全集】 + shuangwen -> 0ms fast recap block
    { bvid: "BV5000000002", title: "【全集】末世降临系统觉醒打造安全屋", duration: 4800, owner: { mid: 2, name: "漫剧君" }, stat: { view: 120000, danmaku: 200, like: 2000 } },
    // 3. Trigger 4 ultra-low like ratio -> 0ms shield block
    { bvid: "BV5000000003", title: "纯挂机背景白噪音", duration: 2200, owner: { mid: 3, name: "普通号" }, stat: { view: 80000, danmaku: 60, like: 120 } },
    // 4. Legitimate high-engagement mid-size 32-min gameplay -> MUST SURVIVE!
    { bvid: "BV5000000004", title: "《红警2》冰天雪地 1v7 极限防守", duration: 1920, owner: { mid: 4, name: "红警玩家" }, stat: { view: 28000, danmaku: 95, like: 1100 } },
    // 5. Deep analysis with 【1-3季】 -> MUST SURVIVE!
    { bvid: "BV5000000005", title: "【1-3季】绝命毒师深度解析与人物弧光", duration: 2600, owner: { mid: 5, name: "影评人" }, stat: { view: 420000, danmaku: 1600, like: 21000 } }
  ];

  const fakeResponse = payload => ({
    ok: true,
    status: 200,
    statusText: "OK",
    headers: new Headers({ "content-type": "application/json; charset=utf-8" }),
    clone() { return fakeResponse(JSON.parse(JSON.stringify(payload))); },
    async json() { return payload; }
  });

  const sandbox = {
    window: null,
    document: { readyState: "complete", addEventListener() {} },
    XMLHttpRequest: function MockXHR() {},
    Response,
    Headers,
    setTimeout: () => 0,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    RegExp,
    JSON
  };
  sandbox.XMLHttpRequest.prototype = { open() {}, send() {} };
  sandbox.window = {
    location: { origin: "https://www.bilibili.com", hostname: "www.bilibili.com", pathname: "/" },
    addEventListener(type, fn) { if (type === "message") listeners.push(fn); },
    postMessage(msg) { posted.push(msg); },
    fetch: async () => fakeResponse({ code: 0, data: { item: JSON.parse(JSON.stringify(feedItems)) } })
  };
  vm.runInNewContext(bridgeSrc, sandbox);

  // Deliver NET_CONFIG matching default v2.6.0 pure-algorithm stack
  const cfgMsg = {
    source: sandbox.window,
    origin: "https://www.bilibili.com",
    data: {
      __feedsieve: "NET_CONFIG",
      config: {
        enabled: true,
        harvest: true,
        preFilter: true,
        scopes: { home: true, search: false, related: false, popular: false },
        promotionCategories: ["ad", "live", "match"],
        watchTimeShield: defaultState().settings.watchTimeShield,
        fastHeuristics: { music: true, recap: true },
        learner: { enabled: false },
        allowIds: [],
        allowUids: [],
        blockIds: [],
        blockUids: []
      }
    }
  };
  listeners.forEach(fn => fn(cfgMsg));

  const resp = await sandbox.window.fetch("https://api.bilibili.com/x/web-interface/wbi/index/top/feed/rcmd?fresh_idx=1");
  const body = await resp.json();
  const keptIds = body.data.item.map(x => x.bvid);
  assert.deepEqual(keptIds, ["BV5000000004", "BV5000000005"]);

  const preMsg = posted.find(m => m.__feedsieve === "NET_PREFILTERED");
  assert.ok(preMsg);
  assert.deepEqual(Array.from(preMsg.items, x => x.videoId), ["BV5000000001", "BV5000000002", "BV5000000003"]);
});

await test("多类目分区与 tid 校准：动画(同人·手书/综合)、舞蹈(颜值·网红舞)、运动独立大区、音乐与动物圈准确路由", () => {
  // Verify live-calibrated tid -> tname & parent zone mappings
  assert.equal(zoneNameFromTid(47), "同人·手书");
  assert.equal(parentZoneOf("短片·手书"), "动画"); // backwards-compat alias
  assert.equal(resolveZoneName("综合", 27), "动画综合");
  assert.equal(resolveZoneName("综合", 206), "资讯综合");
  assert.equal(zoneNameFromTid(255), "颜值·网红舞");
  assert.equal(parentZoneOf("手势·网红舞"), "舞蹈"); // backwards-compat alias
  assert.equal(zoneNameFromTid(243), "乐评盘点");
  assert.equal(zoneNameFromTid(244), "音乐教学");
  assert.equal(zoneNameFromTid(265), "AI音乐");
  assert.equal(zoneNameFromTid(221), "野生动物");
  assert.equal(zoneNameFromTid(222), "小宠异宠");
  assert.equal(zoneNameFromTid(236), "竞技体育");
  assert.equal(zoneNameFromTid(238), "运动综合");
  assert.equal(parentZoneOf("篮球"), "运动");
  assert.equal(parentZoneOf("日常"), "生活");

  // Block [动画] catches tid=47 同人·手书 and tid=27 综合, WITHOUT catching tid=206 资讯综合
  const animeRuleState = makeState([
    { id: "z-anime", name: "屏蔽动画区", action: "block", match: { tags: { include: ["动画"], mode: "any" } } }
  ], { watchTimeShield: { enabled: false }, dedupe: { enabled: false } });
  const animeRes = evaluateFeed([
    { key: "an1", site: "bilibili", scope: "home", videoId: "BV6000000001", title: "手书作品", tid: 47, tname: "同人·手书" },
    { key: "an2", site: "bilibili", scope: "home", videoId: "BV6000000002", title: "动画综合作品", tid: 27, tname: "综合" },
    { key: "in1", site: "bilibili", scope: "home", videoId: "BV6000000003", title: "社会资讯视频", tid: 206, tname: "综合" }
  ], animeRuleState);
  assert.equal(animeRes[0].action, "block");
  assert.equal(animeRes[1].action, "block");
  assert.equal(animeRes[2].action, "keep");

  // Block [生活] MUST NOT swallow [运动], and Block [手机游戏] MUST NOT touch [单机游戏]
  const splitRuleState = makeState([
    { id: "z-life", name: "屏蔽生活区", action: "block", match: { tags: { include: ["生活"], mode: "any" } } },
    { id: "z-dance", name: "屏蔽舞蹈区", action: "block", match: { tags: { include: ["舞蹈"], mode: "any" } } },
    { id: "z-mobile", name: "仅屏蔽手游", action: "block", match: { tags: { include: ["手机游戏"], mode: "any" } } }
  ], { watchTimeShield: { enabled: false }, dedupe: { enabled: false } });
  const splitRes = evaluateFeed([
    { key: "lf1", site: "bilibili", scope: "home", videoId: "BV6100000001", title: "日常Vlog", tid: 21, tname: "日常" },
    { key: "sp1", site: "bilibili", scope: "home", videoId: "BV6100000002", title: "跑酷锦标赛", tid: 236, tname: "竞技体育" },
    { key: "dn1", site: "bilibili", scope: "home", videoId: "BV6100000003", title: "网红舞", tid: 255, tname: "颜值·网红舞" },
    { key: "gm1", site: "bilibili", scope: "home", videoId: "BV6100000004", title: "手游抽卡", tid: 172, tname: "手机游戏" },
    { key: "gm2", site: "bilibili", scope: "home", videoId: "BV6100000005", title: "红警实况", tid: 17, tname: "单机游戏" }
  ], splitRuleState);
  assert.equal(splitRes[0].action, "block");
  assert.equal(splitRes[1].action, "keep");
  assert.equal(splitRes[2].action, "block");
  assert.equal(splitRes[3].action, "block");
  assert.equal(splitRes[4].action, "keep");
});

await test("多类目纯算法零误杀防线：影视拉片/游戏对比/新番盘点/趣味科普/科技新闻均放行，真实垃圾仍拦截", () => {
  const base = defaultState();
  const fullAlgState = makeState([
    ...base.rules,
    { id: "pack-long-recap", name: "超长漫剧", action: "block", match: { heuristics: ["long-recap-spam"] } },
    { id: "pack-clickbait", name: "营销号", action: "block", match: { heuristics: ["clickbait-marketing"] } }
  ], { watchTimeShield: { enabled: true, preset: "balanced" } });

  const nonMusicSafe = [
    // 3 《》 titles in Film / Game / Anime analysis MUST NOT trigger preset-music
    { key: "s1", site: "bilibili", scope: "home", videoId: "BV6200000001", title: "《霸王别姬》《活着》《大红灯笼高高挂》华语影史三大巅峰深度拉片", duration: 2280, views: 320000, danmaku: 1400, likes: 18000, tname: "影视杂谈" },
    { key: "s2", site: "bilibili", scope: "home", videoId: "BV6200000002", title: "《黑神话》《只狼》《艾尔登法环》三大动作游戏Boss设计对比", duration: 1680, views: 410000, danmaku: 2100, likes: 24000, tname: "单机游戏" },
    { key: "s3", site: "bilibili", scope: "home", videoId: "BV6200000003", title: "《葬送的芙莉莲》《迷宫饭》《药屋少女》新番年度盘点", duration: 1560, views: 280000, danmaku: 1100, likes: 16000, tname: "动漫杂谈" },
    // Science documentary 【全4集】 MUST NOT trigger long-recap-spam
    { key: "s4", site: "bilibili", scope: "home", videoId: "BV6200000004", title: "（1080P+）《趣味科普》【全4集】", duration: 10259, views: 586644, danmaku: 992, likes: 6942, tname: "科学探索" },
    // Low-view deep film essay (拉片) & hard science (科普/拆解) protected by COURSE_PROTECT_RE
    { key: "s5", site: "bilibili", scope: "home", videoId: "BV6200000005", title: "84分钟沉浸《坠入》色彩美学 导演思维万字拉片", duration: 5059, views: 745, danmaku: 0, likes: 25, tname: "影视剪辑" },
    { key: "s6", site: "bilibili", scope: "home", videoId: "BV6200000006", title: "【硬核科普】从芯片光刻机到EUV原理全拆解", duration: 2400, views: 18000, danmaku: 65, likes: 920, tname: "科学科普" },
    // Serious tech/medical news mentioning "震惊世界科技和医学两界" MUST NOT trigger clickbait-marketing
    { key: "s7", site: "bilibili", scope: "home", videoId: "BV6200000007", title: "我国首个脑机接口指导价发布，震惊世界科技和医学两界", duration: 165, views: 1475499, danmaku: 39378, likes: 158982, tname: "计算机技术" }
  ];
  const safeRes = evaluateFeed(nonMusicSafe, fullAlgState);
  nonMusicSafe.forEach((it, i) => {
    assert.equal(safeRes[i].action, "keep", `多类目正常内容不应误杀：${it.title} (${safeRes[i].reason})`);
  });

  const nonMusicSpam = [
    // Real VTuber 1.7h recording with ultra-low 0.009% danmaku density
    { key: "b1", site: "bilibili", scope: "home", videoId: "BV6300000001", title: "【录播】超多人喜欢的一期", duration: 6289, views: 174042, danmaku: 15, likes: 3705, tname: "日常" },
    // Real 8.5h AI shuangwen matchmaking recap
    { key: "b2", site: "bilibili", scope: "home", videoId: "BV6300000002", title: "【加长版】从相亲开始逆袭，系统教我俘获美人心！", duration: 30640, views: 636, danmaku: 0, likes: 2, tname: "影视剪辑" },
    // True sensational clickbait
    { key: "b3", site: "bilibili", scope: "home", videoId: "BV6300000003", title: "震惊！全网疯传的真相大白了！", duration: 180, views: 32000, danmaku: 40, likes: 300, authorName: "热点观察室" }
  ];
  const spamRes = evaluateFeed(nonMusicSpam, fullAlgState);
  nonMusicSpam.forEach((it, i) => {
    assert.equal(spamRes[i].action, "block", `真实垃圾内容应拦截：${it.title}`);
  });
});

await test("跨类目本地自学习模型泛化：虚拟主播/手游抽卡/美妆穿搭/财经股票 4 类非歌单标签 3 次标记即生效且跨类目零误杀", () => {
  const categories = {
    vtuber: [
      { scope: "home", videoId: "BV7000000001", title: "虚拟主播直播翻车名场面切片", authorName: "某某VUP切片", duration: 320, views: 45000, danmaku: 210, likes: 1800, tname: "日常", tags: ["虚拟主播", "直播切片", "VUP"] },
      { scope: "home", videoId: "BV7000000002", title: "杂谈回爆笑瞬间高能剪辑", authorName: "星空录播切片", duration: 410, views: 38000, danmaku: 190, likes: 1600, tname: "日常", tags: ["虚拟主播", "直播切片", "虚拟UP主"] },
      { scope: "home", videoId: "BV7000000003", title: "歌回破防现场合集录播", authorName: "日常搬运切片", duration: 540, views: 29000, danmaku: 130, likes: 1100, tname: "日常", tags: ["虚拟主播", "直播切片", "录播"] },
      { scope: "home", videoId: "BV7000000004", title: "全新陌生虚拟主播直播高能回", authorName: "新站切片", duration: 360, views: 51000, danmaku: 220, likes: 2000, tname: "日常", tags: ["虚拟主播", "直播切片", "VUP"] }
    ],
    gacha: [
      { scope: "home", videoId: "BV7100000001", title: "新卡池648十连抽卡实况出金了", authorName: "非酋抽卡君", duration: 480, views: 82000, danmaku: 340, likes: 3200, tname: "手机游戏", tags: ["原神", "抽卡", "氪金"] },
      { scope: "home", videoId: "BV7100000002", title: "满命满精需要多少原石实测", authorName: "提瓦特欧皇", duration: 520, views: 94000, danmaku: 410, likes: 3900, tname: "手机游戏", tags: ["原神", "抽卡", "手游"] },
      { scope: "home", videoId: "BV7100000003", title: "版本限定池保底玄学抽卡记录", authorName: "抽卡模拟器", duration: 410, views: 67000, danmaku: 290, likes: 2600, tname: "手机游戏", tags: ["原神", "抽卡", "十连"] },
      { scope: "home", videoId: "BV7100000004", title: "复刻池300抽战绩全记录", authorName: "新手游UP", duration: 460, views: 75000, danmaku: 310, likes: 2900, tname: "手机游戏", tags: ["原神", "抽卡", "卡池"] }
    ],
    beauty: [
      { scope: "home", videoId: "BV7200000001", title: "早八通勤清透伪素颜妆容分享", authorName: "小美爱化妆", duration: 390, views: 120000, danmaku: 400, likes: 5600, tname: "美妆护肤", tags: ["美妆", "妆容", "护肤"] },
      { scope: "home", videoId: "BV7200000002", title: "秋冬显白氛围感穿搭模板合集", authorName: "穿搭日记", duration: 340, views: 95000, danmaku: 310, likes: 4300, tname: "美妆护肤", tags: ["美妆", "穿搭", "护肤"] },
      { scope: "home", videoId: "BV7200000003", title: "新手眼妆消肿公式保姆级示范", authorName: "彩妆研究所", duration: 420, views: 110000, danmaku: 360, likes: 5100, tname: "美妆护肤", tags: ["美妆", "妆容", "眼妆"] },
      { scope: "home", videoId: "BV7200000004", title: "约会氛围感粉嫩妆容改造", authorName: "新美妆博主", duration: 370, views: 88000, danmaku: 290, likes: 4000, tname: "美妆护肤", tags: ["美妆", "妆容", "护肤"] }
    ],
    finance: [
      { scope: "home", videoId: "BV7300000001", title: "A股午评：放量拉升背后的主力意图", authorName: "老张论股", duration: 510, views: 62000, danmaku: 220, likes: 2100, tname: "财经商业", tags: ["A股", "股票", "财经"] },
      { scope: "home", videoId: "BV7300000002", title: "明天大盘怎么走？三个关键点位分析", authorName: "股市复盘笔记", duration: 600, views: 74000, danmaku: 260, likes: 2500, tname: "财经商业", tags: ["A股", "股票", "理财"] },
      { scope: "home", videoId: "BV7300000003", title: "板块轮动加速，散户如何避坑追高", authorName: "涨停观察", duration: 470, views: 58000, danmaku: 190, likes: 1900, tname: "财经商业", tags: ["A股", "股票", "财经"] },
      { scope: "home", videoId: "BV7300000004", title: "尾盘跳水信号解读与下周策略", authorName: "新财经UP", duration: 530, views: 66000, danmaku: 210, likes: 2200, tname: "财经商业", tags: ["A股", "股票", "投资"] }
    ]
  };

  const singlePlayerSafe = {
    scope: "home", videoId: "BV7900000001", title: "《红警2》冰天雪地极限翻盘实况", authorName: "红警大湿",
    duration: 720, views: 180000, danmaku: 650, likes: 8200, tname: "单机游戏", tags: ["红警", "即时战略", "单机"]
  };

  for (const [targetKey, list] of Object.entries(categories)) {
    let model = defaultState().settings.learner;
    const otherSamples = [
      ...Object.entries(categories).filter(([k]) => k !== targetKey).map(([, arr]) => arr[0]),
      singlePlayerSafe
    ];

    // Train ONLY 3 positive clicks with 3 contrastive kept cards from OTHER categories
    for (let i = 0; i < 3; i += 1) {
      model = trainLearner(model, list[i], 1, { contrastiveItems: otherSamples.slice(0, 3) });
    }

    // Unseen 4th item of target category MUST match!
    const hit = scoreWithLearner(list[3], model);
    assert.equal(hit?.matched, true, `非歌单类目 [${targetKey}] 训练 3 条后应命中陌生同类，prob=${hit?.prob}`);

    // ALL items from OTHER categories + 单机游戏 MUST BE KEPT (0% cross-category FP)!
    for (const [otherKey, otherList] of Object.entries(categories)) {
      if (otherKey === targetKey) continue;
      const sc = scoreWithLearner(otherList[3], model);
      assert.equal(sc?.matched, false, `训练 [${targetKey}] 不应误杀 [${otherKey}]，prob=${sc?.prob}`);
    }
    const spScore = scoreWithLearner(singlePlayerSafe, model);
    assert.equal(spScore?.matched, false, `训练 [${targetKey}] 不应误杀单机游戏，prob=${spScore?.prob}`);
  }
});

console.log(`\n${passed} algorithm & feedback tests passed.`);
