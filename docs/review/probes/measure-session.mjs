// @tool review-session
// @tool desc 盲审测量：按 zstd 帧拆会话历史，量每个注入块内部各标签的字符数与占比
// @tool when 想知道"每轮到底往上下文里塞了什么、哪个块最大"时
import { readFileSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';
import { homedir } from 'node:os';
import { join } from 'node:path';

const sid = process.argv[2];
if (!sid) { console.error('usage: node measure-session.mjs <session-id>'); process.exit(2); }
const file = join(homedir(), '.dsh', 'sessions', '--E-git-workspace-repos--', sid, 'session.v4.jsonl.zstd');
const buf = readFileSync(file);

const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const starts = [];
for (let i = 0; i + 4 <= buf.length; i++) if (buf.subarray(i, i + 4).equals(magic)) starts.push(i);
const recs = [];
for (let k = 0; k < starts.length; k++) {
  try {
    const text = zstdDecompressSync(buf.subarray(starts[k], starts[k + 1] ?? buf.length)).toString('utf8');
    for (const line of text.split('\n')) if (line.trim()) { try { recs.push(JSON.parse(line)); } catch { /* skip */ } }
  } catch { /* tail frame */ }
}
const TAGS = ['handoff', 'related', 'catalog', 'profile', 'rules', 'memories', 'about', 'about-now', 'time-window'];
const blocks = [];
for (const rec of recs) {
  const msg = rec?.data ?? rec?.message ?? rec;
  if (!Array.isArray(msg?.content)) continue;
  for (const part of msg.content) {
    if (part?.type !== 'text' || typeof part.text !== 'string') continue;
    if (!/^\s*</.test(part.text)) continue;
    const sizes = {};
    for (const tag of TAGS) {
      let total = 0;
      const re = new RegExp(`<${tag}[\\s>][\\s\\S]*?</${tag}>`, 'g');
      for (const m of part.text.matchAll(re)) total += m[0].length;
      if (total) sizes[tag] = total;
    }
    blocks.push({ chars: part.text.length, sizes });
  }
}
const pct = (arr, q) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null; };
const out = [`# 会话注入块测量`, `会话 ${sid}`, `帧 ${starts.length}，记录 ${recs.length}，注入块 ${blocks.length}`, ''];
const chars = blocks.map((b) => b.chars);
out.push('## 注入块总量', `p50=${pct(chars, 0.5)} p90=${pct(chars, 0.9)} p95=${pct(chars, 0.95)} max=${Math.max(...chars)} total=${chars.reduce((a, b) => a + b, 0)}`, '');
const sums = {};
for (const b of blocks) for (const [t, n] of Object.entries(b.sizes)) sums[t] = (sums[t] ?? 0) + n;
const grand = chars.reduce((a, b) => a + b, 0);
out.push('## 各标签合计（占注入总量）');
for (const [t, n] of Object.entries(sums).sort((a, b) => b[1] - a[1])) out.push(`- ${t}: ${n}（${(100 * n / grand).toFixed(1)}%）`);
out.push('');
out.push('## 最近 10 块明细');
for (const b of blocks.slice(-10)) {
  out.push(`- 总 ${b.chars} | ${Object.entries(b.sizes).map(([t, n]) => `${t}=${n}`).join(' ')}`);
}
console.log(out.join('\n'));
