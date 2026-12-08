/** 固定的业务事件目录：绝不从请求参数、路径或响应正文构造事件名。 */
export const businessOperations = [
  ["PUT", "/api/first-run", "settings", "first-run", "首次配置"],
  ["PUT", "/api/settings", "settings", "save", "保存用户设置"],
  ["POST", "/api/user-profiles", "settings", "profile-save", "保存用户资料"],
  ["POST", "/api/user-signature", "settings", "signature-save", "保存用户签名"],
  ["POST", "/api/membership-document", "settings", "membership-save", "保存会员凭证"],
  ["POST", "/api/user-credentials", "school", "credentials-save", "保存学校凭据"],
  ["POST", "/api/verify-school-sso", "school", "sso-request", "学校登录验证请求"],
  ["POST", "/api/browser-runtime", "school", "browser-save", "保存浏览器设置"],
  ["POST", "/api/ai-settings", "ai", "settings-save", "保存 AI 后端设置"],
  ["POST", "/api/ai-api-key", "ai", "key-save", "保存 AI 凭据"],
  ["POST", "/api/ai-backend-test", "ai", "backend-test", "测试 AI 后端"],
  ["POST", "/api/ask-ai", "ai", "ask", "票据集 AI 问答"],
  ["POST", "/api/exchange-rates/refresh", "finance", "exchange-refresh", "刷新汇率"],
  ["POST", "/api/budgets-refresh", "budget", "refresh", "刷新经费预算"],
  ["PUT", "/api/df/month", "df", "month-save", "保存工资数据"],
  ["PUT", "/api/df/settings", "df", "settings-save", "保存 DF 设置"],
  ["POST", "/api/df/confirm-quarter", "df", "quarter-confirm", "更新 DF 季度确认"],
  ["POST", "/api/df-refresh", "df", "refresh", "刷新工资数据"],
  ["POST", "/api/manual-classification", "materials", "classification-save", "保存材料手动分类"],
  ["POST", "/api/normalize-line", "materials", "normalize", "整理票据集材料"],
  ["POST", "/api/delete-material", "materials", "delete", "删除材料"],
  ["POST", "/api/material-download", "materials", "download", "下载材料"],
  ["POST", "/api/download-selected", "materials", "download-selected", "下载所选材料"],
  ["POST", "/api/split-line", "materials", "split", "拆分票据集"],
  ["POST", "/api/evidence-link", "materials", "evidence-link", "引用费用清单"],
  ["POST", "/api/ai-traffic-note", "notes", "traffic", "生成交通说明"],
  ["POST", "/api/ai-rebooking-note", "notes", "rebooking", "生成改签说明"],
  ["POST", "/api/traffic-note-document", "notes", "document", "保存交通说明"],
  ["POST", "/api/template", "materials", "template", "打开材料模板"],
  ["POST", "/api/print-settings", "print", "settings-save", "保存打印设置"],
  ["POST", "/api/invoice-queue-clean", "finance", "invoice-queue-clean", "清理发票识别队列"],
] as const;

export const backgroundBusinessEvents = [
  ["school", "sso-verified", "学校登录验证通过"], ["school", "sso-unverified", "学校登录验证未通过或未完成"],
  ["df", "quarter-confirmed", "DF 季度缴费已确认"], ["df", "quarter-unconfirmed", "DF 季度缴费确认已取消"],
  ["receipt-lines", "added", "票据集已新增"],
  ["budget", "refresh-completed", "经费预算刷新完成"], ["budget", "refresh-failed", "经费预算刷新失败"],
  ["df", "refresh-completed", "工资数据刷新完成"], ["df", "refresh-failed", "工资数据刷新失败"],
  ["notes", "traffic-completed", "交通说明生成完成"], ["notes", "traffic-failed", "交通说明生成失败"],
  ["notes", "rebooking-completed", "改签说明生成完成"], ["notes", "rebooking-failed", "改签说明生成失败"],
] as const;

export const workspaceBusinessEvents = [
  ["register", "添加用户"], ["delete-user", "将用户移入回收站"], ["restore-user", "恢复用户"],
  ["set-ai-sharing", "更新 AI 配置共享"], ["migrate-legacy-credentials", "迁移旧用户凭据"],
  ["migrate-legacy-cli", "迁移旧用户 AI 登录"], ["assign-aliases", "更新用户标识"],
] as const;

export function businessOperation(method: string | undefined, path: string) {
  return businessOperations.find(([m, p]) => m === method && p === path);
}
export function businessOperationForEvent(scope: string, event: string) {
  return businessOperations.some(([, , s, e]) => s === scope && e === event);
}
export function businessFailureCategory(status: number): "invalid_input" | "authentication" | "permission_denied" | "unavailable" | "conflict" | "unknown" | undefined {
  if (status < 400) return undefined;
  if (status === 400 || status === 413 || status === 415 || status === 422) return "invalid_input";
  if (status === 401) return "authentication";
  if (status === 403) return "permission_denied";
  if (status === 409) return "conflict";
  if (status === 404 || status === 429 || status === 503) return "unavailable";
  return "unknown";
}
export function businessDescription(scope: string, event: string, status?: number) {
  const action = businessOperations.find(([, , s, e]) => s === scope && e === event);
  if (action) return `${action[4]}${status === undefined ? "（结果未记录）" : status >= 400 ? "失败" : status === 202 ? "已开始" : "完成"}`;
  const workspaceAction = scope === "workspace" ? workspaceBusinessEvents.find(([e]) => e === event) : undefined;
  if (workspaceAction) return `${workspaceAction[1]}${status === undefined ? "（结果未记录）" : status >= 400 ? "失败" : "完成"}`;
  return backgroundBusinessEvents.find(([s, e]) => s === scope && e === event)?.[2];
}
