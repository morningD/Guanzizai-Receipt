/** 前台定期对齐；回到前台立即补一次，同一窗口避免重叠请求。 */
export function startVisibleSync(target: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">, sync: () => Promise<void>, intervalMs = 30_000) {
  let running = false;
  let pending = false;
  let stopped = false;
  const run = async () => {
    if (stopped || target.visibilityState !== "visible") return;
    if (running) { pending = true; return; }
    running = true;
    try { await sync(); } catch { /* 下一次同步继续重试 */ }
    finally {
      running = false;
      if (pending && !stopped && target.visibilityState === "visible") { pending = false; void run(); }
      else pending = false;
    }
  };
  const onVisible = () => { if (target.visibilityState === "visible") void run(); };
  const timer = setInterval(() => void run(), intervalMs);
  target.addEventListener("visibilitychange", onVisible);
  return () => { stopped = true; clearInterval(timer); target.removeEventListener("visibilitychange", onVisible); };
}
