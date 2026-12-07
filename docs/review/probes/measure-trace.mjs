// @tool review-trace
// @tool desc 盲审测量：trace.jsonl 事件计数、注入体积分布、工具调用与路由分布
// @tool when 审查 soulbridge 的注入协议与"记忆是否被用上"时
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const home = process.env.SOULBRIDGE_HOME ?? join(homedir(), '.soulbridge');
const files = [join(home, 'trace.jsonl.1'), join(home, 'trace.jsonl')];
const rows = [];
for (const f of files) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* skip */ }
  }
}
const pct = (arr, q) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null; };
const out = [];
const p = (...a) => out.push(a.join(' '));
const at = new Date().toISOString();
p('# trace 测量', `取数时刻 ${at}`, `行数 ${rows.length}`, '');

const byEvent = new Map();
for (const r of rows) byEvent.set(r.event, (byEvent.get(r.event) ?? 0) + 1);
p('## 事件计数');
for (const [k, v] of [...byEvent].sort((a, b) => b[1] - a[1])) p(`- ${k}: ${v}`);
p('');

const injects = rows.filter((r) => r.event === 'inject');
const chars = injects.map((r) => r.chars ?? 0);
p('## inject');
p(`- 次数 ${injects.length}`);
p(`- chars p50=${pct(chars, 0.5)} p90=${pct(chars, 0.9)} p95=${pct(chars, 0.95)} max=${Math.max(...chars)} mean=${Math.round(chars.reduce((a, b) => a + b, 0) / chars.length)}`);
p(`- 空 ids 的注入 ${injects.filter((r) => !Array.isArray(r.ids) || r.ids.length === 0).length}`);
p(`- ids 条数 p50=${pct(injects.map((r) => (r.ids ?? []).length), 0.5)} max=${Math.max(...injects.map((r) => (r.ids ?? []).length))}`);
p(`- handoff 注入 ${injects.filter((r) => r.handoff).length}`);
const dayCut = Date.now() - 7 * 86400_000;
const recent = injects.filter((r) => (r.at ?? 0) >= dayCut || (r.ts ?? 0) >= dayCut);
p(`- 可按 at 归期：${injects.filter((r) => r.at || r.ts).length} 条；近 7 天 ${recent.length}`);
p('');

for (const ev of ['related', 'catalog', 'router', 'rule_fired', 'time_window']) {
  const list = rows.filter((r) => r.event === ev);
  if (!list.length) { p(`## ${ev}: 0`); continue; }
  p(`## ${ev}: ${list.length}`);
  if (ev === 'related') p(`- chars p50=${pct(list.map((r) => r.chars), 0.5)} p95=${pct(list.map((r) => r.chars), 0.95)} max=${Math.max(...list.map((r) => r.chars))}; skipped 总 ${list.reduce((a, r) => a + (r.skipped ?? 0), 0)}`);
  if (ev === 'catalog') p(`- entries p50=${pct(list.map((r) => r.entries), 0.5)}; chars p50=${pct(list.map((r) => r.chars), 0.5)}`);
  if (ev === 'router') { const m = new Map(); for (const r of list) m.set(r.primitive, (m.get(r.primitive) ?? 0) + 1); p('- ' + [...m].map(([k, v]) => `${k}=${v}`).join(' ')); }
  if (ev === 'rule_fired') p(`- 触发次数合计 ${list.length}`);
  p('');
}

const tools = rows.filter((r) => r.event === 'tool-call');
p('## tool-call');
for (const r of tools) p(`- ${r.at ? new Date(r.at).toISOString() : '?'} ${r.name} ${r.queryChars ? `q=${r.queryChars}` : ''}${r.hits !== undefined ? ` hits=${r.hits}` : ''}${r.hit !== undefined ? ` hit=${r.hit}` : ''}`);
if (!tools.length) p('- （0 次）');
p('');

const ex = rows.filter((r) => r.event === 'extract');
p('## extract');
p(`- 次数 ${ex.length}`);
const okMap = new Map();
for (const r of ex) okMap.set(r.llm ?? r.outcome ?? 'unknown', (okMap.get(r.llm ?? r.outcome ?? 'unknown') ?? 0) + 1);
p('- ' + [...okMap].map(([k, v]) => `${k}=${v}`).join(' '));
const newFacts = ex.map((r) => (r.committed ?? r.newFacts ?? r.facts ?? 0)).filter((x) => typeof x === 'number');
if (newFacts.length) p(`- committed 合计 ${newFacts.reduce((a, b) => a + b, 0)}，均值 ${(newFacts.reduce((a, b) => a + b, 0) / newFacts.length).toFixed(2)}`);
p('');

const cons = rows.filter((r) => r.event === 'consolidate');
p('## consolidate');
const vMap = new Map();
for (const r of cons) vMap.set(r.verdict, (vMap.get(r.verdict) ?? 0) + 1);
p('- ' + [...vMap].map(([k, v]) => `${k}=${v}`).join(' '));
p('');

const gen = rows.filter((r) => r.event === 'profile' || r.event === 'classify');
p('## profile/classify');
p(`- 合计 ${gen.length}`);
const gm = new Map();
for (const r of gen) { const k = `${r.event}:${r.llm ?? r.outcome ?? r.ok ?? '?'}`; gm.set(k, (gm.get(k) ?? 0) + 1); }
p('- ' + [...gm].map(([k, v]) => `${k}=${v}`).join(' '));

console.log(out.join('\n'));
