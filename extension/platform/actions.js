export function bindAsyncAction(control, action, { event = "click", onError, before, after } = {}) {
  let busy = false;
  const execute = async input => {
    if (busy) return;
    busy = true;
    const target = input.submitter || control;
    const disabled = target.disabled;
    target.disabled = true;
    try {
      before?.();
      await action(input);
    } catch (error) { onError?.(error); }
    finally {
      busy = false;
      target.disabled = disabled;
      after?.();
    }
  };
  control.addEventListener(event, execute);
  return () => control.removeEventListener(event, execute);
}
