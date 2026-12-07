export const APP_VERSION = "2.2.0";
export const SCHEMA_VERSION = 2;
export const PROTOCOL_VERSION = 2;

export const MAX_RULES = 500;
export const MAX_SAMPLES = 20;
export const MAX_TERMS = 60;
export const MAX_REGEX = 20;
export const MAX_PROFILES = 12;

export const PAGE_SCOPES = Object.freeze({
  home: "首页",
  search: "搜索结果",
  related: "相关推荐",
  popular: "热门与榜单"
});

export const DEFAULT_SCOPES = Object.freeze({
  home: true,
  search: false,
  related: false,
  popular: false
});

export const PROMOTION_CATEGORIES = Object.freeze({
  bangumi: "番剧",
  guochuang: "国创",
  tv: "电视剧",
  movie: "电影",
  documentary: "纪录片",
  manga: "漫画",
  course: "课堂",
  variety: "综艺",
  match: "赛事",
  live: "直播",
  ad: "广告与商单",
  vertical: "竖屏推荐"
});

export const DEFAULT_PROMOTION_CATEGORIES = Object.freeze([
  "bangumi",
  "guochuang",
  "tv",
  "movie",
  "documentary",
  "manga",
  "course",
  "match",
  "ad"
]);

export const HEURISTICS = Object.freeze({
  "music-compilation": {
    label: "长歌单 / emo / Hi-Res / 歌曲串烧",
    description: "综合识别曲目连排、emo/Hi-Res/古风歌单模板、音乐聚合 UP 名称与长时长特征，无需依赖标签 API，自动排除教学/乐理/游戏/影视解说。"
  },
  "ad-promotion": {
    label: "广告 / 创作推广 / 软广",
    description: "识别商业推广卡片、创作推广标记或显式广告链接。"
  },
  "clickbait-marketing": {
    label: "营销号 / 震惊体 / 低质盘点",
    description: "识别典型震惊体、情绪夸张诱导标题与模板化营销号，自动排除科普/教程/官方新闻。"
  },
  "long-recap-spam": {
    label: "超长多季合集 / AI 漫剧 / 爽文解说",
    description: "识别【1-2季】【1-3季】等 1-10 小时爽文/AI 漫剧/动态漫超长合集，排除公开课、比赛与纪录片。"
  }
});

export const TEXT_FIELDS = Object.freeze({
  title: "标题",
  subtitle: "副标题",
  desc: "简介",
  rcmdReason: "推荐理由"
});

export const RULE_ACTIONS = Object.freeze({
  block: "屏蔽",
  allow: "放行",
  quota: "配额"
});

export const MATCH_MODES = Object.freeze({
  any: "满足任一条件",
  all: "满足全部条件",
  score: "加权评分达到阈值"
});
