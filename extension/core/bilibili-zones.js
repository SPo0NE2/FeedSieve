import { normalizeTag } from "./text.js";

/**
 * Official Bilibili partition hierarchy (parent zone -> sub-partitions with official tid).
 * Enables:
 * 1. Zero-request `tid -> tname` resolution for homepage `rcmd` JSON payloads.
 * 2. Automatic parent-zone expansion (blocking "音乐" matches "音乐综合", "翻唱", "电音", etc.).
 * 3. 1-click Bilibili Partition & Popular Tag Picker in Dashboard and Rule Editor.
 */
export const BILIBILI_ZONES = Object.freeze([
  {
    name: "音乐",
    aliases: ["音乐区"],
    subs: [
      { tid: 130, name: "音乐综合" },
      { tid: 28, name: "原创音乐" },
      { tid: 31, name: "翻唱" },
      { tid: 59, name: "演奏" },
      { tid: 193, name: "MV" },
      { tid: 29, name: "音乐现场" },
      { tid: 194, name: "电音" },
      { tid: 30, name: "VOCALOID·UTAU" },
      { tid: 243, name: "乐评盘点" },
      { tid: 244, name: "音乐教学" },
      { tid: 265, name: "AI音乐" },
      { tid: 266, name: "电台" },
      { tid: 267, name: "音乐粉丝饭拍" }
    ]
  },
  {
    name: "游戏",
    aliases: ["游戏区"],
    subs: [
      { tid: 17, name: "单机游戏" },
      { tid: 171, name: "电子竞技" },
      { tid: 172, name: "手机游戏" },
      { tid: 65, name: "网络游戏" },
      { tid: 173, name: "桌游棋牌" },
      { tid: 121, name: "GMV" },
      { tid: 136, name: "音游" },
      { tid: 19, name: "Mugen" }
    ]
  },
  {
    name: "生活",
    aliases: ["生活区"],
    subs: [
      { tid: 138, name: "搞笑" },
      { tid: 21, name: "日常" },
      { tid: 254, name: "亲子" },
      { tid: 250, name: "出行" },
      { tid: 251, name: "三农" },
      { tid: 239, name: "家居房产" },
      { tid: 161, name: "手工" },
      { tid: 162, name: "绘画" }
    ]
  },
  {
    name: "运动",
    aliases: ["运动区", "体育"],
    subs: [
      { tid: 234, name: "运动" },
      { tid: 164, name: "健身" },
      { tid: 235, name: "篮球" },
      { tid: 236, name: "竞技体育" },
      { tid: 238, name: "运动综合" },
      { tid: 249, name: "足球" },
      { tid: 237, name: "跑步" },
      { tid: 163, name: "运动文化" }
    ]
  },
  {
    name: "舞蹈",
    aliases: ["舞蹈区"],
    subs: [
      { tid: 20, name: "宅舞" },
      { tid: 198, name: "街舞" },
      { tid: 199, name: "明星舞蹈" },
      { tid: 200, name: "国风舞蹈" },
      { tid: 255, name: "颜值·网红舞", aliases: ["手势·网红舞"] },
      { tid: 154, name: "舞蹈综合" },
      { tid: 156, name: "舞蹈教程" }
    ]
  },
  {
    name: "娱乐",
    aliases: ["娱乐区"],
    subs: [
      { tid: 71, name: "综艺" },
      { tid: 241, name: "娱乐杂谈" },
      { tid: 242, name: "粉丝创作" },
      { tid: 137, name: "明星综合" }
    ]
  },
  {
    name: "美食",
    aliases: ["美食区", "美食圈"],
    subs: [
      { tid: 76, name: "美食制作" },
      { tid: 212, name: "美食侦探" },
      { tid: 213, name: "美食测评" },
      { tid: 214, name: "田园美食" },
      { tid: 215, name: "美食记录" }
    ]
  },
  {
    name: "动画",
    aliases: ["动画区"],
    subs: [
      { tid: 24, name: "MAD·AMV" },
      { tid: 25, name: "MMD·3D" },
      { tid: 47, name: "同人·手书", aliases: ["短片·手书"] },
      { tid: 257, name: "配音" },
      { tid: 210, name: "手办·模玩" },
      { tid: 86, name: "特摄" },
      { tid: 253, name: "动漫杂谈" },
      { tid: 27, name: "动画综合" }
    ]
  },
  {
    name: "影视",
    aliases: ["影视区"],
    subs: [
      { tid: 182, name: "影视杂谈" },
      { tid: 183, name: "影视剪辑" },
      { tid: 260, name: "影视整活" },
      { tid: 184, name: "预告·资讯" },
      { tid: 85, name: "小剧场" },
      { tid: 256, name: "短片" }
    ]
  },
  {
    name: "知识",
    aliases: ["知识区"],
    subs: [
      { tid: 201, name: "科学科普" },
      { tid: 124, name: "社科·法律·心理" },
      { tid: 228, name: "人文历史" },
      { tid: 207, name: "财经商业" },
      { tid: 208, name: "校园学习" },
      { tid: 209, name: "职业职场" },
      { tid: 229, name: "设计·创意" },
      { tid: 122, name: "野生技能协会" }
    ]
  },
  {
    name: "科技",
    aliases: ["科技区"],
    subs: [
      { tid: 95, name: "数码" },
      { tid: 230, name: "软件应用" },
      { tid: 231, name: "计算机技术" },
      { tid: 232, name: "科工机械" },
      { tid: 233, name: "极客DIY" }
    ]
  },
  {
    name: "鬼畜",
    aliases: ["鬼畜区"],
    subs: [
      { tid: 22, name: "鬼畜调教" },
      { tid: 26, name: "音MAD" },
      { tid: 126, name: "人力VOCALOID" },
      { tid: 216, name: "鬼畜剧场" },
      { tid: 127, name: "教程演示" }
    ]
  },
  {
    name: "时尚",
    aliases: ["时尚区"],
    subs: [
      { tid: 157, name: "美妆护肤" },
      { tid: 252, name: "仿妆cos" },
      { tid: 158, name: "穿搭" },
      { tid: 159, name: "时尚潮流" }
    ]
  },
  {
    name: "动物圈",
    aliases: ["动物区", "萌宠"],
    subs: [
      { tid: 218, name: "喵星人" },
      { tid: 219, name: "汪星人" },
      { tid: 221, name: "野生动物" },
      { tid: 222, name: "小宠异宠" },
      { tid: 220, name: "动物二创" },
      { tid: 75, name: "动物综合" }
    ]
  },
  {
    name: "汽车",
    aliases: ["汽车区"],
    subs: [
      { tid: 245, name: "赛车" },
      { tid: 246, name: "改装玩车" },
      { tid: 247, name: "新能源车" },
      { tid: 248, name: "房车" },
      { tid: 240, name: "摩托车" },
      { tid: 227, name: "购车攻略" },
      { tid: 176, name: "汽车生活" },
      { tid: 258, name: "汽车知识" }
    ]
  },
  {
    name: "资讯",
    aliases: ["资讯区"],
    subs: [
      { tid: 203, name: "热点" },
      { tid: 204, name: "环球" },
      { tid: 205, name: "社会" },
      { tid: 206, name: "资讯综合" }
    ]
  },
  {
    name: "番剧国创",
    aliases: ["番剧", "国创", "动漫"],
    subs: [
      { tid: 32, name: "完结动画" },
      { tid: 33, name: "连载动画" },
      { tid: 51, name: "资讯番剧" },
      { tid: 152, name: "官方延伸" },
      { tid: 153, name: "国产动画" },
      { tid: 168, name: "国产原创相关" },
      { tid: 169, name: "布袋戏" },
      { tid: 170, name: "资讯国创" },
      { tid: 195, name: "动态漫·广播剧" }
    ]
  },
  {
    name: "影剧纪录片",
    aliases: ["电影", "电视剧", "纪录片"],
    subs: [
      { tid: 177, name: "纪录片" },
      { tid: 37, name: "人文·历史纪录片" },
      { tid: 178, name: "科学·探索·自然", aliases: ["科学探索"] },
      { tid: 179, name: "军事纪录片" },
      { tid: 180, name: "社会·美食·旅行" },
      { tid: 145, name: "欧美电影" },
      { tid: 146, name: "日本电影" },
      { tid: 147, name: "华语电影" },
      { tid: 83, name: "其他国家电影" },
      { tid: 185, name: "国产剧" },
      { tid: 187, name: "海外剧" }
    ]
  }
]);

export const POPULAR_TAG_GROUPS = Object.freeze([
  {
    group: "歌单与氛围音乐",
    tags: ["歌单", "emo", "音乐合集", "古风", "Hi-Res", "无损音质", "纯音乐", "伤感", "翻唱", "DJ", "车载音乐", "BGM"]
  },
  {
    group: "切片、漫剧与搬运盘点",
    tags: ["直播切片", "切片", "录播", "搬运", "合集", "盘点", "小说推文", "AI动画", "漫剧", "沙雕动画", "爽文", "动态漫"]
  },
  {
    group: "情感、鸡汤与泛娱乐",
    tags: ["情感", "恋爱", "相亲", "婚姻", "星座", "颜值", "热舞", "COS", "明星", "八卦"]
  },
  {
    group: "热门游戏常见标签",
    tags: ["抽卡", "氪金", "原神", "崩坏：星穹铁道", "王者荣耀", "英雄联盟", "和平精英", "三角洲行动", "无畏契约"]
  }
]);

export const SCENARIO_PACKS = Object.freeze([
  {
    id: "pack-music-playlist",
    name: "歌单 / emo / Hi-Res / 古风合集全家桶",
    desc: "结合智能识别 + 音乐聚合 UP 名称模式 + 歌单高频词，不依赖标签 API 也能精准拦下长歌单。",
    rule: {
      name: "屏蔽歌单 / emo / Hi-Res 合集",
      action: "block",
      matchMode: "any",
      match: {
        heuristics: ["music-compilation"],
        authors: { patterns: ["歌单", "音乐馆", "/精选music|音乐合集|bgm$/i"] },
        tags: { include: ["歌单", "音乐合集", "九宫格音乐", "emo歌单"], mode: "any" }
      }
    }
  },
  {
    id: "pack-long-recap",
    name: "超长多季合集 / AI 漫剧 / 爽文解说",
    desc: "拦截【1-2季】【1-3季】等 1-10 小时 AI 漫剧、动态漫、小说推文与爽文解说合集。",
    rule: {
      name: "屏蔽多季漫剧 / 爽文超长合集",
      action: "block",
      matchMode: "any",
      match: {
        heuristics: ["long-recap-spam"],
        tags: { include: ["小说推文", "AI动画", "漫剧", "沙雕动画", "动态漫", "爽文"], mode: "any" }
      }
    }
  },
  {
    id: "pack-clickbait",
    name: "营销号 / 震惊体 / 低质盘点",
    desc: "识别典型营销号震惊体标题与套路化盘点，自动排除科普、教学与深度解析。",
    rule: {
      name: "屏蔽营销号 / 震惊体",
      action: "block",
      matchMode: "any",
      match: {
        heuristics: ["clickbait-marketing"]
      }
    }
  },
  {
    id: "pack-clippers",
    name: "直播切片 / 录播 / 搬运号",
    desc: "通过 UP 主昵称模式与标签拦截批量切片搬运账号。",
    rule: {
      name: "屏蔽直播切片与搬运号",
      action: "block",
      matchMode: "any",
      match: {
        authors: { patterns: ["切片", "搬运", "录播组", "录像组"] },
        tags: { include: ["直播切片", "录播"], mode: "any" }
      }
    }
  },
  {
    id: "pack-dance-beauty",
    name: "舞蹈 / 颜值热舞推荐",
    desc: "一键屏蔽整个舞蹈分区（自动覆盖宅舞、手势·网红舞、明星舞蹈等子分区）与颜值热舞标签。",
    rule: {
      name: "屏蔽舞蹈与颜值热舞",
      action: "block",
      matchMode: "any",
      match: {
        tags: { include: ["舞蹈", "颜值", "热舞"], mode: "any" }
      }
    }
  }
]);

// Fast lookup maps built once at module load
const TID_TO_SUB = new Map();
const SUB_TO_PARENT = new Map();
const ALIAS_TO_CANONICAL = new Map();
const PARENT_TO_SUBS = new Map();

for (const zone of BILIBILI_ZONES) {
  const normParent = normalizeTag(zone.name);
  ALIAS_TO_CANONICAL.set(normParent, normParent);
  for (const alias of zone.aliases || []) {
    ALIAS_TO_CANONICAL.set(normalizeTag(alias), normParent);
  }
  const subNorms = [];
  for (const sub of zone.subs) {
    TID_TO_SUB.set(sub.tid, sub.name);
    const normSub = normalizeTag(sub.name);
    if (sub.name !== "综合") {
      SUB_TO_PARENT.set(normSub, normParent);
    }
    subNorms.push(normSub);
    for (const subAlias of sub.aliases || []) {
      const normAlias = normalizeTag(subAlias);
      if (normAlias) {
        SUB_TO_PARENT.set(normAlias, normParent);
        subNorms.push(normAlias);
      }
    }
  }
  PARENT_TO_SUBS.set(normParent, subNorms);
}

/**
 * Resolves a Bilibili numeric partition ID (`tid`) to its official Chinese sub-partition name (`tname`).
 */
export function zoneNameFromTid(tid) {
  const num = Number(tid);
  if (!Number.isFinite(num) || num <= 0) return "";
  return TID_TO_SUB.get(num) || "";
}

/**
 * Resolves the canonical sub-partition name from `(tname, tid)`, automatically filling empty
 * `tname` and disambiguating bare `"综合"` via official `tid` (27 -> 动画综合, 206 -> 资讯综合).
 */
export function resolveZoneName(tname, tid) {
  const raw = String(tname || "").trim().slice(0, 60);
  if (!raw || raw === "综合") {
    const mapped = zoneNameFromTid(tid);
    if (mapped) return mapped;
  }
  return raw;
}

/**
 * Returns the parent partition name (normalized) for a given sub-partition `tname` (e.g. "音乐综合" -> "音乐").
 */
export function parentZoneOf(tname) {
  const norm = normalizeTag(tname);
  if (!norm) return "";
  if (PARENT_TO_SUBS.has(norm)) return norm;
  if (ALIAS_TO_CANONICAL.has(norm)) return ALIAS_TO_CANONICAL.get(norm);
  return SUB_TO_PARENT.get(norm) || "";
}

/**
 * Normalizes a user-supplied partition/tag token so aliases like "音乐区" resolve to canonical "音乐".
 */
export function canonicalZoneToken(tag) {
  const norm = normalizeTag(tag);
  if (!norm) return "";
  return ALIAS_TO_CANONICAL.get(norm) || norm;
}

/**
 * Checks whether a tname belongs to a specific top-level partition (e.g. "音乐").
 */
export function isInParentZone(tname, parentZoneName) {
  const target = canonicalZoneToken(parentZoneName);
  if (!target) return false;
  const resolved = parentZoneOf(tname);
  return resolved === target;
}

/**
 * Checks whether a normalized token is an official Bilibili parent or sub-partition name.
 */
export function isKnownBilibiliZone(tag) {
  const norm = canonicalZoneToken(tag);
  return Boolean(norm && (PARENT_TO_SUBS.has(norm) || SUB_TO_PARENT.has(norm)));
}
