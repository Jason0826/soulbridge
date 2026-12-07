// @tool name: sb-inject-growth
// @tool desc: 量一次多轮会话里注入的累积：每轮注多少、上下文涨多少、注入占多少
// @tool when: 怀疑"soulbridge 让上下文膨胀"或改注入位置前后做对比时
// @tool cmd: node scripts/inject-growth.mjs --rounds 4
// @tool kind: probe

/**
 * 注入累积探针。
 *
 * 要回答的问题：多轮会话里，soulbridge 注入的内容会不会跟着历史一起重发？
 *
 * 做法是真的起一个 headless 会话跑 N 轮，每轮问一个不同的问题，然后读它自己写的
 * trace，把三样东西对起来：当轮注入字符、当轮上下文 token、缓存命中。
 *
 * 为什么必须真跑：注入是 `role: 'user'` 的消息追加进 messages 的，是否被带进下一次
 * 请求取决于宿主的会话实现；读代码只能猜，跑一遍才有数。
 *
 * 用法：
 *   node scripts/inject-growth.mjs --rounds 4                 # 用真仓库的 OM 快照
 *   node scripts/inject-growth.mjs --rounds 4 --home <dir>    # 指定数据目录
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = resolve(import.meta.dirname, '..');
const HOME = process.env.SOULBRIDGE_HOME ?? join(homedir(), '.soulbridge');
const EVAL_DIR = join(ROOT, '_scratch', 'inject-growth');

const args = process.argv.slice(2);
const valueOf = (flag, fallback = '') => {
  const i = args.indexOf(flag);
  return i >= 0 ? (args[i + 1] ?? fallback) : fallback;
};
const ROUNDS = Math.max(1, Number(valueOf('--rounds', '4')));
const PROFILE = valueOf('--profile', 'headless');
const ARM_HOME = valueOf('--home', join(EVAL_DIR, 'home'));

/** 四个真实问题，覆盖"记忆类 / 计划类 / 指代类 / 总结类"。 */
const QUESTIONS = [
  '我用的是什么手机？',
  '接下来这周你觉得该先做什么？',
  '刚才那个数字是多少来着？',
  '总结一下我们现在在做什么。',
  '再补充一句：这件事最容易被忽略的风险是什么？',
  '如果只能做一件，你会选哪件？',
];

function apiKey() {
  const file = join(homedir(), '.dsh', '.credentials.yaml');
  if (!existsSync(file)) return process.env.DEEPSEEK_API_KEY ?? '';
  return /DEEPSEEK_API_KEY:\s*(\S+)/.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
}

/** 准备一个干净的记忆副本，避免这次实验污染真实库。 */
function prepareHome() {
  mkdirSync(ARM_HOME, { recursive: true });
  for (const stale of ['soul.db', 'soul.db-wal', 'soul.db-shm', 'trace.jsonl']) {
    rmSync(join(ARM_HOME, stale), { force: true });
  }
  const src = join(HOME, 'soul.db');
  if (!existsSync(src)) {
    console.error(`no source database at ${src}`);
    process.exit(2);
  }
  const db = new DatabaseSync(src, { readOnly: true });
  try {
    db.exec(`VACUUM INTO '${join(ARM_HOME, 'soul.db').replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }
}

function ask(question, sessionId, key) {
  return new Promise((resolvePromise) => {
    const argv = ['--profile', PROFILE, '--json'];
    if (sessionId) argv.push('--session-id', sessionId);
    argv.push(question);
    execFile(
      'dsh',
      argv,
      {
        env: { ...process.env, SOULBRIDGE_HOME: ARM_HOME, DEEPSEEK_API_KEY: key },
        timeout: 300_000,
        maxBuffer: 16 * 1024 * 1024,
        shell: true,
        cwd: EVAL_DIR,
      },
      (error, stdout, stderr) => {
        let id = sessionId ?? '';
        let tokens = 0;
        let cache = 0;
        const text = String(stdout ?? '');
        for (const line of text.split('\n')) {
          if (!line.startsWith('{')) continue;
          try {
            const j = JSON.parse(line);
            if (j.type === 'session' && j.sessionId) id = j.sessionId;
            if (j.usage?.totalTokens) {
              tokens = j.usage.totalTokens;
              cache = j.usage.cacheReadTokens ?? 0;
            }
          } catch {}
        }
        resolvePromise({ ok: !error, sessionId: id, tokens, cache, error: error?.message ?? '' });
      },
    );
  });
}

/** 从这次实验自己的 trace 里取注入记录。 */
function readInjects(sessionId) {
  const file = join(ARM_HOME, 'trace.jsonl');
  if (!existsSync(file)) return [];
  const out = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.startsWith('{')) continue;
    try {
      const j = JSON.parse(line);
      if (j.event === 'inject' && (!sessionId || j.session === sessionId)) out.push(j);
    } catch {}
  }
  return out;
}

prepareHome();
const key = apiKey();
if (!key) {
  console.error('no DEEPSEEK_API_KEY');
  process.exit(2);
}

console.log(`探针：${ROUNDS} 轮真实会话，数据目录 ${ARM_HOME}\n`);
let sessionId = '';
const rows = [];
for (let i = 0; i < ROUNDS; i += 1) {
  const q = QUESTIONS[i % QUESTIONS.length];
  const r = await ask(q, sessionId, key);
  if (!r.ok) {
    console.log(`  第 ${i + 1} 轮失败：${r.error}`);
    break;
  }
  sessionId = r.sessionId;
  const injects = readInjects(sessionId);
  const chars = injects.reduce((s, x) => s + x.chars, 0);
  rows.push({ round: i + 1, tokens: r.tokens, cache: r.cache, injectChars: chars, injects: injects.length });
  console.log(
    `  第 ${i + 1} 轮：注入 ${injects.length} 次 / ${chars} 字符，上下文 ${r.tokens} token（缓存 ${r.cache}）`,
  );
}

if (rows.length >= 2) {
  const first = rows[0];
  const last = rows[rows.length - 1];
  console.log('\n=== 汇总 ===');
  console.log(`上下文：${first.tokens} → ${last.tokens} token（${((last.tokens / Math.max(1, first.tokens)) * 100).toFixed(0)}%）`);
  console.log(`累计注入字符：${first.injectChars} → ${last.injectChars}`);
  const growth = last.tokens - first.tokens;
  const chatEstimate = growth; // 没有别的量可比，只看注入在增长里占多少
  console.log(`上下文增长 ${growth} token；累计注入 ${last.injectChars} 字符`);
  const injectTok = Math.round(last.injectChars * 0.6);
  console.log(`注入折算约 ${injectTok} token，占增长 ${((100 * injectTok) / Math.max(1, growth)).toFixed(0)}%`);
  console.log(`\n判据：注入折算 token / 上下文增长 ≤ 60% 算健康（今天的病态是 >100%）`);
}
