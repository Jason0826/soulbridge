// @tool review-db
// @tool desc 盲审测量：soul.db 全表计数、事实分布、召回/使用读数
// @tool when 审查 soulbridge 机制是否被使用、是否有读数时
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';

const home = process.env.SOULBRIDGE_HOME ?? join(homedir(), '.soulbridge');
const db = new DatabaseSync(join(home, 'soul.db'), { readOnly: true });
const q = (sql, ...args) => db.prepare(sql).all(...args);
const one = (sql, ...args) => db.prepare(sql).get(...args);

const out = [];
const p = (...a) => out.push(a.join(' '));

const now = new Date().toISOString();
p('# soul.db 测量', `取数时刻 ${now}`, `库 ${join(home, 'soul.db')}`, '');

const tables = q("select name from sqlite_master where type='table' order by name").map((r) => r.name);
p('## 表计数');
for (const t of tables) {
  if (t.startsWith('sqlite_')) continue;
  p(`- ${t}: ${one(`select count(*) c from ${t}`).c}`);
}
p('');

const pct = (arr, q) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

p('## facts');
p(`- 总数 ${one('select count(*) c from facts').c}`);
for (const r of q('select status, count(*) c from facts group by status order by c desc')) p(`  - status=${r.status}: ${r.c}`);
for (const r of q('select role, count(*) c from facts group by role order by c desc')) p(`  - role=${r.role}: ${r.c}`);
for (const r of q('select type_name, count(*) c from facts group by type_name order by c desc limit 15')) p(`  - type=${r.type_name}: ${r.c}`);
for (const r of q('select source, count(*) c from facts group by source order by c desc')) p(`  - source=${r.source}: ${r.c}`);
for (const r of q('select holder, count(*) c from facts group by holder order by c desc')) p(`  - holder=${r.holder}: ${r.c}`);
const lens = q("select length(statement) n from facts").map((r) => r.n);
p(`- statement 长度 n=${lens.length} p50=${pct(lens, 0.5)} p95=${pct(lens, 0.95)} max=${Math.max(...lens)} sum=${lens.reduce((a, b) => a + b, 0)}`);
const rec = one('select count(*) c, sum(recall_count) s, sum(case when recall_count=0 then 1 else 0 end) z from facts');
p(`- recall_count: 合计 ${rec.s}, 从未被召回 ${rec.z}/${rec.c}`);
p(`- 有 valid_from 的 ${one('select count(*) c from facts where valid_from is not null').c} / valid_to ${one('select count(*) c from facts where valid_to is not null').c} / superseded_by ${one('select count(*) c from facts where superseded_by is not null').c}`);
p(`- active 且 superseded_by 非空 ${one("select count(*) c from facts where status='active' and superseded_by is not null").c}`);
p('');

p('## fact_slots');
p(`- 行数 ${one('select count(*) c from fact_slots').c}，有槽位的事实 ${one('select count(distinct fact_id) c from fact_slots').c}`);
for (const r of q('select slot, count(*) c from fact_slots group by slot order by c desc limit 20')) p(`  - ${r.slot}: ${r.c}`);
p('');

p('## 关系/线索/缺口');
for (const r of q('select type, count(*) c from entities group by type order by c desc')) p(`- entity ${r.type}: ${r.c}`);
for (const r of q('select status, count(*) c from threads group by status order by c desc')) p(`- thread ${r.status}: ${r.c}`);
for (const r of q('select status, count(*) c from gaps group by status order by c desc')) p(`- gap ${r.status}: ${r.c}`);
p('');

p('## 轮次');
p(`- turns ${one('select count(*) c from turns').c} / steps ${one('select count(*) c from steps').c} / turn_pairs ${one('select count(*) c from turn_pairs').c}`);
const sessions = one('select count(distinct session_id) c from turns').c;
p(`- sessions ${sessions}`);
const tr = one('select min(started_at) a, max(started_at) b from turns');
p(`- 时间范围 ${new Date(tr.a).toISOString()} → ${new Date(tr.b).toISOString()}`);
for (const r of q("select substr(datetime(started_at/1000,'unixepoch','+8 hours'),1,10) d, count(*) c from turns group by d order by d desc limit 10")) p(`  - ${r.d}: ${r.c}`);
p('');

p('## 情绪/纠正/记忆旧表');
const aff = one('select count(*) c, sum(case when confidence>=0.6 then 1 else 0 end) hi, sum(case when confidence=0 then 1 else 0 end) zero from affect_samples');
p(`- affect_samples ${aff.c}，confidence>=0.6 ${aff.hi}，=0 ${aff.zero}`);
for (const r of q('select dominant, count(*) c from affect_samples group by dominant order by c desc limit 10')) p(`  - dominant=${r.dominant}: ${r.c}`);
for (const r of q('select rule, count(*) c from corrections group by rule order by c desc limit 10')) p(`  - correction ${r.rule}: ${r.c}`);
p(`- memories ${one('select count(*) c from memories').c}`);
const em = one('select * from emotions');
p(`- emotions ${JSON.stringify(em)}`);
p('');

p('## 画像/规则（role=judgment|lesson 与 type=倾向）');
p(`- judgment ${one("select count(*) c from facts where role='judgment'").c}, lesson ${one("select count(*) c from facts where role='lesson'").c}, rule ${one("select count(*) c from facts where role='rule'").c}, observation ${one("select count(*) c from facts where role='observation'").c}`);
for (const r of q("select status, count(*) c from facts where role='rule' group by status")) p(`  - rule ${r.status}: ${r.c}`);
p('');

console.log(out.join('\n'));
