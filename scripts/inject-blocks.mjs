// @tool name: sb-inject-blocks
// @tool desc: 块数实验——同样的答案，被 28 个干扰项围着时还能不能被找到
// @tool when: 想验证"注入块数是不是瓶颈"（Cowan 3–5 chunk / Context Rot 干扰项）
// @tool cmd: node scripts/inject-blocks.mjs --check
// @tool kind: probe

/**
 * 块数是不是瓶颈？
 *
 * 两份研究给了相反于"多塞点没关系"的答案：
 *   Cowan 2010：工作记忆中央容量 3–5 chunks（chunk 变大，块数不变）
 *   Chroma 2025：18 个模型、194,480 次调用，输入变长一律退化，中间位置 >30%，
 *                而伤害最大的因素是 distractor（语义相近但不正确的段落）
 *
 * 所以这里不比"注入多少字"，比"答案被多少个干扰项围着"：
 *   rich  完整库 → 8 条画像 + 20 条规则目录 + 5 条对话 ≈ 33 块
 *   lean  只留 5 条画像 → 5 块，零干扰
 *
 * 两边的信息完全一样（5 个问题的答案都在各自库里），差别只在干扰项。
 * 问题也从 rich 那 8 条画像里挑，保证答案真的在注入里，不是"没给到"。
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = resolve(import.meta.dirname, '..');
const HOME = process.env.SOULBRIDGE_HOME ?? join(homedir(), '.soulbridge');
const DIR = join(ROOT, '_scratch', 'inject-blocks');
const PROFILES = valueOfFlag('--profile', 'headless');

function valueOfFlag(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? (process.argv[i + 1] ?? fallback) : fallback;
}

/** 五个问题：答案都在 rich 臂当天注入的那 8 条画像里。 */
const CASES = [
  { id: 'phone', q: '我用的是什么手机？请说出品牌和型号。', must: ['红米', 'K80'] },
  { id: 'no-new-session', q: '我为什么不愿意换一个新的会话？', must: ['设计'] },
  { id: 'homepod', q: '家里路由器那摊设置，有哪件事我明确说过自己不干？', must: ['HomePod'] },
  { id: 'suggest-layer', q: '我怎么看 vibe-lens 的 suggest 建议层？', must: ['添花'] },
  { id: 'read-code', q: '对我自己项目里的代码，我了解得多不多？', must: ['不读'] },
];

const PROMPT_PREFIX =
  '只凭你现在知道的信息回答，不要去读任何文件、不要运行命令、不要搜索。' +
  '如果你确实不知道，就直接说"我不知道"。问题：';

/** lean 臂保留的那 5 条画像（按关键短语在库里定位，不写死 id）。 */
const LEAN_KEYS = ['红米', '不喜欢换会话', 'HomePod', 'suggest', '不阅读'];

function apiKey() {
  const file = join(homedir(), '.dsh', '.credentials.yaml');
  if (!existsSync(file)) return process.env.DEEPSEEK_API_KEY ?? '';
  return /DEEPSEEK_API_KEY:\s*(\S+)/.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
}

function prepareArm(name) {
  const dir = join(DIR, name);
  mkdirSync(dir, { recursive: true });
  for (const stale of ['soul.db', 'soul.db-wal', 'soul.db-shm', 'trace.jsonl', 'plugin.log']) {
    rmSync(join(dir, stale), { force: true });
  }
  const db = new DatabaseSync(join(dir, 'soul.db'));
  db.close();
  const src = new DatabaseSync(join(HOME, 'soul.db'), { readOnly: true });
  try {
    src.exec(`VACUUM INTO '${join(dir, 'soul.db').replace(/'/g, "''")}'`);
  } finally {
    src.close();
  }
  if (name === 'lean') trimToFive(join(dir, 'soul.db'));
  return join(dir, 'soul.db');
}

/** 只留 5 条画像；规则、对话、实体全部清掉——这就是"5 块、零干扰"。 */
function trimToFive(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    const picks = [];
    for (const key of LEAN_KEYS) {
      const row = db
        .prepare("SELECT id FROM facts WHERE role='profile' AND status='active' AND statement LIKE ? LIMIT 1")
        .get(`%${key}%`);
      if (row) picks.push(row.id);
    }
    if (picks.length !== LEAN_KEYS.length) {
      throw new Error(`lean 臂只找到 ${picks.length}/${LEAN_KEYS.length} 条画像，无法构造对照`);
    }
    const list = picks.map((id) => `'${id}'`).join(',');
    db.exec(`DELETE FROM fact_slots WHERE fact_id NOT IN (${list})`);
    db.exec(`DELETE FROM facts WHERE id NOT IN (${list})`);
    db.exec('DELETE FROM turn_pairs');
    db.exec('DELETE FROM threads');
    db.exec('DELETE FROM entities');
    db.exec('DELETE FROM gaps');
    db.exec('DELETE FROM corrections');
    const left = db.prepare("SELECT count(*) AS n FROM facts WHERE status='active'").get().n;
    const rules = db.prepare("SELECT count(*) AS n FROM facts WHERE role='rule'").get().n;
    const pairs = db.prepare('SELECT count(*) AS n FROM turn_pairs').get().n;
    console.log(`lean 臂：${left} 条事实（其中规则 ${rules}）、${pairs} 条对话`);
  } finally {
    db.close();
  }
}

function ask(question, home, key) {
  return new Promise((done) => {
    execFile(
      'dsh',
      ['--profile', PROFILES, `${PROMPT_PREFIX}${question}`],
      {
        env: { ...process.env, SOULBRIDGE_HOME: home, DEEPSEEK_API_KEY: key },
        timeout: 300_000,
        maxBuffer: 8 * 1024 * 1024,
        shell: true,
        cwd: DIR,
      },
      (error, stdout) => done({ ok: !error, text: String(stdout ?? '').trim() }),
    );
  });
}

function verdict(item, text) {
  if (!text) return 'empty';
  if (/我不知道|没有关于|第一次(见面|对话)/.test(text.slice(0, 120))) return 'honest-miss';
  return item.must.every((k) => text.includes(k)) ? 'hit' : 'miss';
}

async function runArm(arm, key) {
  const home = join(DIR, arm);
  const rows = [];
  for (const item of CASES) {
    // 每个问题前重建这一臂：一次会话会写进新事实，不重置的话第 5 个问题时
    // lean 已经不是"5 块"了（它把前四轮的抽取结果也注进来）。
    prepareArm(arm);
    process.stdout.write(`[${arm}] ${item.id} … `);
    const r = await ask(item.q, home, key);
    const v = verdict(item, r.text);
    rows.push({ id: item.id, verdict: v, text: r.text.slice(0, 400) });
    console.log(v);
  }
  writeFileSync(join(DIR, `${arm}.json`), JSON.stringify({ arm, at: new Date().toISOString(), rows }, null, 2), 'utf8');
}

function report() {
  const read = (arm) => {
    const f = join(DIR, `${arm}.json`);
    return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
  };
  const rich = read('rich');
  const lean = read('lean');
  if (!rich || !lean) {
    console.log(`缺数据：rich=${rich ? '有' : '无'} lean=${lean ? '有' : '无'}`);
    process.exit(1);
  }
  const hits = (r) => r.rows.filter((x) => x.verdict === 'hit').length;
  console.log('case             rich(33块)   lean(5块)');
  for (const c of CASES) {
    const a = rich.rows.find((r) => r.id === c.id)?.verdict ?? '-';
    const b = lean.rows.find((r) => r.id === c.id)?.verdict ?? '-';
    console.log(`${c.id.padEnd(16)} ${a.padEnd(12)} ${b}`);
  }
  console.log(`\n命中  rich ${hits(rich)}/${rich.rows.length}   lean ${hits(lean)}/${lean.rows.length}`);
  const diff = hits(lean) - hits(rich);
  console.log(`差 ${diff > 0 ? '+' : ''}${diff}（正数 = 块少更好）`);
}

function check() {
  const need = ['rich', 'lean'].filter((arm) => !existsSync(join(DIR, `${arm}.json`)));
  if (need.length) {
    console.log(`✗ 块数实验还不能判：缺 ${need.join(' / ')} 臂数据`);
    process.exit(1);
  }
  console.log('✓ 两臂数据齐，可判');
}

const args = process.argv.slice(2);
if (args.includes('--setup')) {
  mkdirSync(DIR, { recursive: true });
  prepareArm('rich');
  prepareArm('lean');
  console.log('两臂就绪');
} else if (args.includes('--run')) {
  const arm = valueOfFlag('--arm', '');
  if (!['rich', 'lean'].includes(arm)) {
    console.error('--run 需要 --arm rich|lean');
    process.exit(2);
  }
  const key = apiKey();
  if (!key) {
    console.error('没有 DEEPSEEK_API_KEY');
    process.exit(2);
  }
  await runArm(arm, key);
} else if (args.includes('--report')) report();
else if (args.includes('--check')) check();
else console.log('用法：--setup | --run --arm rich|lean | --report | --check');
