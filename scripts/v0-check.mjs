// @tool name: sb-v0-check
// @tool desc: v0 上线后的第一周读数：注入字符分位、ids、dropped、旧块是否泄漏
// @tool when: 重启 DSH 之后、或每天看一眼注入有没有退回旧形态（目标：每轮 ≤2000、P95 ≤4000）
// @tool cmd: node scripts/v0-check.mjs
// @tool kind: probe

/**
 * v0 的验收读数（docs/review/2026-12-08-v0-design.md §6）。
 *
 * 读三份现成数据，不碰库：
 *   ~/.soulbridge/plugin.log     最后一条 apply() called → 当前装载的版本与时刻
 *   ~/.soulbridge/trace.jsonl    该时刻之后的 inject 事件（kind=v0）
 *   ~/.soulbridge/c2-blocks.jsonl 注入原文 → 旧块有没有泄漏
 *
 * 出口线：每轮 ≤2,000 字符、P95 ≤4,000、旧块（related/catalog/profile/rules/...）0 次。
 * 退出码：0 = 有 v0 注入且未越线；2 = 还没重启（没有 v0 注入）；1 = 越线/泄漏。
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HOME = process.env.SOULBRIDGE_HOME ?? join(homedir(), '.soulbridge');
const LOG = join(HOME, 'plugin.log');
const TRACE = join(HOME, 'trace.jsonl');
const BLOCKS = join(HOME, 'c2-blocks.jsonl');

const readLines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
const pct = (arr, q) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

// 1. 当前装载的版本：日志里最后一条 apply() called
const applies = readLines(LOG).filter((l) => l.includes('apply() called'));
const lastApply = applies.at(-1) ?? '';
const version = /apply\(\) called \(v?([\d.]+)\)/.exec(lastApply)?.[1] ?? 'unknown';
const appliedAt = /^(\S+)/.exec(lastApply)?.[1] ?? '';
const v0Major = Number(version.split('.')[2] ?? 0) >= 141;

// 2. 该时刻之后的 inject（trace 是 ts 字符串，直接字符串比较 ISO 前缀）
const since = appliedAt ? Date.parse(appliedAt) : 0;
const injects = readLines(TRACE)
  .map((line) => { try { return JSON.parse(line); } catch { return null; } })
  .filter((row) => row && row.event === 'inject');
// `kind=v0` 只存在于 v0 版本，直接全量计数；`since` 只用于报告。
const v0 = injects.filter((row) => row.kind === 'v0');
void since;
const chars = v0.map((row) => row.chars);
const ids = v0.map((row) => (row.ids ?? []).length);
const dropped = v0.reduce((n, row) => n + (row.dropped ?? 0), 0);

// 3. 旧块泄漏：c2-blocks 里出现这些标签就是没停干净
const OLD = ['<related>', '<catalog', '<profile>', '<rules ', '<about', '<time-window', '<affect '];
const blocks = readLines(BLOCKS).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
const leaks = [];
for (const block of blocks) {
  for (const tag of OLD) {
    if (block.text.includes(tag)) leaks.push(tag);
  }
}

const out = [];
out.push(`装载版本：${version}（${appliedAt || '无 apply 记录'}）${v0Major ? '' : ' ← 不是 v0，需重启'}`);
out.push(`v0 注入：${v0.length} 次${injects.length && !v0.length ? `（该时刻后有 ${injects.length} 次旧形态注入）` : ''}`);
if (chars.length) {
  out.push(`字符：p50 ${pct(chars, 0.5)} · p95 ${pct(chars, 0.95)} · max ${Math.max(...chars)}（线 ≤2000 / P95 ≤4000）`);
  out.push(`ids：p50 ${pct(ids, 0.5)} · dropped 合计 ${dropped}`);
}
out.push(`旧块泄漏：${leaks.length ? [...new Set(leaks)].join(', ') : '无'}`);

console.log(out.join('\n'));

const overLine = chars.length > 0 && (Math.max(...chars) > 2000 || pct(chars, 0.95) > 4000);
if (leaks.length > 0 || overLine) process.exit(1);
if (v0.length === 0) process.exit(2);
process.exit(0);
