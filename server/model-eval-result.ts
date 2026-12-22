/** 每次评估只发送一个文件；归类管线可能重命名它，不能用输入文件名查找输出。 */
export function singleEvaluationAssignment<T>(response: { assignments?: T[]; error?: string }, ok: boolean): T | null {
  if (!ok || response.error) throw new Error(response.error || "分类服务请求失败");
  const assignments = response.assignments ?? [];
  if (assignments.length > 1) throw new Error("单文件测试返回了多个归类结果");
  return assignments[0] ?? null;
}
