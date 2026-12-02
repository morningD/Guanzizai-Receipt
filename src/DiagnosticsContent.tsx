import { useEffect, useState } from "react";
import { diagnosticEvent, diagnosticLimit, isRoutineModelRequest, traceEntriesAfter, type DiagnosticEvent } from "./trace";

export default function DiagnosticsContent() {
  const [preview, setPreview] = useState("");
  const [error, setError] = useState(false);
  const [incomplete, setIncomplete] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    const collect = (events: unknown[], source: "browser" | "server" | "device") => events.flatMap((input) => {
      const event = diagnosticEvent(input);
      return event && !isRoutineModelRequest(event) ? [{ ...event, source }] : [];
    });
    void fetch("/api/diagnostics", { signal: request.signal }).then(async (response) => {
      if (!response.ok) throw new Error("无法读取诊断记录");
      const report = await response.json() as { version: string; platform: string; arch: string; events: DiagnosticEvent[]; deviceEvents?: DiagnosticEvent[]; incomplete?: boolean; deviceIncomplete?: boolean };
      const events = [...collect(report.events, "server"), ...collect(report.deviceEvents ?? [], "device"), ...collect(traceEntriesAfter(0), "browser")]
        .sort((first, second) => first.t - second.t)
        .slice(-diagnosticLimit);
      const incompleteSources = [report.incomplete ? "server" : "", report.deviceIncomplete ? "device" : ""].filter(Boolean);
      setIncomplete(incompleteSources.length > 0);
      setPreview(JSON.stringify({ schemaVersion: 1, version: report.version, platform: report.platform, arch: report.arch, ...(incompleteSources.length ? { incompleteSources } : {}), events }, null, 2));
    }).catch(() => { if (!request.signal.aborted) setError(true); });
    return () => request.abort();
  }, []);

  function download() {
    const url = URL.createObjectURL(new Blob([preview + "\n"], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "guanzizai-receipt-diagnostics.json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <section className="diagnostics-body">
    <p>反馈日志包含应用版本、系统和最近最多 200 条脱敏操作事件。请检查内容后下载，自行附到问题反馈中。</p>
    {incomplete && <p role="alert">部分诊断日志无法读取或不完整，导出的记录可能缺失；请检查数据目录和磁盘状态。</p>}
    {preview && <>
      <textarea aria-label="诊断内容预览" value={preview} readOnly spellCheck={false} />
      <button type="button" className="quiet-button" onClick={download}>下载反馈日志</button>
    </>}
    {!preview && (error ? <p role="alert">无法读取诊断记录，请关闭后重试。</p> : <p role="status">正在读取诊断记录…</p>)}
    <a href="https://github.com/morningD/Guanzizai-Receipt/issues/new" target="_blank" rel="noopener noreferrer">前往 GitHub 反馈问题</a>
  </section>;
}
