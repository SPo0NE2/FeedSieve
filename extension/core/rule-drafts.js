import { validateRule, PROMOTION_CATEGORIES } from "./model.js";
import { canonicalContentId } from "./video.js";

/**
 * Builds clean v2 rule drafts from a Bilibili card item.
 */
export function buildCardRuleDraft(kind, item, options = {}) {
  const action = options.action || "block";
  const base = {
    name: options.name,
    action,
    priority: options.priority ?? 0,
    ...(action === "quota" ? { limit: options.limit ?? 2 } : {}),
    ...(action === "block" && options.expiresAt ? { expiresAt: options.expiresAt } : {}),
    ...(options.filters ? { filters: options.filters } : {})
  };

  switch (kind) {
    case "author": {
      const authors = {};
      if (item.authorId) authors.uids = [String(item.authorId)];
      else if (item.authorName) authors.names = [String(item.authorName)];
      return validateRule({
        ...base,
        name: base.name || `${action === "allow" ? "放行" : "屏蔽"} UP：${item.authorName || item.authorId}`,
        match: { authors }
      });
    }
    case "author-pattern": {
      const pattern = options.pattern || item.authorName;
      return validateRule({
        ...base,
        name: base.name || `UP 模式：${pattern}`,
        match: { authors: { patterns: [pattern] } }
      });
    }
    case "video": {
      const id = canonicalContentId(item.videoId);
      return validateRule({
        ...base,
        name: base.name || `${action === "allow" ? "放行" : "屏蔽"}内容：${item.title?.slice(0, 26) || id}`,
        match: { contentIds: [id] }
      });
    }
    case "keywords": {
      const list = options.terms ?? [];
      return validateRule({
        ...base,
        name: base.name || `关键词：${Array.isArray(list) ? list.slice(0, 2).join(" / ") : String(list).slice(0, 24)}`,
        match: {
          text: {
            terms: list,
            mode: options.mode || "any",
            fields: options.fields || ["title"]
          }
        },
        ...(options.exclude ? { exclude: options.exclude } : {})
      });
    }
    case "similar": {
      const positives = options.samples || (item.title ? [item.title] : []);
      return validateRule({
        ...base,
        name: base.name || `相似组：${(positives[0] || "").slice(0, 24)}`,
        match: {
          samples: {
            positive: positives,
            threshold: options.threshold ?? 0.72
          }
        }
      });
    }
    case "tag": {
      const include = options.tags || (item.tname ? [item.tname] : []);
      return validateRule({
        ...base,
        name: base.name || `标签/分区：${Array.isArray(include) ? include.slice(0, 2).join(" / ") : include}`,
        match: { tags: { include, mode: options.mode || "any" } }
      });
    }
    case "category": {
      const categories = options.categories || (item.category ? [item.category] : []);
      return validateRule({
        ...base,
        name: base.name || `${action === "allow" ? "放行" : "屏蔽"}：${categories.map(c => PROMOTION_CATEGORIES[c]).join(" / ")}`,
        match: { categories }
      });
    }
    default:
      throw new Error(`不支持的快捷规则类型：${kind}`);
  }
}
