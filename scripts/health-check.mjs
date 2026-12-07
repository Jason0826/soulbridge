#!/usr/bin/env node
// @tool name: sb-health-check
// @tool desc: 全局体检：规模、测试、声明与实现、工作区状态四项一起查
// @tool when: 每次改动之后、合并之前必须跑，0 FAIL 才算过
// @tool cmd: node scripts/health-check.mjs
// @tool kind: gate

/**
 * 全局体检：每次改动之后跑一遍，看整体有没有散落。
 *
 * 为什么是脚本而不是一条约定：规则会被忘记，脚本不会。
 * 它检查四件事——规模、测试、声明与实现是否一致、工作区状态。
 *
 * 用法：node scripts/health-check.mjs [--no-tests]
 * 退出码：有 FAIL 时为 1，只有 WARN 时为 0。
 *
 * ⚠️ 只适用于本仓库的目录结构与文档约定（换仓库会 FAIL，不会假绿）。
 * 可迁移的是检查项清单，不是这个文件——见 ADR 0019 关于"经验 vs 工具"的边界。
 */
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { join, relative, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const add = (level, area, message, detail) => results.push({ level, area, message, detail });

// 插件仓库是兄弟目录。路径从 ROOT 往上推，不写死盘符。
// 为什么：2026-11-24 仓库从 D: 迁到 E: 之后，写死的 D: 指向的不是"不存在的路径"，而是
// **还没删的旧副本**——它一直在，于是查得到、算得出，一次都没报错，门禁安静地用着错的地方。
// 等到旧副本被删那天，行数与提交数会一起变成 0，而 0 永远不超预算、永远不欠 review，
// 两条门禁同时变成恒绿。这种失效不吵不闹，只能靠"根本不该有绝对路径"来防。
// 环境变量留给插件不在兄弟目录的情况（不是兜底，是明说的另一种布局）。
const PLUGIN_REPO = process.env.SOULBRIDGE_PLUGIN_REPO ?? resolve(ROOT, '..', 'dsh-plugin-soulbridge');
const PLUGIN_ENTRY = join(PLUGIN_REPO, 'index.js');

// ---------- 1. 规模（源码行数：观测，不阻塞） ----------
// 原来是 FAIL：超了就要"先删再加"。2026-12-07 复盘它的实际战绩——35 天里
// scripts/budget.json 的 history 有 59 条，58 条是往上调（累计 +3,247 行），
// 只有 1 条往下调（-20）。一个被豁免 58 次的规则不是规则，是记账本。
// 更要紧的是尺子量错了对象：它数源码行数，而伤害都在运行时输出里——
// 注入 p95 35,825 字符、单轮最大 99,650、<related> 占 88–97%，它一条都看不见；
// 它当天唯一拦下的是"把工具描述从 2 行改成 5 行"这种改进。
// 所以：行数降为 WARN（留作观测和"某个文件突然膨胀"的提示），
// 真正的闸门换成 1b 的注入体积（输出棘轮）。判据改动的原因记在这里，见规则 45。
const BUDGET_PATH = join(ROOT, 'scripts/budget.json');
const measuredFiles = {};
for (const file of walk(join(ROOT, 'packages/core/src'), '.ts')) {
  const name = relative(join(ROOT, 'packages/core/src'), file).replace(/\\/g, '/').split('/').pop();
  measuredFiles[name] = readFileSync(file, 'utf8').split('\n').length;
}

function walk(dir, ext) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...walk(p, ext));
    else if (name.endsWith(ext)) out.push(p);
  }
  return out;
}

const srcDir = join(ROOT, 'packages/core/src');
const srcFiles = walk(srcDir, '.ts');
const srcLines = srcFiles.reduce((n, f) => n + readFileSync(f, 'utf8').split('\n').length, 0);
const pluginLines = existsSync(PLUGIN_ENTRY) ? readFileSync(PLUGIN_ENTRY, 'utf8').split('\n').length : 0;
// 找不到插件入口时必须出声：pluginLines 会变 0，而 0 不超预算 → 预算棘轮等于没有。
if (!existsSync(PLUGIN_ENTRY)) {
  add('FAIL', '规模', `插件入口没找到：${PLUGIN_ENTRY}`, '插件行数会算成 0（0 永远不超预算，预算等于失效）；用 SOULBRIDGE_PLUGIN_REPO 指到插件仓库');
}

// history 是账的理由：--update-budget 只改数字，不许把"为什么涨"冲掉。
const previousBudget = existsSync(BUDGET_PATH) ? JSON.parse(readFileSync(BUDGET_PATH, 'utf8')) : null;
const measuredBudget = {
  date: new Date().toISOString().slice(0, 10),
  note: '棘轮预算：数字是实测值，只能往下调，不能往上调。要加功能导致超限时，先删掉同等规模的东西，再跑 --update-budget。',
  history: previousBudget?.history ?? [],
  coreLines: srcLines,
  pluginLines,
  files: measuredFiles,
};

if (process.argv.includes('--update-budget')) {
  writeFileSync(BUDGET_PATH, `${JSON.stringify(measuredBudget, null, 2)}\n`, 'utf8');
  add('PASS', '规模', `预算已按实测重写：core ${srcLines} 行 / 插件 ${pluginLines} 行`);
} else if (srcFiles.length === 0) {
  // 目录不存在时必须报错，不能报 PASS：0 行会让别的仓库"假绿"，比崩掉更危险。
  add('FAIL', '规模', `找不到 ${relative(ROOT, srcDir)}/*.ts —— 这个脚本只适用于本仓库结构`);
} else if (!existsSync(BUDGET_PATH)) {
  add('FAIL', '规模', '缺少 scripts/budget.json —— 先跑一次 --update-budget 建立棘轮');
} else {
  const budget = JSON.parse(readFileSync(BUDGET_PATH, 'utf8'));
  const over = [];
  if (srcLines > budget.coreLines) over.push(`core ${srcLines} > ${budget.coreLines}`);
  if (pluginLines > budget.pluginLines) over.push(`插件 ${pluginLines} > ${budget.pluginLines}`);
  for (const [name, lines] of Object.entries(measuredFiles)) {
    const allowed = budget.files?.[name];
    if (allowed !== undefined && lines > allowed) over.push(`${name} ${lines} > ${allowed}`);
  }
  if (over.length > 0) {
    // 不阻塞：行数不是伤害本身，只是"值得看一眼"的信号。真的伤在 1b。
    add('WARN', '规模', `比上次记账多出来的行（供参考，不阻塞）：${over.join('；')}`);
  } else {
    add('PASS', '规模', `core ${srcLines}/${budget.coreLines} 行 · 插件 ${pluginLines}/${budget.pluginLines} 行 · ${srcFiles.length} 个文件在预算内`);
  }
  // 低于预算说明删了东西：提示把棘轮收紧，否则预算会重新变成空话。
  const slack = budget.coreLines - srcLines;
  if (slack > Math.max(50, budget.coreLines * 0.03)) {
    add('WARN', '规模', `core 比预算少 ${slack} 行 —— 跑 --update-budget 收紧棘轮`);
  }
}

// ---------- 1b. 注入体积（输出棘轮） ----------
// 1 量的是"我写了多少行"，1b 量的是"模型每轮真收到多少字节"——后者才是成本。
// 数字全部来自 trace.jsonl 的 inject 事件（插件每轮都写），可复算：
//   node _scratch/audit-worst.mjs   （分位与最坏的几轮）
// 基线在修完 <related> 之前不锁：照现在的坏值锁基线，等于把 bug 焊进标准里（规则 49）。
const INJECT_BUDGET_PATH = join(ROOT, 'scripts/inject-budget.json');
const TRACE_PATH = join(homedir(), '.soulbridge', 'trace.jsonl');
// 只看最近 200 轮：更长的历史说明不了"现在每轮多少"，而分位数对窗口变化不敏感。
const INJECT_WINDOW = 200;

/** 读 trace 里最近若干轮的注入字符数；没有文件就是没样本，不是 0。 */
function recentInjectChars() {
  if (!existsSync(TRACE_PATH)) return null;
  const chars = [];
  for (const line of readFileSync(TRACE_PATH, 'utf8').split('\n')) {
    if (!line.includes('inject')) continue;
    try {
      const event = JSON.parse(line);
      if (event.event === 'inject' && Number.isFinite(event.chars)) chars.push(event.chars);
    } catch {
      // 半行（宿主正在写）不是错误：跳过它，别把一条坏行当成"没有数据"。
    }
  }
  return chars.slice(-INJECT_WINDOW);
}

const injectSample = recentInjectChars();
const quantile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
if (!injectSample) {
  add('WARN', '注入', `没有 ${TRACE_PATH} —— 注入体积无从测量（这不是通过，是没样本）`);
} else if (injectSample.length < 20) {
  add('WARN', '注入', `注入样本只有 ${injectSample.length} 轮，不足 20 轮不判（规则 20）`);
} else {
  const sorted = [...injectSample].sort((a, b) => a - b);
  const now = { n: sorted.length, p50: quantile(sorted, 0.5), p95: quantile(sorted, 0.95), max: sorted.at(-1) };
  const budget = existsSync(INJECT_BUDGET_PATH)
    ? JSON.parse(readFileSync(INJECT_BUDGET_PATH, 'utf8'))
    : { baseline: null, history: [] };
  const baseline = budget.baseline;
  const shape = `近 ${now.n} 轮：p50 ${now.p50} · p95 ${now.p95} · max ${now.max} 字符`;
  const reasonAt = process.argv.indexOf('--reason');
  if (process.argv.includes('--update-inject-budget')) {
    const reason = reasonAt >= 0 ? (process.argv[reasonAt + 1] ?? '') : '';
    // 只准收紧：放宽等于重新拍一个更大的数字，那就是"绝对上限续命"的老问题。
    const looser = baseline && (now.p95 > baseline.p95 || now.max > baseline.max);
    if (!reason) {
      add('FAIL', '注入', '--update-inject-budget 必须带 --reason "为什么锁这个基线"（不许无理由拍数字）');
    } else if (looser) {
      add('FAIL', '注入', `基线只准收紧：现在 p95 ${now.p95} / max ${now.max} 比基线 ${baseline.p95} / ${baseline.max} 更差`);
    } else {
      const date = new Date().toISOString().slice(0, 10);
      const next = {
        note: budget.note ?? '注入体积棘轮：基线取自实测，只准收紧，放宽要单独说明。',
        baseline: { date, p50: now.p50, p95: now.p95, max: now.max },
        history: [...(budget.history ?? []), { date, reason, p50: now.p50, p95: now.p95, max: now.max }],
      };
      writeFileSync(INJECT_BUDGET_PATH, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
      add('PASS', '注入', `注入基线已锁定：p50 ${now.p50} · p95 ${now.p95} · max ${now.max}`);
    }
  } else if (!baseline) {
    add('PASS', '注入', `${shape} —— 基线待定（修完 <related> 再跑 --update-inject-budget --reason …）`);
  } else if (now.p95 > baseline.p95 || now.max > baseline.max) {
    add('FAIL', '注入', `注入体积回退：${shape}，基线 p95 ${baseline.p95} / max ${baseline.max}`);
  } else {
    add('PASS', '注入', `${shape} · 基线 p95 ${baseline.p95} / max ${baseline.max}`);
  }
}

const docFiles = walk(join(ROOT, 'docs'), '.md');
add('PASS', '规模', `文档 ${docFiles.length} 个 / ${docFiles.reduce((n, f) => n + readFileSync(f, 'utf8').split('\n').length, 0)} 行`);
if (!existsSync(join(ROOT, 'docs/README.md'))) {
  add('WARN', '文档', `docs/ 没有 README.md 索引（${docFiles.length} 个文件，新人只能靠 handoff 猜）`);
}

// ---------- 2. 测试 ----------
if (!process.argv.includes('--no-tests')) {
  const testDir = join(ROOT, 'packages/core/test');
  const testFiles = walk(testDir, '.test.ts');
  if (testFiles.length === 0) {
    add('FAIL', '测试', `找不到 ${relative(ROOT, testDir)}/*.test.ts —— 无法验证任何东西`);
  } else {
    const failed = [];
    for (const f of testFiles) {
      const r = spawnSync(process.execPath, [f], { cwd: ROOT, stdio: 'ignore' });
      if (r.status !== 0) failed.push(relative(ROOT, f));
    }
    if (failed.length > 0) {
      add('FAIL', '测试', `${failed.length}/${testFiles.length} 个测试文件失败`, failed.join(', '));
    } else {
      add('PASS', '测试', `${testFiles.length} 个测试文件全部通过`);
    }
  }
}

// ---------- 3. 声明 vs 实现 ----------
const srcText = srcFiles.map((f) => readFileSync(f, 'utf8')).join('\n');

/**
 * 只在类型定义 / 映射 / upsert 回显里出现，没有任何业务写入点的字段 = 声明超前于能力。
 * 逐条看赋值的右侧：`excluded.x` 是 upsert 回显，`?` 是占位符，都不算更新路径。
 */
function assignmentsOf(name) {
  const out = [];
  // `=(?!=)` 排除比较（`x == null`）与严格比较，只看真正的赋值。
  for (const m of srcText.matchAll(new RegExp(`\\b${name}\\s*=(?!=)\\s*([^,;\\n]+)`, 'g'))) {
    const rhs = m[1].trim();
    if (rhs.startsWith('excluded.')) continue;
    if (rhs === '?' || rhs === 'null') continue;
    out.push(`${m[0].slice(0, 60)}`);
  }
  return out;
}

const declaredOnly = [
  { field: 'vividness', camel: 'vividness', mint: '创建时定值，之后没有任何路径改变它' },
  { field: 'validUntil', camel: 'valid_until', mint: '只有类型与映射，从不生成过期时间' },
  { field: 'supersededBy', camel: 'superseded_by', mint: '只有类型与映射，没有业务写入点' },
];

for (const { field, camel, mint } of declaredOnly) {
  const writes = [...assignmentsOf(field), ...assignmentsOf(camel)];
  if (writes.length > 0) add('PASS', '一致性', `\`${field}\` 有业务写入：${writes[0]}`);
  else add('WARN', '一致性', `\`${field}\` 没有业务写入 —— ${mint}`);
}

/** 公开 API 的包装不算调用者：业务里没人调 = 冲突取代只是手动能力。 */
const supersedeCalls = [...srcText.matchAll(/\.supersede\(/g)].filter(
  (m) => !/this\.store\.supersede\($/.test(srcText.slice(Math.max(0, m.index - 20), m.index + m[0].length)),
).length;
if (supersedeCalls === 0) {
  add('WARN', '一致性', '`supersede()` 有实现但没有业务调用者 —— 冲突取代是手动 API，不是机制');
} else {
  add('PASS', '一致性', `\`supersede()\` 有 ${supersedeCalls} 处业务调用`);
}

// ---------- 4. 文档自身的结构 ----------
const roadmapPath = join(ROOT, 'docs/roadmap.md');
if (!existsSync(roadmapPath)) {
  add('FAIL', '文档', '找不到 docs/roadmap.md');
} else {
  const roadmap = readFileSync(roadmapPath, 'utf8');
  // 编号项既可以是 `### R1.` 标题，也可以是表格里的 `| **R1** |`。
  // 检查的是"编号不重复"，不是某种排版格式。
  const ids = [
    ...[...roadmap.matchAll(/^### ([A-Z]\d+)\./gm)].map((m) => m[1]),
    ...[...roadmap.matchAll(/^\| \*\*([A-Z]\d+)\*\*/gm)].map((m) => m[1]),
  ];
  const dupIds = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (ids.length === 0) {
    add('WARN', '文档', 'roadmap 里没有 `### R1.` 或 `| **R1** |` 形式的编号项 —— 编号检查无从执行');
  } else if (dupIds.length > 0) {
    add('FAIL', '文档', `roadmap 编号重复：${[...new Set(dupIds)].join(', ')}`);
  } else {
    add('PASS', '文档', `roadmap 编号无重复（${ids.length} 项）`);
  }
}

// 版本表：state.md 里写的版本应该和 package.json 一致。
// handoff.md 已删除：两份"现状态"文档必然互相过期，只留 state.md 一份。
const pkgPath = join(ROOT, 'package.json');
const handoffPath = join(ROOT, 'docs/state.md');
if (!existsSync(pkgPath) || !existsSync(handoffPath)) {
  add('WARN', '文档', '缺少 package.json 或 docs/state.md —— 跳过版本一致性检查');
} else {
  const coreVersion = JSON.parse(readFileSync(pkgPath, 'utf8')).version;
  const handoffCore = /core ([0-9.]+)/.exec(readFileSync(handoffPath, 'utf8'))?.[1];
  if (!handoffCore) {
    add('WARN', '文档', 'state.md 里找不到 `core x.y.z` —— 跳过');
  } else if (handoffCore !== coreVersion) {
    add('FAIL', '文档', `state.md 写 core ${handoffCore}，package.json 是 ${coreVersion}`);
  } else {
    add('PASS', '文档', `版本表与 package.json 一致（core ${coreVersion}）`);
  }
}

// ---------- 4.5 spec 字段说明覆盖 ----------
// 规则：代码里出现一列，spec/storage.v0.md 里必须有一句说明。
const sqliteSrc = readFileSync(join(ROOT, 'packages/core/src/sqlite.ts'), 'utf8');
const columns = new Set();
// 基础表：按逗号切分括号内的定义（同一行多个列也能拆开）
for (const m of sqliteSrc.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)\s*\(([\s\S]*?)\);/g)) {
  for (const part of m[2].split(',')) {
    const c = /^\s*([a-z][a-z0-9_]*)\s+(TEXT|INTEGER|REAL|BLOB|NUMERIC)/i.exec(part.replace(/\n/g, ' '));
    if (c) columns.add(c[1]);
  }
}
// 迁移增列：ensureColumn(db, 'table', 'column', ...) 与 ALTER TABLE ... ADD COLUMN 两种写法
for (const m of sqliteSrc.matchAll(/ensureColumn\([^,]+,\s*'[^']+',\s*'([a-z][a-z0-9_]*)'/g)) columns.add(m[1]);
for (const m of sqliteSrc.matchAll(/ADD COLUMN\s+([a-z][a-z0-9_]*)/gi)) columns.add(m[1]);

const storageSpecPath = join(ROOT, 'docs/spec/storage.v0.md');
if (!existsSync(storageSpecPath)) {
  add('WARN', '文档', '缺少 spec/storage.v0.md，跳过字段说明检查');
} else if (columns.size === 0) {
  add('WARN', '文档', '没能从 sqlite.ts 解析出任何列 —— 检查规则可能已失效');
} else {
  const spec = readFileSync(storageSpecPath, 'utf8');
  const section = spec.slice(Math.max(0, spec.indexOf('## 7.')));
  const documented = new Set();
  for (const line of section.split('\n')) {
    const cell = /^\|\s*([^|]*)\|/.exec(line);
    if (!cell) continue;
    for (const m of cell[1].matchAll(/`([a-z][a-z0-9_]*)`/g)) documented.add(m[1]);
  }
  const missing = [...columns].filter((c) => !documented.has(c));
  if (missing.length > 0) {
    add('FAIL', '文档', `spec 缺 ${missing.length}/${columns.size} 列的说明`, missing.join(', '));
  } else {
    add('PASS', '文档', `spec 覆盖全部 ${columns.size} 列`);
  }
}

// ---------- 4.6 文档链接 / 索引 / 时间炸弹 ----------
// 文档不会自己红，所以要给它制造失败点：断链、没进索引、测试里的固定日期过期。
const docsRoot = join(ROOT, 'docs');
const docFiles2 = walk(docsRoot, '.md');
const missingLinks = [];
const linksByFile = new Map();

for (const file of docFiles2) {
  // 先剥掉代码块，里面的 [x](y) 不是链接
  const raw = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
  const targets = [];
  for (const m of raw.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const rawTarget = m[1].trim();
    if (!rawTarget || /^(https?:|mailto:)/i.test(rawTarget)) continue;
    let target = rawTarget.split('#')[0].split('?')[0];
    if (!target) continue; // 纯锚点
    try {
      target = decodeURI(target);
    } catch {
      /* 保持原样 */
    }
    const abs = resolve(dirname(file), target);
    targets.push(abs);
    if (!existsSync(abs)) missingLinks.push(`${relative(ROOT, file)} → ${rawTarget}`);
  }
  linksByFile.set(file, targets);
}

if (missingLinks.length > 0) {
  add('FAIL', '文档', `${missingLinks.length} 个断链`, missingLinks.slice(0, 8).join('; '));
} else {
  add('PASS', '文档', `文档内链全部有效（${docFiles2.length} 份）`);
}

// 索引覆盖：docs/ 顶层的文档必须能从 README 点到
const readmePath = join(docsRoot, 'README.md');
if (!existsSync(readmePath)) {
  add('WARN', '文档', '缺少 docs/README.md，无法检查索引覆盖');
} else {
  const indexed = new Set(linksByFile.get(readmePath) ?? []);
  const topLevelDocs = docFiles2.filter((f) => dirname(f) === docsRoot && basename(f) !== 'README.md');
  const unindexed = topLevelDocs.filter((f) => !indexed.has(f)).map((f) => basename(f));
  if (unindexed.length > 0) add('WARN', '文档', `顶层文档未进 README 索引：${unindexed.join(', ')}`);
  else add('PASS', '文档', `顶层文档均已进索引（${topLevelDocs.length} 份）`);
}

// ---------- 4.6.2 状态簿瘦身：日期条目超过 7 天必须归档 ----------
// state.md 是每次必读的热文档，只追加不删会无限长（11-11 已 163KB / 711 行）。
// 归档 = 移进 docs/state-archive/，一个字不删；这条只拦"该移没移"（规则 26：一条规则一个检查）。
// 无日期的旧尾巴随它后面那条日期条目一起走（块边界规则，archive-state.mjs 同口径）。
const STATE_KEEP_DAYS = 7;
if (existsSync(handoffPath)) {
  const staleCutoff = new Date(Date.now() - STATE_KEEP_DAYS * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const dated = [...readFileSync(handoffPath, 'utf8').matchAll(/^\*\*(\d{4}-\d{2}-\d{2})/gm)].map((m) => m[1]);
  const overdue = dated.filter((date) => date < staleCutoff);
  if (overdue.length > 0) {
    add(
      'WARN',
      '文档',
      `state.md 有 ${overdue.length} 条超过 ${STATE_KEEP_DAYS} 天的日期条目未归档（最早 ${overdue.sort()[0]}）`,
      '跑 node scripts/archive-state.mjs（先 --dry-run；移之前把仍为真的事实上浮到接手须知/固定章节）',
    );
  } else {
    add('PASS', '文档', `state.md 日期条目都在 ${STATE_KEEP_DAYS} 天内（${dated.length} 条）`);
  }
}

// ---------- 4.6.1 替换事故的痕迹 ----------
// 两次真实事故：把 `` `n `` 当成换行写进了文档（一次让整节挤成一行，一次把 `node` 切成了 ode）。
// 这类损坏在 diff 里看着像正常修改，读起来才发现句子断了，所以扫全部文档，不只扫 diff。
// 签名：`` `n `` 后面不是字母（否则 `npx`/`node` 这类正常内联代码会误报）。
const docArtifacts = [];
const utf8Strict = new TextDecoder('utf-8', { fatal: true });
for (const file of docFiles2) {
  const buffer = readFileSync(file);
  const rel = relative(ROOT, file);
  try {
    utf8Strict.decode(buffer);
  } catch {
    // Invalid UTF-8 means a tool wrote bytes in the system code page (GBK here); reading
    // it as text produced mojibake, so report the file instead of trusting its content.
    docArtifacts.push(`${rel}: 不是合法 UTF-8（GBK 写入）`);
  }
  const text = buffer.toString('utf8');
  const literalN = [...text.matchAll(/\u0060n(?![A-Za-z])/g)].length;
  if (literalN > 0) docArtifacts.push(`${rel}: ${literalN} 处换行写成了 \u0060n`);
  if (text.includes('\uFFFD')) docArtifacts.push(`${rel}: 含替换字符 U+FFFD`);
  for (const line of text.split('\n')) {
    if (/^(ode|pm|px|ot) /.test(line)) docArtifacts.push(`${rel}: 行首残片「${line.slice(0, 20)}」`);
  }
}
if (docArtifacts.length > 0) {
  add('FAIL', '文档', `${docArtifacts.length} 处替换事故痕迹（换行写成 \u0060n / 非 UTF-8 / 行首残片）`, docArtifacts.slice(0, 5).join('; '));
} else {
  add('PASS', '文档', `没有替换事故痕迹（${docFiles2.length} 份文档：无字面 \u0060n、无非法 UTF-8、无行首残片）`);
}

// ---------- 4.6.2 steering file 与模板同源 ----------
// AGENTS.md 是给 agent 读的副本，docs/steering-project-principles.md 是跨项目模板。
// 两份文件规则编号必须一致：副本少一条，agent 就少一条约束；模板改了副本没改，两处就分叉。
const agentsPath = join(ROOT, 'AGENTS.md');
const templatePath = join(ROOT, 'docs/steering-project-principles.md');
if (!existsSync(agentsPath) || !existsSync(templatePath)) {
  add('WARN', 'steering', '缺少 AGENTS.md 或 steering 模板，跳过同源检查');
} else {
  const readNumbers = (file) =>
    new Set(
      readFileSync(file, 'utf8')
        .split('\n')
        .map((line) => /^(\d+)\.\s/.exec(line))
        .filter(Boolean)
        .map((match) => Number(match[1])),
    );
  const agents = readNumbers(agentsPath);
  const template = readNumbers(templatePath);
  const onlyAgent = [...agents].filter((n) => !template.has(n));
  const onlyTemplate = [...template].filter((n) => !agents.has(n));
  if (onlyAgent.length > 0 || onlyTemplate.length > 0) {
    add(
      'FAIL',
      'steering',
      `AGENTS.md 与模板规则编号不一致（AGENTS 独有 ${onlyAgent.join(',') || '无'}；模板独有 ${onlyTemplate.join(',') || '无'}）`,
    );
  } else {
    add('PASS', 'steering', `AGENTS.md 与模板同源（${agents.size} 条）`);
  }
}

// ---------- 4.6.2a 提交钩子是否装在本 clone 上 ----------
// git hook 是 per-clone 配置：新克隆默认没有。它保护的是"提交时"，所以没装等于没保护。
// `npm install` 会跑 prepare 自动装；这里再看一眼，避免"以为有、其实没有"。
if (existsSync(join(ROOT, 'scripts/install-hooks.mjs'))) {
  const hooks = spawnSync(process.execPath, [join(ROOT, 'scripts/install-hooks.mjs'), '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (hooks.status !== 0) {
    const configured = (spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: ROOT, encoding: 'utf8' }).stdout || '').trim();
    const isAbsolute = /^[A-Za-z]:[\\/]/.test(configured);
    if (isAbsolute && !existsSync(configured)) {
      // 指向不存在的目录 = 搬家遗留。它一直"看起来装过"，实际上钩子一次都没跑——
      // 和插件路径是同一种病：不是没配置，是配置指着一个已经不在了的地方。
      add('FAIL', '钩子', `core.hooksPath 指向不存在的目录：${configured}`, '跑 node scripts/install-hooks.mjs 重新指到本仓库（搬家遗留，不是新克隆没装）');
    } else {
      add('WARN', '钩子', 'pre-commit 未安装（新克隆默认没有）：跑 node scripts/install-hooks.mjs', (hooks.stderr || '').trim().split('\n')[0]);
    }
  } else {
    add('PASS', '钩子', 'pre-commit 已安装（提交时扫替换/编码痕迹）');
  }
}

// ---------- 4.6.2b 提示词源与生成物同步 ----------
// 提示词文本住在 packages/core/prompts/*.md，经 scripts/sync-prompts.mjs 生成普通字符串常量。
// 这是为了消灭"反引号截断模板字符串"那一类错误（发生过三次）：在 markdown 里反引号只是字符。
// 生成物提交进仓库，但必须和源一致——不一致时编译进去的还是旧文本，最难查。
if (existsSync(join(ROOT, 'packages/core/prompts'))) {
  const sync = spawnSync(process.execPath, [join(ROOT, 'scripts/sync-prompts.mjs'), '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (sync.status !== 0) {
    add('FAIL', '提示词', 'prompts.generated.ts 与 packages/core/prompts/*.md 不一致', (sync.stderr || '').trim().split('\n')[0]);
  } else {
    add('PASS', '提示词', '提示词源与生成物同步');
  }
}

// ---------- 4.6.3 一项做完有没有整体 review（checklist A9） ----------
// A9 以前只是清单里的一句话，被提醒三次仍然没执行——因为它是"记得要做"型规则。
// 这里把它变成可执行的：自最新一份 audit review 之后，改了多少个业务提交。
// 阈值不是精确科学，是让"一直加功能不回头看"变成必须解释的事。
const REVIEW_COMMIT_WARN = 3;
const REVIEW_COMMIT_FAIL = 6;
if (existsSync(join(ROOT, 'docs/audit'))) {
  const audits = readdirSync(join(ROOT, 'docs/audit'))
    .filter((name) => /review/i.test(name) && name.endsWith('.md'))
    .map((name) => ({ name, mtime: statSync(join(ROOT, 'docs/audit', name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (audits.length === 0) {
    add('WARN', 'review', 'docs/audit 里没有 review 记录：整体 review 从未做过');
  } else {
    const sinceIso = new Date(audits[0].mtime).toISOString();
    const countCommits = (cwd, paths) => {
      const out = spawnSync('git', ['rev-list', '--count', `--since=${sinceIso}`, 'HEAD', '--', ...paths], {
        cwd,
        encoding: 'utf8',
      });
      return out.status === 0 ? Number(out.stdout.trim() || 0) : 0;
    };
    const coreCommits = countCommits(ROOT, ['packages']);
    // 插件侧找不到时不能静默按 0 算：0 个待 review 等于"跟得上"，门禁会自己放行自己。
    const pluginCommits = existsSync(PLUGIN_ENTRY) ? countCommits(PLUGIN_REPO, ['index.js']) : 0;
    const pending = coreCommits + pluginCommits;
    const label = `自 ${audits[0].name} 之后有 ${pending} 个业务提交未整体 review`;
    if (pending >= REVIEW_COMMIT_FAIL) add('FAIL', 'review', label, '先写一份 audit review 再继续加功能');
    else if (pending >= REVIEW_COMMIT_WARN) add('WARN', 'review', label);
    else add('PASS', 'review', `整体 review 跟得上（${pending} 个提交待看）`);
  }
}

// ---------- 4.7 文档是否落后于代码 ----------
// "改动必须同步更新文档"以前只是口头约定。判据：state.md 自带「最后核对」时间戳，
// 代码自带最后提交时间；代码更新则文档落后。
// 只看改行为的路径（packages/ 与插件 index.js）——文档自己的提交不能把文档比旧。
// 插件仓库的路径在文件头按 ROOT 推出来（PLUGIN_REPO / PLUGIN_ENTRY）。
// 不在这里再写一份：同一件事有两个常量，改一个忘一个是迟早的事——那正是 11-24 搬家之后
// 三条路径各自写死、各自失效的由来。
function lastCodeCommit(repo, paths) {
  const out = spawnSync('git', ['log', '-1', '--format=%cI', '--', paths], { cwd: repo, encoding: 'utf8' });
  return out.status === 0 ? out.stdout.trim() : '';
}
const stateDocPath = join(ROOT, 'docs/state.md');
const stamped = existsSync(stateDocPath)
  ? /最后核对：\*\*(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})\*\*/.exec(readFileSync(stateDocPath, 'utf8'))
  : null;
if (!stamped) {
  add('WARN', '文档', 'state.md 缺 `最后核对：**YYYY-MM-DD HH:MM**` 时间戳，无法判断是否落后于代码');
} else {
  const docAt = Date.parse(`${stamped[1]}T${stamped[2]}:00`);
  const newest = [
    ['core', lastCodeCommit(ROOT, 'packages')],
    ['plugin', lastCodeCommit(PLUGIN_REPO, 'index.js')],
  ]
    .filter(([, at]) => at)
    .map(([name, at]) => [name, Date.parse(at)])
    .filter(([, at]) => Number.isFinite(at))
    .sort((a, b) => b[1] - a[1])[0];
  if (!newest) {
    add('WARN', '文档', '取不到代码最后提交时间，跳过文档新鲜度检查');
  } else if (newest[1] > docAt + 60_000) {
    add(
      'FAIL',
      '文档',
      `state.md 核对于 ${stamped[1]} ${stamped[2]}，但 ${newest[0]} 代码在 ${new Date(newest[1]).toISOString()} 之后还改过 —— 文档落后于代码`,
    );
  } else {
    add('PASS', '文档', `state.md 与代码同步（核对 ${stamped[1]} ${stamped[2]}）`);
  }
}

// 时间炸弹：测试里写死的日期，超过 30 天就会变成"过去"
const FIXTURE_MAX_AGE_MS = 30 * 86_400_000;
const staleFixtures = [];
for (const f of walk(join(ROOT, 'packages/core/test'), '.test.ts')) {
  const text = readFileSync(f, 'utf8');
  for (const m of text.matchAll(/Date\.parse\('(\d{4}-\d{2}-\d{2})/g)) {
    const at = Date.parse(m[1]);
    if (Number.isFinite(at) && Date.now() - at > FIXTURE_MAX_AGE_MS) {
      staleFixtures.push(`${relative(ROOT, f)}: ${m[1]}`);
    }
  }
}
if (staleFixtures.length > 0) {
  add('WARN', '测试', `${staleFixtures.length} 处写死的日期已超过 30 天，确认是否仍在断言"未来"`, staleFixtures.join('; '));
} else {
  add('PASS', '测试', '测试里没有过期 30 天以上的固定日期');
}

// ---------- 5. 工作区 ----------
const git = spawnSync('git', ['status', '--short'], { cwd: ROOT, encoding: 'utf8' });
if (git.status === 0) {
  const lines = git.stdout.trim().split('\n').filter(Boolean);
  if (lines.length === 0) add('PASS', '工作区', '干净');
  else {
    const untrackedDocs = lines.filter((l) => l.startsWith('??') && l.includes('.md')).length;
    add('WARN', '工作区', `${lines.length} 项未提交${untrackedDocs ? `（其中 ${untrackedDocs} 个新文档）` : ''}`, lines.join('; '));
  }
}

// 代码/文档同步：改了 packages/ 却没改 docs/ 的 commit。
// 2026-10-31 加：连续两天出现"代码改完、文档还停在旧结论"，靠记性防不住。
// WARN 而非 FAIL：纯重构确实可以不碰文档，但漂移必须可见。
function runGit(args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
}

const LOG_DEPTH = 10;
const logOut = runGit(['log', `-${LOG_DEPTH}`, '--name-only', '--pretty=format:%x01']);
if (logOut) {
  const commits = [];
  let cur = null;
  for (const line of logOut.split('\n')) {
    if (line.includes('\x01')) {
      cur = [];
      commits.push(cur);
    } else if (cur && line.trim()) {
      cur.push(line.trim());
    }
  }
  const drifted = commits.filter((files) => {
    const hasCode = files.some((f) => f.startsWith('packages/'));
    const hasDocs = files.some((f) => f.startsWith('docs/'));
    return hasCode && !hasDocs;
  });
  if (drifted.length > 0) {
    add(
      'WARN',
      '同步',
      `最近 ${commits.length} 个 commit 里有 ${drifted.length} 个改了 packages/ 但没改 docs/`,
      '文档和代码放同一个 commit，别事后补',
    );
  } else {
    add('PASS', '同步', `最近 ${commits.length} 个 commit 的代码与文档改动同步`);
  }
}

// 提交前就能看到：工作区里代码动了、文档没动
if (git.status === 0) {
  const dirty = git.stdout.trim().split('\n').filter(Boolean);
  const dirtyCode = dirty.some((l) => l.includes('packages/'));
  const dirtyDocs = dirty.some((l) => l.includes('docs/'));
  if (dirtyCode && !dirtyDocs) {
    add('WARN', '同步', '工作区里 packages/ 有改动，但 docs/ 没有——是不是该更新的文档还没更新？');
  }
}

// ---------- 6. 结构漂移（原 review.mjs，已合并） ----------
// 为什么在这里：检查项按"一件事一个入口"组织。文档检查、规模检查、结构漂移检查
// 都在这个脚本里；再开第二个"整体 review"脚本，只会让两处结论互相打架（已经发生过一次）。
const sqliteSrcText = readFileSync(join(ROOT, 'packages/core/src/sqlite.ts'), 'utf8');
const tableNames = [...sqliteSrcText.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]);
const frozen = [];
for (const table of new Set(tableNames)) {
  const writes = [...sqliteSrcText.matchAll(new RegExp(`(INSERT(?: OR \\w+)? INTO ${table}\\b|UPDATE ${table}\\b)`, 'g'))].length;
  const reads = [...sqliteSrcText.matchAll(new RegExp(`FROM ${table}\\b`, 'g'))].length;
  if (writes === 0) frozen.push(`${table}(无写者)`);
  else if (reads === 0) frozen.push(`${table}(无读者)`);
}
if (frozen.length > 0) add('WARN', '结构', `表只在一边出现：${frozen.join(', ')}`);
else add('PASS', '结构', `${new Set(tableNames).size} 张表的读写都成对`);

if (existsSync(PLUGIN_ENTRY)) {
  const pluginSrc = readFileSync(PLUGIN_ENTRY, 'utf8');
  const queues = [...pluginSrc.matchAll(/const read(\w+)Queue = \(\) => readQueueFile/g)].map((m) => m[1]);
  const sharedIO = /function readQueueFile\(/.test(pluginSrc) && /function writeQueueFile\(/.test(pluginSrc);
  if (sharedIO && queues.length >= 2) add('PASS', '结构', `${queues.length} 条队列共用一套 IO（各自保留 cap/keep 语义）`);
  else add('WARN', '结构', '队列的文件读写各写各的，应共用一套 IO');
}

const renderCount = srcFiles.reduce((n, f) => n + (readFileSync(f, 'utf8').match(/^export function render\w+/gm) ?? []).length, 0);
const parseCount = srcFiles.reduce((n, f) => n + (readFileSync(f, 'utf8').match(/^export function parse\w+/gm) ?? []).length, 0);
add('PASS', '结构', `提示词 ${renderCount} 个渲染器 / ${parseCount} 个解析器`);
if (renderCount > 6) {
  add('WARN', '结构', `${renderCount} 个提示词模板：每加一个判断要同步改闸门与测试，先看能不能并进已有的`);
}

const dbFile = join(process.env.SOULBRIDGE_HOME ?? join(process.env.USERPROFILE ?? '', '.soulbridge'), 'soul.db');
if (existsSync(dbFile)) {
  try {
    const proj = createRequire(import.meta.url)('node:sqlite');
    const db = new proj.DatabaseSync(dbFile, { readOnly: true });
    const rows = db
      .prepare("SELECT type_name, COUNT(*) n FROM facts WHERE status != 'superseded' GROUP BY type_name ORDER BY n DESC")
      .all();
    const singles = rows.filter((r) => r.n === 1).length;
    db.close();
    add('PASS', '结构', `${rows.length} 个事实标签：${rows.slice(0, 6).map((r) => `${r.type_name}${r.n}`).join(' ')}`);
    if (singles > rows.length / 3) add('WARN', '结构', `${singles}/${rows.length} 个标签只用过一次（碎片化）`);
  } catch {
    add('WARN', '结构', '数据库读不了，跳过词汇统计');
  }
}

// ---------- 7. 退场检查（docs/retirements.json） ----------
// 代码审查的结论：同一件事两个表示，是这里最稳定的缺陷生成器（`operations ?? facts`
// 静默丢了一整类事实；distill 与 extract 两个开关让默认安装静默变哑）。
// 所以旧表示必须登记，并且由机器判定它有没有真的退场。
const RETIREMENTS_PATH = join(ROOT, 'docs/retirements.json');
if (!existsSync(RETIREMENTS_PATH)) {
  add('WARN', '退场', '缺少 docs/retirements.json —— 旧表示没有登记，等于没有退场检查');
} else {
  const ledger = JSON.parse(readFileSync(RETIREMENTS_PATH, 'utf8'));
  let doneOk = 0;
  let stillThere = 0;
  let pendingCount = 0;
  const debt = [];
  for (const entry of ledger.entries ?? []) {
    const check = entry.check ?? {};
    let present = true;
    if (check.kind === 'table') {
      const writers = [...sqliteSrcText.matchAll(new RegExp(`(INSERT(?: OR \\w+)? INTO ${check.name}\\b|UPDATE ${check.name}\\b)`, 'g'))].length;
      const readers = [...sqliteSrcText.matchAll(new RegExp(`FROM ${check.name}\\b`, 'g'))].length;
      present = check.expect === 'no-writer' ? writers > 0 : readers > 0;
    } else if (check.kind === 'file') {
      present = existsSync(join(ROOT, check.path));
    } else if (check.kind === 'symbol') {
      const target = check.path === 'PLUGIN' ? PLUGIN_ENTRY : join(ROOT, check.path);
      present = existsSync(target) && readFileSync(target, 'utf8').includes(check.pattern);
    }
    if (entry.status === 'done') {
      if (present) add('FAIL', '退场', `已退场的旧表示复活了：${entry.id}（${entry.old}）`);
      else doneOk += 1;
    } else {
      pendingCount += 1;
      debt.push(entry.id);
      if (!present) add('WARN', '退场', `${entry.id} 已经清干净了 —— 把 status 改成 done`);
      else stillThere += 1;
    }
  }
  if (doneOk > 0) add('PASS', '退场', `${doneOk} 项已退场且没有复活`);
  if (pendingCount > 0) add('WARN', '退场', `${stillThere}/${pendingCount} 项技术债仍在：${debt.join(', ')}`);
}

// ---------- 8. 唯一声明（docs/declarations.json） ----------
// 原则：变量、常量、名词、枚举、格式、默认值只在一处声明，其他地方只引用/渲染。
// 这一节找的是"同一批字面量还在别的文件里重复写"——改名时会漏改的那种副本。
const DECLARATIONS_PATH = join(ROOT, 'docs/declarations.json');
if (!existsSync(DECLARATIONS_PATH)) {
  add('WARN', '声明', '缺少 docs/declarations.json —— 唯一声明没有登记，等于没有检查');
} else {
  const declarations = JSON.parse(readFileSync(DECLARATIONS_PATH, 'utf8'));
  let clean = 0;
  for (const entry of declarations.entries ?? []) {
    const declaredIn = entry.declaredIn;
    const isPlugin = declaredIn.startsWith('plugin:');
    // 声明点自己不算副本。这里必须按**解析出来的绝对路径**认自己，不能靠 declaredIn 字符串
    // 和文件路径恰好相等——那只是旧写法（写的是盘符全路径）留下的巧合，一换写法就多报一条。
    const declaredFile = isPlugin ? PLUGIN_ENTRY : join(ROOT, declaredIn);
    const allowed = new Set([declaredIn, declaredFile, ...(entry.allowed ?? [])]);
    // 声明点在哪个仓库，用前缀写明（`plugin:` = 插件的 index.js），不拿盘符当标记：
    // 盘符随仓库搬家而变，`startsWith('D:')` 一搬家就静默扫回 core，插件侧的声明从此没人查。
    const scan = isPlugin ? [PLUGIN_ENTRY] : srcFiles;
    const copies = scan
      .map((file) => relative(ROOT, file).replace(/\\/g, '/') && file)
      .filter((file) => existsSync(file))
      .filter((file) => {
        const rel = file.replace(/\\/g, '/').replace(`${ROOT.replace(/\\/g, '/')}/`, '');
        if (allowed.has(rel) || allowed.has(file)) return false;
        return readFileSync(file, 'utf8').includes(entry.literal);
      })
      .map((file) => file.replace(/\\/g, '/').replace(`${ROOT.replace(/\\/g, '/')}/`, '').split('/').pop());
    if (copies.length === 0) {
      clean += 1;
    } else if (entry.mode === 'fail') {
      add('FAIL', '声明', `${entry.what} 在 ${copies.length} 处重复写：${copies.join(', ')}`);
    } else {
      add('WARN', '声明', `${entry.what} 有 ${copies.length} 处副本：${copies.join(', ')} —— 应改成引用唯一声明`);
    }
  }
  if (clean > 0) add('PASS', '声明', `${clean} 项只有一处声明`);
}

// ---------- 9. config 只放定义（代码只做解码） ----------
// 约定：packages/core/src/config/ 下的文件只能有数据和类型——不能有函数、分支、循环。
// 定义集中到 config，解码（渲染、校验、SQL 绑定）留在代码里；这条检查防止
// "顺手在配置里写个 helper"——那会让定义文件变成第二个逻辑层。
const CONFIG_DIR = join(ROOT, 'packages/core/src/config');
if (!existsSync(CONFIG_DIR)) {
  add('WARN', '配置', '没有 packages/core/src/config/ —— 定义还散在代码里');
} else {
  const configFiles = walk(CONFIG_DIR, '.ts');
  const offenders = [];
  for (const file of configFiles) {
    const text = readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    if (/\bfunction\b|\bif\s*\(|\bfor\s*\(|\bwhile\s*\(|\bswitch\s*\(|\breturn\b/.test(text)) {
      offenders.push(relative(ROOT, file));
    }
  }
  if (offenders.length > 0) {
    add('FAIL', '配置', `config 里出现逻辑（只能有数据和类型）：${offenders.join(', ')}`);
  } else {
    add('PASS', '配置', `${configFiles.length} 个定义文件只有数据，解码在代码里`);
  }
}

// ---------- 9.5 边界：谁做语义判断（ADR 0027） ----------
// 能被机器查的不是"这个判断是不是语义的"，而是它留下的痕迹：
//   1. 值域只在一处声明（domains.ts / status.ts / dimensions.ts）
//   2. 语义字段不得有默认值——默认值就是一个决定，决定属于模型或调用方
//   3. 库里的值必须落在值域内（历史脏数据只报警，不判死）
const DOMAINS_DECLARED = {
  'entity-types': 'packages/core/src/config/domains.ts',
  'holder-domain': 'packages/core/src/config/domains.ts',
  'slot-entity-marker': 'packages/core/src/config/domains.ts',
  'fact-status': 'packages/core/src/config/status.ts',
  'fact-source': 'packages/core/src/config/status.ts',
  'at-precision': 'packages/core/src/config/status.ts',
};
const declarationsPath = join(ROOT, 'docs/declarations.json');
let declaredIds = new Set();
if (existsSync(declarationsPath)) {
  try {
    const parsed = JSON.parse(readFileSync(declarationsPath, 'utf8'));
    declaredIds = new Set((parsed.entries ?? []).map((entry) => entry.id));
  } catch {
    /* reported elsewhere */
  }
}
const missingDomains = Object.entries(DOMAINS_DECLARED)
  .filter(([id, file]) => !declaredIds.has(id) || !existsSync(join(ROOT, file)))
  .map(([id]) => id);
if (missingDomains.length > 0) {
  add('WARN', '边界', `值域未登记或声明文件缺失：${missingDomains.join(', ')}`);
} else {
  add('PASS', '边界', `${Object.keys(DOMAINS_DECLARED).length} 个值域各有一处声明`);
}

// 语义默认值：函数参数里给 entity/holder/source/precision 兜默认值，等于代码替模型决定。
const semanticDefaults = [];
for (const file of walk(join(ROOT, 'packages/core/src'), '.ts')) {
  const rel = relative(ROOT, file);
  if (rel.startsWith('packages/core/src/config/')) continue;
  const text = readFileSync(file, 'utf8').split('\n');
  text.forEach((line, index) => {
    // A default parameter, not a comparison: `=== 'self'` must not be flagged.
    if (/(?<![=!<>])=\s*'(person|thing|place|self|world|told|experienced|inferred)'\s*[,)]/.test(line)) {
      semanticDefaults.push(`${rel}:${index + 1}`);
    }
  });
}
if (semanticDefaults.length > 0) {
  add('WARN', '边界', `${semanticDefaults.length} 处语义字段带默认值（默认值是一个决定）`, semanticDefaults.slice(0, 4).join(', '));
} else {
  add('PASS', '边界', '语义字段没有默认值');
}

// 库内值域（历史脏数据）：没有库时跳过，CI 不依赖它。
const liveDb = process.env.SOULBRIDGE_HOME
  ? join(process.env.SOULBRIDGE_HOME, 'soul.db')
  : join(process.env.USERPROFILE ?? '', '.soulbridge', 'soul.db');
if (existsSync(liveDb)) {
  try {
    const sqlite = createRequire(import.meta.url)('node:sqlite');
    const db = new sqlite.DatabaseSync(liveDb, { readOnly: true });
    const holders = db.prepare('SELECT DISTINCT holder FROM facts').all().map((row) => String(row.holder));
    const entityIds = new Set(db.prepare('SELECT id FROM entities').all().map((row) => String(row.id)));
    const badHolders = holders.filter((holder) => !['world', 'self'].includes(holder) && !entityIds.has(holder));
    const encoded = db
      .prepare('SELECT name, id FROM entities')
      .all()
      .filter((row) => String(row.id).includes(encodeURIComponent(String(row.name))));
    const notes = [];
    if (badHolders.length > 0) notes.push(`holder 域外值 ${badHolders.length} 种`);
    if (encoded.length > 0) notes.push(`实体 id 里编码了名字 ${encoded.length} 个`);
    if (notes.length > 0) add('WARN', '边界', `库内值域：${notes.join('，')}（历史数据，不是代码错误）`);
    else add('PASS', '边界', '库内值均落在值域内');
    db.close();
  } catch (error) {
    add('WARN', '边界', `库内值域未检查：${error instanceof Error ? error.message : String(error)}`);
  }
} else {
  add('INFO', '边界', '没有本地库，跳过库内值域检查');
}


// ---------- 10. 代码质量（docs/code-quality.md 里能机械查的部分） ----------
// 只查"判定明确"的规则。品味、设计、耦合这些留给人审清单——假装机器能全查，
// 只会让人相信一个假的绿灯。
const QUALITY_LIMITS = { functionLines: 60, params: 4 };
const noDoc = [];
const tooLong = [];
const manyParams = [];
const anyTypes = [];
const consoleLogs = [];
for (const file of srcFiles) {
  const rel = relative(ROOT, file);
  const text = readFileSync(file, 'utf8');
  for (const line of text.split('\n')) {
    if (line.includes('console.log(')) consoleLogs.push(rel);
    if (/: any\b/.test(line)) anyTypes.push(rel);
  }
  // 缩进 0 的 function 声明 = 顶层函数；往回找最近的 /** 判断有没有说明。
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!/^export (async )?function \w+/.test(line)) continue;
    const name = /function (\w+)/.exec(line)?.[1] ?? '';
    // 说明可以是 JSDoc（/** … */）或紧邻的一行注释（// …）；空行不影响。
    let hasDoc = false;
    for (let back = i - 1; back >= 0; back -= 1) {
      const previous = lines[back].trim();
      if (previous === '') continue;
      if (previous.endsWith('*/') || previous.startsWith('*') || previous.startsWith('//')) hasDoc = true;
      break;
    }
    if (!hasDoc) noDoc.push(`${rel}: ${name}`);
    // 函数体长度与参数个数
    const header = line;
    const params = /\(([^)]*)\)/.exec(header)?.[1] ?? '';
    if (params.split(',').filter((p) => p.trim()).length > QUALITY_LIMITS.params) manyParams.push(`${rel}: ${name}`);
    let depth = 0;
    let bodyLines = 0;
    for (let j = i; j < lines.length; j += 1) {
      depth += (lines[j].match(/\{/g) ?? []).length - (lines[j].match(/\}/g) ?? []).length;
      bodyLines += 1;
      if (depth === 0 && j > i) break;
    }
    // 只看函数体，不算前面的 JSDoc：100 行是硬上限，60 是建议值。
    if (bodyLines > 100) tooLong.push(`${rel}: ${name} (${bodyLines} 行)`);
  }
}
if (noDoc.length > 0) add('WARN', '质量', `${noDoc.length} 个导出函数没有说明（名字之外要写清边界）：${noDoc.slice(0, 5).join('; ')}`);
else add('PASS', '质量', '所有导出函数都有说明文档');
if (tooLong.length > 0) add('WARN', '质量', `${tooLong.length} 个函数超过 100 行：${tooLong.slice(0, 5).join('; ')}`);
if (manyParams.length > 0) add('WARN', '质量', `${manyParams.length} 个函数参数超过 ${QUALITY_LIMITS.params} 个：${manyParams.slice(0, 5).join('; ')}`);
const uniqueAny = [...new Set(anyTypes)];
if (uniqueAny.length > 0) add('WARN', '质量', `${uniqueAny.length} 个文件用了 : any：${uniqueAny.join(', ')}`);
const uniqueLog = [...new Set(consoleLogs)];
if (uniqueLog.length > 0) add('WARN', '质量', `${uniqueLog.length} 个文件直接 console.log：${uniqueLog.join(', ')}`);
if (tooLong.length === 0 && manyParams.length === 0 && uniqueAny.length === 0 && uniqueLog.length === 0) {
  add('PASS', '质量', '函数长度、参数个数、any、console.log 均无违规');
}

// ---------- 11. 差异体检：机械编辑/编码损坏的痕迹 ----------
// 这些痕迹只有一种来源：用字符串替换或重定向改代码，而不是用 edit。
// 三次真实事故都是这样发生的：字面 \n 写进源码、GBK 读成 UTF-8 写回、BOM 丢失。
// 检查只看**这次改动的行**，所以不会淹没在历史里。
const damage = [];
try {
  const diff = spawnSync('git', ['diff', '--unified=0', 'HEAD'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const text = diff.stdout ?? '';
  for (const raw of text.split('\n')) {
    if (!raw.startsWith('+') || raw.startsWith('+++')) continue;
    const line = raw.slice(1);
    if (line.includes('\uFFFD')) damage.push(`U+FFFD 替换字符：${line.trim().slice(0, 70)}`);
    // Written as escapes so this check does not match its own source line.
    if (/[\u951b\u9286\u9225]|\u9532\u65a4\u62f7/.test(line)) {
      damage.push(`编码损坏（GBK 被当 UTF-8）：${line.trim().slice(0, 70)}`);
    }
    // 注释里出现字面 \n 后跟代码 token：替换时想插换行，实际写进了反斜杠和 n。
    if (/\/\/.*\\n\s*(const|let|var|function|if|return|await|else|for|while|export)\b/.test(line)) {
      damage.push(`注释里出现字面 \\n：${line.trim().slice(0, 70)}`);
    }
  }
} catch {
  damage.push('无法运行 git diff（不是 git 仓库？）');
}
if (damage.length > 0) {
  add(
    'FAIL',
    '体检',
    `${damage.length} 行有机械编辑损坏的痕迹 —— 改代码请用 edit/write 工具：` +
      damage.slice(0, 3).join(' | '),
  );
} else {
  add('PASS', '体检', '这次改动的行没有替换/编码损坏的痕迹');
}

// ---------- 12. 写死的绝对路径 ----------
// 搬仓库 / 换机器之后，写死的盘符路径只有两种结局：
//   ① 指向不存在的路径 —— 会当场炸，自己会喊；
//   ② 指向一个还没删的旧副本 —— 一切正常，永远不喊，直到旧副本被删那天静默失效。
// ② 真的发生过（插件行数预算、整体 review 计数都指着旧副本的 D:，删了就双双恒绿）。
// 所以判据不是"指向的位置存不存在"——那恰好抓不到 ②：今天 ② 是存在的、是绿的。
// 判据是**代码里不该出现绝对路径**：它编码的是"这台机器此刻长这样"，而代码要跟着仓库走。
// 扫可执行脚本，不扫 .md（文档里的路径是记录，不是配置）；注释行跳过。
// 确实必须指向仓库外时，在那一行写 path-check:external 并说明为什么——0 处使用时它是压力阀，不是后门。
const pathScanFiles = [];
for (const dir of [join(ROOT, 'scripts'), join(ROOT, 'packages')]) {
  if (!existsSync(dir)) continue;
  for (const ext of ['.mjs', '.ps1', '.cmd', '.sh']) {
    pathScanFiles.push(...walk(dir, ext).filter((f) => !/node_modules|_scratch/.test(f)));
  }
}
const DRIVE_LITERAL = /['"`]([A-Za-z]:[\\/][^'"`\r\n]*)['"`]/g;
const hardcodedPaths = [];
for (const file of pathScanFiles) {
  const rel = file.replace(/\\/g, '/').replace(`${ROOT.replace(/\\/g, '/')}/`, '');
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      const trimmed = line.trim();
      if (/^(\/\/|\*|#|rem\s)/i.test(trimmed)) return;
      if (line.includes('path-check:external')) return;
      for (const match of line.matchAll(DRIVE_LITERAL)) {
        // 存在与否只写进细节，不进判据：存在的那几处才最危险（安静地用着旧副本）。
        hardcodedPaths.push(`${rel}:${index + 1} → ${match[1]} ${existsSync(match[1]) ? '[存在]' : '[不存在]'}`);
      }
    });
}
if (hardcodedPaths.length === 0) {
  add('PASS', '路径', `可执行脚本里没有写死的绝对路径（${pathScanFiles.length} 个文件）`);
} else {
  add(
    'FAIL',
    '路径',
    `${hardcodedPaths.length} 处写死的绝对路径 —— 改成从 ROOT / homedir 推出来，或标 path-check:external`,
    `${hardcodedPaths.slice(0, 6).join(' | ')}${hardcodedPaths.length > 6 ? ` | …还有 ${hardcodedPaths.length - 6} 处` : ''}（标 [存在] 的最危险：它安静地用着旧副本）`,
  );
}

// ---------- 13. Dev profile：agent 该跑什么、别动什么 ----------
// AGENTS.md 的 `## Dev profile` 是给 agent 读的四行约定。它烂掉的方式不是写错，是**过时**：
// 脚本改名、目录搬走、命令换成 npm script，profile 还是"看起来像那么回事"。
// 这和 §12 是同一类病（安静的旧事实），只是对象从代码换成文档。
// 所以这里不核对措辞，只核对两件能证伪的事：四个键都在且有值，行内提到的仓库路径与脚本真实存在。
// 不核对"命令跑得通"——merge-gate 里就有 health-check 自己，跑一次会递归。
const DEV_KEYS = ['quick-test', 'merge-gate', 'high-risk', 'do-not-edit'];
const agentsText = existsSync(agentsPath) ? readFileSync(agentsPath, 'utf8') : '';
const devStart = agentsText.indexOf('\n## Dev profile');
if (devStart < 0) {
  add('FAIL', 'dev-profile', 'AGENTS.md 缺 `## Dev profile` 段 —— agent 只能靠猜测试命令和高危文件');
} else {
  const devRest = agentsText.slice(devStart + 1);
  const devEnd = devRest.indexOf('\n## ', 1);
  const devBlock = devEnd < 0 ? devRest : devRest.slice(0, devEnd);
  const missingKeys = DEV_KEYS.filter((key) => !new RegExp(`^- ${key}:\\s*\\S`, 'm').test(devBlock));
  // 行内反引号里的仓库路径：去掉尾部 glob / 斜杠后判断存在；`~` 开头指向本机外部，不在这里判。
  const spans = [...devBlock.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
  const broken = [];
  let checkedPaths = 0;
  for (const span of spans) {
    for (const token of span.split(/[\s;,+]+/)) {
      if (!token.includes('/') || token.startsWith('~') || token.startsWith('http')) continue;
      const probe = token.replace(/\/?\*\*?$/, '').replace(/\/$/, '');
      if (!probe) continue;
      checkedPaths += 1;
      if (!existsSync(resolve(ROOT, probe))) broken.push(token);
    }
  }
  if (missingKeys.length > 0) {
    add('FAIL', 'dev-profile', `Dev profile 缺键或值为空：${missingKeys.join(', ')}`);
  } else if (broken.length > 0) {
    add(
      'FAIL',
      'dev-profile',
      `Dev profile 指向了不存在的路径/脚本：${[...new Set(broken)].join(', ')}`,
      '改脚本名或搬目录时，同一次改动里改 AGENTS.md 的 Dev profile（否则它就是一张过期的地图）',
    );
  } else {
    add('PASS', 'dev-profile', `Dev profile 四个键齐全，${checkedPaths} 处仓库路径/脚本都在（旧路径会在这里变红）`);
  }
}

// ---------- 14. 跨仓库 steering 副本 ----------
// 模板和副本住在不同仓库，§4.6.2 只比得了本仓库这一对；跨仓库没有哪条 hook 能同时看见两边，
// 于是「模板加了第 51 条、副本还停在 50」会安静地漂。副本在 AGENTS.md 里声明自己跟随哪个模板
// （`<!-- steering-sync: … -->`），这里按声明去比编号。没声明的仓库跳过——dsh-src、webhtv 各有
// 自己一套规则，硬比只会制造假警报。本机没有同级仓库时也算过：那是环境差异，不是仓库状态。
const syncScript = join(ROOT, 'scripts', 'check-steering-sync.mjs');
if (!existsSync(syncScript)) {
  add('WARN', 'steering', '缺 scripts/check-steering-sync.mjs —— 跨仓库副本无法核对');
} else {
  const syncOut = spawnSync(process.execPath, [syncScript], { cwd: ROOT, encoding: 'utf8' });
  const syncLines = (syncOut.stdout ?? '').trim().split('\n').filter(Boolean);
  const syncSummary = (syncLines.at(-1) ?? '').replace(/^合计：/, '');
  if (syncOut.status === 0) {
    add('PASS', 'steering', `跨仓库副本与模板同步（${syncSummary}）`);
  } else {
    const syncDetail = syncLines.filter((line) => line.startsWith('✗')).join('; ');
    add('FAIL', 'steering', `跨仓库副本与模板分叉：${syncSummary}`, syncDetail);
  }
}

// ---------- 15. 工具清单与 @tool 契约一致 ----------
// 清单是生成的（docs/state.md 里的 BEGIN/END 块）；契约头改了没重跑生成器 → FAIL。
// 生成器在工作区根 tool/，独立克隆没有它时只 WARN，不阻断（那是环境差异，不是仓库状态）。
const toolIndex = resolve(ROOT, '..', 'tool', 'generate-tool-index.mjs');
if (!existsSync(toolIndex)) {
  add('WARN', 'tools', '工作区共享生成器不在（独立克隆时正常）—— 跳过工具清单对账');
} else {
  const toolOut = spawnSync(process.execPath, [toolIndex, '--check', '--project', 'soulbridge'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  const toolLines = `${toolOut.stdout ?? ''}\n${toolOut.stderr ?? ''}`
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const toolFail = toolLines.filter((line) => line.startsWith('FAIL'));
  if (toolOut.status === 0) {
    add('PASS', 'tools', '工具清单与 @tool 契约一致');
  } else {
    add(
      'FAIL',
      'tools',
      '工具清单与 @tool 契约不一致（跑 node ../tool/generate-tool-index.mjs --write）',
      toolFail.slice(0, 4).join('; '),
    );
  }
}

// ---------- 输出 ----------
const order = { FAIL: 0, WARN: 1, PASS: 2 };
const icon = { FAIL: '✗', WARN: '!', PASS: '✓' };
for (const r of results.sort((a, b) => order[a.level] - order[b.level])) {
  console.log(`${icon[r.level]} [${r.area}] ${r.message}`);
  if (r.detail) console.log(`    ${r.detail}`);
}
const fails = results.filter((r) => r.level === 'FAIL').length;
const warns = results.filter((r) => r.level === 'WARN').length;
console.log(`\n合计：${fails} FAIL / ${warns} WARN / ${results.length - fails - warns} PASS`);

// Machine-readable gate for the deploy script.
//
// Matching the output text was wrong twice over: the glyph '✗' is not ASCII, and PowerShell
// 5.1 decodes child output with the system code page, so a regex over the text matched a PASS
// line and refused a clean deploy. A caller that needs a yes/no gets an exit code instead.
if (process.argv.includes('--gate=review')) {
  const reviewRed = results.some((r) => r.level === 'FAIL' && r.area === 'review');
  console.error(reviewRed ? 'REVIEW-GATE: fail' : 'REVIEW-GATE: ok');
  process.exit(reviewRed ? 1 : 0);
}
process.exit(fails > 0 ? 1 : 0);
