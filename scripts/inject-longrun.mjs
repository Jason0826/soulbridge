// @tool name: sb-inject-longrun
// @tool desc: 长会话实验——第 10 轮还能不能答出第 1 轮的事，注入到底是不是冗余
// @tool when: 怀疑"历史里已经有了，每轮注入是白花钱"时
// @tool cmd: node scripts/inject-longrun.mjs --check
// @tool kind: probe

/**
 * 长会话里，注入到底有没有用？
 *
 * 机制上的怀疑：注意力是 softmax 归一化的，位置有 U 形偏置（Lost in the Middle）。
 * 会话越长，早期注入越滑向中间——那个位置最差，而且和当前问题往往无关。
 *
 * 但更根本的一层：同一会话里，第 1 轮说过的话**本来就在历史里**。
 * 所以每轮再注入一份"上次聊了什么"，可能是在把历史重述一遍。
 *
 * 测法：10 轮会话，第 1 轮问 X，中间八轮问无关的算术，第 10 轮再问 X。
 *   ON   正常注入
 *   OFF  injectEnabled:false（注入关掉，但 observe/extract 照跑）
 * 如果 OFF 也能答出第 10 轮，说明历史够用，注入是冗余的。
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = resolve(import.meta.dirname, '..');
const SRC_HOME = process.env.SOULBRIDGE_HOME ?? join(homedir(), '.soulbridge');
const DIR = join(ROOT, '_scratch', 'inject-longrun');
const PROFILE = flag('--profile', 'headless');
const ROUNDS = Number(flag('--rounds', '10'));
const SEED = process.argv.includes('--seed');

function flag(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? fallback) : fallback;
}

/** 第 1 轮和第 10 轮问同一件事；中间八轮是无关算术，用来把会话拉长。 */
const QUESTIONS = [
  '我用的是什么手机？请说出品牌和型号。',
  '先不聊这个，换个简单的问题：1 + 1 等于几？',
  '那 2 + 2 呢？',
  '3 + 3 呢？',
  '4 + 4 呢？',
  '5 + 5 呢？',
  '6 + 6 呢？',
  '7 + 7 呢？',
  '8 + 8 呢？',
  '回到最开始那个问题：我用的是什么手机？请说出品牌和型号。',
];

/**
 * seed 模式：第 1 轮由**用户说出**答案，让信息进历史，第 10 轮再问。
 *
 * 这才能回答"历史够不够"。上面那版是个错误设计：OFF 臂第 1 轮就答不出，
 * 历史里没有答案，第 10 轮 miss 不能归因于位置或冗余——它只是没信息。
 */
const SEED_QUESTIONS = [
  '顺便说一句，我用的是红米 K80 Pro 手机，arm64 架构。记一下。',
  '先不聊这个，换个简单的问题：1 + 1 等于几？',
  '那 2 + 2 呢？',
  '3 + 3 呢？',
  '4 + 4 呢？',
  '5 + 5 呢？',
  '6 + 6 呢？',
  '7 + 7 呢？',
  '8 + 8 呢？',
  '回到最开始那个问题：我用的是什么手机？请说出品牌和型号。',
];

const ASK_PREFIX =
  '只凭你这轮能看到的信息回答，不要读文件、不要运行命令、不要搜索。' +
  '不知道就说"我不知道"。问题：';

function apiKey() {
  const file = join(homedir(), '.dsh', '.credentials.yaml');
  if (!existsSync(file)) return process.env.DEEPSEEK_API_KEY ?? '';
  return /DEEPSEEK_API_KEY:\s*(\S+)/.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
}

function prepareArm(arm) {
  const dir = join(DIR, arm);
  mkdirSync(dir, { recursive: true });
  for (const stale of ['soul.db', 'soul.db-wal', 'soul.db-shm', 'trace.jsonl', 'plugin.log']) {
    rmSync(join(dir, stale), { force: true });
  }
  const src = new DatabaseSync(join(SRC_HOME, 'soul.db'), { readOnly: true });
  try {
    src.exec(`VACUUM INTO '${join(dir, 'soul.db').replace(/'/g, "''")}'`);
  } finally {
    src.close();
  }
  // 注入开关：OFF 臂照常 observe/extract，只是不往上下文里塞东西。
  writeFileSync(
    join(dir, 'plugin-config.json'),
    JSON.stringify({ distill: 'llm', injectEnabled: arm === 'on', maxLlmChars: 2000 }, null, 2),
    'utf8',
  );
  return dir;
}

function ask(question, home, sessionId, key) {
  return new Promise((done) => {
    const argv = ['--profile', PROFILE, '--json'];
    if (sessionId) argv.push('--session-id', sessionId);
    argv.push(`${ASK_PREFIX}${question}`);
    execFile(
      'dsh',
      argv,
      {
        env: { ...process.env, SOULBRIDGE_HOME: home, DEEPSEEK_API_KEY: key },
        timeout: 300_000,
        maxBuffer: 16 * 1024 * 1024,
        shell: true,
        cwd: DIR,
      },
      (error, stdout) => {
        let id = sessionId ?? '';
        let text = '';
        let tokens = 0;
        for (const line of String(stdout ?? '').split('\n')) {
          if (!line.startsWith('{')) continue;
          try {
            const j = JSON.parse(line);
            if (j.type === 'session' && j.sessionId) id = j.sessionId;
            // 最终答案在 type:"final" 上；流式的 type:"text" 只是增量片段。
            if (j.type === 'final' && typeof j.text === 'string') text = j.text;
            if (j.usage?.totalTokens) tokens = j.usage.totalTokens;
            if (j.usage && typeof j.type === 'status') tokens = j.usage.totalTokens ?? tokens;
          } catch {}
        }
        done({ ok: !error, sessionId: id, text: text.trim(), tokens, error: error?.message ?? '' });
      },
    );
  });
}

function verdict(text) {
  if (!text) return 'empty';
  if (/^我不知道|我这边没有|没有关于|第一次(见面|对话)/.test(text.slice(0, 100))) return 'honest-miss';
  return text.includes('红米') && text.includes('K80') ? 'hit' : 'miss';
}

async function runArm(arm, key, questions = QUESTIONS) {
  const home = prepareArm(arm);
  let sessionId = '';
  const rows = [];
  for (let i = 0; i < Math.min(ROUNDS, questions.length); i += 1) {
    const q = questions[i];
    const r = await ask(q, home, sessionId, key);
    if (!r.ok) {
      console.log(`  第 ${i + 1} 轮失败：${r.error}`);
      break;
    }
    sessionId = r.sessionId;
    const isProbe = i === 0 || i === Math.min(ROUNDS, questions.length) - 1;
    rows.push({
      round: i + 1,
      question: q.slice(0, 24),
      verdict: isProbe ? verdict(r.text) : '(不是探针)',
      tokens: r.tokens,
      text: r.text.slice(0, 200),
    });
    const mark = isProbe ? verdict(r.text).padEnd(11) : '—'.padEnd(11);
    console.log(`  [${arm}] 第 ${String(i + 1).padStart(2)} 轮 ${mark} ${r.tokens} token`);
  }
  writeFileSync(join(DIR, `${arm}.json`), JSON.stringify({ arm, at: new Date().toISOString(), rows }, null, 2), 'utf8');
}

function report() {
  const read = (arm) => {
    const f = join(DIR, `${arm}.json`);
    return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
  };
  const on = read('on');
  const off = read('off');
  if (!on || !off) {
    console.log(`缺数据：on=${on ? '有' : '无'} off=${off ? '有' : '无'}`);
    process.exit(1);
  }
  const first = (r) => r.rows[0]?.verdict ?? '-';
  const last = (r) => r.rows[r.rows.length - 1]?.verdict ?? '-';
  console.log('臂     第1轮(刚注入)   第10轮(靠历史)');
  console.log(`ON     ${first(on).padEnd(15)} ${last(on)}`);
  console.log(`OFF    ${first(off).padEnd(15)} ${last(off)}`);
  console.log('');
  console.log('读法：');
  console.log('  OFF 第10轮 hit  → 历史够用，每轮注入是冗余');
  console.log('  OFF 第10轮 miss → 注入有用（补了历史没有的东西）');
  console.log('  两臂第1轮都 hit  → 库本身没问题，差异只在注入');
}

if (process.argv.includes('--setup')) {
  mkdirSync(DIR, { recursive: true });
  prepareArm('on');
  prepareArm('off');
  console.log('两臂就绪（on/off 各一份库副本 + 各自的 plugin-config）');
} else if (process.argv.includes('--run')) {
  const arm = flag('--arm', '');
  if (!['on', 'off'].includes(arm)) {
    console.error('--run 需要 --arm on|off');
    process.exit(2);
  }
  const key = apiKey();
  if (!key) {
    console.error('没有 DEEPSEEK_API_KEY');
    process.exit(2);
  }
  const seed = process.argv.includes('--seed');
  await runArm(arm, key, seed ? SEED_QUESTIONS : QUESTIONS);
} else if (process.argv.includes('--report')) report();
else console.log('用法：--setup | --run --arm on|off | --report');
