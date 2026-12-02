import { useEffect, useState } from "react";
import { displayLog } from "./log-display";
import { buildTraceTree, type TraceNode } from "./log-trace";

function Branch({ node }: { node: TraceNode }) {
  return <li>
    {node.missingParent && <div className="log-trace-note">上级步骤未在保留的日志中找到</div>}
    <div className="log-trace-step">{node.entries.map((line, index) => {
      const entry = displayLog(line);
      return <div className="log-history-entry" key={`${index}-${line.slice(0, 40)}`}><span className="log-history-time" title={entry.fullTime}>{entry.time}</span><span className={`log-history-level log-history-level--${entry.severity.toLowerCase()}`}>{entry.severity}</span><span className="log-history-message">{entry.message}</span></div>;
    })}</div>
    {node.children.length > 0 && <ul>{node.children.map((child) => <Branch key={child.id} node={child} />)}</ul>}
  </li>;
}

export default function LogTraceView({ source, traceId, onBack }: { source: string; traceId: string; onBack: () => void }) {
  const [result, setResult] = useState<{ entries: string[]; truncated: boolean } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    void fetch(`/api/log-history?${new URLSearchParams({ source, trace: traceId })}`, { signal: abort.signal }).then(async (response) => {
      if (!response.ok) throw new Error("读取失败");
      setResult(await response.json() as { entries: string[]; truncated: boolean });
    }).catch(() => { if (!abort.signal.aborted) setError("无法读取链路，日志可能已经轮转，请返回后重试。"); });
    return () => abort.abort();
  }, [source, traceId]);
  const roots = result ? buildTraceTree(result.entries) : [];
  return <section className="diagnostics-body log-trace-view">
    <div className="log-trace-toolbar"><button type="button" className="quiet-button" onClick={onBack}>返回日志</button><span>链路编号：{traceId}</span></div>
    {result?.truncated && <p role="status">链路记录过多，已截取最近记录。</p>}
    {error ? <p role="alert">{error}</p> : !result ? <p role="status">正在读取链路…</p> : roots.length ? <div className="log-history-list log-trace-tree"><ul>{roots.map((node) => <Branch key={node.id} node={node} />)}</ul></div> : <p>在保留的日志中未找到该链路。</p>}
  </section>;
}
