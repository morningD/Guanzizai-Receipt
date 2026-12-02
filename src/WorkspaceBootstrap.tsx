import { useEffect, useState, type ReactNode } from "react";
import { currentWorkspaceId } from "./workspace-client";
import { createUserProfile } from "./user-profile";

/** 默认地址在完成迁移后进入旧库归属用户的工作空间。 */
export function WorkspaceBootstrap({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(Boolean(currentWorkspaceId));
  const [error, setError] = useState("");
  const [empty, setEmpty] = useState(false);
  const [pendingId, setPendingId] = useState("");
  const [recoverable, setRecoverable] = useState<Array<{ id: string; label: string }>>([]);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [newRecord] = useState(createUserProfile);
  useEffect(() => {
    if (currentWorkspaceId) return;
    let live = true;
    const openOwner = async () => {
      try {
        const response = await fetch("/api/workspaces");
        if (!response.ok) throw new Error("无法读取用户目录");
        const result = await response.json() as { initialized?: boolean; legacyOwnerId?: string; profiles?: Array<{ id: string; state?: string }>; recoverable?: Array<{ id: string; label: string }> };
        if (!live) return;
        if (!result.initialized) { setReady(true); return; }
        const available = (result.profiles ?? []).filter((profile) => profile.state !== "deleting");
        const next = available.find((profile) => profile.id === result.legacyOwnerId) ?? available[0];
        if (!next) {
          if (result.profiles?.length) { setPendingId(result.profiles[0].id); return; }
          setRecoverable(result.recoverable ?? []); setEmpty(true); setReady(false); return;
        }
        const target = new URL(window.location.href);
        target.searchParams.set("workspace", next.id);
        window.location.replace(target.href);
      } catch (reason) { if (live) setError(reason instanceof Error ? reason.message : "无法读取用户目录"); }
    };
    void openOwner();
    const onStorage = (event: StorageEvent) => { if (event.key === "guanzizai-workspaces-changed") void openOwner(); };
    window.addEventListener("storage", onStorage);
    return () => { live = false; window.removeEventListener("storage", onStorage); };
  }, []);
  const create = async () => {
    if (!name.trim() || creating) return;
    setCreating(true); setError("");
    try {
      const profileId = newRecord.id;
      const register = await fetch("/api/workspaces", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "register", profileId, displayName: name.trim() }) });
      if (!register.ok) throw new Error("无法创建用户");
      const record = { ...newRecord, profile: { ...newRecord.profile, chineseName: name.trim().slice(0, 120) }, updatedAt: new Date().toISOString() };
      const saved = await fetch(`/workspace/${encodeURIComponent(profileId)}/api/user-profiles`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profiles: [record] }) });
      if (!saved.ok) throw new Error("无法保存用户资料");
      const target = new URL(window.location.href); target.searchParams.set("workspace", profileId); window.location.assign(target.href);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "无法创建用户"); setCreating(false); }
  };
  const resumeRemoval = async () => {
    setCreating(true); setError("");
    try {
      const response = await fetch("/api/workspaces", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "delete-user", profileId: pendingId, confirmed: true }) });
      if (!response.ok) throw new Error((await response.json() as { error?: string }).error ?? "无法完成回收站操作");
      window.location.reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "无法完成回收站操作"); setCreating(false); }
  };
  const restore = async (profileId: string) => {
    setCreating(true); setError("");
    try {
      const response = await fetch("/api/workspaces", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "restore-user", profileId }) });
      if (!response.ok) throw new Error((await response.json() as { error?: string }).error ?? "无法恢复用户");
      const result = await response.json() as { cleanupPending?: boolean };
      try { localStorage.setItem("guanzizai-workspaces-changed", `${Date.now()}-${Math.random()}`); } catch { /* 其他窗口可刷新。 */ }
      if (result.cleanupPending) { setError("用户已恢复，但暂存目录包含其他文件，请保留并检查后刷新。"); setCreating(false); return; }
      window.location.reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "无法恢复用户"); setCreating(false); }
  };
  if (pendingId) return <div className="dialog-backdrop"><section className="profiles-dialog" role="dialog" aria-labelledby="pending-user-title"><header><div><span>USER DIRECTORY</span><h2 id="pending-user-title">完成回收站操作</h2></div></header><p>上一次移入回收站的操作尚未完成，请继续处理。</p><footer><button type="button" className="create-button" disabled={creating} onClick={() => void resumeRemoval()}>{creating ? "正在处理…" : "继续移入回收站"}</button></footer>{error && <p role="alert">{error}</p>}</section></div>;
  if (empty) return <div className="dialog-backdrop"><section className="profiles-dialog" role="dialog" aria-labelledby="empty-users-title"><header><div><span>USER DIRECTORY</span><h2 id="empty-users-title">创建用户</h2></div></header><p>当前没有用户，请创建一个用户开始使用。</p>{recoverable.length > 0 && <div className="workspace-recoverable"><span>已从回收站放回的用户</span>{recoverable.map((record) => <button type="button" className="quiet-button" key={record.id} disabled={creating} onClick={() => void restore(record.id)}>恢复 {record.label}</button>)}</div>}<div className="workspace-create"><label>姓名<input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} /></label><button type="button" className="create-button" disabled={!name.trim() || creating} onClick={() => void create()}>{creating ? "正在创建…" : "创建用户"}</button></div>{error && <p role="alert">{error}</p>}</section></div>;
  if (error) return <div role="alert">{error}，请刷新页面后重试。</div>;
  return ready ? children : null;
}
