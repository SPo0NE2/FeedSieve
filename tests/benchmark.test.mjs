import assert from "node:assert/strict";
import { defaultState, validateRule, validateState } from "../extension/core/model.js";
import { compileRuleset, evaluateFeedDetailed } from "../extension/core/engine.js";

/**
 * Heavy Stress Benchmark:
 * 300 realistic Bilibili feed cards × 500 mixed rules (150 UID + 100 BV + 100 keyword/regex
 * + 50 author patterns + 50 similarity groups [3 samples each = 150 samples] + 50 numeric/tag/score rules)
 * WITH near-duplicate detection active!
 */
const rules = [];
for (let i = 0; i < 150; i += 1) {
  rules.push(validateRule({ id: `uid-${i}`, name: `UP ${i}`, action: "block", match: { authors: { uids: [String(100000 + i)] } } }));
}
for (let i = 0; i < 100; i += 1) {
  const suffix = String(i).padStart(7, "0");
  rules.push(validateRule({ id: `vid-${i}`, name: `VID ${i}`, action: i % 10 === 0 ? "allow" : "block", match: { contentIds: [`BV1aa${suffix}`] } }));
}
for (let i = 0; i < 100; i += 1) {
  rules.push(validateRule({
    id: `kw-${i}`,
    name: `KW ${i}`,
    action: "block",
    match: {
      text: {
        terms: [`营销词${i}`, `话题${i}`],
        regex: i % 4 === 0 ? [{ pattern: `第\\d+次.*套路${i}`, flags: "iu" }] : []
      }
    }
  }));
}
for (let i = 0; i < 50; i += 1) {
  rules.push(validateRule({ id: `ap-${i}`, name: `AP ${i}`, action: "block", match: { authors: { patterns: [`切片号${i}`] } } }));
}
for (let i = 0; i < 50; i += 1) {
  rules.push(validateRule({
    id: `sim-${i}`,
    name: `SIM ${i}`,
    action: "block",
    match: {
      samples: {
        positive: [
          `深度解析第${i}期某某热门事件始末全过程复盘`,
          `一口气看完某某第${i}季完整剧情解说合集`,
          `2026最新数码产品第${i}款横评开箱实测对比`
        ],
        threshold: 0.76
      }
    }
  }));
}
for (let i = 0; i < 50; i += 1) {
  rules.push(validateRule({
    id: `num-${i}`,
    name: `NUM ${i}`,
    action: "block",
    match: { tags: { include: [`冷门标签${i}`] } },
    filters: { views: { max: 5000 } }
  }));
}

const base = defaultState();
const state = validateState({
  ...base,
  settings: { ...base.settings, dedupe: { enabled: true, threshold: 0.88, windowSize: 200 } },
  rules
});

const items = [];
for (let i = 0; i < 300; i += 1) {
  items.push({
    key: `bilibili:BV1zz${String(i).padStart(7, "0")}`,
    site: "bilibili",
    scope: "home",
    videoId: i < 20 ? `BV1aa${String(i).padStart(7, "0")}` : `BV1zz${String(i).padStart(7, "0")}`,
    title: i % 15 === 0
      ? `【4K高清】深度解析第${i % 50}期某某热门事件始末全过程复盘`
      : i % 11 === 0
        ? `测试内容包含话题${i % 100}的日常视频分享`
        : `独立开发者的第${i}个开源项目：构建高性能浏览器扩展的工程实践分享`,
    authorId: i % 9 === 0 ? String(100000 + (i % 150)) : String(900000 + i),
    authorName: i % 13 === 0 ? `热门切片号${i % 50}` : `原创作者${i}`,
    duration: 300 + (i % 1200),
    views: 1000 + i * 250,
    tname: i % 2 === 0 ? "科技" : "知识",
    tags: ["编程", "开源"],
    tagsReady: true
  });
}

// 1. Cold compile benchmark
const c0 = performance.now();
const compiled = compileRuleset(state);
const compileMs = performance.now() - c0;

// 2. Warm evaluation benchmark (10 iterations)
evaluateFeedDetailed(items, compiled); // JIT warmup
const runs = 10;
let totalMs = 0;
let lastOut;
for (let r = 0; r < runs; r += 1) {
  const t0 = performance.now();
  lastOut = evaluateFeedDetailed(items, compiled);
  totalMs += performance.now() - t0;
}
const avgMs = totalMs / runs;

console.log("=== FeedSieve v2.0 Engine Benchmark ===");
console.log(`Workload: 300 feed items × ${compiled.activeRuleCount} rules (${compiled.indexedRuleCount} O(1)-indexed) + Near-Dedupe`);
console.log(`Cold rule compilation : ${compileMs.toFixed(2)} ms`);
console.log(`Avg full-page scan    : ${avgMs.toFixed(2)} ms (blocked: ${lastOut.stats.blockedCount}, allowed: ${lastOut.stats.allowedCount}, deduped: ${lastOut.stats.dedupedCount})`);

// Strict performance budget assertion: 300 items × 500 rules must complete well under 40ms even on slow CI CPUs
assert.ok(compileMs < 100, `Compilation too slow: ${compileMs}ms`);
assert.ok(avgMs < 40, `Average 300x500 scan too slow: ${avgMs}ms`);
console.log("PASS Performance budget verified.");
