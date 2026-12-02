import { useEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { createUserProfile } from "./user-profile";
import { purgeWorkspaceBrowserCache } from "./workspace-client";

type Workspace = { id: string; label: string; avatar: string; alias?: string; state?: string };

export function WorkspaceSwitcher({ activeId, onClose, onEdit, onLibrary }: { activeId: string; onClose: () => void; onEdit: () => void; onLibrary?: () => void }) {
  const [profiles, setProfiles] = useState<Workspace[]>([]);
  const [recoverable, setRecoverable] = useState<Array<{ id: string; label: string }>>([]);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [newRecord] = useState(createUserProfile);
  const [confirmId, setConfirmId] = useState("");
  const [deleting, setDeleting] = useState(false);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);

  useEffect(() => {
    let mounted = true;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    void fetch("/api/workspaces").then(async (response) => {
      if (!response.ok) throw new Error("无法读取用户列表");
      const result = await response.json() as { initialized?: boolean; profiles?: Workspace[]; recoverable?: Array<{ id: string; label: string }> };
      if (!result.initialized || !Array.isArray(result.profiles)) throw new Error("工作空间尚未初始化");
      if (mounted) { setProfiles(result.profiles); setRecoverable(result.recoverable ?? []); }
    }).catch((reason) => { if (mounted) setError(reason instanceof Error ? reason.message : "无法读取用户列表"); });
    return () => { mounted = false; document.body.style.overflow = overflow; if (holdTimer.current) clearTimeout(holdTimer.current); };
  }, []);

  const openWorkspace = (profileId: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set("workspace", profileId);
    window.location.assign(url.href);
  };

  const create = async () => {
    if (!name.trim() || saving) return;
    setSaving(true);
    setError("");
    try {
      const register = await fetch("/api/workspaces", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "register", profileId: newRecord.id, displayName: name.trim() }) });
      if (!register.ok) throw new Error((await register.json() as { error?: string }).error ?? "无法创建用户");
      const record = { ...newRecord, profile: { ...newRecord.profile, chineseName: name.trim().slice(0, 120) }, updatedAt: new Date().toISOString() };
      const save = await fetch(`/workspace/${encodeURIComponent(record.id)}/api/user-profiles`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profiles: [record] }) });
      if (!save.ok) throw new Error((await save.json() as { error?: string }).error ?? "无法保存用户资料");
      openWorkspace(record.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法创建用户");
      setSaving(false);
    }
  };

  const cancelHold = () => { if (holdTimer.current) clearTimeout(holdTimer.current); holdTimer.current = null; };
  const startHold = (id: string) => {
    cancelHold(); held.current = false;
    holdTimer.current = setTimeout(() => { held.current = true; setConfirmId(id); holdTimer.current = null; }, 3_000);
  };
  const remove = async (id: string) => {
    if (deleting) return;
    setDeleting(true); setError("");
    try {
      const response = await fetch("/api/workspaces", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "delete-user", profileId: id, confirmed: true }) });
      if (!response.ok) throw new Error((await response.json() as { error?: string }).error ?? "无法移入回收站");
      purgeWorkspaceBrowserCache(id);
      try {
        localStorage.setItem("guanzizai-workspaces-changed", `${Date.now()}-${Math.random()}`);
        localStorage.setItem("guanzizai-receipt-ai-settings-changed:v1", `${Date.now()}-${Math.random()}`);
      } catch { /* 服务端操作已完成，本地通知不可用时其他窗口刷新即可。 */ }
      if (id === activeId) { window.location.assign("/"); return; }
      setProfiles((items) => items.filter((item) => item.id !== id));
      setConfirmId("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "无法移入回收站"); }
    finally { setDeleting(false); }
  };
  const restore = async (id: string) => {
    if (deleting) return;
    setDeleting(true); setError("");
    try {
      const response = await fetch("/api/workspaces", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "restore-user", profileId: id }) });
      if (!response.ok) throw new Error((await response.json() as { error?: string }).error ?? "无法恢复用户");
      const result = await response.json() as { cleanupPending?: boolean };
      try { localStorage.setItem("guanzizai-workspaces-changed", `${Date.now()}-${Math.random()}`); } catch { /* 其他窗口可刷新。 */ }
      if (result.cleanupPending) { setError("用户已恢复，但暂存目录包含其他文件，请保留并检查后再删除该用户。"); setDeleting(false); return; }
      openWorkspace(id);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "无法恢复用户"); setDeleting(false); }
  };

  return <div className="dialog-backdrop profile-backdrop" role="presentation" onMouseDown={onClose}>
    <section className="profiles-dialog" role="dialog" aria-modal="true" aria-labelledby="workspaces-title" onMouseDown={(event) => event.stopPropagation()}>
      <header><div><span>USER DIRECTORY</span><h2 id="workspaces-title">切换用户</h2></div><button type="button" className="icon-button" title="关闭" onClick={onClose}><X size={19} /></button></header>
      <div className="profiles-list">{profiles.map((record) => <div className="workspace-profile-row" key={record.id}>
        <button type="button" title="长按 3 秒可移入回收站" className={`workspace-profile-button ${record.id === activeId ? "active" : ""}`} onPointerDown={(event) => { if (event.button === 0) startHold(record.id); }} onPointerUp={cancelHold} onPointerCancel={cancelHold} onPointerLeave={cancelHold} onContextMenu={(event) => event.preventDefault()} onKeyDown={(event) => { if ((event.key === " " || event.key === "Enter") && !event.repeat) startHold(record.id); }} onKeyUp={cancelHold} onClick={() => { if (held.current) { held.current = false; return; } if (record.state === "deleting") { setConfirmId(record.id); return; } record.id === activeId ? onEdit() : openWorkspace(record.alias || record.id); }}><b className="profile-avatar">{record.avatar}</b><strong>{record.label}</strong><span>{record.state === "deleting" ? "回收站操作待完成" : record.id === activeId ? "编辑用户资料" : "切换到此用户"}</span><i>{record.id === activeId ? "当前用户" : "切换"}</i></button>
        {confirmId === record.id && <div className="workspace-delete-confirm"><span>将该用户及其票据移入回收站？<small>在系统回收站选择“放回原处”后可恢复。</small></span><button type="button" disabled={deleting} onClick={() => { setConfirmId(""); setError(""); }}>取消</button><button type="button" disabled={deleting} onClick={() => void remove(record.id)}>{deleting ? "正在移入…" : "确认移入"}</button></div>}
      </div>)}</div>
      {recoverable.length > 0 && <div className="workspace-recoverable"><span>已从回收站放回的用户</span>{recoverable.map((record) => <button type="button" className="quiet-button" key={record.id} disabled={deleting} onClick={() => void restore(record.id)}>恢复 {record.label}</button>)}</div>}
      {creating && <div className="workspace-create"><label>姓名<input autoFocus value={name} onChange={(event) => setName(event.target.value)} maxLength={120} /></label><button type="button" className="create-button" disabled={!name.trim() || saving} onClick={() => void create()}>{saving ? "正在创建…" : "创建并切换"}</button></div>}
      {error && <p role="alert">{error}</p>}
      <footer>{onLibrary && <button type="button" className="quiet-button" onClick={onLibrary}>数据目录与备份</button>}<button type="button" className="quiet-button" onClick={onClose}>关闭</button><button type="button" className="create-button" onClick={() => setCreating(true)}><Plus size={16} /> 添加用户</button></footer>
    </section>
  </div>;
}
