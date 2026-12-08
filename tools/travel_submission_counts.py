"""Count checks shared by the domestic-travel submission workflow."""


def exact_count(actual, expected):
    return isinstance(actual, int) and not isinstance(actual, bool) and actual == expected


def invoice_recognition_ready(total, normal, expected):
    return expected > 0 and exact_count(total, expected) and exact_count(normal, expected)


async def wait_for_invoice_rows(page, identify_js, close_js, expected, *, rounds=60, wait_ms=8000):
    """Poll the current invoice pool without treating the system-wide OCR queue as this submission."""
    stale = 0
    check = {"total": 0, "normal": 0, "identifying": 0}
    for index in range(rounds):
        await page.wait_for_timeout(wait_ms)
        await page.evaluate(close_js)
        check = await page.evaluate(identify_js)
        if check['total'] >= expected:
            break
        if check['total'] == 0 and not check['identifying']:
            stale += 1
            if stale >= 5:
                break
        else:
            stale = 0
        if index and index % 4 == 3:
            await page.evaluate("() => { try { jQuery('#gridWF_YBX_53').trigger('reloadGrid'); } catch (e) {} }")
    return check
