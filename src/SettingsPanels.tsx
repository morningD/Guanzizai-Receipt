import { useEffect, useState } from "react";
import { collegePresets, type UserSettings } from "./settings";
import type { LineDelivery } from "./types";
import { developerLogLevels, parseDeveloperLogSettings, type DeveloperLogSettings } from "./log-settings";

export function DeveloperLogSettingsForm() {
  const [config, setConfig] = useState<DeveloperLogSettings | null>(null);
  const [feedback, setFeedback] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    void fetch("/api/log-settings", { signal: request.signal }).then(async (response) => {
      const value = response.ok && parseDeveloperLogSettings(await response.json());
      if (!value) throw new Error("日志设置读取失败");
      setConfig(value);
    }).catch(() => {
      if (!request.signal.aborted) setFeedback("日志设置读取失败，请关闭后重试。");
    });
    return () => request.abort();
  }, []);

  async function save(data: FormData) {
    const next = parseDeveloperLogSettings({ level: data.get("level"), maxMiB: Number(data.get("maxMiB")) });
    if (!next) return setFeedback("容量须为 1 至 256 MiB 的整数。");
    setSaving(true);
    setFeedback("");
    try {
      const response = await fetch("/api/log-settings", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next),
      });
      if (!response.ok) throw new Error("日志设置保存失败");
      setConfig(next);
      setFeedback("设置已保存并生效。");
    } catch {
      setFeedback("日志设置保存失败，请检查数据目录权限。");
    } finally {
      setSaving(false);
    }
  }

  return <section className="log-settings-inline" aria-label="日志设置">
    {config && <form className="log-settings-form" onSubmit={(event) => {
      event.preventDefault();
      void save(new FormData(event.currentTarget));
    }}>
      <label>最低日志等级
        <select name="level" defaultValue={config.level}>
          {developerLogLevels.map((level) => <option key={level} value={level}>{level === "off" ? "关闭开发日志" : level.toUpperCase()}</option>)}
        </select>
      </label>
      <label>总容量上限（MiB）
        <input name="maxMiB" type="number" min={1} max={256} step={1} defaultValue={config.maxMiB} required />
      </label>
      <button type="submit" className="quiet-button" disabled={saving}>{saving ? "保存中…" : "保存设置"}</button>
    </form>}
    {feedback ? <p role="status">{feedback}</p> : !config && <p role="status">正在读取日志设置…</p>}
  </section>;
}

export function DeliverySettingsForm({ settings, onChange }: { settings: UserSettings; onChange: (settings: UserSettings) => void }) {
  const update = (patch: Partial<LineDelivery>) => onChange({ ...settings, presetId: "general", presetMode: "manual", delivery: { ...settings.delivery, ...patch } });
  return <div className="diagnostics-body delivery-settings-form">
    <label>配置预设 <select value={settings.presetId} onChange={(event) => {
      const preset = collegePresets.find((item) => item.id === event.target.value) ?? collegePresets[0];
      onChange({ ...settings, presetId: preset.id, presetMode: "manual", delivery: { ...preset.delivery } });
    }}>{collegePresets.map((preset) => <option key={preset.id} value={preset.id}>{preset.label}</option>)}</select></label>
    <div className="delivery-settings-row">
      <label>常用投递校区 <select value={settings.delivery.campus} onChange={(event) => update({ campus: event.target.value as LineDelivery["campus"] })}><option value="">请选择</option><option>普陀校区</option><option>闵行校区</option></select></label>
      <label>协同审批人 <input value={settings.delivery.approver} onChange={(event) => update({ approver: event.target.value })} placeholder="工号/姓名" maxLength={120} /></label>
      <label className="delivery-print-option"><input type="checkbox" checked={settings.delivery.printByFinance} onChange={(event) => update({ printByFinance: event.target.checked })} /> 委托财务打印</label>
    </div>
  </div>;
}
