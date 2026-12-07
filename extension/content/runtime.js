/**
 * Zero-flicker incremental page runtime.
 * - Uses requestAnimationFrame (<=16ms) instead of 180ms setTimeout debounce so newly added
 *   cards are filtered BEFORE the browser paints the next frame.
 * - Throttles background activity reporting to avoid IPC flooding during rapid scroll bursts.
 */
export function createPageRuntime({ adapter, scan, publish, routeChanged, onError, window, document }) {
  let observer;
  let rafId;
  let fallbackTimer;
  let expiry;
  let routeTimer;
  let reportTimer;
  let pendingReport;
  let running = false;
  let dirty = false;
  let disposed = false;
  let previousUrl = window.location.href;
  const events = [];

  const observe = () => {
    const root = document.documentElement || document.body;
    if (root && observer) {
      observer.observe(root, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeOldValue: true,
        attributeFilter: adapter.attributes
      });
    }
  };

  function queuePublish(report) {
    if (!report) return;
    pendingReport = report;
    if (reportTimer) return;
    reportTimer = setTimeout(async () => {
      reportTimer = undefined;
      const toSend = pendingReport;
      pendingReport = undefined;
      if (!toSend || disposed) return;
      try { await publish(toSend); }
      catch (error) { onError(error); }
    }, 220);
  }

  async function flush() {
    if (rafId !== undefined && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(rafId);
    }
    rafId = undefined;
    clearTimeout(fallbackTimer);
    fallbackTimer = undefined;

    if (disposed) return;
    if (running) { dirty = true; return; }
    running = true;
    observer?.disconnect();
    try {
      if (previousUrl !== window.location.href) {
        previousUrl = window.location.href;
        routeChanged();
      }
      const report = scan();
      observe();
      queuePublish(report);
    } catch (error) {
      onError(error);
    } finally {
      running = false;
      if (!disposed) observe();
      if (dirty) {
        dirty = false;
        schedule();
      }
    }
  }

  function schedule() {
    if (disposed) return;
    if (running) { dirty = true; return; }
    if (rafId !== undefined || fallbackTimer !== undefined) return;
    if (typeof window.requestAnimationFrame === "function" && !document.hidden) {
      rafId = window.requestAnimationFrame(() => {
        rafId = undefined;
        void flush();
      });
    } else {
      fallbackTimer = setTimeout(() => {
        fallbackTimer = undefined;
        void flush();
      }, 32);
    }
  }

  const listen = (target, event, callback) => {
    target.addEventListener(event, callback);
    events.push(() => target.removeEventListener(event, callback));
  };

  return {
    schedule,
    flush,
    async start() {
      observer = new MutationObserver(mutations => {
        const scope = adapter.scope(window.location);
        if (!scope) return;
        for (let i = 0; i < mutations.length; i += 1) {
          if (adapter.isMutation(mutations[i], scope)) {
            schedule();
            return;
          }
        }
      });
      listen(window, "popstate", schedule);
      listen(window, "pageshow", schedule);
      listen(document, "DOMContentLoaded", schedule);
      listen(document, "visibilitychange", () => { if (!document.hidden) schedule(); });
      routeTimer = setInterval(() => {
        if (previousUrl !== window.location.href) schedule();
      }, 800);
      await flush();
    },
    expiresAt(timestamp) {
      clearTimeout(expiry);
      if (timestamp !== undefined) {
        expiry = setTimeout(schedule, Math.min(2147483647, Math.max(1, timestamp - Date.now() + 25)));
      }
    },
    dispose() {
      disposed = true;
      if (rafId !== undefined && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(rafId);
      }
      clearTimeout(fallbackTimer);
      clearTimeout(expiry);
      clearTimeout(reportTimer);
      clearInterval(routeTimer);
      observer?.disconnect();
      for (const remove of events) remove();
    }
  };
}
