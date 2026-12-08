"""Local timing records for submission automation; never record page contents."""
import asyncio
import json
import time
from pathlib import Path


class SubmissionPerformance:
    def __init__(self, directory):
        self.path = Path(directory) / 'performance.jsonl'

    def record(self, kind, started, result, **fields):
        event = {'kind': kind, 'durationMs': round((time.monotonic() - started) * 1000), 'result': result, **fields}
        try:
            with self.path.open('a', encoding='utf-8') as output:
                output.write(json.dumps(event, ensure_ascii=False) + '\n')
        except OSError:
            pass  # Diagnostics must never change the financial operation.

    async def delay(self, page, milliseconds, line, step):
        started = time.monotonic()
        result = 'completed'
        try:
            await page.wait_for_timeout(milliseconds)
        except asyncio.CancelledError:
            result = 'cancelled'
            raise
        except Exception:
            result = 'error'
            raise
        finally:
            self.record('delay', started, result, requestedMs=milliseconds, line=line, step=step)
