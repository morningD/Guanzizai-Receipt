/** 根据所选科研项目组织提示词；非本人项目不发送或生成具体项目名称。 */
export function researchNotePrompt(selection: { mode: 'own'; projectName: string } | { mode: 'other' }, facts: string): string {
  const direction = selection.mode === 'own'
    ? `选定的科研项目：${selection.projectName}。请结合项目内容组织表达。`
    : '这不是本人项目。请使用通用的科研工作表述，不要提及任何具体项目名称、编号、项目负责人或经费信息。';
  return `请为高校科研经费报销的科研工作相关性及必要性情况说明撰写一段中文草稿，严格控制在120字以内。${direction}用户提供的实际用途：${facts || '未提供具体用途，不要虚构使用事实'}。可建议文献调研、科研资料分析、专利整理和成果转化等大模型使用场景，但不得编造具体项目成果、文献购买或已发生的支出。正文应直接陈述科研关联和必要性，不写“待核实”“待补充”等提示或注释；不含标题、签字、价格或金额。`;
}
