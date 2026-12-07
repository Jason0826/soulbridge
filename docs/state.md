# 状态对照表（设计 ↔ 代码 ↔ 实测）

> 用途：**让你能核对我的理解**，而不是听我复述。
> 每一行都有出处：设计在哪、代码在哪、数字怎么来的。
> 权威性：代码 > 本表 > 我的口头总结。发现不一致时，以代码为准并改本表。

最后核对：**2026-12-07 21:05**（**12-07 21:05 注入整体审计**——用户提出"提示词冲突太多、措辞与描述也有问题"，于是把注入内容本身当审计对象，不再只审格式。全文 [audit/2026-12-07-injection-review.md](audit/2026-12-07-injection-review.md)。六条硬读数（取数时刻 21:02，复算 `_scratch/audit-reinject.mjs` / `audit-worst.mjs` / `audit-turns.mjs`）：① **体积没有上限，且窟窿在 `<related>`**——518 个 `inject` 事件 p50 **10,784** / p95 **35,825** / p99 **48,001** / max **99,650** 字符；含 `tp_` 的 455 次平均 13,954，不含的 63 次平均 3,369（差 4.1 倍）；最大那轮 Q+A 占注入 **97%**，其中一条用户原文 **43,637 字符**；根因 `rowToTurnPair` 返回用户侧全文、插件只对助手侧调 `digestReply`。② **同一会话的轮次会被注回同一会话**——`sqlite.ts` 的 `recallTurnPairs` 没有 `session_id` 过滤（读取窗口 `RECALL_CANDIDATES = 500`），实测同一会话 `tp_` id 被注回 **456 次**、204 次注入里同时含本会话与跨会话、最近 60 行 `turns` 里本会话占 21 行 / 49,176 字符；这也是 cap8/cap40 重测失效的机制原因。③ **指令互斥**——`<catalog>` 尾注"要原话用 `soul_detail(id)`" 与 `soul_detail` 工具描述"先看一句话就能回答的问题，不要调用"同轮并存 516 次（描述已改在插件工作树，未提交、未发布）。④ **`<rules fired>` 注释自称"requirement block"，正文只有 `- 句子`**，与明说"不是 decision"的 `<catalog>` 长相相同，模型无从区分要求与索引。⑤ **`<about-now>`(:1295) 与 `<profile>`(:1223) 漏 `我:` 推断标记**（`<about>` 与 `<time-window>` 都有），ADR 0035 在这两块失效。⑥ **`<source-notes>` 三个渲染点（core:155 / plugin:1065 / :1212）一轮出 3 份**；另 `<related>` 是唯一没有 trace 的大块（占 88–97%），事后无从复原。块数更正：**12 块 + 说明**，不是 11——0031 §3.1 漏了 `<affect>`（core:74-76，渲染 `- 句子`、从不带 id）。修复顺序建议见审计 §六（先修体积与重复，不碰统一行格式）：2026-12-07 20:10 复测无效 + 阅读契约**：想验"画像给几条"，cap8 6/6 · cap40 5/6 · capall 6/6 —— **三臂一样，因为这个尺子已经量不出东西了**：`<related>` 读的是 `turns` 表（1,506 条 / 助手文本 273 万字），删掉今天 44 轮自我报告后仍有 **4/6 的题由 `<related>`+`<about>` 承载**，画像块只是"碰巧也在"。要真验画像，case 的答案必须**只**在画像层、turn 历史里找不到。附带量到三件事：① **注入有 11 种块、6 种行格式，只有 3 种带 id** —— `<profile>` 的行没有 id，所以模型想展开也展不开（cap8 的 homepod 回答原话："要再细的…我这儿就只知道这句话了，展开不了"），而 `<catalog>`/`<about>` 有 id，这是它俩好用的机制原因；② **`目录句` 覆盖率由原句长度决定，不由层级决定**：规则原句 58 字 → 605/605 有索引句；画像原句平均 **21 字（最长 78）** → 0/187，因为它天然就是索引句，不需要压缩；观察原句 75 字（最长 18,202）→ 0/3030，这层才是真需要索引句的；③ **`fact_slots` 10,737 行 / 1,214 个槽名 / 865 个只用一次**，代码只读 9 个槽名（60% 的行），**4,317 行（40%）写进去没人读**；`facts` 20 列里 `place_id` 非空 0 条、`valid_to` 6 条、`superseded_by` 1 条、`holder` 全填但注入路径不读。另：活跃事实 4,828 条里 **1,598 条（33%）提到"小灵"** —— 库的三分之一在记我自己；2026-12-07 16:50 条目：**12-07 注入累积**：用户观察到"每轮都注入一遍"，量下来是真的——一个 79 轮会话累计注入 **820,690 字符**，是对话本身（149,669）的 **5.5 倍**；拆开看单轮注入 16,390 字符里 **`<related>` 占 11,469 = 77%**，那 5 条"上次聊了什么"是库里最长的回复（2163/2007/1853…）。修法是 `digestReply`：助手侧按**整句累加**压到 180 字符（不是截断，规则 17），实测 `<related>` 11,469 → 909–955 字符，三跑上下文 109,851 → 34,944 token。判据 7 条 + 变异已证会红。**改动在插件仓库，需发布 + 重装 profile 才生效**——见 16:50 条目；以下为 16:10 条目：P1 的尺子（ON/OFF 两臂对照，6 case **ON 4/6 · OFF 1/6 · lift 50pp**，方向性读数）；附带发现 `studyontv` 在库里被召回 350 次但不在当天注入的 8 条里时 **ON 臂照样答不出**（`soul_recall` 30 天只被调 2 次），且 `read-code` 改一次措辞就从 hit 变 honest-miss——**记忆能不能被用上取决于问法**。以下为 11-26 12:20 快照——**11-26 steering 51 聚合对账**：从一期压测平台演示（TestHub 功能演示，非方法论）按三条判据过一遍只留一条——**统计量不能合并（各节点各算 P95 再平均是错的），合并后必须校验「总数 = 各部分之和」**；`AGENTS.md` 与模板同源 **51 条**、koi 副本同步到 51、`rules.md` 加 W11——见 12:20 条目；**11-26 跨仓库 steering 同步**：新脚本 `scripts/check-steering-sync.mjs` + 体检**第 14 节**——副本在自己 AGENTS.md 里声明 `<!-- steering-sync: … -->`，按声明比编号，缺/多都红（三种变异已证：副本少一条 / 多一条 / 宣称的模板不存在）；koi 是第一个副本（50 条同源）——见 08:35 条目；**11-26 测试工程四则进 steering**：从《AI 全自动的前提是良好的测试工程》吸收**规则 47–50**（能抓错 / 分档 / 防退化 / 独立判定），`AGENTS.md` 与模板同源 **50 条**，`rules.md` 加 W7–W10——见 08:00 条目；**11-26 Dev profile**：`AGENTS.md` 加机器可读的四键（quick-test / merge-gate / high-risk / do-not-edit），体检新增**第 13 节**核对「四键在不在 + 行内路径与脚本在不在」，**变异已证会红**（改脚本名 → 报出那个名字 FAIL；改键名 → 报缺键 FAIL）；跨项目模板加同款形状（值留空按项目填），`docs/rules.md` 加 T5 一行——见 07:10 条目；**11-26 搬家收尾**：写死的盘符路径清掉 5 处（health-check 两处指着 D: 旧副本、`declarations.json` 拿 `D:` 当"插件"标记、book-llm 凭据路径、post-deploy-check 的 `cd` 整脚本已死）+ `core.hooksPath` 从 D: 旧路径指回本仓库（**钩子此前等于没装**）→ **新增体检第 12 节「写死的绝对路径」，判据是"代码里不该有绝对路径"而不是"指向的位置不存在"**（后者抓不到最危险的那种：指向还在的旧副本）；门禁会红已证（注入→✗ FAIL→删→✓ PASS）——见 00:05 条目；**2026-11-26 00:23 归档 23 条**（212.5 KB → 46.0 KB，旧接手须知 316 行与会话交接 62 行原样下沉 state-archive，见归档条目）；以下为 11-25 23:24 快照——**11-25 收账**：`cbb09c3`（core，11-18 20:14 提交）的内容其实同一次提交就写进了 20:05 条目——**缺的只是文件头的戳没跟着提交时间走**（判据比的是提交时间）+ 新增 steering 规则 44/45（`57df960`，AGENTS.md 与模板同源 45 条）+ `health-check` 的 `PLUGIN_REPO` 从 D: 旧副本改到 E——见 23:24 条目；下面这条仍是 11-18 20:05 的快照：core 0.0.128 / plugin 0.0.137 在跑；**发现 A 修复：属性闸上线（同槽位状态链写入侧互撤）+ 存量 8 对矛盾手工退休 + ADR 0037 Proposed**（349/349 · tsc 0 · quality 0 · health-check 0 FAIL，棘轮记账 +30）——见 20:05 条目；**修后超预算 sim 对账 25 PASS/0 FAIL/1 SKIP + 辨别样本到货终判**（sup 11/11 对、漏网 29 对三类、发现 A 同槽位状态链不互撤）——见 18:50 条目；**C2 trace 终审 4带/5失/1配对失效**（原判两处翻案：#2 翻进=跨会话 tp 记忆、#4 翻出=配对错位）+ --s1-sample 配对缺陷已修（ended_at 恒等是根因）见 17:00 条目；ADR 0036 Accepted + 接线（C6a 1.18/10 FAIL · C5 候选 · C6b 0/91）见 11:40 条目；三观察点 10:55 已判读）

> 文档有效性见 [README.md](README.md)。本文只记"设计与实现的对照"。
> 流程规范：[process.md](process.md)（十步，每步有判定方式）。
> 旧表示退场登记：[retirements.json](retirements.json)（`health-check` 第 7 节判定）。
> 名词/变量声明：[declarations.json](declarations.json)，定义文件在 `packages/core/src/config/`（`health-check` 第 8、9 节）。
> 全系统审计：[audit/2026-11-02-whole-system.md](audit/2026-11-02-whole-system.md)。
> 代码审查（今晚，含已修复 4 条）：[audit/2026-11-02-code-review.md](audit/2026-11-02-code-review.md)。

## 接手须知（新会话先读这一段，约 1K 字符）

```
现在在做什么   **停下还债：九条线并行，每条都差最后一步**（债表 `docs/debt.md` 一）。
               不按"想做什么"排，按"收尾成本最低的先收"（2026-11-11 09:12 用户拍）。
下一步         ① **结论支持率 16.7%（4/24，线 ≥80%）** ← 现在最红的一条：44 个丢弃样本要
                  逐条读、判"该丢 / 错丢"，上下文涨得快 → 单独开一段做，别混着做
               ② **C6a 归纳产出率 1.19/10（线 ≥5/10）**：结论 34 / 关闭 286，要动归纳层
               ③ 插件小修批（A9 §四）：`compact()` 未见会话建壳 / 高峰价时段感知 /
                  `verify-installed` 默认路径 / `plugin.log` 逐事件行退场（已 ~20 MB）
               ④ ~~**Dev profile**~~ **已加（07:10）**：四键 + 体检 §13 守着，见 07:10 条目
还欠（要人判，机器给不了答案）
               C5 攒 10 样本（现 0 候选）· C1/C3 复核 0（候选 3 / 4 条）· C1b ≤10% 未拍 ·
               C6b 主动引用未判 · C2 定线待攒基线 · 发现 B（jaccard 格式句精度）未立债
生效待拍       ADR 0037 **Proposed**（属性闸已写、存量 8 对已退休）；装机四步缺一不可 =
               发 core → 刷插件依赖 → profile 装机 → 重启
状态数字（2026-11-26 12:20 实测）  health-check **0 FAIL / 20 WARN / 27 PASS**；
               quality：事实密度 2.94 PASS（线 ≤3）· 结论支持率 16.7% FAIL · C6a 1.19 FAIL ·
               情绪非零率冻结不判（debt #5）；每请求上下文 **337k**（该 /compact 的客观信号）
权威           `docs/debt.md`（欠什么）· `docs/process.md`（怎么走）·
               `docs/state-archive/2026-11.md`（本文件下沉的旧账）·
               本文件「会话交接」6 行是叙事（换会话时整体替换，不累积）
```

## 会话交接（换会话时重写，最多 6 行）

> 为什么单列一节：接手须知回答"现在是什么状态"，但不回答"上一个会话走到哪、为什么、还热着什么"。
> 新会话只读状态会像换班工人；这 6 行是**叙事**，不是状态——换会话时整体替换，不累积。

```
上一段   2026-11-25 21:55 – 2026-11-26 08:00：新规则 44/45/46/47–50 + 文档新鲜度收账 + 搬家收尾 + state.md 归档 + Dev profile + 测试工程四则
做了     ① steering 44「数字可复算」45「判据独立于被检查物」46「用大白话解释代码和意图」
            （46 的判据是"你听完能不能复述"，做不到就是没解释）
         ② 11-25 新鲜度收账 FAIL→PASS：内容在（cbb09c3 自己就改了 state.md），缺的是戳没跟提交时间走
         ③ 00:05 搬家收尾：5 处写死盘符 + `core.hooksPath` 全清（改成从 ROOT/homedir/%~dp0 推），
            新增体检第 12 节「写死的绝对路径」。判据是"代码里不该有绝对路径"，不是"位置不存在"
            ——后者抓不到指向**还活着的旧副本**那种；门禁会红已证（注入→FAIL→删→PASS）
         ④ 00:20 删 D:\git-workspace\repos 旧副本（回收 8.71 GB）：7 仓库 D 的 HEAD 全在 E 历史里；
            D 独有 67 个文件逐个查过——66 个可重建产物 + 1 个被 E 的 efbdcda 主动删掉的测试（内容在 git）
         ⑤ 2026-11-26 00:23 state.md 归档 23 条（212.5 KB → 46.0 KB）+ 接手须知（316 行）/会话交接（62 行）重写
         ⑥ 07:10 **Dev profile**：AGENTS.md 四个机器可读键（quick-test 8 秒 / merge-gate 19 秒 /
            high-risk 五处 / do-not-edit 五类）+ 体检第 13 节守「键在不在、路径在不在」；
            变异已证会红（改脚本名 → 点名 FAIL；改键名 → 缺键 FAIL）
         ⑦ 08:00 **steering 47–50 测试工程四则**（来自一期抖音视频）：能抓错 / 分档 / 只防退化 /
            独立上下文判定；模板与副本同源 50 条，rules.md 加 W7–W10
         ⑧ 12:20 **steering 51 聚合要对账**（来自一期压测平台演示）：统计量不能合并、
            「总数 = 各部分之和」必校验；同源 51 条，rules.md 加 W11
验证     health-check 0 FAIL / 20 WARN / 27 PASS；tsc 0；quality 六读数全出；删除后 E 上仓库照常
没做完   见接手须知「下一步」：结论支持率 16.7%、C6a 1.19 两条 FAIL 最红；ADR 0037 待接受、
          属性闸待装机
在热什么 结论支持率要逐条读 44 个丢弃样本——下一段单独做，别和别的混
```

**2026-12-07 16:50 注入累积：每轮注入都在历史里躺着，5.5 倍于对话本身（修法 + 判据）**：**① 由来**——用户问"是不是每轮 dsh 都会注入一遍"。查下去不只是"重复"，是**累积**。**② 机制**——插件在 `agent/pre-step` 里把上下文拼成一条 `role:'user'` 的消息追加进 `messages`（`index.js` 的 `createPreStepHandler`）：`{ id: `memctx_${turn}`, role:'user', content:[{type:'text',text:block}], source:{kind:'memory-context'} }`。DSH 不认识 `source.kind`（全安装目录 grep `memory-context` 零命中），照常存入会话历史，于是 N 轮会话里有 N 份注入。**③ 量化（只读，可复算）**——最长会话 79 轮：对话本身（用户+助手）**149,669 字符**，累计注入 **820,690 字符 = 5.5 倍**；上下文 21,008 → **532,425 token**（25 倍），末轮缓存命中 100%（说明这些内容一直躺在窗口里）。`scripts/inject-growth.mjs` 三跑复现：上下文 20,914 → 73,231，注入折算占增长的 55%。**④ 拆构成（关键是打掉"画像是大头"的猜测）**——单轮注入 16,390 字符：`<related>` **11,469（77%）**· `<catalog>` 985（6%）· `<memories>` 270（2%）· 其余为规则/锚点。`<related>` 的 5 条是 **turn_pairs 里最长的那些回复**（2163/2007/1853/1678/1607），因为相关性高的恰好是长对话。**画像只占 2%**——先改画像位置（搬进 system prompt）实测几乎无收益，已撤回这条思路。**⑤ 修法（插件仓 `index.js`）**——`digestReply(text, 180)`：助手侧按**整句累加**到一个预算，不在句中间切（规则 17）；单句超预算时保留那一句，绝不吐空摘要。**为什么不单取首句**：实测最常见的首句是「推。」「看完了。」（2–4 字符），丢掉整条记忆。`turn_pairs` 里的原文一个字没动，只有注入的那份被压。**⑥ 实测（同一批问题三次）**——`<related>` **11,469 → 909–955 字符（降 92%）**，第 3 轮上下文 **109,851 → 34,944 token（降 68%）**；只取首句那版是 239–348 字符但信息不足，故弃。**⑦ 判据**——`test/reply-digest.test.mjs` 7 条：短回复原样 / 空即空 / 长回复被压到预算 / **切点落在句子边界** / 单句超预算保留整句 / 前两句能装下就保留 / **实测回归**（5 条 2163-class 回复压完 < 总量 1/10）。**变异已证**：把 `digestReply` 改成恒等函数 → 「a long reply is cut down to the budget」与「the measured regression」两条当场红。插件仓 **167/167** 过。**⑧ 边界（必须说清）**——改动在 `dsh-plugin-soulbridge`，**profile 装的是 npm 副本（0.0.137），不发版 + 重装就不生效**；验证时是临时改 headless 副本（先断 pnpm hard link 避免污染 global store，备份 `_scratch/inject-growth/index.js.orig`，验完已还原）。代价：跨会话"上次聊了什么"的细节变少，只留前几句；同一会话内的完整对话不受影响（那本来就在历史里）。**⑨ 顺带记一条事故**——我先用 PowerShell 字符串替换改那个副本，模板字符串被转义毒化 + 写入 BOM，`node --check` 当场报错；改用 edit 工具后正常。规则 23「不用字符串替换改代码」再次被自己验证。

**2026-12-07 16:10 thesis P1 的尺子接上了：ON/OFF 两臂真实对照（6 case，lift 50pp，方向性）**：**① 由来**——用户问"是不是偏离了北极星"。查 `thesis.md`：第 4 行"任何功能、任何机制，都要回答它服务于这个命题吗"，第 39 行"**P1 是生死线**"（人格型记忆的收益不随上下文窗口增大而消失），而 `ADR 0010` 把对照实验推到 P3，**40 天里一次没跑**；`MVP1` 至今写着"机制完成，验收未做"。同期 `quality.mjs` 四条读数（结论支持率 20%、C6a 1.26、事实密度 3.86、C2 40%）全在说"存得多、用得少"。**② 做法**——`scripts/p1-eval.mjs`：两臂只差一个变量 `SOULBRIDGE_HOME`（ON = 源库 `VACUUM INTO` 一致快照，OFF = 空目录），其余全同（同一 `headless` profile、同一模型、同一 case 集、工作目录刻意设为评测目录，防 OFF 臂读仓库文档偷答案）。执行器是 `dsh --profile headless`（真实 agent，非模拟）。**每个 case 前重置该臂**——一次会话会写进新事实，不重置则第二个 case 就变成"有记忆"（这是正确性前提，不是优化）。**③ 实测（6 case × 2 臂 = 12 次真实调用，约 90 秒）**——`phone-model` ON hit / OFF honest-miss；`why-no-new-session` hit / honest-miss；`homepod-ip` hit / honest-miss；`read-code` honest-miss / miss；`studyontv-target` honest-miss / honest-miss；`control-arith` hit / hit。**ON 4/6 · OFF 1/6 · lift 50pp**；对照题两臂都对，说明 OFF 臂没坏。ON 臂的命中不是猜的：`why-no-new-session` 的答案直接引了原话（"我记得你原话是这么说的：用户不喜欢换会话…"），OFF 臂则明写"我的上下文里没有你的偏好记录"。**④ 两个附带发现（比结论更值钱）**——(a) `studyontv-target` **两臂都答不出**：这条在库里被召回 350 次，但不在当天注入的 8 条里，ON 臂也没去调 `soul_recall`。这是"按需召回这条路根本没走通"的直接证据（30 天里 `soul_recall`/`soul_detail` 只被调用 2 次）；(b) `read-code` 改一次措辞就从 hit 变 honest-miss——**注入的记忆能不能被用上，取决于问法**，这解释了 C2 为什么只有 40%。**⑤ 判据与变异**——`--check` 先红（无两臂结果）→ 有结果转绿；两个变异都实测红：拿掉 OFF 臂结果 → `✗ 没有 OFF 臂结果`；伪造 OFF 全中 → `✗ OFF 臂命中 6/6 ≥ ON 臂 4/6`。**第一版判据写错被抓出**：原条件要求"两臂都全中"才红，于是 OFF 6/6 而 ON 4/6 照样绿——已改成 `offHits >= onHits` 即红。**⑥ 边界（不许夸大）**——6 个 case 是**方向性**读数，不是 P1 的判决（规则 20：样本不够不判决）；thesis 要求的是四臂 × 8k/128k/1M 三档 × N=3，这里只做了单臂对照的第一档；且 `read-code`/`studyontv` 两题 ON 也没答出，lift 因此被低估。**⑦ 环境改动（可回滚）**——`~/.dsh/profiles/headless` 装了 `dsh-plugin-soulbridge@0.0.137`（备份 `package.json.bak-p1eval`），`dsh --profile headless` 因此具备 soul 能力；不改 web/desktop 两个在用 profile。**⑧ 不进日常门禁**——`--check` 需要 12 次真实模型调用，属规则 48 的"人工档"，按需跑。

**2026-11-26 12:20 steering 51「聚合要对账」：从一期压测平台演示里只吸收一条（模板 + 副本 51 条）**：**① 由来**——用户看完《从脚本编排到分布式执行 AI压测结果分析》（大刚 AI 测试开发实战，1 分 45 秒，TestHub 性能测试模块产品演示，`MODULE 05/14`）说"进模板，好东西就要记录下来"。这期**不是方法论而是功能演示**，八个能力都在说"我们有什么"，所以按 08:00 定下的三条判据（能改决策点 / 能被证伪 / 成本小于收益）过一遍，只留一条。**② 留下的那条**——画面原话"结果由平台合并各节点回传的原始 JTL 得到"+ 节点表「9185 + 8844」→ 聚合 18029：**统计量不能合并（各节点各算 P95 再平均、各段平均再平均都是错的，只合原始样本），合并完必须校验「总数 = 各部分之和」**。判据强（差一个就说明丢样本 / 重复计算 / 切片重叠，而这类错在下游看不出来——合并结果长得完全正常）、可证伪（一次求和比较）、成本极低，且**适用范围远大于压测**：分片下载、分批入库、多路结果合并都成立。**③ 砍掉清单（理由随规则一起记）**——起压三件套（线程分摊 / 数据集切片 / 统一起压）强依赖"分布式压测"这个场景，我们是单机；心跳单向 + 45 秒离线判定（"判定方不依赖被判定方可达性"是好原则，但没有远端节点可判）；判定档 / 归因档分区块（精神即第 50 条，这期给的是 UI 做法而非新规矩）；过程看趋势 / 结束看分布（属"指标该怎么看"的判断，不进硬规矩）；降级写进产出物本身（体检 WARN 已是同思路，新意只在"写进用户手里那份文件"）；JMX 导入双轨（旧资产必须能吃）是产品迁移策略，不是普适原则。**④ 配套**——`docs/rules.md` 加 W11 一行（规则 + 权威 + 检查三元组）+ §10.1 标"直接可搬"；koi 副本同步到 51（否则体检第 14 节当场红）；`AGENTS.md`、模板、副本三处同一编号。**⑤ 验证**——`✓ [steering] AGENTS.md 与模板同源（51 条）`、`✓ [steering] 跨仓库副本与模板同步（1 个副本同源 / 0 个分叉）`、`✓ koi 与模板同源（51 条）`，health-check **0 FAIL / 20 WARN / 27 PASS**。

**2026-11-26 08:35 跨仓库 steering 同步：声明式标记 + 体检第 14 节（三种变异已证会红）**：**① 由来**——模板和副本分住不同仓库：`health-check` §4.6.2 只比得了本仓库这一对（AGENTS.md ↔ 模板），而 koi 那份副本是**手抄**的，模板加一条它不会知道。这正是规则 47 说的"没人证明它抓得住错"的自查：**跨仓库同步此前零检查**。**② 判据（不猜谁是副本）**——副本必须在自己的 `AGENTS.md` 里写 `<!-- steering-sync: soulbridge/docs/steering-project-principles.md -->` 声明跟随谁；没有这一行的仓库一律跳过（`dsh-src`、`webhtv` 各有自己一套规则，硬比只会制造假警报）。**③ 比什么**——只比编号集合（和 §4.6.2 同一个正则），文案可以各写各的，编号缺一个不行：缺一条 = 那边的 agent 少一条约束；多一条 = 那边多出本仓库没有的规矩，两边都算分叉。另外核对"声明的模板真实存在"——**声明指向不存在的路径比不声明更糟**（安静地自认为在跟随），与 §12 的教训同型。**④ 落地**——`scripts/check-steering-sync.mjs`（可单独跑，`--verbose` 连跳过的一起列）由体检第 14 节调用；本机没有同级仓库时算过（环境差异，不是仓库状态）。**⑤ 变异（先看见红）**——副本删掉规则 50 → `✗ 副本缺 50`；把 50 改成 51 → 体检 `✗ 跨仓库副本与模板分叉`（exit 1）；把标记指向 `…-TYPO.md` → `✗ 声明的模板不存在`；三处还原后 `✓ koi 与模板同源（50 条）`。**⑥ 现状**——koi 是第一个副本（`AGENTS.md` 50 条 + 它自己的三节：先读什么 / Dev profile / 规则↔门禁）；koi 那边有别人在途的改动，**这份文件是 untracked，不由本会话提交**。

**2026-11-26 08:00 steering 47–50：从一期抖音视频吸收四条「检查工程」原则（模板 + 副本同源 50 条）**：**① 由来**——用户看完《AI 全自动的前提是良好的测试工程》（晴天AI实战，11.6 分钟）提的要求不是"记笔记"，而是"**把好的思想放进 AGENTS.md，以后开新项目能越来越好**"：笔记只对这一次有用，模板对每一次都有用。**② 筛法（13 页不整搬）**——三条判据过一遍：能改决策点吗 / 能被证伪吗 / 成本小于收益吗。**留下 4 条，砍掉 4 条**：夜间档（我们没有 CI，加上就是又一件没人看的东西）· 失败归属与认领（团队概念，单人即自己）· 覆盖率退役（我们本来就没用它当指标，不为改而改）· 属性/蜕变测试（值得学，但全篇没给一个例子，用不起来 → 标"待补教材"，不算吸收）。**③ 四条写进新的「测试与检查工程」一节（47–50）**——**47** 检查的价值是"能抓错"：故意把实现改坏必须红，覆盖率/通过数/「我写了测试」都不算证据（执行成功 ≠ 结果可信 ≠ 有保障）；**48** 检查要分档：秒级 → 分钟级 → 合并前准入 → 夜间，慢档只负责发现、不负责放行；**49** 只防退化、不追统一分数：盯退化信号（原本能红的不红了 / 检查被跳过 / 关键行为没人验），处置四选一（阻断/要求解释/记录例外/更新基线），**不退步 ≠ 够了**；**50** 判定的人不能和做的人共用上下文：刚写完就自审等于自我说服，审查要在干净上下文里跑、先比范围再审质量。**④ 为什么放模板而不是本文**——`docs/steering-project-principles.md` 是新项目唯一会被**整段抄走**的东西；副本 `AGENTS.md` 必须同源（体检 §4.6.2 比对编号，缺一条即 FAIL）。**⑤ 配套**——`docs/rules.md` 加 W7–W10 四行（规则 + 权威 + 检查三元组），§10.1 标为"直接可搬"；**六反模式与症状分诊表没进模板**——它们是清单与查表，不是规则，留在视频笔记（`E:\媒体\Ref\AI 全自动的前提是良好的测试工程 想让 Agent\…- 内容分析.md`）里。**⑥ 验证**——health-check **0 FAIL / 20 WARN / 26 PASS**，`[steering] AGENTS.md 与模板同源（50 条）` PASS；新增那条 WARN 是「6 条超 7 天的日期条目未归档」——时间窗推移的自然结果，与本次改动无关。

**2026-11-26 07:10 Dev profile：AGENTS.md 加机器可读四键 + 体检第 13 节守它，变异已证会红**：**① 由来**——接手须知 ④ 挂了一条「quick-test / merge-gate / high-risk / do-not-edit 未加」。它的价值不在"多写四行文档"，在于**测试命令、高危文件、禁改区这些事实此前只散在 rules.md、脚本和口头记忆里，没有一处机器能读**——新 agent 进来只能猜、只能问。**② 写了什么（值全部当次实测）**——`quick-test` = `npm test`（**7.8 秒**，core 321 个测试）+ `node scripts/sync-prompts.mjs --check`（**0.08 秒**）；`merge-gate` = `node scripts/health-check.mjs`（**18.6 秒**，0 FAIL 线，含全量测试与声明/文档/路径门禁）+ `npm run build` + 插件仓 `npm test`（**3.8 秒**，122 个）；`high-risk` 五处 = `packages/core/src/sqlite.ts`（表结构与迁移，81.5 KB 单文件）· `packages/core/prompts/`（提示词，改一个字就换模型行为，改完必须 `sync-prompts.mjs`）· `scripts/health-check.mjs` 与 `scripts/githooks/`（判据本身，规则 45）· `docs/declarations.json`（值域单一声明）· 插件仓 `index.js`（每轮注入与抽取调度）；`do-not-edit` 五类 = `prompts.generated.ts`（生成物）· `dist/`（构建产物）· `scripts/budget.json`（`--update-budget` 生成）· `docs/state-archive/`（历史，只追加不改写）· profile 里装上去的副本（改它等于改影子）。**③ 跨项目那份也改了（形状 vs 值）**——四键的**形状**进 `docs/steering-project-principles.md` 新的第零节，值留 `<占位符>`：**形状可搬、值不可搬**，这正是 rules.md §十的判据（能搬的是"规则+权威+检查"三元组，指向本仓库路径的那两格必须重写）。`docs/rules.md` 六节加 T5 一行——索引进表，正文不抄。**④ 让它不只是装饰**——体检新增第 13 节：核四键都在且有值 + 反引号里的仓库路径/脚本真实存在（`~` 开头的外部路径不判），**不**核"命令跑得通"（`merge-gate` 里就有 health-check 自己，跑会递归）。判"存在"就够了，因为它抓的正是 profile 最常见的烂法：脚本改名、目录搬走，profile 还"看起来像那么回事"——与 §12 同一类病（安静的旧事实），只是对象从代码换成文档。**⑤ 变异（先看见红，再信绿）**——把 `scripts/verify-installed.mjs` 改成 `verify-install.mjs` → `✗ [dev-profile] Dev profile 指向了不存在的路径/脚本：scripts/verify-install.mjs`；把 `- high-risk:` 改成 `- highrisk:` → `✗ [dev-profile] Dev profile 缺键或值为空：high-risk`；两处都还原后 → `✓ Dev profile 四个键齐全，15 处仓库路径/脚本都在`。**⑥ 顺手修的两个过期数字**——AGENTS.md 头部写「同一套 43 条」（实际 46 条，且这个数字本来就会漂），改成「条数以 `health-check` 的比对结果为准，这里不抄数字」（一件事一个表示）；00:23 归档条目里的「212.5 KB → 77 KB（620 行）/ archive 166.3 KB」是中途测量值，实测终值 **46.0 KB（304 行）/ archive 203.6 KB**，已改（规则 44：写进结论的数字要能复算）。**⑦ 验证**——health-check **0 FAIL / 19 WARN / 27 PASS**（新增 `[dev-profile]` PASS）；quality 当次读数：事实密度 **2.94** PASS（线 ≤3）· 结论支持率 **16.7%** FAIL · C6a **1.19** FAIL · 每请求上下文 **337k**。

**2026-11-26 00:23 state.md 归档 23 条（212.5 KB → 46.0 KB）+ 接手须知 / 会话交接按「仍为真」重写**：**① 由来**——health-check 挂着 WARN：23 条日期条目超 7 天未归档（最早 11-11），而 `archive-state.mjs` 的规矩是"移之前把仍为真的事实上浮到接手须知/固定章节"，所以不能直接跑。**② 先量再动**——`--dry-run` 列出 23 块（11-11 08:20 ~ 11-17 09:55）；同时发现两个"自称上限"早就破了：**接手须知自称"约 1K 字符"实际 316 行**（11-11 起的推进记录累加）、**会话交接称"最多 6 行"实际 62 行**。这正是归档要解决的问题在别处的同一症状：文档只写不收。**③ 顺序（先取证后重写）**——先用 `quality.mjs` 实测取现状数字，再重写：结论支持率 **16.7%（4/24，线 ≥80%）**、C6a **1.19/10（线 ≥5/10）**、事实密度 **2.87 PASS（线 ≤3，11-16 重定）**、情绪非零率冻结不判（debt #5）；债表九条线的"欠人判"项照实列（C5 0 候选 / C1·C3 复核 0 / C1b 未拍 / C6b 未判 / C2 定线 / 发现 B 未立债）。**数字全部来自当次运行，不抄旧条目**。**④ 执行**——新接手须知按"现在在做什么 / 下一步（按成本排）/ 还欠（人判类）/ 生效待拍 / 状态数字 / 权威指针"六段重写（~1.1K 字符）；会话交接按 6 行重写（上一段/做了/验证/没做完/在热什么）；旧的 316 行与 62 行**不删，原样下沉**到 `docs/state-archive/2026-11.md`（避免"收文档"变成"删事实"）。**⑤ 结果**——`state.md` **212.5 KB → 46.0 KB**（304 行），archive **30.5 KB → 203.6 KB**；`health-check` 归档 WARN 消失。**⑥ 方法备注**——手术式拼接用 `_scratch` 里的 node 脚本做（按 UTF-8 显式读写），不碰 PowerShell 的 `Set-Content`（11-02 它把 state.md 写坏过一次）；体检第 4.6.1 节「替换事故痕迹」当次 PASS，作为编码没坏的第三方证据。

**2026-11-26 00:05 搬家收尾：清掉 5 处写死的盘符路径 + 新增「写死的绝对路径」门禁（体检第 12 节）**：**① 由来**——11-24 仓库从 D: 迁到 E:，当天只修了 `PLUGIN_REPO` 一处；00:00 再搜一遍盘符字面量，同类残留 5 处 + git 配置 1 处。**② 为什么一直没发现**——错的不是"指向不存在的路径"（那种当场就炸、自己会喊），而是**指向一个还没删的旧副本**：`health-check.mjs` 的 `PLUGIN_ENTRY` 与 `pluginPath` 都指着 `D:/…/dsh-plugin-soulbridge`，而 D: 那份副本还在，`index.js` 与 E: 同哈希（`1571E8EE…`，同为 `fd1df5f`）→ 查得到、算得出，一次都没报错。**后果是埋着的**：删 D: 那天插件行数变 0（`0 > 预算` 恒假）与插件提交数变 0（0 个待 review = "跟得上"）会同时变成恒绿，两条门禁一起静默消失。**③ 改法（按根因改，不是改值）**——插件路径改成从 `ROOT` 往上推（`PLUGIN_REPO = resolve(ROOT,'..','dsh-plugin-soulbridge')`，环境变量 `SOULBRIDGE_PLUGIN_REPO` 留给"插件不在兄弟目录"的布局），三处重复常量收成一个，并加"入口不存在就 FAIL"（否则又回到静默算 0）。`declarations.json` 的 `declaredIn` 从盘符全路径改成前缀 `plugin:index.js`——**盘符不能当语义标记**，它随搬家失效，且失效后 `startsWith('D:')` 会静默把插件侧声明扫回 core。`post-deploy-check.cmd` 改 `cd /d "%~dp0.."`，`book-llm.mjs` 删掉已不存在的凭据候选，`verify-boundary.mjs` 的默认库路径改 `homedir()`。**④ 顺带修一条真账**——`core.hooksPath` 仍指向 `D:\…\soulbridge\scripts\githooks`（搬家遗留），pre-commit 钩子**一次都没跑过**；体检那条 WARN 说的"新克隆默认没有"其实是假因，真因是指着不存在的目录。跑 `install-hooks.mjs` 指回本仓库，并把这种情况从 WARN 升成 **FAIL**（"搬家遗留"和"没装"不是一回事）。**⑤ 判据换了，不是加了一条**——新检查原本写成"指向不存在的位置就 FAIL"，实测发现它抓不到 ②（今天 D: 就是存在的、就是绿的）。改成**只要代码里出现写死的盘符路径就 FAIL**：绝对路径编码的是"这台机器此刻长这样"，而代码要跟着仓库走。豁免只能显式写 `path-check:external` 并说明理由（当前 0 处使用）。**⑥ 验证**——先把存量清到 0（`_scratch/probe-paths.mjs` 全量扫：149 个文件只剩 `verify-boundary.mjs` 1 处），再**证明门禁会红**：注入一个指向**还存在的**路径的探针 → `✗ [路径] 1 处写死的绝对路径 … [存在]`，删掉 → `✓ 52 个文件无写死绝对路径`；`tsc --noEmit` exit 0；health-check **0 FAIL / 20 WARN / 25 PASS**（钩子 WARN→PASS，新增 `[路径]` PASS）。

**2026-11-25 23:24 文档新鲜度收账（FAIL→PASS）+ steering 44/45 + 判据路径跟仓库走**：**① 由来**——health-check 长期挂着 1 FAIL：`state.md 核对于 2026-11-18 20:05，但 core 代码在 2026-11-18T12:14:53Z（=20:14:53+08）之后还改过`。用户 11-25 拍「可」，收账，但要求**不是改戳了事**。**② 核实（先证内容在不在，再动戳）**——`git log -1 --format=%cI -- packages` 指向 `cbb09c3`（11-18 20:14:53）；`git show --name-only cbb09c3` 显示**它自己就改了 docs/state.md**，而 20:05 条目（属性闸 + 存量 8 对退休 + ADR 0037 Proposed + 349/349 + budget 记账）正是这次提交的说明。结论：**内容不缺，缺的是文件头「最后核对」没跟着提交时间往前推**——20:05 写下、20:14 才提交，判据比的是提交时间，戳落后 9 分钟。修复 = 复核后刷新戳（另核对 `packages/core/src` 实际 mtime 全在 19:54–19:55，与 20:05 条目一致）。**③ 同期新增 steering 44/45**（提交 `57df960`）——「结论里的数字必须可复算」「判据独立于被检查物」（来自抖音文章《AI Agent 大规模落地的硬核规范》）。**为什么只加两条**：逐条对照后确认 43 条已覆盖「门禁绑脚本」(26)、「能写成检查的别只写成提醒」(35)、「结论用数字」(19)、「不冒充成功」(33)，空缺正好是「数字要能复算」与「尺子不能被顺手改短」；文章其余项（12 项缺一禁止开工、双人签字）在单人+AI 结构上执行不了，按规则 38 不搬。AGENTS.md 与 `docs/steering-project-principles.md` 同时改，`[steering] 45 条同源` PASS。**④ 顺带修一条真账（无声失效）**——`scripts/health-check.mjs` 的 `PLUGIN_REPO` 还写死 `D:/git-workspace/repos/dsh-plugin-soulbridge`（11-24 仓库从 D 搬到 E 的遗留）。D 那份是待删旧副本：路径失效后 `lastCodeCommit` 返回空 → 被 `.filter` 掉 → **插件侧新鲜度从此静默跳过**，门禁无声失效（规则 11/14 的实例）。改为 E 路径；实测两侧 `index.js` 最新提交同为 `fd1df5f`（11-11 23:06），本次结论不受影响。**⑤ 验证**——health-check **0 FAIL / 21 WARN / 23 PASS**（`state.md 与代码同步（核对 2026-11-25 23:24）`）；`57df960` 与本次 `state.md` 改动分两次提交，判据改动（④）不掺进收账。

**2026-11-18 20:05 发现 A 修复：属性闸上线（同槽位状态链写入侧互撤）+ 存量 8 对矛盾手工退休 + ADR 0037 Proposed**：**① 由来**——用户 19:21 拍「修」（接 18:50 发现 A：同一属性改新值旧值不撤，4 组实例在库可查）。**② 机制（ADR 0037 Proposed 待接受）**——事实行槽位可写 `属性=<名字>` 声明「该属性此刻的值」；`commitDrafts` 写入闸：同 soul/user/holder、同属性、还 active 的旧事实全部 `supersedeFact`——**模型声明键、代码执行互斥**（规则 31）；池未呈上时模型无从命名 target、看得见也常没判成矛盾（18:50 审计 38 对里 16 对不在池 + 8 对在池漏判），只有写入侧收得住。四条防误撤边界：只对 active 新事实开火（candidate 不退休现值）· 属性值 text 精确匹配不猜语义 · 退休记 `CommitResult.attributeRetired` 与 `actions`（模型意图）分开 · 同 holder 作用域（我的认知不撤你的）。**解析器加固**：事实行尾非键值段原来只取第一段、后续**静默丢弃**——`属性=` 排第二段闸就永远不触发且无日志（规则 11/18），改为全部并入槽位文本。**提示词三处**（terms 定义+判据「X 现在是____」读得通才写 / rules 操作指令 / 示例一行），体积上限 5900→6500（+545 字符，prompts.test.ts 按既有先例记账：砍掉任何一段模型都会漏写）。**③ 验证（红→绿→变异）**——`supersede.test.ts` 6 条：先红 5 → 闸落地全绿 → 变异（关闸）恰 3 红；全量 **349/349**、`tsc --noEmit` 0、`quality.mjs` exit 0、health-check **0 FAIL**；棘轮按先例记账（**先削自己注释 13 行**再记 +30 进 budget.json history：domains +6 / index +10 / types +7 / sqlite +5 / extract +2）。**④ 存量修复 8 对**（`_scratch/repair-chains.mjs`：显式 id 对 + 语句前缀断言 + 每条 after 断言，全部通过才动手；原始行全保留 retracted+指向后继）——ActiveSiteKey Douban/nodejs_wogg→**Wogg**、moyu 前端不显示→**玩偶站已出内容**、aowu 不可运行→**订阅已移除**、ADR Proposed×2→**Accepted**、core 0.0.26→**0.0.128**、cardTimeoutMs 重述→**后写版**；修复后各链 active 余量 = 只剩当前值（`repair-verify.mjs` 对照）。38 对全量复核**不撤**的：不同事件/互补事实（提交记录链、Issue #14 两条表态、FreeBox/dex 边缘对）——它们同时为真，撤了反而错。**⑤ 遗留**——机制**未装机**（npm 发布 core → 插件依赖 → profile 装机 → 重启，**决策点**；提示词生效前新事实仍可能不带属性）；发现 B（jaccard 格式句精度）未动待拍；「属性=」写错名字会误撤是已知边界（attributeRetired 可查）。

**2026-11-18 18:50 两个被动观察点收口：修后超预算 sim 对账 25 PASS 全过 + 辨别样本到货终判（sup 11/11 对、漏网 29 对分三类、同槽位状态链不互撤记为发现）**：**① 由来**——接手须知③ 余下两项：辨别样本下次 flush 继续盯 + 修后超预算样本 sim 对账（`_scratch/observe-sim.mjs`），本轮双双到货收口。**② sim 对账（observe-sim v3 新增 `post` 模式）**——11-15 21:00+08 起全部 **26 个 extract 逐个重建 factPool 对账：25 PASS / 0 FAIL / 1 SKIP**（SKIP = 02:03:30 失败重试那次没走到 seal，同 turn 27s 后重试 PASS）。生产三输入钉死后才敢对：`text` = **unit 末轮** userText（`runExtraction(last.row.userText, head.turnId, head.turnNo)`——不是 head 的文本）、`turnNo`/`session` = segment head、context 时刻 = **事件 ts − ms**（ms 在 commit 后才算，天然排除本抽取新写的事实）；unit 边界从 `segment-state.json` 的 `sealed[].turnIds` 拿（extract→5s 内 seal→|at−sealTs|≤2s 且 turns/session 一致）。**含 4 个超预算样本全 PASS**（03:49 2798ch / 07:33 2610ch / 08:09 3521ch / 08:33 4530ch——均 >2400 = 首组超预算例外按设计取整组；丢弃组 **59 个的样本** 08:33 也逐项一致），dropped 仍是 similar 层单条组、无整组饿死——**0.0.127 排序正确性观察点就此判 PASS**（丢哪个组与装机产物逐项可复现）。顺带给三个 as-of 查询加了撤回状态修正（`activeAt`：现在 retracted 但后继落库时刻 > 对账时刻 = 当时还活着），S1/S2 旧对账回归仍 PASS。**③ 辨别样本到货（sup 首次非零）并终判**——11-15 后 sup 动作 11 对（extract 侧 5 次 flush 7 对 + consolidate 侧 4 对），逐对看原话 **11/11 全对**：状态推进型（版本号、ADR 状态、C2 判决 4/10→4/9、ActiveSiteKey woWogg→nodejs_wogg、moyu 站点出内容、aowu 移除、亲判→交棒）与精简重述型（教训缩句 ×3）都是该 sup 的。**④ 漏网 29 对（新事实 vs 落库时刻 active 池，j≥0.30 且不在 sup 对里）三类终判**（`_scratch/dup-final.mjs`，池归属用 post-chosen 落盘）——**① 在池且当时 active = 真漏判 8 对**，其中**实质该撤 4 对**：ActiveSiteKey 三值并存（Douban 05:18 / nodejs_wogg 05:31 / Wogg 05:36 **全部 active 至今**，只撤了中间的 woWogg）、moyu 站点状态推进、aowu 无 JVM→已移除、FreeBox/dex 相邻事实（1 对边缘）；**格式巧合 4 对不撤是对的**（同日不同提交号 ×3、不同对象 ×1——jaccard 大串相似度对「提交 xx 已推送」这类格式句精度低）。**② 不在池 = 池未呈上 16 对（非 dedupe 判错）**——含真矛盾：**ADR「仍 Proposed」与「已 Accepted」两条至今并存 active**、core 版本 0.0.26 与 0.0.128 并存、cardTimeoutMs 双版本并存——模型压根没看见旧行；**③ 当时已撤/不可判 5 对**（含 2 对其实走的是 consolidate sup 通道被我方筛选漏标，语义上也该撤）。**⑤ 判读与发现**——dedupe 判决本身 0 错（它见着的全判对）；问题两层：**发现 A = 同槽位状态链不互撤**（同一属性的新值没把旧值撤掉，Value 类事实「在 X 时为 Y」天生互斥，靠 jaccard + 模型临场判断兜不住——4 组实例在库可查）；**发现 B = jaccard 0.30 网对格式句精度低**（29 对里约半数是不同事件撞格式，真重复靠人眼；池归属判定必须带 chosen 落盘，否则分不清「该撤没撤」和「压根没看见」）。**⑥ 下一步**——①②③ 观察点全收口；剩 C5 攒样（现 2/10）、C1b 线 ≤10% 未拍、C6b 主动人判、C1/C3 窗口 0 候选。发现 A/B 不改代码（0036 范围外），需要时立债。

**2026-11-18 17:00 C2 trace 终审（4带/5失/1配对失效）+ --s1-sample 配对缺陷修复**：**① 由来**——用户「这个有没有带上，你看 trace 比我判更准」→ 判决交给 trace 机械审计：钉原表 10 时间戳（防 7 日窗漂移），四道闸 = LCS ≥6 字双通道（fc_ 事实 + tp_ 相关轮）→ provenance 三源扫描（user/assistant/steps 前史）→ 工具事件核（trace `event=message` blocks）→ 配对时序（答案必须晚于 inject）。**② 终判 4 带 / 5 失 / 1 配对失效**（原判 4/10 两处翻案：计数巧合相同、成分不同）——**带上 4**：#3 逐字 17 字「项目走得太远已成债」（前史 0）· #6「API key 配置」（会话首轮，前史 0）· #5「你的习惯是留在本会话压缩」（意译命中；前史有 00:42 助手同句 = 上下文延续型，四者最弱）· **#2 翻进**——「三张表没实现」唯一来源是注入的跨会话 tp_mvwtm1rv_6zc8（fc 扫描 0 命中、会话三源 0、0015 文件里没有、glob 只回路径），同轮 read 读的是 0015 文件本身（Draft/11-01/前置已满足出自文件）。**没带 5**：#1/#9 日志行与 health-check 数字来自同轮 pwsh 工具调用（与跨会话 tp 只撞格式不撞数值）· #8 URL 同会话 10 轮前已有（上下文回声）· #7/#10 无命中。**③ #4 翻出（带上→配对失效）**——原时间就近配到 turn3210，但其答案 14:01:04 写完、inject 14:01:42 才发生（**答案早于注入 38 秒，物理不可能**）；该会话 27 inject vs 24 turn 行，inject 26 后 15 分钟无开轮（真正邻接的 turn3383 属于 inject 27，+2s）；且「三层链」内容源自 turn3110 助手自己的诊断（steps 13 处命中）、根因事实 14:01:14 才创建——原判把会话上下文当成了注入记忆。**④ 修 --s1-sample 配对缺陷**——旧查询第一段 `ended_at >= ts` 是死代码：**turns.ended_at 全库 668/668 == started_at**（写入后从不更新），永远落到「|Δ| 就近」兜底 → 会配到注入前的轮（#4 即中招）。改为「inject 后最早开轮（容 5s、15 分钟窗），配不上显式打 ⚠ 无配对轮——本样本不可判」；实测原 10 样本 9 个 +0s 正确配对、#4 正确亮灯。**ended_at 恒等记为数据层观察**（全仓消费者仅此一处，已随修消除）。**⑤ 方法四条（可复现教训）**——双通道：注入 11 fc + 5 tp，只查 fc 会漏跨会话记忆（#2 原判漏即此）；LCS 高危区 = 日志行/表格线/URL/health-check 数字（格式巧合），必须过 provenance + 工具两道闸；**工具调用记在 trace message blocks，steps 表 kind=tool 全库 0 行**（查工具别翻 steps）；同会话 tp = 上下文回声不计，跨会话才是记忆通道。**⑥ 基线读数**——4/9（#4 剔除）≈ 44%，保守 4/10 = 40%：带上 4 个全是「任务正好撞上记忆」（书协议/项目债/压缩习惯/API key），没带 5 个全是记忆无关任务轮——**记忆浮现由任务相关性驱动**，与 10:55 判读同向、证据更硬。线维持先测基线。

**2026-11-18 11:40 ADR 0036 Accepted + 决策 4 接线完成（C6a→C5→C6b 三读数进 quality.mjs）+ 协作分工落档**：**① 拍板四连（11:19）**——C2 线改**先测基线**（原 ≥8/10 未测基线，首判 4/10 暴露分母混入任务轮次）；**ADR 0036 Accepted**；**分工落档**（八之四第 7 条：过程助手自证、四类判断归用户、找用户只给决策点）；C2 样本用户要亲自判（见 ④）。**② Accepted 同批修三处**——0036 状态行 + 三处修正注：C2 线、**C6a 分母按 0034 出生口径钉全量**（0.2→≥5 当时就是全量算的，我 11-18 早上的「窗口」写法与验收表 ≈1.03 矛盾——线的分母跟线的出生时走，窗口值单列观察不判）、C5 词表出处修正 `seed-lexicon.ts`（`lexicon.ts` 只有类型，词条在 seed）；口径表 C5/C6 去 Proposed 标 C6 分母全量、C2 线改先测基线。**③ 接线（quality.mjs +166 行，纯 scripts/）**——**C6a** 全量 SQL：**1.18 条/10 关闭（29 结论/246 关闭）→ FAIL**（线 ≥5/10·0034 收编；窗口观察 4/19 不判）——债的读数，当天见数；**C5** 双源候选：词表从 seed-lexicon.ts 正则解析 **75 词条**（解析 0 词 = 报错退出，不把坏读法当没候选）∪ affect payload.hits，窗口候选 **词表 2 + affect 2**（同轮合并），`--c5-sample [n]` 出三类判定样本（接住/没接住/不适用不入分母）；**C6b** 注入带结论 id 计数 = **0/91**（观察值；主动引用人判先测基线）。**验证**——quality.mjs exit 0、六条读数全出、`--c5-sample 10` 出 2 样本 exit 0；health-check **0 FAIL / 19 WARN / 25 PASS**（基线不变）。**④ C2 样本用户亲判待交**——10 样本材料已备（`_scratch/c2-judge.txt`：注入 fc 原文 + 完整回答），整理成决策点交用户判。**⑤ 顺带发现**——quality「结论支持率」窗口读数 30.8%→28.6%（4/13→4/14，新分母进来）；C5 候选源稀疏是预期（词典地板 + 标记词低召回），基线要靠窗口攒。

**2026-11-18 10:55 接手②③执行：C2 首次人判抽查（4/10 FAIL，线局限待拍）+ 三个被动观察点全部到货**：**① 由来**——新会话按接手须知走：① ADR 0036 待用户对（不动），先跑 ② 人判抽查与 ③ 被动观察点。**② C2 首次人判（4/10，线 ≥8/10 → FAIL）**——`--s1-sample 10`（94 次注入、步长 9）+ `_scratch/c2-judge.mjs`（样本工具只打前 160 字判不了，补出注入 fc 原文与完整回答）。判决（小灵判，待复核）：**带上 4 / 没带上 6**。带上的 4 例：turn19 逐字引「项目走得太远已成债」（= 注入 fc_mwaqxj4w_1y）、turn26 收口清单写「soul_detail 根因（三层链）」、turn8「你的习惯是留在本会话压缩」（对应换会话/成本两条注入）、StudyOnTV turn1「跟你自己的 API key 配置正好对得上」（= fc_mwbw0jrc_p）。没带上的 6 例**全是任务型轮次**（重启验证×2、书实验、工厂菜单、PWA 安装、抽取实现）——注入的偏好记忆与当前任务无关、回答不引用。**判读**——FAIL 是债的读数不是事故；但暴露口径局限：均匀抽样让「与记忆无关的任务轮次」进分母，**≥8/10 的线对这类轮次可能定高了**（C2 线 A 步定线未测基线，同 0030 §9 教训）——**线/分母动不动，随 ADR 0036 一并对**。quality.mjs「抽查 0/10」是硬编码不自评（178 行注释），读数与判决脱节记为发现，接线时一并处理。**③ 三观察点全部到货**——**目的类首验 PASS**：0.0.128 生效后 01:59 flush 出 `fc_mwlh45wk_f`「用户想安装 GitHub 上的 AinanPlayer」（type=目的、归属「用户」在陈述里、origin=live）→ 11-16 15:57⑤ 首验条件达成（1 样本，形式过、量继续盯）；同批 `fc_mwlh5u1d_k`（B 步 ADR 结论）02:01 consolidate **supported**。**支持率复测到货、无回归**——生效后 consolidate **1 supported / 2 partial**（11-16 14:31、11-18 01:52 partial；02:01 supported），partial 理由仍是「标识对应关系缺少直接原文」= **07:25 归因同源**（结论超出证据字面）；7 日窗 **4/13 = 30.8%**（生效前 3/10、生效后 1/3），线 ≥80% 不动——根因在结论生成侧，0.0.128（目的/归属）本来不管它，继续等归纳侧。**辨别样本仍未到**——`observe-sim dup` 全量筛查：最高匹配 0.52（「插件 0.0.127 发布」vs 库内「0.0.135 发布」= 不同事件非重复），`action=` 全 sup0。**④ 顺带：修后超预算组样本到货**——11-15 13:25Z 起修后非零丢弃 7 次（13:25 dropped=20 · 11-16 05:01=7 / 06:37=13 · 11-18 01:59=11 / 02:03=7×2），dropped **全为 similar 层单条组、无 thread/entity 整组饿死** = 0.0.127「整组丢·最相关组例外·无切片」设计持续生效——「超预算组样本」观察点从「未到」改**到货**；丢的是否真是低相关（排序正确性）待 sim 对账。**⑤ 下一步**——① 对 ADR 0036（Proposed → Accepted）→ 决策 4 接线 C6a→C5→C6b；C2 的线与分母局限一并对。

**2026-11-18 09:50 B 步落档：ADR 0036「使用者判据层」（Proposed，第五、六条 = 语气 + 主动洞察）**：**① 由来**——A 步（`413bf56`）后用户拍选题：第五条=语气、第六条=主动洞察（痛感排序前两名，此前无红线归属）；本 ADR = debt #9 的 B 步。**② 层规则**——判据分两层（工程=机制对不对 / 使用者=伴好不好用）；进层**四件齐**：口径表行 + 接线 + 人判流程（判决落 state.md）+ 通过线（或显式"先测基线"），缺一不进；C5/C6 在 Accepted 四件同批完成时才算进层。**③ C5 语气接得上**——分母=用户表达情绪的轮次（机器候选双源：`affect payload.hits` ∪ 标记词，词表从 `lexicon.ts` 解析不另抄——词典近 7 天 90 条仅 2 条带 hits，标记词补召回），分子=回应接住（**人判三类**：接住 / 没接住 / 不适用，不适用不入分母）；线=先测 10 样本基线（0030 §9 教训）；**不依赖 debt #5 解冻**（人读得出情绪，地板只影响机器候选召回）。**④ C6 主动洞察**——C6a 归纳产出率（机器，线 ≥5/10 **沿用 0034 验收表收编**，现值 243 关闭 / 25 结论 = **1.03**）+ C6b 注入带结论率（机器计数）与主动引用（人判，先测基线）；"存在但没被说出"不算洞察。**⑤ 口径唯一处**——C5/C6 行进 [stages/s1-dsh-memory.md](stages/s1-dsh-memory.md) 口径表（标 Proposed），ADR 不重复定义；README 权威表已登记。**⑥ 同批查证（首个 flush 到了）**——0.0.128 生效后 11-18 01:35 首次 flush：extract 1 次、新事实 3 条（版本状态 / **诊断**「三类判据都不衡量使用者体验」被记成 judgment / 项目变更 821d454）；**目的类 0 条 → ② 生产首验仍待**；post-live 结论 0 → 支持率复测仍等归纳触发。**⑦ 下一步**——用户对 0036（Proposed → Accepted）→ 同批接线：C6a（纯机器 ~10 行）→ C5 候选/`--c5-sample` → C6b。

## 一、当前架构（一句话）

```
轮次（turns/steps）→ 事实（facts/fact_slots/entities/gaps）→ 线索（threads）→ 判断（规则 | 画像）
```

判断分三层（ADR 0033）：**规则**按触发注入、**画像**按维度注入、**记忆**按预算注入。
每层都有确定性闸门；模型只负责语义，失败有地板（ADR 0031）。

## 二、今晚新增的四条链路（2 小时内的改动，已上线）

| # | 链路 | 状态 | 证据 |
|---|---|---|---|
| A | 画像按维度切分合并（0021） | ✅ | 合并输入 9 → 1（派生行不再进输入）；228 测试 |
| B | 分类 → 维度 → 画像队列 | ✅ | 分类输出 `维度=`，`markProfile` 写槽并入队；231 测试 |
| C | T1 升格（纠正轮 → 候选） | ⚠️ 机制通、信号不准 | e2e 测试通；但纠正检测 precision 约 1/3 |
| D | 队列 IO 合并（4 套 → 1） | ✅ | 63 测试；review WARN 4 → 3 |

## 三、设计与实现对照

| # | 设计（出处） | 代码事实 | 实测 | 判定 |
|---|---|---|---|---|
| 1 | 一轮是完整往返 `0010 §4` | `turns` + `steps`；`turn/end` 触发 | **304 轮 / 1650 步** | ✅ |
| 2 | 推理存但不注入 | `recordTurnPair({steps})`；召回只读正文 | reasoning 块入 steps | ✅ |
| 3 | 抽取=模型填表+闸门 `ADR 0029` | `renderExtractionPrompt` + `validateDraft` | **99.3%** 走模型 | ✅ |
| 4 | 不记对话动作 `0016 §4` | prompt 的四类 `<when-to-write>` | 请求类产出 facts=0 | ✅ |
| 5 | 话题是线索（A B A）`0017` | `threads` + `applyThread` | 159 线索；**≥2 轮仅 11 条（7%）**；新策略样本 0 | ⚠️ 待验收（ADR 0034） |
| 6 | 线索按空闲轮闭合 `0017 §4.3` | `closeIdleThreads` | 默认 6 轮 | ✅ |
| 7 | 归纳按线索 `0017 §4.4` | `threadContext` + 两阶段 | 结论支持率 100%（5/5，证据均可追溯） | ✅ |
| 8 | 结论=事实+≥2 证据 `ADR 0031` | `recordConclusion` / `conclusionSlots` | 5 条结论，关闭线索 153 条 | ⚠️ 产出率低 |
| 9 | 系统提示只放稳定内容 | `section` 88 字符 | 无抖动 | ✅ |
| 10 | 动态记忆走消息通道 | 锚点 + `<about>` + `<related>` + `<handoff>` | 注入 1.9–5.4KB | ✅ |
| 11 | 上次聊到哪 = 上一闭合线索 `0017 §4.5` | `lastClosedThread` + `renderHandoff` | **已触发 14 次**（trace `inject` 的 `handoff:true`，最近 19:52） | ✅ 机制 / ⏳ 对不对没判据 |
| 12 | 情绪读出用户状态 | 词典 `analyzeAffect`（模型未接） | **2.4%**（17/699，11-04） | ❌ |
| 13 | 可携带（导出契约）`ADR 0028` | `Soul.portableBundle()` + `soulbridge export --dir` | 3822 条记录 / 6.9MB（11-04 实测） | ✅ |
| 14 | 行为影响（记忆改变行为） | 无（0018 挂起） | — | ⏳ |
| 15 | **三层：规则 / 画像 / 记忆** `ADR 0033` | 规则 62 / 画像 56 / 事实 223 | 三层都在注入 | ✅ |
| 16 | 规则按触发注入（不常驻） | `selectRules` + `<rules fired=…>` | 触发过 **12/62（19%）** | ✅ |
| 17 | 画像按维度注入 `ADR 0021` | `selectProfileFacts`（core + facet） | 9 条，**4/7 维**，可追溯 8/9 | ✅ |
| 18 | 合并按维度切开（今晚） | `groupProfileCandidates` + `mergeableGroups` | 输入 9→1，跨维度输出被拒 | ✅ |
| 19 | 派生 = 引用了来源（今晚） | `isDerivedProfileLine` | 8/9 条派生行不再进合并输入 | ✅ |
| 20 | 分类是队列的唯一活水（今晚） | `markProfile(dimension)` → `enqueueProfileCandidate` | 队列现为 0 条（无新教训） | ✅ 机制 / ⏳ 数据 |
| 21 | T1：纠正才升格（今晚） | `wasCorrectedTurn` + `promotionCandidates` | e2e 通；**信号 precision ~1/3** | ⚠️ |
| 22 | 候选 / 生效 / 撤回 | `facts.status` 只有 
one`/`superseded` | "候选不生效"**无处表达** | ❌ |
| 23 | 老 `memories` 退场 | **写入路径已删**；16 条迁移成 facts 并标 superseded | active 0 / superseded 16 | ✅ done |
| 24 | 冻结层清理 | `turn_pairs` **97 行、0 写者** | 无写入、只有迁移在读 | ⚠️ |

> （本节已归档 → [state-archive/2026-11.md](state-archive/2026-11.md)）

> （本节已归档 → [state-archive/2026-11.md](state-archive/2026-11.md)）

## 三·一、下次从这里继续（未完成，别重开）

换话题/换会话前先读这一节，**它比记忆可靠**。

```
正在验收：ADR 0034 归属实验（默认继续）
  命令：node scripts/attribution-stats.mjs
  样本：部署后归属次数 < 20，暂无判决
  通过线：归属率 ≥90% · ≥2 轮线索 >50% · 每 10 关闭 ≥5 结论 · 证据可追溯 100%

待实现的设计（ADR 0035，已写成契约，未动代码）：
  抽取输入改整轮（用户 + 我的回复）、handoff 写双方、来源按谁说的标
  验收：我的承诺能被抽成 fact（holder=self、source=inferred、带依据）

判决之后的分支（不要提前做）：
  过了 → 查归纳产出率为什么低（153 关闭线索只有 5 条结论）
  没过 → 改归属（提示词 / 候选近轮 / 解析），不碰归纳

不要做的事：
  · 判据没过就补 210 条历史——会用旧归属再造一批单轮线索
  · 判据没过就动归纳参数——会把归属的问题记在归纳账上

部署契约（每次发版照做）：
  build → verify-installed → 覆盖副本 → 重启 → manifest 改到对应 tag
```
## 四、四个比率（
node scripts/quality.mjs --days 7`）

| 指标 | 值 | 通过线 | 判定 |
|---|---|---|---|
| 事实密度 | **0.73 条/轮**（223 / 304） | ≤1.5 | PASS |
| 抽取走模型 | **99.3%**（147/148） | ≥80% | PASS |
| 结论支持率 | **100%**（5/5） | ≥80% | PASS（样本仍小） |
| 情绪非零率 | **2.4%**（13/590，词典地板） | ≥50% | **FAIL**（模型情绪未接） |

口径：按轮去重（重试不算独立跑）、无 `reason` 的旧记录算"未测量"。

## 五、新算出的观察值（今晚第一次，暂无通过线）

| 观察值 | 数 | 读法 |
|---|---|---|
| 无实体锚点 | **92.7%** | 事实里 93% 没有参与者——世界层几乎是空的 |
| 线索新开率 | **88.4%** | 88% 的轮次开新线索，几乎不接旧的 |
| 归属覆盖率 | **34.4%** | 三分之二的轮次没有线索 |
| 规则触发率 | **12/62（19%）** | 其余 50 条未触发（不全是无效，部分是低频） |
| 纠正来源 | 结构层 74 / 关键词 16 | 关键词只抓 17%；结构层抽样 precision ~1/3 |
| 升格率（旧数据） | 128 条教训 → 61 条规则（48%） | 每条只出现一次就升格，门槛过低 |

## 六、已知缺口（按优先级）

| # | 缺口 | 影响 | 在哪 |
|---|---|---|---|
| 1 | **情绪读不出** 2.4% | 语气恒定 | 词典 vs 模型 |
| 2 | **纠正检测不准**（precision ~1/3） | 一切基于 corrections 的比率不成立 | `detectCorrection` |
| 3 | **没有候选态** | 判断一写就生效，T1 的"待核"无处表达 | `facts.status` |
| 4 | 线索太碎（新开 88.4%） | MVP1"接得上"直接受影响 | 归属 prompt |
| 5 | handoff 未真实触发 | 跨会话续聊未验证 | 需新会话 |
| 6 | 世界层空（无实体 92.7%） | "她最近怎么样"没有数据 | ADR 0032 未落地 |
| 7 | 导出契约未实现 | 换机器/换工具带不走 | ADR 0028 第 3 条 |
| 8 | 冻结层未清 | `turn_pairs` 无写者；`memories` 写入路径未删 | 审计第二节 |
| 9 | 插件单文件 2223 行 | 11 种职责混在一起 | 审计第六节 |

## 七、文档状态

| 文档 | 状态 |
|---|---|
| `state.md`（本文） | ✅ 已更新到 22:05；`health-check.mjs` 4.7 会比对它与代码最后提交，落后就 WARN |
| `audit/2026-11-02-whole-system.md` | ✅ 8 次改动各自缺的 review、5 条结构缺口、收敛顺序 |
| `roadmap.md` | ✅ 已按本文缺口重写（R1–R5），旧编号 N0–N3 作废 |
| `mvp.md` | ✅ 状态列已改；判据未动 |
| `handoff.md` | 🗑 已删除：两份"现状态"必然互相过期，只留本文 |

## 八、怎么自己核对

```powershell
cd D:\git-workspace\repos\soulbridge

node scripts/health-check.mjs        # 全系统：规模/测试/声明/文档/结构漂移（唯一入口）
node scripts/quality.mjs --days 7    # 四个比率
node scripts/rule-stats.mjs          # 规则总数与触发覆盖
node scripts/profile-coverage.mjs    # 画像维度覆盖与可追溯
node scripts/health-check.mjs        # 结构体检（含本文版本表是否与 package.json 一致）
node scripts/verify-installed.mjs    # 装上去的产物是不是这份代码
```

账单独在宿主仓库（成本不是记忆层的事）：

```powershell
cd D:\git-workspace\repos\dsh-plugin-soulbridge
node scripts/billing.mjs --days 4    # 每天花了多少：金额/请求/三类 token（读平台导出）
```

## 八之二、环境与工具

| 东西 | 在哪 |
|---|---|
| 重启 DSH | `tool/restart-dsh.ps1`（工作区根；必须由计划任务 `DshRestartOnce` 拉起，120s 延迟） |
| 重启日志 | `~/.soulbridge/restart.log` |
| 插件日志 / 轨迹 | `~/.soulbridge/plugin.log`、`trace.jsonl` |
| 真实数据 | `~/.soulbridge/soul.db` |
| 线索验收 | `scripts/abba-check.mjs --topic <词>` |
| 队列文件 | `pending-extract / pending-classify / pending-profile / pending-threads.json`；段状态 `segment-state.json`（压缩标记 + seal ≤100，超限有日志） |

<!-- BEGIN: tools (generated) sha256=3e52e4a4e3fef76c164632895b3a49dcc4ef7d46993763a658998dec67f04663 -->
## 工具清单（自动生成）

> 由 `tool/generate-tool-index.mjs` 生成，**别手改**。新增 / 修改 / 移动工具后，在工作区根 `E:\git-workspace\repos` 跑：
> `node tool/generate-tool-index.mjs --write`，再跑 `--check` 对账。
> 契约：工具脚本头部必须有 `@tool name` / `@tool desc` / `@tool when`（可选 `@tool cmd` / `@tool kind`），见 `tool/CONTRACT.md`。
> 临时脚本放工作区根 `_tmp_tool/`（以 `_` 开头的目录不进清单），用完即删。

### 本项目工具（60）

| 类别 | 工具 | 描述 | 何时用 | 命令 |
|---|---|---|---|---|
| 门禁 | `scripts/check-diff-artifacts.mjs` | 拒绝提交替换事故的痕迹：假换行、行首残片、非 UTF-8/乱码 | 每次 commit 前自动跑；手工查某段 diff 时附 commit 范围 | `node scripts/check-diff-artifacts.mjs` |
| 门禁 | `scripts/check-steering-sync.mjs` | 跨仓库比对 steering 模板与各项目 AGENTS.md 的规则编号 | 改完工作区通用原则、要确认各仓副本没落后时 | `node scripts/check-steering-sync.mjs` |
| 门禁 | `scripts/health-check.mjs` | 全局体检：规模、测试、声明与实现、工作区状态四项一起查 | 每次改动之后、合并之前必须跑，0 FAIL 才算过 | `node scripts/health-check.mjs` |
| 验收 | `scripts/abba-check.mjs` | 0017 验收：话题被打断再接回时，结论是否引用了回来的证据 | 改完主题线程或归并之后，判断结论有没有只读了开头 | `node scripts/abba-check.mjs --topic <主题>` |
| 验收 | `scripts/attribution-stats.mjs` | ADR 0034 验收：话题归因是否成形，给出 PASS/FAIL 数字 | 改完「续上一条线」的默认策略后，判断归并有没有变好 | `node scripts/attribution-stats.mjs` |
| 验收 | `scripts/check-rules.ts` | ADR 0033 验收：规则只在情形适用时才注入，不命中就什么都不发 | 改完规则匹配或提示词后，验「没有匹配就不注入」 | `node scripts/check-rules.ts` |
| 验收 | `scripts/review-probes.mjs` | 复现代码评审里抓到的老 bug，红了说明 bug 回来了 | 改过检索、抽取或画像闸门之后 | `node scripts/review-probes.mjs` |
| 验收 | `scripts/term-audit.mjs` | 术语体检：config 里的声明值域 vs 库里实际出现的值 | 改值域声明前、或 health-check 报术语 WARN 时 | `node scripts/term-audit.mjs` |
| 验收 | `scripts/verify-boundary.mjs` | ADR 0027 三项离线验证：排序、聚合保真、原料命中率 | 改召回边界或与 importance 相关的逻辑时 | `node scripts/verify-boundary.mjs <db-path>` |
| 验收 | `scripts/verify-installed.mjs` | 对装上去的产物做六项断言，不看源码树 | 每次部署之后，确认装对的是新版本 | `node scripts/verify-installed.mjs` |
| 探针 | `scripts/catalog-stats.mjs` | 0029 阶段一读数：目录上线后模型有没有真的调用召回、样本够不够人判 | 过几天验收「常驻目录有没有让人想查」时 | `node scripts/catalog-stats.mjs` |
| 探针 | `scripts/check-anchors.ts` | 打印注入的锚点与取舍，看重要性阈值实际取了哪几条 | 怀疑注入的记忆不对、或调完阈值要看结果时 | `node scripts/check-anchors.ts` |
| 探针 | `scripts/classify-stats.mjs` | 看分类队列长度与 facts 的类型分布 | 怀疑分类队列堆积、或想知道各类型各有多少条时 | `node scripts/classify-stats.mjs` |
| 探针 | `scripts/entity-cleanup-report.mjs` | 列出可疑实体（超长名、含停用词）与提及次数，写成报告 | 怀疑实体抽歪了、要人工挑该合并或该删的条目时 | `node scripts/entity-cleanup-report.mjs` |
| 探针 | `scripts/field-audit.mjs` | 字段审计：每个字段声明了没、写了没、读了没、真机上有没有分布 | 接手或改模型字段前，先看哪些字段只是「类型里有」 | `node scripts/field-audit.mjs` |
| 探针 | `scripts/inject-blocks.mjs` | 块数实验——同样的答案，被 28 个干扰项围着时还能不能被找到 | 想验证"注入块数是不是瓶颈"（Cowan 3–5 chunk / Context Rot 干扰项） | `node scripts/inject-blocks.mjs --check` |
| 探针 | `scripts/inject-growth.mjs` | 量一次多轮会话里注入的累积：每轮注多少、上下文涨多少、注入占多少 | 怀疑"soulbridge 让上下文膨胀"或改注入位置前后做对比时 | `node scripts/inject-growth.mjs --rounds 4` |
| 探针 | `scripts/inject-longrun.mjs` | 长会话实验——第 10 轮还能不能答出第 1 轮的事，注入到底是不是冗余 | 怀疑"历史里已经有了，每轮注入是白花钱"时 | `node scripts/inject-longrun.mjs --check` |
| 探针 | `scripts/latency.mjs` | 从插件日志统计模型调用耗时，用来定超时而不是靠感觉 | 要改适配器超时、或怀疑模型变慢时 | `node scripts/latency.mjs --days 7` |
| 探针 | `scripts/layer-stats.mjs` | ADR 0032 两层分布：世界事实可定位、心里看法带 holder | 判断抽取提示词有没有按两层模型工作时 | `node scripts/layer-stats.mjs` |
| 探针 | `scripts/observation-report.mjs` | S1 观察报告：从日志与库出代理指标和可抽查样本，只读 | 攒了几天数据、要做 S1 人判前的读数时 | `node scripts/observation-report.mjs --days 7` |
| 探针 | `scripts/p1-eval.mjs` | thesis P1 的有/无记忆对照（ON/OFF 两臂，真实 agent 执行） | 要回答"人格层到底有没有用"，而不是凭感觉时 | `node scripts/p1-eval.mjs --check` |
| 探针 | `scripts/people-stats.mjs` | 看每个人除了名字与关系还存了多少东西（人物层厚度） | 验「她最近怎么样」那类人物问题有没有材料时 | `node scripts/people-stats.mjs` |
| 探针 | `scripts/proactive-compliance.mjs` | L2 触发的三个代理指标：是否转述、是否被采纳、有没有反例 | 验主动建议闸门有没有真的改变回复时 | `node scripts/proactive-compliance.mjs` |
| 探针 | `scripts/profile-coverage.mjs` | 画像覆盖了哪些维度、每行能不能追到来源 | 怀疑画像像星座描述（有行无源）时 | `node scripts/profile-coverage.mjs` |
| 探针 | `scripts/profile-lines.mjs` | 列出每条生效的 profile 行、它背后的来源条数与形状 | 判断某行是一个判断还是几句焊在一起时 | `node scripts/profile-lines.mjs` |
| 探针 | `scripts/quality.mjs` | ADR 0031 各模型环节的质量比率，含人判抽样 | 判断提示词改动有没有把某个环节做差时 | `node scripts/quality.mjs --days 30` |
| 探针 | `scripts/recall-stats.mjs` | 按类型统计平均与最大的 recall_count | 想知道哪些类型的记忆被反复用到时 | `node scripts/recall-stats.mjs` |
| 探针 | `scripts/rule-compliance.mjs` | 规则注入后用户是否又纠正：用重复纠正当违反的代理指标 | 怀疑规则被忽略、或想对比规则改动效果时 | `node scripts/rule-compliance.mjs` |
| 探针 | `scripts/rule-compression.mjs` | 数一数 dispositions 有多少条、被复述过几次（先验层成本） | 判断「常驻倾向层」这个方向值不值得做时 | `node scripts/rule-compression.mjs` |
| 探针 | `scripts/rule-stats.mjs` | 产出多少条规则、真正触发过几条 | 怀疑规则层在过度生产时 | `node scripts/rule-stats.mjs` |
| 探针 | `scripts/session-index.mjs` | 按真实库列出会话索引，并显示新会话会继承什么 | 查某次对话聊了什么、或验交接内容时 | `node scripts/session-index.mjs` |
| 数据 | `scripts/backfill-conclusion-entities.mjs` | 给 0.0.57 之前写下的旧结论回填「关于」实体槽 | 旧结论按实体召回找不到时，一次性补槽 | `node scripts/backfill-conclusion-entities.mjs --dry-run` |
| 数据 | `scripts/label-profile.mjs` | 给维度出现之前写下的 profile 行补维度标签（2026-11-02 一次性） | 只在重放那次标签回填时用 | `node scripts/label-profile.mjs --dry-run` |
| 数据 | `scripts/merge-entities.mjs` | 合并同名实体：最旧一行当本体，其余改指向后退休 | 召回只找到同一名字的一半事实时 | `node scripts/merge-entities.mjs --dry-run` |
| 数据 | `scripts/migrate-memories.mjs` | 把旧 memories 行迁进 facts，走核心的幂等迁移并保留原行 | 库里还有 legacy memories、要退休它们时 | `node scripts/migrate-memories.mjs --dry-run` |
| 数据 | `scripts/migrate-roles.mjs` | 给每条事实补 role，并把旧 status 迁到四态词表 | 重建库时那一步不可逆的数据迁移 | `node scripts/migrate-roles.mjs` |
| 数据 | `scripts/reindex-lines.mjs` | 手工修目录行：人工判过的新行按 delete+insert 覆盖旧行 | 分类器写歪了索引行、裁判判 ✗ 之后 | `node scripts/reindex-lines.mjs --file <json> --dry-run` |
| 数据 | `scripts/reset-derived.mjs` | 清掉旧抽取器派生的一切，保留原始对话与轮次 | 旧派生数据不可修、要按轮次重新抽取时 | `node scripts/reset-derived.mjs --dry-run` |
| 数据 | `scripts/retire-stale-profile.mjs` | 退休过期 profile 行（焊死的、过长、二次合并变薄的） | 清理 2026-11-02 那批不合规画像行时 | `node scripts/retire-stale-profile.mjs --dry-run` |
| 数据 | `scripts/seed-backfill.mjs` | 把原始对话按当前抽取器重新排队抽取 | reset-derived 清空派生数据之后 | `node scripts/seed-backfill.mjs --limit 120 --dry-run` |
| 数据 | `scripts/seed-classify.mjs` | 把迁进来的教训排队分成规则（带触发）与画像项 | 迁移完教训、要让它们变成可注入的规则时 | `node scripts/seed-classify.mjs --dry-run` |
| 数据 | `scripts/seed-profile.mjs` | 把关于人的判断排队等合并，排除已经派生的行 | 画像行太多、要做一次维度内合并时 | `node scripts/seed-profile.mjs --dry-run` |
| 数据 | `scripts/synthetic-cleanup.mjs` | 合成注入实验收尾：按 ids 清单精确删，三条断言全过才收窗口 | 合成注入实验做完、要清生产库窗口时 | `node scripts/synthetic-cleanup.mjs` |
| 数据 | `scripts/synthetic-inject.mjs` | 合成注入实验：把写侧验证过的行整体复制进生产库 | 要重跑读侧送达实验时 | `node scripts/synthetic-inject.mjs` |
| 开发 | `scripts/demo-extract.mjs` | 演示：一句话 → 草稿 → 闸门 → 入库 | 给人介绍抽取链路、或验证改动后链路还通时 | `node scripts/demo-extract.mjs` |
| 开发 | `scripts/demo-people.mjs` | 演示主线：一个人、一件事、一个缺口，再按「关于她」取数 | 给人演示核心概念、或在空库上快速看数据形状时 | `node scripts/demo-people.mjs` |
| 开发 | `scripts/install-hooks.mjs` | 给仓库装上提交钩子（core.hooksPath），并打印真实生效的路径 | 新克隆仓库、或怀疑提交钩子没生效时 | `node scripts/install-hooks.mjs` |
| 开发 | `scripts/sync-prompts.mjs` | 提示词 md 生成 prompts.generated.ts，--check 查漂移 | 改过 packages/core/prompts/ 之后必须跑 | `node scripts/sync-prompts.mjs --check` |
| 运维 | `scripts/archive-state.mjs` | 把 state.md 里过期的日期条目归档到 docs/state-archive | state.md 太长、想让热文档瘦下来时 | `node scripts/archive-state.mjs --dry-run` |
| 运维 | `scripts/post-deploy-check.cmd` | Run new core on live DB after deploy; save the result | After every deploy, before the morning check reads it | `scripts\post-deploy-check.cmd` |
| 历史 | `scripts/book-feed.mjs` | 读书实验写侧：把书切段喂进 harness.db，走生产同一条抽取路径 | 要重跑 2026-11 读书记忆实验的写入侧时 | `node scripts/book-feed.mjs --file book.txt --soul book-ahq` |
| 历史 | `scripts/book-judge.mjs` | 读书实验裁判：换一个模型判答题对错与可追溯性，出评分报告 | 重跑读书实验、需要一份不含自评的判分时 | `node scripts/book-judge.mjs` |
| 历史 | `scripts/book-qa.mjs` | 读书实验检索侧：按生产检索阶梯答题，答案与候选池一起落盘 | 重跑 2026-11 读书实验的问答侧时 | `node scripts/book-qa.mjs --soul book-ahq` |
| 历史 | `scripts/debug-latestabout.ts` | 调试 latestAbout：把 bm25、时间衰减、复述次数各分项打出来 | 排序结果看着不对、要把分数拆开看时 | `node scripts/debug-latestabout.ts` |
| 历史 | `scripts/deprecate-docs.mjs` | 给被取代的设计文档加横幅与状态行，防止有人再照着实现 | 某份设计已被新方案取代、要在文档顶部留痕时 | `node scripts/deprecate-docs.mjs` |
| 历史 | `scripts/migrate-v9-edit.mjs` | 一次性源码补丁：给 sqlite.ts 加 schema v9 与 at_precision（已应用） | 只在考古那次 v9 迁移时看，别再对现库跑 | `node scripts/migrate-v9-edit.mjs` |
| 历史 | `scripts/poc-distill.mjs` | POC：模型蒸馏与规则抽取在同一批样本上的准确/召回对照 | 只在回看 2026-10 那次 POC 结论时 | `node scripts/poc-distill.mjs` |
| 其他 | `scripts/book-llm.mjs` | 读书实验共用的模型访问：从 DSH 凭据取 key，环境变量可覆盖 | 维护 book-feed / book-qa / book-judge 的模型调用时 | — |
| 其他 | `scripts/harness-db.mjs` | 实验库路径的唯一声明：解析 harness.db 并拒绝写生产库 | 给实验脚本接库路径时（被 book-feed / book-qa 引用） | — |

### 共享工具（工作区根 `tool/`，19）

> 共享工具在工作区根运行；相对本项目路径是 `../tool/`。

| 类别 | 工具 | 描述 | 何时用 | 命令 |
|---|---|---|---|---|
| 门禁 | `../tool/check-encodings.ps1` | Fail when a tracked text file starts with a UTF-8 BOM | Before commit, or after a Windows tool wrote files | `powershell -File tool\check-encodings.ps1 -Root <repo>` |
| 验收 | `../tool/check-web-token.ps1` | Check restart-web's token helpers on a live host and log | When restart-web starts or stops publishing a token URL | `powershell -File tool/check-web-token.ps1` |
| 探针 | `../tool/capture-window.ps1` | Capture a process main window to PNG | UI evidence capture on Windows | `powershell -File tool\capture-window.ps1 -OutFile x.png -ProcessName koi_ui` |
| 部署 | `../tool/cutover-web-host.ps1` | One-shot cutover: orphan web host -> supervised host | When the web host still runs from a deleted or moved install | `powershell -File tool/cutover-web-host.ps1 -Port 3080` |
| 部署 | `../tool/repoint-workspace.ps1` | Move one DSH Workspace record to its real folder | When a session opens the wrong folder for an existing project | `powershell -File tool/repoint-workspace.ps1 -OldPath <path>` |
| 部署 | `../tool/rollback.ps1` | Undo a plugin install: junction, bundle entry, backup | When a plugin install broke the app and must be undone | `powershell -File tool/rollback.ps1` |
| 部署 | `../tool/upgrade-web.ps1` | Upgrade the DSH install that serves dsh web | When a new DSH build must be installed on the serving machine | `powershell -File tool/upgrade-web.ps1 -Installer <exe>` |
| 开发 | `../tool/profile-manifest.ps1` | BOM-safe add/remove of a bundle in a DSH profile manifest | When a profile package.json must change and stay parseable | `powershell -File tool/profile-manifest.ps1 check` |
| 开发 | `../tool/stage-hunks.py` | 只暂存一个文件里指定的几个 hunk | 想把一个文件的改动拆进多个提交 | `python tool/stage-hunks.py <path> 1 3` |
| 开发 | `../tool/generate-tool-index.mjs` | 扫描带 @tool 契约的工具脚本，生成清单并渲染进各项目 docs/state.md | 新增/修改/移动任何工具脚本后；提交前对账 | `node tool/generate-tool-index.mjs --write` |
| 运维 | `../tool/clean-tmp.mjs` | 列出并清理 _tmp_tool/ 里超过 N 小时的临时脚本 | 收尾/提交前；临时脚本用完 | `node tool/clean-tmp.mjs [--apply] [--older-than-hours 24]` |
| 运维 | `../tool/restart-dsh.ps1` | Restart the desktop app with crash detection and retries | When the desktop app must come back up unattended | `powershell -File tool/restart-dsh.ps1 -DelaySeconds 180` |
| 运维 | `../tool/restart-web.ps1` | Restart the web host and publish a verified token URL | After changing host code, when the browser link must keep working | `powershell -File tool/restart-web.ps1 -Port 3080` |
| 运维 | `../tool/start-web-fixed-port.ps1` | Switch the client to the CLI web profile on a fixed port | When the random-port desktop host keeps growing its cookie store | `powershell -File tool/start-web-fixed-port.ps1 -Port 3080` |
| 运维 | `../tool/stop-desktop.ps1` | Stop the desktop client so only one host writes state | After switching to the web profile, to avoid two writers | `powershell -File tool/stop-desktop.ps1` |
| 运维 | `../tool/web-host.cmd` | Launch the bundled dsh web host on the fixed port | Started by the supervisor; never run by hand | `tool/web-host.cmd` |
| 运维 | `../tool/web-host-heartbeat.ps1` | Start the host task again when nothing listens on the port | As the 5-minute scheduled task of last resort | `powershell -File tool/web-host-heartbeat.ps1` |
| 运维 | `../tool/web-host-supervisor.ps1` | Keep exactly one dsh web alive and republish its token URL | The DshWebHost task action, so the host survives a crash | `powershell -File tool/web-host-supervisor.ps1 -Port 3080` |
| 历史 | `../tool/test-watchdog.ps1` | Kill the host once, time how fast the supervisor recovers | After changing the supervisor, to prove recovery really works | `powershell -File tool/test-watchdog.ps1` |
<!-- END: tools -->

## 阈值来历（哪些是算的、哪些是拍的）

> 为什么单列：阈值一旦被当成「事实」引用，就没人再问它凭什么。三档：**实测**（有数据）、
> **推导**（有公式但带假设）、**拍的**（没有依据，等数据回填）。

| 阈值 | 值 | 来历 | 档 |
|---|---|---|---|
| 单价 | 命中 0.02 / 未命中 1 / 输出 4（元每 M，离峰） | 用户给的价格表；与官方账单对账**分毫不差**（11-01 全离峰 ¥15.94 vs 账单 ¥15.95） | 实测 |
| 压缩后基线 | 27k | turn 14 压缩后实测 | 实测（单点） |
| 驱逐率 | 0.29 | 14 个轮间隔里 4 次全量重读 | 实测（n=14，小样本） |
| 请求数/轮 | 5（回退值） | 七日内 39 轮中位数 | 实测 |
| 上下文增速 g | 20.4k/轮 | 实测 | 实测 |
| **compact 线** | **200k** | EOQ：C*=R+√(2Fg/k)，k=¥0.39/M·轮（价格×请求数+驱逐项）、F≈¥0.07（**估**）、g/R 实测；纯钱最优 115k，加入**叙事定价 N=¥0.2/次（拍的）** 才落到 196k≈200k | 推导（含一个拍的参数） |
| **switch 线** | 300k / 100 轮 | 观测：420k 会话出现过整轮空回复、573 轮会话退化（样本个位数）；100 轮是经验 | 观测（小样本）+ 经验 |
| **两压一会话** | compactions ≥ 2 | 假设「摘要套摘要会失真」，**没有任何测量** | **拍的** |
| 请求告警 | ≥30 次/轮 | 无依据（7 日 p90=49、最重 271） | 拍的 |
| 段容量 / 陈旧 / 年龄 | 40 轮 / 6 万字 · **≥10 轮且 >30 分钟** · 24h | 工程兜底，凭手感；陈旧档是 11-10 补的——实测饥饿（11 轮悬置 82 分钟、四触发一个没开），不是算出来的，是先有伤害再有数 | 拍的（有一个伤害样本） |
| seal 上限 | 100 条 | 防文件膨胀 | 拍的 |
| 纠正窗口 | 10 分钟 | rule-compliance 代理的取证窗 | 拍的 |
| 事实密度线 | ≤3 条/轮（2026-11-16 重定） | 原 ≤1.5 逐轮时代口径失效（复测 2.59 FAIL）；ADR 0031 修订注 + quality.mjs 同批改 | **已重定** |
| 账本上限 | 16 会话 | 内存兜底 | 拍的 |

**结论**：真正硬的只有**价格**和**27k**；200k 是「钱 + 叙事价」的推导；300k/100 轮是小样本观测；其余（两压=2、纠正窗、段阈值、告警线）都是拍的。回填顺序：① 两压=2 → 看 quality 比率随压缩深度怎么变；② 纠正窗 → 用 corrections 的 133 条真实时间分布定；③ 段阈值 → 用段大小分布定；④ 事实密度 → 重定口径（✅ 2026-11-16：≤1.5 → ≤3，ADR 0031 修订注 + quality.mjs）。

## 八之三、踩过的坑（每一条都真踩过）

| 坑 | 结论 |
|---|---|
| 用时间猜轮次边界 | 轮的边界是 `turn/end` 事件，不是静默 |
| 宿主 `turn_no` 当轮次计数 | 它每次用户发言跳 10–30，**要数 turns 行** |
| 用实体名兜底 | 不认识的名字仍然是主体，不能落到"上次聊到哪" |
| 用 `type_name` 分类 | 16 种标签碎片化；结构（holder + 时间）才是分类 |
| 中文全文检索 | FTS5 的 trigram 搜不到 2 字词；用二元分词 |
| PowerShell 改代码 | 模板字符串会被吃掉、`\n` 变字面量；**用 edit 工具** |
| 改完就重启 | profile 装的是**副本**，必须先 `verify-installed.mjs` |
| 把测试跑通当 review | 局部验收 ≠ 整体一致，见审计第七节 |
| 把界面上的「轮/步/tok」当上下文 | 那是 `sessionStats`/`tokenUsage.totals` 的**累计账**，压缩不重置；真上下文看 `contextPressure`（前端圆环在输入框下方，点开有构成） |
| PowerShell `Set-Content -Encoding utf8` 写 JSON | 带 BOM → `Invalid package.json`；用 node 写或 `-Encoding utf8NoBOM`（装机脚本里踩过一次）。**更狠的一次**：`-NoNewline -Encoding utf8NoBOM` 在 powershell.exe 里连枚举值都没有，参数绑定就失败，可文件已经被截断重写 → `pnpm-workspace.yaml` 变成「重复的 mapping key」，pnpm 直接拒绝安装。**配置/代码一律用 edit / write 工具，退役这条捷径** |
| 用日志条目的标题当作 `edit` 的 `old_string` | 新串里忘了重打那行标题，条目就被删了（state.md 已踩 4 次）；替换前先想"这个锚点在文件里扮演什么" |

## 八之四、约定（必须遵守）

1. 改动前解释：为什么、怎么做、影响
2. 需求说明 → 文献 → 边界 → 声明 → 验收
3. 改动前后各跑一次 `health-check.mjs`，输出要贴进交付物
4. 发版前 
npm test` fail 0，且 `verify-installed.mjs` 通过
5. 失败排查先保存原始输出，不猜
6. 报数据，不报感觉
7. **协作分工（2026-11-18 拍）**：用户只看结果与体验；中间过程助手决定并自证——
   过程层由机器闸门（health-check / 测试 / 变异）+ 可核证据（state.md 出处、audit 文件、
   判断落盘）兜住，助手每完成一项做整体 review（A9），不把过程丢给用户逐行看；
   但**四类判断必须用户出**：体验与口味、通过线、方向拍板、ADR 接受——机器和助手
   只能执行「什么算好」，不能定义它（debt #9 的教训：门禁全绿 ≠ 用户满意）。
   找用户只给**决策点**（每条一行上下文），全文躺仓库，想翻再翻。


## 九、我说错过的判断（供你校准）

| 我说过 | 实际 | 错在 |
|---|---|---|
| "抽取走模型只有 52.9%" | 按轮去重 90.9%，现在 99.3% | 指标写错：重试被当成失败 |
| "情绪一写就立刻影响这轮语气" | pre-step 在提示词组装之后 | 没读 agent-loop 时序 |
| "让模型输出 JSON 是可行的" | 54 字符被丢两小时 | 把格式契约押在 hope 上 |
| "注入是空回复的诱因" | 关掉注入仍复现 | 单次实验就下结论 |
| "两套记忆并存（81 条还在写）" | `memories` 只剩 **2 行** | 拿旧数字说话，没看库 |
| "87 条纠正可用作指标" | 92 条里 80% 来自否定词结构层，抽样 precision ~1/3 | **没有抽样验证就开始算比率** |
| "四个队列各自实现，改起来乱" | 对，但同一 bug 在三处各修一次才是真代价 | 说对了现象，没给代价 |
| 八次改动都做了验收 | 只做了局部验收（测试/条数/日志），没做整体 review | **把"跑通"当成了"review"** |
