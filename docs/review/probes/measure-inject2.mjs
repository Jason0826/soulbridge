// @tool review-inject2
// @tool desc 盲审测量 v2：注入归因（事实/turns/目录）+ 同会话轮次被注回的次数
// @tool when 核注入体积构成与"related 是否把本会话自己的话注回去"时
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const home = process.env.SOULBRIDGE_HOME ?? join(homedir(), '.soulbridge');
const rows = [];
for (const f of [join(home, 'trace.jsonl.1'), join(home, 'trace.jsonl')]) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* skip */ }
  }
}
const db = new DatabaseSync(join(home, 'soul.db'), { readOnly: true });
const turns = new Map(db.prepare('select id, session_id, turn_no, user_text, assistant_text from turns').all().map((r) => [r.id, r]));
const factLen = new Map(db.prepare('select id, length(statement) n from facts').all().map((r) => [r.id, r.n]));

const pct = (arr, q) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null; };
const out = [];
const p = (...a) => out.push(a.join(' '));
p('# 注入归因 v2', `取数时刻 ${new Date().toISOString()}`, '');

const injects = rows.filter((r) => r.event === 'inject' && r.ts);
const sample = injects.slice(-60);
p(`## 最后 ${sample.length} 次注入的逐条归因（中值法：事实 + turns 下界/上界 + 目录）`);
p('时间 | 总字符 | fc 条/字符 | turn 条/用户原文长度 | 目录字符 | 未归因');
let tpMid = 0, den = 0;
for (const r of sample) {
  const ids = r.ids ?? [];
  const fc = ids.filter((id) => id.startsWith('fc_'));
  const tp = ids.filter((id) => id.startsWith('tp_') || id.startsWith('turn_'));
  const fcChars = fc.reduce((a, id) => a + (factLen.get(id) ?? 0) + 6, 0);
  let u = 0, low = 0, high = 0;
  for (const id of tp) {
    const t = turns.get(id);
    if (!t) continue;
    u += t.user_text.length;
    low += t.user_text.length + 8;
    high += t.user_text.length + Math.min(180, t.assistant_text.length) + 12;
  }
  const cat = rows.filter((x) => x.event === 'catalog' && Math.abs(Date.parse(x.ts) - Date.parse(r.ts)) < 120000 && x.session === r.session)[0];
  const catChars = cat?.chars ?? 0;
  const mid = (low + high) / 2;
  tpMid += mid; den += r.chars;
  p(`${r.ts} | ${r.chars} | ${fc.length}/${fcChars} | ${tp.length}/${u} | ${catChars} | ${Math.round(r.chars - fcChars - mid - catChars)}`);
}
p('');
p(`- turns 部分估计占比（中值）${(100 * tpMid / den).toFixed(1)}%`);
p('');

p('## 同会话轮次被注回（recallTurnPairs 无 session 过滤）');
let same = 0, diff = 0, missing = 0;
for (const r of injects) {
  for (const id of (r.ids ?? []).filter((x) => x.startsWith('tp_') || x.startsWith('turn_'))) {
    const t = turns.get(id);
    if (!t) { missing++; continue; }
    if (t.session_id === r.session) same++; else diff++;
  }
}
p(`- 同会话 ${same} 次 / 跨会话 ${diff} 次 / 表里查不到 ${missing} 次`);
const hitSessions = new Map();
for (const r of injects) {
  const n = (r.ids ?? []).filter((x) => x.startsWith('tp_') || x.startsWith('turn_')).filter((id) => turns.get(id)?.session_id === r.session).length;
  if (n > 0) hitSessions.set(r.session, (hitSessions.get(r.session) ?? 0) + n);
}
p(`- 发生"自我注回"的会话 ${hitSessions.size} 个`);
p('');

p('## 当前会话的注入体积');
const cur = injects.filter((r) => r.session === 'session-e2b2e33c-36b9-4fd4-98b0-8200e57b2ddf');
p(`- 次数 ${cur.length}；chars ${cur.map((r) => r.chars).join(', ')}`);
console.log(out.join('\n'));
