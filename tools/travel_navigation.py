"""Navigate between the finance invoice pool and draft list without modifying data."""
import asyncio
import re
from decimal import Decimal, InvalidOperation


def install_native_dialog_handler(page, log, should_accept=None):
    """Handle native dialogs on the actual finance popup, not only its opener."""
    def on_dialog(dialog):
        log(dialog.type, dialog.message[:160])
        accept = should_accept is None or should_accept(dialog.type, dialog.message)
        asyncio.create_task(dialog.accept() if accept else dialog.dismiss())
    page.on('dialog', on_dialog)


def flight_number_from_text(text):
    """Exclude years and invoice numbers; require an airline code beginning with a letter."""
    match = re.search(r'(?<![A-Z0-9])([A-Z][A-Z0-9]\d{1,4}[A-Z]?)(?![A-Z0-9])', text or '')
    return match.group(1) if match else None


def choose_recovery_draft(rows, *, bill_no='', summary='', amounts=(), project='', today=''):
    """Find at most one matching draft; refuse ambiguous same-day amount matches."""
    def normalized(text):
        return re.sub(r'\s+', '', text or '')
    def currency_values(text):
        return {Decimal(m.replace(',', '')) for m in re.findall(r'(?<![\d.])\d[\d,]*\.\d{2}(?!\d)', text or '')}
    expected = set()
    for amount in amounts:
        try:
            if str(amount).strip(): expected.add(Decimal(str(amount).replace(',', '')))
        except InvalidOperation:
            pass
    candidates = []
    for row in rows:
        text = row.get('text', '')
        flat = normalized(text)
        exact = bool(bill_no and re.search(r'(?<!\d)' + re.escape(bill_no) + r'(?!\d)', text))
        same_summary = bool(not bill_no and summary and normalized(summary) in flat)
        same_amount = bool(not bill_no and today and today in flat and project and normalized(project) in flat and expected.intersection(currency_values(text)))
        if exact or same_summary or same_amount:
            candidates.append(row)
    if len(candidates) > 1:
        raise ValueError('多个草稿符合恢复条件，请先核对财务系统，未自动撤销')
    return candidates[0] if candidates else None

HOME_JS = r"""() => {
    const norm = s => (s || '').replace(/\s/g, '');
    const button = [...document.querySelectorAll('button, a, input[type=button]')]
        .find(e => e.offsetParent !== null && norm(e.innerText || e.value) === '返回首页');
    if (!button) return false;
    button.click();
    return true;
}"""

DRAFT_LIST_STATE_JS = r"""() => {
    const visible = e => e.offsetParent !== null;
    const controls = [...document.querySelectorAll('button, a, input[type=button]')];
    if (!controls.some(e => visible(e) && /撤销报销单/.test((e.innerText || e.value || '').replace(/\s/g, '')))) return 'other';
    return [...document.querySelectorAll('table.ui-jqgrid-btable')].some(visible) ? 'ready' : 'loading';
}"""

async def open_draft_list(page, click_text_js, close_js, *, rounds=20):
    """Return home if necessary, open drafts, and verify its table has rendered."""
    for _ in range(rounds):
        state = await page.evaluate(DRAFT_LIST_STATE_JS)
        if state == 'ready':
            return True
        if state == 'loading':
            await page.wait_for_timeout(2000)
            continue
        if await page.evaluate(HOME_JS):
            await page.wait_for_timeout(1000)
            await page.evaluate(close_js)
        else:
            await page.evaluate(click_text_js, '草稿')
        await page.wait_for_timeout(2000)
    return await page.evaluate(DRAFT_LIST_STATE_JS) == 'ready'


SELECT_VERIFIED_DRAFT_JS = r"""expected => {
        const norm = value => String(value || '').replace(/\s+/g, '').replace(/,/g, '');
        const rows = [...document.querySelectorAll('tr[id]')].filter(tr => tr.offsetParent !== null && tr.closest('table[id]'));
        const hits = rows.filter(tr => new RegExp('(^|\\D)' + expected.bill + '(?!\\d)').test(tr.innerText || ''));
        if (hits.length !== 1) return { error: '草稿单号不唯一或不存在' };
        const tr = hits[0], text = norm(tr.innerText), raw = String(tr.innerText || '').replace(/,/g, '');
        const amount = norm(expected.amount);
        if (!text.includes('草稿')) return { error: '单据状态不是草稿' };
        if (expected.summary && !text.includes(norm(expected.summary))) return { error: '草稿摘要不一致' };
        if (expected.project && !text.includes(norm(expected.project))) return { error: '草稿项目不一致' };
        if (amount && !new RegExp('(^|[^0-9.])' + amount.replace('.', '\\.') + '(?![0-9.])').test(raw)) return { error: '草稿金额不一致' };
        const grid = tr.closest('table[id]');
        jQuery(grid).jqGrid('resetSelection');
        jQuery(grid).setSelection(tr.id, true);
        return { id: tr.id };
    }"""

DISMISS_MATERIAL_NOTICE_JS = r"""() => {
    const dialogs = [...document.querySelectorAll('.ui-dialog')].filter(d => d.offsetParent !== null);
    const dialog = dialogs.find(d => (d.innerText || '').includes('确认所上传资料的真实性'));
    if (!dialog) return false;
    const button = [...dialog.querySelectorAll('button, a')].find(e => e.offsetParent !== null && (e.innerText || '').replace(/\s/g, '') === '确认');
    if (!button) return false;
    button.click();
    return true;
}"""


async def open_draft_editor(page, bill_no, summary, amount, project, click_text_js, close_js):
    """Open a single, verified draft for editing; never click the submit button."""
    if not re.fullmatch(r'4\d{6}', str(bill_no)):
        raise ValueError('无效的草稿单号')
    if not await open_draft_list(page, click_text_js, close_js):
        raise RuntimeError('无法打开草稿列表')
    await page.wait_for_function(r"""bill => [...document.querySelectorAll('tr[id]')].some(tr =>
        tr.offsetParent !== null && tr.closest('table[id]') && (tr.innerText || '').includes(bill))""", arg=bill_no, timeout=60000)
    result = await page.evaluate(SELECT_VERIFIED_DRAFT_JS, {'bill': bill_no, 'summary': summary, 'amount': str(amount or ''), 'project': project})
    if not result or result.get('error'):
        raise RuntimeError((result or {}).get('error', '无法选择草稿'))
    await page.wait_for_function(r"""id => {
        const tr = document.getElementById(id);
        return !!tr && (tr.getAttribute('aria-selected') === 'true' || tr.classList.contains('ui-state-highlight') || !!tr.querySelector('input[type=checkbox]:checked'));
    }""", arg=result['id'], timeout=15000)
    button = page.locator("button[btnname='修改']:visible")
    await button.first.wait_for(state='visible', timeout=30000)
    await page.evaluate(DISMISS_MATERIAL_NOTICE_JS)
    try:
        await button.first.click(timeout=3000)
    except Exception as error:
        if type(error).__name__ != 'TimeoutError' or not await page.evaluate(DISMISS_MATERIAL_NOTICE_JS):
            raise
        await button.first.click(timeout=30000)
    return result['id']


REIMBURSEMENT_OUTCOME_JS = r"""() => {
    const text = document.body?.innerText || '';
    const dialogs = [...document.querySelectorAll('.ui-dialog')].filter(d => d.offsetParent !== null);
    const error = dialogs.find(d => (d.innerText || '').includes('行程存在错误'));
    if (error) return { outcome: 'trip-error', text: (error.innerText || '').replace(/\s+/g, ' ').slice(0, 120) };
    if (text.includes('提交申请') || text.includes('保存草稿')) return { outcome: 'proceeded' };
    return false;
}"""


async def wait_reimbursement_outcome(page, timeout_ms=15000):
    """Wait for the bill page or the specific travel error; never click or retry submission."""
    try:
        handle = await page.wait_for_function(REIMBURSEMENT_OUTCOME_JS, timeout=timeout_ms)
        try:
            return await handle.json_value()
        finally:
            await handle.dispose()
    except Exception as error:
        # Playwright's TimeoutError is distinct from the built-in exception and
        # this navigation module is also used in dependency-light logic tests.
        if type(error).__name__ == 'TimeoutError':
            return {'outcome': 'unknown'}
        raise
