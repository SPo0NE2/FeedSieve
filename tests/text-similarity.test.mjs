import assert from "node:assert/strict";
import { toSimplified, T2S_SIZE } from "../extension/core/t2s.js";
import {
  normalizeTitle, normalizePhrase, compileTerm, matchCompiledTerm,
  validateRegexList, parseDuration, parseCompactNumber, extractEpisodeMarker, extractTitleTokens
} from "../extension/core/text.js";
import {
  stripTitleBoilerplate, buildSimilarityProfile, profileSimilarity, titleSimilarity, NearDuplicateIndex
} from "../extension/core/similarity.js";
import { prepareItem } from "../extension/core/compiler.js";

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

test("繁简归一化覆盖高频词且不影响简体和纯英文", () => {
  assert.ok(T2S_SIZE > 1200);
  assert.equal(toSimplified("遊戲測評與視頻音樂開箱實況"), "游戏测评与视频音乐开箱实况");
  assert.equal(toSimplified("Hello World 123"), "Hello World 123");
  assert.equal(normalizeTitle("【開箱測評】2026最新遊戲電腦"), normalizeTitle("【开箱测评】2026最新游戏电脑"));
});

test("英文关键词严格词边界与缩写点号防混淆", () => {
  const aiTerm = compileTerm("AI");
  const check = text => matchCompiledTerm({ phrase: normalizePhrase(text), compact: normalizeTitle(text) }, aiTerm);
  assert.equal(check("2026最强 AI 绘画教程"), true);
  assert.equal(check("用A.I.生成短视频"), true);
  assert.equal(check("【AI】自动化工作流"), true);
  assert.equal(check("Railway Station Vlog 火车站纪实"), false);
  assert.equal(check("Detailed analysis of main training pipeline"), false);
  assert.equal(check("bilibili daily vlog"), false);
});

test("中文短语抗空格和零宽字符混淆", () => {
  const term = compileTerm("微博热搜");
  const check = text => matchCompiledTerm({ phrase: normalizePhrase(text), compact: normalizeTitle(text) }, term);
  assert.equal(check("今天微\u200b博 热·搜又炸了"), true);
  assert.equal(check("今日微\ufeff博熱搜盤點"), true);
  assert.equal(check("微信公众号运营教程"), false);
});

test("安全正则校验：接受有效正则，拒绝 ReDoS 嵌套量词", () => {
  const valid = validateRegexList(["/第\\d+次.*破防/iu", "开箱|测评"]);
  assert.equal(valid.length, 2);
  assert.throws(() => validateRegexList(["/(a+)+$/"]), /回溯风险/);
  assert.throws(() => validateRegexList(["/(foo|bar)+*/"]), /回溯风险/);
  assert.throws(() => validateRegexList(["/[unclosed/"]), /语法无效/);
});

test("时长与播放量紧凑数字解析", () => {
  assert.equal(parseDuration("12:34"), 754);
  assert.equal(parseDuration("1:02:03"), 3723);
  assert.equal(parseDuration("99:99"), null);
  assert.equal(parseCompactNumber("12.3万"), 123000);
  assert.equal(parseCompactNumber("1.5亿"), 150000000);
  assert.equal(parseCompactNumber("8,560"), 8560);
  assert.equal(parseCompactNumber("3.2w"), 32000);
  assert.equal(parseCompactNumber("--"), null);
});

test("增强分集标识识别防止系列视频误去重", () => {
  assert.notEqual(extractEpisodeMarker("黑神话悟空全流程实况 P1"), extractEpisodeMarker("黑神话悟空全流程实况 P2"));
  assert.notEqual(extractEpisodeMarker("【上】深度解析量子计算"), extractEpisodeMarker("【下】深度解析量子计算"));
  assert.notEqual(extractEpisodeMarker("Rust入门教程 第1集"), extractEpisodeMarker("Rust入门教程 第2集"));
  assert.notEqual(extractEpisodeMarker("荒野求生 S01E01 野外建房"), extractEpisodeMarker("荒野求生 S01E02 野外建房"));
  assert.notEqual(extractEpisodeMarker("冰岛自驾游记（1）"), extractEpisodeMarker("冰岛自驾游记（2）"));
  assert.equal(extractEpisodeMarker("第一集"), extractEpisodeMarker("第1集"));
});

test("噪词剥离加权相似度：区分同模板无关视频，召回换前缀搬运视频", () => {
  // Two UNRELATED videos sharing heavy Bilibili clickbait templates
  const unrelatedA = "【4K完整版】一口气看完！2026全网最全深度解析量子力学的发展历史，太强了建议收藏";
  const unrelatedB = "【4K完整版】一口气看完！2026全网最全深度解析宋朝经济的商业变革，太强了建议收藏";
  const unrelatedSim = titleSimilarity(unrelatedA, unrelatedB);
  assert.ok(unrelatedSim < 0.45, `Expected unrelated template titles sim < 0.45, got ${unrelatedSim}`);

  // Two REUPLOAD / SAME TOPIC videos with different quality prefixes & Traditional Chinese
  const sameA = "【4K60帧】周杰伦《晴天》演唱会现场神级合唱";
  const sameB = "【高清純享】周杰倫《晴天》演唱會現場神級合唱（無水印）";
  const sameSim = titleSimilarity(sameA, sameB);
  assert.ok(sameSim >= 0.85, `Expected same-content reupload sim >= 0.85, got ${sameSim}`);

  // Mathematical upper-bound pruning should return 0 quickly when lengths diverge wildly
  const pShort = buildSimilarityProfile("Rust 内存安全");
  const pLong = buildSimilarityProfile("Rust 内存安全与所有权机制以及生命周期在大型异步高并发服务端架构中的工程实践深度指南全集");
  assert.equal(profileSimilarity(pShort, pLong, 0.8), 0);
});

test("NearDuplicateIndex：O(1) 编号判重 + 倒排索引近重复 + 保留不同分集", () => {
  const index = new NearDuplicateIndex(50);
  const first = prepareItem({ key: "1", site: "bilibili", videoId: "BV1111111111", title: "从零手写一个 TypeScript 编译器核心原理讲解" });
  index.add(first);

  // Exact ID dup
  const dupId = prepareItem({ key: "2", site: "bilibili", videoId: "bv1111111111", title: "完全不同标题" });
  assert.ok(index.findDuplicate(dupId, 0.88));

  // Near-duplicate reupload
  const dupTitle = prepareItem({ key: "3", site: "bilibili", videoId: "BV2222222222", title: "【4K高清】從零手寫一個 TypeScript 編譯器核心原理講解" });
  assert.ok(index.findDuplicate(dupTitle, 0.85));

  // Different episode should NOT be flagged as duplicate
  const ep1 = prepareItem({ key: "4", site: "bilibili", videoId: "BV3333333333", title: "艾尔登法环无伤全Boss速通实况 P1" });
  const ep2 = prepareItem({ key: "5", site: "bilibili", videoId: "BV4444444444", title: "艾尔登法环无伤全Boss速通实况 P2" });
  index.add(ep1);
  assert.equal(index.findDuplicate(ep2, 0.8), null);
});

test("extractTitleTokens 提取可点选词块胶囊并去重过滤纯数字", () => {
  const tokens = extractTitleTokens("【深度实测】2026 用 AI 写 Rust 编译器《从零开始》#开源项目#");
  assert.ok(tokens.includes("深度实测"));
  assert.ok(tokens.includes("从零开始"));
  assert.ok(tokens.includes("开源项目"));
  assert.ok(tokens.includes("AI"));
  assert.ok(tokens.includes("Rust"));
  assert.ok(!tokens.includes("2026"));
});

console.log(`\n${passed} text & similarity tests passed.`);
