import { it, expect } from 'vitest';
import { parseDiagnosticLines, summarizeRecognition } from './perf-recognition.mjs';

it('只统计识别汇总，按并发与文件数分组，忽略坏行与隐私字段', () => {
  const events = parseDiagnosticLines([
    JSON.stringify({scope:'classify',event:'completed',inputCount:3,processedCount:3,failedCount:0,concurrencyLimit:3,durationMs:100,private:'secret'}),
    JSON.stringify({scope:'classify',event:'completed',inputCount:3,processedCount:2,failedCount:1,concurrencyLimit:3,durationMs:500}),
    JSON.stringify({scope:'classify',event:'completed',inputCount:1,processedCount:1,durationMs:20}),
    '{bad', JSON.stringify({scope:'api',event:'completed',durationMs:1}),
  ].join('\n'));
  expect(summarizeRecognition(events)).toEqual([
    {concurrency:null,inputCount:1,processed:1,failed:0,samples:1,medianMs:20,p95Ms:20},
    {concurrency:3,inputCount:3,processed:5,failed:1,samples:2,medianMs:100,p95Ms:500},
  ]);
});
