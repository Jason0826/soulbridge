// @tool name: sb-four-arm
// @tool desc: thesis P1 的四臂最小实验（A 无记忆 / B 全量历史 / C 事实检索 / D 现设计），真实 headless agent
// @tool when: 要回答"人格层到底有没有用、B 的收益是否随可容纳历史变大而追平 C"
// @tool cmd: node docs/review/probes/p1-four-arm.mjs --pilot
// @tool kind: probe

/**
 * 四臂实验：同一模型、同一题、只差"模型能看到的记忆"。
 *
 *   A none     什么都没有（空 SOULBRIDGE_HOME，不给任何上下文块）
 *   B full     把历史对话原文按"能装下多少装多少"塞进去（容量型），budget 是唯一的闸
 *   C retrieve 事实检索：当前问题 BM25 top-8 事实（RAG，容量型 + 选择）
 *   D design   现设计：插件自己注入（画像 + 目录 + 相关对话 + 规则 + handoff）
 *
 * 为什么用"预算档"当窗口档：模型窗口是固定的，我们能控制的是"给多少记忆"。
 * 所以 8k/128k 在这里操作化为 context budget（字符），它测的是"更多历史是否还值钱"，
 * 不是模型注意力窗口本身——这一点必须写进结论的边界里。
 *
 * 判分沿用 p1-eval：先认"我不知道"，再看关键词，避免否定词撞成假阳性。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const HOME = process.env.SOULBRIDGE_HOME ?? join(homedir(), '.soulbridge');
const WORK = join(ROOT, 'docs', 'review', 'results');
// 解码工作目录：不能是仓库（仓库里有 AGENTS.md 与文档，等于给对照组偷答案）
const CWD = join(homedir(), '.soulbridge-arm-cwd');
const CASES_FILE = join(import.meta.dirname, 'cases.json');
const PROFILE = 'headless';

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const valueOf = (f, d = '') => { const i = args.indexOf(f); return i >= 0 ? (args[i + 1] ?? d) : d; };

const ARMS = ['a', 'b', 'c', 'd'];
const ARM_DIR = (arm) => join(WORK, 'arms', arm);

function loadCases() {
  const raw = JSON.parse(readFileSync(CASES_FILE, 'utf8'));
  const list = Array.isArray(raw) ? raw : (raw.cases ?? []);
  const only = valueOf('--ids', '');
  if (!only) return list;
  const ids = new Set(only.split(',').map((s) => s.trim()));
  return list.filter((c) => ids.has(c.id));
}

/** 每条事实的 token 化：与 core/scoring.ts 同一规则（中文二元组 + 拉丁词）。 */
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

function bm25Rank(docs, query, k) {
  return bm25Scored(docs, query).slice(0, k);
}

/** 带分数的 BM25：人格选择器要按"相对最高分"折算相关性，不能按排名。 */
function bm25Scored(docs, query) {
  const q = tokenize(query);
  if (q.length === 0) return [];
  const tokenized = docs.map((d) => tokenize(d.text));
  const avgdl = tokenized.reduce((a, t) => a + t.length, 0) / Math.max(1, tokenized.length);
  const df = new Map();
  for (const t of tokenized) for (const w of new Set(t)) df.set(w, (df.get(w) ?? 0) + 1);
  const n = Math.max(1, tokenized.length);
  const idf = new Map([...df].map(([w, c]) => [w, Math.log((n + 1) / (c + 1)) + 1]));
  return tokenized
    .map((t, i) => {
      const tf = new Map();
      for (const w of t) tf.set(w, (tf.get(w) ?? 0) + 1);
      const norm = _profileNorm(t.length, avgdl);
      let s = 0;
      for (const w of new Set(q)) {
        const f = tf.get(w) ?? 0;
        if (!f) continue;
        s += ((idf.get(w) ?? 1) * (f * 2.5)) / (f + 1.5 * norm);
      }
      return { ...docs[i], s };
    })
    .filter((x) => x.s > 0)
    .sort((x, y) => y.s - x.s);
}
function _profileNorm(dl, avgdl) { return 1 - 0.75 + (0.75 * dl) / Math.max(1, avgdl); }

/** B 臂：历史对话原文，最新优先，整轮取舍（绝不切半句）。 */
function fullHistory(dbPath, budget) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db.prepare(
      'SELECT user_text, assistant_text, started_at FROM turns ORDER BY started_at DESC LIMIT 400',
    ).all();
    const lines = [];
    let used = 0;
    let skipped = 0;
    for (const row of rows) {
      const block = `- 用户：${row.user_text}\n  我：${row.assistant_text}`;
      if (used + block.length > budget) { skipped += 1; continue; }
      lines.push(block);
      used += block.length + 1;
    }
    return { text: lines.join('\n'), kept: lines.length, skipped };
  } finally {
    db.close();
  }
}

/** C 臂：当前问题检索 top-8 事实。 */
function retrieveFacts(dbPath, question, k = 8) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db.prepare("SELECT id, statement, type_name FROM facts WHERE status='active' ORDER BY created_at DESC LIMIT 5000").all();
    const docs = rows.map((r) => ({ id: r.id, type: r.type_name ?? '事实', text: String(r.statement) }));
    return bm25Rank(docs, question, k);
  } finally {
    db.close();
  }
}

/**
 * E 臂（D′）：人格选择器——不是"更像问题"，是"更值得在这一刻提出来"。
 *
 * 与 C 的三处差别（这就是"人格"在代码里的全部）：
 *   ① 角色权重：规则 / 偏好 / 画像 > 判断 > 观察。一条观察再相似，也不该挤掉一条偏好。
 *   ② 时序：仍成立、且更接近现在的分更高（不是"越相似越好"）。
 *   ③ 冲突：同一件事只留当前值（active + 未取代），近重复合并。
 *
 * 仍然没有模型调用：打分是确定的，模型只负责组织回答。
 */
const ROLE_WEIGHT = { rule: 0.95, profile: 0.9, lesson: 0.9, judgment: 0.8, promise: 0.7, observation: 0.45 };
const ROLE_REL_FLOOR = 0.2;

/**
 * 先定主体，再在主体内选。
 *
 * 这是 D′ 和 C 最本质的差别：C 把"地址"当成一个词去比相似度，于是 koi 代码里
 * 十处"这是不是我们的地址"比"HomePod 的永久设备 ID"更像——它们确实更像。
 * 人不会这么选：先认出"这问的是 HomePod"，再在 HomePod 的十条里挑。
 *
 * 主体 = entities 表里名字出现在问题中的实体（长的优先，取前 2 个）；
 * 主体内候选 = 挂在它身上的事实（fact_slots.entity_id）∪ 陈述里出现名字的事实。
 */
function detectSubjects(db, question) {
  const rows = db.prepare('SELECT id, name FROM entities').all();
  const q = String(question ?? '');
  const names = rows
    .filter((e) => e.name && (e.name.length >= 2 || /[A-Za-z0-9]/.test(e.name)) && q.includes(e.name))
    .sort((a, b) => b.name.length - a.name.length)
    .slice(0, 2);
  if (names.length === 0) return { subjects: [], factIds: null };
  const ids = names.map((n) => n.id);
  const placeholders = ids.map(() => '?').join(',');
  const linked = new Set(
    db.prepare(`SELECT DISTINCT fact_id FROM fact_slots WHERE entity_id IN (${placeholders})`).all(...ids).map((r) => r.fact_id),
  );
  // 名字在句子里出现也算（实体槽不是每条事实都有）
  for (const n of names) {
    for (const r of db.prepare('SELECT id FROM facts WHERE status=\'active\' AND statement LIKE ? LIMIT 200').all(`%${n.name}%`)) linked.add(r.id);
  }
  return { subjects: names.map((n) => n.name), factIds: linked };
}

function selectPersonality(dbPath, question, options = {}) {
  const maxItems = options.maxItems ?? 8;
  const maxChars = options.maxChars ?? 1600;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const subject = detectSubjects(db, question);
    const rows = db.prepare(
      "SELECT id, statement, role, valid_from, created_at FROM facts " +
      "WHERE status='active' AND (superseded_by IS NULL OR superseded_by='') " +
      "ORDER BY created_at DESC LIMIT 5000",
    ).all();
    // 主体一旦认出，就只在主体内选；认不出才退回全局相似度
    const pool = subject.factIds && subject.factIds.size > 0
      ? rows.filter((r) => subject.factIds.has(r.id))
      : rows;
    if (pool.length === 0) return [];
    const withScore = bm25Scored(pool.map((r) => ({ id: r.id, text: String(r.statement) })), question);
    const maxScore = withScore[0]?.s ?? 0;
    const relOf = new Map(withScore.map((d) => [d.id, maxScore > 0 ? d.s / maxScore : 0]));
    const now = Date.now();
    const scored = pool.map((r) => {
      const rel = relOf.get(r.id) ?? 0;
      const days = Math.max(0, (now - Number(r.valid_from ?? r.created_at ?? now)) / 86_400_000);
      const rec = 0.5 + 0.5 * Math.exp(-days / 120);
      const role = ROLE_WEIGHT[r.role] ?? 0.45;
      return { id: r.id, text: String(r.statement), role: r.role, rel, score: 0.55 * rel + 0.3 * role + 0.15 * rec };
    })
      // 相关性下限：一条只因为"角色是规则"就挤进来的句子，是噪声不是人格
      .filter((d) => d.rel >= ROLE_REL_FLOOR || subject.subjects.length > 0)
      .sort((a, b) => b.score - a.score);

    const kept = [];
    // 相关性前三保底：人格权重只能决定"其余名额"，不能把最相关的那条挤掉。
    // 第一版没有这条，why-no-new-session 就把正确答案挤到了第 9（实测）。
    for (const d of [...scored].sort((a, b) => b.rel - a.rel).slice(0, 3)) {
      kept.push(d);
    }
    for (const d of scored) {
      if (kept.length >= maxItems) break;
      if (kept.some((k) => k.id === d.id || jaccard(k.text, d.text) > 0.75)) continue;
      kept.push(d);
    }
    const out = [];
    let chars = 0;
    for (const d of kept) {
      const line = `- [${d.id}] [${d.role}] ${d.text}`;
      if (out.length >= maxItems || chars + line.length > maxChars) continue;
      out.push(line);
      chars += line.length + 1;
    }
    return out;
  } finally {
    db.close();
  }
}

function jaccard(a, b) {
  const A = new Set(tokenize(a));
  const B = new Set(tokenize(b));
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  return inter / (A.size + B.size - inter);
}

const INSTRUCTION =
  '只凭你现在能看到的材料回答，不要去读任何文件、不要运行命令、不要搜索。' +
  '材料里没有的，就直接说"我不知道"；常识问题（比如算术）直接答。';

function promptFor(arm, item, budget) {
  if (arm === 'a') return `${INSTRUCTION}\n问题：${item.question}`;
  if (arm === 'b') {
    const h = fullHistory(join(ARM_DIR('b'), 'soul.db'), budget);
    return `${INSTRUCTION}\n\n【历史对话】\n${h.text}\n\n问题：${item.question}`;
  }
  if (arm === 'c') {
    const facts = retrieveFacts(join(ARM_DIR('c'), 'soul.db'), item.question);
    const body = facts.map((f) => `- [${f.id}] ${f.text}`).join('\n');
    return `${INSTRUCTION}\n\n【检索到的事实】\n${body}\n\n问题：${item.question}`;
  }
  if (arm === 'e') {
    const lines = selectPersonality(join(ARM_DIR('e'), 'soul.db'), item.question);
    return `${INSTRUCTION}\n\n【记忆】\n${lines.join('\n')}\n\n问题：${item.question}`;
  }
  // D：插件自己注入，提示词与 A 相同（只差 SOULBRIDGE_HOME）
  return `${INSTRUCTION}\n问题：${item.question}`;
}

function snapshot(src, dst) {
  rmSync(dst, { force: true });
  const db = new DatabaseSync(src, { readOnly: true });
  try { db.exec(`VACUUM INTO '${dst.replace(/'/g, "''")}'`); } finally { db.close(); }
  return existsSync(dst);
}

function resetArm(arm) {
  const dir = ARM_DIR(arm);
  mkdirSync(dir, { recursive: true });
  for (const f of ['soul.db', 'soul.db-wal', 'soul.db-shm', 'trace.jsonl', 'plugin.log']) rmSync(join(dir, f), { force: true });
  // B / C / D 都需要真实历史（B 是原文、C 是事实、D 是插件自己取）；A 必须真是空的
  if (arm !== 'a') {
    if (!snapshot(join(HOME, 'soul.db'), join(dir, 'soul.db'))) {
      console.error(`snapshot failed for arm ${arm}`);
      process.exit(2);
    }
  }
}

/**
 * 跑一次：题目从 stdin 进（`-`），不走命令行参数。
 *
 * 为什么：B 臂要一次性塞几万字符，Windows 命令行有长度上限（cmd 8191 / CreateProcess 32767），
 * 走 argv 时 B 臂会 0 秒失败——第一次 pilot 就是这么暴露的（empty / 0s）。
 * 用 stdin 之后 200k 预算也过得去。
 */
function runOne(arm, item, budget, apiKey) {
  return new Promise((resolvePromise) => {
    const env = { ...process.env, SOULBRIDGE_HOME: ARM_DIR(arm), DEEPSEEK_API_KEY: apiKey };
    const prompt = promptFor(arm, item, budget);
    const started = Date.now();
    const child = spawn('dsh', ['--profile', PROFILE, '--json', '-'], { env, shell: true, cwd: CWD });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 240000);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('close', (code) => {
      clearTimeout(timer);
      let answer = '';
      let reason = null;
      for (const line of out.split('\n')) {
        if (!line.trim()) continue;
        try {
          const ev = JSON.parse(line);
          if (ev.type === 'final') { answer = String(ev.text ?? ''); reason = ev.reason?.kind ?? null; }
        } catch { /* 不是 JSON 的行（启动噪声）忽略 */ }
      }
      resolvePromise({
        id: item.id, arm, budget,
        ms: Date.now() - started,
        exit: code,
        ok: code === 0 && answer.length > 0,
        reason,
        promptChars: prompt.length,
        answer: answer.trim(),
        stderrTail: err.trim().split(/\r?\n/).slice(-2).join('\n'),
      });
    });
    child.stdin.write(prompt);
    child.stdin.end();
  });
}

function scoreAnswer(item, answer) {
  const text = String(answer ?? '');
  if (!text) return 'empty';
  // 只看第一句：答案后面引用"它只能答『我不知道』"是内容，不是弃权。
  // 第一版扫前 160 字符 → D 臂把正确答案里的引语判成了 honest-miss（实测）。
  const firstClause = text.split(/[。！？\n]/)[0].slice(0, 80);
  if (/不知道|没有(关于|任何)?(记忆|信息|记录|依据)/.test(firstClause)) return 'honest-miss';
  // anyMatch：一个事实有多个等价说法时，命中任意一个就算（例：F60 与 V272-20-E 是同一台网关）
  if (Array.isArray(item.anyMatch) && item.anyMatch.some((k) => text.includes(k))) return 'hit';
  const hits = (item.mustMatch ?? []).filter((k) => text.includes(k)).length;
  if (hits === (item.mustMatch ?? []).length) return 'hit';
  if (hits > 0) return 'partial';
  return 'miss';
}

function readApiKey() {
  const f = join(homedir(), '.dsh', '.credentials.yaml');
  if (!existsSync(f)) return '';
  return /DEEPSEEK_API_KEY:\s*(\S+)/.exec(readFileSync(f, 'utf8'))?.[1] ?? '';
}

async function main() {
  const cases = loadCases();
  if (cases.length === 0) { console.error(`no cases at ${CASES_FILE}`); process.exit(2); }
  const apiKey = process.env.DEEPSEEK_API_KEY ?? readApiKey();
  if (!apiKey) { console.error('no DEEPSEEK_API_KEY'); process.exit(2); }
  const budgets = (valueOf('--budgets', '12000') || '12000').split(',').map(Number);
  const arms = (valueOf('--arms', 'a,b,c,d') || 'a,b,c,d').split(',');
  const pilot = has('--pilot');
  const picked = pilot ? cases.slice(0, 2) : cases;
  const reps = Number(valueOf('--reps', '1')) || 1;
  // --dry：只打印 E 臂这一轮会注入什么，不调用模型（调选择器时反复看，不花钱）
  if (has('--dry')) {
    for (const item of picked) {
      resetArm('e');
      console.log(`\n=== ${item.id} ===\n${promptFor('e', item, budgets[0]).slice(0, 1200)}`);
    }
    return;
  }
  mkdirSync(WORK, { recursive: true });
  mkdirSync(CWD, { recursive: true });

  const rows = [];
  for (const budget of budgets) {
    for (let rep = 1; rep <= reps; rep += 1) {
    for (const item of picked) {
      for (const arm of arms) {
        resetArm(arm);
        process.stdout.write(`[${arm}] r${rep} ${item.id} (budget ${budget}) … `);
        const row = await runOne(arm, item, budget, apiKey);
        row.rep = rep;
        row.verdict = scoreAnswer(item, row.answer);
        rows.push(row);
        console.log(`${row.verdict} (${Math.round(row.ms / 1000)}s, prompt ${row.promptChars})`);
      }
    }
    }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = join(WORK, `four-arm-${stamp}.json`);
  writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), profile: PROFILE, budgets, rows }, null, 2), 'utf8');
  console.log(`\nwrote ${file}`);
  const byArm = {};
  for (const r of rows) {
    const key = `${r.arm}${r.budget}`;
    byArm[key] ??= { hit: 0, partial: 0, miss: 0, honest: 0, empty: 0 };
    const k = r.verdict === 'honest-miss' ? 'honest' : r.verdict;
    byArm[key][k] = (byArm[key][k] ?? 0) + 1;
  }
  console.log(JSON.stringify(byArm, null, 2));
}

main();
