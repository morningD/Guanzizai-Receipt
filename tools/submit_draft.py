#!/usr/bin/env python3
"""确认递交（submitOnly）：登录 → 全部报销单按单号选行 → 修改进表单 → 提交申请 → 状态验证。
极简路径（2026-09-19 用户定案：不需要清空发票池等多余操作）。成功输出 ##SUBMITTED##1。
config：submitBillNo（必填）/ totalExpected、summary（可选行级断言）。"""
import asyncio, json, os, re, sys, time

from receipt_runtime import DATA_ROOT, launch_chromium, school_session
from finance_submission import prepare_verified_draft, click_submit_once, wait_submit_completion
from travel_navigation import install_native_dialog_handler
from daily_bx_draft import CLICK_TEXT_JS

ROOT = str(DATA_ROOT)
from playwright.async_api import async_playwright

SESSION = school_session("treasury")
LOG = os.path.join(ROOT, 'data', 'autobx_logs', 'evidence')
CLOSE_JS = """() => { let n = 0; for (const d of document.querySelectorAll('.ui-dialog')) { if (d.offsetParent !== null) { const c = d.querySelector('.ui-dialog-titlebar-close'); if (c) { c.click(); n++; } } } return n; }"""
CONFIRM_LOOSE_JS = """(labels) => {
    const norm = (s) => (s || '').replace(/\\s/g, '');
    for (const t of labels) {
        const el = Array.from(document.querySelectorAll('a, button')).find(e =>
            e.offsetParent !== null && norm(e.textContent) === norm(t));
        if (el) { el.click(); return 'ok:' + norm(el.textContent); }
    }
    return 'nf';
}"""


def say(no, name, **kw):
    print(f"#{no} {name} -> {json.dumps(kw, ensure_ascii=False, default=str)[:220]}", flush=True)
    print(json.dumps({'step': no, 'name': name, **kw}, ensure_ascii=False, default=str), flush=True)


async def main():
    stamp = time.strftime('%H%M%S')
    cfg = {}
    if '--config' in sys.argv:
        _i = sys.argv.index('--config')
        if _i + 1 < len(sys.argv):
            cfg = json.load(open(sys.argv[_i + 1], encoding='utf-8'))
    bill = str(cfg.get('submitBillNo') or '')
    amt = str(cfg.get('totalExpected') or cfg.get('expensesTotal') or '').replace(',', '')
    summary = str(cfg.get('summary') or '')[:12].replace(' ', '')
    os.makedirs(LOG, exist_ok=True)
    if not re.match(r'^\d{7}$', bill):
        say(0, '参数', result='FAIL submitBillNo 缺失或格式错误', abort=True)
        sys.exit(1)

    async with async_playwright() as p:
        browser = await launch_chromium(p, headless=True)
        ctx = await browser.new_context(storage_state=str(SESSION) if SESSION.exists() else None, viewport={'width': 1600, 'height': 1000})
        page = await ctx.new_page()
        alerts = []
        def _on_dialog(d):
            alerts.append(f'{d.type}: {d.message}')
            say(8.9, '系统弹窗', type=d.type, message=d.message[:120])
            asyncio.ensure_future(d.accept())
        page.on('dialog', _on_dialog)
        page.on('pageerror', lambda e: say(8.8, '页面JS错误', err=str(e)[:120]))
        page.on('console', lambda m: say(8.8, 'console', level=m.type, text=m.text[:120]) if m.type in ('error', 'warning') else None)
        await page.goto('https://treasury.ecnu.edu.cn/WFManager/home2.jsp', wait_until='domcontentloaded')
        await page.wait_for_timeout(5000)
        if '预约报销' not in (await page.evaluate('() => document.body.innerText')):
            from ecnu_treasury import get_credentials, auto_login_and_save
            u, pw = get_credentials()
            await auto_login_and_save(u, pw)
            await ctx.close()
            ctx = await browser.new_context(storage_state=str(SESSION) if SESSION.exists() else None, viewport={'width': 1600, 'height': 1000})
            page = await ctx.new_page()
            page.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
            await page.goto('https://treasury.ecnu.edu.cn/WFManager/home2.jsp', wait_until='domcontentloaded')
            await page.wait_for_timeout(5000)
        say(1, '登录')

        async with ctx.expect_page(timeout=15000) as pi:
            await page.evaluate("""() => { const a = Array.from(document.querySelectorAll('a'))
                .find(a => a.textContent.trim() === '智能报销' && (a.href || '').includes('navToPrj')); if (a) a.click(); }""")
        ybx = await pi.value
        install_native_dialog_handler(ybx, lambda kind, message: say(8.9, '系统弹窗', type=kind, message=message))
        await ybx.wait_for_load_state('domcontentloaded')
        # 锚点：门户任一关键文本出现
        deadline = time.time() + 40
        while time.time() < deadline:
            try:
                inner = await ybx.evaluate('() => document.body.innerText')
                if any(k in inner for k in ('草稿', '全部报销单', '我的发票', '申请报销')):
                    break
            except Exception:
                pass
            await ybx.wait_for_timeout(1500)
        for _ in range(8):
            try:
                if not await ybx.evaluate(CLOSE_JS): break
            except Exception: break
            await ybx.wait_for_timeout(500)
        say(2, '智能报销门户', url=ybx.url[-40:])

        try:
            verified = await prepare_verified_draft(ybx, bill, amt, str(cfg.get('projectId') or ''), CLICK_TEXT_JS, CLOSE_JS)
            say(7, '核对草稿', bill=bill, amount=verified['amount'], summary=verified['summary'], result='READY')
            await click_submit_once(ybx)
            say(9, '提交申请', submit='dispatched')
            await ybx.screenshot(path=os.path.join(LOG, f'submit_after_{stamp}.png'), full_page=True)
            state = await wait_submit_completion(ybx, bill)
            say(10, '提交验证', bill=bill, state=state)
            if state != 'completed':
                raise RuntimeError(f'提交未确认成功，财务状态：{state}')
        except Exception as error:
            say(11, '确认递交', result=f'FAIL {error}', abort=True)
            try: await ybx.screenshot(path=os.path.join(LOG, f'submit_fail_{stamp}.png'), full_page=True)
            except Exception: pass
            await browser.close()
            sys.exit(1)
        print('##SUBMITTED##1', flush=True)
        say(12, '递交完成', billNo=bill)
        await browser.close()


asyncio.run(main())
