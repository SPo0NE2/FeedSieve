# FeedSieve v2.0 架构设计

FeedSieve v2.0 遵循 **Deep Modules（深模块）** 与 **Zero-Build Native ESM** 原则：对外暴露极简、可测试的接口，将复杂的文本归一化、倒排索引、网络解析与 DOM 增量调度封装在清晰边界内部。

## 目录结构

```text
extension/
├── manifest.json              # MV3 清单（MAIN 世界 page-bridge + ISOLATED 内容脚本）
├── background.js              # Service Worker：串行状态存储、会话活动与跨页 LRU 标签缓存
├── core/                      # 纯计算核心（零 DOM/浏览器依赖，可直接由 Node 测试）
│   ├── catalog.js             # 版本、页面范围、特殊类型、内置识别器与容量常量
│   ├── t2s.js                 # 零依赖紧凑繁简转换表
│   ├── text.js                # 抗混淆归一化、英文词边界、安全正则(ReDoS防护)、分集识别
│   ├── similarity.js          # 噪词降权加权相似度、数学上界剪枝与 NearDuplicateIndex
│   ├── heuristics.js          # 长歌单/串烧与广告/创作推广精准识别器
│   ├── video.js               # B 站内容编号/链接解析与富字段 videoSnapshot
│   ├── model.js               # 统一 schemaVersion: 2 规则模型校验与规则描述
│   ├── migrate.js             # v1 (0.12.x) -> v2 无损迁移器
│   ├── compiler.js            # 预编译索引编译器（O(1) 哈希 + 双字前缀 + 样本倒排）
│   ├── engine.js              # 单趟评估引擎、元数据候选收集与 explainItem 诊断器
│   ├── network-parser.js      # B 站首页/热门/相关/搜索 JSON 元数据解析与预过滤配置
│   ├── commands.js            # 不可变状态命令入口
│   ├── rule-operations.js     # 规则身份归一化、合并去重、批量启停/调整与撤销
│   ├── rule-drafts.js         # 卡片快捷规则草稿构造器
│   ├── profiles.js            # 多配置档隔离操作
│   ├── trial.js               # 整页试跑与前后差异统计
│   └── card-selection.js      # 页面多选状态机
├── platform/                  # 扩展平台适配层
│   ├── state-store.js         # 串行读写队列、损坏状态保护与自动 v1->v2 迁移落盘
│   ├── client.js              # 协议/版本握手校验与状态订阅
│   ├── activity.js            # 每标签页实时拦截统计、性能遥测与跨页 LRU 标签缓存
│   └── actions.js             # 异步按钮防重入
├── content/                   # B 站页面注入层
│   ├── page-bridge.js         # MAIN 世界 document_start 拦截 fetch/XHR 捕获元数据与可选预过滤
│   ├── bootstrap.js           # ISOLATED 世界 ESM 入口
│   ├── bilibili.js            # 深度 DOM 提取 + WeakMap 卡片缓存 + 网络元数据融合 + 快速 Mutation 过滤
│   ├── metadata.js            # 跨页 LRU 缓存回填 + 限速/风控停止的公开标签队列
│   ├── runtime.js             # requestAnimationFrame 零闪屏调度与节流上报
│   ├── renderer.js            # 可撤销卡片隐藏/占位/按钮渲染器
│   ├── menus.js               # 卡片快捷过滤与浮动活动面板
│   ├── selection.js           # 页面多选批处理工具栏
│   ├── view.js                # Shadow DOM 隔离视图与主题同步
│   └── content.css            # 页面注入样式
└── ui/                        # Popup 与 Dashboard 管理台
    ├── popup.html / popup.js
    ├── dashboard.html / dashboard.js
    ├── rule-editor.js         # 统一 v2 规则构建器 + 实时诊断测试器 + 草稿真页试跑
    ├── profiles.js / revisions.js / page-trial.js / trial-results.js
    └── shared.js / theme.js / icons.js / ui.css
```

## 核心数据流

1. **网络元数据捕获**：`page-bridge.js`（`MAIN` 世界，`document_start`）拦截 B 站推荐/热门/相关/搜索 JSON 响应，解析出 `tname`、`desc`、`stat.{view,danmaku,like}`、`pubdate`、`rcmd_reason`、`is_ad`、搜索 `tag` 后通过 `window.postMessage` 发往隔离内容脚本；开启实验性预过滤时可直接剥离确认硬屏蔽项。
2. **DOM 增量采集与融合**：`runtime.js` 在 `requestAnimationFrame` 内调用 `bilibili.collect`，通过 `WeakMap` 卡片指纹缓存跳过未变化卡片，并与网络层元数据按规范化 `videoId` 融合。
3. **预编译单趟过滤**：`compileRuleset(state)` 按状态引用缓存编译结果，将简单规则编入 O(1) 哈希与倒排索引；`evaluateFeedDetailed` 单趟完成 `allow > block > promotion > near-dedupe > quota > authorQuota` 判定，并顺带收集仍需异步查标签的 `metadataCandidates`。
4. **安全回填与撤销**：`metadata.js` 优先命中 `chrome.storage.session` 跨页 LRU 缓存，未命中再串行限速查标签，遇风控码（`403/412/429/-352/-412/-509`）立即停止当页队列。所有配置变更经 `background.js` 的串行 `state-store` 执行，保证并发安全与可撤销性。
