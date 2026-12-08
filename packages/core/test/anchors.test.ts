/**
 * 常驻通道的唯一数据来源：显式"记住"的事实（槽位 `锚点=是`）。
 *
 * 为什么要有这条判据（docs/review/2026-12-08-v0-design.md §2）：
 * v0 把 8 个注入块换成一个常驻块，它的候选就是这张表。三条不变式：
 *   ① 只有 `锚点=是` 的事实进来（普通观察不进）
 *   ② 已撤回的不进来（与 context() 的读法一致）
 *   ③ 排序确定：confidence 降序，同分按 id 升序——同一份数据每次同一批
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSqlite } from '../src/sqlite.ts';
import { Soul } from '../src/index.ts';

function fixture() {
  const store = openSqlite(':memory:');
  const soul = new Soul({ store, soulId: 's1', userId: 'u1' });
  return { store, soul };
}

/** 直接写事实（不走 rememberExplicit 的近重去重，测试要精确控制置信度）。 */
function anchor(soul: Soul, statement: string, confidence: number): string {
  return soul.recordFact({
    statement,
    source: 'told',
    confidence,
    slots: [{ slot: '锚点', value: { kind: 'text', value: '是' } }],
  }).id;
}

test('anchors: only explicitly remembered facts are resident', () => {
  const { soul } = fixture();
  anchor(soul, '写文件要 UTF-8 无 BOM', 0.7);
  soul.recordFact({ statement: '今天天气不错', source: 'experienced' });
  const anchors = soul.anchors();
  assert.equal(anchors.length, 1);
  assert.match(anchors[0].statement, /UTF-8/);
});

test('anchors: retracted facts do not stay resident', () => {
  const { store, soul } = fixture();
  const oldId = anchor(soul, '用 Set-Content 写文件', 0.7);
  const newId = anchor(soul, '用 WriteAllText 写文件', 0.7);
  assert.equal(soul.anchors().length, 2);
  store.supersedeFact(oldId, newId);
  const anchors = soul.anchors();
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0].id, newId);
});

test('anchors: sorted by confidence desc, then id asc, and capped by limit', () => {
  const { soul } = fixture();
  anchor(soul, '低置信偏好甲', 0.6);
  anchor(soul, '高置信偏好乙', 0.9);
  anchor(soul, '中置信偏好丙', 0.7);
  const anchors = soul.anchors(2);
  assert.equal(anchors.length, 2);
  assert.match(anchors[0].statement, /高置信/);
  assert.match(anchors[1].statement, /中置信/);
  assert.deepEqual(soul.anchors(2).map((f) => f.id), anchors.map((f) => f.id));
});
