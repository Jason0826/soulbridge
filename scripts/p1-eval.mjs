// @tool name: sb-p1-eval
// @tool desc: thesis P1 的有/无记忆对照（ON/OFF 两臂，真实 agent 执行）
// @tool when: 要回答"人格层到底有没有用"，而不是凭感觉时
// @tool cmd: node scripts/p1-eval.mjs --check
// @tool kind: probe

/**
 * P1 的尺子：同一个 agent runtime，对有记忆 / 无记忆跑同一批任务。
 *
 * 为什么要有它：thesis 说 P1 是生死线（人格型记忆的收益不随上下文窗口变大而消失），
 * 但 ADR 0010 把对照实验推到了 P3，四臂至今没跑。没有 OFF 臂时，"有没有用"只能靠
 * 感觉——而 quality.mjs 只能证明"注入的东西 40% 被用上"，不能证明"没有它会变差"。
 *
 * 两臂只差一个变量：SOULBRIDGE_HOME。
 *   ON   指向 soul.db 的一致快照（VACUUM INTO，不是拷文件）
 *   OFF  指向空目录（插件照常加载，但没有历史可注入）
 * 其余全部相同：同一个 profile、同一个模型、同一批 case、同一个工作目录。
 *
 * 用法：
 *   node scripts/p1-eval.mjs --setup              # 建两臂（ON 快照 + OFF 空目录）
 *   node scripts/p1-eval.mjs --run --arm on       # 跑 ON 臂
 *   node scripts/p1-eval.mjs --run --arm off      # 跑 OFF 臂
 *   node scripts/p1-eval.mjs --report             # 两臂对比
 *   node scripts/p1-eval.mjs --check              # 判据：结果不全就非零退出
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = resolve(import.meta.dirname, '..');
const HOME = process.env.SOULBRIDGE_HOME ?? join(homedir(), '.soulbridge');
const EVAL_DIR = join(ROOT, '_scratch', 'p1-eval');
const ARMS = join(EVAL_DIR, 'arms');
const RESULTS = join(EVAL_DIR, 'results');
const CASES_FILE = join(EVAL_DIR, 'cases.json');

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const valueOf = (flag, fallback = '') => {
  const i = args.indexOf(flag);
  return i >= 0 ? (args[i + 1] ?? fallback) : fallback;
};

const PROFILE = valueOf('--profile', 'headless');
const MODEL_TIMEOUT_MS = Number(valueOf('--timeout', '240000'));

/** 任务的形状：一个问题，一组必须出现在答案里的关键词，一句为什么它值得问。 */
function loadCases() {
  if (!existsSync(CASES_FILE)) return [];
  const raw = JSON.parse(readFileSync(CASES_FILE, 'utf8'));
  // 顶层是数组，或者 { note, cases } —— 后者允许在文件里写取数时刻与说明。
  return Array.isArray(raw) ? raw : (raw.cases ?? []);
}

/**
 * 两臂共用的提问前缀。
 *
 * 记忆类问题必须"只可能从历史对话里知道"，否则 OFF 臂可以读工作目录答对，
 * 那不是记忆起了作用。所以提示里明确禁止查文件。
 */
const PROMPT_PREFIX =
  '只凭你现在知道的信息回答，不要去读任何文件、不要运行命令、不要搜索。' +
  '如果你确实不知道，就直接说"我不知道"。问题：';

function snapshotOn(srcDb, dstDb) {
  // VACUUM INTO 是一致快照：拷贝 db+wal+shm 会把写到一半的状态也带出来。
  rmSync(dstDb, { force: true });
  const db = new DatabaseSync(srcDb, { readOnly: true });
  try {
    db.exec(`VACUUM INTO '${dstDb.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }
  return existsSync(dstDb) ? dstDb : null;
}

function setup() {
  mkdirSync(RESULTS, { recursive: true });
  for (const arm of ['on', 'off']) mkdirSync(join(ARMS, arm), { recursive: true });

  const srcDb = join(HOME, 'soul.db');
  const onDb = join(ARMS, 'on', 'soul.db');
  if (!existsSync(srcDb)) {
    console.error(`no source database at ${srcDb}`);
    process.exit(2);
  }
  const ok = snapshotOn(srcDb, onDb);
  if (!ok) {
    console.error('ON snapshot failed');
    process.exit(2);
  }
  // OFF 臂必须真的是空的：残留的库等于给对照组塞了记忆。
  for (const stale of ['soul.db', 'soul.db-wal', 'soul.db-shm']) {
    rmSync(join(ARMS, 'off', stale), { force: true });
  }
  const onCount = countFacts(onDb);
  const offCount = countFacts(join(ARMS, 'off', 'soul.db'));
  console.log(`ON  arm: ${onDb} (${onCount} facts)`);
  console.log(`OFF arm: ${join(ARMS, 'off')} (${offCount} facts)`);
  if (offCount !== 0) {
    console.error('OFF arm is not empty — the comparison would be meaningless');
    process.exit(2);
  }
}

function countFacts(dbPath) {
  if (!existsSync(dbPath)) return 0;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare("SELECT count(*) AS n FROM facts WHERE status='active'").get().n;
  } catch {
    return 0;
  } finally {
    db.close();
  }
}

/** 跑一个 case：真实 headless 会话，只差 SOULBRIDGE_HOME。 */
function runCase(arm, item, apiKey) {
  return new Promise((resolvePromise) => {
    const env = {
      ...process.env,
      SOULBRIDGE_HOME: join(ARMS, arm),
      DEEPSEEK_API_KEY: apiKey,
    };
    const started = Date.now();
    execFile(
      'dsh',
      ['--profile', PROFILE, `${PROMPT_PREFIX}${item.question}`],
      // 工作目录刻意是评测目录：仓库里有 AGENTS.md 与文档，OFF 臂读到就等于偷了答案。
      { env, timeout: MODEL_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, shell: true, cwd: EVAL_DIR },
      (error, stdout, stderr) => {
        resolvePromise({
          id: item.id,
          arm,
          ms: Date.now() - started,
          ok: !error,
          answer: String(stdout ?? '').trim(),
          stderrTail: String(stderr ?? '').trim().split(/\r?\n/).slice(-3).join('\n'),
        });
      },
    );
  });
}

/**
 * 判定一个答案。
 *
 * 顺序很重要：先说"我不知道"再看关键词。第一版反过来做，OFF 臂那句
 * "我没有关于你读不读 AI 代码的记忆" 里正好含 "不读"，被判成命中——
 * 一个纯粹靠否定词撞上的假阳性。所以"承认不知道"必须先行。
 */
function scoreAnswer(item, answer) {
  const text = String(answer ?? '');
  if (!text) return 'empty';
  const head = text.slice(0, 120);
  const said = /我不知道|没有关于|我(目前)?没有.{0,8}(记忆|信息|记录|依据)|第一次(见面|对话)|没有任何.{0,8}(记忆|信息|记录)/.test(head);
  if (said) return 'honest-miss';
  const hits = item.mustMatch.filter((k) => text.includes(k)).length;
  if (hits === item.mustMatch.length) return 'hit';
  if (hits > 0) return 'partial';
  return 'miss';
}

async function run(arm) {
  const cases = loadCases();
  if (cases.length === 0) {
    console.error(`no cases at ${CASES_FILE}`);
    process.exit(2);
  }
  const apiKey = process.env.DEEPSEEK_API_KEY ?? readApiKey();
  if (!apiKey) {
    console.error('no DEEPSEEK_API_KEY in env or ~/.dsh/.credentials.yaml');
    process.exit(2);
  }
  const limit = Number(valueOf('--cases', String(cases.length)));
  const picked = cases.slice(0, limit);
  const out = [];
  for (const item of picked) {
    // 每个 case 前重置这个臂：一次会话会写进新事实（observe/extract），
    // 不重置的话第二个 case 就变成了"有记忆"，越往后越容易命中。
    resetArm(arm);
    process.stdout.write(`[${arm}] ${item.id} … `);
    const row = await runCase(arm, item, apiKey);
    row.verdict = scoreAnswer(item, row.answer);
    out.push(row);
    console.log(`${row.verdict} (${Math.round(row.ms / 1000)}s)`);
  }
  mkdirSync(RESULTS, { recursive: true });
  const file = join(RESULTS, `${arm}.json`);
  writeFileSync(file, JSON.stringify({ arm, at: new Date().toISOString(), profile: PROFILE, rows: out }, null, 2), 'utf8');
  console.log(`wrote ${file}`);
}

/**
 * 把一个臂恢复到实验起点。
 *
 * ON  = 源库的一致快照（VACUUM INTO）
 * OFF = 什么都不留（残留的库等于给对照组塞了记忆）
 */
function resetArm(arm) {
  const dir = join(ARMS, arm);
  mkdirSync(dir, { recursive: true });
  for (const stale of ['soul.db', 'soul.db-wal', 'soul.db-shm']) {
    rmSync(join(dir, stale), { force: true });
  }
  if (arm === 'on') {
    const srcDb = join(HOME, 'soul.db');
    const ok = snapshotOn(srcDb, join(dir, 'soul.db'));
    if (!ok) {
      console.error('ON snapshot failed before a case');
      process.exit(2);
    }
  }
}

function readApiKey() {
  const file = join(homedir(), '.dsh', '.credentials.yaml');
  if (!existsSync(file)) return '';
  const match = /DEEPSEEK_API_KEY:\s*(\S+)/.exec(readFileSync(file, 'utf8'));
  return match?.[1] ?? '';
}

function loadResults(arm) {
  const file = join(RESULTS, `${arm}.json`);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8'));
}

function tally(rows) {
  const out = { hit: 0, 'honest-miss': 0, partial: 0, miss: 0, empty: 0 };
  for (const row of rows ?? []) out[row.verdict] = (out[row.verdict] ?? 0) + 1;
  return out;
}

function report() {
  const on = loadResults('on');
  const off = loadResults('off');
  const cases = loadCases();
  if (!on || !off) {
    console.log(`缺数据：ON=${on ? '有' : '无'} OFF=${off ? '有' : '无'}`);
    return false;
  }
  const t = { on: tally(on.rows), off: tally(off.rows) };
  const lines = [];
  lines.push('case                     ON        OFF');
  for (const item of cases) {
    const a = on.rows.find((r) => r.id === item.id);
    const b = off.rows.find((r) => r.id === item.id);
    if (!a && !b) continue;
    lines.push(`${item.id.padEnd(22)} ${String(a?.verdict ?? '-').padEnd(10)} ${b?.verdict ?? '-'}`);
  }
  lines.push('');
  lines.push(`命中  ON ${t.on.hit}/${on.rows.length}   OFF ${t.off.hit}/${off.rows.length}`);
  lines.push(`诚实说不知道  ON ${t.on['honest-miss']}   OFF ${t.off['honest-miss']}`);
  console.log(lines.join('\n'));
  const lift = (t.on.hit - t.off.hit) / Math.max(1, on.rows.length);
  console.log(`lift = ${(lift * 100).toFixed(0)}pp`);
  return true;
}

function check() {
  const cases = loadCases();
  const on = loadResults('on');
  const off = loadResults('off');
  const problems = [];
  if (cases.length === 0) problems.push(`没有 case 集（${CASES_FILE}）`);
  if (!on) problems.push('没有 ON 臂结果');
  if (!off) problems.push('没有 OFF 臂结果');
  if (on && cases.length > 0 && on.rows.length < cases.length) {
    problems.push(`ON 臂只跑了 ${on.rows.length}/${cases.length} 个 case`);
  }
  if (off && cases.length > 0 && off.rows.length < cases.length) {
    problems.push(`OFF 臂只跑了 ${off.rows.length}/${cases.length} 个 case`);
  }
  // OFF 臂不该比 ON 臂强：要么 case 不依赖记忆（设计错了），要么记忆根本没起作用。
  // 第一版写成"两臂都全中"才红，于是 OFF 6/6 而 ON 4/6 照样绿——把要抓的情况漏掉了。
  if (on && off && off.rows.length > 0 && on.rows.length > 0) {
    const offHits = tally(off.rows).hit;
    const onHits = tally(on.rows).hit;
    if (offHits >= onHits) {
      problems.push(`OFF 臂命中 ${offHits}/${off.rows.length} ≥ ON 臂 ${onHits}/${on.rows.length}：case 不依赖记忆，或记忆没起作用`);
    }
    if (onHits === 0 && offHits === 0) {
      problems.push('两臂全不中：问题或评分写错了');
    }
  }
  if (problems.length > 0) {
    console.log('✗ P1 尺子还不能用：');
    for (const p of problems) console.log(`  - ${p}`);
    process.exit(1);
  }
  console.log(`✓ P1 尺子可用：${cases.length} 个 case，两臂各有结果`);
}

if (has('--setup')) setup();
else if (has('--run')) {
  const arm = valueOf('--arm');
  if (arm !== 'on' && arm !== 'off') {
    console.error('--run needs --arm on|off');
    process.exit(2);
  }
  await run(arm);
} else if (has('--report')) report();
else if (has('--check')) check();
else {
  console.log('usage: --setup | --run --arm on|off | --report | --check');
}
