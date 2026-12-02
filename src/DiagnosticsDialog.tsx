import { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";
import DiagnosticsContent from "./DiagnosticsContent";

export default function DiagnosticsDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="treasury-detail-dialog" aria-labelledby={title} onClose={onClose}>
    <header className="treasury-detail-header"><h2 id={title}>脱敏诊断</h2><button type="button" className="icon-button" aria-label="关闭脱敏诊断" onClick={() => dialog.current?.close()}><X size={20} /></button></header>
    <DiagnosticsContent />
  </dialog>;
}
