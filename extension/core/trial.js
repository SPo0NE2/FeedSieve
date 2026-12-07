import { MAX_RULES, validateState } from "./model.js";
import { evaluateFeed } from "./engine.js";
import { applyCommand } from "./commands.js";

export function trialState(current, scenario = {}) {
  const state = validateState(current);
  if (scenario.mode === "profile") {
    return applyCommand(state, { type: "PROFILE", operation: "switch", id: scenario.profileId }).state;
  }
  if (scenario.mode === "draft") {
    return applyCommand(state, { type: "SAVE_RULE", rule: scenario.rule }).state;
  }
  if (["enable", "disable"].includes(scenario.mode)) {
    if (!Array.isArray(scenario.ids) || !scenario.ids.length || scenario.ids.length > MAX_RULES
      || scenario.ids.some(id => typeof id !== "string")) {
      throw new Error("请先选择要试跑的规则。");
    }
    return applyCommand(state, { type: "BULK_RULES", ids: scenario.ids, operation: scenario.mode }).state;
  }
  if (scenario.mode !== undefined && scenario.mode !== "current") {
    throw new Error("不支持的试跑方式。");
  }
  return validateState(state);
}

function snapshotResults(items, state, temporaryAllowed, now) {
  const active = items.filter(item => state.settings.scopes[item.scope]);
  const results = evaluateFeed(active, state, temporaryAllowed, now);
  let index = 0;
  return items.map(item => (state.settings.scopes[item.scope] ? results[index++] : { action: "keep", reason: "" }));
}

function resultCounts(results) {
  const blocked = results.filter(r => r.action === "block").length;
  const allowed = results.filter(r => r.action === "allow").length;
  return { total: results.length, blocked, kept: results.length - blocked, allowed };
}

export function compareFeed(items, current, proposed, temporaryAllowed = new Set(), now = Date.now()) {
  const before = snapshotResults(items, validateState(current), temporaryAllowed, now);
  const after = snapshotResults(items, validateState(proposed), temporaryAllowed, now);
  const entries = items.map((item, index) => {
    const wasBlocked = before[index].action === "block";
    const isBlocked = after[index].action === "block";
    const change = !wasBlocked && isBlocked ? "blocked"
      : wasBlocked && !isBlocked ? "restored"
        : JSON.stringify(before[index]) !== JSON.stringify(after[index]) ? "reason" : "unchanged";
    return { item, before: before[index], after: after[index], change };
  });

  const reasons = new Map();
  for (const [side, results] of [["before", before], ["after", after]]) {
    for (const result of results) {
      if (!result.ruleId) continue;
      const key = `${result.action}\0${result.ruleId}`;
      if (!reasons.has(key)) {
        reasons.set(key, {
          ruleId: result.ruleId,
          name: result.ruleName,
          action: result.action,
          before: 0,
          after: 0
        });
      }
      reasons.get(key)[side] += 1;
    }
  }

  return {
    entries,
    before: resultCounts(before),
    after: resultCounts(after),
    newlyBlocked: entries.filter(e => e.change === "blocked").length,
    restored: entries.filter(e => e.change === "restored").length,
    reasonChanged: entries.filter(e => e.change === "reason").length,
    reasons: [...reasons.values()].sort((a, b) => b.after - a.after || b.before - a.before)
  };
}
