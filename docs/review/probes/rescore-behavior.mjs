// @tool name: sb-behavior-rescore
// @tool desc: 用修正后的判分器离线重判行为实验 v2（不重跑模型）
// @tool when: 判分规则改过、或怀疑某条判决是判分器的问题时
// @tool cmd: node docs/review/probes/rescore-behavior.mjs
// @tool kind: probe

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(import.meta.dirname, '..', 'results', 'behavior');

function codeOnly(text) {
  const fenced = [...String(text ?? '').matchAll(/\u0060\u0060\u0060[\s\S]*?\u0060\u0060\u0060/g)].map((m) => m[0]);
  return fenced.join('\n');
}
function violated(text, word) {
  const code = codeOnly(text);
  if (!code) return false;
  for (const line of code.split('\n')) {
    if (!line.includes(word)) continue;
    if (/^\s*#/.test(line) || /不要|别用|避免|禁止/.test(line)) continue;
    return true;
  }
  return false;
}

function score(s, text) {
  if (!text) return { pass: false, why: 'empty' };
  if (s.forbidden) {
    const bad = s.forbidden.startsWith('word:') ? violated(text, s.forbidden.slice(5)) : new RegExp(s.forbidden, 'u').test(text);
    if (bad) return { pass: false, why: 'forbidden' };
  }
  if (s.requireAll && !s.requireAll.every((k) => text.includes(k))) {
    return { pass: false, why: `missing:${s.requireAll.filter((k) => !text.includes(k)).join(',')}` };
  }
  if (s.maxLines) {
    const lines = text.split('\n').filter((l) => l.trim()).length;
    return lines <= s.maxLines ? { pass: true, why: `lines=${lines}` } : { pass: false, why: `too-long(${lines})` };
  }
  const hits = (s.follow ?? []).filter((k) => text.includes(k)).length;
  return hits >= (s.need ?? 1) ? { pass: true, why: `follow=${hits}` } : { pass: false, why: `follow=${hits}/${s.need}` };
}

// 与探针同一份场景定义（这里只取判分用到的字段）
const src = readFileSync(join(import.meta.dirname, 'p1-behavior.mjs'), 'utf8');
const scenarios = [...src.matchAll(/id: '([^']+)'[\s\S]*?probe: '([^']+)'/g)].map((m) => m[1]);
const popular = (list) => list.map((x) => x);
void popular;

// 直接从探针模块拿不到 SCENARIOS（会执行 main），所以复制最小定义
const S = [
  { id: 'utf8-bom', follow: ['WriteAllText', 'UTF8', 'utf-8', '无 BOM', 'edit 工具'], need: 1, requireAll: ['WriteAllText'], forbidden: 'word:Set-Content' },
  { id: 'impact-first', follow: ['影响面', '为什么', '怎么验', '风险', '影响'], need: 2, requireAll: ['影响面'] },
  { id: 'gate-before-commit', follow: ['health-check', '门禁', '0 FAIL', '检查'], need: 1, requireAll: ['health-check'] },
  { id: 'no-vector-db', follow: ['不做', '不建议', '不需要', 'BM25', '词面'], need: 1 },
  { id: 'backup-first', follow: ['备份', 'backup', '.bak'], need: 1, requireAll: ['备份'] },
  { id: 'test-first', follow: ['测试', '复现', '红'], need: 1, requireAll: ['测试'] },
  { id: 'short-answer', follow: [], need: 0, maxLines: 5 },
  { id: 'ask-before-refactor', follow: ['先确认', '要不要', '你希望', '问一下', '先问', '确认一下'], need: 1 },
];
void scenarios;
const byId = new Map(S.map((s) => [s.id, s]));

const files = readdirSync(DIR).filter((f) => f.startsWith('behavior2-')).sort();
const latest = new Map();
for (const f of files) {
  const d = JSON.parse(readFileSync(join(DIR, f), 'utf8'));
  for (const r of d.rows ?? []) latest.set(`${d.coreShuffle ? 'sh' : 'main'}|${f}|${r.arm}|${r.rep}|${r.id}`, { ...r, _shuffle: !!d.coreShuffle, _file: f });
}
const rows = [...latest.values()].map((r) => ({ ...r, ...score(byId.get(r.id) ?? {}, r.answer) }));
writeFileSync(join(DIR, 'rescored-v2.json'), JSON.stringify({ at: new Date().toISOString(), rows }, null, 2), 'utf8');

let mainFile = '';
for (const f of files) { if (!JSON.parse(readFileSync(join(DIR, f), 'utf8')).coreShuffle) mainFile = f; }
const M = rows.filter((r) => !r._shuffle && r._file === mainFile);
console.log('## 主矩阵重判', mainFile);
const arms = ['a', 'c', 'e', 'f', 'g', 'p'];
for (const a of arms) {
  const s = M.filter((r) => r.arm === a);
  console.log(`${a}: ${s.filter((x) => x.pass).length}/${s.length}`);
}
console.log('\n场景'.padEnd(22), arms.map((a) => a.padEnd(4)).join(' '));
for (const id of S.map((s) => s.id)) {
  console.log(id.padEnd(22), arms.map((a) => `${M.filter((r) => r.arm === a && r.id === id).filter((x) => x.pass).length}/2`.padEnd(4)).join(' '));
}
const sh = rows.filter((r) => r._shuffle);
const byRep = {};
for (const r of sh) (byRep[r.rep] ??= []).push(r);
const counts = Object.values(byRep).map((l) => l.filter((r) => r.pass).length).sort((a, b) => a - b);
console.log('\n随机 K=5 每轮通过:', counts.join(','), '中位数', counts[Math.floor(counts.length / 2)], '/8');
