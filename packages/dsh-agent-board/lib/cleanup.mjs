// dsh-agent-board — 已结算会话清理（lib/cleanup.mjs）
// 纯函数 + node IO，不碰 ctx 与共享状态。看板内建「已结算会话清理」：
// 扫本板全部任务 runs[]，卡龄主闸筛「可删」= 所属卡 status=archived 且 archivedAt 距今 ≥ cleanupRetentionDays
// （板级设置项，默认 7 天、可配 1-90）；三底闸永留 = outcome 已落定（非 running）∧ 会话不活跃
// （不在活跃树/本会话血统）∧ 路径安全（id 白名单 + rm 前 isWithin 再验）。
// 路径逃逸防护两道闸：① 会话 id 白名单 [A-Za-z0-9_-]；② rm 前再验目标绝对路径仍在 sessions 桶内。
// 体积估算主源（task-mv39ag1e）：官方 SessionPersistenceSnapshot.sizeBytes——sessionPersistence.stat(id)
// 只读元数据（不读事件日志、不取写所有权，preview 零副作用红线不破），替代逐会话目录递归遍历
// （Verifier 实测全量预览 ~340ms 同步 IO 阻塞事件循环）；stat 缺失/异常/sizeBytes 缺省 → 回退目录遍历（老宿主降级不炸）。
// 数据源（与 usage.mjs findRunLog 同源布局，2026-10 本机核对）：
//   会话日志目录：~/.dsh/sessions/<bucket>/<id>/（bucket=工作区转义目录名，id=会话 id 目录）
//   projcache 逐会话：~/.dsh/storages/session_projcache/sessions/<id>.json
//   注册表索引残留：~/.dsh/storages/session_projcache.json（宿主托管、version/seq 结构，**不清理**，
//     只文档注明残留形态——见 README「存储清理」小节）
import path from 'node:path'
import fsNode from 'node:fs'

// ===== 会话 id 安全性（路径逃逸第一道闸）=====
// 合法会话 id 只含 [A-Za-z0-9_-]：裸 UUID（5c912460-...）、session-<uuid>、import-sess_...、child-... 均符合。
// 任何出现 . / \ 等路径字符（含 ../ 逃逸、Windows \ 分隔符）的 id 一律拒。
export function isSafeSessionId(id) {
  if (typeof id !== 'string') return false
  if (!id || id.length > 200) return false
  if (id !== id.trim()) return false
  return /^[A-Za-z0-9_-]+$/.test(id)
}

// 可删判定的跳过原因（稳定机器码，测试与仪表盘按它对齐）
export var SKIP_REASON_TEXT = {
  'id-invalid': '会话 id 非法（路径逃逸防护）',
  'not-settled': 'outcome 未落定',
  'not-archived': '所属卡未归档',
  'too-young': '归档未满保留天数',
  'active': '会话仍活跃/属本会话血统',
}

// 卡龄主闸保留天数（板级设置项 cleanupRetentionDays 与此对齐：默认 7 天、可配 1-90）
export var CLEANUP_RETENTION_DEFAULT = 7
export var CLEANUP_RETENTION_MIN = 1
export var CLEANUP_RETENTION_MAX = 90
var MS_PER_DAY = 86400000

function retentionOf(opts) {
  var d = (opts && typeof opts.retentionDays === 'number' && opts.retentionDays >= CLEANUP_RETENTION_MIN) ? Math.floor(opts.retentionDays) : CLEANUP_RETENTION_DEFAULT
  if (d > CLEANUP_RETENTION_MAX) d = CLEANUP_RETENTION_MAX
  return d
}
function nowOf(opts) {
  return (opts && typeof opts.now === 'number' && opts.now > 0) ? opts.now : Date.now()
}
// 归档是否已满保留天数：archivedAt 缺失/非法一律不满足（宁漏勿错删，绝不因时间戳读不出而放行删除）
export function archivedAged(archivedAt, retentionDays, now) {
  if (!archivedAt) return false
  var at = Date.parse(archivedAt)
  if (!(at > 0)) return false
  return (now - at) >= retentionDays * MS_PER_DAY
}

// 单个 run 条目可删判定：返回 { deletable:true } 或 { deletable:false, reason }。
// 入参从「run 级」升到「run + 所属卡」级——卡龄主闸需要卡的 status/archivedAt。
// 闸序（先硬后软）：① id 合法 ② outcome 落定（非 running）③ 卡龄主闸（archived + 满保留天数）④ 不活跃。
export function classifyRun(run, card, blockedIds, opts) {
  var id = (run && typeof run.id === 'string') ? run.id : ''
  if (!isSafeSessionId(id)) return { deletable: false, reason: 'id-invalid' }
  if (!run.outcome || run.outcome === 'running') return { deletable: false, reason: 'not-settled' }
  // 卡龄主闸（回收与归档生命周期对齐）：run 可删 ⟺ 所属卡已归档且归档满 retentionDays。
  if (!card || card.status !== 'archived') return { deletable: false, reason: 'not-archived' }
  if (!archivedAged(card.archivedAt, retentionOf(opts), nowOf(opts))) return { deletable: false, reason: 'too-young' }
  if (blockedIds && blockedIds.has(id)) return { deletable: false, reason: 'active' }
  return { deletable: true }
}

// 扫全部任务 runs[]：按会话 id 聚合分类。同一 id 只要任一条不可删 → 整组不可删（宁漏勿错删）。
// 返回 { items: [{ id, taskId, role }], skipped: [{ id, taskId, reason, text }] }
export function scanDeletable(tasks, blockedIds, opts) {
  var list = Array.isArray(tasks) ? tasks : []
  var groups = {} // id -> { id, taskId, role, runs: [{ run, card }] }
  var order = []
  for (var ti = 0; ti < list.length; ti++) {
    var t = list[ti]
    if (!t || !Array.isArray(t.runs)) continue
    for (var ri = 0; ri < t.runs.length; ri++) {
      var r = t.runs[ri]
      if (!r || typeof r.id !== 'string' || !r.id) continue
      var g = groups[r.id]
      if (!g) { g = groups[r.id] = { id: r.id, taskId: t.id, role: r.role || '', runs: [] }; order.push(r.id) }
      g.runs.push({ run: r, card: t })
    }
  }
  var items = []
  var skipped = []
  for (var oi = 0; oi < order.length; oi++) {
    var id = order[oi]
    var grp = groups[id]
    var reason = null
    for (var k = 0; k < grp.runs.length; k++) {
      var e = grp.runs[k]
      var c = classifyRun(e.run, e.card, blockedIds, opts)
      if (!c.deletable) { reason = c.reason; break }
    }
    if (reason === null) items.push({ id: id, taskId: grp.taskId, role: grp.role })
    else skipped.push({ id: id, taskId: grp.taskId, reason: reason, text: SKIP_REASON_TEXT[reason] || reason })
  }
  return { items: items, skipped: skipped }
}

// ===== 体积估算（只读，绝不写盘）=====
// 递归目录体积（字节）：不存在/读不到返回 0，绝不抛错
export function dirSizeOf(p) {
  try {
    var st = fsNode.statSync(p)
    if (!st.isDirectory()) return 0
  } catch (_) { return 0 }
  var total = 0
  var stack = [p]
  while (stack.length) {
    var cur = stack.pop()
    var entries
    try { entries = fsNode.readdirSync(cur, { withFileTypes: true }) } catch (_) { continue }
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i]
      var fp = path.join(cur, e.name)
      if (e.isDirectory()) stack.push(fp)
      else { try { total += fsNode.statSync(fp).size } catch (_) {} }
    }
  }
  return total
}

export function fileSizeOf(p) {
  try { return fsNode.statSync(p).size } catch (_) { return 0 }
}

// 定位会话目录：扫 sessionsRoot 下所有桶，返回 <bucket>/<id> 目录路径（存在才返回），否则 null
export function findSessionDir(id, sessionsRoot) {
  if (!id || !sessionsRoot) return null
  try {
    var buckets = fsNode.readdirSync(sessionsRoot)
    for (var i = 0; i < buckets.length; i++) {
      var cand = path.join(sessionsRoot, buckets[i], id)
      try { if (fsNode.statSync(cand).isDirectory()) return cand } catch (_) {}
    }
  } catch (_) {}
  return null
}

// 一次性扫 sessionsRoot 建 id → 目录路径 索引：3423 会话量级下 preview 只扫一遍桶，
// 避免「每个可删项都 readdirSync 整棵 sessions 树」的 O(N×M) 重复读盘。
export function buildSessionDirIndex(sessionsRoot) {
  var idx = {}
  if (!sessionsRoot) return idx
  try {
    var buckets = fsNode.readdirSync(sessionsRoot)
    for (var i = 0; i < buckets.length; i++) {
      var bdir = path.join(sessionsRoot, buckets[i])
      var entries
      try { entries = fsNode.readdirSync(bdir) } catch (_) { continue }
      for (var j = 0; j < entries.length; j++) {
        var fp = path.join(bdir, entries[j])
        try { if (fsNode.statSync(fp).isDirectory()) idx[entries[j]] = fp } catch (_) {}
      }
    }
  } catch (_) {}
  return idx
}

// 路径仍在根内判定（路径逃逸第二道闸）：relative 不以 .. 开头、不是绝对路径、且不等于根本身
export function isWithin(root, p) {
  if (!root || !p) return false
  var rel = path.relative(root, p)
  if (rel === '') return false // 目标 == 根本身 → 拒绝（绝不删整个桶）
  if (path.isAbsolute(rel)) return false
  return rel !== '..' && rel.indexOf('..' + path.sep) !== 0
}

// ===== preview：dry-run，只读盘估体积、绝不删任何文件 =====
// opts.roots = { sessions: '<home>/.dsh/sessions', projcacheDir: '<home>/.dsh/storages/session_projcache/sessions' }
// opts.statSession（可选，task-mv39ag1e）：官方快照面 `sessionPersistence.stat(id)` 的注入形态——
// 返回 { sizeBytes? } 或 undefined。体积主源走快照，以下四种情况一律回退目录遍历（双轨，老宿主不炸）：
//   ① 未注入（老宿主无 sessionPersistence 服务/测试桩）② 返回 undefined（会话不在持久层）
//   ③ snapshot.sizeBytes 缺省（未物化会话/非 JSONL 后端）④ stat 抛异常。
// 口径注记：sizeBytes=会话日志物理体积（官方快照口径），可能略小于目录全量（目录或含附件等）——预览是估算，可接受。
async function sessionBytesOf(id, dir, statSession) {
  if (typeof statSession === 'function') {
    try {
      var snap = await statSession(id)
      if (snap && typeof snap.sizeBytes === 'number' && isFinite(snap.sizeBytes) && snap.sizeBytes >= 0) return snap.sizeBytes
    } catch (_) { /* stat 异常 → 回退目录遍历 */ }
  }
  return dir ? dirSizeOf(dir) : 0
}

// 返回 { total, totalBytes, items: [{id,taskId,role,bytes,sessionDir,projcachePath}], skipped, byTask }
export async function previewCleanup(tasks, opts) {
  opts = opts || {}
  var roots = opts.roots || {}
  var sessionsRoot = roots.sessions
  var projcacheDir = roots.projcacheDir
  var statSession = opts.statSession
  var list = Array.isArray(tasks) ? tasks : []
  var titleById = {}
  for (var ti = 0; ti < list.length; ti++) { if (list[ti] && list[ti].id) titleById[list[ti].id] = list[ti].title || list[ti].id }
  var scan = scanDeletable(list, opts.blockedIds, opts)
  var dirIndex = buildSessionDirIndex(sessionsRoot)
  var items = []
  var totalBytes = 0
  var byTask = {}
  for (var i = 0; i < scan.items.length; i++) {
    var it = scan.items[i]
    var dir = dirIndex[it.id] || null
    var dirBytes = await sessionBytesOf(it.id, dir, statSession)
    var pcPath = projcacheDir ? path.join(projcacheDir, it.id + '.json') : null
    var pcBytes = pcPath ? fileSizeOf(pcPath) : 0
    var bytes = dirBytes + pcBytes
    totalBytes += bytes
    items.push({ id: it.id, taskId: it.taskId, role: it.role, bytes: bytes, sessionDir: dir, projcachePath: (pcPath && pcBytes > 0) ? pcPath : null })
    var bk = byTask[it.taskId] || (byTask[it.taskId] = { taskId: it.taskId, title: titleById[it.taskId] || it.taskId, count: 0, bytes: 0 })
    bk.count++; bk.bytes += bytes
  }
  return { total: items.length, totalBytes: totalBytes, items: items, skipped: scan.skipped, byTask: Object.keys(byTask).map(function (k) { return byTask[k] }) }
}

// ===== run：真删（confirm 执行）=====
// 每个目标删前再验 isSafeSessionId + isWithin（路径逃逸第二道闸）。会话目录 rm recursive；
// projcache json rm force。返回 { deleted, deletedIds, freedBytes, skipped }
export async function runCleanup(items, opts) {
  opts = opts || {}
  var roots = opts.roots || {}
  var sessionsRoot = roots.sessions
  var projcacheDir = roots.projcacheDir
  var list = Array.isArray(items) ? items : []
  var deletedIds = []
  var freedBytes = 0
  var skipped = []
  for (var i = 0; i < list.length; i++) {
    var it = list[i]
    if (!it || !isSafeSessionId(it.id)) { skipped.push({ id: it && it.id, reason: 'id-invalid' }); continue }
    var dir = it.sessionDir
    var pcPath = it.projcachePath
    // 先验两道路径逃逸（删前整体校验，避免「删了一半才发现另一条逃逸」）
    if (dir && !isWithin(sessionsRoot, dir)) { skipped.push({ id: it.id, reason: 'path-escape' }); continue }
    if (pcPath && projcacheDir && !isWithin(projcacheDir, pcPath)) { skipped.push({ id: it.id, reason: 'path-escape' }); continue }
    var freed = 0
    // 删会话目录（核心目标；失败则整项算跳过，绝不误报成功）。释放字节同走快照主源（sessionBytesOf 内部回退目录遍历）。
    if (dir) {
      try { var db = await sessionBytesOf(it.id, dir, opts.statSession); await fsNode.promises.rm(dir, { recursive: true, force: true }); freed += db } catch (e) { skipped.push({ id: it.id, reason: 'rm-failed' }); continue }
    }
    // 删 projcache json（best-effort：删不掉不阻断主目标）
    if (pcPath && projcacheDir) {
      try { var pb = fileSizeOf(pcPath); await fsNode.promises.rm(pcPath, { force: true }); freed += pb } catch (_) { /* projcache 删不掉不阻断主目标 */ }
    }
    deletedIds.push(it.id)
    freedBytes += freed
  }
  return { deleted: deletedIds.length, deletedIds: deletedIds, freedBytes: freedBytes, skipped: skipped }
}

// ===== 硬回收（task-mxwoibh7-2）：看板关联子代理的 dry-run → confirm 双阶段 =====
// 背景（反馈 n-mxwohv77jcu3）：父会话 subagentCatalog 只追加不删，仅删子会话文件不会让 list_agents 变短。
// 硬回收 = 物理删目标子会话目录 + projcache，再经宿主 retireCatalogChild 退役其**精确父目录边**；
// 只有「物理删除 + 父边退役」都成功才计为完整回收（reclaimed），部分失败逐项进 failed，绝不假报。
// 红线：preview 全程零删除 / 零退役追加；run 无 confirm 零写；旧宿主无 retireCatalogChild → preview
// executable:false，run 在任何 rm 之前拒绝；永不调用 drainDescendants；永不读改会话日志内容（不碰压缩历史）。
// 宿主能力全部由 opts.host 注入（本文件保持「纯函数 + node IO，不碰 ctx」）：
//   host.agentOf(id)                      → 活体 Agent 或 undefined（父边退役要求**精确活体父 Agent**）
//   host.listDescendants(rootId)          → [{ kind:'child', id, parentId, depth, path?, mode?, hasChildren?, activity? } | { kind:'diagnostic', ... }]
//   host.retireCatalogChild(parent, id, { dryRun }) → { childId, dryRun, retired, retirable, reason? }
//   host.statSession(id)                  → sessionPersistence.stat 快照（血统链 parentSession + sizeBytes）
// 稳定跳过原因（测试与仪表盘按机器码对齐；旧四码 id-invalid/not-settled/not-archived/too-young 沿用）：
export var HARD_SKIP_REASON_TEXT = {
  'retirement-unsupported': '宿主不支持子代理目录退役（无 retireCatalogChild），列表不会缩短，拒绝执行',
  'catalog-unavailable': '宿主子代理目录不可查询（无 listDescendants 或查询失败）',
  'roots-unavailable': '会话日志根目录不可读，无法确认物理删除范围',
  'catalog-missing': '父目录中查不到该会话（listDescendants 无此子会话行）',
  'session-missing': '会话日志目录不存在（只剩父目录边，不做「只退役不删除」的回收）',
  'multi-parent': '目录中出现多个父引用，无法唯一定位要退役的父边',
  'has-descendants': '该会话自身仍有子代理目录，整目录删除会连带抹掉其子边',
  'running': '会话仍在运行（活跃 turn / 未结算 run）',
  'active': '会话仍活跃（活体注册表中）',
  'pending-input': '会话仍有待处理输入',
  'current-lineage': '属当前会话血统（当前会话自身或其祖先）',
  'open-task': '仍有未归档任务认领该会话',
  'open-verification': '仍有未落定的验收认领该会话',
  'open-escalation': '仍有未裁决的歧义上报出自该会话',
  'parent-unavailable': '父会话不是活体 Agent，无法退役父目录边',
  'not-direct-child': '宿主判定该会话不是该父的直接子代理',
  'not-continuable': '宿主判定该子代理不是 continuable（无法退役）',
  'already-retired': '父目录边已退役（无待退役边）',
  'retire-check-failed': '宿主退役预检失败（目录/会话不可读）',
  'path-escape': '目标路径越出会话根',
  'rm-failed': '会话目录删除失败',
  'retire-failed': '父目录边退役失败（目录已删，列表未缩短）',
}
// 宿主 retireCatalogChild 的稳定 reason → 本层稳定原因（child-active 归 running）
export var HOST_RETIRE_REASON_MAP = {
  'child-active': 'running',
  'pending-input': 'pending-input',
  'not-direct-child': 'not-direct-child',
  'not-continuable': 'not-continuable',
  'already-retired': 'already-retired',
}
function hardText(reason) { return HARD_SKIP_REASON_TEXT[reason] || SKIP_REASON_TEXT[reason] || reason }
function hostReasonToCode(reason) { return HOST_RETIRE_REASON_MAP[reason] || 'retire-check-failed' }

function safeAgentOf(host, id) {
  if (!host || typeof host.agentOf !== 'function') return undefined
  try { return host.agentOf(String(id)) } catch (_) { return undefined }
}
// 活体 Agent 是否在跑：status 不是 idle 即视为运行中（缺 status 的测试桩按保守口径算运行中）
function agentRunning(agent) { return !(agent && agent.status === 'idle') }
function inboxPending(agent) {
  try {
    var ib = agent && agent.inbox
    if (!ib) return false
    var a = Array.isArray(ib.nextTurn) ? ib.nextTurn.length : 0
    var b = Array.isArray(ib.nextStep) ? ib.nextStep.length : 0
    return (a + b) > 0
  } catch (_) { return false }
}
// 看板侧未落定引用：未裁决歧义（任何状态都算）/ 未归档卡的认领位 / 未落定验收位 / 手动指派
function openRefReason(tasks, id) {
  var list = Array.isArray(tasks) ? tasks : []
  for (var i = 0; i < list.length; i++) {
    var t = list[i]
    if (!t) continue
    if (t.escalation && String(t.escalation.by || '') === id) return 'open-escalation'
    var open = t.status !== 'archived' && t.status !== 'resolved' && t.status !== 'cancelled'
    if (!open) continue
    if (String(t.claimedBy || '') === id || String(t.assignee || '') === id) return 'open-task'
    if (String(t.verifierRun || '') === id) return 'open-verification'
  }
  return ''
}
// 当前会话血统链（sessionPersistence 持久表优先，活体 header 兜底）：自身 + 逐级 parentSession 祖先。
// 环与异常一律截断（只读，链上任何一员都永不回收）。无持久表时退化为 [sid]。
export async function lineageChainOf(sid, host) {
  var chain = []
  var seen = {}
  var cur = String(sid || '')
  for (var i = 0; i < 64 && cur && !seen[cur]; i++) {
    seen[cur] = true
    chain.push(cur)
    var parent = ''
    if (host && typeof host.statSession === 'function') {
      try {
        var snap = await host.statSession(cur)
        var h = snap && snap.header
        if (h && typeof h.parentSession === 'string' && h.parentSession) parent = h.parentSession
      } catch (_) {}
    }
    if (!parent) {
      var a = safeAgentOf(host, cur)
      var hh = a && a.session && a.session.header
      if (hh && typeof hh.parentSession === 'string' && hh.parentSession) parent = hh.parentSession
    }
    cur = parent
  }
  return chain
}

function sessionsRootReadable(p) {
  try { return !!p && fsNode.statSync(p).isDirectory() } catch (_) { return false }
}
function hasId(setLike, id) {
  if (!setLike) return false
  if (typeof setLike.has === 'function') return setLike.has(id)
  return Object.prototype.hasOwnProperty.call(setLike, id)
}
// 目标会话的目录 child 行（parentRefs 来源：parentId / path / depth）；diagnostic 行不算引用
function childRowsOf(rows, id) {
  var refs = []
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i]
    if (!r || r.kind !== 'child') continue
    if (String(r.id || r.sessionId || '') === id) refs.push(r)
  }
  return refs
}
function parentIdSetOf(rows) {
  var s = {}
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i]
    if (r && r.kind === 'child' && r.parentId) s[String(r.parentId)] = true
  }
  return s
}
// 单目标硬闸门（preview 与 run 复核共用前半段）：返回 { ok:true, parentRef } 或 { ok:false, reason, detail }。
// 闸序（先硬后软，宁漏勿错删）：血统 → 未结算 run/活体 → 看板未落定引用 → 目录父引用 → 父活体 → 宿主 dryRun。
async function hardGateOf(id, env) {
  if (env.lineage[id]) return { ok: false, reason: 'current-lineage' }
  if (hasId(env.activeRunIds, id)) return { ok: false, reason: 'running' }
  var ag = safeAgentOf(env.host, id)
  if (ag) {
    if (agentRunning(ag)) return { ok: false, reason: 'running' }
    if (inboxPending(ag)) return { ok: false, reason: 'pending-input' }
    return { ok: false, reason: 'active' }
  }
  var open = openRefReason(env.tasks, id)
  if (open) return { ok: false, reason: open }
  var refs = childRowsOf(env.rows, id)
  if (refs.length === 0) return { ok: false, reason: 'catalog-missing' }
  if (refs.length > 1) return { ok: false, reason: 'multi-parent' }
  var row = refs[0]
  if (row.mode && row.mode !== 'continuable') return { ok: false, reason: 'not-continuable' }
  if (row.hasChildren === true || env.parentIds[id]) return { ok: false, reason: 'has-descendants' }
  var parentId = String(row.parentId || '')
  if (!parentId) return { ok: false, reason: 'catalog-missing' }
  var parentAgent = safeAgentOf(env.host, parentId)
  if (!parentAgent) return { ok: false, reason: 'parent-unavailable' }
  var res
  try { res = await env.host.retireCatalogChild(parentAgent, id, { dryRun: true }) }
  catch (e) { return { ok: false, reason: 'retire-check-failed', detail: String(e && e.message || e) } }
  if (!res || res.retirable !== true) {
    return { ok: false, reason: hostReasonToCode(res && res.reason), detail: res && res.reason ? 'host:' + res.reason : '' }
  }
  return { ok: true, parentRef: { parentId: parentId, path: row.path || null, depth: row.depth } }
}

// preview（dry-run）：只读盘 + 宿主 dryRun 预检，**零删除、零退役追加**。
// 返回 { executable, blocked, blockedReason, total, totalBytes, items:[{id,taskId,role,bytes,sessionDir,projcachePath,parentRef}], skipped, byTask, host }
//   · 聚合闸门沿用 scanDeletable：同一 id 全部 run 落定 ∧ 全部关联卡已归档且满保留期 ∧ id 合法
//   · 宿主不可退役 / 目录不可查 / 会话根不可读 → executable:false + blocked 原因，items 恒空、候选全进 skipped
export async function previewHardReclaim(tasks, opts) {
  opts = opts || {}
  var roots = opts.roots || {}
  var sessionsRoot = roots.sessions
  var projcacheDir = roots.projcacheDir
  var host = opts.host || {}
  var sid = String(opts.sid || '')
  var statSession = opts.statSession || host.statSession
  var list = Array.isArray(tasks) ? tasks : []
  var titleById = {}
  for (var ti = 0; ti < list.length; ti++) { if (list[ti] && list[ti].id) titleById[list[ti].id] = list[ti].title || list[ti].id }
  var scan = scanDeletable(list, null, opts)
  var base = scan.items
  var skipped = scan.skipped.map(function (s) { return { id: s.id, taskId: s.taskId, reason: s.reason, text: s.text, phase: 'gate' } })
  var out = {
    executable: false, blocked: '', blockedReason: '', total: 0, totalBytes: 0, items: [], skipped: skipped, byTask: [],
    host: { retire: typeof host.retireCatalogChild === 'function', list: typeof host.listDescendants === 'function' },
  }
  function blockAll(reason, detail) {
    out.blocked = reason
    out.blockedReason = hardText(reason) + (detail ? '：' + detail : '')
    for (var i = 0; i < base.length; i++) skipped.push({ id: base[i].id, taskId: base[i].taskId, reason: reason, text: hardText(reason), phase: 'gate' })
    return out
  }
  if (out.host.retire !== true) return blockAll('retirement-unsupported')
  if (out.host.list !== true) return blockAll('catalog-unavailable')
  var rows
  try { rows = await host.listDescendants(sid) } catch (e) { return blockAll('catalog-unavailable', String(e && e.message || e)) }
  if (!Array.isArray(rows)) return blockAll('catalog-unavailable', 'listDescendants 未返回数组')
  if (!sessionsRootReadable(sessionsRoot)) return blockAll('roots-unavailable', String(sessionsRoot || '(未配置)'))
  var chain = await lineageChainOf(sid, host)
  var lineage = {}
  for (var ci = 0; ci < chain.length; ci++) lineage[chain[ci]] = true
  var env = { host: host, tasks: list, rows: rows, lineage: lineage, activeRunIds: opts.activeRunIds, parentIds: parentIdSetOf(rows) }
  var dirIndex = buildSessionDirIndex(sessionsRoot)
  var items = []
  var totalBytes = 0
  var byTask = {}
  for (var i = 0; i < base.length; i++) {
    var it = base[i]
    var g = await hardGateOf(it.id, env)
    if (!g.ok) {
      var se = { id: it.id, taskId: it.taskId, reason: g.reason, text: hardText(g.reason), phase: 'gate' }
      if (g.detail) se.detail = g.detail
      skipped.push(se)
      continue
    }
    var dir = dirIndex[it.id] || null
    // 物理删除是完整回收的前置：目录已不存在的悬空边不做「只退役不删除」（不把无删除的退役算作回收）
    if (!dir) { skipped.push({ id: it.id, taskId: it.taskId, reason: 'session-missing', text: hardText('session-missing'), phase: 'gate' }); continue }
    var dirBytes = await sessionBytesOf(it.id, dir, statSession)
    var pcPath = projcacheDir ? path.join(projcacheDir, it.id + '.json') : null
    var pcBytes = pcPath ? fileSizeOf(pcPath) : 0
    var bytes = dirBytes + pcBytes
    totalBytes += bytes
    items.push({ id: it.id, taskId: it.taskId, role: it.role, bytes: bytes, sessionDir: dir, projcachePath: (pcPath && pcBytes > 0) ? pcPath : null, parentRef: g.parentRef })
    var bk = byTask[it.taskId] || (byTask[it.taskId] = { taskId: it.taskId, title: titleById[it.taskId] || it.taskId, count: 0, bytes: 0 })
    bk.count++; bk.bytes += bytes
  }
  out.executable = true
  out.total = items.length
  out.totalBytes = totalBytes
  out.items = items
  out.byTask = Object.keys(byTask).map(function (k) { return byTask[k] })
  return out
}

// run（confirm 执行）：逐目标「宿主 dryRun 复核 → 物理删除会话目录 + projcache → 退役精确父目录边」。
// 永不调用 drainDescendants、永不改写任何会话日志内容（只 rm 目标子会话目录与 projcache json）。
// 分项返回（不假报）：
//   deleted   = 物理删除成功数（含「删了但父边没退役」的部分失败目标）
//   retired   = 父目录边退役成功数
//   reclaimed = 完整回收数（两者皆成，唯一可称「成功」的口径）
//   failed    = [{ id, taskId, reason, text, deleted, retired, detail }]（rm-failed / retire-failed）
//   skipped   = [{ id, taskId, reason, text, phase:'recheck' }]（复核未过 / 父不可用 / 路径逃逸 / 能力缺失，零写）
export async function runHardReclaim(items, opts) {
  opts = opts || {}
  var roots = opts.roots || {}
  var sessionsRoot = roots.sessions
  var projcacheDir = roots.projcacheDir
  var host = opts.host || {}
  var statSession = opts.statSession || host.statSession
  var list = Array.isArray(items) ? items : []
  var deletedIds = []
  var retiredIds = []
  var reclaimedIds = []
  var failed = []
  var skipped = []
  var freedBytes = 0
  function skip(it, reason, phase, detail) {
    var e = { id: it && it.id, taskId: it && it.taskId, reason: reason, text: hardText(reason), phase: phase || 'recheck' }
    if (detail) e.detail = detail
    skipped.push(e)
  }
  function fail(it, reason, wasDeleted, wasRetired, detail) {
    var e = { id: it.id, taskId: it.taskId, reason: reason, text: hardText(reason), deleted: !!wasDeleted, retired: !!wasRetired }
    if (detail) e.detail = detail
    failed.push(e)
  }
  for (var i = 0; i < list.length; i++) {
    var it = list[i] || {}
    var id = it.id
    // ① 能力闸（任何 rm 之前）：宿主不可退役 → 整批零写
    if (typeof host.retireCatalogChild !== 'function' || typeof host.agentOf !== 'function') { skip(it, 'retirement-unsupported', 'gate'); continue }
    if (!isSafeSessionId(id)) { skip(it, 'id-invalid', 'gate'); continue }
    var ref = it.parentRef
    if (!ref || !ref.parentId || !isSafeSessionId(String(ref.parentId))) { skip(it, 'catalog-missing', 'gate'); continue }
    // ② 路径逃逸两道闸（删前整体校验：目录与 projcache 任一越界都不删）
    var dir = it.sessionDir || null
    var pcPath = it.projcachePath || null
    if (!dir) { skip(it, 'session-missing', 'gate'); continue }
    if (dir && !isWithin(sessionsRoot, dir)) { skip(it, 'path-escape', 'gate'); continue }
    if (pcPath && projcacheDir && !isWithin(projcacheDir, pcPath)) { skip(it, 'path-escape', 'gate'); continue }
    // ③ 精确活体父 Agent + 宿主 dryRun 复核（竞态防线：预览后状态变了就在这里被拦下，零写）
    var parentAgent = safeAgentOf(host, String(ref.parentId))
    if (!parentAgent) { skip(it, 'parent-unavailable', 'recheck'); continue }
    var dry
    try { dry = await host.retireCatalogChild(parentAgent, id, { dryRun: true }) }
    catch (e) { skip(it, 'retire-check-failed', 'recheck', String(e && e.message || e)); continue }
    if (!dry || dry.retirable !== true) { skip(it, hostReasonToCode(dry && dry.reason), 'recheck', dry && dry.reason ? 'host:' + dry.reason : ''); continue }
    // ④ 物理删除：目标子会话目录（核心）+ projcache json（best-effort，不阻断主目标）
    var freed = 0
    if (dir) {
      try {
        var db = await sessionBytesOf(id, dir, statSession)
        await fsNode.promises.rm(dir, { recursive: true, force: true })
        freed += db
      } catch (e) { fail(it, 'rm-failed', false, false, String(e && e.message || e)); continue }
    }
    if (pcPath && projcacheDir) {
      try { var pb = fileSizeOf(pcPath); await fsNode.promises.rm(pcPath, { force: true }); freed += pb } catch (_) { /* projcache 删不掉不阻断主目标 */ }
    }
    deletedIds.push(id)
    freedBytes += freed
    // ⑤ 退役精确父目录边（宿主再检一次；失败即部分失败：目录已删、列表未缩短 → failed，不计 reclaimed）
    var real
    try { real = await host.retireCatalogChild(parentAgent, id, {}) }
    catch (e) { fail(it, 'retire-failed', true, false, String(e && e.message || e)); continue }
    if (!real || real.retired !== true) { fail(it, 'retire-failed', true, false, real && real.reason ? 'host:' + real.reason : ''); continue }
    retiredIds.push(id)
    reclaimedIds.push(id)
  }
  return {
    deleted: deletedIds.length, retired: retiredIds.length, reclaimed: reclaimedIds.length, freedBytes: freedBytes,
    deletedIds: deletedIds, retiredIds: retiredIds, reclaimedIds: reclaimedIds, failed: failed, skipped: skipped,
  }
}
