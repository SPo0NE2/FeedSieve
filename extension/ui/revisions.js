import { request, showNotice } from "./shared.js";

export function setupRevisions(getState, setState) {
  const dialog = document.querySelector("#revision-dialog");
  let ids = [];
  let returnFocus;
  function render() {
    if (!dialog.open) return;
    const operation = document.querySelector("#revision-operation").value;
    const selected = getState().rules.filter(rule => ids.includes(rule.id));
    const eligible = selected.filter(rule => rule.action !== "allow"
      && (!["extend-cooldown", "permanent"].includes(operation) || rule.expiresAt !== undefined));
    document.querySelector("#revision-summary").textContent = `所选 ${ids.length} 条 · 可调整 ${eligible.length} 条 · 其余不适用或已删除`;
    document.querySelector("#revision-submit").disabled = eligible.length === 0;
  }
  function fields() {
    const operation = document.querySelector("#revision-operation").value;
    document.querySelector("#revision-limit-field").hidden = operation !== "quota";
    document.querySelector("#revision-limit").disabled = operation !== "quota";
    document.querySelector("#revision-days-field").hidden = !["cooldown", "extend-cooldown"].includes(operation);
    document.querySelector("#revision-days-description").textContent = operation === "extend-cooldown"
      ? "尚未到期的从原到期时间延长，已到期的从现在开始。停用规则不会自动启用。"
      : "从应用调整时开始计时，替换原冷却时间。停用规则不会自动启用。";
    render();
  }
  function open(selected, operation = "quota") {
    ids = [...selected];
    returnFocus = document.activeElement;
    document.querySelector("#revision-operation").value = operation;
    document.querySelector("#revision-limit").value = "2";
    document.querySelector("#revision-days").value = "7";
    document.querySelector("#revision-error").hidden = true;
    dialog.showModal();
    fields();
    document.querySelector("#revision-operation").focus();
  }
  document.querySelector("#revision-operation").addEventListener("change", fields);
  for (const id of ["revision-close", "revision-cancel"]) document.querySelector(`#${id}`).addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { if (returnFocus?.isConnected) returnFocus.focus(); });
  document.querySelector("#revision-form").addEventListener("submit", async event => {
    event.preventDefault();
    const submit = event.submitter;
    const errorNode = document.querySelector("#revision-error");
    submit.disabled = true;
    errorNode.hidden = true;
    try {
      const result = await request("REVISE_RULES", {
        ids, operation: document.querySelector("#revision-operation").value,
        limit: Number(document.querySelector("#revision-limit").value), days: Number(document.querySelector("#revision-days").value)
      });
      dialog.close();
      setState(result.state);
      showNotice(`已调整 ${result.affected} 条规则${result.skipped ? `，跳过 ${result.skipped} 条不适用规则` : ""}。`, false,
        result.revisions.length ? async () => {
          const restored = await request("RESTORE_RULE_REVISIONS", { entries: result.revisions });
          setState(restored.state);
          showNotice(`已还原 ${restored.restored} 条规则${restored.skipped ? `，${restored.skipped} 条已更改或删除，保持不变` : ""}。`);
        } : undefined);
    } catch (error) { errorNode.textContent = error.message; errorNode.hidden = false; }
    finally { submit.disabled = false; render(); }
  });
  return { open, render };
}
