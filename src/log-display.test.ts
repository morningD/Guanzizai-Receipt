import { describe, expect, it } from "vitest";
import { displayLog } from "./log-display";
import { diagnosticEvents, diagnosticRoutes } from "./trace";

describe("日志摘要", () => {
  it("把请求转换成可读信息，并保留关联号用于查询", () => {
    const id = "2f0f3f34-1234-4567-8123-123456789abc";
    const result = displayLog(JSON.stringify({ t: 1700000000000, level: "info", scope: "api", event: "PUT /api/model-state", status: 200, durationMs: 18, operationId: id }));
    expect(result.message).toBe("保存票据数据 · HTTP 200 · 耗时 18 ms");
    expect(result.message).not.toContain(id);
    expect(result.operationId).toBe(id);
    expect(result.severity).toBe("INFO");
  });
  it("显示故障和有效细节，未知事件及旧文本仍可阅读", () => {
    expect(displayLog(JSON.stringify({ scope: "classify", event: "failed", level: "error", durationMs: 25 })).message).toBe("材料识别失败 · 耗时 25 ms");
    expect(displayLog(JSON.stringify({ scope: "new", event: "something", detail: "具体信息" })).message).toBe("new · something · 具体信息");
    expect(displayLog("旧版文字记录").message).toBe("旧版文字记录");
  });
  it("将发现结果和旧版合并日志解释为可读信息，不猜测旧发现记录的结果", () => {
    const line = (event: Record<string, unknown>) => displayLog(JSON.stringify(event)).message;
    expect(line({ scope: "print", event: "dnssd.resolve", discoveryResult: "timeout", durationMs: 3000 })).toBe("打印机网络发现超时 · 耗时 3000 ms");
    expect(line({ scope: "print", event: "dnssd.resolve" })).toBe("打印机网络发现（结果未记录）");
    expect(line({ scope: "model-state", event: "stale-merge-enter", detail: "previous 证据 274 incoming 证据 274" })).toBe("检查票据数据合并 · 服务器已有凭证 274 份，本次提交 274 份");
    expect(line({ scope: "model-state", event: "stale-merge", detail: "补回费用 2 证据 0 链接 40" })).toBe("合并票据数据 · 保留服务器上的费用 2 笔、凭证 0 份、关联 40 条");
  });
  it("常用业务和故障事件有可读描述，旧版登记失败不会误报成功", () => {
    const line = (scope: string, event: string, level = "info") => displayLog(JSON.stringify({ scope, event, level })).message;
    expect(line("ui", "unhandled-rejection", "error")).toBe("页面异步操作异常");
    expect(line("online-submit", "bill-registered", "error")).toBe("报账单登记失败");
    expect(line("online-submit", "bill-registration-failed", "error")).toBe("报销单登记失败");
    expect(line("elab-csf", "draft_saved")).toBe("软件服务费报账草稿已保存");
    expect(line("online-submit", "withdrawn")).toBe("线上递交已撤回");
    expect(line("api", "POST /api/elab-csf-submit")).toBe("提交软件报账");
    expect(displayLog(JSON.stringify({ scope: "meta", event: "merged-put", detail: "server=10 incoming=9 merged=12" })).message).toBe("合并材料信息 · 服务器已有 10 条，本次提交 9 条，合并后 12 条");
  });
  it("所有反馈事件和接口都有可读名称，新增事件不得退回内部代码", () => {
    for (const [scope, events] of Object.entries(diagnosticEvents)) for (const event of events) {
      expect(displayLog(JSON.stringify({ scope, event })).message, `${scope}.${event}`).not.toBe(`${scope} · ${event}`);
    }
    for (const path of diagnosticRoutes) expect(displayLog(JSON.stringify({ scope: "api", event: `POST ${path}` })).message, path).not.toContain(path);
  });
});
