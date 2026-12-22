/** 为历史记录提供可读摘要；原始文件和关联号仍可导出排查。 */
import { businessDescription } from "./business-log";
const apiNames: Record<string, string> = {
  "/api/model-state": "票据数据", "/api/receipt-lines": "票据集", "/api/receipt-meta": "材料信息",
  "/api/materials": "材料列表", "/api/budgets": "经费预算", "/api/printers": "打印机",
  "/api/ai-settings": "AI 设置", "/api/first-run": "首次配置", "/api/import": "导入材料",
  "/api/auto-classify": "材料自动识别", "/api/evidence-search": "费用清单搜索",
  "/api/treasury-poll": "财务状态刷新", "/api/print": "打印材料", "/api/print-confirm": "确认打印",
  "/api/online-submit": "线上递交", "/api/app-update": "程序更新", "/api/school-runtime": "学校功能环境",
  "/api/split-line": "票据集拆分", "/api/move-line": "票据集状态", "/api/online-submit-decide": "线上递交确认", "/api/online-submit-stop": "线上递交停止请求",
  "/api/elab-hc-submit": "材料报账", "/api/elab-hc-stop": "材料报账停止请求", "/api/elab-hc-sync": "材料报账状态", "/api/elab-csf-submit": "软件报账", "/api/elab-csf-stop": "软件报账停止请求", "/api/ai-backend-test-stream": "AI 后端测试",
};
const eventNames: Record<string, string> = {
  "model-state.stale-merge-enter": "检查票据数据合并", "model-state.stale-merge": "合并票据数据",
  "model-state.stale-merge-fail": "票据数据合并失败", "meta.merged-put": "合并材料信息",
  "classify.file-completed": "完成单份材料识别", "classify.file-failed": "单份材料识别失败", "classify.started": "开始材料识别", "classify.rules-completed": "完成本地规则识别", "classify.ai-completed": "完成 AI 识别", "classify.saved": "已保存归类和命名", "classify.completed": "材料识别完成", "classify.failed": "材料识别失败", "classify.missing-input": "材料识别缺少输入",
  "classify.no-materials": "没有可识别的材料", "classify.incomplete-result": "材料识别结果不完整",
  "ai.classify.done": "AI 分类完成", "ai.backend-test.failed": "AI 后端测试失败",
  "line-move.archive": "票据集归档", "line-move.restore": "票据集还原", "line-move.submit": "票据集递交",
  "line-move.archive-failed": "票据集归档未完成", "line-move.restore-failed": "票据集还原未完成", "line-move.submit-failed": "票据集递交未完成",
  "import.started": "开始导入材料", "import.completed": "材料导入完成", "import.duplicate": "材料已存在", "import.failed": "材料导入失败",
  "matching.links-changed": "凭证关联发生变化",
  "data-library.use.scheduled": "已安排切换数据目录", "data-library.migrate.scheduled": "已安排迁移数据", "data-library.backup.scheduled": "已安排备份", "data-library.restore.scheduled": "已安排恢复备份",
  "data-library.use.completed": "已切换数据目录", "data-library.migrate.completed": "数据迁移完成", "data-library.backup.completed": "备份完成", "data-library.restore.completed": "备份恢复完成",
  "data-library.use.failed": "切换数据目录失败", "data-library.migrate.failed": "数据迁移失败", "data-library.backup.failed": "备份失败", "data-library.restore.failed": "备份恢复失败",
  "update.check-started": "开始检查程序更新", "update.current": "程序已是最新版本", "update.unavailable": "没有可用的发布版本", "update.development": "开发模式已检查版本", "update.pending": "程序更新已准备，等待重启", "update.check-failed": "检查或准备程序更新失败", "update.applied": "程序更新已启用", "update.failed": "程序更新未完成",
  "span.receipt.classification": "识别步骤结束", "span.receipt.classification.ai": "AI 调用步骤结束", "span.receipt.treasury.poll": "财务查询步骤结束",
  "span.receipt.online-submit": "线上递交步骤结束", "span.receipt.elab-hc": "资产入账步骤结束", "span.receipt.elab-csf": "服务费报账步骤结束",
  "evidence-search.ai-degraded": "费用清单 AI 排序不可用", "evidence-search.linked": "已引用费用清单",
  "treasury.poll.start": "开始刷新财务状态", "treasury.poll.done": "财务状态刷新完成", "treasury.poll.failed": "财务状态刷新失败", "print.lp.submit": "打印任务已提交", "print.lp.fail": "打印任务失败",
  "treasury.poll.stage.login": "财务系统登录", "treasury.poll.stage.history_open": "打开历史报销单", "treasury.poll.stage.history_query": "查询历史报销单", "treasury.poll.stage.inflight_open": "打开在途报销单", "treasury.poll.stage.inflight_query": "读取在途报销单", "treasury.poll.stage.allbills": "查询智能报销单",
  "budget.refresh.stage.login": "预算查询登录", "budget.refresh.stage.project_list": "读取预算项目列表", "budget.refresh.stage.select": "选择预算项目", "budget.refresh.stage.table": "读取项目预算表", "budget.refresh.stage.return": "返回预算项目列表",
  "print.lp.done": "打印任务完成", "print.lp.lost": "未找到打印任务", "print.lp.unconfirmed": "打印结果待确认",
  "online-submit.start": "开始线上递交", "online-submit.failed": "线上递交失败", "online-submit.stopped": "线上递交已停止",
  "online-submit.awaiting": "线上递交等待确认", "online-submit.submitted": "线上递交完成", "online-submit.bill-registered": "已登记报销单",
  "elab-hc.start": "开始材料易耗品报账", "elab-hc.failed": "材料易耗品报账失败", "elab-hc.submitted": "材料易耗品报账已递交",
  "elab-csf.start": "开始软件服务费报账", "elab-csf.failed": "软件服务费报账失败", "elab-csf.submitted": "软件服务费报账已递交",
  "ui.render-error": "页面显示异常", "ui.window-error": "页面运行异常", "ui.unhandled-rejection": "页面异步操作异常",
  "online-submit.submitting": "正在确认线上递交", "online-submit.withdrawing": "正在撤回线上递交", "online-submit.withdrawn": "线上递交已撤回", "online-submit.bill-unregistered": "已移除报销单登记", "online-submit.invoice-meta": "发票信息提取未完成", "online-submit.log": "线上递交执行信息（详情未记录）",
  "elab-hc.stopped": "材料易耗品报账已停止", "elab-hc.draft_saved": "材料易耗品报账草稿已保存", "elab-hc.status-synced": "材料易耗品报账状态已同步", "elab-hc.bill-registered": "已登记材料易耗品报账单", "elab-hc.bill-removed": "已移除材料易耗品报账单登记", "elab-hc.amount-realigned": "材料易耗品报账金额已校准", "elab-hc.bill-printed": "材料易耗品报账单已打印", "elab-hc.bill-discovered": "已发现材料易耗品报账单", "elab-hc.auto-synced": "材料易耗品报账状态已自动同步", "elab-hc.auto-sync-failed": "材料易耗品报账状态自动同步失败", "elab-hc.log": "材料易耗品报账执行信息（详情未记录）",
  "elab-csf.stopped": "软件服务费报账已停止", "elab-csf.draft_saved": "软件服务费报账草稿已保存", "elab-csf.bill-registered": "已登记软件服务费报账单", "elab-csf.auto-synced": "软件服务费报账状态已自动同步", "elab-csf.auto-sync-failed": "软件服务费报账状态自动同步失败", "elab-csf.log": "软件服务费报账执行信息（详情未记录）",
  "receipt-lines.stale-snapshot-merged": "已保留服务器上的票据集", "receipt-lines.elab-bill-misplaced-stripped": "已移除归属其他票据集的报账单", "receipt-lines.elab-bill-restored": "已恢复服务器上的报账单",
  "labor.auto-generated": "学生津贴发放表已自动生成", "labor.auto-generate-failed": "学生津贴发放表自动生成失败", "labor.roster-saved": "学生津贴名单已保存", "labor.roster-save-failed": "学生津贴名单保存失败", "labor.generated": "学生津贴发放表已生成", "labor.generate-failed": "学生津贴发放表生成失败", "labor.confirmed": "学生津贴已确认发送", "labor.confirmation-cancelled": "学生津贴发送确认已取消", "labor.confirm-failed": "学生津贴发送确认失败", "labor.enabled": "学生津贴功能已开启", "labor.disabled": "学生津贴功能已停用", "labor.settings-failed": "学生津贴设置保存失败", "classify.rename": "已重命名材料", "classify.elab-bill-registered": "已识别并登记报账单", "treasury.bill.open": "已请求打开财务报销单",
  "online-submit.bill-registration-failed": "报销单登记失败", "online-submit.bill-unregistration-failed": "移除报销单登记失败", "elab-hc.bill-registration-failed": "材料易耗品报账单登记失败", "elab-csf.bill-registration-failed": "软件服务费报账单登记失败",
};

export function displayLog(line: string) {
  try {
    const event: unknown = JSON.parse(line);
    if (!event || typeof event !== "object" || Array.isArray(event)) throw new Error("无效记录");
    const { t, level, scope, event: name, operationId, traceId, spanId, parentSpanId, inputCount, processedCount, failedCount, concurrencyLimit, addedCount, removedCount, failureCategory, discoveryResult, status, durationMs, exitCode, detail, task, ...remaining } = event as Record<string, unknown>;
    const date = typeof t === "number" && Number.isFinite(t) ? new Date(t) : null;
    const validDate = date && Number.isFinite(date.getTime());
    const fullTime = validDate ? date.toLocaleString("zh-CN", { hour12: false }) : "时间未知";
    const time = validDate ? `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}:${String(date.getSeconds()).padStart(2, "0")}` : "时间未知";
    const severity = typeof level === "string" ? level.toUpperCase() : "INFO";
    const scopeName = typeof scope === "string" ? scope : "";
    const eventName = typeof name === "string" ? name : "";
    const api = scopeName === "api" ? /^(GET|POST|PUT|PATCH|DELETE) (\/api\/[a-z-]+)$/.exec(eventName) : null;
    const verb: Record<string, string> = { GET: "读取", POST: "提交", PUT: "保存", PATCH: "更新", DELETE: "删除" };
    const printerResults: Record<string, string> = { resolved: "打印机网络发现成功", timeout: "打印机网络发现超时", invalid_address: "打印机网络地址无效", unavailable: "打印机网络发现不可用" };
    const registrationFailure = severity === "ERROR" && eventName === "bill-registered" && ["online-submit", "elab-hc", "elab-csf"].includes(scopeName) ? "报账单登记失败" : severity === "ERROR" && eventName === "bill-unregistered" && scopeName === "online-submit" ? "移除报销单登记失败" : "";
    const description = registrationFailure || (scopeName === "print" && eventName === "dnssd.resolve" ? (typeof discoveryResult === "string" ? printerResults[discoveryResult] : undefined) ?? "打印机网络发现（结果未记录）" : api ? `${verb[api[1]]}${apiNames[api[2]] ?? api[2]}` : businessDescription(scopeName, eventName, typeof status === "number" ? status : undefined) ?? eventNames[`${scopeName}.${eventName}`] ?? [scopeName, eventName].filter(Boolean).join(" · "));
    let displayDetail = typeof detail === "string" ? detail : "";
    if (scopeName === "model-state" && eventName === "stale-merge-enter") {
      const counts = /^previous 证据 (\d+|\?) incoming 证据 (\d+|\?)$/.exec(displayDetail);
      if (counts) displayDetail = `服务器已有凭证 ${counts[1]} 份，本次提交 ${counts[2]} 份`;
    } else if (scopeName === "model-state" && eventName === "stale-merge") {
      const counts = /^补回费用 (\d+) 证据 (\d+) 链接 (\d+)$/.exec(displayDetail);
      if (counts) displayDetail = `保留服务器上的费用 ${counts[1]} 笔、凭证 ${counts[2]} 份、关联 ${counts[3]} 条`;
    } else if (scopeName === "meta" && eventName === "merged-put") {
      const counts = /^server=(\d+) incoming=(\d+) merged=(\d+)$/.exec(displayDetail);
      if (counts) displayDetail = `服务器已有 ${counts[1]} 条，本次提交 ${counts[2]} 条，合并后 ${counts[3]} 条`;
    }
    const categories: Record<string, string> = { missing_input: "缺少输入", unavailable: "材料或服务不可用", incomplete: "识别结果不完整", timeout: "请求超时", authentication: "认证或密钥问题", invalid_input: "请求参数无效", permission_denied: "没有操作权限", conflict: "状态冲突", unknown: "原因未确定" };
    const facts = [typeof inputCount === "number" ? `材料 ${inputCount} 份` : "", typeof processedCount === "number" ? `完成 ${processedCount} 份` : "", typeof failedCount === "number" && failedCount > 0 ? `失败 ${failedCount} 份` : "", typeof concurrencyLimit === "number" ? `并发上限 ${concurrencyLimit}` : "", typeof addedCount === "number" ? `新增 ${addedCount}` : "", typeof removedCount === "number" ? `移除 ${removedCount}` : "", typeof failureCategory === "string" ? `原因：${categories[failureCategory] ?? failureCategory}` : "", typeof status === "number" ? `HTTP ${status}` : "", typeof durationMs === "number" ? `耗时 ${durationMs} ms` : "", typeof exitCode === "number" ? `退出码 ${exitCode}` : "", typeof task === "string" ? `任务：${task}` : "", displayDetail, Object.keys(remaining).length ? JSON.stringify(remaining) : ""].filter(Boolean);
    return { time, fullTime, severity, message: [description, ...facts].filter(Boolean).join(" · "), operationId: typeof operationId === "string" ? operationId : "", traceId: typeof traceId === "string" ? traceId : "", spanId: typeof spanId === "string" ? spanId : "", parentSpanId: typeof parentSpanId === "string" ? parentSpanId : "" };
  } catch {
    return { time: "时间未知", fullTime: "时间未知", severity: "INFO", message: line, operationId: "", traceId: "", spanId: "", parentSpanId: "" };
  }
}
