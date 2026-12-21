// dsh-agent-board — 纯逻辑核心（lib/core.mjs）
// 不依赖任何 ctx/服务/IO：任务状态机、依赖校验、管线分类、prompt 构建、输出解析。
// index.mjs（IO 编排层）从这里 import；单元测试直接跑本文件（node --test）。
// 例外：boardDirName/boardHome 只做纯路径拼接（读 env，不碰磁盘），放在这里是为了让
// 「临时 HOME」可被自测注入——os.homedir() 进程内首次调用即缓存，晚改 env 无效。
import os from 'node:os'
import path from 'node:path'
// 生命周期状态转移表（lib/lifecycle.mjs，task-mwk47az1）：状态推进点改 status 前查表断言，
// 非法转移开发期抛错（表上已注册全部合法转移，合法流零行为变化——纯结构化接线）。
import { assertTransition } from './lifecycle.mjs'

// ===== 常量 =====
export const MAX_CLAIMED = 3
export const CLAIMABLE = ['pending', 'blocked']
export const PRIO_RANK = { critical: 4, high: 3, medium: 2, low: 1 }

// ===== 任务数据工具 =====
export function ah(t, f, to, ac, n) { if (!Array.isArray(t.history)) t.history = []; t.history.push({ from: f, to: to, timestamp: new Date().toISOString(), actor: ac, note: n || '' }) }
export function isb(t) { return t.parentId != null }
export function gsb(p, a) { return a.filter(function (x) { return x.parentId === p }) }
export function gpt(t, a) { return isb(t) ? a.find(function (x) { return x.id === t.parentId }) : undefined }
export function vt(d) { return d && typeof d === 'object' && Array.isArray(d.tasks) }

// ===== touches 文件级排他（glob 最小匹配器，零依赖）=====
// 背景：并行 Worker 改同一批文件会互踩（diff 冲突/一方覆盖另一方）。任务可声明
// touches: string[]（glob），派发器发现与「持锁任务的 touches」冲突
// 则本轮跳过该候选（记入 pickDispatch 返回的 blockedTouches），等锁释放再派。
// 持锁口径见 holdsFiles（in-progress + claimedBy / verifying 持锁；resolved/cancelled/archived 即放）。
// 语义（宁可偏严不可漏拦）：
//   1. 先归一化：\ → /、去 './' 前缀、去尾部 '/'；空串或非字符串忽略。
//   2. a === b 视为冲突。
//   3. 'dir/**' 目录前缀覆盖（含两侧都 /** 时前缀互相包含）；`*` 只当通配符处理，
//      不做通用 glob 展开——最小实现，够用且不会误判。
//   4. '*.ext' 后缀：两侧都是 '*.ext' 比扩展名；一侧是具体路径看 endsWith('/'+glob)
//      或本身 endsWith。
//   5. 裸文件名（无 '/' 且非 '*.ext'）只在「另一侧也是裸名」时比 basename 相等；
//      含 '/' 的具体路径不参与裸名规则（否则 'a/core.mjs' 会误撞裸名 'core.mjs'）。
// 保守倾向：不确定即算冲突（误拦只是晚一轮派发，漏拦会让两个 Worker 互踩）。
export function normTouch(s) {
  var v = String(s).replace(/\\/g, '/').trim()
  while (v.slice(0, 2) === './') v = v.slice(2)
  while (v.length > 1 && v.charAt(v.length - 1) === '/') v = v.slice(0, -1)
  return v
}
// 任务级 cwd/worktree 的纯字符串归一（task-mx3p7r74）：不碰磁盘，存在性/目录校验由 RPC 写入层完成。
// 空值=未指定（沿用父会话目录）；非空必须是绝对路径。Windows 盘符/UNC 与 POSIX 均识别，
// 归一化只消除路径噪声，不做 realpath（符号链接与 worktree 身份仍由首写前 git 门禁核对）。
export function normalizeTaskCwd(raw) {
  if (raw === undefined || raw === null) return { cwd: '' }
  if (typeof raw !== 'string') return { error: 'cwd 必须为绝对目录路径字符串（空串=未指定）' }
  var v = raw.trim()
  if (!v) return { cwd: '' }
  var windows = /^[A-Za-z]:[\\/]/.test(v) || v.slice(0, 2) === '\\\\'
  var absolute = windows ? path.win32.isAbsolute(v) : (path.posix.isAbsolute(v) || (process.platform === 'win32' && path.win32.isAbsolute(v)))
  if (!absolute) return { error: 'cwd 必须为已存在目录的绝对路径（支持 Windows/UNC/POSIX）；收到: ' + v.slice(0, 200) }
  var cwd = windows || (process.platform === 'win32' && !path.posix.isAbsolute(v)) ? path.win32.normalize(v) : path.posix.normalize(v)
  return { cwd: cwd }
}
function baseOf(p) { var i = p.lastIndexOf('/'); return i < 0 ? p : p.slice(i + 1) }
function isStarDot(p) { return p.length > 2 && p.indexOf('*') === 0 && p.charAt(1) === '.' && p.indexOf('/') < 0 }
function dirLockPrefix(p) { return p.length > 3 && p.slice(-3) === '/**' ? p.slice(0, -2) : '' }
// 目录锁前缀匹配（task-mws9lmos，n-mwrdm0ktomce 实证）：前缀含 '*' 时按段通配——纯 '*' 段匹配
// 恰好一段任意非空段（'web/src/features/*/api/' 匹配 'web/src/features/modeling/api/'，modeling 是
// 一层域名），而非旧字面量语义（f.indexOf(pfx)===0 把 '*' 当字面符，中段单星声明的实路径全被误判越界）。
// 前缀恒以 '/' 结尾（'/**' 只剥星不剥斜杠）：段数取剥尾斜杠后段数，f 段数必须严格更多——目录锁只盖
// 后代文件不盖目录本体，与无 '*' 时的字面量语义逐字对齐。含 '*' 但非纯 '*' 段（'**'、'*.ts'）仍按
// 字面量比对——本修只放开中段单星，不引入通用 glob 展开。无 '*' 走原字面量分支：既有 dir/** 零变化。
function dirLockCovers(pfx, f) {
  if (pfx.indexOf('*') < 0) return f.indexOf(pfx) === 0
  var segs = pfx.slice(0, -1).split('/'), fs = f.split('/')
  if (fs.length <= segs.length) return false
  for (var i = 0; i < segs.length; i++) {
    if (segs[i] === '*') { if (!fs[i]) return false; continue }
    if (segs[i] !== fs[i]) return false
  }
  return true
}
// glob→RegExp 共享匹配助手（task-mx3p5zum，n-mx37jvre3sqy 实证）：touches 声明 'a/**/*.py' 这类
// 「目录 glob+扩展名」形态时，dirLockPrefix（只认 '/**' 结尾目录锁）与 isStarDot（只认无 '/' 的
// '*.ext'）双双不中，touchCovers 五分支全漏——计划闸把该目录下 27 个 Python 文件全量误判越界。
// 零依赖逐段编译，只放开明确 glob 形态（不引入通用 glob 展开）：
//   · '**' 整段：中段=零或多段完整目录段；尾段=任意深度后代（'a/.+'，不盖目录本体——与
//     dirLockCovers 无星字面量语义逐字对齐）；独段 '**'=整树（isTreeGlob 同口径）。
//   · 整段恰为 '*'：恰好一段非空目录（与 dirLockCovers 单星段语义对齐）。
//   · 段内 '*'：零或多个非 '/' 字符（'*.py' 段内星对齐 isStarDot 零字符前缀口径）；其余字符
//     （含 '?'）逐字转义当字面量。pattern 无 '*' 时 globCovers 前置短路，纯路径零影响。
function globToRegExp(p) {
  var segs = p.split('/'), re = ''
  for (var i = 0; i < segs.length; i++) {
    if (segs[i] === '**') { re += (i === segs.length - 1) ? (i === 0 ? '.*' : '.+') : '(?:[^/]+/)*'; continue }
    var body = ''
    if (segs[i] === '*') body = '[^/]+'
    else for (var k = 0; k < segs[i].length; k++) {
      var c = segs[i].charAt(k)
      body += c === '*' ? '[^/]*' : ('.+?^${}()|[]\\'.indexOf(c) >= 0 ? '\\' + c : c)
    }
    re += body + (i === segs.length - 1 ? '' : '/')
  }
  return new RegExp('^' + re + '$')
}
// 共享 glob 单向匹配（task-mx3p5zum）：pattern 含 '*' 才启用（无 glob 路径不进，既有分支逐字
// 不动）；只把 file 当字面串匹配——file 侧含 '*' 也不反向展开（计划侧比声明宽不算覆盖，touchCovers
// 单向语义由本函数结构性保证：具体 pattern 恒 false）。锁侧（matchOne/patOverlap）不接入本助手
// ——锁冲突语义保守不回退（task-mws9lmos 红线：锁按字面量比对，零变化）。
export function globCovers(pattern, file) {
  var p = normTouch(pattern), f = normTouch(file)
  if (!p || !f || p.indexOf('*') < 0) return false
  return globToRegExp(p).test(f)
}
function matchOne(pattern, subject) {
  var p = normTouch(pattern), s = normTouch(subject)
  if (!p || !s) return false
  if (p === s) return true
  // 目录锁：'dir/**' 覆盖 dir 下的任意路径（两个方向都试，任一侧声明目录锁即锁定整棵子树）
  var pfx = dirLockPrefix(p); if (pfx && s.indexOf(pfx) === 0) return true
  var sfx = dirLockPrefix(s); if (sfx && p.indexOf(sfx) === 0) return true
  var ps = isStarDot(p), ss = isStarDot(s)
  if (ps && ss) return p === s // 两侧都是通配扩展名：只有完全相同才算（*.js vs *.ts 不冲突）
  if (ps) return s.length > p.length - 1 && s.slice(-(p.length - 1)) === p.slice(1)
  if (ss) return p.length > s.length - 1 && p.slice(-(s.length - 1)) === s.slice(1)
  // 含 '/' 的具体路径：一侧是另一侧目录下的文件即冲突（src/lib 覆盖 src/lib/core.mjs）
  if (p.indexOf('/') >= 0 || s.indexOf('/') >= 0) return s.indexOf(p + '/') === 0 || p.indexOf(s + '/') === 0
  return baseOf(p) === baseOf(s)
}
// 两组 glob 是否可能命中同一批文件（对称判定）
export function patOverlap(a, b) { if (typeof a !== 'string' || typeof b !== 'string') return false; return matchOne(a, b) || matchOne(b, a) }
// 已声明 touches 的任务集合是否与本任务声明的 touches 冲突
export function overlapsTouches(mine, theirs) {
  var m = Array.isArray(mine) ? mine : []
  var th = Array.isArray(theirs) ? theirs : []
  for (var i = 0; i < m.length; i++) { for (var j = 0; j < th.length; j++) { if (patOverlap(m[i], th[j])) return true } }
  return false
}

// ===== 开工计划闸口（task-mvneoyba）：Worker 动笔前报「计划改动：」清单，host 比对 touches 边界 =====
// 背景：防约束漂移——主窗口指定的 touches 文件边界 Worker 不严格遵守，漂移在「调研完成、动笔之前」
// 的零代价时刻拦截最省。机制：Worker 以 board_report kind=progress + question『计划改动：』前缀上报
// 计划文件清单，host 逐条做「touch 模式 ⊇ 计划文件」单向覆盖判定；越界只警示不阻断
//（卡 messages + 主窗口通知 + 工具返回体 warning 三通道，接线在 rpc.mjs board_report progress 分支）。
export var PLAN_GATE_PREFIX = '计划改动：'
// 「计划改动：」前缀识别 + 路径清单解析：换行/逗号/分号/顿号分隔（中英文逗号都认），兼容 markdown
// 列表符（- / * / • / ·）与行内代码反引号包裹；每条先取「行首路径前缀」（见下）、过像路径判定
//（纯散文行丢弃，task-mvqfl7in）再过 normTouch 归一（Windows 反斜杠、./ 前缀、尾斜杠），去重保序。
// 全角/半角冒号都识别。
// 路径前缀截断（task-mvnrtpxo/task-mvnnkv7x-2 误报实证 → task-mvr44s0y 收紧）：Worker 自然写法
// 「path（L663 语义注释）」「path — 说明」「path 说明文字」一律截到首个空白/全角标点前的路径前缀
// ——路径本体不含空格与全角标点（，；、：（）「」等），唯一例外是反引号包裹的路径（取首对反引号
// 内容，可含空格）；半角括号沿用行尾注释语义（文件名带括号罕见，接受）；半角冒号不在截断类内
//（Windows 盘符 C:\ 合法）。截断类含括号与空白，是旧「括号/破折号尾巴剥离」的严格超集。
// 像路径收紧（task-mvr44s0y，n-mvqfiofr0kt9 追加样本两类残留）：①全角标点拆段——中文逗号/顿号
// 分隔的长说明段（散文在前、路径碎片在后）截完是散文首词，过不了像路径判定 → 整条不进清单；
// ②含路径碎片的散文段（如「故障层复用 test/helpers/fault-provider.mjs 可变目录」）→ 整条丢弃
//（「取路径前缀或丢弃」二选一取丢弃，断言锁死）。两类都靠「前缀必须像路径」收口，条目全空走
// rpc.mjs 既有「未解析到路径 → 重报提示」自纠正；路径在前的混合行正常截出前缀参与比对。
// 说明括号内切段语境（task-mxwnywrk，n-mvqfiofr0kt9 2026-12-20 复发样本）：「path（新建：…；A/B/…；
// …）」被分号切段后，括号内以斜杠分隔的方法名清单（全 ASCII、含 /、无扩展名——与真实无扩展名目录
// 形态同构）失去括号语境、逐字通过像路径判定 → 误入选 → 假越界。planItemsOf 跨段累计括号深度
//（parenDepthDelta，全/半角、跳过 \( \) 转义），起点在未闭合括号内且本会入选的段判说明文本
//（EXPLAIN_CONTEXT）；段内自平衡括号（「path（注释）」整段一行）不受影响，无括号语境的同形态段
//（真实无扩展名目录）照常入选——不搞「含斜杠+无扩展名」一刀切。
// 返回 null = 非计划闸口上报（普通进展）；返回数组 = 计划清单（空数组 = 有前缀但没解析到路径）。
// 「计划改动：」前缀识别 + 路径清单解析——壳（task-mw7j45lk：旧 61 行七重职责单体拆为「壳 + parsePlanItem
// 流水线」，行为逐字等价、测试「解析 golden 等价基线」锁死）：前缀 → 分隔切分 → 逐条过流水线 → 取 kept
// 项去重保序（task-mw7j4oy4：壳下沉为 planItemsOf 中间态，与 explainPlanFiles 双壳共用一条流水线）。
export function parsePlanFiles(question) {
  var items = planItemsOf(question)
  if (items === null) return null
  var out = []
  for (var i = 0; i < items.length; i++) {
    var it = items[i]
    if (it.kept && out.indexOf(it.candidate) < 0) out.push(it.candidate)
  }
  return out
}
// 跨段说明括号深度（task-mxwnywrk，n-mvqfiofr0kt9 2026-12-20 复发样本）：分号/顿号/逗号切段把
// 「path（新建：…；commit/read/…；…）」的说明括号内容拆成独立段，括号语境随切分丢失——括号内以
// 斜杠分隔的方法名清单（全 ASCII、含 /、无扩展名）逐字通过像路径判定 → 误入选 → 假越界。本函数逐段
// 累计全角/半角括号净深度（反斜杠转义的 \( \) 是正则残片转义、非分组符，跳过不计），planItemsOf 据此
// 标记「本段起点落在前段未闭合括号内」的段；段内自平衡（「path（注释）」整段一行）深度归零、后续段
// 不受影响——只有跨段未闭合才传递语境。深度下限 0：多个尾闭括号（…））不再把深度打成负数毒化后续段。
function parenDepthDelta(s) {
  var d = 0
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i)
    if (ch === '\\') { i++; continue }
    if (ch === '（' || ch === '(') d++
    else if (ch === '）' || ch === ')') d--
  }
  return d
}
// 壳共用中间态（task-mw7j4oy4）：前缀识别 → 分隔切分 → 逐段过流水线得 Item 台账（保序、不去重——
// 诊断语义要看到每一段的判定，去重只在上层壳的 files 侧做）。task-mxwnywrk：切分后跨段累计说明括号
// 深度（parenDepthDelta），「起点在前段未闭合括号内」的段带语境标记进流水线（见 looksLikePathRule
// 新分支）。返回 null = 非闸口上报（普通进展）。
function planItemsOf(question) {
  var q = String(question == null ? '' : question).trim()
  var m = /^计划改动[：:]/.exec(q)
  if (!m) return null
  var parts = q.slice(m[0].length).split(/[\n,，;；、]+/)
  var items = [], depth = 0
  for (var i = 0; i < parts.length; i++) {
    items.push(parsePlanItem(parts[i], depth > 0))
    depth = Math.max(0, depth + parenDepthDelta(parts[i]))
  }
  return items
}
// 解析诊断导出（task-mw7j4oy4，只加可观测性、零行为变更）：与 parsePlanFiles 同签名、共用同一条流水线
//（同一 planItemsOf 中间态——硬约束：禁止复制判定逻辑，两套判定必漂移）。返回：
//   null                               = 非闸口上报（与 parsePlanFiles 同判）
//   { files: string[], items: Item[] } = 闸口上报：files 逐字等于 parsePlanFiles 返回值（同一中间态
//                                        取 kept，一致性由构造保证而非事后比对）；items 是每段判定台账。
// Item = { raw: 分隔切分出的原始段（未 trim）, decorated: 剥装饰后·截断前快照（引号命中时=引号内
//          内容，残片哨兵同源）, candidate: 归一候选（被拒恒 ''）, kept: boolean, rule: REJECT_RULES 值 }。
export function explainPlanFiles(question) {
  var items = planItemsOf(question)
  if (items === null) return null
  var files = []
  for (var i = 0; i < items.length; i++) {
    var it = items[i]
    if (it.kept && files.indexOf(it.candidate) < 0) files.push(it.candidate)
  }
  return { files: files, items: items }
}
// ===== 计划闸口解析流水线（task-mw7j45lk 重构：纯函数按调用序排列，均模块私有、测试走 parsePlanFiles 黑盒）=====
// 装饰剥离 stripDecor → 引号提取 extractQuoted / 截断 truncateAtDelim → 像路径判定+拒选理由 looksLikePathRule
// → 归一 normTouch，由 parsePlanItem 按旧实现的顺序组装成 Item 台账（task-mw7j4oy4：kept/rule 可观测）。
// ===== 装饰剥离规则表（task-mw7j4ihe：三条写死正则提为模块级 DECOR_PATTERNS，新增形态只追加一行）=====
// 行首序号/项目符号剥离背景（反馈 n-mw506xo40hma，task-mw5ejg4r）：Worker 习惯用 ①②③ 或 1./1)/-/*
// 编号列清单，这些装饰不是路径本体——不剥离会让路径首位变异导致边界比对全量误报（实证：
// '①原型/…/rule_engine.py' 的 ① 保留在路径首位，CJK+扩展名通过 likePath 判定照常入选，但目录
// 锁 f.indexOf(pfx)===0 因首位是圈号恒 false → 9 文件全量越界；与 glob 展开无关）。
// 叠加装饰（'- 1. ①path'）旧实现三步剥离按固定顺序各跑一次、从不回头——列表符步剥完 '- '，新露出的
// '1. ①' 被序号步剥掉 '1. ' 后再露出的 ① 无人处理，圈号残留路径首位。子卡 task-mw7j45lk 改为幂等
// 循环到不动点；本卡只把三条正则表驱动化（正则逐字未动、行为逐字等价，golden 基线 + 形态矩阵锁死）。
// 顺序不敏感：每轮全跑所有规则，叠加装饰逐层剥净；表内顺序沿用旧实现（列表符 → 圈号 → 数字序号）便于
// 逐字比对，单层装饰第二轮为空操作。每条规则上方注释即「覆盖区间」，新增装饰形态只追加一行。
var DECOR_PATTERNS = [
  // 列表符：'-' '*' '•' '·' + 尾随空白（'- path' / '* path' / '• path' / '· path'）
  /^[-*•·]\s+/,
  // 圈号/项目符号类：①-⑳ U+2460-2473、带圈字母数字 U+2474-2487、实心圈数字 U+2776-2793、
  // ㉑-㉟ U+3251-325F、㊱-㊿ U+32B1-32BF、中点/项目符号/方块/对勾/三角项目符号，含尾随空白
  /^[\s\u2460-\u2473\u2474-\u247F\u2480-\u2487\u2776-\u2793\u3251-\u325F\u32B1-\u32BF\u00B7\u2022\u25CF\u25A0\u25A1\u2713\u2714\u2023\u2043]+/,
  // 数字序号：数字+分隔符整体剥（1./1、/1)/1：/1:、半角(1)/全角（1）），兼容旧实现 '-' '*' '+' 列表符
  // 分支；纯数字开头的路径首段如 '3rd/lib' 无分隔符不触发（'3. rd/lib' 剥成 'rd/lib' 是可接受语义）
  /^(?:\d{1,2}[.、)\]：:]\s*|[-*+]\s+|[(（]\d{1,2}[)）]\s*)/
]
// 装饰剥离（纯函数）：表驱动逐轮全跑到不动点（规则随 DECOR_PATTERNS 扩展，循环体不再改）。
function stripDecor(s) {
  var v = s, prev
  do {
    prev = v
    for (var i = 0; i < DECOR_PATTERNS.length; i++) v = v.replace(DECOR_PATTERNS[i], '')
  } while (v !== prev)
  return v
}
// 引号包裹路径（「除非引号包裹」例外分支，行内代码反引号）：取首对反引号内容为条目、可含空格，
// 配对后尾巴（说明/注释）一并忽略；无配对返回 null → parsePlanItem 走截断兜底（残留端点反引号仍剥）。
function extractQuoted(v) {
  var bt = /^`+([^`]+)`+/.exec(v)
  return bt ? bt[1] : null
}
// 截到首个空白/全角标点前的路径前缀（task-mvr44s0y）：截完是「行首前缀」——路径在前的
// 混合行（「path（注释）」「path — 说明」「path 说明文字」）截出路径本体；散文段（说明在
// 前、路径碎片在后）截完是散文首词，过不了像路径判定 → 整条丢弃（选定语义，断言锁死）。
// 半角冒号不在截断类内（Windows 盘符 C:\ 合法）；截断类含括号与空白，是旧「括号/破折号尾巴剥离」
// 的严格超集。
function truncateAtDelim(v) {
  var cut = v.search(/[\s，；、：（）()「」『』《》〈〉【】〔〕“”‘’…—·～！？]/)
  return cut >= 0 ? v.slice(0, cut) : v
}
// 说明语境尾巴检测（task-mwqu6hx2 复发样本②）：尾巴 = 截断前快照 fragSrc 里路径 token v 之后的内容
//（截断语义下 v 本是 fragSrc 前缀；含剥反引号偏差时取 v 在 fragSrc 中首处，容差内仍准）；剥掉截断
// 类分隔符（truncateAtDelim 同款字符类 + 半角连字符——尾巴必以触发截断的分隔符开头）后以复合说明词
//（例外登记/登记/备注，刻意不含裸「说明」——合法尾注行不误杀，见上方注释）开头 → 命中。引号包裹
// 分支 fragSrc===v、尾巴恒空（显式反引号=Worker 对「这条真是路径」的显式背书，配对后尾巴按既有
// 语义忽略，不受本判定影响）。
var EXPLAIN_TAIL_RE = /^[\s，；、：（）()「」『』《》〈〉【】〔〕“”‘’…—·～！？\-]*(例外登记|登记|备注)/
function explainTailHit(fragSrc, v) {
  if (!fragSrc || !v || fragSrc === v) return false
  var at = fragSrc.indexOf(v)
  return at >= 0 ? EXPLAIN_TAIL_RE.test(fragSrc.slice(at + v.length)) : false
}
// 像路径判定（task-mvqfl7in，n-mvqfiofr0kt9 误报实证）：无路径特征的纯散文行（如「调研文件
// 清单」「只动解析不动闸口比对」及截断后的散文首词）不入选；含路径分隔符（'/' 或 Windows
// 反斜杠——normTouch 同源等价）或以代码扩展名结尾（宽正则，.mjs/.md/.json/.py/.yml 等）才
// 入选；条目全被丢光走既有「空清单」语义（rpc.mjs 有前缀但零路径 → 重报提示自纠正）。
// 判定在归一前做：`lib/`、`D:\dir` 的分隔符证据会被 normTouch 剥尾斜杠/改写，先记再归一。
// 解析伪影收紧（task-mvtz2jjq，n-mvtejrusnhi6 生产实证两类碎片——「仲裁扩权后重派仍被拦」的
// 真凶不是闸口不认 extraTouches[闸口 rpc.mjs 已读 effectiveTouches]，而是这两类残片被误判路径
// 后永远不在边界内）：①含中日韩字符（CJK 统一表意 + 全角形式区）的 token——「调用点/接线断言
// 仍锁」这类含半角斜杠的中文散文片即死（v1.9.2 当时的假设「本仓库路径全 ASCII」，通用看板不成立）；
// ②正则/代码残片：以 '/' 开头且其后含 '(' 或 '\' 转义 → 判非路径（`/if \(...` 即死）。
// CJK 分级（task-mw147o79，n-mw0m55m6v5bg ontology 板 5 格式全灭实证）：v1.9.2 的 CJK 一刀切把
// 中文文件名真路径一起拒了（「原型/规则管理/规则管理控制台-v1.html」→ files 恒 0，闸口机器比对对
// 中文路径形同虚设）——与 v1.9.2 病例方向相反（那次散文片误入选，这次真路径误拒选）。判据取「结尾
// 是否 ASCII 文件扩展名」：含 CJK 的 token 必须带扩展名才算路径（中文文件名真路径必带 .html/.py/
// .mjs 等），无扩展名的中文散文片（「调用点/接线断言仍锁」有斜杠无扩展名）继续拒；ASCII token 判定
// 逐字不变（分隔符或扩展名任一即可，含无扩展名的 ASCII 目录）。两者只校正「伪路径入选/真路径拒选」，
// normTouch 归一语义、frag 残片哨兵、touchCovers 覆盖规则逐字不动。
// 复发误报收紧（task-mwqu6hx2，n-mvqfiofr0kt9 2026-11-21 复发样本——既往四轮修复后仍复发）：
// ①下划线开头的标识符不是路径：`_drift_counts/_drift_summary_zh/_drift_family_of_path` 是 Python
// 方法名清单（斜杠是方法并列分隔符，不是路径分隔符），旧判定「含分隔符即入选」把它当路径 → 永远
// 不在 touches 边界内 → 假越界。判据：token 以 '_' 开头即拒（即使含 '/'，不看扩展名不看分隔符）——
// Python _xxx / JS __xxx 私有标识符形态与真实路径的分界；含下划线的真实路径（tests/test_x.py）不
// 受影响（只有「开头」下划线才拒）。
// ②说明语境识别：`src/routes.tsx 例外登记说明（legacy 例外登记）` 是「legacy 例外登记」语境里的
// 说明文本（Worker 在解释例外登记、不是声明要改 src/routes.tsx），但该 token 有分隔符有扩展名、
// 截断后完整通过路径判定 → 误入选。判据：路径 token 之后（截断前快照里）紧跟复合说明词（例外
// 登记/登记/备注）→ 整条判说明文本。刻意不含裸「说明」：『path 说明』『path 说明文字』是
// task-mvr44s0y 选定语义断言锁死的合法路径行（尾注=annotation，截到路径前缀入选），简单拒「说明」
// 关键词会把它们一起误杀——语境标志取「例外登记/登记/备注」复合说明词（复发样本的标志词族）。
// 拒选理由台账（task-mw7j4oy4：判定与文案共用同一事实源）：rule 字符串唯一出处——parsePlanItem 写入
// Item.rule，rpc.mjs 闸口文案只引用 items[].rule、不重写字面量。枚举与旧 looksLikePath 布尔分支一一对应
//（零行为变更，静态期望在测试锁字面量）：
//   ok             = 入选（旧判定返回 true）
//   empty          = 剥装饰/截断后无内容（旧 !v 短路）或归一后为空串（旧壳对空串回传去重跳过）
//   regex-fragment = 正则/代码残片（旧 frag 哨兵拒）
//   cjk-no-ext     = 含 CJK、无 ASCII 扩展名、有分隔符（中文散文片的「像路径」形态）
//   no-path-shape  = 无任何路径特征（ASCII 无分隔符无扩展名，或 CJK 无扩展名也无分隔符的纯散文词）
//   underscore-ident = 下划线开头的标识符（Python 方法名清单；含 '/' 也拒——task-mwqu6hx2 复发样本①）
//   explain-context  = 说明语境文本（路径后紧跟 例外登记/登记/备注 复合说明词——task-mwqu6hx2 复发样本②；
//                      前段未闭合说明括号内的切段——task-mxwnywrk，n-mvqfiofr0kt9 2026-12-20 复发样本）
//（两新值随 task-mwqu6hx2 增分支新增；rpc.mjs 闸口文案只引用 items[].rule 动态渲染，零接线改动）
var REJECT_RULES = {
  OK: 'ok',
  EMPTY: 'empty',
  NO_PATH_SHAPE: 'no-path-shape',
  CJK_NO_EXT: 'cjk-no-ext',
  REGEX_FRAGMENT: 'regex-fragment',
  UNDERSCORE_IDENT: 'underscore-ident',
  EXPLAIN_CONTEXT: 'explain-context'
}
// 判定即理由（task-mw7j4oy4 台账化）：本函数直接产出 REJECT_RULES 值，kept = (rule === OK)——拒选
// 理由不是事后猜测而是判定分支本身，判定与文案不可能漂移。布尔→规则映射与旧实现逐字对齐：frag →
// REGEX_FRAGMENT；cjk&&!hasExt → 有分隔符 CJK_NO_EXT / 无分隔符 NO_PATH_SHAPE；!cjk&&!hasExt&&!分隔
// 符 → NO_PATH_SHAPE；其余（cjk&&hasExt，或 !cjk&&(分隔符||hasExt)）→ OK。三个谓词逐字未动。
// task-mwqu6hx2 增两分支（复发样本①②）：v 以 '_' 开头 → UNDERSCORE_IDENT（frag 之后、先于既有形态
// 分支——方法名/私有标识符优先归因）；走到 OK 前先过说明语境尾巴（explainTailHit）——只对本会入选
// 的路径形态生效（非路径 token 照旧记原拒选理由，台账归因不漂移），命中 → EXPLAIN_CONTEXT。
// task-mxwnywrk 增一分支（n-mvqfiofr0kt9 2026-12-20 复发样本）：第三参 inExplainParen = 本段起点落在
// 前段未闭合说明括号内（parenDepthDelta 跨段深度追踪；反引号显式包裹豁免由 parsePlanItem 合成后传入）
// → EXPLAIN_CONTEXT——括号内切段失去语境的斜杠分隔方法名清单不再入选。无括号语境的同形态 token
//（真实无扩展名目录）照旧 OK：不能「含斜杠+无扩展名」一刀切，括号语境是唯一判别式。
function looksLikePathRule(v, fragSrc, inExplainParen) {
  var cjk = /[\u4e00-\u9fff\uff00-\uffef]/.test(v)
  var frag = /^\//.test(fragSrc) && /[()\\]/.test(fragSrc.slice(1))
  var hasExt = /\.[a-z0-9]{1,6}$/i.test(v)
  if (frag) return REJECT_RULES.REGEX_FRAGMENT
  if (/^_/.test(v)) return REJECT_RULES.UNDERSCORE_IDENT
  if (cjk && !hasExt) return /[\/\\]/.test(v) ? REJECT_RULES.CJK_NO_EXT : REJECT_RULES.NO_PATH_SHAPE
  if (!cjk && !hasExt && !/[\/\\]/.test(v)) return REJECT_RULES.NO_PATH_SHAPE
  if (explainTailHit(fragSrc, v)) return REJECT_RULES.EXPLAIN_CONTEXT
  // 说明括号内切段（task-mxwnywrk）：括号内斜杠分隔的方法名清单失去语境后被误判路径——本段起点在
  // 前段未闭合括号内（调用侧已合成反引号显式包裹豁免）且本会入选 → 整段判说明文本；非路径 token 在
  // 上方分支照旧记原拒选理由（台账归因不漂移）。
  if (inExplainParen) return REJECT_RULES.EXPLAIN_CONTEXT
  return REJECT_RULES.OK
}
// 单条解析流水线（旧实现循环体 L98-148 逐字提出）：顺序——列表符/圈号/序号剥离（stripDecor，幂等）
// → 引号对提取（extractQuoted）/ 首空白全角标点截断（truncateAtDelim）→ 残留反引号剥 → trim →
// 像路径判定+拒选理由（looksLikePathRule）→ 归一（normTouch）。fragSrc 是流水线内局部变量传递：残片哨兵证据取自
// 「剥装饰后、截断前」快照（task-mvtz2jjq：正则残片 `/if \(isHungKillFailure/` 的首空白截断会把斜杠
// 后的 '(' 与 '\' 转义一起截掉、只剩 `/if`——截断后再看哨兵就丢了证据，故看截断前内容；引号提取
// 命中时与条目内容同步）。旧实现循环内手动同步三次（记录 → 剥装饰后更新 → 引号提取后再更新），漏
// 一处残片哨兵证据就错——重构收拢到流水线此处一地，消除该隐患。task-mw7j4oy4：返回改为 Item 台账
//（kept=true 时 candidate 为归一路径；被拒 kept=false、rule 记拒选理由——旧「空串=被拒」语义由 kept
// 表达，归一后空串同判被拒〔normTouch('./')==='' 旧实现回传空串被壳跳过，kept 语义逐字等价〕；壳对
// kept 项去重跳过，拒选标注零行为变更）。task-mxwnywrk：增第二参 inExplainParen（planItemsOf 括号
// 深度追踪传入）；反引号显式包裹（quoted）是 Worker 对「这条真是路径」的显式背书，豁免说明括号语境
//（与 explainTailHit 引号分支同款豁免），合成后作 looksLikePathRule 第三参。
function parsePlanItem(raw, inExplainParen) {
  var v = stripDecor(raw.trim())
  var fragSrc = v
  var quoted = extractQuoted(v)
  if (quoted !== null) { v = quoted; fragSrc = v } else { v = truncateAtDelim(v) }
  v = v.replace(/^`+|`+$/g, '').trim()
  if (!v) return { raw: raw, decorated: fragSrc, candidate: '', kept: false, rule: REJECT_RULES.EMPTY }
  var rule = looksLikePathRule(v, fragSrc, inExplainParen && quoted === null)
  if (rule !== REJECT_RULES.OK) return { raw: raw, decorated: fragSrc, candidate: '', kept: false, rule: rule }
  var cand = normTouch(v)
  if (!cand) return { raw: raw, decorated: fragSrc, candidate: '', kept: false, rule: REJECT_RULES.EMPTY }
  return { raw: raw, decorated: fragSrc, candidate: cand, kept: true, rule: REJECT_RULES.OK }
}
// touch 模式单向覆盖判定：pattern 的声明范围是否 ⊇ 计划文件 file。
// ⚠️ 与 matchOne 的区别：matchOne 对称（目录锁两个方向都试，服务「冲突保守判定」——宁误拦不漏拦）；
// 计划闸口必须单向——file 侧更宽（如 file='src/**' 而 pattern 只是其中一个具体文件）不算覆盖，
// 否则越界计划会被反向匹配误放。其余规则（目录锁 / *.ext / 父目录链 / 裸名纪律）与 matchOne 同款。
// 例外：边界对齐后缀归一（本函数内「边界对齐后缀归一」注释块）是闸口专有的「同文件异形态」判定，
// matchOne（锁语义，逐字不动）不设此规则——锁是强制层，不容形态错配误放。
export function touchCovers(pattern, file) {
  var p = normTouch(pattern), f = normTouch(file)
  if (!p || !f) return false
  if (p === f) return true
  // 边界对齐后缀归一（task-mw0f2zoc，task-mw0dz3ki 三条真路径全误报实证）：声明侧带工作区前缀
  //（'task-board-plugin/packages/x/a.js'）而计划侧是仓库相对路径（'packages/x/a.js'），或反向——
  // 同一条文件的两种书写形态，L140 逐字比对与下面目录锁/通配/目录链/裸名分支全都不中，被误判越界。
  // 判据：短侧必须是长侧的「边界对齐后缀」（长侧该位置前一段必须带 '/'——'x/packages/a.js' 命中
  // 'packages/a.js'，'ages/a.js' 不命中 'packages/a.js'），双向各一条。
  // 护栏（三项，别顺手放宽）：①短侧必须含 '/'（多段路径）——裸名 'README.md' 与顶层 'src' 不进本
  // 规则，否则 'README.md' 会退化成全树同名匹配（裸名纪律见本函数末尾裸名分支）；②本规则只做「同文件
  // 异形态」归一，不扩大覆盖范围（'*/lib/core.mjs' 泛型短路径理论上可后缀命中别棵子树同名文件，
  // 闸口是警示层非强制层：锁语义 matchOne 逐字不动、精确判定，残余由 Verifier 范围核查 + 主窗口
  // 提交纪律兜底，接受）；③方向敏感语义不变——本规则虽排在目录锁/通配/目录链之前，但只在「一侧
  // 是另一侧边界对齐后缀」时短路，其余一律落到既有分支，五个既有分支逐字未动。
  if ((p.indexOf('/') >= 0) && (p.length < f.length) && f.slice(-(p.length + 1)) === '/' + p) return true
  if ((f.indexOf('/') >= 0) && (f.length < p.length) && p.slice(-(f.length + 1)) === '/' + f) return true
  // 目录锁：'dir/**' 覆盖 dir 下任意路径（含更窄的子目录锁——'src/**' 覆盖 'src/lib/**'）；
  // 前缀含 '*' 走 dirLockCovers 段通配（中段单星匹配一层目录，task-mws9lmos），无 '*' 字面量语义不变
  var pfx = dirLockPrefix(p); if (pfx && dirLockCovers(pfx, f)) return true
  // 通配扩展名：'*.ext' 覆盖以该扩展名结尾的具体文件（f 也是 '*.ext' 时上面已判完全相等）
  if (isStarDot(p)) return f.length > p.length - 1 && f.slice(-(p.length - 1)) === p.slice(1)
  // glob→RegExp 兜底（task-mx3p5zum）：目录锁（'/**' 结尾，分支 3 已判）与 '*.ext'（分支 4）之外
  // 的明确 glob 形态——'a/**/*.py'（目录 glob+扩展名，n-mx37jvre3sqy 27 文件误报实证）、'a/*.py'、
  // 'a/*/b.py'、'**'、'**/*.py'——走共享 globCovers。单向（只展开 pattern 侧：具体 pattern 不进、
  // file 侧含 '*' 只当字面串）；'a/**' 不盖目录本体等语义与 dirLockCovers 逐字对齐。无 '*' 纯
  // 路径不进本分支，既有五分支逐字未动。
  if (globCovers(p, f)) return true
  // 任一侧含 '/' 走目录链判定（与 matchOne 同口径）：p 是 f 的父目录链（'lib'、'src/lib' 都覆盖
  // 'src/lib/core.mjs' 形态的后代文件）；只此一个方向——f 是 p 的父级不算（方向敏感）
  if (p.indexOf('/') >= 0 || f.indexOf('/') >= 0) return f.indexOf(p + '/') === 0
  // 两侧都无 '/' 才是裸名对裸名：同名即覆盖（f 含 '/' 时上面目录链分支已处理，裸名 'core.mjs'
  // 盖不到 'a/core.mjs'——与 matchOne 裸名纪律同款）
  return baseOf(p) === baseOf(f)
}
// 计划清单 vs touches 的反向判定：返回未被任何 touch 模式覆盖的越界文件清单（归一后，保序）。
// 注意：touches 为空时本函数语义是「全部越界」——「卡无 touches → 跳过比对」是调用方的分支
//（rpc progress 分支先判 touches 非空调用本函数），别在调用方把空 touches 当「全合规」短路进来。
export function planOutsideTouches(touches, files) {
  var th = Array.isArray(touches) ? touches : []
  var out = []
  var list = Array.isArray(files) ? files : []
  for (var i = 0; i < list.length; i++) {
    var f = normTouch(list[i])
    if (!f) continue
    var covered = false
    for (var j = 0; j < th.length; j++) { if (touchCovers(th[j], f)) { covered = true; break } }
    if (!covered) out.push(f)
  }
  return out
}

// ===== 「撞他卡有效锁」判定（task-mvonytz3，冲突三时刻之「运行中漂移」+ 等锁自动复工共用）=====
// 计划/扩权清单逐条 vs 他卡有效锁集（touches ∪ extraTouches；持锁口径唯一出处=holdsFiles：
// in-progress+claimedBy / verifying，resolved/cancelled/archived 即放）。本卡自身排除（taskId）。
// 只供警示与等锁判定，绝不阻断——硬拦写盘不在看板能力面，残余由验收 diff 审计 + 主窗口提交纪律兜底。
// 消费点三处同口径：① task_arbitrate expandTouches 冲突预检 ② 计划闸口双查（planGateApply）
// ③ poolCycle 等锁自动复工扫描（waitingLock 释放判定）。
// 返回 [{ file, holders: [{ id, status }] }]（file 为归一后的路径；holders 按 tasks 顺序）。
export function planLockConflicts(d, taskId, planFiles) {
  var out = []
  if (!d || !Array.isArray(d.tasks)) return out
  var list = Array.isArray(planFiles) ? planFiles : []
  if (!list.length) return out
  var holds = holdsFiles(d)
  for (var i = 0; i < list.length; i++) {
    var f = normTouch(list[i])
    if (!f) continue
    var holders = []
    for (var j = 0; j < holds.length; j++) {
      var h = holds[j]
      if (!h || h.id === taskId) continue
      if (overlapsTouches([f], h.touches)) holders.push({ id: h.id, status: h.status || '' })
    }
    if (holders.length) out.push({ file: f, holders: holders })
  }
  return out
}

// ===== 依赖校验（#18）=====
// 存在性 + 自引用 + DFS 环检测；返回错误消息或 null
export function validateDeps(d, taskId, deps) {
  if (!Array.isArray(deps)) return 'dependsOn must be array'
  for (var i = 0; i < deps.length; i++) {
    var dep = deps[i]
    if (dep === taskId) return 'self-dependency: ' + dep
    if (!d.tasks.find(function (x) { return x.id === dep })) return 'dependency not found: ' + dep
  }
  var visited = {}
  function reaches(cur) {
    if (cur === taskId) return true
    if (visited[cur]) return false
    visited[cur] = true
    var ct = d.tasks.find(function (x) { return x.id === cur })
    var cd = (ct && Array.isArray(ct.dependsOn)) ? ct.dependsOn : []
    for (var k = 0; k < cd.length; k++) { if (reaches(cd[k])) return true }
    return false
  }
  for (var j = 0; j < deps.length; j++) { if (reaches(deps[j])) return 'circular dependency via: ' + deps[j] }
  return null
}
// 依赖全部满足（resolved/archived 视为满足）
export function depsSatisfied(d, t) {
  if (!Array.isArray(t.dependsOn) || t.dependsOn.length === 0) return true
  return t.dependsOn.every(function (id) { var x = d.tasks.find(function (y) { return y.id === id }); return x && (x.status === 'resolved' || x.status === 'archived') })
}
// 依赖被永久阻断（依赖已 cancelled）
export function depsCancelled(d, t) {
  if (!Array.isArray(t.dependsOn) || t.dependsOn.length === 0) return false
  return t.dependsOn.some(function (id) { var x = d.tasks.find(function (y) { return y.id === id }); return x && x.status === 'cancelled' })
}

// ===== 管线分类（#19）：任务性质优先于验收脚本，规则先行，兜底 full（宁严勿漏）=====
// 引力井修复（task-mwk2enp8，用户 2026-11-17 实证）：旧序是「先看 acceptance（有验收脚本→full）、
// 再看任务性质」，而「回归测试/写文档/巡检」恰恰是最该带验收命令的活，于是它们一挂 acceptance 就被
// 吸进 full——观测分布 full=234 / work=30 / direct=20（full 占 82%），实证误判「E2E：v1.8.3 全链回归」
// 与「README 补拆解官工作流指南」双双落 full。新序把判定颠倒过来：
//   ① 主窗口亲办（问答/解释类）→ direct（问了就是问，不看 acceptance）
//   ② 任务性质=回归/巡检/盘点/文档/整理/总结/报告/指南/白皮书/readme/分析文 → work（**不看 acceptance**）
//   ③ 有验收脚本（acceptance 非空）→ full
//   ④ 兜底 → full
// 边界一（只看 title，不读 description）：词族只匹配 title。title 是任务性质的最强信号；description 里
//   提到「回归/文档」通常是附带动作而非任务本体——「修 planGate 圈号污染」的描述即便写了「回归验证」，
//   也不能因此被判 work（读 description 会把修 bug 的卡误判成回归卡）。
// 边界二（title 含「修」→ 优先 full）：修 bug 才是本体。「巡检三连修：草稿发布预警」这类标题虽命中 work
//   词族（巡检），目的却是改代码，仍归 full；故「含『修』」时不走 work 分支（修/修复/修改/修订…同族）。
//   work 词族本身不含「修」字，故该守卫只影响「修 + work 词」这种混装标题。
export function classifyPipeline(t) {
  var title = String(t.title || '')
  var text = title.toLowerCase()
  if (/解释|为什么|是什么|区别|对比|说明一下|是什么意思|how to|what is|why /.test(text)) return 'direct'
  if (!/修/.test(title) && /回归|巡检|盘点|文档|调研|整理|总结|报告|指南|白皮书|readme|分析文/.test(text)) return 'work'
  if (t.acceptance && String(t.acceptance).trim()) return 'full'
  return 'full'
}

// ===== 配置（一次性派发模型：max*=并发上限；min* 字段保留仅为兼容旧看板文件，引擎不使用）=====
// 两级超时：软超时（默认 30min）只上报主窗口提醒，不杀 run；硬超时（默认 120min）才兜底
// dispose 释放并发位——人在线时由人决策，人不在时系统兜底。
// feedbackEnabled（学习飞轮 v1 总开关，默认开）：关掉后不生成候选教训、prompt 不提软召回、
// 详情页沉淀按钮不渲染。老看板文件没有该字段 → 默认 true（normalizeBoard 补齐）。
// 回执开关（设置区「通知」小节，双布尔，缺省 true = 现状不变）：
//   notifyDispatch=false → 派发回执（任务被 Worker/Verifier 领走时播报）不入聚合队列；
//   notifyDone=false     → 完成回执（任务完成/阻塞时聚合播报）不入聚合队列。
// 只闸「回执」两条入口；歧义裁决通知（notifyMainWindow）是裁决通道不是回执，不接入开关。
// 史诗拆分总开关 epicSplit（入池配置弹层「功能」小节，缺省 true = 现状不变）：**只关引导，不禁机制**——
//   false → ① Team 提示词第 6~8 条拆分 doctrine 整条不注入（policy.splitRuleOf）；② create-task RPC 与
//           task_create 工具的返回体不再附 suggestSplit 软提示（policy.withSplitHint 第三参门禁）。
//   机制照常：显式传 parentId 建子卡、史诗自动收口（checkParentAuto）、hooks 状态机都不看这个开关——
//   用户/主窗口明确要拆的时候不受阻（关的是"主动劝你拆"，不是"不许你拆"）。
// 边界：task_create 工具描述里的 TASK_SIZE_CONTRACT 是**静态工具契约**（工具定义会快照进 request header，
//   dsh-session 校验 description 必须是 string），没有按板动态能力，因此不随本开关走——这也是「关引导」
//   只覆盖两处**动态引导**（Team 提示词条款 + suggestSplit 软提示）的原因。
// Worker 可续跑开关 workerContinuable（task-muw5gnhv，缺省 true = 新行为即默认）：门禁**只在
//   dispatch.spawnOneShot 的 Worker 分支**生效——true 走 subagents.startContinuable（rec 持 childId，
//   turn 结算靠 host 事件 agent/status running→idle），false 逐字回退旧的 subagents.start() 一次性路径
//   （run.result 结算）。Verifier/hook run 一律照旧 one-shot，不看这个键（它们无续跑语义）。
//   消费点只有派发引擎（spawn 时读一次 cfg 快照），所以不需要 feedbackEnabled/epicSplit 那样的热路径缓存。
// Verifier 自测指南开关 verifyUserGuide（设置区「通知」小节旁「验收」小节，缺省 true）：
//   false → ① Verifier prompt 不拼 USER_GUIDE_CONTRACT 指南段（省 token）；
//           ② 验收落账（settleVerifier/board_verdict）不挂 t.verification.userTest；
//           ③ client 详情页自测指南块与报告「本版自测清单」段整块不渲染。
//   消费点同为 spawn/结算时读 cfg 快照，无需热路径缓存。
// ===== 力度路由表（task-mvnemvf5 地基）：laneModels 三档 × 双角色 =====
// 形态固定为 { light/standard/heavy: { worker, verifier } }，**槽位=有序字符串数组**
// （task-mvnxckhq 同档优先序：第一位=首选，取模按序取首个健康模型——偏好序非故障序）；
// 空数组槽位 = 继承下一级（取模链：卡级 t.model → laneModels[t.size][role] → 板级 workerModel/verifierModel → 父模型）。
// 兼容零迁移：老看板/老调用方的单字符串槽位归一为单元素数组（空串→空数组，语义与旧空串逐字一致）；
// 脏值收敛：非对象/未知档/未知角色键一律归一为同形空数组；槽位内非字符串项丢弃、字符串 trim、空串项丢弃（保序）。
// 消费面（spawnOneShot 取模链、get-tasks 透出、set-board-config 部分合并基座）只认这一个形态，不各自兜底。
// 卡级字段 t.size（∈ TASK_SIZES，可缺省）与 t.model（可缺省字符串）不动存量卡：缺字段=标档语义，零迁移。
export var TASK_SIZES = ['light', 'standard', 'heavy']
// ===== Team 板力度档位硬闸（task-mvomad2c 点菜 A 修正稿）：teamMode 板上建卡/发布缺 size 一律拒 =====
// 适用面：create-task RPC / task_create 工具 / update-task publish / batch-op publish 四入口同文案拒写；
// 非 Team 板零约束零提示（缺字段=标档语义照旧，存量卡零迁移）。错误文案自带三档语义，便于自助修正。
export var TEAM_SIZE_REQUIRED_ERR = 'Team 模式板建卡/发布必须显式设力度档位 size：light=单点小改/文档/配置，standard=常规模块改动（缺省），heavy=跨模块/高风险/需强推理'
// ===== 复合槽位形态（task-mwkbmu9k）：槽位值支持 {id, effort?} 对象（思考等级随槽位声明）=====
// 形态扩展：laneModels 槽位 string | {id,effort?} | (string|{id,effort?})[]；workerModel/verifierModel
// string | {id,effort?}；fallbackModels (string|{id,effort?})[]。纯字符串=不指定 effort（模型默认档，
// 零回归）；对象形态归一为 {id, effort}（effort 省略/空串时不带该字段），其余键一律丢弃。
// 归一出口保持两种形态并存：字符串（老数据/未配 effort）或 {id, effort}（新配）——下游按形态取 effort。
// effort 合法性（该模型支不支持这档）是写路径校验的事（rpc.mjs set-board-config 查 list-models 的
// efforts 清单），归一层只做形态防御（id 非空 string、effort 非空 string）。
// 槽位对象归一：有效 → {id, effort?}（新对象，只含这两键）；无效（非对象/数组/id 缺失或空）→ null。
export function normalizeSlotObj(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  var id = typeof v.id === 'string' ? v.id.trim() : ''
  if (!id) return null
  var out = { id: id }
  if (typeof v.effort === 'string' && v.effort.trim()) out.effort = v.effort.trim()
  return out
}
// 单模型槽（workerModel/verifierModel）归一：字符串 → trim（空=清除）；{id,effort?} 对象 → 归一对象；
// 其余（数字/布尔/null/无效对象）→ ''（清除——与旧「非字符串=清除」口径逐字一致；写路径有 fail-loud 前置）。
export function normalizeModelSlot(v) {
  if (typeof v === 'string') return v.trim()
  var o = normalizeSlotObj(v)
  return o || ''
}
// 档位槽单槽归一（set-board-config 写入与读路径归一共用同一口径）：
// 字符串 → trim 后非空则单元素数组、空串 → 空数组（=清槽/继承下一级）；对象 → 单元素数组（复合形态）；
// 数组 → 逐项滤脏保序（字符串项/对象项各自归一，脏项丢弃）；其他 → 空数组。
export function normalizeLaneSlot(v) {
  if (typeof v === 'string') { var s = v.trim(); return s ? [s] : [] }
  var o = normalizeSlotObj(v)
  if (o) return [o]
  if (!Array.isArray(v)) return []
  var out = []
  for (var i = 0; i < v.length; i++) {
    if (typeof v[i] === 'string') { var s2 = v[i].trim(); if (s2) { out.push(s2); continue } }
    var oi = normalizeSlotObj(v[i])
    if (oi) out.push(oi)
  }
  return out
}
export function normalizeLaneModels(v) {
  var out = { light: { worker: [], verifier: [] }, standard: { worker: [], verifier: [] }, heavy: { worker: [], verifier: [] } }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (var i = 0; i < TASK_SIZES.length; i++) {
      var lane = v[TASK_SIZES[i]]
      if (lane && typeof lane === 'object' && !Array.isArray(lane)) {
        out[TASK_SIZES[i]].worker = normalizeLaneSlot(lane.worker)
        out[TASK_SIZES[i]].verifier = normalizeLaneSlot(lane.verifier)
      }
    }
  }
  return out
}
// ===== 备用模型链（task-mvnqxlpn）：fallbackModels 有序数组（板级，每板供应商组合不同）=====
// 原形事故：2026-10-24 glm 撞 5h 限额（429 带重置时间），重派还是 glm 继续撞——C5 只做了同表降档，
// 缺跨供应商备用链。语义：取模候选被判「冷却中/熔断中」时，先按本链顺序找第一个健康模型
// （同档替代，保住能力水位），链尽才走原降级路径（降档/降跳），最后 parent 兜底。
// 形态固定为字符串或 {id,effort?} 复合对象的有序数组（provider/model 复合格式）；缺省 [] = 不启用
//（行为与现状逐字一致）。脏值收敛：非数组→[]；逐项字符串 trim 非空保留、复合对象归一 {id,effort?} 保留、
// 其余丢弃——消费面（spawnOneShot 取模链、get-tasks 透出、set-board-config 写入）只认这一个形态，不各自兜底。
export function normalizeFallbackModels(v) {
  if (!Array.isArray(v)) return []
  var out = []
  for (var i = 0; i < v.length; i++) {
    if (typeof v[i] === 'string') { var s = v[i].trim(); if (s) { out.push(s); continue } }
    var o = normalizeSlotObj(v[i])
    if (o) out.push(o)
  }
  return out
}
// ===== 板级 artifacts 生成物声明（task-mw00g0sl，L1 声明式跨生态泛化）=====
// 背景：内置噪声表（health.mjs TOUCH_NOISE_PATHS 的 'lib/client.js'）是本仓库 npm 方言——非 node 工程
// 的「改了 proto 没重新生成 _pb2.py」「改了源码没重新 uv build」全不命中，健康度归因对 Python/Go 等项目
// 等于失效。泛化口径：板级声明 boardConfig.artifacts = 生成物路径/glob 清单（工程属性，声明在板上而非
// 每张卡——task_create/task_update 刻意不加该字段）；消费点：health 噪声过滤（叠加在内置默认表之后）与
// 计划闸口生成物提示（rpc.mjs planGateApply），归一出口只此一处。
// 形态：字符串数组（glob 形态原样保存不展开）；脏值收敛：非数组→[]、逐项非字符串丢弃、normTouch 归一
//（\→/、去 ./ 前缀、去尾 /、trim）、空串丢弃、去重保序、上限 50（超出截尾）——写入（set-board-config）
// 与读取（cfg()）共用本出口。空数组=清除声明；缺字段 → []：无声明时全部行为与旧版逐字一致。
export function normalizeArtifacts(v) {
  if (!Array.isArray(v)) return []
  var out = []
  for (var i = 0; i < v.length && out.length < 50; i++) {
    if (typeof v[i] !== 'string') continue
    var p = normTouch(v[i])
    if (p && out.indexOf(p) < 0) out.push(p)
  }
  return out
}
// ===== 模型健康嗅探（task-mvoulhm7）=====
// 主动探测只打已配置模型：板级 Worker/Verifier ∪ 三档双角色槽位 ∪ fallbackModels，去重且不全目录扫。
// probeEnabled=false 只停主动请求，冷却/熔断/run 被动聚合与调度消费照常；间隔缺省 15min，钳 1~1440。
export function normalizeProbeIntervalMin(v) {
  var n = Number(v)
  if (!isFinite(n) || n <= 0) n = 15
  return Math.max(1, Math.min(1440, Math.round(n)))
}
export function configuredModelIds(d) {
  d = d || {}
  var c = cfg(d), out = [], seen = {}
  function add(v) {
    var s = ''
    if (typeof v === 'string') s = v.trim()
    else if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.id === 'string') s = v.id.trim() // 复合形态取 id（task-mwkbmu9k）
    if (s && !seen[s]) { seen[s] = true; out.push(s) }
  }
  add(d.workerModel); add(d.verifierModel)
  for (var i = 0; i < TASK_SIZES.length; i++) {
    var lane = c.laneModels[TASK_SIZES[i]]
    for (var j = 0; j < lane.worker.length; j++) add(lane.worker[j])
    for (var k = 0; k < lane.verifier.length; k++) add(lane.verifier[k])
  }
  for (var f = 0; f < c.fallbackModels.length; f++) add(c.fallbackModels[f])
  return out
}
// get-tasks 的公开健康视图：内部按会话分桶（熔断本就以 sid|model 为键），公开仍是 {modelId:entry}。
// 每次读都按原冷却/熔断表现算有效状态，过期冷却无需等下一次派发心跳即可从 GUI 消失。
export function modelHealthView(d, bucket, opts) {
  opts = opts || {}
  var ids = configuredModelIds(d), health = bucket || {}, bad = opts.badModels || {}, cooldown = opts.modelCooldown || {}
  var sid = String(opts.sid || ''), now = Number(opts.now) || Date.now(), out = {}
  for (var i = 0; i < ids.length; i++) {
    var id = ids[i], raw = health[id] || {}
    // task-mvrqdw4k：degraded 派生（公开视图与内部 syncModelHealth 同口径；circuit/cooldown 覆盖在下方，优先级不变）——
    // get-tasks 是 UI 健康点唯一数据源，不透出 degraded 则 GUI 永远回退 ⚪未知、降级态不可见。
    var state = raw.observed === 'healthy' ? 'healthy' : (raw.observed === 'degraded' ? 'degraded' : 'unknown')
    var note = raw.observedNote || raw.note || '尚无健康信号'
    var until = Number(cooldown[id]) || 0, cooling = until > now
    if (cooling) { state = 'cooldown'; note = raw.cooldownNote || '模型冷却中' }
    if (bad[sid + '|' + id]) { state = 'circuit'; note = raw.circuitNote || '连续失败，模型熔断中' }
    var entry = { state: state, lastProbe: raw.lastProbe || null, lastSeen: raw.lastSeen || null, note: note }
    if (cooling) entry.until = until
    if (typeof raw.latencyMs === 'number' && isFinite(raw.latencyMs)) entry.latencyMs = raw.latencyMs
    if (Array.isArray(raw.recentRuns) && raw.recentRuns.length) entry.recentRuns = raw.recentRuns.slice(-5)
    out[id] = entry
  }
  return out
}
export function cfg(d) {
  var soft = Math.max(1, Math.min(480, d.softTimeoutMin || 30))
  var hard = Math.max(soft, Math.min(1440, d.hardTimeoutMin || 120))
  // 清理保留天数（卡龄主闸，默认 7 天）：读路径归一，缺字段/脏值=7，钳 1-90。
  var crd = d.cleanupRetentionDays
  if (typeof crd !== 'number' || !(crd >= 1)) crd = 7
  crd = Math.max(1, Math.min(90, Math.round(crd)))
  return { minWorkers: Math.max(0, Math.min(10, d.minWorkers || 1)), maxWorkers: Math.max(1, Math.min(10, d.maxWorkers || 3)), minVerifiers: Math.max(0, Math.min(5, d.minVerifiers || 0)), maxVerifiers: Math.max(0, Math.min(5, d.maxVerifiers || 2)), softTimeoutMin: soft, hardTimeoutMin: hard, cleanupRetentionDays: crd, feedbackEnabled: d.feedbackEnabled !== false, notifyDispatch: d.notifyDispatch !== false, notifyDone: d.notifyDone !== false, epicSplit: d.epicSplit !== false, workerContinuable: d.workerContinuable !== false, verifyUserGuide: d.verifyUserGuide !== false, probeEnabled: d.probeEnabled !== false, probeIntervalMin: normalizeProbeIntervalMin(d.probeIntervalMin), laneModels: normalizeLaneModels(d.laneModels), fallbackModels: normalizeFallbackModels(d.fallbackModels), artifacts: normalizeArtifacts(d.artifacts) }
}

// ===== 看板数据目录（跨重启继承用）=====
// 单独抽成纯函数，是为了让「临时 HOME」可被测试注入：
// os.homedir() 在进程内**首次调用即缓存**，等到测试里再改 env 已经晚了（拿到的是真实家目录）；
// 每次调用都读一遍 env，才能让自测脚本用 temp 目录隔离真实看板（scripts/self-config-inherit.cjs）。
// 优先顺序与 Node 的 homedir 一致：HOME（类 Unix / 显式覆盖）→ USERPROFILE（Windows）→ os.homedir() 兜底。
export function boardDirName() { return (process.env.HOME || process.env.USERPROFILE || os.homedir() || '.') }
export function boardHome() { return path.join(boardDirName(), '.dsh') }

// ===== 看板文件种子 =====
// poolStatus 必须始终在种子/归一化里存在：task_list 工具输出 poolStatus: d.poolStatus，
// 缺字段 = undefined → 工具结果的 lossless-JSON 校验会拒（"value is not lossless JSON"）
// ownerCwd（跨重启继承）：创建该看板的会话工作区路径，继承判定全靠它——取不到就省略字段
// （绝不落空串，否则「路径读不到的多个会话」会被误判成同一工作区）。
export function seed(sid, ownerCwd) {
  var d = { version: 12, ownerSession: sid, boardMode: 'auto', teamMode: false, feedbackEnabled: true, notifyDispatch: true, notifyDone: true, epicSplit: true, workerContinuable: true, verifyUserGuide: true, probeEnabled: true, probeIntervalMin: 15, minWorkers: 1, maxWorkers: 3, minVerifiers: 0, maxVerifiers: 2, workerModel: '', verifierModel: '', laneModels: normalizeLaneModels(null), fallbackModels: [], softTimeoutMin: 30, hardTimeoutMin: 120, cleanupRetentionDays: 7, artifacts: [], poolStatus: { workers: [], verifiers: [] }, tasks: [], configLog: [], opsLog: [] }
  if (typeof ownerCwd === 'string' && ownerCwd) d.ownerCwd = ownerCwd
  return d
}
// 旧文件缺 poolStatus 的归一化（读路径兜底，保证任何历史文件都满足工具输出契约）
// touches 兼容：老任务没有该字段照常（这里只把「存在但非数组」的脏值收敛成数组，
// 避免 holdsFiles/touchesConflict 里 Array.isArray 判定之外还有第三种形态）
// feedbackEnabled 兼容：老看板没有该字段（或落了脏值）一律补 true——默认开，行为与 v1 之前一致。
// notifyDispatch/notifyDone（回执开关）同法：老看板文件没有该字段 → 补 true，缺省开 = 现状不变。
// epicSplit（史诗拆分总开关）同法：老看板没有该字段（或脏值）→ 补 true，缺省开 = 引导照旧。
// workerContinuable（Worker 可续跑开关）同法：老看板没有该字段（或脏值）→ 补 true，
// 即老看板读进来就按新行为（可续跑 Worker）派发；显式落 false 才是逐字回退旧一次性路径。
// verifyUserGuide（Verifier 自测指南开关）同法：老看板没有该字段（或脏值）→ 补 true，缺省开 = 指南照常。
export function normalizeBoard(d) {
  if (d && typeof d === 'object') {
    if (!d.poolStatus || typeof d.poolStatus !== 'object' || !Array.isArray(d.poolStatus.workers) || !Array.isArray(d.poolStatus.verifiers)) d.poolStatus = { workers: [], verifiers: [] }
    if (typeof d.feedbackEnabled !== 'boolean') d.feedbackEnabled = true
    if (typeof d.notifyDispatch !== 'boolean') d.notifyDispatch = true
    if (typeof d.notifyDone !== 'boolean') d.notifyDone = true
    if (typeof d.epicSplit !== 'boolean') d.epicSplit = true
    if (typeof d.workerContinuable !== 'boolean') d.workerContinuable = true
    if (typeof d.verifyUserGuide !== 'boolean') d.verifyUserGuide = true
    // 主动健康嗅探：老看板缺字段=开 + 15min；显式 false 才停主动请求，被动健康面不受影响。
    if (typeof d.probeEnabled !== 'boolean') d.probeEnabled = true
    d.probeIntervalMin = normalizeProbeIntervalMin(d.probeIntervalMin)
    // 力度路由表（task-mvnemvf5）：缺字段/脏值 → 归一同形（空数组=继承下一级），老看板读入即满足透出形态。
    // 槽位有序数组化（task-mvnxckhq）：老看板的单字符串槽位在此归一为单元素数组，零迁移。
    // 刻意只动板级 laneModels：卡级 t.size/t.model 不在此补字段——缺字段=标档语义，存量卡零迁移。
    d.laneModels = normalizeLaneModels(d.laneModels)
    // 备用模型链（task-mvnqxlpn）：缺字段/脏值 → 归一空数组（缺省不启用，取模行为与现状逐字一致）。
    d.fallbackModels = normalizeFallbackModels(d.fallbackModels)
    // 配置审计行（实证 n-mv8ki92qnhdq：verifierModel 神隐回退零留痕无从审计）：老看板缺字段/脏值 → 补空数组；
    // 写入由 set-board-config 成功时追加 {key, from, to, actor, at}（截尾 50 条），此处只兜底形态。
    if (!Array.isArray(d.configLog)) d.configLog = []
    // 人工/外部操作留痕（task-mvnf3gly）：HTTP 通道写集成功时追加 {at, op, taskId, summary, actor}
    // （截尾 50 条，rpc.mjs HTTP 单点钩子）；老看板缺字段/脏值 → 补空数组，此处只兜底形态。
    if (!Array.isArray(d.opsLog)) d.opsLog = []
    // 清理保留天数（卡龄主闸）：缺字段/脏值（非数或 <1）→ 7；合法值四舍五入并钳 1-90。
    if (typeof d.cleanupRetentionDays !== 'number' || !(d.cleanupRetentionDays >= 1)) d.cleanupRetentionDays = 7
    else d.cleanupRetentionDays = Math.max(1, Math.min(90, Math.round(d.cleanupRetentionDays)))
    if (Array.isArray(d.tasks)) {
      for (var i = 0; i < d.tasks.length; i++) {
        var t = d.tasks[i]
        if (t && t.touches !== undefined && !Array.isArray(t.touches)) t.touches = []
      }
    }
  }
  return d
}

// ===== 人工/外部操作留痕单行摘要（task-mvnf3gly）：task_list recentOps 与 Team 注入段共用同一口径 =====
// 形如「- 10-25 16:03 update-task title/size task-mvnf3gly」（taskId 缺省不附）。
// 纯函数零 IO；at 取 ISO 串的 MM-DD HH:MM 段（不落时区换算——留痕给人对齐盘面用，原始 at 仍在条目里）。
export function opsLogLine(o) {
  if (!o || typeof o !== 'object') return ''
  var at = String(o.at || '')
  var hm = /^\d{4}-(\d{2}-\d{2})T(\d{2}:\d{2})/.exec(at)
  var s = '- ' + (hm ? hm[1] + ' ' + hm[2] : (at || '?')) + ' ' + String(o.summary || o.op || '?')
  if (o.taskId) s += ' ' + String(o.taskId)
  return s
}

// ===== 状态流转 =====
export function claimCheck(d, t, sid) { if (CLAIMABLE.indexOf(t.status) < 0) return 'cannot claim in ' + t.status; if (t.claimedBy && t.claimedBy !== sid && t.status === 'in-progress') return 'claimed by ' + t.claimedBy; if (d.boardMode === 'manual' || t.assignMode === 'manual') { if (t.assignee && t.assignee !== sid) return 'assigned to ' + t.assignee }; if (isb(t)) { var p = gpt(t, d.tasks); if (!p) return 'parent not found'; if (p.status !== 'in-progress' && p.status !== 'verifying') return 'parent not in-progress' }; var mc = d.tasks.filter(function (x) { return x.claimedBy === sid && (x.status === 'in-progress' || x.status === 'verifying') && !isb(x) }); if (!isb(t) && mc.length >= MAX_CLAIMED) return 'max ' + MAX_CLAIMED + ' active'; return null }
export function claimApply(d, t, sid, note) { var ps = t.status; assertTransition(ps, 'in-progress', 'claim'); t.status = 'in-progress'; t.claimedBy = sid; t.claimedAt = new Date().toISOString(); ah(t, ps, 'in-progress', sid, note) }
// 子任务「已了结」终态口径：resolved（已完成/已验收）+ cancelled（人主动放弃该子任务范围）
// + archived（归档=人的显式了结，与 childStats 进度口径同源）。
// 为什么 cancelled 也算：cancelled 是人的显式决定，该子任务范围已关闭；若不算，一张被取消的
// 子任务会把 epic 永久钉在 in-progress（手动取消的卡反而制造死卡）。验收时人仍可在 epic 上驳回。
// 为什么 archived 也算（反馈 n-muw706h1uymy 实证修）：旧口径「归档不算」会在「resolve 一张归档
// 一张」的交错序列下制造死卡——末子卡 resolve 时兄卡已归档，终态集永远凑不齐，epic 永久卡
// in-progress（真实盘面：childStats 3/3 settled，父卡停在 in-progress）。归档动作本身即人的显式
// 了结（archiveErr 门禁只放行 resolved/cancelled/无活跃 run 的僵尸卡），计入终态集语义成立。
// 安全性：父卡归档级联子卡时父卡已是 archived（非 in-progress），maybeAutoCloseParent 第一道
// 状态闸门即拦，级联不会反向误推动父卡。
export function isChildSettled(t) { return !!t && (t.status === 'resolved' || t.status === 'cancelled' || t.status === 'archived') }
// 史诗父卡自动收口（共享 helper，唯一判定口径）：父卡存在、父卡 in-progress、且全部子任务 ∈ 终态完成集
// → 按父卡 pipeline 分态收口：full/work 转 verifying（交人/Verifier 验收）；direct 直接 resolved
// （direct 不进派发池对 verifier 同成立，推进 verifying 等于推进它够不到的状态）。
// 幂等：父卡已 verifying/resolved/archived 一律返回 null，重复调用无副作用。
export function maybeAutoCloseParent(d, childTask) {
  if (!d || !childTask || !isb(childTask)) return null
  var p = gpt(childTask, d.tasks)
  if (!p || p.status !== 'in-progress') return null
  var s = gsb(p.id, d.tasks)
  if (!s.length || !s.every(function (x) { return isChildSettled(x) })) return null
  // ===== post 延迟 verifying（hooks=agent run 接线③）=====
  // epic 声明了 post hook 且尚未收口（state !== 'done'）→ 不直接转 verifying，先挂 post 闸门：
  //   state='idle'    → 本轮不转 verifying，只置 running 等 poolCycle 补 spawn hook-post run
  //                     （core 保持纯函数：只落状态 + 返回父卡，spawn 由 dispatch 侧做）
  //   state='running' → 已在收口途中，poolCycle 会补 spawn（idle 与 running 同分支，二者共用
  //                     hook-post 幂等占用标记 hooks.post.pending）
  //   state='failed'  → 收口失败已 blocked 等人裁决，绝不自动收口（回归安静态，避免每轮重复触发）
  // 未声明/未启用 post → 直接转 verifying（既有行为逐字不变），并清掉可能残留的待跑标记。
  if (hookOn(p, 'post')) {
    var pst = hookState(p, 'post')
    if (pst === 'failed') return null
    if (pst !== 'done') {
      p.hooks.post.pending = true // hook-post 幂等占用标记：poolCycle 见它才 spawn（spawn 后清除，失败再置回）
      p.hooks.post.state = 'running'
      assertTransition(p.status, p.status, 'parentAuto') // 同态维持（延迟收口挂闸门，不转 verifying）
      ah(p, p.status, p.status, 'system', 'auto: all subtasks settled，post hook 收口未完成，延迟 verifying')
      return p
    }
  }
  if (p.hooks && p.hooks.post && p.hooks.post.pending) delete p.hooks.post.pending
  // ===== 收口分态（task-mvxmxl00）：direct 父卡直接 resolved，full/work 维持推进 verifying =====
  // 设计矛盾实证（反馈 n-mvxmue8zggw0，本体板三张 direct 史诗 task-mvwk48c2/48rr/49fw）：旧实现
  // 一律推进 verifying，但 pickDispatch 的 verifier 候选过滤是 `(!t.pipeline || t.pipeline === 'full')`
  // ——direct 卡永远不进 verifs，卡尸停在 verifying（派 Verifier 永不可能），把人锁死在这个状态。
  // 口径修正：direct 语义「不进派发池」对 verifier 同样成立，故 direct 父卡在子任务全了结后直接
  // resolved（子任务每张都已独立走完 worker+verifier 验收，父卡验收是形式收口；父卡本就是人建的容器）。
  // full/work 零变化：照旧推进 verifying 走验收（work 卡在 resolveApply 侧本就落 resolved，不经此分支）。
  // 边界：只修推进侧不再把 direct 卡推进它够不到的状态；派发侧过滤闸（pickDispatch）一字不动。
  if (p.pipeline === 'direct') {
    assertTransition(p.status, 'resolved', 'parentAuto')
    p.status = 'resolved'
    p.resolvedAt = new Date().toISOString()
    p.resolution = 'all subtasks resolved'
    ah(p, 'in-progress', 'resolved', 'system', 'auto: all subtasks resolved（direct 父卡直接收口）')
    return p
  }
  assertTransition(p.status, 'verifying', 'parentAuto')
  p.status = 'verifying'
  p.resolvedAt = new Date().toISOString()
  p.resolution = 'all subtasks resolved'
  ah(p, 'in-progress', 'verifying', 'system', 'auto: all subtasks resolved')
  return p
}
// 兼容名：既有调用点（verifyApply）与 TEAM_SPLIT_RULE / README 的对外语义名保持不变，内部委托共享 helper。
export function checkParentAuto(d, t) { return maybeAutoCloseParent(d, t) }
export function resolveApply(d, t, sid, status, resolution, note) { var ps = t.status; if (status === 'verifying' && t.pipeline && t.pipeline !== 'full') { status = 'resolved' } assertTransition(ps, status, 'resolve'); t.status = status; t.resolution = resolution || null; t.resolvedAt = new Date().toISOString(); ah(t, ps, status, sid, note); var r = { ok: true, task: t }; var p = maybeAutoCloseParent(d, t); if (p) { r.parentUpdated = true }; return r }
export function verifyApply(d, t, sid, verdict, comment) { var ps = t.status; assertTransition(ps, verdict === 'approved' ? 'resolved' : 'in-progress', 'verify'); if (verdict === 'approved') { t.status = 'resolved'; t.verifiedAt = new Date().toISOString(); t.verifiedBy = sid; delete t.frozen; delete t.frozenAt; delete t.frozenBy; ah(t, ps, 'resolved', sid, 'approved' + (comment ? ': ' + comment : '')) } else { t.status = 'in-progress'; t.resolvedAt = null; t.resolution = null; ah(t, ps, 'in-progress', sid, 'rejected' + (comment ? ': ' + comment : '')) }; var r = { ok: true, task: t }; if (verdict === 'approved' && isb(t)) { var p = checkParentAuto(d, t); if (p) { r.parentUpdated = true } }; return r }
// 归档落定（task_archive 工具与 archive-task RPC 共享，单一行为口径；门禁 archiveErr 留在
// rpc.mjs——活性判定依赖 index.mjs 注入的 hasActiveRun，core 保持纯函数）：置 archived +
// 级联归档子卡 + 触发父卡自动收口。
// 父卡检查是本路径的必挂钩子（反馈 n-muw706h1uymy 根因②）：旧实现归档后不查父卡，
// 「末子卡归档」这一下永远补不上收口——isChildSettled 计入 archived 后，本钩子是交错
// resolve+archive 序列与僵尸子卡直接出清（v1.7.1 放行面）两条链路的最后保险。
// 父卡带 post hook 时 maybeAutoCloseParent 内部照旧只挂闸门（pending+running），不直接转
// verifying——hooks 语义逐字不变。note 由调用方给（工具 'archived' / RPC 'manual archive'）。
export function archiveApply(d, t, actor, note) {
  var ps = t.status
  t.status = 'archived'
  t.archivedAt = new Date().toISOString()
  ah(t, ps, 'archived', actor, note || 'archived')
  var ca = 0
  gsb(t.id, d.tasks).forEach(function (c) { if (c.status !== 'archived') { ah(c, c.status, 'archived', actor, 'cascade'); c.status = 'archived'; c.archivedAt = new Date().toISOString(); ca++ } })
  var r = { ok: true, task: t }
  if (ca) r.childrenArchived = ca
  var p = maybeAutoCloseParent(d, t) // 归档路径同样触发父卡自动收口（isChildSettled 已计 archived）
  if (p) r.parentUpdated = true
  return r
}
// 取消落定（task_cancel 工具与 cancel-task RPC 共享，单一行为口径；门禁 cancelGate 留在
// rpc.mjs——它只需判 status + claimedBy，无需 IO，与 archiveErr/deleteGate 同居「门禁在接线层、
// 状态流转在 core」的分工）。置 cancelled + 记历史（actor + 理由 note 可选）。
// spawn-pending 占位回退：claimedBy='spawn-pending' 是派发瞬时占位（无真实 run，spawn 尚在途），
// 取消时与 spawn 失败回退同口径清认领位（claimedBy/claimedAt → null），不留死占位。
// 取消不级联子卡（删除有「未归档子卡」门禁防悬空引用；取消只标记本卡，父卡不删，子卡 parentId
// 仍指向有效卡）；但取消子卡同样触发父卡自动收口（isChildSettled 已计 cancelled）。
export function cancelApply(d, t, actor, note) {
  var ps = t.status
  if (t.claimedBy) { t.claimedBy = null; t.claimedAt = null } // spawn-pending / 残留认领位回退
  t.status = 'cancelled'
  t.cancelledAt = new Date().toISOString()
  t.resolvedAt = null
  t.resolution = null
  delete t.stuckSince
  ah(t, ps, 'cancelled', actor, note || 'cancelled')
  var r = { ok: true, task: t }
  var p = maybeAutoCloseParent(d, t) // 取消路径同样触发父卡自动收口（isChildSettled 已计 cancelled）
  if (p) r.parentUpdated = true
  return r
}

// ===== 史诗 hooks=agent run（宿主生命周期接线）=====
// 定位：hook 点 = 一次**真实 agent 运行**（不是声明式命令、不走 shell），挂在 epic 卡上、
// 由派发周期 spawn 成一次性子代理 run（role 'hook-pre' / 'hook-post'），run 结算把 state 推进。
// 数据形态（写在卡上，重启可恢复——state 机不靠内存）：
//   epic.hooks = { pre: { enabled, prompt, state: 'idle'|'running'|'done'|'failed', runId }, post: 同构 }
// 三条红线：
//   ① 点位可选——epic 未声明 hooks 时全链路零变化（pickDispatch / maybeAutoCloseParent / poolCycle
//      都只在 hooks 存在且 enabled 时才进入分支，老 epic 行为逐字不变）；
//   ② 薄框架——prompt 只给契约与上下文，做什么由 hook agent 自行决策，吃不准就歧义上报；
//   ③ commit/push 不进任何默认形态——无例外禁止：提交一律由主窗口验收后承接
//      （task-mvoocc68 收紧，原「除非」逃生口已焊死）。
export var HOOK_PHASES = ['pre', 'post']
export var HOOK_STATES = ['idle', 'running', 'done', 'failed']
// 建卡/更新卡的 hooks 浅校验（工具 task_create/task_update 与 RPC create-task/update-task 共用同一口径）。
// 口径：只认 { pre?, post? } 两键；每项 { enabled?:bool, prompt?:string, state?:enum, runId?:string }；
// prompt 非空字符串（≤4000，超长截断）；state/runId 允许传（重启后人工恢复现场）；未知键忽略、不报错。
// 返回 { hooks } 或 { error }——调用方把 error 原样回给主窗口（宁早报错，别静默存下一坨跑不起来的配置）。
export function normalizeHooks(input) {
  if (input === null) return { hooks: null }
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'hooks 必须是对象（{ pre?, post? }）' }
  var out = {}
  var dels = []
  for (var i = 0; i < HOOK_PHASES.length; i++) {
    var ph = HOOK_PHASES[i]
    var raw = input[ph]
    if (raw === undefined) continue
    // 显式 null = 撤掉该点位（un-declare）。它必须原样穿到 mergeHooks——否则「只撤 pre」的意图会在
    // 归一化阶段被吃掉，task_update hooks:{pre:null} 变成空操作（实测踩过）。
    if (raw === null) { dels.push(ph); out[ph] = null; continue }
    if (typeof raw !== 'object' || Array.isArray(raw)) return { error: 'hooks.' + ph + ' 必须是对象' }
    var h = { enabled: raw.enabled === undefined ? true : !!raw.enabled, prompt: '', state: 'idle', runId: null }
    if (raw.prompt !== undefined) {
      if (typeof raw.prompt !== 'string') return { error: 'hooks.' + ph + '.prompt 必须是字符串' }
      h.prompt = raw.prompt.slice(0, 4000)
    }
    if (!String(h.prompt).trim()) return { error: 'hooks.' + ph + '.prompt 不能为空（薄框架只给契约，契约本体由主窗口写）' }
    if (raw.state !== undefined) {
      if (HOOK_STATES.indexOf(raw.state) < 0) return { error: 'hooks.' + ph + '.state 必须是 ' + HOOK_STATES.join('/') }
      h.state = raw.state
    }
    if (raw.runId !== undefined && raw.runId !== null) h.runId = String(raw.runId)
    // 内部机器标记（pending）原样穿过去：主窗口若为恢复现场整条重传 pre，不该把待跑标记洗掉
    if (raw.pending) h.pending = true
    out[ph] = h
  }
  // 只有「纯删除」时才返回仅含 null 的对象；有真实点位时把 null 一并带上（mergeHooks 逐点位处理）
  if (!dels.length) { var clean = {}; for (var j = 0; j < HOOK_PHASES.length; j++) { if (out[HOOK_PHASES[j]] && out[HOOK_PHASES[j]] !== null) clean[HOOK_PHASES[j]] = out[HOOK_PHASES[j]] } return { hooks: clean } }
  return { hooks: out }
}
// 已有 hooks 与本次提交的钩子做**浅合并**（task_update 只想改 prompt 时不必重复整条 pre/post）：
// 未提交的键保留原值；提交 null 表示删除该点位（un-declare）。
export function mergeHooks(prev, next) {
  var out = {}
  var base = (prev && typeof prev === 'object') ? prev : {}
  for (var i = 0; i < HOOK_PHASES.length; i++) {
    var ph = HOOK_PHASES[i]
    if (base[ph]) out[ph] = base[ph]
  }
  if (!next) return out
  for (var j = 0; j < HOOK_PHASES.length; j++) {
    var p2 = HOOK_PHASES[j]
    if (next[p2] === undefined) continue
    if (next[p2] === null) { delete out[p2]; continue }
    out[p2] = next[p2]
  }
  return out
}
// 该点位是否「已声明且启用」——pickDispatch 闸门与 poolCycle 触发共用的唯一判定口径
export function hookOn(owner, phase) { var h = owner && owner.hooks && owner.hooks[phase]; return !!(h && h.enabled) }
export function hookState(owner, phase) { var h = owner && owner.hooks && owner.hooks[phase]; return (h && h.state) || 'idle' }
// 状态机写入（唯一入口，保证 ah 留痕）：state 写在 epic 卡上（重启可恢复）。
export function hookSetState(p, phase, state, actor, note) {
  var h = p.hooks && p.hooks[phase]
  var from = (h && h.state) || 'idle'
  h.state = state
  ah(p, p.status, p.status, actor || 'system', 'hooks.' + phase + ': ' + from + ' → ' + state + (note ? '（' + note + '）' : ''))
  return h
}
// hook run 结算（纯函数，dispatch.settleHook 持锁段调用；抽出来是为了能单测状态机）：
//   ok=true   pre  → hooks.pre='done'（串行闸门打开，下轮起子任务正常派发）
//   ok=true   post → hooks.post='done' + epic 转 verifying（收口完成，交人验收）
//   ok=false  pre/post → 该点位 state='failed' + epic 转 blocked + escalation 挂卡（歧义上报：
//              重试/跳过/放弃，由主窗口裁决），绝不自动重试——故障 hook 反复重跑只会烧钱。
// 幂等：点位已 done、或 epic 已有未裁决 escalation 时返回 { already: true }，不覆盖不改状态。
// 结论持久化（task-mx6k9iua Step2）：无论成败，hook 的最终输出都留在点位上（output/endedAt）；
// 成功另落一条卡 messages（kind 'hook'，截断 1200），失败分支的输出已随 escalation.question 全文
// 进卡不重复记。成功 pre 不额外制造「任务完成」回执（settleHook 只对 blocked/收口发通知），
// 但结论可经 task_context / 详情页 messages 查到——hook 白跑一趟无从考证的旧形状到此为止。
export function applyHookSettle(d, epicId, phase, ok, output, runId, errText) {
  var p = d.tasks.find(function (x) { return x.id === epicId })
  if (!p) return null
  var h = (p.hooks && p.hooks[phase]) || null
  if (!h) return { task: p, already: true }
  if (h.state === 'done') return { task: p, already: true }
  if (p.escalation) { h.runId = null; delete h.pending; return { task: p, already: true } }
  h.runId = null
  delete h.pending
  var hookEndedAt = new Date().toISOString()
  var hookOut = String(output || '').slice(0, 1200)
  h.output = hookOut
  h.endedAt = hookEndedAt
  if (!ok) {
    var why = String(errText || '').slice(0, 150) || '未给出有效结论'
    hookSetState(p, phase, 'failed', String(runId), 'hook run 失败')
    p.lastError = ('hooks.' + phase + ' run 失败: ' + why).slice(0, 300)
    p.escalation = {
      question: 'hooks.' + phase + '（' + (phase === 'pre' ? '前置准备' : '收口') + '）失败：' + why + '\n' +
        (output ? 'hook agent 输出（截断）：\n' + String(output).slice(0, 1200) + '\n' : '') +
        '请裁决：重试（把 hooks.' + phase + '.state 置回 idle 即可重跑）/ 跳过（置为 done 放行）/ 放弃（终止该史诗）。',
      at: new Date().toISOString(), by: String(runId),
    }
    if (!Array.isArray(p.messages)) p.messages = []
    p.messages.push({ kind: 'escalation', text: p.escalation.question, at: p.escalation.at, by: String(runId) })
    ah(p, p.status, 'blocked', String(runId), 'hooks.' + phase + ' 失败，待主窗口裁决（重试/跳过/放弃）')
    p.status = 'blocked'
    return { task: p, blocked: true }
  }
  hookSetState(p, phase, 'done', String(runId), 'hook run 完成')
  // 成功结论落卡 messages（task-mx6k9iua Step2）：这是 pre 成功后唯一的「结论可查」通道——
  // 不发完成回执（避免「任务完成」误导），但 task_context / 详情页都能看到 agent 到底说了什么。
  if (!Array.isArray(p.messages)) p.messages = []
  p.messages.push({ kind: 'hook', text: '✅ hooks.' + phase + '（' + (phase === 'pre' ? '前置准备' : '收口') + '）完成（run ' + String(runId) + '）' + (hookOut ? '，agent 输出（截断）：\n' + hookOut : ''), at: hookEndedAt, by: String(runId) })
  if (phase === 'post') {
    var from = p.status
    p.status = 'verifying'
    p.resolvedAt = new Date().toISOString()
    p.resolution = 'hooks.post settled'
    ah(p, from, 'verifying', 'system', 'auto: post hook 收口完成')
    return { task: p, closed: true }
  }
  return { task: p, preDone: true }
}
// ===== pre 串行闸门（纯函数，pickDispatch 过滤用）=====
// 语义：子任务候选命中派发前，先看它所在 epic 的前置 hook 是否已完成——
//   hooks.pre 未声明/未启用 → 放行（老 epic 零变化）
//   state='done'          → 放行（前置准备完成，下轮起子任务正常派发）
//   state='idle'          → **拦下**：本轮不派子任务，由 poolCycle 改 spawn hook-pre run（串行闸门）
//   state='running'       → 拦下：hook run 还在跑，跳过本轮（不重复 spawn）
//   state='failed'        → 拦下：已 blocked 等人裁决（重试/跳过/放弃），绝不自动放行
// 串行闸门语义 = 「一个 epic 的子任务在 pre hook 完成之前一张都不派」，天然并发安全。
export function preHookGate(epic) {
  if (!epic || !hookOn(epic, 'pre')) return { pass: true, reason: 'none' }
  var st = hookState(epic, 'pre')
  if (st === 'done') return { pass: true, reason: 'done' }
  return { pass: false, reason: st }
}

// ===== 史诗父卡语义层 =====
// 父卡自动流转：子任务被派发时（poolCycle 占位 claim 的 dispatch 分支调用），
// 若父卡 status 为 pending → 父卡转 in-progress（ah 记「首个子任务派发，史诗进入推进态」），
// 让史诗卡离开待办列、给出「正在推进」的列位置信号；同时打通既有 checkParentAuto
// （全子任务 resolved → 父 verifying 要求父卡在 in-progress，此前 pending 父卡永远到不了）。
// draft 父卡不动（草稿是刻意的人工态）；已在 in-progress/verifying 的不重放（返回 null）。
// 返回被推进的父卡（无 parentId / 父卡不存在 / 父卡非 pending → null）。
export function parentKickOnDispatch(d, t) { if (!isb(t)) return null; var p = gpt(t, d.tasks); if (!p || p.status !== 'pending') return null; assertTransition(p.status, 'in-progress', 'parentKick'); p.status = 'in-progress'; ah(p, 'pending', 'in-progress', 'system', '首个子任务派发，史诗进入推进态'); return p }

// childStats 聚合（get-tasks 返回体字段，按 tasks 现算零存储）：
// { <parentId>: { total, settled, resolved, active, activeTitle } }
// 口径：total=该 parentId 的**全部**子任务数（**含已归档**）；settled=其中已了结数，分子口径
// settled = resolved | cancelled | archived；resolved=settled 的兼容别名（既有对外字段名，同值，
// 老前端/老断言按 resolved 读仍成立）；active=in-progress 数；activeTitle=第一个 in-progress
// 子任务标题（按看板顺序，无则空串）。active/activeTitle 口径不变：archived 永不算 active。
// 为什么归档必须计入（task-muupgfot）：归档=人已显式了结该卡；若把 archived 从 total/settled 里
// 一起排除，归档一张子卡会让史诗进度从 0/10「退化」成 0/9——分母无故缩水、分子永不前进，
// 正是用户报的「有子任务完成后史诗进度从 0/10 变 0/9」。进度只增不减是这条口径的红线。
// 近似说明：v1.7.1 起 archive-task 放行「无活跃 run 的 in-progress 僵尸卡」，故 archived 不再严格
// 等于「曾经完成」；但归档动作本身仍是人的显式了结，进度语义上计入是对的（僵尸出清场景里父卡
// 通常随之归档，不影响在板卡片的展示）。与 isChildSettled（父卡自动收口口径）现已同口径：
// archived 同样计入终态集（反馈 n-muw706h1uymy 修复——归档不入终态会让交错归档的 epic 永久
// 卡死）；进度展示与收口流转共用同一「了结」语义，展示 n/n settled 时父卡必已具备收口条件。
export function aggregateChildStats(tasks) {
  var out = {}
  var list = Array.isArray(tasks) ? tasks : []
  for (var i = 0; i < list.length; i++) {
    var t = list[i]
    if (!t || !isb(t)) continue
    var s = out[t.parentId] || (out[t.parentId] = { total: 0, settled: 0, resolved: 0, active: 0, activeTitle: '' })
    s.total++
    if (t.status === 'resolved' || t.status === 'cancelled' || t.status === 'archived') { s.settled++; s.resolved++ }
    if (t.status === 'in-progress') { s.active++; if (!s.activeTitle) s.activeTitle = String(t.title || '') }
  }
  return out
}

// ===== 输出解析（文本降级路径）=====
// parseSections: 解析 ## 分段输出为结构化字段（容错：无分段时返回空对象，调用方降级）
export function parseSections(text) {
  var out = {}
  if (!text) return out
  var re = /^##\s+(.+?)\s*$/gm, m, matches = []
  while ((m = re.exec(text))) matches.push({ title: m[1], idx: m.index, end: m.index + m[0].length })
  for (var i = 0; i < matches.length; i++) {
    var body = text.slice(matches[i].end, i + 1 < matches.length ? matches[i + 1].idx : text.length).trim()
    var title = matches[i].title
    if (/开发描述/.test(title)) out.summary = body
    else if (/改动/.test(title)) out.changes = body
    else if (/自测指南|用户自测/.test(title)) { var ut = parseUserTest(body); if (ut) out.userTest = ut } // 须在「自测」前：自测指南 ≠ 自测情况
    else if (/自测/.test(title)) out.selfTest = body
    else if (/diff|变更概要/i.test(title)) out.diff = body
    else if (/测试概要|验证概要|审查概要/.test(title)) out.verifySummary = body
    else if (/核对项|核验项|检查项/.test(title)) out.checks = body
  }
  return out
}
// ===== Verifier 自测指南（verifyUserGuide，task-muxyyvg0）=====
// userTest 四字段归一（工具通道 board_verdict 的参数 + 文本通道 parseUserTest 的出口共用）：
//   gist ≤300 / steps ≤12 条每条 ≤300 / expect ≤600；tier 只认 ui/metric/internal 三档，
//   非法/缺省一律归 internal（最保守档——宁可标「无用户可感知面」也不伪造可操作指引）。
// 四字段全空（gist/steps/expect 皆空）→ 返回 null（视为没交指南，不挂字段）。
export function normalizeUserTest(u) {
  if (!u || typeof u !== 'object') return null
  var tier = String(u.tier == null ? '' : u.tier).trim().toLowerCase().split(/[\s（(，,。|。.]/)[0]
  if (['ui', 'metric', 'internal'].indexOf(tier) < 0) tier = 'internal'
  var steps = []
  if (Array.isArray(u.steps)) { for (var i = 0; i < u.steps.length && steps.length < 12; i++) { var s = String(u.steps[i] == null ? '' : u.steps[i]).trim().slice(0, 300); if (s) steps.push(s) } }
  var out = { gist: String(u.gist == null ? '' : u.gist).trim().slice(0, 300), steps: steps, expect: String(u.expect == null ? '' : u.expect).trim().slice(0, 600), tier: tier }
  if (!out.gist && !out.steps.length && !out.expect) return null
  return out
}
// 「## 自测指南」段体 → userTest 四字段。字段锚：gist:/tier:/steps:/expect:
//（兼容中文别名 概要/分级/步骤/预期 与全角冒号；锚词允许前导列表符 `- gist:`）。
// steps: 行之后的列表行（-/*/+/1./1、/1)）逐条收集；其余续行并入当前字段文本。
export function parseUserTest(body) {
  if (!body) return null
  var raw = { gist: '', steps: [], expect: '', tier: '' }
  var field = null
  var lines = String(body).split('\n')
  for (var i = 0; i < lines.length; i++) {
    var ln = lines[i]
    var m = ln.match(/^\s*(?:[-*+]\s*)?(gist|概要|tier|分级|steps?|步骤|expect|预期)\s*[:：]\s*(.*)$/i)
    if (m) {
      var key = m[1].toLowerCase()
      var val = (m[2] || '').trim()
      if (key === 'gist' || key === '概要') { field = 'gist'; raw.gist = val }
      else if (key === 'tier' || key === '分级') { field = 'tier'; raw.tier = val }
      else if (key === 'step' || key === 'steps' || key === '步骤') { field = 'steps'; if (val) raw.steps.push(val) }
      else { field = 'expect'; raw.expect = val }
      continue
    }
    var sm = ln.match(/^\s*(?:[-*+]|\d+[.、)）])\s+(.+)$/)
    if (sm && field === 'steps') { raw.steps.push(sm[1].trim()); continue }
    var txt = ln.trim()
    if (!txt) continue
    if (field === 'gist') raw.gist += (raw.gist ? ' ' : '') + txt
    else if (field === 'expect') raw.expect += (raw.expect ? '\n' : '') + txt
    else if (field === 'steps' && raw.steps.length) raw.steps[raw.steps.length - 1] += ' ' + txt
  }
  return normalizeUserTest(raw)
}
// verifier 结论：行首锚定 APPROVED/REJECTED（输出中提到历史驳回字眼不应误判）；null = 无法判定
export function parseVerdict(output) { var m = (output || '').trim().match(/^[ \t>*#\-\s]*(APPROVED|REJECTED)\b/im); return m ? m[1].toUpperCase() : null }
// worker 歧义标记
export function isEscalation(output) { return /\[ESCALATE\]/i.test(output || '') }
// 从 run.result.output（ContentBlock[]）提取纯文本
export function outputText(res) { if (!res || !res.output) return ''; var parts = []; for (var i = 0; i < res.output.length; i++) { var b = res.output[i]; if (b && b.type === 'text' && b.text) parts.push(b.text) } return parts.join('\n') }

// ===== 学习飞轮 v1：候选教训信号（只产信号，不做存储）=====
// 设计红线（零耦合）：看板只把「候选教训」当作一条结构化的 messages 记录落盘（详情页可见），
// 绝不调用任何笔记/记忆工具的 API、不写任何外部文件、也不知道对方最终把教训存到哪。
// 沉淀动作由主窗口 agent 自己选择可用工具完成（push-lesson RPC 只负责把候选 followup 过去）。
// 触发点（两处都先过 feedbackEnabled 总开关）：Verifier 驳回、主窗口仲裁结论。
// 候选教训文本：三段式 markdown（场景 / 明细段… / 来源）；明细段每段截 300 字。
// parts = [[标签, 正文], ...]，如 [['错误做法', 驳回理由]] 或 [['疑问', q], ['裁决结论', a]]。
export function lessonText(scene, parts, source) {
  var lines = ['场景: ' + String(scene == null ? '' : scene).trim().slice(0, 200)]
  var list = Array.isArray(parts) ? parts : []
  for (var i = 0; i < list.length && i < 4; i++) {
    if (!list[i]) continue
    lines.push(String(list[i][0]) + ': ' + String(list[i][1] == null ? '' : list[i][1]).trim().slice(0, 300))
  }
  lines.push('来源: ' + String(source == null ? '' : source))
  return lines.join('\n')
}
// 往任务 messages 追一条候选教训（kind='lesson-candidate'）。轻量判重：同一 at 或正文前 80 字相同
// 即视为同一事件（同一驳回/裁决可能被工具通道与 run 结算两条路径各触发一次）→ 不重复落。
// 返回 true = 本次新落一条（调用方据此决定要不要提示 UI/主窗口）。
export function pushLesson(t, text, at, by) {
  if (!t || !text) return false
  if (!Array.isArray(t.messages)) t.messages = []
  var stamp = at || new Date().toISOString()
  var head = String(text).slice(0, 80)
  for (var i = 0; i < t.messages.length; i++) {
    var m = t.messages[i]
    if (!m || m.kind !== 'lesson-candidate') continue
    if (m.at === stamp || String(m.text || '').slice(0, 80) === head) return false
  }
  t.messages.push({ kind: 'lesson-candidate', text: String(text), at: stamp, by: by || 'system' })
  return true
}

// ===== 驳回包全量带回（task-muvg15p5）=====
// 问题实证：驳回信息此前只走 history（histNotes 每条截 300 字），board_verdict 工具通道更把
// checks（逐条核对证据 = 真正可执行的驳回细节）整段丢弃；手动驳回 comment 可为空、且不写
// t.verification → 重派 Worker 只拿到一句被截断的「rejected」，无从据此返工。
// 修法（零新通道）：三条驳回路径统一往 t.messages 追一条 kind='rejection' 的完整驳回包，
// buildMessages 会把 t.messages 全量拼进 Worker prompt（rejection 驳回包按 promptMessageText 新口径
// 优先全量、仅超安全上限才显式截断；普通消息每条 2000 字，仍远超 history 的 300 字）。
// history 保持现状不动——它是审计轨，不是执行载荷。
// 文本口径：有 summary/checks 时「验收驳回 · <summary>」+「核对项：<checks>」；两者皆空（手动驳回
// 未填原因）时给一句可执行的兜底，而不是留一条空消息。
export function rejectionText(summary, checks) {
  var s = String(summary == null ? '' : summary).trim()
  var c = String(checks == null ? '' : checks).trim()
  if (!s && !c) return '（驳回方未填写原因，请先自查交付物与验收脚本差距）'
  return '验收驳回 · ' + s + (c ? '\n\n核对项：\n' + c : '')
}
// 往任务 messages 追一条完整驳回包（kind='rejection'）。轻量判重（与 pushLesson 同口径）：
// 同一 at 或正文前 80 字相同视为同一事件——文本结算路径在工具通道已处理时 already=true 会整段
// 跳过，判重是第二道保险，杜绝同一驳回双推。返回 true = 本次新落一条。
export function pushRejection(t, summary, checks, at, by) {
  if (!t) return false
  if (!Array.isArray(t.messages)) t.messages = []
  var stamp = at || new Date().toISOString()
  var text = rejectionText(summary, checks)
  var head = text.slice(0, 80)
  for (var i = 0; i < t.messages.length; i++) {
    var m = t.messages[i]
    if (!m || m.kind !== 'rejection') continue
    if (m.at === stamp || String(m.text || '').slice(0, 80) === head) return false
  }
  t.messages.push({ kind: 'rejection', text: text, at: stamp, by: by || 'system' })
  return true
}

// ===== verdict 入参校验（迟到 verdict 三连根修①，task-mvf7nve8）=====
// 事故实证：Verifier 调 board_verdict 漏带 verdict 字段，undefined 直写 lateVerdict/verification，
// 被 lateRejected=!approved 当驳回 → err 级「迟到驳回」误报 + 重复投递。board_verdict 工具通道与
// late 落账双闸：缺失/非 'approved'|'rejected' 一律拒收（返回错误串），调用方不落账不通知——
// 模型拿到错误会带正确字段重调。主窗口 task_verify/verify-task 人工通道不经此闸（schema 已枚举约束）。
export function verdictErr(verdict) {
  if (verdict === 'approved' || verdict === 'rejected') return null
  return 'verdict 必须是 approved 或 rejected（收到：' + String(verdict) + '），请带正确字段重调'
}

// ===== 驳回理由硬门禁（task-mx4lc7ob，反馈 n-mx4c1wt8rbs0）=====
// 事故实证：Verifier 空理由驳回（board_verdict 只带 {taskId, verdict:'rejected'}，summary/checks 全空）
// 直接落账成占位文案「驳回方未填写原因」并整卡重派（task-mx49p0j7 连续两次、task-mx4d9lh3 复发）——
// 下一任 Worker 拿不到任何可定位返工信息，只能盲改重交，循环空烧。
// 修法：rejected 的有效理由判定共享给工具（board_verdict）/文本（settleVerifier）/迟到三通道：
// summary 与 checks 至少其一含「非空、非纯空白/标点、非占位语」的文本才放行落账驳回；无有效理由 →
// 工具拒收（ok:false 带补写指引，零落账零通知零重派）、文本通道归入 verifier 输出无效
// （verifyRetries 计数/3 次转人工）、迟到结论不落 lateVerdict（迟到驳回触发 err 级通知，空理由
// 不该落账更不该骚扰主窗口）。approved 不限（空 summary/checks 的通过照常落账）；主窗口
// task_verify/verify-task 人工通道不经此闸（人工裁决自负其责，rejectionText 的空原因兜底文案对
// 人工驳回仍在）。程序化闸门只拦「明显空/占位」；「可定位」的深度（失败命令/断言/文件:行号/
// 实际vs预期）由 buildVerifierPrompt 结论契约 + board_verdict 工具描述引导，双保险。
var REJECT_PLACEHOLDER_BARES = ['无', '没有', '暂无', '无测试概要', '无概要', '无原因', '无理由', '无说明', '未填写', '未填', '未提供', '未填原因', '未写', '空', '略', 'none', 'na', 'nil', 'null', 'nothing', 'unknown', 'unset', 'empty']
// 剥离空白与一切标点/符号（只保留字母数字与 CJK），用于占位语归一比对：
// 'n/a'→'na'、'N/A'→'na'、'无。'→'无'、'- ??? -'→''（纯标点归空即占位）。
function bareReasonText(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/[^0-9a-z\u4e00-\u9fff]+/g, '')
}
// 单字段是否为占位（空/纯空白/纯标点/枚举占位语）。这是「单字段」判定：
// summary 与 checks 只要其一非占位即视为有效理由（见 rejectionReasonErr）。
export function isPlaceholderReason(s) {
  var bare = bareReasonText(s)
  if (!bare) return true
  for (var i = 0; i < REJECT_PLACEHOLDER_BARES.length; i++) { if (bare === REJECT_PLACEHOLDER_BARES[i]) return true }
  return false
}
// rejected 有效理由闸门（与 verdictErr 同形：null=放行，错误串=拒收带指引）。
// 工具通道（board_verdict）在 mutate 前调用——拒收即零副作用，Verifier 可在同一 run 补写后重调；
// 文本通道（settleVerifier）在解析分段后调用——只认 ## 测试概要 / ## 核对项 分段，整段 REJECTED
// 文本（必然含结论词）冒充不了理由；迟到路径（rpc late 分支 / settle 迟到分支）同样调用。
export function rejectionReasonErr(summary, checks) {
  if (!isPlaceholderReason(summary) || !isPlaceholderReason(checks)) return null
  return 'rejected 必须附带可定位的驳回原因（summary 或 checks 至少其一）：失败命令与真实输出、未过的断言、相关文件:行号、或实际 vs 预期差距。空文本、纯标点或占位语（无/暂无/未填写/none/n/a 等）不予落账、不重派——请在同一 run 补写完整理由后重新提交。'
}
// 迟到通知同指纹去重（三连根修③）：指纹 = taskId+by+verdict，rpc/dispatch 两调用点共用，
// 存 poolHealth[sid].lastLateNotice（sticky 内存级，host 重启自然清）——同指纹二次落账零重复通知。
export function lateNoticeFp(t) {
  var lv = (t && t.lateVerdict) || {}
  return String((t && t.id) || '') + '|' + String(lv.by || '') + '|' + String(lv.verdict || '')
}

// ===== 迟到 verdict 落账（验收时序三洞 ③，用户 n-mv0ebretgv1o）=====
// 事故：主窗口在 Verifier 活跃期 task_verify 抢批（早 0.4s）+ 归档，Verifier 的独立结论与自测
// 指南被静默吞掉、无回执。修法：verifier 结论（工具通道 board_verdict / 文本通道 settleVerifier）
// 落到已 resolved/archived/cancelled 卡时不再静默丢弃——落 t.lateVerdict 留痕。
// 纯函数（零 IO）：写 t.lateVerdict；userTest 若开关开且解析得出 → 挂 t.lateVerdict.userTest，
// 并补挂 t.verification.userTest（原 verification 缺 userTest 时；主窗口 task_verify approved 不写
// t.verification，此时用迟到结论的 verdict/summary/checks 兜底建 verification，避免详情页渲染空验收块）。
// 返回 { lateRejected, wasApproved }：调用方据此决定要不要发 err 级通知 + healthHint
// （I/O 留在调用方，core 保持零依赖）。wasApproved 必须先算——下方可能覆写 t.verification。
export function lateVerdictApply(t, verdict, summary, checks, userTest, at, by, verifyUserGuideOn) {
  var vErr = verdictErr(verdict) // 三连根修①：非法 verdict 零落账（undefined 不再被当驳回）
  if (vErr) return { ok: false, invalid: true, error: vErr, lateRejected: false, wasApproved: false }
  var approved = verdict === 'approved'
  var wasApproved = t.status === 'resolved' || (t.status === 'archived' && !!(t.verifiedAt || t.verifiedBy || (t.verification && t.verification.verdict === 'approved')))
  t.lateVerdict = { verdict: verdict, summary: summary || '', checks: checks || '', at: at || new Date().toISOString(), by: by || 'system', note: '迟到结论：卡在落定后收到' }
  var ut = verifyUserGuideOn !== false ? normalizeUserTest(userTest) : null
  if (ut) {
    t.lateVerdict.userTest = ut
    if (!t.verification) t.verification = { verdict: verdict, summary: summary || '', checks: checks || '', at: at || new Date().toISOString(), by: by || 'system' }
    if (!t.verification.userTest) t.verification.userTest = ut
  }
  return { lateRejected: !approved, wasApproved: wasApproved }
}

// ===== 一次性子代理 prompt 构建（上下文由主窗口 agent 写入 description/instructions，系统只追加生命周期记录）=====
// 学习飞轮 v1 软召回引导（feedbackEnabled 开时才拼进 prompt）：环境里若有笔记/记忆类工具，先查历史教训再动手。
// 只是"提示先搜"——看板不代查、不调用任何记忆工具、也无从知道有没有这类工具（零耦合）。
export var LESSON_RECALL_HINT = '开工前如环境装有笔记/记忆类工具（如 note_search），先检索相关历史教训再动手。'
// 过程记录注入：驳回/裁决/干预 history + messages（裁决答案/干预指令/歧义原文）是系统管理的，必须带给子代理
export function histNotes(t) { return (t.history || []).filter(function (h) { return h.note && (/歧义|裁决|驳回|干预|rejected/i.test(h.note)) }).map(function (h) { return '- [' + h.timestamp + '] ' + String(h.note).slice(0, 300) }).join('\n') }
// ===== 驳回包注入截断显性化（task-mxwnyf8r，反馈 n-mxw3492sd027）=====
// 事故实证：驳回重派时 kind='rejection' 的完整驳回包被下方 buildMessages 的统一 slice(0,2000) 静默
// 截断——task-mxvz73ir 的驳回点 2/3（文件:行号 + 复现步骤）整段丢失、无任何截断标记与全文入口，
// 重派 Worker 只能凭三点摘要自行重做复现探针。驳回包是返工的执行载荷，与摘要级消息分口径：
//   - 普通消息（progress/escalation/arbitration/lesson…）维持 2000 字静默截断（与 rpc 上报侧同档）；
//   - rejection 优先全量注入；仅当超过 REJECTION_PROMPT_CAP 安全上限才按条目（行）边界截断，并
//     显式标注真实省略字数 + task_context(taskId) 全文入口——截断必须看得见，不许再静默。
export var REJECTION_PROMPT_CAP = 8000
export function promptMessageText(m, taskId) {
  var text = String((m && m.text) || '')
  if (!m || m.kind !== 'rejection') return text.slice(0, 2000)
  if (text.length <= REJECTION_PROMPT_CAP) return text
  var cut = text.lastIndexOf('\n', REJECTION_PROMPT_CAP) // 行（条目）边界：不把驳回点切成半句
  if (cut < Math.floor(REJECTION_PROMPT_CAP / 2)) cut = REJECTION_PROMPT_CAP // 前半无行边界（超长单行）→ 硬切兜底
  var kept = text.slice(0, cut)
  var entry = taskId ? ('task_context(' + String(taskId) + ')') : 'task_context'
  return kept + '\n…（已截断 ' + (text.length - kept.length) + ' 字，完整核对项请用 ' + entry + ' 读取）'
}
export function buildMessages(t) {
  if (!Array.isArray(t.messages) || t.messages.length === 0) return ''
  return t.messages.map(function (m) { return '### [' + (m.kind || 'note') + '] (' + (m.at || '') + ' by ' + (m.by || '') + ')\n' + promptMessageText(m, t && t.id) }).join('\n\n')
}
// 主窗口预研上下文段（瘦身分离形态，task-muvjs392）：**笔记全文 + 文件清单**，
// 由 host 组装后传入（core 保持纯函数不碰 IO）。文件内容本体不进 prompt——由 Worker 用 read 工具
// 按行号范围自取（执行时盘面，更新鲜），既免了大文件正文撑爆 prompt，也免了随 runtime 快照每轮重发
//（旧形态走 systemPrompt.context，自治 run 中实测 6×48.8K 字符≈白烧 75–100K token）。
// 注意：{{ }} 净化沿用「systemPrompt context 严格插值」时代的封闭变换（内容里 {{...}} 会直接抛异常
// 毁掉子代理的整个 prompt 组装）。通道虽已退役，净化是幂等纯变换且单测锁定口径，保留以防历史笔记复发。
// 教训：replace(/\{\{/g,'{ {') 是开变换——三连括号 {{{lo}}}（Python f-string）会得到
// "{ {{lo}}}"，替换结果自己又造出 {{。按"连 { 整 run 拆开"才是封闭变换。
function sanitizeCtx(s) { return String(s).replace(/\{+/g, function (m) { return m.length === 1 ? m : m.split('').join(' ') }) }
// contextFiles 条目写法：「路径[:L起[-L止]][ — 一句用途]」；L 可省（':1-191'，与 ':L1-L191' 同权）
// 且支持逗号多段（':90-180,2240-2674' → 归一 ':L90-L2674'，from/to=首段起点/末段终点，见 parseAnchorPath）。
// 用途可选（缺省只给路径行号，不造新字段）：分隔符用「 — 」（em dash 带两侧空格，路径/锚点里不会出现）。
// 锚点按 parseAnchorPath 口径归一（a.js:L10-20 → a.js:L10-L20；非法锚点剥掉，不误导 Worker 去读空段）。
// 返回 { path: 清单展示串（含归一锚点）, file: 纯路径（存在性预检用，剥掉锚点与用途）, usage }。
export function parseContextFileEntry(entry) {
  var s = String(entry == null ? '' : entry).trim()
  var usage = ''
  var sep = s.indexOf(' — ')
  if (sep > 0) { usage = s.slice(sep + 3).trim(); s = s.slice(0, sep).trim() }
  var a = parseAnchorPath(s)
  var p = a.from != null ? (a.file + ':L' + a.from + (a.to != null ? '-L' + a.to : '')) : a.file
  return { path: p, file: a.file, usage: usage }
}
// 组装瘦身清单：笔记段（全文，调用方已按 8000 字符截断）+ 文件清单段（每行「路径:L行号 — 一句用途」）。
// files 收 { path, usage }（兼容裸字符串）；两者皆空 → 空串（调用方据此跳过注入，保持无清单 parity）。
export function buildContextPackSection(files, notes) {
  var parts = []
  if (notes && String(notes).trim()) parts.push('### 主窗口调研笔记（结论/思路/原始需求，直接采信）\n' + sanitizeCtx(String(notes)))
  var list = []
  if (Array.isArray(files)) {
    for (var i = 0; i < files.length; i++) {
      var f = files[i]
      var path = (typeof f === 'string') ? f : (f && f.path)
      if (!path) continue
      var line = '- ' + sanitizeCtx(path)
      if (f && typeof f === 'object' && f.usage) line += ' — ' + sanitizeCtx(f.usage)
      list.push(line)
    }
  }
  if (list.length) parts.push('### 调研文件清单（附带的调研文件清单请按需用 read 工具自行读取，不要全量盲读；给出行号的按行号范围读）\n' + list.join('\n'))
  return parts.length ? parts.join('\n\n') : ''
}

// ===== 上下文注入增强：锚点行段 + 截断结构索引（看板反馈 n-musaoirgsigo ①②④）=====
// 背景：contextFiles 注入大文件被 8KB 头部截断，目标代码段在中部/尾部，Worker 仍需全文盘点；
// 且只标"截断"二字，不知道截掉了什么、该补读哪里。
// 三个纯函数落在这里可单测；零依赖纯行正则，宁可漏检不可误切（不引 parser）。
// 【task-muvjs392 后现状】派发侧已改为「清单 + Worker 按需 read 自取」，host 不再读盘、不再切段/附索引：
// parseAnchorPath 仍在使用（清单条目归一，见 parseContextFileEntry）；sliceLines / buildFileOutline
// 暂留为纯工具（口径由单测锁定），不删以免丢历史行为证据、也备将来主窗口要行段预切时复用——宿主路径上已无调用点。
// 锚点行段长度上限（行）：超出截断到该上限并标记 capped
export var CONTEXT_SLICE_MAX_LINES = 400
// 结构索引条数上限：超出附一条省略标注
export var CONTEXT_OUTLINE_MAX = 40

// 锚点只认路径尾部的 :L?<num>(-L?<num>)?——L 可省：':L10-L20' 与 ':10-20' 历史两形态并存
// （task-mwcjr8g5：旧版强制 ':L' 前缀，真实写卡的 'docs/政策原文目录.md:1-191' 锚点剥不掉、
//   .file 含锚点原串，epicPrecheck 拿去 existsSync → 全量误报「预研文件路径全部不存在」）；
// 末尾还允许逗号多段（':90-180,2240-2674'）——from 取首段起点、to 取末段终点（超集区间，读多段不在本口径）。
// 正则锚定 $——Windows 盘符 "C:\" 的冒号在最前且不在尾部数字位，不会误匹配；
// 极罕见「真以冒号+行号收尾」的文件名（如 docs/2024:100）会被当锚点剥掉——接受该语义（存在性预检宁可剥掉重查）。
var ANCHOR_TAIL = /:L?(\d+)(?:-L?(\d+))?(?:,L?(\d+)(?:-L?(\d+))?)*$/i
// 解析 'path:L2350-L2420' / 'path:L2350' / 'path:2350'（L 可省）/ 'path:90-180,2240-2674'（多段）行段语法。
// 返回 {file, from, to}；无锚点 → {file: 原串, from: null, to: null}；
// 写法非法（:L0、:L5-L2 等）→ 剥掉锚点、from=null、invalidAnchor=true（调用方回退头部并标注）。
// 多段：from=首段起点、to=末段终点（末段单行 → to=该行）——下游只认单段区间（sliceLines/清单归一），
// 中段不保留：.path 归一成 ':L首-L末'，Worker 按该区间 read 覆盖两段之间的全部行（超集，不丢段）。
export function parseAnchorPath(p) {
  var s = String(p || '')
  var m = s.match(ANCHOR_TAIL)
  if (!m) return { file: s, from: null, to: null }
  var from = parseInt(m[1], 10)
  var to = m[2] != null ? parseInt(m[2], 10) : null
  if (m[3] != null) to = m[4] != null ? parseInt(m[4], 10) : parseInt(m[3], 10)
  var file = s.slice(0, m.index)
  if (!isFinite(from) || from < 1 || (to != null && (!isFinite(to) || to < from))) return { file: file, from: null, to: null, invalidAnchor: true }
  return { file: file, from: from, to: to }
}

// 按行切段（行号 1 起，from/to 皆含）。
// from 为 null → 全量（头部注入口径，injectedFrom=1、injectedTo=末行）。
// 段无效（from 越界/<1、to<from）→ invalid=true，调用方回退头部注入并标注。
// to 超文末 → 收敛到文末（锚点大意写超了，给到手头有的，不算无效）。
// 段长超 CONTEXT_SLICE_MAX_LINES → 截到上限并 capped=true。
export function sliceLines(content, from, to) {
  var text = String(content == null ? '' : content)
  var lines = text.split('\n')
  var total = lines.length
  if (from == null) return { text: text, totalLines: total, injectedFrom: 1, injectedTo: total, capped: false, invalid: false }
  var f = Math.floor(Number(from))
  var t = to == null ? total : Math.floor(Number(to))
  if (!isFinite(f) || f < 1 || f > total || (to != null && (!isFinite(t) || t < f))) {
    return { text: '', totalLines: total, injectedFrom: 0, injectedTo: 0, capped: false, invalid: true }
  }
  if (t > total) t = total
  var capped = false
  if (t - f + 1 > CONTEXT_SLICE_MAX_LINES) { t = f + CONTEXT_SLICE_MAX_LINES - 1; capped = true }
  return { text: lines.slice(f - 1, t).join('\n'), totalLines: total, injectedFrom: f, injectedTo: t, capped: capped, invalid: false }
}

// 结构索引：JS/TS 顶层函数/类/箭头赋值 与 Markdown 标题，逐行正则（零依赖，宁可漏检不可误切）。
// 每条 'L<n>: <签名≤80字符>'；超 CONTEXT_OUTLINE_MAX 条截断并附一条省略标注。
// 两个正则都无 /g，.test 无状态可安全复用。
var OUTLINE_JS = /^(?:export\s+)?(?:async\s+)?(?:function\s|class\s|[\w$]+\s*=\s*(?:async\s+)?(?:function|\())/
var OUTLINE_MD = /^#{1,6}\s/
function outlineHit(ln) { return OUTLINE_JS.test(ln) || OUTLINE_MD.test(ln) }
export function buildFileOutline(content) {
  var lines = String(content == null ? '' : content).split('\n')
  var out = []
  var i
  for (i = 0; i < lines.length; i++) {
    if (!outlineHit(lines[i])) continue
    var sig = lines[i].trim()
    if (sig.length > 80) sig = sig.slice(0, 80) + '…'
    out.push('L' + (i + 1) + ': ' + sig)
    if (out.length >= CONTEXT_OUTLINE_MAX) break
  }
  // 已达上限 → 数一遍剩余命中，附省略标注（只在截断时多扫这一次尾部）
  if (out.length >= CONTEXT_OUTLINE_MAX && i < lines.length) {
    var rest = 0
    for (var j = i + 1; j < lines.length; j++) { if (outlineHit(lines[j])) rest++ }
    if (rest > 0) out.push('…（另有 ' + rest + ' 条结构省略）')
  }
  return out
}
// 口径说明（epicSplit 总开关审计）：Worker prompt **不含任何拆分引导条款**——拆分引导只出现在主窗口侧
// 两处动态面（Team 提示词第 6~8 条 + create-task/task_create 的 suggestSplit 软提示），Worker 拿到的是
// 已经建好的单张卡（要拆也轮不到它拆，真觉得大应走歧义上报）。故 epicSplit=false 时 Worker prompt 字面
// 与 true 时逐字相同（单测锁定 parity，防止将来有人往这里塞拆分条款而漏接门禁）；buildWorkerPrompt
// 因此不引入 epicSplit 形参——没有条款可跳过，加个无用参数只会是死代码。
// 前轮半成品提示的命中判定（task-mvbeallq，残影治理②）：卡 runs[] 里有**已落定**的 worker run
// （outcome 已写且非 running——running 是僵尸/在跑留档，不构成「有半成品可续作」的依据）。
// 「非本条 run」天然成立：本条 run 的留档在 spawn 成功后才由 recordRunHistory 追加，buildWorkerPrompt
// 跑在 spawn 之前，此刻 runs[] 里全是前轮；续跑路径不走本 prompt（tryResumeWorker 自带断点续跑指令）。
function hasSettledWorkerRun(t) {
  if (!t || !Array.isArray(t.runs)) return false
  for (var i = 0; i < t.runs.length; i++) { var r = t.runs[i]; if (r && r.role === 'worker' && r.outcome && r.outcome !== 'running') return true }
  return false
}
// ===== touches 边界清单注入（task-mwkc8jhi）=====
// 实证根因（2026-11-17；task-mw368ovj / task-mwkbm37s 两次 Worker 上报「本卡 touches 只含第一个
// 文件」，实际卡面均为多条）：不是 Worker 看漏，而是 buildWorkerPrompt 从未注入 t.touches——
// Worker 从始至终不知道本卡允许改哪些文件，只能凭描述猜、或凭自己改了什么反推；动了第一个文件
// 就以为边界只有它（prompt 全文无边界清单是共同根因）。
// 修法：把完整有效锁集（effectiveTouches：touches ∪ 仲裁扩权 extraTouches）在「开工计划闸口」
// 段之前逐条注入，与闸口判定同读一份事实源（rpc.planGateApply 亦读 core.effectiveTouches）——
// 只加 prompt 可见性，不改闸口判定逻辑（planGateApply 不动），零新语义。
// 空 touches（无声明卡）返回 '' → 不注入该段，无声明卡 prompt 逐字不变；
// 有 extraTouches 时加一行标注（仲裁扩权后的文件同为合法边界，Worker 应看到）。
function touchesBoundaryText(t) {
  var eff = effectiveTouches(t)
  if (!eff.length) return ''
  var out = '本卡 touches（允许改动的文件边界，越界会被闸口拦截）：'
  for (var i = 0; i < eff.length; i++) out += '\n  - ' + eff[i]
  if (t && Array.isArray(t.extraTouches) && t.extraTouches.length) out += '\n（含仲裁扩权 extraTouches，已并入上述清单——这些都是本卡合法边界）'
  return out
}
export function buildWorkerPrompt(t, pack, feedbackEnabled) {
  var notes = histNotes(t)
  var msgs = buildMessages(t)
  var p = '你是一个一次性任务执行 Worker。完成下面这个任务，完成后本会话即销毁。\n\ntaskId: ' + t.id + '\n任务: ' + t.title + '\n描述: ' + (t.description || '')
  // 显式 cwd/worktree 是机器派发契约的一部分，不再只靠 contextNotes 的自然语言路径提醒。
  if (typeof t.cwd === 'string' && t.cwd) p += '\n本卡工作目录（cwd/worktree）= ' + t.cwd + '\n工作目录硬门禁：所有命令、写盘与硬性验收脚本均须以此目录为 cwd。首次写文件/修改前必须在该目录运行 git rev-parse --show-toplevel 与 git rev-parse --abbrev-ref HEAD，核对仓库顶层目录与本卡 cwd 一致，并核对当前分支符合任务描述/主窗口指定分支；任一不一致或命令失败，立即 board_report（kind=escalate, taskId=' + t.id + '，question 写明预期/实际目录与分支），禁止动笔。任务未指定预期分支时，也要把实际分支写入进展记录供主窗口核对。'
  if (t.context && t.context.instructions) p += '\n指引: ' + t.context.instructions
  if (t.acceptance) p += '\n硬性验收脚本: ' + t.acceptance + '\n（必须实际运行该命令并在自测情况中粘贴真实输出；未通过不得上报完成）'
  if (notes) p += '\n\n该任务的过程记录（歧义上报/主窗口裁决/驳回/干预，请务必遵循最新裁决方向）：\n' + notes
  if (msgs) p += '\n\n该任务的详细消息（裁决答案/干预指令/歧义原文等，请务必遵循）：\n' + msgs
  // 前轮半成品提示（task-mvbeallq）：有前轮已落定 worker run → 工作区可能躺着前轮未提交的半成品
  // （残影被补停/池故障重派/驳回重做等场景），先 git status 盘点、能续作就续作，别盲目从零。
  if (hasSettledWorkerRun(t)) p += '\n\n本卡有前轮 run 的痕迹——先 git status 看工作区有无未提交的半成品改动，能续作就在其基础上续作，别盲目从零推倒重来。'
  if (pack) p += '\n\n' + pack
  // 学习飞轮 v1 软召回（feedbackEnabled 关闭时不出现）：只提示"先查历史教训"，看板绝不代查——
  // 环境里有没有笔记/记忆类工具、教训库长什么样，都是 Worker 自己判断的事（零耦合）。
  if (feedbackEnabled !== false) p += '\n\n' + LESSON_RECALL_HINT
  // touches 边界清单（task-mwkc8jhi）：动笔前先让 Worker 看到本卡能改哪些文件——闸口条款紧接其后，
  // 没有这份清单，闸口比对的「边界」对 Worker 是黑箱（它只能靠猜/靠已改文件反推，这正是两次误判的根因）。
  var boundaryW = touchesBoundaryText(t)
  if (boundaryW) p += '\n\n' + boundaryW
  // 开工计划闸口（task-mvneoyba）：防约束漂移——touches 边界在「动笔前」的零代价时刻拦截，
  // 比提交后才发现越界返工便宜得多。语义三条缺一不可：时机=动笔前、格式=『计划改动：』前缀、
  // 后果=越界会被纠正。host 侧比对接线在 rpc.mjs board_report progress 分支（只警示不阻断）。
  p += '\n\n开工计划闸口：调研完成后、动笔写代码前，先 board_report（kind=progress），question 以『' + PLAN_GATE_PREFIX + '』开头列出你将要修改/新建的文件清单（每行一个路径）。这一步是硬闸口：主窗口会比对你的计划与本卡 touches 边界，越界会被立即纠正——想清楚再报。'
  // git 纪律红线（n-muyaaoo7cqnd 实证事故：并行 Worker 跑 git checkout HEAD -- package.json
  // 把另一 Worker 的在途编辑冲掉）：禁止还原命令，只改自己写的文件，要干净基线走 escalate 上报。
  // 提交禁令无例外（task-mvoocc68；task-mvomad6c Worker 验收前自行 commit ad8afd2 实证）：
  // commit/push 一律禁止——提交权归主窗口验收后承接，工作区改动保持未提交状态交付；
  // 原「提交时只允许精确路径 add」隐含许可条款（n-mv6xntg1p6i5 三起暂存吞并实证）随之退役，
  // add 也禁：暂存区与并行 Worker 共享，任何暂存都会混进主窗口的提交口径。
  p += '\n\ngit 纪律红线：禁止 git checkout / git restore / git reset --hard / git clean 等还原命令（会冲掉并行 Worker 与你自己的未提交在途编辑）；你只需管自己写的文件，别人改了别的文件与你无关；确实需要干净基线时用 board_report（kind=escalate）上报，由主窗口裁决。禁止 git commit / git push：提交一律由主窗口在验收通过后承接，无一例外；你的工作区改动保持未提交状态交付。也不要 git add（含 git add -A / git add . / git add 目录）——暂存区与并行 Worker 共享，你的任何暂存都会混进主窗口的提交口径。'
  // 大文件交付纪律（实证 n-mv65bhk0mg5w：gs-gov-policy task-mv63fo9y 池 Worker 连续 3 个 run 单次输出
  // 64k tok 撞上限、烧 330k token 零文件产出——都在试图一次性 write 整个 22.5KB HTML；主窗口改用
  // write×1 + edit×2 分块落地同一 spec 一次过）：固定段写死「预估 >8KB 禁止单次 write 全量」。
  // 纯 prompt 层指引段，零逻辑风险；只进 Worker prompt，不进 verifier/hook（与 git 纪律段同例）。
  p += '\n\n大文件交付纪律：单文件交付预估 >8KB（或 spec 含全量文案/长代码）时，禁止单次 write 写入全量——单次超长输出会撞模型输出上限、上下文耗尽零产出。先 write 落主体骨架，再用 edit 追加续块（每块 ≤4KB）逐块落地，直至写完。'
  // 档位自修正契约（task-mvnesb3j）：拆解官定的是预估档；Worker 执行中发现实际力度不符应能自报修正。
  // 语义写死三条：①通道=board_report.sizeHint（light/standard/heavy）；②当前 run 不换模型（宿主不支持
  // 中途换）；③生效面=失败重试/续跑/验收的下一次派发（spawnOneShot 每次 spawn 现读 t.size，零接线）。
  p += '\n\n档位自修正：执行中发现任务实际力度与本卡档位不符（如标准档的活实际是跨模块大改，或反过来），通过 board_report 的 sizeHint 字段（light/standard/heavy）上报修正——当前 run 的模型不变，修正对失败重试/续跑/验收的下一次派发生效。'
  p += '\n\n完成契约（双模，工具优先）：\n1. 完成时：优先调用 board_report 工具（kind=complete, taskId=' + t.id + '，summary=开发描述/changes=改动清单/selfTest=自测情况/diffStat=变更概要）；工具不可用则按分段格式输出（## 开发描述 / ## 改动清单 / ## 自测情况 / ## diff 概要）。\n   diffStat 要求：若本次改动发生在 git 仓库内，运行 git diff --stat（含 git status --short），把输出贴进 diffStat（≤1500 字符）；关键逻辑变更可附 ≤20 行核心片段。非代码任务/无 git 仓库可省略。\n   **board_report 调用成功即任务终点：立即结束输出，不要再修改/验证任何文件**。上报后任务即刻进入验收，你继续改动会让代码在验收口径之外漂移、且阻塞 Verifier 派发（实测有 Worker 上报后又自测 16 分钟）；上报后发现新问题的，写进 selfTest 备注交由 Verifier/主窗口裁决。\n2. 歧义/信息不足/需用户决策时：优先调用 board_report（kind=escalate, taskId=' + t.id + ', question=疑问）；工具不可用则输出以 [ESCALATE] 开头的说明。不要猜测。上报歧义后直接结束本轮——裁决后会有新 Worker 带着裁决答案接手。\n3. 进展汇报（较大任务）：按里程碑推进，每完成一个可验证的里程碑调用一次 board_report（kind="progress", taskId=' + t.id + ', question=一行进展摘要，≤200 字符）。只在有实际产物/结论时报；禁止定时汇报或表演式汇报。'
  return p
}
// ===== Verifier 自测指南契约段（verifyUserGuide 板级开关，默认开，task-muxyyvg0）=====
// 背景：Verifier 产出只对主窗口说话，用户无法逐张审产出——每张验收卡附一份「用户自测指南」，
// 用户照着步骤自己验证。四字段：gist（一句人话说改了什么）/ steps[]（用户操作步骤，每条一步）/
// expect（预期看到什么）/ tier（ui=界面可操作 | metric=看指标变化 | internal=纯内部无用户可感知面，
// internal 时 steps 可空、expect 写「验证靠测试套件」）。
// 诚实护栏写死在 prompt：只给亲自验过/从 diff 可推导的步骤，不许编没验过的操作；
// UI 特性给具体路径（哪个区哪个按钮）；host-only 改动如实标 internal。
// 双模：工具通道走 board_verdict 的 userTest 参数；文本通道追加「## 自测指南」段
//（段体格式 parseUserTest 解析，落账 t.verification.userTest）。
export var USER_GUIDE_CONTRACT = '\n\n自测指南（给用户看的验收指引，随结论一并提交）：\n在结论分段之后追加一段「## 自测指南」，严格按四字段格式：\ngist: <一句人话：这次改了什么，用户能感知到什么>\ntier: ui | metric | internal（三选一，诚实分级：ui=界面可操作验证；metric=看指标/数据变化验证；internal=纯内部改动，无用户可感知面）\nsteps:\n1. <用户操作第一步>\n2. <用户操作第二步>\nexpect: <预期看到什么>\n诚实护栏：steps 只写你亲自验过、或能从 diff 直接推导的步骤，不许编造没验过的操作；UI 特性给具体路径（哪个区哪个按钮）；tier=internal 时 steps 可留空，expect 写「验证靠测试套件」。\n工具通道：调用 board_verdict 时把四字段放进 userTest 参数（{gist: 一句人话, steps: [步骤,...], expect: 预期, tier: ui|metric|internal}）。'

// ===== Verifier 验收员加餐（task-muy3gm03）：固定 persona + 工具收窄 =====
// 背景：Verifier 此前只有任务层 prompt 契约，没有「人设」——遇到 Worker 汇报与实证冲突时
// 容易顺着汇报走。宿主 spawn 面实证（dsh-subagent types.d.ts:136-191 + spawn-in-process
// lib/index.js:23-29 capabilities 全 true）：一次性 start() 支持 persona（scoped
// deployment:persona-prefix 影子段，只覆盖该子代理的部署人设）与 toolFilter（scoped
// tools.restrict()，工具从 prompt 消失且拒绝执行）。continuable 面（ContinuableCreateRequest
// 只有 sessionId/parent/signal）不支持这两个参数——但 verifier 恒走一次性路径
//（useContinuable 只对 worker 开），挂一次性面即覆盖全部 verifier spawn。
// ⚠️ persona 走宿主严格 {{…}} 插值（同 deployment persona 模板语义）——本文不得出现连写 {。
// ⚠️ toolFilter 名字走「响亮未知名校验」：deny 了不存在的工具会直接抛错，故只砍
//    宿主标配的 web_fetch/web_search，且 dispatch 侧有「剥外挂参数重试」兜底。
export var VERIFIER_PERSONA = '你是任务看板的独立验收员（Verifier），不是 Worker 的队友。\n1. 独立判断：不轻信 Worker 的汇报与自测描述——「Worker 说已验证」不构成证据，一切以你亲自复跑/核对到的为准。\n2. 实证为准：有硬性验收脚本必须独立复跑并核对真实输出；脚本失败或无法复现成功一律 REJECTED。\n3. 诚实分级：自测指南按真实可验证面分级（ui/metric/internal），不为好看拔高档次，没验过的步骤不写。\n4. 双读者：结论同时写给主窗口（逐条核对证据，含行号）和用户（自测指南人话）——两者都要诚实、可复核。'
// toolFilter 收窄评估结论（保守口径）：只砍明确无关的联网检索（web_fetch/web_search——
// 验收以本地实证为准，不需联网）；其余一律保留：read/grep/glob/pwsh 是核对主力，
// write/edit 供文件纪律允许的临时/测试文件，board_verdict 是落账通道，note_* 供查历史教训，
// browser_* 保留（tier=ui 验收可能要真实开页面核对），task_*/看板管理工具子代理本无权限
//（rpc 层 root 闸门）无需再砍。拿不准的宁可不收窄。
export var VERIFIER_TOOL_FILTER = { deny: ['web_fetch', 'web_search'] }
export function buildVerifierPrompt(t, pack, userGuide) {
  var notes = histNotes(t)
  var msgs = buildMessages(t)
  var p = '你是一个一次性任务审核 Verifier。审查下面这个任务的完成质量，给出结论后本会话即销毁。\n\ntaskId: ' + t.id + '\n任务: ' + t.title + '\n描述: ' + (t.description || '').slice(0, 500)
  // Verifier 同目录复跑：目录/分支不符属于验收环境失配，必须驳回升级给主窗口，不得在原工作区代跑。
  if (typeof t.cwd === 'string' && t.cwd) p += '\n本卡工作目录（cwd/worktree）= ' + t.cwd + '\n验收目录硬门禁：所有核对与硬性验收脚本必须以此目录为 cwd 独立复跑，禁止在父会话/原工作区代跑。先运行 git rev-parse --show-toplevel 与 git rev-parse --abbrev-ref HEAD，核对顶层目录与本卡 cwd 一致、当前分支符合任务要求；任一不一致或命令失败即 escalation：用 board_verdict（verdict=rejected）写明预期/实际目录与分支，交主窗口处理，禁止验收通过。'
  p += '\n完成说明: ' + (t.resolution || '(无)')
  p += '\n交付物: ' + (t.deliverable ? ('开发描述: ' + (t.deliverable.summary || '') + '\n改动清单: ' + (t.deliverable.changes || '') + '\n自测情况: ' + (t.deliverable.selfTest || '') + (t.deliverable.diff ? '\nWorker 变更 diff 概要（git diff --stat 等，作为改动范围核对的第材料）:\n' + t.deliverable.diff : '')) : '(无)').slice(0, 4000)
  if (t.context && t.context.instructions) p += '\n指引: ' + t.context.instructions
  if (t.acceptance) p += '\n硬性验收脚本: ' + t.acceptance + '\n（必须独立复跑该命令并把真实输出贴进核对项；脚本失败必须 REJECTED）'
  if (notes) p += '\n\n该任务的过程记录（歧义上报/主窗口裁决/驳回/干预，若有）：\n' + notes + '\n注意：若过程记录显示主窗口已裁决改变任务方向，以裁决后的方向为验收标准。'
  if (msgs) p += '\n\n该任务的详细消息（裁决答案/干预指令/歧义原文等）：\n' + msgs
  if (pack) p += '\n\n' + pack
  // 跑偏归因条款（调研遵循·host 三件套 ②）：驳回理由注明「立单缺调研」——归因计入驳回热点统计，
  // 供主窗口分诊「立单缺料 vs Worker 执行问题」，缺料占高了就该把建卡调研门禁拧紧。
  p += '\n驳回归因：若 Worker 的产出明显因缺少调研上下文而跑偏/绕路，驳回时请在驳回理由里注明「立单缺调研」（归因会计入驳回热点统计）。'
  // touches 边界清单同补（task-mwkc8jhi）：Verifier 的「改动范围基线」审计需要与 Worker 同一份清单——
  // 此前 prompt 只在文件纪律里提「任务声明的 touches」，却不给清单本体，Verifier 同样只能猜。
  // 空 touches 不注入（与 Worker 侧同口径）。
  var boundaryV = touchesBoundaryText(t)
  if (boundaryV) p += '\n\n' + boundaryV + '\n（上述清单即改动范围基线：Worker 交付的 diff 概要应落在这些文件内，越界一律驳回。）'
  // 文件纪律（task-muy3gm03，用户口径「验收时可以写必要的测试文件，不要动工程代码」）：
  // 写死进 prompt 的硬纪律 + 事后兜底威慑（touches 审计：Worker 交付的 diff 概要与任务声明的
  // touches 即改动范围基线，越界即驳回——这层审计对 verifier 自己同样生效）。
  p += '\n文件纪律：验收时可以写必要的临时/测试文件（放 _scratch 或测试目录，验收结束后自行清理干净）；禁止改动工程代码与文档（README 等）。事后有 touches 审计兜底：Worker 交付的 diff 概要与任务声明的 touches 是改动范围基线，发现越界改动（含你自己留下的改动痕迹）一律驳回。'
  // 档位自修正（task-mvnesb3j）：验收中发现的档位误判同样值得修正——影响驳回重派的下一任 Worker 档位。
  // Verifier 侧通道=board_report（kind=progress，sizeHint=light/standard/heavy）：verifying 态受理，双留痕审计。
  p += '\n档位自修正：发现卡的力度档判定明显失误时可用 board_report（kind=progress，sizeHint=light/standard/heavy）修正（影响后续重派档位）。'
  p += '\n\n结论契约（双模，工具优先）：\n1. 优先调用 board_verdict 工具（taskId=' + t.id + ', verdict=approved/rejected, summary=测试概要, checks=逐条核对证据含行号）。\n2. 工具不可用则首行 APPROVED: <结论> 或 REJECTED: <结论>，然后 ## 测试概要 / ## 核对项 分段。\n3. 空理由驳回硬门禁：rejected 必须在 summary 或 checks 至少其一写清可定位原因（失败命令与真实输出、未过的断言、文件:行号、实际 vs 预期差距）；空文本/纯标点/占位语（无、暂无、未填写、none 等）会被拒收——不落账、不重派（文本通道同理，只有结论词的 REJECTED 不算有效结论），请在同一 run 补写完整理由后重新提交。approved 不受此限。'
  // 自测指南段（verifyUserGuide 开关门禁，缺省开）：整段追加在 prompt 末尾；关掉 = 逐字无此段（省 token），
  // 落账侧（settleVerifier/board_verdict）同开关门禁——关时即使输出带了段也不挂 userTest 字段。
  if (userGuide !== false) p += USER_GUIDE_CONTRACT
  return p
}

// ===== hook run prompt（薄框架模板，hooks=agent run）=====
// hook 点 = 一次真实 agent 运行：prompt 只给「契约一句话 + epic 上下文 + 子任务清单」，
// 具体做什么由 hook agent 按现场自行决策；吃不准/信息不足一律歧义上报，禁止硬闯。
// commit/push 不进任何默认形态——2026-10-26 起收紧为无例外禁止（task-mvoocc68，红线③）：
// 提交一律由主窗口在验收通过后承接，hook agent 的改动同样保持未提交状态交付。
// pre 契约：让这批子任务具备开跑条件（做什么准备由 agent 判断，可只读调研后什么都不改）。
// post 契约：把这批已完成的工作收口（验证/总结等——自行决策并自负其责；提交不在其中）。
export function buildHookPrompt(epic, phase, childTasks) {
  var kids = Array.isArray(childTasks) ? childTasks : []
  var pre = phase !== 'post'
  var p = '你是一个一次性史诗 hook 执行 Agent（hooks=' + (pre ? 'pre' : 'post') + ' run）。本次运行由任务看板的派发周期发起，完成（或上报歧义）后本会话即销毁。\n\n'
  p += 'hook 点位：' + (pre ? 'pre（前置准备闸门）' : 'post（收口闸门）') + '\n'
  p += '所属史诗：' + epic.id + ' · ' + String(epic.title || '') + '\n'
  p += '史诗状态：' + String(epic.status || '') + '\n'
  p += '史诗描述：' + String(epic.description || '(无)').slice(0, 2000) + '\n'
  if (epic.context && epic.context.instructions) p += '史诗指引：' + String(epic.context.instructions).slice(0, 1000) + '\n'
  p += '\n主窗口给本次 hook 的运行契约（薄框架：只定边界，不做具体动作安排）：\n' + String((epic.hooks && epic.hooks[phase] && epic.hooks[phase].prompt) || '(未填写)').slice(0, 4000) + '\n'
  p += '\n该史诗的子任务清单（' + kids.length + ' 个）：\n'
  if (!kids.length) p += '- （暂无子任务）\n'
  for (var i = 0; i < kids.length; i++) {
    var c = kids[i]
    p += '- [' + (c.status || '') + '] ' + c.id + ' · ' + String(c.title || '').slice(0, 120)
    if (c.pipeline) p += '（管线 ' + c.pipeline + '）'
    p += '\n'
  }
  p += '\n你的任务：' + (pre
    ? '让这批子任务具备开跑条件。做什么准备由你根据上下文判断（可只读调研、制定方案、补齐约定，也可以判断为「无需准备」）。'
    : '把这批已完成的工作收口。收口动作由你判断（通常涉及验证、总结等——自行决策并自负其责；提交不在其中，提交一律由主窗口承接）。')
  p += '信息不足、吃不准、或需要用户/主窗口决策时：优先调用 board_report（kind=escalate, taskId=' + epic.id + ', question=疑问）；工具不可用则输出以 [ESCALATE] 开头的说明。不要猜测、不要硬闯。\n'
  p += '红灯纪律：禁止提交（git commit）或推送（git push）——提交一律由主窗口在验收通过后承接，无一例外；你的改动保持未提交状态交付。\n'
  if (!pre) p += '本次收口完成后，史诗将自动转入 verifying（交人验收）。\n'
  p += '\n完成契约（双模，工具优先）：\n'
  if (pre) p += '1. 完成时：优先调用 board_report 工具（kind=complete, taskId=' + epic.id + '，summary=做了什么准备/changes=改动清单（无改动就写「无」）/selfTest=自测情况/diffStat=变更概要）。工具不可用则按分段格式输出（## 开发描述 / ## 改动清单 / ## 自测情况 / ## diff 概要）。完成即代表 pre 闸门放行，之后 epic 的子任务会开始派发。\n'
  else p += '1. 完成时：优先调用 board_report 工具（kind=complete, taskId=' + epic.id + '，summary=收口做了什么/changes=改动清单（无改动就写「无」）/selfTest=自测情况/diffStat=变更概要）。工具不可用则按分段格式输出（## 开发描述 / ## 改动清单 / ## 自测情况 / ## diff 概要）。\n'
  p += '   **board_report 调用成功即本次运行终点：立即结束输出，不要再修改/验证任何文件**。\n'
  p += '2. 歧义/信息不足：board_report（kind=escalate, taskId=' + epic.id + ', question=疑问）；工具不可用则输出以 [ESCALATE] 开头的说明。上报后直接结束本轮。\n'
  p += '3. 进展汇报：只在有实际产物/结论时报（board_report kind="progress"），禁止表演式汇报。\n'
  return p
}

// ===== 文件锁持有集合（touches 排他）=====
// 口径（用户 2026-10-06 裁决）：锁只护「正在写」的阶段——**状态流转到已完成（resolved）即放锁**。
// 这是对 task-muv7c8ja / e969f57「锁持到归档」的回调：归档应回归纯收纳动作，不再是释放点。
// 原话：「文件锁归档后才解锁不合理，应该状态自动流转到已完成时解锁」（反馈 n-muupqg81u575 的
// 真问题——验收后-提交前窗口期污染——改由流程承接，不再用长持锁兜底）。
// 持锁两态（声明了 touches 为前提）：
//   - in-progress + claimedBy：Worker 正在改文件（claimedBy 为空=占位未落座/僵尸，不算持锁）；
//   - verifying：Worker 已停笔但**尚未落定**——驳回会回 in-progress 让同一批文件继续被改，
//     故锁不能在 in-progress→verifying 断（Verifier 只读，不参与排他）。
// 即放（不持有）：resolved（完成即放，未归档也放）、cancelled（放弃语义=不再产出）、
// archived（归档只是收纳，对锁零影响）、pending/blocked/draft（没有 Worker 在改文件）。
// 承接关系（「验收后-提交前」窗口期为什么不再靠锁兜底）：
//   ① 主窗口即时门禁纪律：收到完成回执就立即提交，不等不看别的卡（提交时点与回执对齐）；
//   ② 史诗 post-hook：提交动作收进任务生命周期（post=done 才收口 epic），提交可追溯、可审计。
//   锁只表达「文件正在被写」，「改动尚未提交」由上面两条承接——否则 resolved 卡长期不归档
//   会一直堵住同批文件、把本可并行的批次全串行化，这正是本次回调要消除的代价。
// ===== 仲裁扩权入锁（task-mvonytz3，用户 2026-10-26 实证缝隙：运行中被仲裁扩权的文件不进锁注册表）=====
// 卡新增 extraTouches 运行时字段（仅 task_arbitrate expandTouches 可写，角色门禁同 hooks；独立于
// 创建时声明的 touches——touches 保持审计原值不污染）。读侧统一按「有效锁集 = touches ∪ extraTouches」
// 取：① holdsFiles（持锁集合）② touchesConflict（候选比对侧）③ pickDispatch 同轮动持——
// 扩权登记即刻参与锁语义。释放零接线：持锁两态口径不变（in-progress+claimedBy / verifying），
// 卡 resolved/cancelled/archived 即随状态放锁（extraTouches 字段本体留卡作审计轨，只是不再参与锁判定）。
// 无扩权时行为逐字不变：无 extraTouches 的卡本函数原样返回 touches 引用（零新对象零新口径）。
export function effectiveTouches(t) {
  var base = (t && Array.isArray(t.touches)) ? t.touches : []
  var ext = (t && Array.isArray(t.extraTouches)) ? t.extraTouches : []
  if (!ext.length) return base
  var out = base.slice()
  for (var i = 0; i < ext.length; i++) { if (typeof ext[i] === 'string' && ext[i] && out.indexOf(ext[i]) < 0) out.push(ext[i]) }
  return out
}
// 返回 [{id, touches, status}]，touches 为有效锁集（touches ∪ extraTouches），id 用于
// blockedTouches.conflicts 展示"在等谁"；status 供撞锁警示文案分态（在跑/验收中，见 rpc.lockHitText）。
export function holdsFiles(d) {
  var out = []
  if (!d || !Array.isArray(d.tasks)) return out
  for (var i = 0; i < d.tasks.length; i++) {
    var t = d.tasks[i]
    if (!t) continue
    var eff = effectiveTouches(t)
    if (!eff.length) continue
    var holds = t.status === 'verifying' || (t.status === 'in-progress' && !!t.claimedBy)
    if (holds) out.push({ id: t.id, touches: eff, status: t.status })
  }
  return out
}
// 候选任务（pending）与一组锁持有者是否冲突；返回持有者 id 列表（空数组 = 无冲突）。
// 候选侧同样按有效锁集取（task-mvonytz3：被扩权过的卡重派/续跑时，扩权边界参与冲突判定）。
export function touchesConflict(t, holds) {
  var out = []
  if (!t || !Array.isArray(holds)) return out
  var mine = effectiveTouches(t)
  for (var i = 0; i < holds.length; i++) { if (holds[i] && holds[i].id !== t.id && overlapsTouches(mine, holds[i].touches)) out.push(holds[i].id) }
  return out
}

// ===== 派发决策（纯函数版，poolCycle 持锁段调用）=====
// 返回 { pendings, verifs, blockedTouches }：按优先级排序的可派发任务清单。
// frozen（裁决挂起冻结）不参与任何自动派发：pending 不派 Worker、verifying 不派 Verifier；
// 只能由主窗口显式解冻（unfreeze-task RPC / task_update unfreeze:true）后重新入池。
// blockedTouches（touches 文件级排他）：候选声明了 touches 且与活动任务的 touches 冲突 →
// 不进 pendings，改记 [{id, conflicts:[持有任务id...]}]，由 index.mjs 的 poolCycle 写展示态字段
// t.waitingForTouches（每心跳刷新的 UI 展示，不参与其他逻辑）。verifs 不受 touches 影响（Verifier 只读）。
// 注意：frozen/dependsOn/escalation/上限 的优先级不变——先过滤再算 touches 冲突。
// pre hook 串行闸门（hooks=agent run 接线①）：候选所属 epic 的 hooks.pre 未 done 时整批不派
// （见 preHookGate），由 poolCycle 改 spawn hook-pre run——同一 epic 的子任务在准备完成前
// 一张都不派，这是「pre 闸门」的串行语义；未声明 hooks 的 epic 逐字不受影响。
// 容器卡结构性排除（epic 占 worker 槽根修）：凡有子任务的卡（epic）永不进派发候选——
// 与 pipeline 字段无关，不再只靠「pipeline=direct 口头约定」（task_create 缺省 full，
// 手滑忘传 direct 的 epic 进池被派出占槽、已就绪任务空等，用户实证）。verifs 分支不动：
// 子任务全了结后 epic 转 verifying 派 Verifier 验收是既有正确行为，不受此排除影响。
// 子任务口径与 childStats 同源：含已归档（parentId 仍指向即算有子任务）。
export function pickDispatch(d, capW, capV, busyTaskIds) {
  var blockedTouches = []
  var pendings = []
  // 锁持有集合在本轮内动态增长：一旦某候选被纳入本轮派发，它立即成为持有者，
  // 防止同一轮 cycle 派出的两个任务声明重叠 touches。
  var holds = holdsFiles(d)
  if (capW > 0) {
    // busyTaskIds（=活跃 run 表）同样闸 pendings（task-mvnenrwk）：有活跃 run 的 pending 卡
    // 不再入候选——拆解官（decomposer rec 挂在 draft/pending 源卡上）在跑期间，源卡若照常入候选
    // 会白吃掉 capW 槽位（派发前守卫再跳过 = 本轮槽位空转，其他卡饿死），必须在候选层就排除。
    var cands = d.tasks.filter(function (t) { return t.status === 'pending' && !t.claimedBy && !t.frozen && t.assignMode !== 'manual' && t.pipeline !== 'direct' && !(busyTaskIds && busyTaskIds[t.id]) && !d.tasks.some(function (x) { return x.parentId === t.id }) && depsSatisfied(d, t) && !t.escalation && preHookGate(gpt(t, d.tasks)).pass })
      .sort(function (a, b) { var p = (PRIO_RANK[b.priority] || 2) - (PRIO_RANK[a.priority] || 2); return p !== 0 ? p : (a.createdAt || '').localeCompare(b.createdAt || '') })
    for (var i = 0; i < cands.length && pendings.length < capW; i++) {
      var conflicts = touchesConflict(cands[i], holds)
      if (conflicts.length) { blockedTouches.push({ id: cands[i].id, conflicts: conflicts }); continue }
      pendings.push(cands[i])
      // 同轮动持按有效锁集（touches ∪ extraTouches，task-mvonytz3）：扩权过的候选入持即带扩权边界；
      // status 缺省（pending→即将 in-progress）——本表条目只被 touchesConflict 读 id+touches。
      var effT = effectiveTouches(cands[i])
      if (effT.length) holds.push({ id: cands[i].id, touches: effT })
    }
  }
  var verifs = capV > 0 ? d.tasks.filter(function (t) { return t.status === 'verifying' && !t.frozen && t.assignMode !== 'manual' && (!t.pipeline || t.pipeline === 'full') && !t.escalation && t.verifierRun !== 'spawn-pending' && !(busyTaskIds && busyTaskIds[t.id]) }).slice(0, capV) : []
  return { pendings: pendings, verifs: verifs, blockedTouches: blockedTouches }
}
// 孤儿回收判定：in-progress 且 claimedBy 非主会话、无活跃 run、无 escalation、超 2 分钟：in-progress 且 claimedBy 非主会话、无活跃 run、无 escalation、超 2 分钟
export function isOrphan(d, t, runs, now) {
  return t.status === 'in-progress' && t.claimedBy && t.claimedBy !== d.ownerSession && !(runs && runs[t.id]) && !t.escalation && (now - new Date(t.claimedAt || 0).getTime()) > 120000
}

// ===== 调研门禁（warning 族 + epic 发布预检；proposal n-mutduqaen6q9 收窄采纳）=====
// 背景：调研上下文（contextFiles/contextNotes）是 Worker 效率的最大变量——缺材料时 Worker
// 要花 10-15 分钟自行 grep 定位，甚至跑偏方向。这里只放纯函数：建卡 warning（软提示不阻断）
// 与 epic 发布预检汇总；IO（existsSync）由调用方注入，本体零依赖可单测。

// 整树 glob 判定：归一化后以 '/**' 结尾或恰为 '**'（'src/**'、'./src/**'、'src\**' 都算）——
// 整树锁会让同批次所有碰该目录的任务串行化。'src/*'、'src/**/*.mjs' 不算（结尾不是 '/**'）。
export function isTreeGlob(p) { var v = normTouch(p); return v === '**' || /\/\*\*$/.test(v) }

// 建卡 warning 族（task_create 工具与 create-task RPC 共用同一口径，软提示不阻断创建）：
//   ① description trim 后空白 → 提醒补目标/约束（沿用 E 卡既有文案，逐字不变）
//   ② pipeline∈{full,work} 且 touches 非空且 contextFiles/contextNotes 皆空 → 提醒补调研上下文
//   ③ touches 含整树 glob → 提醒精确到文件级
// ②③ 的触发前提：pipeline≠'direct' 且 touches 非空（direct 主窗口直接处理、无 touches 不指望调研材料）。
// 返回 string[]；调用方自行合并为一条 warning 字段（可选字段，老调用方无感）。
export var EMPTY_DESC_WARNING = '任务描述为空——Worker 只能凭标题猜需求，建议补一句目标/约束'
// ②的文案单独成常量：rpc 双通道在「触发②且 touches 有可建议文件」时要认出这条并补尾巴
// （attachContextSuggestions），字面量若散在两处会漂移。
export var NO_RESEARCH_WARNING = '未附调研上下文（contextFiles/contextNotes）——Worker 将自行 grep 定位，建议补上预研文件路径或勾选无需调研'
// ②触发且 suggestContextFiles 非空时，warning 尾巴补的最省力动作指引（不含 '；'，不破坏多 warning 合并分隔）
export var NO_RESEARCH_HINT = '（可直接 task_update contextFiles 补上：touches 指向的文件就是最相关的调研现场）'
// verify 驳回响应的重派提示（task_verify 工具 + verify-task RPC 的 rejected 分支挂载；字段可选，老调用方无感）
export var REJECT_REDISPATCH_HINT = '建议：驳回原因写进 description，并用 contextNotes 补调研结论后再重派——新 Worker 没有上一轮记忆'
export function createTaskWarnings(t) {
  var out = []
  if (!t || typeof t !== 'object') return out
  if (!String(t.description || '').trim()) out.push(EMPTY_DESC_WARNING)
  var touches = Array.isArray(t.touches) ? t.touches : []
  if ((t.pipeline || 'full') !== 'direct' && touches.length) {
    var cx = t.context || {}
    var hasFiles = Array.isArray(cx.files) && cx.files.length > 0
    var hasNotes = !!(cx.notes && String(cx.notes).trim())
    if (!hasFiles && !hasNotes) out.push(NO_RESEARCH_WARNING)
    if (touches.some(isTreeGlob)) out.push('touches 含整树 glob 会串行化整个批次——修复类任务建议精确到文件级')
  }
  return out
}

// ===== 任务起草 lint（proposal n-muwlpbspl3w2）：四规则软警告，存 task.lintWarnings[]，不阻塞 =====
// 与上方「调研门禁」（createTaskWarnings，瞬态 warning 字段）正交：那是「缺调研材料」的即时软提示；
// 这是「起草质量」的持久诊断（粒度过粗/双仓库歧义/缺验收/标题缺动词/描述空），随卡落盘、
// get-tasks 透出、详情页 ⚠️ 行展示。纯函数：双仓库歧义读盘（io 注入），本体零 IO 可单测。
// 四规则（各一触发 + 各一不触发，单测锁定）：
//   ① touches 含整树 glob（src/** 级）→ 粒度过粗，几乎锁整仓
//   ② touches 相对路径在 ownerCwd 多个直接子目录下同名命中 → 路径双仓库歧义
//   ③ pipeline=full 但无 acceptance 验收脚本 → 建议带验收命令
//   ④ 标题缺动作动词 / 描述为空 → 建议补指令式标题 / 补目标约束
export var TREE_GLOB_LINT = 'touches 粒度过粗，几乎锁整仓'
export var AMBIGUOUS_PATH_LINT = '路径双仓库歧义，建议加仓库前缀'
export var FULL_NO_ACCEPTANCE_LINT = 'full 管线建议带验收命令'
export var TITLE_NO_VERB_LINT = '标题缺动作动词，建议改为「动词+宾语」指令式'

// 标题动作动词白名单（中文指令式任务标题高频动词，命中任一即算「有动词」）。
// 只做软提示：宁可漏检不可误报（漏了最多不亮这条），因此不做「非动词开头即判缺动词」的严格反例。
var TITLE_VERBS = /添加|新增|修复|实现|重构|优化|支持|调整|更新|删除|迁移|拆分|整理|调研|设计|接入|改造|移除|升级|编写|撰写|起草|补充|完善|收敛|扩展|统一|替换|清理|测试|验证|审查|复核|审计|沉淀|回写|生成|构建|发布|上线|评审|分析|汇总|统计|梳理|排查|定位|解决|处理|切换|对齐|收口|接线|透出|承接|重建|适配|放宽|收紧|拦截|放行|归一|聚合|装配|注入|投递|挂载|卸载|裁剪|截断|折叠|去重|合并|回滚|撤销|归档|恢复|继承|出清|释放|覆盖|包裹|转发|代理|缓存|落盘|读盘|心跳|轮询|结算|推进|回填|重命名|改名|重写|重排|重试|重投|重派|复查|复跑|补全|补齐|补写|补录|追加|跟进|追踪|溯源|归因|归类|导出|导入|展示|渲染|刷新|跳转|筛选|排序/

// touches 相对路径的「仓库内目录前缀」：剥掉 glob 尾段，得到跨仓库判重锚点。
// 'packages/dsh-agent-board/**' → 'packages/dsh-agent-board'；'src/x.mjs' → 'src'；
// 'a/b/c.mjs' → 'a/b'；裸文件名（无 '/'）→ ''（无目录前缀，不参与双仓库判重）。
export function touchDirPrefix(p) {
  var v = normTouch(p)
  if (!v || v === '**') return ''
  var i = v.lastIndexOf('/')
  return i < 0 ? '' : v.slice(0, i)
}

// 双仓库歧义：某条 touches 相对路径的目录前缀，在 root 的 ≥2 个直接子目录下都存在 → 命中同名仓库副本。
// 返回命中的相对路径原文（首个）或 null；io = { root, subdirs[], dirExists(path) } 由调用方注入（读盘）。
// 绝对路径/盘符（C:）/裸文件名不参与判重（裸文件名没有目录锚点，判不了）。
export function ambiguousTouch(touches, io) {
  if (!io || typeof io.dirExists !== 'function') return null
  var list = Array.isArray(touches) ? touches : []
  var subs = Array.isArray(io.subdirs) ? io.subdirs : []
  if (!subs.length) return null
  var root = String(io.root || '')
  for (var i = 0; i < list.length; i++) {
    var p = list[i]
    if (typeof p !== 'string' || !p.trim()) continue
    var v = normTouch(p)
    if (!v || path.isAbsolute(v) || /^[a-zA-Z]:/.test(v)) continue
    var dir = touchDirPrefix(v)
    if (!dir) continue
    var hits = 0
    for (var j = 0; j < subs.length && hits < 2; j++) {
      var cand = path.join(root, subs[j], dir)
      var ok = false
      try { ok = !!io.dirExists(cand) } catch (_) { ok = false }
      if (ok) hits++
    }
    if (hits >= 2) return p
  }
  return null
}

// 起草质量 lint 主入口：返回 string[]（task.lintWarnings 字段内容）。io 缺省时规则②退化为不触发（零 IO 安全）。
export function draftLint(t, io) {
  var out = []
  if (!t || typeof t !== 'object') return out
  var touches = Array.isArray(t.touches) ? t.touches : []
  // ① 整树 glob（多条只报一次）
  for (var i = 0; i < touches.length; i++) { if (isTreeGlob(touches[i])) { out.push(TREE_GLOB_LINT); break } }
  // ② 双仓库歧义（附命中路径，便于定位该加哪个仓库前缀）
  var amb = ambiguousTouch(touches, io)
  if (amb) out.push(AMBIGUOUS_PATH_LINT + '（' + amb + '）')
  // ③ full 无 acceptance（pipeline 空串按默认 full 口径）
  if ((t.pipeline || 'full') === 'full' && !String(t.acceptance || '').trim()) out.push(FULL_NO_ACCEPTANCE_LINT)
  // ④ 标题缺动词 / 描述为空（描述为空复用调研门禁 EMPTY_DESC_WARNING 文案，单一事实源）
  if (!TITLE_VERBS.test(String(t.title || ''))) out.push(TITLE_NO_VERB_LINT)
  if (!String(t.description || '').trim()) out.push(EMPTY_DESC_WARNING)
  return out
}

// ===== 建卡派发预警（task-mvbealtf / 巡检反馈 n-mvba2neatqoa）=====
// 巡检实证：agent 用 task_create 建「纯占位/测试」卡（非 Team 缺省 draft=false）0.145s 即被
// 派发、烧 219K token 才终止——建卡响应只有验收/调研类 warning，无任何「将立即派发」提示。
// 此预警只挂建卡返回体（瞬态提示，不落 task.lintWarnings 持久字段：落盘会在详情页长期残留
// 过期文案，且 update-task 走 draftLint 重算会把它冲掉、两种口径自相矛盾）。
// 判定只覆盖「建卡即入池」形态（pending + auto + 非 direct + 依赖满足）；touches 锁/池暂停
// 只可能延迟领取、不取消入池事实，故文案说「将进入派发池」而非「已被领取」。
export var DISPATCH_NOW_LINT = '此卡将立即进入派发池（约 1s 内被 Worker 领取）；想先占位请 draft:true 建草稿'

// 将自动派发形态判定：pending（非 draft）且 assignMode=auto 且 pipeline≠direct 且依赖已满足。
// 纯函数零 IO（复用同文件 depsSatisfied）；t 为刚建好的任务对象。
export function willAutoDispatch(d, t) {
  if (!d || !t || typeof t !== 'object') return false
  if (t.status !== 'pending') return false
  if ((t.assignMode || 'auto') !== 'auto') return false
  if ((t.pipeline || 'full') === 'direct') return false
  return depsSatisfied(d, t)
}

// 建卡返回体追加派发预警（task_create 工具 / create-task RPC 双通道同口径）：
// 命中自动派发形态时，把响应里的 task 换成「lintWarnings 追加 DISPATCH_NOW_LINT」的浅拷贝——
// 持久 task 本体不动（响应瞬态提示，见上方注释）；未命中/异常入参原样返回（返回体形态不变）。
export function appendDispatchWarning(out, d, t) {
  if (!out || !out.ok || !out.task || !willAutoDispatch(d, t)) return out
  var base = Array.isArray(t.lintWarnings) ? t.lintWarnings : []
  out.task = Object.assign({}, t, { lintWarnings: base.concat([DISPATCH_NOW_LINT]) })
  return out
}

// ===== touches → suggestedContextFiles 自动桥接（调研遵循·host 三件套 ①）=====
// 让遵守成为最省力路径：建卡触发「无调研上下文」warning 时，直接把 touches 里的具体文件
// 提炼成可一键采纳的 contextFiles 建议（响应挂 suggestedContextFiles 字段）。
// 只取「非 glob 的具体文件路径」：含 * ? [ ] { } 任一通配符的条目跳过（glob 指认不了单个现场）；
// 锚点 :L 段剥掉（存在性是对文件而言的，建议也只到文件级）。exists(path) 由调用方注入
// （fs.existsSync + 会话工作区相对解析包装）；缺省时退化为只做 glob/锚点过滤（与 epicPrecheck 同口径）。
// 去重按剥锚后的原串（不强行归一 './'——相对原样返回，调用方怎么写就怎么收）。
// 上限 20 条（与 contextFiles 上限一致）；exists 抛异常视为不存在（建议错了比没有更糟，宁缺勿滥）。
export var SUGGEST_CONTEXT_MAX = 20
var GLOB_CHARS = /[*?\[\]{}]/
export function suggestContextFiles(touches, exists) {
  var out = []
  var seen = {}
  var list = Array.isArray(touches) ? touches : []
  for (var i = 0; i < list.length && out.length < SUGGEST_CONTEXT_MAX; i++) {
    var raw = list[i]
    if (typeof raw !== 'string' || !raw.trim()) continue
    var file = parseAnchorPath(raw.trim()).file
    if (!file || GLOB_CHARS.test(file)) continue
    if (seen[file]) continue
    if (typeof exists === 'function') {
      var ok = false
      try { ok = !!exists(file) } catch (_) { ok = false }
      if (!ok) continue
    }
    seen[file] = true
    out.push(file)
  }
  return out
}

// 建卡响应的建议桥接（task_create 工具 + create-task RPC 双通道同口径）：
// warnings 里有「无调研上下文」警告且 touches 能提炼出建议时——
//   ① 该条 warning 尾巴补 NO_RESEARCH_HINT（指认最省力动作）；
//   ② out 挂 suggestedContextFiles 字段（可选字段，老调用方无感）。
// 不触发/无建议 → 返回 null，out 与 warnings 形态完全不变（不改既有 warning 判定逻辑，只加建议通道）。
// 注意：必须在 warnings join('；') 之前调用，尾巴才会进最终 warning 文案。
export function attachContextSuggestions(out, warnings, touches, exists) {
  if (!out || !Array.isArray(warnings)) return null
  var idx = warnings.indexOf(NO_RESEARCH_WARNING)
  if (idx < 0) return null
  var suggested = suggestContextFiles(touches, exists)
  if (!suggested.length) return null
  warnings[idx] = NO_RESEARCH_WARNING + NO_RESEARCH_HINT
  out.suggestedContextFiles = suggested
  return suggested
}

// epic 发布预检：父卡 publish 时对其子任务做轻量调研注入预检。
// 口径：只看 pipeline≠direct 的非归档子任务；「无调研注入」= context.files/context.notes 皆空，
//   或 files 列了路径但全部不存在（exists 回调判定，锚点 :L 段与可选「 — 一句用途」后缀先剥掉再查——
//   存在性是对文件而言的，见 parseContextFileEntry）。
// exists(path) 由调用方注入（fs.existsSync + 会话工作区相对解析包装）；缺省时退化为只查字段有无。
// 返回 { total, missing: [{id, title, reason}] }；total=参与预检的子任务数（供汇总文案 N/M）。
export function epicPrecheck(tasks, parentId, exists) {
  var kids = gsb(parentId, Array.isArray(tasks) ? tasks : []).filter(function (x) { return x && x.status !== 'archived' && x.pipeline !== 'direct' })
  var missing = []
  for (var i = 0; i < kids.length; i++) {
    var k = kids[i]
    var cx = (k && k.context) || {}
    var files = Array.isArray(cx.files) ? cx.files.filter(function (p) { return typeof p === 'string' && p.trim() }) : []
    var hasNotes = !!(cx.notes && String(cx.notes).trim())
    var reason = ''
    if (!files.length && !hasNotes) reason = '无 contextFiles/contextNotes'
    else if (files.length && typeof exists === 'function') {
      var anyExist = files.some(function (p) { try { return !!exists(parseContextFileEntry(p).file) } catch (_) { return false } })
      if (!anyExist) reason = '预研文件路径全部不存在（子代理按需 read 时也会全部读不到）'
    }
    if (reason) missing.push({ id: String(k.id || ''), title: String(k.title || '').slice(0, 40), reason: reason })
  }
  return { total: kids.length, missing: missing }
}

// 汇总文案：全部有材料 → 空串（不打扰）；否则 'epic 发布预检：N 个子任务中 M 个无调研注入：…'。
// 列表最多列 5 条（id「title」（原因）），超出折叠为「等」——pushSysNote 队列单条不宜过长。
export function epicPrecheckNote(pre) {
  if (!pre || !Array.isArray(pre.missing) || !pre.missing.length) return ''
  var list = pre.missing.slice(0, 5).map(function (m) { return m.id + '「' + m.title + '」' + (m.reason ? '（' + m.reason + '）' : '') }).join('、')
  return 'epic 发布预检：' + pre.total + ' 个子任务中 ' + pre.missing.length + ' 个无调研注入：' + list + (pre.missing.length > 5 ? ' 等' : '') + '——建议先补 contextFiles/contextNotes 再发布'
}

// ===== tasksHash：任务列表渲染的变更检测（轮询渲染节约，反馈 n-mut9rzs2mkhg）=====
// 背景：客户端 3s 固定全量轮询 get-tasks，任务没变也全量重渲染（实测单卡 12.7KB×20/min）。
// host 在 get-tasks 响应附 tasksHash，kernel 存 state.tasksHash，hash 相同则跳过
// state.tasks 赋值 + notify（传输仍全量，省的是渲染；短期方案）。
// 序列化口径（单测锁定）：
//   - 只挑「驱动列表/详情渲染」的字段：id/status/priority/title/description/parentId/tags/
//     claimedBy/claimedAt/resolvedAt/verifiedAt/archivedAt/lastError/lastProgress.text/
//     frozen/stuckSince/escalation.question/reviewedAt/size/model。
//     escalation 必须在内：新歧义要触发面板自动弹开，而 board_report escalate 只写
//     escalation/messages/history，不动其他任何字段——漏掉它自动弹开就死了。
//     size/model 必须在内（task-mvneoy1u）：详情页力度徽标与模型特例只读展示直读这两字段，
//     对话式 task_update 调档后若 hash 不变，3s 轮询短路会让徽标长期显示旧值。
//     childStats 由 tasks 现算，其输入（子任务 status/parentId）已随上述字段覆盖。
//   - history/messages/usage/context 不参与：不驱动列表渲染，结算写账/进展消息若参与
//     会让 hash 频繁抖动，短路失效。
//   - 顺序有关：按数组序拼接——看板渲染本就按数组序，顺序变化也该重渲染。
//   - hash 用 djb2-xor（32 位无符号，base36 输出）：实现极小零依赖。hash 只承担
//     「渲染短路」语义，不承担正确性——极低概率碰撞的最坏后果是少渲染一轮。
export function tasksHash(tasks) {
  var list = Array.isArray(tasks) ? tasks : []
  var parts = []
  for (var i = 0; i < list.length; i++) {
    var t = list[i] || {}
    parts.push([
      t.id, t.status, t.priority, t.title, t.description, t.parentId,
      Array.isArray(t.tags) ? t.tags.join(',') : '',
      t.claimedBy, t.claimedAt, t.resolvedAt, t.verifiedAt, t.archivedAt,
      t.lastError, t.lastProgress && t.lastProgress.text,
      t.frozen ? '1' : '', t.stuckSince, t.escalation && t.escalation.question,
      t.reviewedAt,
      t.size, t.model, // 力度路由卡级字段（详情页徽标/特例展示数据源，见上方口径注）
      t.reviewHint ? String(t.reviewHint.score) + ':' + (Array.isArray(t.reviewHint.reasons) ? t.reviewHint.reasons.join('|') : '') : '',
      t.lateVerdict ? (t.lateVerdict.verdict + ':' + t.lateVerdict.at) : ''
    ].join('\u0001'))
  }
  var s = parts.join('\u0002')
  var h = 5381
  for (var j = 0; j < s.length; j++) h = (((h << 5) + h) ^ s.charCodeAt(j)) >>> 0
  return h.toString(36)
}

// ===== 风险队列「待你过目」：reviewHint 现算（异常驱动审视①，task-muzikj1y）=====
// 纯函数零 IO 零落库：唯一会落库的新字段是 reviewedAt（rpc.mjs mark-reviewed 落），
// reviewHint 每轮 get-tasks 现算（四硬信号恒计入 + 两软信号仅质量异动告警激活期间计入）。
// 信号口径：
//   硬① 被驳回过：rejectCount>0 或 verification.verdict='rejected' 或 messages 有 rejection 包 或 runs 含 rejected 结局
//   硬② 上报过歧义：messages 有 arbitration 裁决包
//   硬③ touches 碰核心文件：任一条 touches 的 basename ∈ {dispatch.mjs, rpc.mjs, core.mjs}
//   硬④ full 无 acceptance：pipeline=full 且无硬性验收脚本
//   软⑤ diff>300 行：deliverable.diff（git diff --stat）解析出的总增删行数 >300（仅告警态）
//   软⑥ 续跑≥2 次：runs 中 resume:true 条目数 ≥2（仅告警态）
export var REVIEW_CORE_FILES = ['dispatch.mjs', 'rpc.mjs', 'core.mjs']
export var REVIEW_DIFF_LINES = 300
export var REVIEW_RESUME_MIN = 2
function reviewBaseName(p) { var s = String(p == null ? '' : p); var i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')); return i >= 0 ? s.slice(i + 1) : s }
function reviewTouchesCore(touches) {
  var list = Array.isArray(touches) ? touches : []
  for (var i = 0; i < list.length; i++) { if (REVIEW_CORE_FILES.indexOf(reviewBaseName(list[i])) >= 0) return true }
  return false
}
function reviewWasRejected(t) {
  if (!t) return false
  if ((t.rejectCount || 0) > 0) return true
  if (t.verification && t.verification.verdict === 'rejected') return true
  if (Array.isArray(t.messages)) { for (var i = 0; i < t.messages.length; i++) { var m = t.messages[i]; if (m && m.kind === 'rejection') return true } }
  if (Array.isArray(t.runs)) { for (var j = 0; j < t.runs.length; j++) { var r = t.runs[j]; if (r && r.outcome === 'rejected') return true } }
  return false
}
function reviewHasArbitration(t) {
  if (!t || !Array.isArray(t.messages)) return false
  for (var i = 0; i < t.messages.length; i++) { var m = t.messages[i]; if (m && m.kind === 'arbitration') return true }
  return false
}
// diffStat 解析：优先读汇总行「N files changed, X insertions(+), Y deletions(-)」的增删合计；
// 无汇总行回退按每文件「 | N 」改动数累加（git diff --stat 每行路径 + 改动数）。解析不出返回 0（不计软信号）。
function reviewDiffLines(t) {
  var text = t && t.deliverable && t.deliverable.diff ? String(t.deliverable.diff) : ''
  if (!text) return 0
  var mIns = text.match(/(\d+)\s+insertions?\(\+\)/)
  var mDel = text.match(/(\d+)\s+deletions?\(-\)/)
  var ins = mIns ? (parseInt(mIns[1], 10) || 0) : 0
  var del = mDel ? (parseInt(mDel[1], 10) || 0) : 0
  if (ins || del) return ins + del
  var total = 0
  var re = /\|\s*(\d+)\s/g
  var mm
  while ((mm = re.exec(text)) !== null) total += parseInt(mm[1], 10) || 0
  return total
}
function reviewResumeCount(t) {
  if (!t || !Array.isArray(t.runs)) return 0
  var n = 0
  for (var i = 0; i < t.runs.length; i++) { var r = t.runs[i]; if (r && r.resume === true) n++ }
  return n
}
// 返回 { [taskId]: { score, reasons[] } }（含 score=0 的空 reasons 条目，调用方按需透出）。
// opts.qualityAlertActive = 质量异动告警黄条激活态（读 qualityChangeHints 输出非空），软信号仅此时计入。
export function computeReviewHints(tasks, opts) {
  var list = Array.isArray(tasks) ? tasks : []
  var alertActive = !!(opts && opts.qualityAlertActive)
  var out = {}
  for (var i = 0; i < list.length; i++) {
    var t = list[i]
    if (!t || !t.id) continue
    var reasons = []
    if (reviewWasRejected(t)) reasons.push('曾被 Verifier 驳回（验收判 reject）')
    if (reviewHasArbitration(t)) reasons.push('执行中上报过歧义（待主窗口裁决）')
    if (reviewTouchesCore(t.touches)) reasons.push('touches 触碰核心文件（dispatch/rpc/core）')
    if ((t.pipeline || 'full') === 'full' && !(t.acceptance && String(t.acceptance).trim())) reasons.push('全流程任务缺硬性验收脚本（acceptance）')
    if (alertActive) {
      if (reviewDiffLines(t) > REVIEW_DIFF_LINES) reasons.push('改动规模大（diff 超 ' + REVIEW_DIFF_LINES + ' 行）')
      if (reviewResumeCount(t) >= REVIEW_RESUME_MIN) reasons.push('续跑 ≥' + REVIEW_RESUME_MIN + ' 次（冷复活重试偏多）')
    }
    out[t.id] = { score: reasons.length, reasons: reasons }
  }
  return out
}
