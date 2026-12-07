# 架构说明

本项目采用原生 ES Modules（Manifest V3），不引入打包工具与第三方运行时依赖。纯计算逻辑放在 `extension/core/`，与浏览器 API 和 DOM 解耦，便于在 Node.js 中直接测试。

## 目录结构

```text
extension/
├── manifest.json              # MV3 配置（MAIN 世界 page-bridge + ISOLATED 内容脚本）
├── background.js              # Service Worker：状态存储队列、页面活动记录与标签缓存
├── core/                      # 纯逻辑模块（无 DOM / chrome.* 依赖）
│   ├── catalog.js             # 版本、页面范围、特殊类型与容量上限常量
│   ├── t2s.js                 # 繁简转换映射表
│   ├── text.js                # 文本归一化、词边界匹配、正则校验、分集识别与标题分词
│   ├── similarity.js          # 标题模板剥离、加权 n-gram 相似度与滑动窗口去重索引
│   ├── heuristics.js          # 长歌单/串烧与广告推广识别逻辑
│   ├── video.js               # B 站内容链接解析与统一数据结构 videoSnapshot
│   ├── model.js               # schemaVersion: 2 规则/配置校验与说明生成
│   ├── migrate.js             # v1 (0.12.x) -> v2 状态迁移
│   ├── compiler.js            # 规则预编译与索引构建（哈希索引 / 双字前缀 / 样本倒排）
│   ├── engine.js              # 单趟过滤评估、标签候选收集与单条规则诊断
│   ├── network-parser.js      # B 站推荐/搜索/热门/相关接口 JSON 字段提取
│   ├── commands.js            # 状态变更命令分发
│   ├── rule-operations.js     # 规则去重、批量操作、同类合并与撤销
│   ├── rule-drafts.js         # 从卡片数据构造规则草稿
│   ├── profiles.js            # 多配置档增删改切
│   ├── trial.js               # 试跑状态构造与前后差异对比
│   └── card-selection.js      # 多选状态管理
├── platform/                  # 浏览器扩展接口封装
│   ├── state-store.js         # chrome.storage.local 串行读写与校验保护
│   ├── client.js              # 扩展内部消息协议、版本握手与状态订阅
│   ├── activity.js            # chrome.storage.session 活动统计与跨页 LRU 标签缓存
│   └── actions.js             # 异步按钮防重入
├── content/                   # B 站页面脚本
│   ├── page-bridge.js         # MAIN 世界拦截 fetch/XHR 提取元数据与可选预过滤
│   ├── bootstrap.js           # ISOLATED 世界模块加载入口
│   ├── bilibili.js            # DOM 卡片解析、WeakMap 指纹缓存与 Mutation 过滤
│   ├── metadata.js            # 标签会话缓存读取与限速串行查询队列
│   ├── runtime.js             # requestAnimationFrame 调度与节流上报
│   ├── renderer.js            # 卡片隐藏、占位说明与快捷微按钮渲染
│   ├── menus.js               # 卡片快捷菜单与按规则归类的活动面板
│   ├── selection.js           # 页面多选工具栏与批处理弹窗
│   ├── view.js                # Shadow DOM 弹窗与 Toast
│   └── content.css            # 注入样式
└── ui/                        # 弹窗与管理台页面
    ├── popup.html / popup.js
    ├── dashboard.html / dashboard.js
    ├── rule-editor.js         # 规则表单、预设模板与单条/真页测试
    ├── profiles.js / revisions.js / page-trial.js / trial-results.js
    └── shared.js / theme.js / icons.js / ui.css
```

## 处理流程

1. **元数据收集**：`page-bridge.js` 在页面加载初期（`document_start`）监听 B 站推荐、热门、相关和搜索接口的 JSON 响应，提取分区、简介、播放/弹幕/点赞、发布时间及推广标记，通过 `window.postMessage` 传给内容脚本。
2. **DOM 采集与合并**：`runtime.js` 在 `MutationObserver` 触发后通过 `requestAnimationFrame` 合并扫描，`bilibili.js` 结合 `WeakMap` 缓存跳过未变化卡片，并按规范化 `videoId` 合并网络元数据。
3. **规则编译与评估**：`compileRuleset` 按 `state` 引用缓存编译结果，将单条件简单规则编入 `Map` 哈希索引、标题双字前缀索引或样本倒排表。`evaluateFeedDetailed` 按 `放行 > 屏蔽 > 特殊推荐 > 同页去重 > 规则配额 > 同 UP 配额` 顺序执行，并在同一趟返回仍需查询标签的候选列表。
4. **标签回填与风控保护**：启用标签辅助时，`metadata.js` 先查 `chrome.storage.session` 跨页缓存（上限 1500 条），未命中再按间隔串行请求公开标签接口；遇到 403/412/429 或对应风控码即停止当前页队列。
5. **状态持久化**：所有写操作经由 `background.js` 内的 `state-store.js` 串行校验后写入 `chrome.storage.local`，写入前检查前后台版本与协议一致性。
