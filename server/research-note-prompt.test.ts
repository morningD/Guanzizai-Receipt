import { describe, expect, it } from 'vitest';
import { researchNotePrompt } from './research-note-prompt';
describe('科研说明项目口径', () => {
  it('选本人项目时使用所选项目', () => {
    const prompt = researchNotePrompt({ mode: 'own', projectName: '虚构研究项目' }, '文献调研');
    expect(prompt).toContain('虚构研究项目');
    expect(prompt).toContain('文献调研');
  });
  it('非本人项目使用通用口径，不注入当前项目', () => {
    const prompt = researchNotePrompt({ mode: 'other' }, '专利整理');
    expect(prompt).toContain('不要提及任何具体项目名称');
    expect(prompt).not.toContain('虚构研究项目');
    expect(prompt).toContain('专利整理');
  });
});
