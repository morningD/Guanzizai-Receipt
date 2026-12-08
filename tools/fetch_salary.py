#!/usr/bin/env python3
"""ECNU 工资数据增量抓取，写入 data/df/salary-YYYY.json（观自在系统 DF 计算数据源）。

自原 DF/fetch_salary.py 移植（2026-09 DF 集成进系统，原目录已删除），登录复用 tools/ecnu_treasury.py。
增量语义：请求月份中已有数据的自动跳过（--force 重爬），每月爬到即写盘，中断不丢。

用法:
  python tools/fetch_salary.py --months 2026-07,2026-08,2026-09
  python tools/fetch_salary.py --since 2026-07        # 补齐 2026-07 → 当前月
  python tools/fetch_salary.py --since 2026-07 --force

stdout 输出 JSON 行进度（供观自在 /api/df-refresh 展示）:
  {"month":"2026-07","status":"skipped"|"fetched"|"empty"|"failed"|"future",...}
  {"done":true,"fetched":N,"skipped":N,"empty":N,"failed":N,"future":N}

未来发薪月（晚于当前月）一律跳过（status=future）：财务系统对未来月的查询
会残留当前工资单数据，照单全收会把假数据写盘（2026-10 曾把 10 月数据当成 11/12 月存入）。
"""

import argparse
import asyncio
import json
import time
from datetime import datetime
from pathlib import Path

from ecnu_treasury import (
    STORAGE_PATH,
    TREASURY_URL,
    ensure_logged_in,
)
from playwright.async_api import async_playwright

from receipt_runtime import DATA_ROOT, launch_chromium

ROOT = DATA_ROOT
DATA_DIR = ROOT / 'data' / 'df'

# 字段名映射（页面显示名 → 标准名）
FIELD_MAPPING = {
    '扣职业年金': '职业年金',
}


def salary_file(year: int) -> Path:
    return DATA_DIR / f'salary-{year}.json'


def load_year(year: int) -> dict:
    path = salary_file(year)
    if path.exists():
        try:
            return json.loads(path.read_text(encoding='utf-8'))
        except Exception:
            pass
    return {'year': year, 'months': {}}


def save_year(data: dict) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    data['updatedAt'] = datetime.now().isoformat(timespec='seconds')
    salary_file(data['year']).write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False), flush=True)


async def wait_until(predicate, timeout_s: float = 15.0, interval_s: float = 0.25) -> bool:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        result = predicate()
        if asyncio.iscoroutine(result):
            result = await result
        if result:
            return True
        await asyncio.sleep(interval_s)
    return False


def _find_content_frame(page):
    """在页面所有 frame 中找到 mainForManager 内容 frame"""
    for f in page.frames:
        if 'mainForManager' in f.url:
            return f
    return None


async def _navigate_to_salary_query(page):
    """导航到 财务查询 -> 我的收入查询 -> 个人工资查询，返回内容 frame。

    老系统菜单渲染/绑定慢：采用「点击+检查合并轮询」——
    子菜单「个人工资查询」已出现就点它，否则先点父菜单「我的收入查询」展开，
    直到查询表单（>=3 个 select）加载完成。
    """
    await page.evaluate('''() => {
        var links = document.querySelectorAll('a');
        for (var a of links) {
            if (a.textContent.trim() === '财务查询' && a.href && a.href.includes('navToPrj')) {
                a.click(); return;
            }
        }
    }''')

    frame_ready = await wait_until(lambda: _find_content_frame(page) is not None)
    if not frame_ready:
        raise RuntimeError('未找到内容 frame (mainForManager)')
    cf = _find_content_frame(page)
    assert cf is not None

    async def click_and_check() -> bool:
        try:
            await cf.evaluate('''() => {
                var links = document.querySelectorAll('a');
                for (var a of links) {
                    if (a.textContent.includes('个人工资查询')) { a.click(); return; }
                }
                for (var a of links) {
                    if (a.textContent.includes('我的收入查询')) { a.click(); return; }
                }
            }''')
        except Exception:
            pass
        return await _form_loaded(cf)
    if not await wait_until(click_and_check, timeout_s=25):
        raise RuntimeError('工资查询表单加载超时（我的收入查询 -> 个人工资查询）')

    return cf


async def _form_loaded(cf) -> bool:
    try:
        return await cf.locator('select').count() >= 3
    except Exception:
        return False


async def _query_salary(content_frame, page, year: int, month: int) -> None:
    """等待本次查询请求及表格加载完成，不能把上一月残留表格当成结果。"""
    await page.wait_for_load_state('networkidle', timeout=30_000)
    await content_frame.locator('select[name*="d-year"]').select_option(label=f'{year}年')
    await content_frame.locator('select[name*="d-month_1"]').select_option(label=f'{month}月')
    await content_frame.locator('select[name*="d-month_2"]').select_option(label=f'{month}月')
    # 年月选择自身会触发异步请求；先等待它们结束，才能把后续查询响应归属于本次点击。
    await page.wait_for_load_state('networkidle', timeout=30_000)

    async with page.expect_response(
        lambda response: response.request.method == 'POST'
        and response.url.split('?', 1)[0].endswith('/commonQuery_doQuery.action'),
        timeout=30_000,
    ) as query:
        clicked = await content_frame.evaluate('''() => {
        var candidates = document.querySelectorAll('a, button');
        for (var el of candidates) {
            if (el.textContent.trim() === '汇总查询' && el.offsetParent !== null) {
                el.click(); return true;
            }
        }
        return false;
    }''')
        if not clicked:
            raise RuntimeError('未找到工资汇总查询按钮')
    response = await query.value
    if not response.ok:
        raise RuntimeError('工资查询请求未成功')
    # networkidle 等待响应传输结束及随后触发的表格请求。
    await page.wait_for_load_state('networkidle', timeout=30_000)
    await content_frame.wait_for_function('''() => {
        const tables = document.querySelectorAll('table.ui-jqgrid-btable');
        const loading = [...document.querySelectorAll('.loading, .ui-jqgrid-loading, .loadui')]
            .some(el => el.offsetWidth || el.offsetHeight);
        return tables.length > 0 && !loading && (!window.jQuery || window.jQuery.active === 0);
    }''', timeout=30_000)
    for selector, label in [('d-year', f'{year}年'), ('d-month_1', f'{month}月'), ('d-month_2', f'{month}月')]:
        selected = await content_frame.locator(f'select[name*="{selector}"]').evaluate('(el) => el.selectedOptions[0]?.textContent.trim()')
        if selected != label:
            raise RuntimeError('工资查询月份发生变化，结果未保存')


async def _extract_salary_data(content_frame) -> dict:
    """从 jqgrid 表格中提取工资数据"""
    return await content_frame.evaluate(r'''() => {
        var data = {};
        var tables = document.querySelectorAll('table.ui-jqgrid-btable');
        for (var t = 0; t < tables.length; t++) {
            var rows = tables[t].querySelectorAll('tbody tr[role="row"]');
            for (var r = 0; r < rows.length; r++) {
                var cells = rows[r].querySelectorAll('td[role="gridcell"]');
                if (cells.length < 2) continue;
                var key = cells[0].textContent.trim();
                var val = cells[1].textContent.trim();
                if (key && val) {
                    var num = parseFloat(val.replace(/,/g, ''));
                    if (!isNaN(num)) data[key] = num;
                }
            }
        }
        return data;
    }''')


async def fetch_months(months: list[tuple[int, int]], force: bool = False) -> None:
    stats = {'fetched': 0, 'skipped': 0, 'empty': 0, 'failed': 0, 'future': 0}
    today = datetime.now()
    pending = []
    for year, month in months:
        month_key = f'{year}-{month:02d}'
        if (year, month) > (today.year, today.month):
            stats['future'] += 1
            emit({'month': month_key, 'status': 'future'})
        elif not force and load_year(year)['months'].get(str(month)):
            stats['skipped'] += 1
            emit({'month': month_key, 'status': 'skipped'})
        else:
            pending.append((year, month))
    if not pending:
        emit({'done': True, **stats})
        return

    async with async_playwright() as p:
        browser = await launch_chromium(p, headless=True)
        context = await browser.new_context(
            storage_state=str(STORAGE_PATH) if STORAGE_PATH.exists() else None)
        page = await context.new_page()

        if not await ensure_logged_in(page):
            await browser.close()
            raise SystemExit(1)

        await page.close()

        # 学校财务系统的并发查询会互相干扰，保持同一账户串行。
        semaphore = asyncio.Semaphore(1)

        async def fetch_one(year: int, month: int) -> None:
            async with semaphore:
                month_key = f'{year}-{month:02d}'
                store = load_year(year)
                # 等待期间其他任务可能已写入该月份。
                if not force and store['months'].get(str(month)):
                    stats['skipped'] += 1
                    emit({'month': month_key, 'status': 'skipped'})
                    return

                page = None
                try:
                    emit({'month': month_key, 'status': 'started'})
                    # 旧财务页面在同一窗口连续切换时可能不再发起查询；每月使用独立页面。
                    page = await context.new_page()
                    await page.goto(TREASURY_URL, wait_until='domcontentloaded')
                    if 'sso.ecnu.edu.cn' in page.url and not await ensure_logged_in(page):
                        raise RuntimeError('无法登录财务系统')
                    cf = await _navigate_to_salary_query(page)
                    if not await wait_until(lambda: _form_loaded(cf)):
                        raise RuntimeError('工资查询表单未加载')
                    await _query_salary(cf, page, year, month)

                    # _query_salary 已等待本次查询及加载完成；空表才表示没有查询到数据。
                    data = await _extract_salary_data(cf)

                    if not data:
                        # 未发工资的月份查询结果为空：记录但不算失败
                        stats['empty'] += 1
                        emit({'month': month_key, 'status': 'empty'})
                        return

                    mapped = {FIELD_MAPPING.get(k, k): v for k, v in data.items()}
                    # 并发月份可能属于同一年：写入前重新读取，避免覆盖另一任务的结果。
                    store = load_year(year)
                    if not force and store['months'].get(str(month)):
                        stats['skipped'] += 1
                        emit({'month': month_key, 'status': 'skipped'})
                        return
                    store['months'][str(month)] = mapped
                    save_year(store)
                    stats['fetched'] += 1
                    emit({'month': month_key, 'status': 'fetched', 'fields': len(mapped)})
                except Exception as error:
                    stats['failed'] += 1
                    emit({'month': month_key, 'status': 'failed', 'error': str(error)[:200]})
                finally:
                    if page and not page.is_closed():
                        await page.close()
        await asyncio.gather(*(fetch_one(year, month) for year, month in pending))
        await context.storage_state(path=str(STORAGE_PATH))
        await browser.close()

    emit({'done': True, **stats})


def parse_month_key(key: str) -> tuple[int, int]:
    parts = key.strip().split('-')
    if len(parts) != 2:
        raise ValueError(f'月份格式应为 YYYY-MM: {key}')
    year, month = int(parts[0]), int(parts[1])
    if not 1 <= month <= 12:
        raise ValueError(f'月份越界: {key}')
    return year, month


def main():
    today = datetime.now()
    parser = argparse.ArgumentParser(description='ECNU 工资数据增量抓取')
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--months', help='逗号分隔的月份列表，如 2026-07,2026-08')
    group.add_argument('--since', help='补齐起始月（含）到当前月，如 2026-07')
    parser.add_argument('--force', action='store_true', help='已有数据的月份也重新抓取')
    args = parser.parse_args()

    if args.months:
        months = [parse_month_key(part) for part in args.months.split(',') if part.strip()]
    else:
        start_year, start_month = parse_month_key(args.since)
        months = []
        year, month = start_year, start_month
        while (year, month) <= (today.year, today.month):
            months.append((year, month))
            month += 1
            if month > 12:
                year, month = year + 1, 1

    asyncio.run(fetch_months(months, force=args.force))


if __name__ == '__main__':
    main()
