"""Shared, non-destructive verification and single-click submission primitives."""
import asyncio
import re
import time
from decimal import Decimal, InvalidOperation

from travel_navigation import open_draft_editor


async def prepare_verified_draft(page, bill_no, amount, project, click_text_js, close_js):
    """Locate by bill number and amount; verify the opened form before submitting."""
    if not re.fullmatch(r'4\d{6}', str(bill_no)):
        raise ValueError('无效的草稿单号')
    try:
        expected = Decimal(str(amount).replace(',', ''))
    except InvalidOperation as exc:
        raise ValueError('缺少有效的草稿金额') from exc
    await open_draft_editor(page, bill_no, '', str(amount), project, click_text_js, close_js)
    # JSP iframe 有时先创建 URL、再异步填充正文；以表单字段为锚点，允许慢加载。
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        for frame in page.frames:
            if 'bx_dtl' not in frame.url:
                continue
            try:
                values = await frame.evaluate(r"""() => {
                  const text = document.body?.innerText || '';
                  const bill = (text.match(/报销单号[:：]\s*(\d+)/) || [])[1] || '';
                  const amount = (text.match(/金额总计[:：]\s*([\d,]+\.\d{2})/) || [])[1] || '';
                  const cells = [...document.querySelectorAll('td,th')];
                  const value = label => {
                    const cell = cells.find(e => (e.innerText || '').trim() === label);
                    return cell?.nextElementSibling?.innerText?.trim() || '';
                  };
                  return {bill, amount, summary: value('摘要'), project: value('经费项目')};
                }""")
                if not values.get('bill'):
                    continue
                if values['bill'] != str(bill_no):
                    raise ValueError('草稿编辑页单号不一致')
                try:
                    actual = Decimal(values.get('amount', '').replace(',', ''))
                except InvalidOperation as exc:
                    raise ValueError('无法读取草稿金额') from exc
                if actual != expected:
                    raise ValueError('草稿编辑页金额不一致')
                if project and project not in values.get('project', ''):
                    raise ValueError('草稿编辑页经费项目不一致')
                await page.locator("button[btnname='提交申请']:visible").first.wait_for(state='visible', timeout=30000)
                return values
            except (ValueError, InvalidOperation):
                raise
            except Exception:
                continue
        await asyncio.sleep(.5)
    raise TimeoutError('草稿编辑表单未就绪')


async def click_submit_once(page):
    """Dispatch one normal user click; caller must independently verify the outcome."""
    await page.locator("button[btnname='提交申请']:visible").first.click(timeout=30000)


async def wait_submit_completion(page, bill_no, timeout=60):
    """Wait for the finance completion page for this bill; never reload or retry submission."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        for frame in page.frames:
            try:
                result = await frame.evaluate(r"""bill => {
                    const text = document.body?.innerText || '';
                    const number = (text.match(/报销单号\s*[:：]\s*(\d+)/) || [])[1];
                    return /提交完成/.test(text) && number === bill;
                }""", str(bill_no))
                if result:
                    return 'completed'
            except Exception:
                pass  # frame navigation is expected while the JSP changes pages
        try:
            await page.evaluate(r"""() => {
                for (const dialog of document.querySelectorAll('.ui-dialog, [role="dialog"]')) {
                    if (!dialog.offsetParent) continue;
                    for (const button of dialog.querySelectorAll('button, a')) {
                        if (button.offsetParent && /^(确定|确认|继续)$/.test((button.textContent || '').replace(/\s/g, '')) && !button.dataset.receiptConfirmed) {
                            button.dataset.receiptConfirmed = '1'; button.click(); return;
                        }
                    }
                }
            }""")
        except Exception:
            pass
        await asyncio.sleep(.5)
    return 'unknown'


SUBMIT_DIALOG_JS = r"""() => {
    const norm = s => (s || '').replace(/\s+/g, ' ').trim();
    const dialogs = [...document.querySelectorAll('.ui-dialog, [role="dialog"], .layui-layer')]
        .filter(d => d.offsetParent !== null);
    for (const dialog of dialogs) {
        const text = norm(dialog.innerText || dialog.textContent || '');
        const buttons = [...dialog.querySelectorAll('button, a, input[type=button]')]
            .filter(e => e.offsetParent !== null)
            .map(e => ({label: norm(e.innerText || e.value || ''), el: e}));
        const action = buttons.find(b => /^(确定|确认|继续)$/.test(b.label.replace(/\s/g, '')));
        if (!action || !text || text.length > 600) continue;
        const known = /确认所上传资料的真实性|确认提交申请|确定(?:要|将)?提交|是否(?:要)?提交/.test(text);
        if (!known) return {state: 'blocked', text: text.slice(0, 300), button: action.label};
        if (action.el.dataset.receiptConfirmed) return null;
        action.el.dataset.receiptConfirmed = '1';
        action.el.click();
        return {state: 'confirmed', text: text.slice(0, 300), button: action.label};
    }
    return null;
}"""


async def wait_travel_submit_completion(page, bill_no, on_dialog=None, timeout=60, should_abort=None):
    """Wait for a same-bill completion anchor; only acknowledge known confirmations."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if should_abort and should_abort():
            return 'blocked'
        for frame in page.frames:
            try:
                complete = await frame.evaluate(r"""bill => {
                    const text = document.body?.innerText || '';
                    const number = (text.match(/报销单号\s*[:：]\s*(\d+)/) || [])[1];
                    return /提交完成/.test(text) && number === bill;
                }""", str(bill_no))
                if complete is True:
                    return 'completed'
            except Exception:
                continue
        for frame in page.frames:
            try:
                dialog = await frame.evaluate(SUBMIT_DIALOG_JS)
            except Exception:
                continue
            if not isinstance(dialog, dict):
                continue
            if on_dialog:
                await on_dialog(dialog)
            if dialog.get('state') == 'blocked':
                return 'blocked'
        await asyncio.sleep(.5)
    return 'unknown'
