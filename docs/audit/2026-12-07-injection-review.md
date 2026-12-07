# 注入内容整体审计（2026-12-07）

> 审计对象：插件每轮塞进模型上下文的全部块，以及它们的措辞、指令、体积。
> 取数时刻：**2026-12-07 21:02 +08:00**。样本：`~/.soulbridge/trace.jsonl` 518 个 `inject` 事件 + `soul.db` 的 `turns` 表 + 两个仓的渲染代码。
> 复算：`node _scratch/audit-reinject.mjs`、`node _scratch/audit-worst.mjs`、`node _scratch/audit-turns.mjs`。
> 作者：小灵（读实现与数据后写，非记忆复述）。

## 一、结论先说

**问题不在"格式没统一"，而在三件事：体积没有上限、说明互相打架、标记漏了两块。**

| 症结 | 量级 | 后果 |
|---|---|---|
| `<related>` 的用户侧不设上限 | p95 **35,825** 字符，max **99,650**，占注入 **88–97%** | 一次长粘贴之后每轮都在重注 |
| 同一会话的轮次会被注回同一会话 | 456 次，204 次注入里同时含本会话与跨会话 | 模型已有的原文被重复塞一遍 |
| 三份说明、两种目的、同一副长相 | `<source-notes>` 一轮 3 份；`<rules>` 与 `<catalog>` 都是 `- 句子` | 分不清"要求"与"索引" |

## 二、块清单（12 块 + 说明）

| # | 块 | 位置 | 行语法 | 带 id | 区分"我:（推断）" | 上限 | trace |
|---|---|---|---|---|---|---|---|
| 1 | `<soul>` | core `context.ts:59` | 散文 | — | — | 固定 | 无 |
| 2 | `<style>` | core `context.ts:64` | `- 句子` | — | — | ≤5 条 | 无 |
| 3 | `<affect>` | core `context.ts:74-76` | `- 句子` | ✗ | — | 160 字符，超了整块丢 | 无 |
| 4 | `<memories>` | core `context.ts:142` | `- {我: }[类型] 句子` | ✗ | ✓ | 1200 字符总预算 | 无 |
| 5 | `<profile>` | plugin `:1223` | `- 句子` | ✗（`used` 里有，行上没有） | **✗** | ≤8 | `profile` |
| 6 | `<catalog>` | plugin `:1164` | `- [id] 索引句` | ✓ | — | 20 行 | `catalog` |
| 7 | `<about>` | plugin `:1049,1055` | `- {我: }[id] 句子（时间）` + `- 未闭合：…` | ✓ | ✓ | 5（1 最早 + 4 最近） | 无 |
| 8 | `<about-now>` | plugin `:1295` | `- [id] 时间 句子` | ✓ | **✗** | 3 | 仅 `router` |
| 9 | `<time-window>` | plugin `:1208` | `- {我: }[id] 时间 句子` | ✓ | ✓ | 10 | `time_window` |
| 10 | `<related>` | plugin `:1329` | `- [Q] …` / `  [A] …` | ✓（`tp_`） | （角色显式） | 5 对，**Q 侧无上限** | **无** |
| 11 | `<rules fired="…">` | plugin `:1138` | `- 句子` | ✓（属性里） | — | 5 | `rule_fired` |
| 12 | `<handoff>` | plugin `:1386` | 散文 | — | — | — | `handoff` |
| 13 | `<source-notes>` | core `:155`、plugin `:1065`、plugin `:1212` | 两行散文 | — | — | **一轮最多 3 份** | 无 |

同一份"这是我说的话"的说明，声明在 `config/labels.ts:41` 一处（合规），但**渲染点有三个**，彼此不知道对方已经渲染过。

## 三、体积：真正的窟窿在 `<related>`

518 个 `inject` 事件的字符分位（取数时刻同上）：

```
p50  10,784     p75  13,278     p90  20,315
p95  35,825     p99  48,001     max 99,650     mean 12,666
```

按"这一轮有没有注入轮次原文"分组：

```
含 tp_（有 <related>）  455 次，平均 13,954 字符
不含 tp_               63 次，平均  3,369 字符   ← 4.1 倍
```

最大的那一轮（`session-61958070…` turn 33，99,650 字符）拆开看：

```
tp_mxaglv5l_4jaf  本会话  t6493  Q=43,637  A=1,697
tp_mx7rnbpu_0lbi  跨会话  t1706  Q=37,407  A=976
tp_mx039yzp_x1ke  跨会话  t8744  Q=3,152   A=1,454
tp_mwy9kavp_vns3  跨会话  t9     Q=4,781   A=1,555
tp_mx963tfx_x2vc  跨会话  t4455  Q=40      A=2,325
                    Q+A 合计 97,024 字符，占该轮注入 97%
```

**根因两处，都在代码里，都是"没设上限"：**

1. `packages/core/src/index.ts` `recallTurnPairs(query, limit = 5)` → 取 5 对；
2. `packages/core/src/sqlite.ts` 的 `rowToTurnPair` **用户侧原文整段返回**；插件 `:1329` 只对助手侧调了 `digestReply()`（`index.js:859`，按整句截），**用户侧一个字都没截**。

用户轮次长度的分布（1,510 行）：`p50 19 / p90 87 / p99 3,932 / max 51,875`，超过 2,000 字符的有 **44 行**。也就是说：**只要用户贴过一次长文本，之后的每一轮都可能把那段几万字符整段注回去。**

## 四、重复：把本会话自己的话注回本会话

`sqlite.ts` 的 `recallTurnPairs` 查询是：

```sql
SELECT * FROM turns WHERE soul_id = ? AND user_id = ? AND started_at >= ?
ORDER BY started_at DESC LIMIT ?
```

**没有 `session_id` 过滤。** 读取窗口 `RECALL_CANDIDATES = 500`（`sqlite.ts:52`）覆盖所有会话，本会话就在最前面。

实测（518 个 `inject` 事件，逐 id 回查 `turns`）：

```
同一会话的 tp_ id 被注回   456 次
跨会话的 tp_ id            1,815 次
同一次注入里两者都有        204 次
最近 60 行 turns 的分布：本会话 21 行 / 49,176 字符（最大的一份）
```

这在功能上不是"记忆"，是**把模型正在读的对话再塞一遍**。也是之前 cap8/cap40 重测失效的机制原因：`<related>` 里带着当天实验自己的报告。

## 五、指令冲突（逐条给原文）

### C1 一个请它来取，一个叫它别来（已改源码，未发布）

```
<catalog> 尾注   要原话用 soul_detail(id)，按关键词找用 soul_recall。      plugin:1163
soul_detail 描述  只有需要原话、细节或上下文时才调用它——先看一句话就能回答的
                 问题，不要调用。                                        plugin:3549（旧）
```

同一轮上下文里并存，516 次。旧描述已改成"概述丢掉了原话和理由…先取回再答"（工作树未提交）。

### C2 `<rules>` 自称"要求"，正文没有任何词

```js
// Render the fired rules as a requirement block, closest to the reply.     plugin:1131
// ... the block sits closest to the reply and reads as a requirement,      plugin:1336
//     not as background material.
return `<rules fired="${ids}">\n${lines}\n</rules>`;                        plugin:1138
```

渲染出来只有 `- 句子`，**"reads as a requirement" 靠的是位置，文本里一个字都没有。** 而 `<catalog>` 的注释明说"an imperative here would be a second rule layer"（`:1148`），两块目的相反、长相相同（都是 `- 句子`），模型无法区分。

### C3 两块漏了"这是我说的"标记

`<about>` 和 `<time-window>` 都有 `fact.source === 'inferred' ? INFERRED_MARKER : ''`（`:1047`、`:1205`）；**`<about-now>` 没有**（`:1295` 直接把 statement 拼进去），`<profile>` 也没有（`:1223`）。ADR 0035 在这两块失效，且不会触发 `<source-notes>`。

### C4 同一段说明一轮出现 3 次

`<source-notes>` 三个渲染点（core `:155`、plugin `:1065`、`:1212`）。本轮实测收到 3 份。

### C5 `- 未闭合：topic` 没有语义

`<about>` 里混进这一行（`:1055`），全轮没有任何词说明"未闭合"是要去问、还是只是背景。

### C6 同一事实的"时间"有三种位置

```
<about>        - [id] 句子（2026-10-28）    时间在句尾括号
<about-now>    - [id] 2026-10-28 句子       时间在 id 后
<time-window>  - [id] 2026-10-28 句子       时间在 id 后
```

### C7 `<related>` 是唯一没有 trace 的大块

`profile` `catalog` `router` `time_window` `rule_fired` 都有 trace；**占注入 88–97% 的 `<related>` 一条都没有**。它出了什么事，事后无从复原。

### C8 `<profile>` 注释说"always on"，实测这一轮为空

```js
// The profile is ... the only block that is always on, so it goes first    plugin:1218
```

`selectProfileFacts()` 对非核心维度的事实要求 `FACET_TRIGGERS` 命中当前消息才收（`index.js` 内），**本轮 187 条 active profile 事实一条都没进上下文**。注释与行为不一致；是"该命中没命中"还是"设计如此"待查。

## 六、建议修复顺序（按"每单位改动消掉多少风险"排）

| 序 | 动作 | 判据 | 牵动 |
|---|---|---|---|
| 1 | `<related>` 的 Q 侧上限：整单位取舍（抽哪几轮），超过阈值的轮次**整条不注**并在块尾写清"另有 N 轮因过长未注" | p95 从 35,825 降到 <5,000；max <10,000 | 只动插件一处 + 一条测试 |
| 2 | `recallTurnPairs` 排除当前会话 | 同会话 id 被注回 456 → 0 | core 签名加可选 `excludeSessionId`，插件传当前 id |
| 3 | `<related>` 加 trace（对数、字符、来源会话分布） | 该块可复算了 | 插件一处 |
| 4 | 发布描述修正（C1） | 同一轮上下文里不再有互斥指令 | 版本号 + npm + 重装 |
| 5 | `<about-now>` / `<profile>` 补 `我:` 标记（C3） | 两条测试：推断事实进这两块时必须带标记 | 插件两处 + ADR 0035 覆盖声明 |
| 6 | `SOURCE_NOTES` 一轮只出一次（C4） | 计数断言 = 1 | 三处统一到一处聚合 |
| 7 | `<rules>` 补一句框架词（C2），`未闭合` 补一句（C5） | 人工 review | 措辞 |

**不做**：统一行格式（0031）。理由见 `docs/briefs/0031-unified-memory-line.md` §14 与本次审计——体积与重复是 88–97% 的来源，行格式是剩下几个百分点里的记账问题。先修分母。

## 七、未决问题

1. `<profile>` 这一轮为空：是 `FACET_TRIGGERS` 该命中没命中，还是 profile 事实全都不是核心维度？→ 需按维度统计 187 条事实。
2. Q 侧上限取多少：按字符（≤2,000）还是按"是否含代码块/长引用"？抽哪几轮（最近的？最相关的？）——这决定"整单位取舍"的单位是什么。
3. 排除当前会话后，`<related>` 还剩什么。若平均从 13,954 降到 3,000 以下，则"注入变便宜"之后要不要把预算让给 `<profile>`，需要重测。
4. 0031 是否整份作废（而非降级）——取决于第 3 条的结果。
