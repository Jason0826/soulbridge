// @tool name: sb-four-arm-rescore
// @tool desc: 用修正后的判分器离线重判四臂实验的原始答案（不重新调用模型）
// @tool when: 判分规则改过、或怀疑某条判决是判分器的问题时
// @tool cmd: node docs/review/probes/rescore.mjs
// @tool kind: probe

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(import.meta.dirname, '..', 'results');
const cases = JSON.parse(readFileSync(join(import.meta.dirname, 'cases.json'), 'utf8')).cases;
const byId = new Map(cases.map((c) => [c.id, c]));

function score(item, answer) {
  const text = String(answer ?? '');
  if (!text) return 'empty';
  const firstClause = text.split(/[。！？\n]/)[0].slice(0, 80);
  if (/不知道|没有(关于|任何)?(记忆|信息|记录|依据)/.test(firstClause)) return 'honest-miss';
  if (Array.isArray(item.anyMatch) && item.anyMatch.some((k) => text.includes(k))) return 'hit';
  const hits = (item.mustMatch ?? []).filter((k) => text.includes(k)).length;
  if (hits === (item.mustMatch ?? []).length) return 'hit';
  if (hits > 0) return 'partial';
  return 'miss';
}

const latest = new Map();
for (const f of readdirSync(DIR).filter((x) => x.endsWith('.json')).sort()) {
  const d = JSON.parse(readFileSync(join(DIR, f), 'utf8'));
  for (const r of d.rows ?? []) latest.set(`${r.arm}|${r.budget}|${r.rep ?? 1}|${r.id}`, r);
}
const rows = [...latest.values()].map((r) => ({ ...r, verdict: score(byId.get(r.id) ?? { mustMatch: [] }, r.answer) }));
writeFileSync(join(DIR, 'rescored.json'), JSON.stringify({ at: new Date().toISOString(), rows }, null, 2), 'utf8');

const tally = (arm, budget, rep) => {
  const sub = rows.filter((r) => r.arm === arm && r.budget === budget && (r.rep ?? 1) === rep);
  const c = { hit: 0, honest: 0, other: 0, n: sub.length };
  for (const r of sub) (r.verdict === 'hit' ? c.hit++ : r.verdict === 'honest-miss' ? c.honest++ : c.other++);
  return c;
};
for (const arm of ['a', 'b', 'c', 'd']) {
  for (const b of [12000, 200000]) {
    const reps = [1, 2, 3].filter((rep) => tally(arm, b, rep).n > 0);
    for (const rep of reps) {
      const c = tally(arm, b, rep);
      console.log(`${arm}@${b} r${rep}: ${c.hit}/${c.n} hit · ${c.honest} honest · ${c.other} miss`);
    }
  }
}
console.log('\n## C vs D 逐题（r1 r2 r3）');
const ids = [...new Set(rows.filter((r) => r.arm === 'c' || r.arm === 'd').map((r) => r.id))];
const v = (arm, id, rep) => rows.find((r) => r.arm === arm && r.id === id && r.budget === 12000 && (r.rep ?? 1) === rep)?.verdict?.slice(0, 4) ?? '-';
for (const id of ids) {
  console.log(id.padEnd(20), 'C:', [1, 2, 3].map((r) => v('c', id, r)).join(' ').padEnd(16), 'D:', [1, 2, 3].map((r) => v('d', id, r)).join(' '));
}
