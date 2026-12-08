import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import DiagnosticsContent from "./DiagnosticsContent";
import { DeveloperLogSettingsForm } from "./SettingsPanels";
import { workspacePath } from "./workspace-client";
import { displayLog } from "./log-display";
import LogTraceView from "./LogTraceView";

const logLevels = ["DEBUG", "INFO", "WARN", "ERROR"] as const;
const allLevels = logLevels.join(",");

type LogSource = { id: string; label: string; bytes: number; raw: boolean };
type LogPage = { entries: string[]; nextCursor: number | null; endOffset: number; fileId: string };
type LogUpdate = { entries: string[]; endOffset: number; fileId: string; reset: boolean };
type ScrollIntent = "bottom" | { height: number; top: number } | null;

export default function LogHistoryDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const tail = useRef<{ offset: number; fileId: string } | null>(null);
  const scrollIntent = useRef<ScrollIntent>(null);
  const loadingOlder = useRef(false);
  const rotated = useRef(false);
  const generation = useRef(0);
  const title = useId();
  const [sources, setSources] = useState<LogSource[] | null>(null);
  const [sourceId, setSourceId] = useState("");
  const [level, setLevel] = useState(allLevels);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("");
  const [entries, setEntries] = useState<string[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [traceId, setTraceId] = useState("");
  const [health, setHealth] = useState<{ writeFailed: boolean; lost: number } | null>(null);
  const [deviceHealth, setDeviceHealth] = useState<{ writeFailed: boolean; lost: number } | null>(null);
  const [sourceUnavailable, setSourceUnavailable] = useState(false);
  const source = sources?.find((item) => item.id === sourceId);

  useEffect(() => { const timer = window.setTimeout(() => setQuery(search.trim()), 250); return () => window.clearTimeout(timer); }, [search]);

  useEffect(() => {
    const element = dialog.current;
    if (!element?.open) element?.showModal();
    const request = new AbortController();
    void fetch("/api/log-history", { signal: request.signal }).then(async (response) => {
      if (!response.ok) throw new Error("无法读取日志列表");
      const body = await response.json() as { sources: LogSource[]; unavailable?: boolean; health?: { writeFailed: boolean; lost: number }; deviceHealth?: { writeFailed: boolean; lost: number } };
      setSources(body.sources);
      setHealth(body.health ?? null);
      setDeviceHealth(body.deviceHealth ?? null);
      setSourceUnavailable(body.unavailable === true);
      setSourceId((current) => body.sources.some((item) => item.id === current) ? current : body.sources[0]?.id ?? "");
    }).catch(() => { if (!request.signal.aborted) setError("无法读取日志列表，请刷新后重试。"); });
    return () => request.abort();
  }, [revision]);

  useEffect(() => {
    if (!sourceId || feedbackOpen || traceId) return;
    if (!level) { setEntries([]); setCursor(null); setLoading(false); setError(""); return; }
    generation.current += 1;
    const request = new AbortController();
    let polling = false;
    tail.current = null;
    rotated.current = false;
    setEntries([]);
    setCursor(null);
    setError("");
    setLoading(true);
    void fetch(`/api/log-history?${new URLSearchParams({ source: sourceId, ...(level !== allLevels ? { level } : {}), ...(query ? { q: query } : {}), ...(scope ? { scope } : {}) })}`, { signal: request.signal }).then(async (response) => {
      if (!response.ok) throw new Error("无法读取日志");
      const page = await response.json() as LogPage;
      if (request.signal.aborted) return;
      tail.current = { offset: page.endOffset, fileId: page.fileId };
      scrollIntent.current = "bottom";
      setEntries([...page.entries].reverse());
      setCursor(page.nextCursor);
    }).catch(() => { if (!request.signal.aborted) setError("无法读取日志，请刷新后重试。"); })
      .finally(() => { if (!request.signal.aborted) setLoading(false); });

    const interval = window.setInterval(() => {
      if (!tail.current || polling || rotated.current) return;
      const position = tail.current;
      polling = true;
      const params = new URLSearchParams({ source: sourceId, after: String(position.offset), fileId: position.fileId, ...(level !== allLevels ? { level } : {}), ...(query ? { q: query } : {}), ...(scope ? { scope } : {}) });
      void fetch(`/api/log-history?${params}`, { signal: request.signal }).then(async (response) => {
        if (!response.ok) throw new Error("无法读取日志");
        const update = await response.json() as LogUpdate;
        if (request.signal.aborted) return;
        if (update.reset) {
          rotated.current = true;
          setCursor(null);
          setError("日志已轮转，请刷新后查看最新记录。");
          return;
        }
        tail.current = { offset: update.endOffset, fileId: update.fileId };
        const matchingEntries = update.entries;
        if (!matchingEntries.length) return;
        const element = list.current;
        if (element && element.scrollHeight - element.scrollTop - element.clientHeight < 48) scrollIntent.current = "bottom";
        setEntries((current) => [...current, ...matchingEntries]);
      }).catch(() => { if (!request.signal.aborted) setError("读取新日志失败，请检查服务或刷新。"); })
        .finally(() => { polling = false; });
    }, 3000);
    return () => { generation.current += 1; loadingOlder.current = false; request.abort(); window.clearInterval(interval); };
  }, [sourceId, revision, feedbackOpen, level, query, scope, traceId]);

  useLayoutEffect(() => {
    const element = list.current;
    const intent = scrollIntent.current;
    if (!element || !intent) return;
    element.scrollTop = intent === "bottom" ? element.scrollHeight : intent.top + element.scrollHeight - intent.height;
    scrollIntent.current = null;
  }, [entries]);

  async function loadOlder() {
    if (cursor === null || loadingOlder.current || rotated.current) return;
    loadingOlder.current = true;
    const currentGeneration = generation.current;
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/log-history?${new URLSearchParams({ source: sourceId, cursor: String(cursor), ...(level !== allLevels ? { level } : {}), ...(query ? { q: query } : {}), ...(scope ? { scope } : {}) })}`);
      if (!response.ok) throw new Error("无法读取日志");
      const page = await response.json() as LogPage;
      if (currentGeneration !== generation.current || rotated.current) return;
      if (page.fileId !== tail.current?.fileId) {
        rotated.current = true;
        setCursor(null);
        setError("日志已轮转，请刷新后查看最新记录。");
        return;
      }
      const element = list.current;
      if (element) scrollIntent.current = { height: element.scrollHeight, top: element.scrollTop };
      const olderEntries = [...page.entries].reverse();
      setEntries((current) => [...olderEntries, ...current]);
      setCursor(page.nextCursor);
    } catch { if (currentGeneration === generation.current) setError("无法读取更早日志，请刷新后重试。"); }
    finally { if (currentGeneration === generation.current) { loadingOlder.current = false; setLoading(false); } }
  }

  useEffect(() => {
    const element = list.current;
    if (element && !loading && cursor !== null && element.scrollHeight <= element.clientHeight) void loadOlder();
  }, [cursor, loading, entries]);

  return <dialog ref={dialog} className={`treasury-detail-dialog${feedbackOpen ? "" : " log-history-dialog"}`} aria-labelledby={title} onClose={onClose}>
    <header className="treasury-detail-header">
      <div><span className="dialog-kicker">SYSTEM LOG</span><h2 id={title}>历史日志</h2></div>
      <button type="button" className="icon-button" aria-label="关闭历史日志" onClick={() => dialog.current?.close()}><X size={20} /></button>
    </header>
    {traceId ? <LogTraceView source={sourceId} traceId={traceId} onBack={() => setTraceId("")} /> : feedbackOpen ? <>
      <button type="button" className="quiet-button log-feedback-back" onClick={() => setFeedbackOpen(false)}>返回日志</button>
      <DiagnosticsContent />
    </> : <section className="diagnostics-body log-history">
      {health && (health.writeFailed || health.lost > 0) && <p role="alert">{health.writeFailed ? "日志写入失败，请检查数据目录权限或磁盘空间。" : "日志写入已恢复。"} 本次运行中有 {health.lost} 条记录未保存。</p>}
      {deviceHealth && (deviceHealth.writeFailed || deviceHealth.lost > 0) && <p role="alert">设备日志{deviceHealth.writeFailed ? "写入失败，请检查数据目录权限或磁盘空间。" : "写入已恢复。"} 本次运行中有 {deviceHealth.lost} 条记录未保存。</p>}
      {sourceUnavailable && <p role="alert">部分日志来源无法读取，请检查数据目录权限或磁盘状态。</p>}
      {sources?.length ? <>
        <div className="log-history-filters"><label>日志来源 <select aria-label="日志来源" value={sourceId} disabled={loading} onChange={(event) => setSourceId(event.target.value)}>{sources.map((item) => <option key={item.id} value={item.id}>{item.label} · {(item.bytes / 1048576).toFixed(2)} MiB</option>)}</select></label><fieldset className="log-level-filter"><legend>日志等级</legend>{logLevels.map((value) => <label key={value}><input type="checkbox" checked={level.split(",").includes(value)} onChange={(event) => { const checked = event.target.checked; setLevel((current) => logLevels.filter((item) => item === value ? checked : current.split(",").includes(item)).join(",")); }} />{value}</label>)}</fieldset></div>
        <div className="log-history-filters"><label>模块 <select aria-label="日志模块" value={scope} onChange={(event) => setScope(event.target.value)}><option value="">全部模块</option><option value="data-library">数据目录与备份</option><option value="update">程序更新</option><option value="import">材料导入</option><option value="classify">材料识别</option><option value="matching">凭证关联</option><option value="span">链路步骤</option><option value="ai">AI</option><option value="evidence-search">费用清单</option><option value="model-state">票据数据</option><option value="receipt-lines">票据集</option><option value="workspace">用户管理</option><option value="meta">材料信息</option><option value="labor">学生津贴</option><option value="df">工资与 DF</option><option value="budget">经费预算</option><option value="finance">财务辅助</option><option value="materials">材料管理</option><option value="notes">报销说明</option><option value="settings">用户设置</option><option value="school">学校账号</option><option value="ui">界面</option><option value="api">接口</option><option value="online-submit">线上递交</option><option value="treasury">财务</option><option value="line-move">归档与还原</option><option value="print">打印</option><option value="elab-hc">材料报账</option><option value="elab-csf">软件报账</option></select></label><label>搜索 <input aria-label="搜索日志" value={search} onChange={(event) => setSearch(event.target.value)} maxLength={120} placeholder="事件、操作或链路编号" /></label></div>
        <p>{source?.raw ? "本机原始日志，分享前请检查内容。" : "本机保存的脱敏诊断日志。"}</p>
        <div ref={list} className="log-history-list" aria-label="历史日志记录" tabIndex={0} onScroll={(event) => { if (event.currentTarget.scrollTop < 48) void loadOlder(); }}>
          {loading && <div className="log-history-state" role="status">正在读取日志…</div>}
          {!loading && cursor !== null && <div className="log-history-state">向上滚动加载更早日志</div>}
          {entries.map((line, index) => { const item = displayLog(line); const severity = item.severity.toLowerCase(); const ids = [item.operationId && `操作编号：${item.operationId}`, item.traceId && `链路编号：${item.traceId}`, item.spanId && `步骤编号：${item.spanId}`, item.parentSpanId && `上级步骤：${item.parentSpanId}`].filter(Boolean).join("\n"); return <div className="log-history-entry" key={`${index}-${line.slice(0, 40)}`}><span className="log-history-time" title={item.fullTime}>{item.time}</span><span className={`log-history-level log-history-level--${["debug", "info", "warn", "error"].includes(severity) ? severity : "info"}`}>{item.severity}</span><span className="log-history-message" title={ids || undefined}>{item.message}</span>{item.traceId && <button type="button" className="log-trace-button" onClick={() => setTraceId(item.traceId)}>查看链路</button>}</div>; })}
          {!loading && !entries.length && <div className="log-history-state">{!level ? "请选择要显示的日志等级。" : level !== allLevels || query || scope ? "没有符合筛选条件的日志记录。" : "没有日志记录。"}</div>}
        </div>
        {error && <p role="alert">{error}</p>}
      </> : <p>{error || (sources ? "尚无本地日志。" : "正在读取日志…")}</p>}
      <div className="log-history-actions">
        {import.meta.env.DEV && <DeveloperLogSettingsForm />}
        <button type="button" className="quiet-button" disabled={loading || !sources} onClick={() => setRevision((value) => value + 1)}>刷新</button>
        {sourceId && <a className="quiet-button" href={workspacePath(`/api/log-history-export?source=${encodeURIComponent(sourceId)}`)}>导出当前日志文件</a>}
        <button type="button" className="quiet-button" onClick={() => setFeedbackOpen(true)}>导出反馈日志</button>
      </div>
    </section>}
  </dialog>;
}
