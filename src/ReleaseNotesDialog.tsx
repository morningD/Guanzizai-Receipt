import { useEffect, useId, useRef, useState } from "react";
import { Github, Star, X } from "lucide-react";
import notes from "../docs/RELEASE_NOTES.md?raw";
import { renderMarkdownToHtml } from "./mini-markdown";
import { visibleReleaseNotes } from "./release-notes";

const publicRepository = "https://github.com/morningD/Guanzizai-Receipt";

export function ReleaseNotesDialog({ version, onClose, autoCheck, onAutoCheckChange, onUpdateResult }: { version: string; onClose: () => void; autoCheck: boolean; onAutoCheckChange: (enabled: boolean) => void; onUpdateResult: (available: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState("");

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  async function update() {
    setChecking(true);
    setStatus("");
    try {
      const response = await fetch("/api/app-update", { method: "POST" });
      const result = await response.json() as { status?: string; error?: string; version?: string };
      if (!response.ok) throw new Error(result.error || "检查更新失败。");
      if (result.status === "current" || result.status === "unavailable") onUpdateResult(false);
      if (result.status === "pending") onUpdateResult(true);
      if (result.status === "development") setStatus("开发模式检查完成。没有下载或替换程序文件。");
      else if (result.status === "pending") setStatus(`v${result.version} 已下载并校验。关闭票据簿服务，再用原启动脚本打开即可应用更新。`);
      else if (result.status === "current") setStatus("当前已是最新版本。");
      else setStatus("暂时没有公开更新。");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "检查更新失败。");
    } finally {
      setChecking(false);
    }
  }

  return <dialog ref={dialog} className="treasury-detail-dialog" aria-labelledby={title} onClose={onClose}
    onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
    <header className="treasury-detail-header release-notes-header">
      <div><span className="dialog-kicker">RELEASE NOTES</span><h2 id={title}>版本说明 · v{version}</h2></div>
      <div className="release-notes-header-actions"><button type="button" className="quiet-button" disabled={checking} onClick={() => void update()}>{checking ? "正在检查更新…" : "检查并更新"}</button><label className="release-auto-check"><input type="checkbox" checked={autoCheck} onChange={(event) => onAutoCheckChange(event.target.checked)} /> 自动检查更新</label><a className="release-notes-github" href={publicRepository} target="_blank" rel="noopener noreferrer" aria-label="前往 GitHub 为项目加星"><Github size={17} aria-hidden="true" /><span className="release-notes-github-name">GitHub</span><span className="release-notes-star"><Star size={14} aria-hidden="true" /> Star</span></a>
        <button type="button" className="icon-button" aria-label="关闭版本说明" onClick={() => dialog.current?.close()}><X size={20} /></button></div>
    </header>
    <div className="release-notes-body">
      <section>
        <div className="release-notes-content" dangerouslySetInnerHTML={{ __html: renderMarkdownToHtml(visibleReleaseNotes(notes, import.meta.env.DEV)) }} />
        {status && <p className="release-notes-status" role="status">{status}</p>}
      </section>
    </div>
  </dialog>;
}
