import { MAX_SAMPLES, MAX_TERMS, MAX_REGEX } from "./catalog.js";
import { toSimplified } from "./t2s.js";

const ZERO_WIDTH_RE = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u00ad]+/gu;
const NON_ALNUM_RE = /[^\p{L}\p{N}]+/gu;
const DOTTED_ACRONYM_RE = /(?<![a-z0-9])(?:[a-z]\.){2,}[a-z]?(?![a-z0-9])/gu;

export const cleanText = (value, limit = 512) => String(value ?? "").trim().slice(0, limit);

export const bound = (value, fallback, minimum, maximum) =>
  Number.isFinite(Number(value)) ? Math.min(maximum, Math.max(minimum, Number(value))) : fallback;

/**
 * Compact normalization: NFKC + Traditional->Simplified + lowercase + strip punctuation & spaces.
 * Best for CJK phrase matching (handles obfuscated spacing like "微 博" or "原·神").
 */
export function normalizeTitle(value) {
  return toSimplified(String(value ?? "").normalize("NFKC"))
    .toLowerCase()
    .replace(ZERO_WIDTH_RE, "")
    .replace(NON_ALNUM_RE, "");
}

/**
 * Boundary-preserving normalization: NFKC + T2S + lowercase + strip zero-width + collapse dotted acronyms & whitespace.
 * Preserves Latin/alphanumeric word boundaries so "AI" matches "AI 教程" / "A.I.绘画" but NOT "railway".
 */
export function normalizePhrase(value) {
  return toSimplified(String(value ?? "").normalize("NFKC"))
    .toLowerCase()
    .replace(ZERO_WIDTH_RE, "")
    .replace(DOTTED_ACRONYM_RE, match => match.replace(/\./gu, ""))
    .replace(/\s+/gu, " ")
    .trim();
}

export function normalizeTag(value) {
  return normalizePhrase(value);
}

export function normalizeAuthorName(value) {
  return normalizePhrase(value);
}

export function terms(value, limit = MAX_TERMS) {
  const items = Array.isArray(value) ? value : String(value ?? "").split(/[\n,，]/u);
  const seen = new Set();
  const result = [];
  for (const raw of items) {
    const cleaned = cleanText(raw, 100);
    if (!/[\p{L}\p{N}]/u.test(cleaned)) continue;
    const key = normalizePhrase(cleaned);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= limit) break;
  }
  return result;
}

export function sampleTitles(value) {
  const items = Array.isArray(value) ? value : String(value ?? "").split(/\r?\n/u);
  const result = [...new Set(items.map(item => cleanText(item)).filter(Boolean))];
  if (result.length > MAX_SAMPLES) {
    throw new Error(`最多支持 ${MAX_SAMPLES} 个参考标题样本。`);
  }
  if (result.some(title => (title.match(/[\p{L}\p{N}]/gu) || []).length < 6)) {
    throw new Error("每个参考标题样本至少需要 6 个文字或数字。");
  }
  return result;
}

/**
 * Compiles a single term for fast repeated matching.
 */
export function compileTerm(raw) {
  const phrase = normalizePhrase(raw);
  const compact = normalizeTitle(raw);
  const hasLatin = /[a-z]/u.test(phrase);
  return { raw, phrase, compact, hasLatin };
}

/**
 * Matches a pre-compiled term against pre-normalized text (`{ phrase, compact }`).
 */
export function matchCompiledTerm(prepared, term) {
  if (!term.compact) return false;
  if (!term.hasLatin) {
    return prepared.compact.includes(term.compact);
  }
  const haystack = prepared.phrase;
  const needle = term.phrase;
  if (!needle) return false;
  let offset = haystack.indexOf(needle);
  while (offset >= 0) {
    const before = offset > 0 ? haystack[offset - 1] : "";
    const after = offset + needle.length < haystack.length ? haystack[offset + needle.length] : "";
    const beforeOk = !before || !/[a-z0-9_]/u.test(before);
    const afterOk = !after || !/[a-z0-9_]/u.test(after);
    if (beforeOk && afterOk) return true;
    offset = haystack.indexOf(needle, offset + 1);
  }
  return false;
}

export function phraseMatches(text, rawTerm) {
  const prepared = typeof text === "string"
    ? { phrase: normalizePhrase(text), compact: normalizeTitle(text) }
    : text;
  const compiled = typeof rawTerm === "string" ? compileTerm(rawTerm) : rawTerm;
  return matchCompiledTerm(prepared, compiled);
}

/**
 * Heuristic ReDoS guard: rejects nested quantifiers, backreferences with quantifiers, and overlong patterns.
 */
const NESTED_QUANTIFIER_RE = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/u;
const ALT_OVERLAP_QUANTIFIER_RE = /\((?:[^()\\]|\\.)*\|(?:[^()\\]|\\.)*\)[+*{]/u;
const ALLOWED_REGEX_FLAGS = /^[imu]*$/u;

export function parseRegexEntry(entry) {
  if (entry && typeof entry === "object" && typeof entry.pattern === "string") {
    return {
      pattern: entry.pattern.trim(),
      flags: sanitizeRegexFlags(entry.flags ?? "iu")
    };
  }
  const text = String(entry ?? "").trim();
  if (!text) return null;
  const slashMatch = text.match(/^\/(.+)\/([a-z]*)$/su);
  if (slashMatch) {
    return { pattern: slashMatch[1], flags: sanitizeRegexFlags(slashMatch[2] || "iu") };
  }
  return { pattern: text, flags: "iu" };
}

function sanitizeRegexFlags(flags) {
  const unique = [...new Set(String(flags || "iu").replace(/[^imu]/gu, ""))].sort().join("");
  return unique || "iu";
}

export function validateRegexList(input) {
  const rawList = Array.isArray(input) ? input : String(input ?? "").split(/\r?\n/u);
  const result = [];
  const seen = new Set();
  for (const item of rawList) {
    const parsed = parseRegexEntry(item);
    if (!parsed || !parsed.pattern) continue;
    if (parsed.pattern.length > 200) {
      throw new Error("单条正则表达式长度不能超过 200 个字符。");
    }
    if (!ALLOWED_REGEX_FLAGS.test(parsed.flags)) {
      throw new Error("正则标志仅支持 i、m、u。");
    }
    if (NESTED_QUANTIFIER_RE.test(parsed.pattern) || ALT_OVERLAP_QUANTIFIER_RE.test(parsed.pattern)) {
      throw new Error(`正则表达式存在回溯风险，已拒绝：${parsed.pattern}`);
    }
    try {
      // Ensure valid RegExp with unicode flag when possible
      new RegExp(parsed.pattern, parsed.flags);
    } catch {
      throw new Error(`正则表达式语法无效：${parsed.pattern}`);
    }
    const key = `/${parsed.pattern}/${parsed.flags}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(parsed);
      if (result.length > MAX_REGEX) {
        throw new Error(`单条规则最多支持 ${MAX_REGEX} 个正则表达式。`);
      }
    }
  }
  return result;
}

export function compileRegexList(list) {
  if (!Array.isArray(list) || !list.length) return [];
  const compiled = [];
  for (const entry of list) {
    const parsed = parseRegexEntry(entry);
    if (!parsed?.pattern) continue;
    try {
      const normalizedPattern = toSimplified(parsed.pattern);
      compiled.push({
        raw: `/${parsed.pattern}/${parsed.flags}`,
        regex: new RegExp(normalizedPattern, parsed.flags)
      });
    } catch {
      // Skip invalid entries defensively during runtime compilation
    }
  }
  return compiled;
}

export function parseDuration(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  }
  const str = String(value ?? "").trim();
  if (!str) return null;
  const match = str.match(/^(?:(\d+):)?(\d{1,5}):(\d{1,2})$/u);
  if (!match) return null;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (seconds > 59 || (match[1] && minutes > 59)) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

/**
 * Parses Bilibili stat counts like "12.3万", "1.5亿", "8,560", "456", "2.1w".
 */
export function parseCompactNumber(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  }
  const str = String(value ?? "").normalize("NFKC").replace(/,/gu, "").trim();
  if (!str || str === "-" || str === "--") return null;
  const match = str.match(/^(\d+(?:\.\d+)?)\s*(万|亿|w|k)?$/iu);
  if (!match) return null;
  const base = Number(match[1]);
  if (!Number.isFinite(base)) return null;
  const unit = (match[2] || "").toLowerCase();
  if (unit === "亿") return Math.round(base * 1e8);
  if (unit === "万" || unit === "w") return Math.round(base * 1e4);
  if (unit === "k") return Math.round(base * 1e3);
  return Math.round(base);
}

const CN_DIGIT_MAP = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function parseSimpleCnNumber(raw) {
  if (/^\d+$/u.test(raw)) return String(Number(raw));
  if (raw === "十") return "10";
  if (raw.length === 1 && Object.hasOwn(CN_DIGIT_MAP, raw)) return String(CN_DIGIT_MAP[raw]);
  const tenIdx = raw.indexOf("十");
  if (tenIdx >= 0 && raw.length <= 3) {
    const tens = tenIdx === 0 ? 1 : (CN_DIGIT_MAP[raw[0]] ?? NaN);
    const ones = tenIdx === raw.length - 1 ? 0 : (CN_DIGIT_MAP[raw[tenIdx + 1]] ?? NaN);
    if (Number.isFinite(tens) && Number.isFinite(ones)) return String(tens * 10 + ones);
  }
  return raw;
}

/**
 * Extracts a canonical episode/part identifier from a video title to avoid falsely
 * merging sequential episodes as duplicates.
 */
export function extractEpisodeMarker(title) {
  const s = normalizePhrase(title);
  if (!s) return "";
  const parts = [];

  // 1. S01E02 style
  const se = s.match(/\bs(\d{1,2})\s*e(\d{1,3})\b/u);
  if (se) parts.push(`s${Number(se[1])}e${Number(se[2])}`);

  // 2. 第X集/期/章/节/回/话/弹/讲/课/季/部
  const cnEp = s.match(/第\s*([零一二两三四五六七八九十百\d]+)\s*(集|期|章|节|回|话|弹|讲|课|季|部|篇)/u);
  if (cnEp) parts.push(`ep:${cnEp[2]}:${parseSimpleCnNumber(cnEp[1])}`);

  // 3. EP01 / Part 2 / Vol.3 / P1 / #1 / No.2
  const enEp = s.match(/(?:^|[\s【\[\(（\-_·/])(?:(ep|part|vol|no)\.?\s*0*(\d{1,4})|p0*(\d{1,3})(?=[\s】\]\)）\-_·/]|$)|#0*(\d{1,4})(?=\D|$))/u);
  if (enEp) {
    const num = Number(enEp[2] || enEp[3] || enEp[4]);
    const kind = enEp[1] || (enEp[3] ? "p" : "#");
    parts.push(`${kind}:${num}`);
  }

  // 4. 上/中/下/前/后/完结 篇/集/部 or bracketed 【上】/(下)
  const part = s.match(/(?:[【\[\(（]\s*(上|中|下|前篇|中篇|后篇|完结篇|完结)\s*[】\]\)）]|(上集|中集|下集|上篇|中篇|下篇|前篇|后篇|完结篇)(?:$|[\s】\]\)）\-_·/]))/u);
  if (part) parts.push(`part:${(part[1] || part[2]).replace(/[集篇]/gu, "")}`);

  // 5. Leading bare episode number (e.g. "01《黑神话》...", "02. xxx") & trailing number ("(1)", "】02")
  const leadNum = s.match(/^\s*0*(\d{1,3})\s*(?=[《【\[（(.\-—、])/u);
  if (leadNum) parts.push(`lead:${Number(leadNum[1])}`);
  const trailing = s.match(/(?:[\(（\[]\s*0*(\d{1,3})\s*[\)）\]]|[】\]）)\s]0*(\d{1,3}))\s*$/u);
  if (trailing) parts.push(`num:${Number(trailing[1] || trailing[2])}`);

  // 6. Calendar date marker (prevents merging daily vlogs/replays like "12月21日" vs "12月22日")
  const cnDate = s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/u);
  if (cnDate) parts.push(`date:${Number(cnDate[1])}-${Number(cnDate[2])}`);
  else {
    const isoDate = s.match(/\b20\d{2}[.\-/](\d{1,2})[.\-/](\d{1,2})\b/u);
    if (isoDate) parts.push(`date:${Number(isoDate[1])}-${Number(isoDate[2])}`);
  }

  return parts.join("|");
}

/**
 * Splits a Bilibili video title into clickable phrase chips (bracketed phrases,
 * quoted titles, English/number tokens, and CJK segments) for 1-click keyword picking.
 */
export function extractTitleTokens(title, maxTokens = 14) {
  const raw = String(title ?? "").trim();
  if (!raw) return [];
  const seen = new Set();
  const out = [];
  const push = candidate => {
    const cleaned = cleanText(candidate, 32).replace(/^[【\[\(（《「『"'#]+|[】\]\)）》」』"'#]+$/gu, "").trim();
    if (!cleaned || cleaned.length < 2) return;
    if (/^\d+$/u.test(cleaned)) return;
    const key = normalizePhrase(cleaned);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(cleaned);
  };

  // 1. Prioritize bracketed tags & book/song titles: 【...】 《...》 #...#
  for (const m of raw.matchAll(/[【\[《「『]([^】\]》」』]{2,24})[】\]》」』]|#([^#\s]{2,20})#/gu)) {
    push(m[1] || m[2]);
  }

  // 2. Split remaining text by punctuation & spaces
  const segments = raw
    .replace(/[【\[《「『][^】\]》」』]*[】\]》」』]/gu, " ")
    .split(/[\s,，。！？!?:：;；、|｜/\\\-—~～·•()（）\[\]]+/u);

  for (const seg of segments) {
    const s = seg.trim();
    if (!s) continue;
    // Extract embedded Latin/number words (e.g. "AI", "Rust", "GPT4", "TypeScript")
    for (const en of s.matchAll(/[A-Za-z][A-Za-z0-9_+.-]{1,20}/gu)) {
      push(en[0]);
    }
    // Extract CJK chunks
    for (const zh of s.matchAll(/[\u4e00-\u9fff]{2,12}/gu)) {
      push(zh[0]);
    }
    if (s.length <= 14) push(s);
  }

  return out.slice(0, maxTokens);
}

