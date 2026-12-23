/**
 * User-initiated native Bilibili "不感兴趣" helper (Phase 2, verified against live Bilibili DOM).
 * NEVER runs silently in the background; only invoked when the user explicitly clicks
 * "×厌" (hover micro-button) or "不想看此类（反馈 B 站 + 训练模型）" in the card menu.
 *
 * Live Bilibili homepage DOM structure:
 * - Card wrapper: `.bili-video-card__wrap` (hovering triggers Vue to unhide `.bili-video-card__info--no-interest`)
 * - Native button: `.bili-video-card__info--no-interest` (hidden with `display:none` when logged out or unhovered)
 * - Dislike confirmation overlay: `.bili-video-card__no-interest` ("不感兴趣 将减少此类内容推荐 撤销")
 */

const NATIVE_TRIGGER_SELECTORS = [
  ".bili-video-card__info--no-interest",
  ".bili-video-card__info--dislike",
  ".bili-video-card__info--more",
  ".bili-video-card__stats--more",
  'button[aria-label*="不感兴趣"]'
];

const PREFERRED_OPTION_RE = /(不想看此类|不想看该分区|不想看该标签|减少此类|不感兴趣|内容不感兴趣|不想看UP主)/u;

function isDefinitelyLoggedOut(doc) {
  try {
    const cookie = typeof doc?.cookie === "string" ? doc.cookie : "";
    if (/(?:^|;\s*)DedeUserID=\d+/u.test(cookie)) return false;
    const host = doc?.location?.hostname || "";
    const hasAvatar = Boolean(doc?.querySelector?.(".header-avatar-wrap, .bili-avatar"));
    if (hasAvatar) return false;
    const hasLoginEntry = Boolean(doc?.querySelector?.(".header-login-entry, .go-login-btn"));
    return hasLoginEntry || (host.endsWith("bilibili.com") && cookie.length > 0);
  } catch {
    return false;
  }
}

function isVisible(el) {
  if (!el || !el.isConnected) return false;
  const style = typeof globalThis.getComputedStyle === "function" ? globalThis.getComputedStyle(el) : null;
  if (style && (style.display === "none" || style.visibility === "hidden")) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isOverlayConfirmed(card) {
  const overlay = card?.querySelector(".bili-video-card__no-interest");
  return Boolean(overlay && isVisible(overlay));
}

function findNativeOption(doc) {
  const selectors = [
    ".bili-video-card__info--no-interest-panel li",
    ".bili-video-card__info--no-interest-panel button",
    ".bili-video-card__info--no-interest-panel div",
    ".bili-popover li",
    ".bili-popover button",
    ".bili-popover [role='menuitem']",
    ".bili-popover div",
    ".v-popover-content li",
    ".v-popover-content button",
    ".v-popover-content div"
  ];
  const candidates = [];
  for (const sel of selectors) {
    let nodes;
    try { nodes = doc.querySelectorAll(sel); } catch { continue; }
    for (const node of nodes) {
      if (!isVisible(node)) continue;
      if (node.closest("#feedsieve-host") || node.closest(".bili-video-card__no-interest")) continue;
      if (node.children.length > 2) continue;
      const text = (node.textContent || "").trim();
      if (!text || text.length > 26) continue;
      if (PREFERRED_OPTION_RE.test(text)) {
        const priority = /此类|分区|标签|减少/u.test(text) ? 3 : /内容不感兴趣|不感兴趣/u.test(text) ? 2 : 1;
        candidates.push({ node, text, priority });
      }
    }
  }
  candidates.sort((a, b) => b.priority - a.priority);
  return candidates[0] || null;
}

function locateTrigger(card, requireVisible = false) {
  for (const sel of NATIVE_TRIGGER_SELECTORS) {
    const found = card.querySelector(sel);
    if (!found || found.closest?.(".feedsieve-dock")) continue;
    if (!requireVisible || isVisible(found)) return found;
  }
  return null;
}

async function pollUntil(fn, timeoutMs = 260, stepMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hit = fn();
    if (hit) return hit;
    await new Promise(resolve => setTimeout(resolve, stepMs));
  }
  return fn();
}

/**
 * Triggers Bilibili's native "不感兴趣" flow on the given card element.
 * Fast-exits at 0ms when definitely logged out (avoids triggering Bilibili's login modal).
 * Otherwise simulates hover on `.bili-video-card__wrap`, opens the native menu / clicks
 * the preferred category-level option, and verifies `.bili-video-card__no-interest` confirmation.
 * Returns `{ sent: boolean, verified?: boolean, label?: string, reason: string }`.
 */
export async function triggerNativeDislike(card, doc = globalThis.document) {
  if (!card || !card.isConnected || !doc) {
    return { sent: false, reason: "卡片已离开页面，仅已在本机屏蔽并训练模型。" };
  }

  if (isDefinitelyLoggedOut(doc)) {
    return {
      sent: false,
      reason: "当前未登录 B 站账号（原生不感兴趣需登录），已在本机秒屏蔽并训练本地模型。"
    };
  }

  // Wake Bilibili's Vue hover state on the card & inner wrap before checking visibility
  const wrap = card.querySelector(".bili-video-card__wrap") || card;
  try {
    wrap.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    wrap.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    card.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  } catch {}

  const trigger = await pollUntil(() => locateTrigger(card, true), 90, 25);

  if (!trigger) {
    const hasHiddenEl = Boolean(locateTrigger(card, false));
    return {
      sent: false,
      reason: hasHiddenEl
        ? "B 站原生「⋮ 不感兴趣」处于隐藏状态（通常为未登录账号），已在本机屏蔽并训练本地模型。"
        : "当前卡片无 B 站原生不感兴趣入口（可能在非首页），已在本机屏蔽并训练本地模型。"
    };
  }

  try {
    trigger.click();

    // Poll for either immediate Bilibili dislike confirmation overlay OR native popover option
    const outcome = await pollUntil(() => {
      if (isOverlayConfirmed(card)) return { kind: "overlay" };
      const opt = findNativeOption(doc);
      if (opt) return { kind: "option", opt };
      return null;
    }, 260, 25);

    if (outcome?.kind === "overlay") {
      return {
        sent: true,
        verified: true,
        label: "不感兴趣",
        reason: "已同步触发 B 站原生「不感兴趣」反馈并训练本地模型。"
      };
    }

    if (outcome?.kind === "option") {
      outcome.opt.node.click();
      const confirmed = await pollUntil(() => isOverlayConfirmed(card), 200, 30);
      return {
        sent: true,
        verified: Boolean(confirmed),
        label: outcome.opt.text,
        reason: `已同步向 B 站反馈「${outcome.opt.text}」并训练本地模型。`
      };
    }

    return {
      sent: false,
      reason: "已点击 B 站卡片入口但未检测到原生确认面板，已在本机屏蔽并训练本地模型。"
    };
  } catch {
    return {
      sent: false,
      reason: "原生不感兴趣触发失败，已在本机屏蔽并训练本地模型。"
    };
  }
}
