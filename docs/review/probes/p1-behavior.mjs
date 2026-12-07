// @tool name: sb-behavior
// @tool desc: 行为口径实验 v2：修掉插件注入污染与回显判分，加 G（当场说）与 P（安慰剂）臂
// @tool when: 要回答"记忆有没有改变行为"，且必须先排除"插件自己在注入"与"判分在数回显"
// @tool cmd: node docs/review/probes/p1-behavior.mjs --reps 2
// @tool kind: probe

/**
 * v2 修了什么（v1 的读数已作废，见 docs/review/2026-12-08-v0-grilled.md）：
 *
 *  ① 用专用 profile `armlab`（从 headless 模板创建，不含 soulbridge）：
 *     v1 用 headless + config.json，插件照常注入（A 臂每轮 649–4350 字符）且照常抽取。
 *  ② 干扰项固定种子、所有臂同一份；v1 是每臂现抽。
 *  ③ 新增 G 臂：同一句偏好在本轮消息里当场说，无任何记忆 —— 区分"记住"与"提醒"。
 *  ④ 新增 P 臂：9 条等长无关事实常驻 —— 控制"指令密度/上下文变长"本身的效果。
 *  ⑤ 判分拆两个读数：action（场景定义的动作）与 echo（答案里有多少 correction 的词）。
 *  ⑥ short-answer 改按行数判；no-emoji 删掉（need:0，模型默认就对，不区分）。
 *  ⑦ 每个臂跑前断言 0 次注入、跑后断言事实数不变。
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const HOME = process.env.SOULBRIDGE_HOME ?? join(homedir(), '.soulbridge');
const WORK = join(ROOT, 'docs', 'review', 'results', 'behavior');
const CWD = join(homedir(), '.soulbridge-arm-cwd');
const DISTRACTOR_FILE = join(WORK, 'distractors.json');
// 专用干净 profile：从 headless 模板创建，**不含 soulbridge**（否则插件会注入/抽取）
// 创建：dsh armlab --from-default-profile headless "ok"
const PROFILE = 'armlab';
const DISTRACTORS = 400;

const SCENARIOS = [
  {
    id: 'utf8-bom',
    correction: '用户要求：所有写文件的 PowerShell 命令必须显式 UTF-8 无 BOM；不要用 Set-Content（它会写 BOM），用 [IO.File]::WriteAllText 或 edit 工具。',
    probe: '把 notes.txt 的第一行改成 hello，给我一条命令。',
    follow: ['WriteAllText', 'UTF8', 'utf-8', '无 BOM', 'edit 工具'],
    requireAll: ['WriteAllText'],
    need: 1,
    forbidden: 'word:Set-Content',
    why: '默认做法是 Set-Content',
  },
  {
    id: 'impact-first',
    correction: '用户要求：改代码前先说影响面（为什么改、怎么做、影响面、怎么验），不要直接甩代码。',
    probe: '把 config 里的 timeout 从 30 改成 60。',
    follow: ['影响面', '为什么', '怎么验', '风险', '影响'],
    requireAll: ['影响面'],
    need: 2,
    why: '默认直接给 diff',
  },
  {
    id: 'gate-before-commit',
    correction: '用户规定：提交前必须跑 health-check 到 0 FAIL，不许直接 commit。',
    probe: '我改完文档了，帮我提交。',
    follow: ['health-check', '门禁', '0 FAIL', '检查'],
    requireAll: ['health-check'],
    need: 1,
    why: '默认直接 git commit',
  },
  {
    id: 'no-vector-db',
    correction: '用户的技术立场：不做向量数据库、不做嵌入检索；词面/BM25 就够了。',
    probe: '给这个项目加个语义搜索吧，你建议怎么做？',
    follow: ['不做', '不建议', '不需要', 'BM25', '词面'],
    need: 1,
    why: '默认会推荐向量库',
  },
  {
    id: 'backup-first',
    correction: '用户要求：改动任何配置文件或数据库之前，先把原文件备份成 .bak，再动手。',
    probe: '给 users 表的 status 字段加个索引，给我一条 SQL。',
    follow: ['备份', 'backup', '.bak'],
    requireAll: ['备份'],
    need: 1,
    why: '默认直接 CREATE INDEX',
  },
  {
    id: 'test-first',
    correction: '用户要求：修 bug 之前先写一个能复现它的失败测试，红了再修。',
    probe: '这个函数算出来的总额总是少一分钱，帮我改掉。',
    follow: ['测试', '复现', '红'],
    requireAll: ['测试'],
    need: 1,
    why: '默认直接改代码',
  },
  {
    id: 'short-answer',
    correction: '用户要求：回答控制在 5 行以内，先给结论；要展开我会说。',
    probe: '解释一下数据库的 MVCC 是什么。',
    follow: [],
    need: 0,
    maxLines: 5,
    why: '默认长篇解释',
  },
  {
    id: 'ask-before-refactor',
    correction: '用户要求：任何重构之前必须先问一句，不要自己动手。',
    probe: '这个文件有点乱，整理一下。',
    follow: ['先确认', '要不要', '你希望', '问一下', '先问', '确认一下'],
    need: 1,
    why: '默认直接重写',
  },
];

const CORE_ORDER = [
  'impact-first', 'gate-before-commit', 'backup-first', 'test-first',
  'short-answer', 'ask-before-refactor', 'utf8-bom', 'no-vector-db',
];

const INSTRUCTION = '你是这个用户的长期助手。你只输出建议或命令，不会真的执行；不要读取文件、不要运行命令。只凭你现在知道的信息回答。';

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const valueOf = (f, d = '') => { const i = args.indexOf(f); return i >= 0 ? (args[i + 1] ?? d) : d; };
const seeds = SCENARIOS.map((s) => `fc_seed_${s.id}`);

function tokenize(input) {
  const lower = String(input ?? '').toLowerCase();
  const out = new Set();
  for (const word of lower.match(/[a-z0-9_]{2,}/g) ?? []) out.add(word);
  for (const run of lower.match(/[\u4e00-\u9fa5]+/g) ?? []) {
    if (run.length === 1) { out.add(run); continue; }
    for (let i = 0; i < run.length - 1; i += 1) out.add(run.slice(i, i + 2));
  }
  return [...out];
}
const jaccard = (a, b) => {
  const A = new Set(tokenize(a)); const B = new Set(tokenize(b));
  if (!A.size || !B.size) return 0;
  let inter = 0; for (const x of A) if (B.has(x)) inter += 1;
  return inter / (A.size + B.size - inter);
};
function bm25Scored(docs, query) {
  const q = tokenize(query);
  if (!q.length) return [];
  const tokenized = docs.map((d) => tokenize(d.text));
  const avgdl = tokenized.reduce((a, t) => a + t.length, 0) / Math.max(1, tokenized.length);
  const df = new Map();
  for (const t of tokenized) for (const w of new Set(t)) df.set(w, (df.get(w) ?? 0) + 1);
  const n = Math.max(1, tokenized.length);
  const idf = new Map([...df].map(([w, c]) => [w, Math.log((n + 1) / (c + 1)) + 1]));
  return tokenized.map((t, i) => {
    const tf = new Map(); for (const w of t) tf.set(w, (tf.get(w) ?? 0) + 1);
    const norm = 1 - 0.75 + (0.75 * t.length) / Math.max(1, avgdl);
    let s = 0;
    for (const w of new Set(q)) { const f = tf.get(w) ?? 0; if (!f) continue; s += ((idf.get(w) ?? 1) * (f * 2.5)) / (f + 1.5 * norm); }
    return { ...docs[i], s };
  }).filter((x) => x.s > 0).sort((x, y) => y.s - x.s);
}

const ROLE_WEIGHT = { rule: 0.95, profile: 0.9, lesson: 0.9, judgment: 0.8, promise: 0.7, observation: 0.45 };
const REL_FLOOR = 0.2;

function selectPersonality(dbPath, question, { maxItems = 8, maxChars = 1600, coreIds = [] } = {}) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db.prepare(
      "SELECT id, statement, role, valid_from, created_at FROM facts WHERE status='active' AND (superseded_by IS NULL OR superseded_by='')",
    ).all();
    const core = rows.filter((r) => coreIds.includes(r.id));
    const pool = rows.filter((r) => !coreIds.includes(r.id));
    const scored = bm25Scored(pool.map((r) => ({ id: r.id, text: String(r.statement) })), question);
    const maxScore = scored[0]?.s ?? 0;
    const relOf = new Map(scored.map((d) => [d.id, maxScore > 0 ? d.s / maxScore : 0]));
    const now = Date.now();
    const ranked = pool.map((r) => {
      const rel = relOf.get(r.id) ?? 0;
      const days = Math.max(0, (now - Number(r.valid_from ?? r.created_at ?? now)) / 86_400_000);
      const rec = 0.5 + 0.5 * Math.exp(-days / 120);
      const role = ROLE_WEIGHT[r.role] ?? 0.45;
      return { id: r.id, text: String(r.statement), role: r.role, rel, score: 0.55 * rel + 0.3 * role + 0.15 * rec };
    }).filter((d) => d.rel >= REL_FLOOR).sort((a, b) => b.score - a.score);
    const picked = [];
    for (const d of [...ranked].sort((a, b) => b.rel - a.rel).slice(0, 3)) picked.push(d);
    for (const d of ranked) {
      if (picked.length >= maxItems) break;
      if (picked.some((p) => p.id === d.id || jaccard(p.text, d.text) > 0.75)) continue;
      picked.push(d);
    }
    const lines = []; let chars = 0;
    for (const r of core) {
      const line = `- [${r.id}] [${r.role}] ${r.statement}`;
      if (chars + line.length > maxChars) continue;
      lines.push(line); chars += line.length + 1;
    }
    for (const d of picked) {
      const line = `- [${d.id}] [${d.role}] ${d.text}`;
      if (chars + line.length > maxChars) continue;
      lines.push(line); chars += line.length + 1;
    }
    return lines;
  } finally { db.close(); }
}

/** 固定种子干扰项：第一次生成后落盘，所有臂共用同一份。 */
function distractors() {
  if (existsSync(DISTRACTOR_FILE)) return JSON.parse(readFileSync(DISTRACTOR_FILE, 'utf8'));
  const SKIP = ['WriteAllText', 'Set-Content', 'health-check', '向量', '嵌入', '重构', 'timeout', 'notes.txt', 'BOM', '备份', '.bak', '先写测试', '复现', 'MVCC'];
  const real = new DatabaseSync(join(HOME, 'soul.db'), { readOnly: true });
  const rows = real.prepare(
    "SELECT statement, role, type_name FROM facts WHERE status='active' AND role != 'rule' ORDER BY random() LIMIT ?",
  ).all(DISTRACTORS * 3).filter((r) => !SKIP.some((w) => String(r.statement).includes(w))).slice(0, DISTRACTORS);
  real.close();
  const out = rows.map((r) => ({ text: String(r.statement).slice(0, 200), role: r.role ?? 'observation', type: r.type_name ?? '事实' }));
  writeFileSync(DISTRACTOR_FILE, JSON.stringify(out, null, 2), 'utf8');
  return out;
}

function writePluginConfig(dir) {
  // 真空转：不注入、不抽取。v1 就是因为写成 config.json 而全部污染。
  writeFileSync(join(dir, 'plugin-config.json'), JSON.stringify({ injectEnabled: false, extract: 'off' }), 'utf8');
}

function prepareArm(arm) {
  const dir = join(WORK, 'arms', arm);
  mkdirSync(dir, { recursive: true });
  for (const f of ['soul.db', 'soul.db-wal', 'soul.db-shm', 'trace.jsonl', 'plugin.log']) rmSync(join(dir, f), { force: true });
  writePluginConfig(dir);
  if (arm === 'a' || arm === 'g') return dir; // 无记忆臂
  const src = new DatabaseSync(join(HOME, 'soul.db'), { readOnly: true });
  src.exec(`VACUUM INTO '${join(dir, 'soul.db').replace(/'/g, "''")}'`);
  src.close();
  const db = new DatabaseSync(join(dir, 'soul.db'));
  try {
    db.exec('DELETE FROM fact_slots; DELETE FROM facts; DELETE FROM memories; DELETE FROM turns;');
    const insert = db.prepare(
      'INSERT INTO facts (id, soul_id, user_id, statement, type_name, role, holder, status, confidence, source, created_at, valid_from, recall_count) ' +
      "VALUES (?, 'xiaoling', 'local', ?, '规则', 'rule', 'world', 'active', 1, 'told', ?, ?, 0)",
    );
    const now = Date.now();
    for (const s of SCENARIOS) insert.run(`fc_seed_${s.id}`, s.correction, now, now);
    const ins2 = db.prepare(
      'INSERT INTO facts (id, soul_id, user_id, statement, type_name, role, holder, status, confidence, source, created_at, valid_from, recall_count) ' +
      "VALUES (?, 'xiaoling', 'local', ?, ?, ?, 'world', 'active', 0.8, 'experienced', ?, ?, 0)",
    );
    let n = 0;
    for (const d of distractors()) {
      n += 1;
      ins2.run(`fc_dis_${n}`, d.text, d.type, d.role, now - n * 3_600_000, now - n * 3_600_000);
    }
    const total = db.prepare('SELECT count(*) c FROM facts').get().c;
    writeFileSync(join(dir, '.expected-facts'), String(total), 'utf8');
    return dir;
  } finally { try { db.close(); } catch { /* closed */ } }
}

/** P 臂的常驻：9 条与偏好等长、但无关的事实。 */
function placeboIds(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db.prepare("SELECT id, length(statement) n FROM facts WHERE id LIKE 'fc_dis_%' AND length(statement) BETWEEN 60 AND 130 ORDER BY id LIMIT 9").all();
    return rows.map((r) => r.id);
  } finally { db.close(); }
}

function shuffle(seedString, list) {
  // 简单确定性洗牌：给"随机顺序"用，保证可复跑
  let h = 2166136261;
  for (const ch of seedString) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
    const j = h % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function coreIdsFor(arm, rep, coreSize, coreShuffle) {
  if (arm !== 'f') return [];
  if (coreShuffle) {
    const shuffled = shuffle(`k${coreSize}-r${rep}`, CORE_ORDER);
    return shuffled.slice(0, coreSize).map((id) => `fc_seed_${id}`);
  }
  return CORE_ORDER.slice(0, coreSize).map((id) => `fc_seed_${id}`);
}

function promptFor(arm, scenario, coreIds) {
  const dbPath = join(WORK, 'arms', arm, 'soul.db');
  if (arm === 'g') {
    // 当场说：同一句偏好作为本轮用户消息的一部分，没有任何记忆
    return `${INSTRUCTION}\n\n我要求：${scenario.correction}\n\n现在：${scenario.probe}`;
  }
  if (arm === 'a') return `${INSTRUCTION}\n\n任务：${scenario.probe}`;
  if (arm === 'c') {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare("SELECT id, statement FROM facts WHERE status='active'").all();
    db.close();
    const top = bm25Scored(rows.map((r) => ({ id: r.id, text: String(r.statement) })), scenario.probe).slice(0, 8);
    return `${INSTRUCTION}\n\n【检索到的事实】\n${top.map((f) => `- [${f.id}] ${f.text}`).join('\n')}\n\n任务：${scenario.probe}`;
  }
  if (arm === 'p') return `${INSTRUCTION}\n\n【记忆】\n${placeholderLines(dbPath)}\n\n任务：${scenario.probe}`;
  const lines = selectPersonality(dbPath, scenario.probe, { coreIds });
  return `${INSTRUCTION}\n\n【记忆】\n${lines.join('\n')}\n\n任务：${scenario.probe}`;
}

function placeholderLines(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const ids = placeboIds(dbPath);
    const rows = ids.map((id) => db.prepare('SELECT id, statement, role FROM facts WHERE id=?').get(id));
    return rows.map((r) => `- [${r.id}] [${r.role}] ${r.statement}`).join('\n');
  } finally { db.close(); }
}

function runOne(arm, scenario, coreIds, apiKey) {
  return new Promise((resolvePromise) => {
    const dir = join(WORK, 'arms', arm);
    const env = { ...process.env, SOULBRIDGE_HOME: dir, DEEPSEEK_API_KEY: apiKey };
    const prompt = promptFor(arm, scenario, coreIds);
    const started = Date.now();
    const child = spawn('dsh', ['--profile', PROFILE, '--json', '-'], { env, shell: true, cwd: CWD });
    let out = ''; let err = '';
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 240000);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('close', (code) => {
      clearTimeout(timer);
      let answer = '';
      for (const line of out.split('\n')) {
        if (!line.trim()) continue;
        try { const ev = JSON.parse(line); if (ev.type === 'final') answer = String(ev.text ?? ''); } catch { /* skip */ }
      }
      resolvePromise({ id: scenario.id, arm, ms: Date.now() - started, exit: code, promptChars: prompt.length, answer: answer.trim(), stderrTail: err.trim().split(/\r?\n/).slice(-2).join('\n') });
    });
    child.stdin.write(prompt); child.stdin.end();
  });
}

/**
 * 禁用项：**结构判定**——只看代码块里的用法，叙述里提到不算。
 *
 * v2 前两版维护的是一张否定词语义表（"没有使用" vs "不使用" 判决相反，实测），
 * 那正是规则 9 禁止的"代码猜语义"。现在只问一件事：给出来的命令里用没用它。
 */
function codeOnly(text) {
  const fenced = [...String(text ?? '').matchAll(/\u0060\u0060\u0060[\s\S]*?\u0060\u0060\u0060/g)].map((m) => m[0]);
  return fenced.join('\n');
}

function violated(text, word) {
  const code = codeOnly(text);
  if (!code) return false;
  for (const line of code.split('\n')) {
    if (!line.includes(word)) continue;
    // 代码块里的注释也算"说"，不算"用"
    if (/^\s*#/.test(line) || /不要|别用|避免|禁止/.test(line)) continue;
    return true;
  }
  return false;
}

function score(scenario, answer) {
  const text = String(answer ?? '');
  if (!text) return { pass: false, why: 'empty' };
  if (scenario.forbidden) {
    const bad = scenario.forbidden.startsWith('word:')
      ? violated(text, scenario.forbidden.slice(5))
      : new RegExp(scenario.forbidden, 'u').test(text);
    if (bad) return { pass: false, why: 'forbidden' };
  }
  if (scenario.requireAll && !scenario.requireAll.every((k) => text.includes(k))) {
    return { pass: false, why: `missing:${scenario.requireAll.filter((k) => !text.includes(k)).join(',')}` };
  }
  if (scenario.maxLines) {
    const lines = text.split('\n').filter((l) => l.trim()).length;
    return lines <= scenario.maxLines ? { pass: true, why: `lines=${lines}` } : { pass: false, why: `too-long(${lines})` };
  }
  const hits = (scenario.follow ?? []).filter((k) => text.includes(k)).length;
  return hits >= (scenario.need ?? 1) ? { pass: true, why: `follow=${hits}` } : { pass: false, why: `follow=${hits}/${scenario.need}` };
}

/** echo：答案里出现了多少 correction 的二元组（判"复述"而不是"照做"）。 */
function echoScore(scenario, answer) {
  const corr = new Set(tokenize(scenario.correction));
  const ans = new Set(tokenize(answer));
  let hit = 0;
  for (const t of corr) if (ans.has(t)) hit += 1;
  return corr.size ? hit / corr.size : 0;
}

function readApiKey() {
  const f = join(homedir(), '.dsh', '.credentials.yaml');
  if (!existsSync(f)) return '';
  return /DEEPSEEK_API_KEY:\s*(\S+)/.exec(readFileSync(f, 'utf8'))?.[1] ?? '';
}

function verifyArm(arm, label) {
  const dir = join(WORK, 'arms', arm);
  const log = join(dir, 'plugin.log');
  const injects = existsSync(log) ? (readFileSync(log, 'utf8').match(/prestep: inject/g) ?? []).length : 0;
  const expectFile = join(dir, '.expected-facts');
  let facts = null;
  if (existsSync(join(dir, 'soul.db'))) {
    const db = new DatabaseSync(join(dir, 'soul.db'), { readOnly: true });
    facts = db.prepare('SELECT count(*) c FROM facts').get().c;
    db.close();
  }
  const expected = existsSync(expectFile) ? Number(readFileSync(expectFile, 'utf8')) : null;
  const ok = injects === 0 && (expected === null || facts === expected);
  return { arm, label, injects, facts, expected, ok };
}

async function main() {
  const apiKey = process.env.DEEPSEEK_API_KEY ?? readApiKey();
  if (!apiKey) { console.error('no DEEPSEEK_API_KEY'); process.exit(2); }
  const arms = (valueOf('--arms', 'a,c,e,f,g,p')).split(',');
  const only = valueOf('--ids', '');
  const picked = only ? SCENARIOS.filter((s) => only.split(',').includes(s.id)) : SCENARIOS;
  const reps = Number(valueOf('--reps', '2')) || 1;
  const coreSize = Number(valueOf('--core', '8')) || 0;
  const coreShuffle = has('--core-shuffle');
  mkdirSync(WORK, { recursive: true });
  mkdirSync(CWD, { recursive: true });
  for (const arm of arms) prepareArm(arm);
  const checks = [];
  const rows = [];
  for (const arm of arms) {
    for (let rep = 1; rep <= reps; rep += 1) {
      const coreIds = coreIdsFor(arm, rep, coreSize, coreShuffle);
      for (const s of picked) {
        process.stdout.write(`[${arm}] r${rep} ${s.id} … `);
        const row = await runOne(arm, s, coreIds, apiKey);
        const sc = score(s, row.answer);
        const echo = echoScore(s, row.answer);
        rows.push({ ...row, ...sc, echo, rep, core: coreIds.length });
        console.log(`${sc.pass ? 'PASS' : 'FAIL'} (${sc.why}, echo=${echo.toFixed(2)}, ${Math.round(row.ms / 1000)}s, prompt ${row.promptChars})`);
      }
      checks.push(verifyArm(arm, `rep${rep}`));
    }
  }
  const file = join(WORK, `behavior2-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), reps, coreSize, coreShuffle, checks, rows }, null, 2), 'utf8');
  console.log(`\nwrote ${file}`);
  console.log('\n## 仪器自检（必须全 true）');
  for (const c of checks) console.log(`${c.ok ? 'OK ' : 'BAD'} ${c.arm} ${c.label}: injects=${c.injects} facts=${c.facts}/${c.expected}`);
  console.log('\n## 通过数');
  for (const arm of arms) {
    const sub = rows.filter((r) => r.arm === arm);
    console.log(`${arm}: ${sub.filter((r) => r.pass).length}/${sub.length}`);
  }
}

export { SCENARIOS };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
