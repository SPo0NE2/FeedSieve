import assert from "node:assert/strict";
import { extractNetworkMetadata, buildBridgeConfig, matchFeedApi } from "../extension/core/network-parser.js";
import { mergeNetworkMetadata } from "../extension/content/bilibili.js";
import { createMetadataLoader } from "../extension/content/metadata.js";
import { defaultState, validateRule, validateState } from "../extension/core/model.js";

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

await test("网络层解析器覆盖首页/热门/相关/搜索接口并提取完整元数据", () => {
  assert.equal(matchFeedApi("https://api.bilibili.com/x/web-interface/wbi/index/top/feed/rcmd?ps=12")?.scope, "home");
  assert.equal(matchFeedApi("https://api.bilibili.com/x/web-interface/popular?pn=1")?.scope, "popular");
  assert.equal(matchFeedApi("https://api.bilibili.com/x/web-interface/wbi/search/all/v2?keyword=ai")?.scope, "search");
  assert.equal(matchFeedApi("https://api.bilibili.com/x/web-interface/archive/related?bvid=BV1xx411c7mD")?.scope, "related");

  const homePayload = {
    code: 0,
    data: {
      item: [
        {
          bvid: "BV1xx411c7mD",
          title: "深入浅出编译原理",
          owner: { mid: 8888, name: "硬核UP" },
          duration: 1200,
          stat: { view: 98000, danmaku: 1200, like: 8500 },
          pubdate: 1700000000,
          tname: "计算机技术",
          rcmd_reason: { content: "10万点赞" }
        },
        {
          bvid: "BV2xx411c7mD",
          title: "品牌推广视频",
          goto: "ad",
          is_ad: true,
          owner: { mid: 9999, name: "广告商" },
          business_info: { is_ad: true }
        }
      ]
    }
  };
  const extracted = extractNetworkMetadata("https://api.bilibili.com/x/web-interface/wbi/index/top/feed/rcmd?ps=12", homePayload);
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0].tname, "计算机技术");
  assert.equal(extracted[0].views, 98000);
  assert.equal(extracted[0].likes, 8500);
  assert.equal(extracted[1].isAd, true);
  assert.equal(extracted[1].category, "ad");

  // Search payload includes HTML-highlighted titles and comma-separated tags!
  const searchPayload = {
    code: 0,
    data: {
      result: [
        {
          result_type: "video",
          data: [
            {
              bvid: "BV3xx411c7mD",
              title: "用 <em class=\"keyword\">AI</em> 写代码",
              author: "测试者",
              mid: 555,
              typename: "科技",
              description: "详细演示过程",
              play: 15000,
              video_review: 230,
              like: 900,
              duration: "10:25",
              tag: "AI,编程,教程"
            }
          ]
        }
      ]
    }
  };
  const searchExtracted = extractNetworkMetadata("https://api.bilibili.com/x/web-interface/wbi/search/all/v2?keyword=ai", searchPayload);
  assert.equal(searchExtracted.length, 1);
  assert.equal(searchExtracted[0].title, "用 AI 写代码");
  assert.deepEqual(searchExtracted[0].tags, ["AI", "编程", "教程"]);
  assert.equal(searchExtracted[0].tagsReady, true);
  assert.equal(searchExtracted[0].duration, 625);

  // Merging network metadata onto DOM card preserves DOM fields and enriches missing ones
  const merged = mergeNetworkMetadata({ videoId: "BV1xx411c7mD", title: "深入浅出编译原理", views: null, tags: [] }, extracted[0]);
  assert.equal(merged.views, 98000);
  assert.equal(merged.tname, "计算机技术");
  assert.equal(merged.likes, 8500);
});

await test("buildBridgeConfig 仅下发无副作用的 O(1) 硬规则给页面网络层", () => {
  const base = defaultState();
  const state = validateState({
    ...base,
    settings: { ...base.settings, displayMode: "collapse", metadata: { ...base.settings.metadata, networkIntercept: true, preFilterNetwork: true } },
    rules: [
      validateRule({ id: "u1", name: "封UP", action: "block", match: { authors: { uids: ["1001"] } } }),
      validateRule({ id: "a1", name: "放行UP", action: "allow", match: { authors: { uids: ["2002"] } } }),
      validateRule({ id: "k1", name: "带排除的UP", action: "block", match: { authors: { uids: ["3003"] } }, exclude: { terms: ["保留"] } })
    ]
  });
  const cfg = buildBridgeConfig(state);
  assert.equal(cfg.preFilter, true);
  assert.deepEqual(cfg.blockUids, ["1001"]);
  assert.deepEqual(cfg.allowUids, ["2002"]);
  assert.equal(cfg.watchTimeShield.enabled, true);
  // Rule with exclude must NOT be pushed to bridge preFilter
  assert.ok(!cfg.blockUids.includes("3003"));
});

await test("MetadataLoader：跨页 session 缓存命中零请求 + 风控立即停队列 + 路由切换保留缓存", async () => {
  let fetchCalls = 0;
  let changeCalls = 0;
  const remoteStore = { BV1111111111: ["已缓存标签"] };

  const loader = createMetadataLoader({
    delay: 1,
    concurrency: 1,
    useSessionStorage: false,
    onChange: () => { changeCalls += 1; },
    readRemoteCache: async ids => Object.fromEntries(ids.filter(id => remoteStore[id]).map(id => [id, remoteStore[id]])),
    writeRemoteCache: async batch => Object.assign(remoteStore, batch),
    fetch: async url => {
      fetchCalls += 1;
      if (url.includes("BV2222222222")) {
        return { ok: true, status: 200, async json() { return { code: 0, data: [{ tag_name: "新标签" }] }; } };
      }
      return { ok: false, status: 412, async json() { return { code: -412 }; } };
    }
  });

  const items = [
    { videoId: "BV1111111111", isPromotion: false },
    { videoId: "BV2222222222", isPromotion: false },
    { videoId: "BV3333333333", isPromotion: false },
    { videoId: "BV4444444444", isPromotion: false }
  ];

  loader.scheduleLookup(items, true);
  await new Promise(r => setTimeout(r, 80));

  // BV1111111111 hit remote cache (0 fetch); BV2222222222 fetched (1); BV3333333333 returned 412 and stopped queue so BV4444444444 was NOT fetched!
  assert.equal(fetchCalls, 2);
  const enriched = loader.cached(items, true);
  assert.deepEqual(enriched[0].tags, ["已缓存标签"]);
  assert.equal(enriched[0].tagsReady, true);
  assert.deepEqual(enriched[1].tags, ["新标签"]);
  assert.equal(enriched[1].tagsReady, true);
  assert.equal(enriched[2].tagsReady, false);

  // Route change must KEEP tagCache so returning to BV2222222222 needs 0 fetches!
  loader.routeChanged();
  const afterRoute = loader.cached([items[1]], true);
  assert.deepEqual(afterRoute[0].tags, ["新标签"]);
  assert.equal(afterRoute[0].tagsReady, true);
  assert.ok(changeCalls >= 2);
});

await test("首页 rcmd 缺失 tname 时通过 tid 自动还原官方分区，且 fetchVideoMeta 按需拉取分区与标签", async () => {
  const payload = {
    code: 0,
    data: {
      item: [
        { bvid: "BV5555555555", title: "深夜歌单", tid: 130, tname: "", duration: 1800, owner: { mid: 1, name: "UP" } }
      ]
    }
  };
  const extracted = extractNetworkMetadata("https://api.bilibili.com/x/web-interface/wbi/index/top/feed/rcmd?ps=12", payload);
  assert.equal(extracted[0].tname, "音乐综合");

  const loader = createMetadataLoader({
    onChange: () => {},
    fetch: async url => {
      if (url.includes("/x/web-interface/view?")) {
        return { ok: true, status: 200, async json() { return { code: 0, data: { tid: 31, tname: "翻唱", desc: "测试简介" } }; } };
      }
      return { ok: true, status: 200, async json() { return { code: 0, data: [{ tag_name: "歌单" }, { tag_name: "emo" }] }; } };
    }
  });
  const meta = await loader.fetchVideoMeta("BV6666666666");
  assert.equal(meta.tname, "翻唱");
  assert.deepEqual(meta.tags, ["歌单", "emo"]);
});

await test("并发元数据加载池：12 条首页视频（含标签 + 分区双接口）200ms 内完成加载", async () => {
  const t0 = performance.now();
  const loader = createMetadataLoader({
    delay: 0,
    concurrency: 6,
    useSessionStorage: false,
    onChange: () => {},
    fetch: async url => {
      await new Promise(r => setTimeout(r, 35));
      if (url.includes("/x/web-interface/view?")) {
        return { ok: true, status: 200, async json() { return { code: 0, data: { tid: 130, tname: "音乐综合" } }; } };
      }
      return { ok: true, status: 200, async json() { return { code: 0, data: [{ tag_name: "歌单" }] }; } };
    }
  });
  const items = Array.from({ length: 12 }, (_, i) => ({
    videoId: `BV70000000${String(i).padStart(2, "0")}`,
    isPromotion: false,
    tname: "",
    tags: [],
    tagsReady: false
  }));
  loader.scheduleLookup(items, true, { needPartition: true });
  // Wait for both parallel waves (6 + 6 at ~35ms each = ~70-90ms total!)
  for (let wait = 0; wait < 25; wait += 1) {
    const check = loader.cached(items, true);
    if (check.every(x => x.tagsReady && x.tname === "音乐综合")) break;
    await new Promise(r => setTimeout(r, 10));
  }
  const elapsed = performance.now() - t0;
  const enriched = loader.cached(items, true);
  assert.ok(enriched.every(x => x.tagsReady && x.tname === "音乐综合"), "12 条视频应全部补齐标签与分区");
  assert.ok(elapsed < 200, `期望 12 条并发拉取耗时 < 200ms，实际 ${Math.round(elapsed)}ms`);
});

await test("GPT 审查回归：标签 500 失败不丢弃成功的 /view 分区，且不污染 tagsReady 缓存；复杂放行规则自动禁用网络预删", async () => {
  const remoteWrites = {};
  const loader = createMetadataLoader({
    delay: 0,
    concurrency: 2,
    useSessionStorage: false,
    onChange: () => {},
    writeRemoteCache: async batch => Object.assign(remoteWrites, batch),
    fetch: async url => {
      if (url.includes("/x/web-interface/view?")) {
        return { ok: true, status: 200, async json() { return { code: 0, data: { tid: 267, tname: "AI音乐" } }; } };
      }
      return { ok: false, status: 500, async json() { return { code: -500 }; } };
    }
  });

  const item = { videoId: "BV9000000001", isPromotion: false, tname: "", tags: [], tagsReady: false, __needTags: true, __needZone: true };
  loader.scheduleLookup([item], true);
  await new Promise(r => setTimeout(r, 80));
  const after = loader.cached([item], true)[0];
  assert.equal(after.tname, "AI音乐");
  assert.equal(after.tagsReady, false);

  // fetchVideoMeta when tags fails must still return tname and NOT mark tagsReady=true
  const meta = await loader.fetchVideoMeta("BV9000000002");
  assert.equal(meta.tname, "AI音乐");
  assert.equal(loader.cached([{ videoId: "BV9000000002", tags: [], tagsReady: false }], true)[0].tagsReady, false);

  // Complex keyword allow rule must disable network preFilter so bridge cannot strip rescuable cards
  const base = defaultState();
  const withComplexAllow = validateState({
    ...base,
    settings: { ...base.settings, displayMode: "collapse", metadata: { ...base.settings.metadata, preFilterNetwork: true } },
    rules: [
      validateRule({ id: "allow-kw", name: "放行硬核", action: "allow", match: { text: { terms: ["硬核"] } } }),
      validateRule({ id: "block-up", name: "封UP", action: "block", match: { authors: { uids: ["1001"] } } })
    ]
  });
  assert.equal(buildBridgeConfig(withComplexAllow).preFilter, false);
});

console.log(`\n${passed} network & metadata tests passed.`);
