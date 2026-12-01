// @tool name: sb-seed-profile
// @tool desc: 把关于人的判断排队等合并，排除已经派生的行
// @tool when: 画像行太多、要做一次维度内合并时
// @tool cmd: node scripts/seed-profile.mjs --dry-run
// @tool kind: data

/**
 * Queue the judgments about the person for merging (ADR 0033).
 *
 * They are written one per turn, so after a while there are dozens that say almost
 * the same thing. Merging compresses them into a handful, and each merged line keeps
 * the ids it came from so a reader can walk back.
 *
 * Derived lines (those that cite a source) are excluded by default: re-merging a
 * compression is cascading compression and produces thinner lines than the set it
 * came from. Each queued item carries its dimension so the merge can be cut along
 * dimensions instead of welding unrelated judgments in one call.
 *
 *   node scripts/seed-profile.mjs --dry-run
 *   node scripts/seed-profile.mjs --apply
 *   node scripts/seed-profile.mjs --apply --include-superseded   # re-test after a bad merge
 *   node scripts/seed-profile.mjs --apply --include-merged       # deliberately re-compress
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';

const HOME = process.env.SOULBRIDGE_HOME ?? join(homedir(), '.soulbridge');
const apply = process.argv.includes('--apply');
const includeSuperseded = process.argv.includes('--include-superseded');
const onlySuperseded = process.argv.includes('--only-superseded');
const includeMerged = process.argv.includes('--include-merged');
if (!apply && !process.argv.includes('--dry-run')) {
  console.error('pass --dry-run or --apply');
  process.exit(2);
}

const db = new DatabaseSync(join(HOME, 'soul.db'), { readOnly: true });
const statuses = db
  .prepare("SELECT status, COUNT(*) AS n FROM facts WHERE type_name = '画像' GROUP BY status")
  .all();
console.log(`profile rows by status: ${statuses.map((row) => `${row.status}=${row.n}`).join(' ')}`);

// Derived means "cites a source": a merged line is derived whether or not an older
// writer left the 合并 marker on it.
const notDerived = includeMerged
  ? ''
  : "AND NOT EXISTS (SELECT 1 FROM fact_slots s WHERE s.fact_id = facts.id AND s.slot IN ('来源','合并'))";
const scope = onlySuperseded
  ? "AND status = 'superseded'"
  : includeSuperseded
    ? ''
    : "AND status != 'superseded'";
const rows = db
  .prepare(
    `SELECT id, statement,
            (SELECT s.value_text FROM fact_slots s WHERE s.fact_id = facts.id AND s.slot = '维度' LIMIT 1) AS dimension
     FROM facts WHERE type_name = '画像' ${scope} ${notDerived} ORDER BY created_at LIMIT 60`,
  )
  .all();
db.close();

console.log(`profile items to merge: ${rows.length}`);
const queueFile = join(HOME, 'pending-profile.json');
let existing = [];
if (existsSync(queueFile)) {
  try {
    const parsed = JSON.parse(readFileSync(queueFile, 'utf8'));
    if (Array.isArray(parsed)) existing = parsed;
  } catch {
    existing = [];
  }
}
const seen = new Set(existing.map((item) => item.id));
const items = rows
  .filter((row) => !seen.has(String(row.id)))
  // The dimension travels with the judgment: the merge is cut along it, and an
  // unlabelled item is reported rather than guessed.
  .map((row) => ({ id: String(row.id), statement: String(row.statement), dimension: row.dimension ?? '' }));

if (apply) {
  writeFileSync(queueFile, JSON.stringify([...existing, ...items].slice(0, 200), null, 2), 'utf8');
  console.log(`queued ${items.length} (total ${existing.length + items.length})`);
} else {
  console.log(`would queue ${items.length}`);
}
