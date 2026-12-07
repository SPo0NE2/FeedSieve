import { cleanText, normalizeTitle, normalizePhrase } from "./text.js";
import { isInParentZone } from "./bilibili-zones.js";

const MUSIC_EXCLUDED_RE = /(乐理|解析|分析|解读|教学|教程|学唱|电影|小说|书评|读书|影视|电视剧|解说|讲解|游戏|通关|实况|攻略|试吃|测评|开箱|纪录片|脱口秀|相声|评书|有声书|演奏教程|编曲教程|混音教程|演唱会|音乐会|交响乐|专场演出|vlog)/iu;

// Direct unambiguous music-compilation phrases in title
const MUSIC_EXPLICIT_PHRASE_RE = /(歌单|音乐合集|歌曲合集|老歌合集|热歌合集|金曲合集|情歌合集|纯音乐合集|古风音乐合集|emo合集|emo音乐|音乐串烧|歌曲串烧|热门音乐|宝藏.{0,6}音乐|音乐连播|循环歌单|九宫格音乐|车载音乐|无损音乐|无损歌单|听歌合集|bgm合集|助眠音乐|学习音乐|纯音乐.{0,4}合集|音乐.{0,4}合集|精选歌单|古风歌单|伤感歌单|深夜歌单)/iu;

// Classic 2-part compilation words
const MUSIC_COMPILATION_WORD_1 = /(老歌|金曲|歌曲|音乐|热歌|情歌|粤语|经典|怀旧|伤感|dj|车载|华语|欧美|日系|古风|纯音乐|轻音乐|bgm|emo|hi-?res|hires|无损|flac|民谣|翻唱|电音|说唱|r&b|lofi|lo-fi|失眠|助眠)/iu;
const MUSIC_COMPILATION_WORD_2 = /(合集|串烧|连播|精选|歌单|连听|循环|首|小时|分钟|一口气听|重制版|分享|推荐)/u;

// Strong bracketed music/audio/mood tags common on Bilibili music-playlist feeds:
// e.g. 【emo】 【Hi-Res】 【无损】 【宝藏古风音乐】 【古风歌单】 【纯音乐】 【深夜emo】 【伤感】
const MUSIC_STRONG_BRACKET_RE = /[【\[（(]\s*(?:emo|深夜emo|伤感emo|hi-?res|hires|无损|无损音质|flac|sq|hq|3d环绕|8d环绕|杜比|全景声|纯音乐|轻音乐|古风|伤感|失眠|助眠|lofi|lo-fi|bgm|单曲循环|车载|dj|热歌|老歌|金曲|情歌|华语|粤语|民谣|翻唱|音乐|歌单|[^\s】\]）)]{1,8}(?:歌单|音乐|热歌|老歌|金曲|情歌|串烧|bgm|emo))\s*[】\]）)]/iu;

// Medium bracketed playlist wrapper tags (need supporting signal: duration + quote/author/music-word)
const MUSIC_MEDIUM_BRACKET_RE = /[【\[（(]\s*(?:深夜|治愈|循环|自用|日推|精选|重制版|沉浸式|宝藏[^\s】\]）)]{0,8}|听歌|怀旧|经典|私人歌单|循环向)\s*[】\]）)]/iu;

// Quoted poetic/mood sentence very characteristic of Bilibili emo / Hi-Res / gufeng playlists:
// e.g. “淤青是不会消失的 我偶尔摸摸膝盖还是会痛” / “天冷了，又到了听罗生门的季节”
const QUOTED_MOOD_RE = /[“"「『][^”"」』]{4,60}[”"」』]?/u;

// Duration phrasing inside title: e.g. "45分钟", "1小时", "30首"
const DURATION_WORD_RE = /\d+\s*(?:分钟|小时|首)/u;

// Music-aggregator UP channel names (e.g. 精选Music, 清越音乐, 音符杂货店, 心蓝BGM, 茉莉歌单)
const MUSIC_AUTHOR_RE = /(歌单|音乐|music|bgm|电台|\bfm\b|音符|听歌|旋律|唱片|乐库|曲库|点歌|留声|听风|曲社|音悦|乐坊|音乐馆|单曲循环)/iu;
const AUTHOR_EXCLUDED_RE = /(游戏|解说|科普|美食|测评|电影|影视|官方|工作室|新闻|教育|课堂|考研|编程|数码)/iu;

const COMPILATION_TAG_RE = /^(?:精选|推荐|每日|日推|宝藏|超长|超超长|超超超长|长|emo|车载|怀旧|经典|古风|深夜|伤感|助眠|无损)?歌单$|^(?:音乐|歌曲|老歌|金曲|音乐精选|纯音乐|热歌|emo|古风)合集$|^(?:歌曲|音乐|dj)?串烧$|^(?:九)?宫格音乐$|^音乐连播$|^音乐合集$/iu;

const AD_REASON_RE = /(创作推广|商业推广|品牌推广|广告|赞助|推广)/u;

// Clickbait / low-effort marketing heuristic
const CLICKBAIT_EXCLUDED_RE = /(科普|教程|教学|源码|开源|论文|评测|拆解|原理|官方文档|纪录片|公开课|讲座|发布会|财报)/iu;
const CLICKBAIT_STRONG_RE = /(震惊|万万没想到|全网疯传|紧急通知|刚刚曝光|真相大白|背后原因令人|千万别买|千万不要|后悔知道太晚|看完沉默了|全网炸锅|彻底凉了|再不看就晚了|国家终于出手|内幕曝光|细思极恐)/u;
const CLICKBAIT_PATTERN_RE = /(?:一口气看完.{0,12}盘点|盘点.{0,12}(?:最惨|最离谱|最恶心|十大|八大)|为什么.{0,12}(?:没人|不敢|彻底)|这才是.{0,10}真相)/u;
const CLICKBAIT_AUTHOR_RE = /(盘点|说事|观察室|微资讯|热点|揭秘|有料|娱评|八卦|猛料)/u;

/**
 * Extracts closed `《...》` track titles plus any trailing truncated `《...` left by
 * Bilibili's 2-line card ellipsis truncation.
 */
function extractTrackListStats(rawTitle) {
  const source = String(rawTitle || "");
  const closed = [...source.matchAll(/《([^》]{1,30})》/gu)];
  const withoutClosed = source.replace(/《[^》]{1,30}》/gu, "");
  // Handle truncated trailing track like `《雅俗共赏...` or `《虚...`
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
 * playlists, song medleys, and music-aggregator channels WITHOUT requiring tag API calls.
 * Excludes music lessons, theory analysis, game walkthroughs, film reviews, and live streams.
 */
export function musicCompilationEvidence(item) {
  if (item.category === "live" || String(item.videoId || "").startsWith("live:")) return null;
  const rawTitle = String(item.title || "");
  const title = normalizePhrase(rawTitle);
  const authorName = normalizePhrase(item.authorName || "");
  const tags = Array.isArray(item.tags) ? item.tags.slice(0, 30).map(tag => normalizePhrase(cleanText(tag, 100))) : [];
  const tname = normalizePhrase(item.tname || "");

  if (MUSIC_EXCLUDED_RE.test(title) || tags.some(tag => MUSIC_EXCLUDED_RE.test(tag))) return null;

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

  // 1. Explicit compilation tags (when tags are already available)
  const compilationTags = tags.filter(tag => COMPILATION_TAG_RE.test(normalizeTitle(tag)));
  if (compilationTags.length && (long8m || unknownDuration || hasMusicAuthor)) {
    return `公开标签：${compilationTags.join("、")}${long8m ? " + 长时长" : ""}，疑似歌曲合集`;
  }

  // 2. Track list `《...》《...》` (truncation-safe for Bilibili 2-line homepage cards)
  const { trackCount, listedLength, outsideLen } = extractTrackListStats(rawTitle);
  const mostlyList = trackCount >= 3 && (outsideLen <= Math.max(20, listedLength * 0.85) || trackCount >= 4);
  if (mostlyList && (long8m || unknownDuration || hasMusicAuthor)) {
    return `${trackCount} 首书名号曲目连排${long8m ? " + 长时长" : ""}，疑似长歌单`;
  }

  // 3. Explicit unambiguous compilation phrase (歌单 / 音乐合集 / 热门音乐 / 宝藏古风音乐 / emo音乐)
  const explicitPhraseMatch = rawTitle.match(MUSIC_EXPLICIT_PHRASE_RE);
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

  // 8. Music partition (`tname` in 音乐) + >=15 min + playlist template
  if (isMusicZone && long15m && (hasQuotedSentence || hasDurationWord || trackCount >= 2)) {
    return `音乐分区（${tname}）+ 15 分钟以上歌单模板`;
  }

  return null;
}

export function musicCompilationNeedsTags(item) {
  if (item.category === "live" || String(item.videoId || "").startsWith("live:")) return false;
  return Number.isFinite(item.duration) && item.duration >= 600 && !musicCompilationEvidence(item);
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

export const HEURISTIC_EVALUATORS = Object.freeze({
  "music-compilation": {
    match: musicCompilationEvidence,
    needsTags: musicCompilationNeedsTags
  },
  "ad-promotion": {
    match: adPromotionEvidence,
    needsTags: () => false
  },
  "clickbait-marketing": {
    match: clickbaitMarketingEvidence,
    needsTags: () => false
  }
});
