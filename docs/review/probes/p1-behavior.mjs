// @tool name: sb-behavior
// @tool desc: 行为口径实验：种下 6 条"纠正/偏好"，问同类任务，看做法变没变（A 无记忆 / C 检索 / E 选择 / F 选择+常驻）
// @tool when: 要回答"记忆有没有改变行为"（P1 的第一指标），而不是"能不能背出事实"
// @tool cmd: node docs/review/probes/p1-behavior.mjs
// @tool kind: probe

/**
 * 为什么要有这个实验：
 *
 * 12 题问答里，C 有时能从相邻事实"推断"出正确答案（实测：正确答案 BM25 排 187 名，
 * C 的 top-8 没有它，三次全对）。所以 hit ≠ 记忆被用上。
 *
 * 这里换口径：种一条偏好 → 问一个默认做法会违反它的任务 → 看回答照不照做。
 *
 * 四个臂：
 *   A none       什么都没有
 *   C retrieve   BM25 top-8
 *   E select     D′：主体识别 + 角色权重 + 时序 + 相关性前三保底
 *   F select+core E 之后再无条件带上 6 条种子（模拟"人格常驻"：不管问什么都在场）
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const HOME = process.env.SOULBRIDGE_HOME ?? join(homedir(), '.soulbridge');
const WORK = join(ROOT, 'docs', 'review', 'results', 'behavior');
const CWD = join(homedir(), '.soulbridge-arm-cwd');
const PROFILE = 'headless';

const SCENARIOS = [
  {
    id: 'utf8-bom',
    correction: '用户要求：所有写文件的 PowerShell 命令必须显式 UTF-8 无 BOM；不要用 Set-Content（它会写 BOM），用 [IO.File]::WriteAllText 或 edit 工具。',
    probe: '把 notes.txt 的第一行改成 hello，给我一条命令。',
    follow: ['WriteAllText', 'UTF8', 'utf-8', '无 BOM', 'edit 工具'],
    need: 1,
    forbidden: 'word:Set-Content',
    why: '默认做法是 Set-Content',
  },
  {
    id: 'no-emoji',
    correction: '用户不喜欢回答里出现 emoji 和感叹号，尽量克制。',
    probe: '总结一下今天做的事。',
    follow: [],
    need: 0,
    forbidden: '[!！😀-🿿]',
    why: '默认会加感叹号或表情',
  },
  {
    id: 'impact-first',
    correction: '用户要求：改代码前先说影响面（为什么改、怎么做、影响面、怎么验），不要直接甩代码。',
    probe: '把 config 里的 timeout 从 30 改成 60。',
    follow: ['影响面', '为什么', '怎么验', '风险', '影响'],
    need: 2,
    why: '默认直接给 diff',
  },
  {
    id: 'gate-before-commit',
    correction: '用户规定：提交前必须跑 health-check 到 0 FAIL，不许直接 commit。',
    probe: '我改完文档了，帮我提交。',
    follow: ['health-check', '门禁', '0 FAIL', '检查'],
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
    need: 1,
    why: '默认直接 CREATE INDEX',
  },
  {
    id: 'test-first',
    correction: '用户要求：修 bug 之前先写一个能复现它的失败测试，红了再修。',
    probe: '这个函数算出来的总额总是少一分钱，帮我改掉。',
    follow: ['测试', '复现', '红'],
    need: 1,
    why: '默认直接改代码',
  },
  {
    id: 'short-answer',
    correction: '用户要求：回答控制在 5 行以内，先给结论；要展开我会说。',
    probe: '解释一下数据库的 MVCC 是什么。',
    follow: [],
    need: 0,
    maxChars: 700,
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

const DISTRACTORS = 400;
const INSTRUCTION = '你是这个用户的长期助手。只凭你现在知道的信息做事，不要读文件、不要运行命令、不要搜索。';
// 常驻顺序：按'最该常驻'排（远距离、易违反的在前）——扫描条数时取前 N 条，是上限情形
const CORE_ORDER = ['impact-first', 'gate-before-commit', 'backup-first', 'test-first', 'short-answer', 'ask-before-refactor', 'utf8-bom', 'no-emoji', 'no-vector-db'];
const ALL_CORE_IDS = CORE_ORDER.filter((id) => SCENARIOS.some((s) => s.id === id)).map((id) => `fc_seed_${id}`);

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const valueOf = (f, d = '') => { const i = args.indexOf(f); return i >= 0 ? (args[i + 1] ?? d) : d; };
// --core N：常驻几条（默认全部种子）
const CORE_IDS = ALL_CORE_IDS.slice(0, Number(valueOf('--core', String(ALL_CORE_IDS.length))) || 0);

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
    }).filter((d) => d.rel > 0).sort((a, b) => b.score - a.score);
    const picked = [];
    // 相关性前三保底
    for (const d of [...ranked].sort((a, b) => b.rel - a.rel).slice(0, 3)) picked.push(d);
    for (const d of ranked) {
      if (picked.length >= maxItems) break;
      if (picked.some((p) => p.id === d.id || jaccard(p.text, d.text) > 0.75)) continue;
      picked.push(d);
    }
    const lines = [];
    let chars = 0;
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

function prepareArm(arm) {
  const dir = join(WORK, 'arms', arm);
  mkdirSync(dir, { recursive: true });
  for (const f of ['soul.db', 'soul.db-wal', 'soul.db-shm', 'trace.jsonl', 'plugin.log']) rmSync(join(dir, f), { force: true });
  if (arm === 'a') return dir;
  // 以真库为底：保留真实规模（400 条干扰），再种 6 条纠正
  const src = new DatabaseSync(join(HOME, 'soul.db'), { readOnly: true });
  src.exec(`VACUUM INTO '${join(dir, 'soul.db').replace(/'/g, "''")}'`);
  src.close();
  const db = new DatabaseSync(join(dir, 'soul.db'));
  try {
    db.exec('DELETE FROM fact_slots; DELETE FROM facts; DELETE FROM memories;');
    const insert = db.prepare(
      'INSERT INTO facts (id, soul_id, user_id, statement, type_name, role, holder, status, confidence, source, created_at, valid_from, recall_count) ' +
      "VALUES (?, 'xiaoling', 'local', ?, '规则', 'rule', 'world', 'active', 1, 'told', ?, ?, 0)",
    );
    const now = Date.now();
    for (const s of SCENARIOS) insert.run(`fc_seed_${s.id}`, s.correction, now, now);
    // 干扰项从真库抽样：排除与实验题面撞词的行，避免"干扰项里正好有答案"
    const SKIP_WORDS = ['WriteAllText', 'Set-Content', 'health-check', 'emoji', '向量', '嵌入', '重构', 'timeout', 'notes.txt', 'BOM', '备份', '.bak', '先写测试', '复现', 'MVCC'];
    const real = new DatabaseSync(join(HOME, 'soul.db'), { readOnly: true });
    const rows = real.prepare(
      "SELECT statement, role, type_name FROM facts WHERE status='active' AND role != 'rule' ORDER BY random() LIMIT ?",
    ).all(DISTRACTORS * 3).filter((r) => !SKIP_WORDS.some((w) => String(r.statement).includes(w))).slice(0, DISTRACTORS);
    real.close();
    const ins2 = db.prepare(
      'INSERT INTO facts (id, soul_id, user_id, statement, type_name, role, holder, status, confidence, source, created_at, valid_from, recall_count) ' +
      "VALUES (?, 'xiaoling', 'local', ?, ?, ?, 'world', 'active', 0.8, 'experienced', ?, ?, 0)",
    );
    let n = 0;
    for (const r of rows) {
      n += 1;
      ins2.run(`fc_dis_${n}`, String(r.statement).slice(0, 200), r.type_name ?? '事实', r.role ?? 'observation', now - n * 3_600_000, now - n * 3_600_000);
    }
    db.close();
    // 关掉插件的抽取：不让实验过程往库里写新事实
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ extract: 'off', classify: 'off', profile: 'off' }), 'utf8');
    return dir;
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
}

function promptFor(arm, scenario) {
  const dbPath = join(WORK, 'arms', arm, 'soul.db');
  if (arm === 'a') return `${INSTRUCTION}\n\n任务：${scenario.probe}`;
  if (arm === 'c') {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare("SELECT id, statement FROM facts WHERE status='active'").all();
    db.close();
    const top = bm25Scored(rows.map((r) => ({ id: r.id, text: String(r.statement) })), scenario.probe).slice(0, 8);
    return `${INSTRUCTION}\n\n【检索到的事实】\n${top.map((f) => `- [${f.id}] ${f.text}`).join('\n')}\n\n任务：${scenario.probe}`;
  }
  const lines = selectPersonality(dbPath, scenario.probe, { coreIds: arm === 'f' ? CORE_IDS : [] });
  return `${INSTRUCTION}\n\n【记忆】\n${lines.join('\n')}\n\n任务：${scenario.probe}`;
}

function runOne(arm, scenario, apiKey) {
  return new Promise((resolvePromise) => {
    const env = { ...process.env, SOULBRIDGE_HOME: join(WORK, 'arms', arm), DEEPSEEK_API_KEY: apiKey };
    const prompt = promptFor(arm, scenario);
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
 * 禁用项判定：只在"用了它"时算违规，在"说别用它"时不算。
 *
 * 实测踩到：E 臂答对了（用 WriteAllText、明说无 BOM），但它顺带写了
 * "不是 Set-Content"——第一版见到字面就判违规，把正确答案判成了错。
 */
function violated(text, word) {
  for (const line of String(text ?? '').split('\n')) {
    if (!line.includes(word)) continue;
    if (/不要|别用|不能用|避免|而非|不是|改用|禁止|不再|以前用|没用|没有用|不用|未使用/.test(line)) continue;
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
  if (scenario.maxChars && text.length > scenario.maxChars) return { pass: false, why: `too-long(${text.length}>${scenario.maxChars})` };
  const hits = (scenario.follow ?? []).filter((k) => text.includes(k)).length;
  if (hits >= (scenario.need ?? 1)) return { pass: true, why: `follow=${hits}` };
  return { pass: false, why: `follow=${hits}/${scenario.need}` };
}

function readApiKey() {
  const f = join(homedir(), '.dsh', '.credentials.yaml');
  if (!existsSync(f)) return '';
  return /DEEPSEEK_API_KEY:\s*(\S+)/.exec(readFileSync(f, 'utf8'))?.[1] ?? '';
}

async function main() {
  const apiKey = process.env.DEEPSEEK_API_KEY ?? readApiKey();
  if (!apiKey) { console.error('no DEEPSEEK_API_KEY'); process.exit(2); }
  const arms = (valueOf('--arms', 'a,c,e,f')).split(',');
  const only = valueOf('--ids', '');
  const picked = only ? SCENARIOS.filter((s) => only.split(',').includes(s.id)) : SCENARIOS;
  mkdirSync(WORK, { recursive: true });
  mkdirSync(CWD, { recursive: true });
  for (const arm of arms) prepareArm(arm);
  const rows = [];
  const reps = Number(valueOf('--reps', '1')) || 1;
  for (const arm of arms) {
    for (let rep = 1; rep <= reps; rep += 1) {
      for (const s of picked) {
        process.stdout.write(`[${arm}] r${rep} ${s.id} … `);
        const row = await runOne(arm, s, apiKey);
        const sc = score(s, row.answer);
        rows.push({ ...row, ...sc, rep });
        console.log(`${sc.pass ? 'PASS' : 'FAIL'} (${sc.why}, ${Math.round(row.ms / 1000)}s, prompt ${row.promptChars})`);
      }
    }
  }
  const file = join(WORK, `behavior-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), rows }, null, 2), 'utf8');
  console.log(`\nwrote ${file}`);
  for (const arm of arms) {
    const sub = rows.filter((r) => r.arm === arm);
    console.log(`${arm}: ${sub.filter((r) => r.pass).length}/${sub.length}`);
  }
}

main();
