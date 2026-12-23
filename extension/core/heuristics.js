import { cleanText, normalizeTitle, normalizePhrase } from "./text.js";
import { isInParentZone } from "./bilibili-zones.js";

// Strict title-level exclusions for genuine lessons, analysis, game walkthroughs, reviews, talks, study rooms, and live concerts.
const MUSIC_TITLE_EXCLUDED_RE = /(无音乐|自习室|学习陪伴|study\s*with\s*me|白噪音|访谈|播客|对谈|圆桌|乐理|和弦|解析|分析|解读|教学|教程|学唱|电影解说|影视解说|书评|读书|解说|讲解|通关|实况|攻略|试吃|测评|开箱|纪录片|脱口秀|相声|评书|有声书|演奏教程|编曲教程|混音教程|演唱会|音乐会|交响乐|专场演出|vlog)/iu;

// Strict tag-level exclusions ONLY (never bare "电影/影视/电视剧/游戏/小说", which music playlists commonly tag as "影视金曲/电影原声/游戏BGM"!)
const MUSIC_TAG_EXCLUDED_RE = /^(?:乐理|音乐教学|乐器教学|吉他教学|钢琴教学|声乐教学|编曲教程|混音教程|影视解说|电影解说|游戏实况|游戏攻略|有声书|读书分享|书评|美食测评)$/iu;

// Exclusion for track-list titles (`《歌1》《歌2》《歌3》...`) — exclude book/film/anime/game/comedy/talk lists & analysis.
const TRACKLIST_EXCLUDED_RE = /(书评|书单|读书|小说推荐|电影盘点|影视盘点|剧单|好剧推荐|必看电影|影评|剧评|拉片|影史|解说|游戏|番剧|新番|动画|动漫|设计|对比|盘点|排行|评测|测评|相声|评书|脱口秀|小品|访谈|播客)/iu;

// Direct unambiguous music-compilation phrases in title
const MUSIC_EXPLICIT_PHRASE_RE = /(歌单|playlist|音乐合集|歌曲合集|老歌合集|热歌合集|金曲合集|情歌合集|纯音乐合集|古风音乐合集|emo合集|emo音乐|音乐串烧|歌曲串烧|热门音乐|宝藏.{0,6}音乐|音乐连播|循环歌单|九宫格音乐|车载音乐|无损音乐|无损歌单|听歌合集|bgm合集|助眠音乐|学习音乐|纯音乐.{0,4}合集|音乐.{0,4}合集|精选歌单|古风歌单|伤感歌单|深夜歌单|金曲全集|纯享合集|经典全收录|歌曲全收录)/iu;

// Classic 2-part compilation words
const MUSIC_COMPILATION_WORD_1 = /(老歌|金曲|歌曲|音乐|热歌|情歌|粤语|经典|怀旧|伤感|dj|车载|华语|欧美|日系|古风|纯音乐|轻音乐|bgm|emo|hi-?res|hires|无损|flac|民谣|翻唱|电音|说唱|r&b|lofi|lo-fi|失眠|助眠)/iu;
const MUSIC_COMPILATION_WORD_2 = /(合集|串烧|连播|精选|歌单|连听|连放|循环|全收录|全曲|精选集|百首|十首|二十首|三十首|五十首|首|小时|分钟|一口气听|重制版|分享|推荐)/u;

// Numbered tracklist without 《》: e.g. "01.清明雨上 02.素颜 03.断桥残雪"
const NUMBERED_TRACK_RE = /(?:^|[\s|/])0?[1-9][.、]\s*[\p{L}\p{N}]{2,14}/gu;
// Pure standalone poetic quote title (no bracket, e.g. "“后来我们连再见都没好好说”")
const STANDALONE_QUOTE_RE = /^\s*[“"「『][^”"」』]{6,50}[”"」』]\s*$/u;

// Strong bracketed music/audio/mood tags common on Bilibili music-playlist feeds:
// e.g. 【emo】 【Hi-Res】 【无损】 【宝藏古风音乐】 【古风歌单】 【纯音乐】 【深夜emo】 【伤感】
const MUSIC_STRONG_BRACKET_RE = /[【\[（(]\s*(?:emo|深夜emo|伤感emo|hi-?res|hires|无损|无损音质|flac|sq|hq|3d环绕|8d环绕|杜比|全景声|纯音乐|轻音乐|古风|伤感|失眠|助眠|lofi|lo-fi|bgm|单曲循环|车载|dj|热歌|老歌|金曲|情歌|华语|粤语|民谣|翻唱|音乐|歌单|[^\s】\]）)]{1,8}(?:歌单|音乐|热歌|老歌|金曲|情歌|串烧|bgm|emo))\s*[】\]）)]/iu;

// Medium bracketed playlist wrapper tags (need supporting signal: duration + quote/author/music-word)
const MUSIC_MEDIUM_BRACKET_RE = /[【\[（(]\s*(?:深夜|治愈|循环|自用|日推|精选|重制版|沉浸式|宝藏[^\s】\]）)]{0,8}|听歌|怀旧|经典|私人歌单|循环向)\s*[】\]）)]/iu;

// Quoted poetic/mood sentence very characteristic of Bilibili emo / Hi-Res / gufeng playlists
const QUOTED_MOOD_RE = /[“"「『][^”"」』]{4,60}[”"」』]?/u;

// Duration phrasing inside title: e.g. "45分钟", "1小时", "30首"
const DURATION_WORD_RE = /\d+\s*(?:分钟|小时|首)/u;

// Music-aggregator UP channel names (e.g. 精选Music, 清越音乐, 音符杂货店, 心蓝BGM, 茉莉歌单, 肥兔音乐吧)
const MUSIC_AUTHOR_RE = /(歌单|音乐|music|bgm|电台|\bfm\b|音符|听歌|旋律|唱片|乐库|曲库|点歌|留声|听风|曲社|音悦|乐坊|音乐馆|音乐吧|单曲循环)/iu;
const AUTHOR_EXCLUDED_RE = /(游戏|解说|科普|美食|测评|电影|影视|官方|工作室|新闻|教育|课堂|考研|编程|数码)/iu;

const COMPILATION_TAG_RE = /^(?:精选|推荐|每日|日推|宝藏|超长|超超长|超超超长|长|emo|车载|怀旧|经典|古风|深夜|伤感|助眠|无损)?歌单$|^(?:音乐|歌曲|老歌|金曲|音乐精选|纯音乐|热歌|emo|古风)合集$|^(?:歌曲|音乐|dj)?串烧$|^(?:九)?宫格音乐$|^音乐连播$|^音乐合集$|^纯享歌单$/iu;

const AD_REASON_RE = /(创作推广|商业推广|品牌推广|广告|赞助|推广)/u;

// Clickbait / low-effort marketing heuristic
const CLICKBAIT_EXCLUDED_RE = /(科普|教程|教学|源码|开源|论文|评测|拆解|原理|官方文档|纪录片|公开课|讲座|发布会|财报|指导价|医学|科技|官宣|实验|研究)/iu;
const CLICKBAIT_STRONG_RE = /(震惊[!！，,。]|震惊(?:全网|所有人|国人|网友|了)|太震惊|【震惊】|万万没想到|全网疯传|紧急通知|刚刚曝光|真相大白|背后原因令人|千万别买|千万不要|后悔知道太晚|看完沉默了|全网炸锅|彻底凉了|再不看就晚了|国家终于出手|内幕曝光|细思极恐)/u;
const CLICKBAIT_PATTERN_RE = /(?:一口气看完.{0,12}盘点|盘点.{0,12}(?:最惨|最离谱|最恶心|十大|八大)|为什么.{0,12}(?:没人|不敢|彻底)|这才是.{0,10}真相)/u;
const CLICKBAIT_AUTHOR_RE = /(盘点|说事|观察室|微资讯|热点|揭秘|有料|娱评|八卦|猛料)/u;

// Long multi-season AI comic / novel / donghua recap spam (supports full-width digits/dashes via normalizePhrase)
const RECAP_EXCLUDED_RE = /(公开课|课程|教程|教学|讲座|发布会|比赛|赛事|回放|纪录片|访谈|播客|有声书原著|实况|通关|全流程|深度解析|解析|分析|人物弧光|影评|剧评|拉片|科普|精讲|科学探索)/iu;
const SEASON_RANGE_RE = /(?:[【\[（(]\s*(?:第?\s*\d+\s*[-~～–—至到]\s*\d+\s*[季部集话期](?:\s*(?:完结版?|完整版?|超长版?|全集|合集|纯享))?|全\s*\d+\s*[季集话]|第[一二三四五六七八九十]+季全|合集全|超长纯享)\s*[】\]）)]|(?:^|\s)第?\s*\d+\s*[-~～–—至到]\s*\d+\s*[季部]\s*[【\[（(])/u;
const FULL_SERIES_BRACKET_RE = /[【\[（(]\s*(?:全集|完整合集|超长合集|一口气看完|完整版合集|全\d+集)\s*[】\]）)]/u;
const SHUANGWEN_CUE_RE = /(觉醒|诡异|怪谈|系统|重生|穿越|无敌|天赋|机甲|修仙|宗门|末世|爽文|漫剧|沙雕动画|有声漫画|动态漫|纸扎|虫祖|装备栏|一口气看完)/u;
const RECAP_TAG_RE = /^(?:小说推文|沙雕动画|动态漫|ai动画|ai漫剧|ai剧情大片|漫剧|高分漫剧|超长漫剧|好看漫剧|一口气看完漫剧|爽文|爽剧|动漫解说|漫画解说|一口气看完)$/iu;

/**
 * Extracts closed `《...》` track titles plus any trailing truncated `《...` left by
 * Bilibili's 2-line card ellipsis truncation.
 */
export function extractTrackListStats(rawTitle) {
  const source = String(rawTitle || "");
  const closed = [...source.matchAll(/《([^》]{1,30})》/gu)];
  const withoutClosed = source.replace(/《[^》]{1,30}》/gu, "");
  const truncatedMatch = withoutClosed.match(/《([^》]{1,30})(?:\.{2,3}|…)?\s*$/u);
  const trackCount = closed.length + (truncatedMatch ? 1 : 0);
  const listedLength = closed.reduce((total, m) => total + normalizeTitle(m[1]).length, 0)
    + (truncatedMatch ? normalizeTitle(truncatedMatch[1]).length : 0);
  const cleanOutside = truncatedMatch
    ? withoutClosed.slice(0, truncatedMatch.index)
    : withoutClosed;
  const outsideLen = normalizeTitle(cleanOutside).length;
  return { trackCount, listedLength, outsideLen };
}

/**
 * Multi-signal detector for Bilibili long music compilations, emo / Hi-Res / gufeng
 * playlists, song medleys, and music-aggregator channels WITHOUT requiring tag API calls,
 * and NEVER falsely unblocked by incidental "影视/电影/游戏" tags.
 */
export function musicCompilationEvidence(item) {
  if (item.category === "live" || String(item.videoId || "").startsWith("live:")) return null;
  const rawTitle = String(item.title || "");
  const title = normalizePhrase(rawTitle);
  const authorName = normalizePhrase(item.authorName || "");
  const tags = Array.isArray(item.tags) ? item.tags.slice(0, 30).map(tag => normalizePhrase(cleanText(tag, 100))) : [];
  const tname = normalizePhrase(item.tname || "");

  const duration = Number.isFinite(item.duration) ? item.duration : null;
  const unknownDuration = duration === null;
  const long8m = duration !== null && duration >= 480;
  const long10m = duration !== null && duration >= 600;
  const long15m = duration !== null && duration >= 900;
  const isMusicZone = Boolean(tname && isInParentZone(tname, "音乐"));

  const hasMusicAuthor = Boolean(authorName && MUSIC_AUTHOR_RE.test(authorName) && !AUTHOR_EXCLUDED_RE.test(authorName));
  const hasQuotedSentence = QUOTED_MOOD_RE.test(rawTitle);
  const hasDurationWord = DURATION_WORD_RE.test(rawTitle);
  const hasStrongBracket = MUSIC_STRONG_BRACKET_RE.test(rawTitle);
  const hasMediumBracket = MUSIC_MEDIUM_BRACKET_RE.test(rawTitle);

  // 1. Track list `《...》《...》` (checked BEFORE tag exclusions so spam tags like "影视金曲" NEVER unblock a pure tracklist!)
  const { trackCount, listedLength, outsideLen } = extractTrackListStats(rawTitle);
  const mostlyList = trackCount >= 3 && (outsideLen <= Math.max(20, listedLength * 0.85) || trackCount >= 4);
  if (mostlyList && !TRACKLIST_EXCLUDED_RE.test(title) && (long8m || unknownDuration || hasMusicAuthor)) {
    return `${trackCount} 首书名号曲目连排${long8m ? " + 长时长" : ""}，疑似长歌单`;
  }

  // 1b. Numbered song list without 《》 (e.g. "01.清明雨上 02.素颜 03.断桥残雪")
  const numberedTracks = rawTitle.match(NUMBERED_TRACK_RE) || [];
  if (numberedTracks.length >= 3 && !TRACKLIST_EXCLUDED_RE.test(title) && !MUSIC_TITLE_EXCLUDED_RE.test(title) && (long8m || unknownDuration || hasMusicAuthor)) {
    return `${numberedTracks.length} 首编号曲目连排${long8m ? " + 长时长" : ""}，疑似长歌单`;
  }

  // Strict title/tag exclusion guard (only genuine lessons, walkthroughs, commentary — NOT bare "影视/电影/游戏" tags!)
  if (MUSIC_TITLE_EXCLUDED_RE.test(title) || tags.some(tag => MUSIC_TAG_EXCLUDED_RE.test(normalizeTitle(tag)))) {
    return null;
  }

  // 2. Explicit compilation tags (when tags are available)
  const compilationTags = tags.filter(tag => COMPILATION_TAG_RE.test(normalizeTitle(tag)));
  if (compilationTags.length && (long8m || unknownDuration || hasMusicAuthor)) {
    return `公开标签：${compilationTags.join("、")}${long8m ? " + 长时长" : ""}，疑似歌曲合集`;
  }

  // 3. Explicit unambiguous compilation phrase (歌单 / playlist / 音乐合集 / 热门音乐 / 宝藏古风音乐 / emo音乐)
  const explicitPhraseMatch = title.match(MUSIC_EXPLICIT_PHRASE_RE) || rawTitle.match(MUSIC_EXPLICIT_PHRASE_RE);
  if (explicitPhraseMatch && (long8m || unknownDuration || hasMusicAuthor || hasQuotedSentence || hasDurationWord)) {
    return `歌单/合集特征「${explicitPhraseMatch[0]}」${hasMusicAuthor ? ` + 音乐号 UP「${item.authorName}」` : ""}`;
  }

  // 4. Classic 2-word combination (music style + compilation/length word)
  const explicitCombo = MUSIC_COMPILATION_WORD_1.test(title) && MUSIC_COMPILATION_WORD_2.test(title);
  if (explicitCombo && (long8m || hasMusicAuthor)) {
    return tname ? `音乐合集措辞（${tname}）+ 长时长，疑似歌曲串烧` : "音乐合集措辞 + 长时长，疑似歌曲串烧";
  }

  // 5. Strong audio/mood bracket tag (【emo】【Hi-Res】【无损】【古风】【伤感】...)
  if (hasStrongBracket) {
    if (long10m || hasMusicAuthor || (hasQuotedSentence && (duration === null || duration >= 300))) {
      const bracketTag = rawTitle.match(MUSIC_STRONG_BRACKET_RE)?.[0] || "音频标签";
      return `音频/歌单前缀 ${bracketTag}${hasQuotedSentence ? " + 情绪金句" : ""}${long10m ? " + 10 分钟以上" : ""}`;
    }
  }

  // 6. Medium playlist bracket tag (【深夜】【重制版】【宝藏】【治愈】...) + corroborating signals
  if (hasMediumBracket && long10m && (hasQuotedSentence || hasMusicAuthor || hasDurationWord || isMusicZone)) {
    const bracketTag = rawTitle.match(MUSIC_MEDIUM_BRACKET_RE)?.[0] || "歌单前缀";
    return `歌单模板 ${bracketTag} + 长时长${hasMusicAuthor ? ` + 音乐号 UP「${item.authorName}」` : ""}`;
  }

  // 7. Music-aggregator UP channel name + long duration or playlist structure
  if (hasMusicAuthor && (long10m || hasQuotedSentence || trackCount >= 2 || hasDurationWord)) {
    return `音乐合集 UP 主「${item.authorName}」${long10m ? " + 10 分钟以上" : " + 歌单结构"}`;
  }

  // 8. Music partition (`tname` in 音乐, excluding live concerts `音乐现场` & lessons `音乐教学`) + >=15 min + playlist template
  if (isMusicZone && tname !== "音乐现场" && tname !== "音乐教学" && long15m && (hasQuotedSentence || hasDurationWord || trackCount >= 2)) {
    return `音乐分区（${tname}）+ 15 分钟以上歌单模板`;
  }

  // 9. Standalone poetic quote title (no bracket, e.g. "“后来我们连再见都没好好说”") + >=12 min + low views or near-zero danmaku
  if (
    STANDALONE_QUOTE_RE.test(rawTitle)
    && duration !== null && duration >= 720
    && (
      (Number.isFinite(item.views) && item.views < 30000)
      || (Number.isFinite(item.danmaku) && item.danmaku < 10)
    )
  ) {
    return "纯金句文案 + 12 分钟以上低互动，疑似情绪/背景音歌单";
  }

  return null;
}

export function musicCompilationNeedsTags(item) {
  if (item.category === "live" || String(item.videoId || "").startsWith("live:")) return false;
  return Number.isFinite(item.duration) && item.duration >= 480 && !musicCompilationEvidence(item);
}

/**
 * Detects explicit ads, business promotions, and "创作推广" cards.
 */
export function adPromotionEvidence(item) {
  if (item.isAd === true || item.category === "ad") {
    return "商业广告 / 推广卡片";
  }
  const reason = normalizePhrase(item.rcmdReason || "");
  if (reason && AD_REASON_RE.test(reason)) {
    return `推荐标记：${item.rcmdReason}`;
  }
  return null;
}

/**
 * Detects low-effort clickbait / sensational marketing videos while excluding genuine tutorials & science.
 */
export function clickbaitMarketingEvidence(item) {
  if (item.category === "live" || String(item.videoId || "").startsWith("live:")) return null;
  const rawTitle = String(item.title || "");
  const title = normalizePhrase(rawTitle);
  const authorName = normalizePhrase(item.authorName || "");
  if (!title || CLICKBAIT_EXCLUDED_RE.test(title)) return null;

  const strongHit = rawTitle.match(CLICKBAIT_STRONG_RE);
  const patternHit = rawTitle.match(CLICKBAIT_PATTERN_RE);
  const marketingAuthor = Boolean(authorName && CLICKBAIT_AUTHOR_RE.test(authorName));
  const heavyPunct = (rawTitle.match(/[！!？?]{2,}|[！!].*[？?]/gu) || []).length > 0;

  if (strongHit && (patternHit || marketingAuthor || heavyPunct)) {
    return `震惊体营销词「${strongHit[0]}」${marketingAuthor ? ` + 营销号特征「${item.authorName}」` : ""}`;
  }
  if (strongHit && rawTitle.length <= 36) {
    return `标题党营销措辞「${strongHit[0]}」`;
  }
  if (patternHit && marketingAuthor) {
    return `模板化盘点标题 + 营销号特征「${item.authorName}」`;
  }
  return null;
}

/**
 * Detects multi-hour multi-season AI comic / novel / shuangwen recap spam
 * (e.g. "【1-2季】首席诡异...", "【1-3季】天赋骨...", "1-2季【一拳众生平】...").
 */
export function longRecapSpamEvidence(item) {
  if (item.category === "live" || String(item.videoId || "").startsWith("live:")) return null;
  const rawTitle = String(item.title || "");
  const title = normalizePhrase(rawTitle);
  if (!title || RECAP_EXCLUDED_RE.test(title)) return null;

  const duration = Number.isFinite(item.duration) ? item.duration : null;
  const tags = Array.isArray(item.tags) ? item.tags.slice(0, 30).map(t => normalizeTitle(cleanText(t, 100))) : [];
  const seasonHit = title.match(SEASON_RANGE_RE) || rawTitle.match(SEASON_RANGE_RE);
  const shuangwenHit = title.match(SHUANGWEN_CUE_RE);
  const recapTagHit = tags.find(t => RECAP_TAG_RE.test(t));

  if (seasonHit && (duration === null || duration >= 2400)) {
    return `多季超长合集模板「${seasonHit[0].trim()}」${duration >= 3600 ? `（${Math.round(duration / 3600 * 10) / 10} 小时）` : ""}`;
  }
  if (shuangwenHit && FULL_SERIES_BRACKET_RE.test(rawTitle) && (duration === null || duration >= 2400)) {
    return `全集合集前缀 + 爽文/漫剧特征「${shuangwenHit[0]}」`;
  }
  if (recapTagHit && (duration === null || duration >= 1800)) {
    return `漫剧/推文标签「${recapTagHit}」+ 超长合集`;
  }
  if (duration !== null && duration >= 7200 && shuangwenHit) {
    return `2 小时以上爽文/漫剧特征「${shuangwenHit[0]}」`;
  }
  return null;
}

export const HEURISTIC_EVALUATORS = Object.freeze({
  "music-compilation": {
    match: musicCompilationEvidence,
    needsTags: musicCompilationNeedsTags,
    needsZone: item => Number.isFinite(item.duration) && item.duration >= 900 && !item.tname && !musicCompilationEvidence(item)
  },
  "ad-promotion": {
    match: adPromotionEvidence,
    needsTags: () => false,
    needsZone: () => false
  },
  "clickbait-marketing": {
    match: clickbaitMarketingEvidence,
    needsTags: () => false,
    needsZone: () => false
  },
  "long-recap-spam": {
    match: longRecapSpamEvidence,
    needsTags: item => Number.isFinite(item.duration) && item.duration >= 1800 && !longRecapSpamEvidence(item),
    needsZone: () => false
  }
});
