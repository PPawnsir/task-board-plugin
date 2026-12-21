// dsh-agent-board — 已结算会话清理套件（task-mv2131cz → 卡龄主闸重构 task-mv22cd5m）：
//   ① 可删判定：卡龄主闸（archived + 满保留天数）+ 三底闸（落定 / 不活跃 / 路径安全）
//   ② preview 不动盘（dry-run 零副作用）
//   ③ run 真删会话目录 + projcache json（临时 HOME 构造，与真实布局一致）
//   ④ 路径逃逸防护（id 含 ../ 之类拒 + rm 前 isWithin 再验）
//   ⑤ cleanupRetentionDays 设置项读写（缺省 7 / 钳 1-90 / get-tasks 透出 / 客户端文案）
//   ⑥ 体积估算双轨（task-mv39ag1e）：stat().sizeBytes 快照主源优先（不走目录遍历）+ stat 缺失/异常回退目录遍历
// 纯函数断言直接 import lib/cleanup.mjs；RPC 端到端跑真实 index.mjs apply(mockCtx)。
// 口径重构（task-mv22cd5m，2026-10-10 用户指令「回收与归档状态一致，归档后 X 天可完全回收」）：
//   旧四闸（落定+已记账+非 continuable+不活跃）→ 卡龄主闸（卡归档满 X 天）+ 三底闸（落定/不活跃/路径安全）。
//   continuable/usageRecorded 两闸撤除：归档满 X 天 = 账本封存 + 续跑意愿过期，恢复待办回落新 spawn（零新逻辑）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockCtx } from './helpers/mock-ctx.mjs'
import * as plugin from '../index.mjs'
import { isSafeSessionId, classifyRun, scanDeletable, previewCleanup, runCleanup, isWithin, buildSessionDirIndex } from '../lib/cleanup.mjs'

// ===== ① 会话 id 白名单（路径逃逸第一道闸）=====
test('isSafeSessionId：合法 id 放行、路径字符/空值拒', function () {
  assert.equal(isSafeSessionId('5c912460-ddd0-45f2-8298-717b2cfd6a25'), true, '裸 UUID 放行')
  assert.equal(isSafeSessionId('session-55b0879a-b266-434e-98e2-5d2ba6ee85f6'), true, 'session-<uuid> 放行')
  assert.equal(isSafeSessionId('import-sess_df0837fa-9e89-465b-9962-dd61e481c87e'), true, 'import-sess_ 放行')
  assert.equal(isSafeSessionId('child-abc123'), true, 'child- 放行')
  assert.equal(isSafeSessionId('../evil'), false, '父路径段拒')
  assert.equal(isSafeSessionId('a/b'), false, '正斜杠拒')
  assert.equal(isSafeSessionId('a\\b'), false, '反斜杠拒')
  assert.equal(isSafeSessionId('.'), false, '单点拒')
  assert.equal(isSafeSessionId('..'), false, '双点拒')
  assert.equal(isSafeSessionId(''), false, '空串拒')
  assert.equal(isSafeSessionId('  padded  '), false, '首尾空白拒')
  assert.equal(isSafeSessionId('a.b'), false, '含点拒（会话 id 不应含点）')
})

// ===== ② 可删判定：卡龄主闸 + 三底闸 =====
test('classifyRun：卡龄主闸（非归档拒/未满天数拒/满天数放）+ 三底闸（落定/不活跃/路径安全）', function () {
  var none = new Set()
  var now = Date.now()
  var DAY = 86400000
  function aged(days) { return new Date(now - days * DAY).toISOString() }
  var oldCard = { id: 'c1', status: 'archived', archivedAt: aged(8) }
  var youngCard = { id: 'c2', status: 'archived', archivedAt: aged(3) }
  var liveCard = { id: 'c3', status: 'resolved', archivedAt: aged(8) }
  var opts = { now: now }
  // 卡龄主闸：非 archived 拒 / 缺卡拒
  assert.equal(classifyRun({ id: 'a', outcome: 'completed' }, liveCard, none, opts).reason, 'not-archived', '主闸：非 archived 卡拒（resolved 不放行）')
  assert.equal(classifyRun({ id: 'a', outcome: 'completed' }, null, none, opts).reason, 'not-archived', '主闸：缺卡拒')
  // 卡龄主闸：归档未满 7 天拒 / archivedAt 缺失拒 / 满 7 天放 / 恰好 7 天放（闭区间）
  assert.equal(classifyRun({ id: 'a', outcome: 'completed' }, youngCard, none, opts).reason, 'too-young', '主闸：归档 3 天（<7）拒')
  assert.equal(classifyRun({ id: 'a', outcome: 'completed' }, { id: 'c4', status: 'archived', archivedAt: '' }, none, opts).reason, 'too-young', '主闸：archivedAt 缺失拒（宁漏勿错删）')
  assert.equal(classifyRun({ id: 'a', outcome: 'completed' }, { id: 'c5', status: 'archived', archivedAt: 'not-a-date' }, none, opts).reason, 'too-young', '主闸：archivedAt 非法拒')
  assert.equal(classifyRun({ id: 'a', outcome: 'completed' }, oldCard, none, opts).deletable, true, '主闸：归档 8 天（≥7）放')
  assert.equal(classifyRun({ id: 'a', outcome: 'completed' }, { id: 'c6', status: 'archived', archivedAt: aged(7) }, none, opts).deletable, true, '主闸：恰好 7 天放（≥ 闭区间）')
  // continuable 死会话归档超期后可删（旧 continuable 闸已撤——Verifier 钓出的 151 个死持久会话回归）
  assert.equal(classifyRun({ id: 'a', outcome: 'timeout/error', continuable: true, noResume: true }, oldCard, none, opts).deletable, true, 'continuable 死会话归档超期可删')
  assert.equal(classifyRun({ id: 'a', outcome: 'completed', usageRecorded: false }, oldCard, none, opts).deletable, true, 'usageRecorded 闸已撤：未记账也放')
  // 三底闸不回归：outcome 未落定 / 活跃血统 / 路径逃逸
  assert.equal(classifyRun({ id: 'a', outcome: 'running' }, oldCard, none, opts).reason, 'not-settled', '底闸：running 拒')
  assert.equal(classifyRun({ id: 'a' }, oldCard, none, opts).reason, 'not-settled', '底闸：缺 outcome 拒')
  assert.equal(classifyRun({ id: 'a', outcome: 'completed' }, oldCard, new Set(['a']), opts).reason, 'active', '底闸：活跃/血统拒')
  assert.equal(classifyRun({ id: '../x', outcome: 'completed' }, oldCard, none, opts).reason, 'id-invalid', '底闸：路径逃逸优先拒')
})

// ===== ③ scanDeletable：同 id 任一条不可删则整组不可删 =====
test('scanDeletable：按 id 聚合、任一条不可删整组拒（卡龄口径）', function () {
  var now = Date.now()
  var DAY = 86400000
  function aged(days) { return new Date(now - days * DAY).toISOString() }
  var tasks = [
    { id: 't1', title: 't1', status: 'archived', archivedAt: aged(8), runs: [{ id: 'ok', role: 'worker', outcome: 'completed' }, { id: 'dup', role: 'worker', outcome: 'completed' }] },
    { id: 't2', title: 't2', status: 'resolved', archivedAt: aged(8), runs: [{ id: 'dup', role: 'worker', outcome: 'completed' }] }
  ]
  var r = scanDeletable(tasks, new Set(), { now: now })
  assert.deepEqual(r.items.map(function (x) { return x.id }), ['ok'], '只 ok 可删')
  assert.equal(r.skipped.length, 1)
  assert.equal(r.skipped[0].id, 'dup')
  assert.equal(r.skipped[0].reason, 'not-archived', 'dup 任一条所属卡非 archived 即整组拒')
})

// ===== ④ preview 无副作用 + run 真删（临时 HOME 构造）=====
test('previewCleanup 只读不删、runCleanup 真删目录+projcache', async function () {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cleanup-'))
  try {
    var sessionsRoot = path.join(tmp, 'sessions')
    var bucket = path.join(sessionsRoot, 'b1')
    var sessionDir = path.join(bucket, 'child-ok')
    fs.mkdirSync(sessionDir, { recursive: true })
    fs.writeFileSync(path.join(sessionDir, 'session.v4.jsonl.zstd'), 'x'.repeat(1000))
    var projcacheDir = path.join(tmp, 'projcache')
    fs.mkdirSync(projcacheDir, { recursive: true })
    var pcPath = path.join(projcacheDir, 'child-ok.json')
    fs.writeFileSync(pcPath, 'y'.repeat(500))
    var roots = { sessions: sessionsRoot, projcacheDir: projcacheDir }
    var agedAt = new Date(Date.now() - 8 * 86400000).toISOString()
    var tasks = [{ id: 't1', title: 't1', status: 'archived', archivedAt: agedAt, runs: [{ id: 'child-ok', role: 'worker', outcome: 'completed' }] }]
    // preview：dry-run，估体积 + 不动盘
    var pv = await previewCleanup(tasks, { blockedIds: new Set(), roots: roots })
    assert.equal(pv.total, 1)
    assert.ok(pv.totalBytes >= 1500, '体积估算含目录+projcache')
    assert.ok(fs.existsSync(sessionDir), 'preview 后会话目录仍在（零副作用）')
    assert.ok(fs.existsSync(pcPath), 'preview 后 projcache 仍在（零副作用）')
    // run：真删
    var rep = await runCleanup(pv.items, { roots: roots })
    assert.equal(rep.deleted, 1)
    assert.ok(!fs.existsSync(sessionDir), 'run 后会话目录已删')
    assert.ok(!fs.existsSync(pcPath), 'run 后 projcache 已删')
    assert.equal(rep.freedBytes, pv.totalBytes, '释放字节与预览一致')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

// ===== ④b 体积估算主源（task-mv39ag1e）：snapshot sizeBytes 优先，不走目录遍历 =====
test('previewCleanup：stat 返回 sizeBytes 时体积取自快照（不走目录遍历）', async function () {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cleanup-snap-'))
  try {
    var sessionsRoot = path.join(tmp, 'sessions')
    var sessionDir = path.join(sessionsRoot, 'b1', 'child-snap')
    fs.mkdirSync(sessionDir, { recursive: true })
    fs.writeFileSync(path.join(sessionDir, 'session.v4.jsonl.zstd'), 'x'.repeat(1000)) // 盘上真实 1000 字节
    var projcacheDir = path.join(tmp, 'projcache')
    fs.mkdirSync(projcacheDir, { recursive: true })
    fs.writeFileSync(path.join(projcacheDir, 'child-snap.json'), 'y'.repeat(500))
    var roots = { sessions: sessionsRoot, projcacheDir: projcacheDir }
    var agedAt = new Date(Date.now() - 8 * 86400000).toISOString()
    var tasks = [{ id: 't1', title: 't1', status: 'archived', archivedAt: agedAt, runs: [{ id: 'child-snap', role: 'worker', outcome: 'completed' }] }]
    // mock 官方快照面：sizeBytes=77777（与盘上 1000 不同——体积等于 77777+500 即证未走目录遍历）
    var statCalls = []
    var statSession = async function (id) { statCalls.push(id); return { header: { id: id }, revision: 'r1', sizeBytes: 77777 } }
    var pv = await previewCleanup(tasks, { blockedIds: new Set(), roots: roots, statSession: statSession })
    assert.equal(pv.total, 1)
    assert.equal(pv.items[0].bytes, 77777 + 500, '体积=快照 sizeBytes + projcache（目录遍历口径应为 1000+500）')
    assert.equal(pv.totalBytes, 77777 + 500)
    assert.deepEqual(statCalls, ['child-snap'], 'stat 只查可删项（跳过项不查）')
    assert.ok(fs.existsSync(sessionDir), 'preview 后会话目录仍在（零副作用）')
    // run 同走快照主源：释放字节 = 快照口径
    var rep = await runCleanup(pv.items, { roots: roots, statSession: statSession })
    assert.equal(rep.deleted, 1)
    assert.equal(rep.freedBytes, 77777 + 500, 'run 释放字节与快照预览一致')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

// ===== ④c 体积估算回退（task-mv39ag1e）：stat 缺失/异常/无 sizeBytes → 目录遍历兜底 =====
test('previewCleanup：stat 回退路径（undefined/异常/无 sizeBytes）一律目录遍历兜底', async function () {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cleanup-fb-'))
  try {
    var sessionsRoot = path.join(tmp, 'sessions')
    var sessionDir = path.join(sessionsRoot, 'b1', 'child-fb')
    fs.mkdirSync(sessionDir, { recursive: true })
    fs.writeFileSync(path.join(sessionDir, 'session.v4.jsonl.zstd'), 'x'.repeat(1000))
    var projcacheDir = path.join(tmp, 'projcache')
    fs.mkdirSync(projcacheDir, { recursive: true })
    fs.writeFileSync(path.join(projcacheDir, 'child-fb.json'), 'y'.repeat(500))
    var roots = { sessions: sessionsRoot, projcacheDir: projcacheDir }
    var agedAt = new Date(Date.now() - 8 * 86400000).toISOString()
    var tasks = [{ id: 't1', title: 't1', status: 'archived', archivedAt: agedAt, runs: [{ id: 'child-fb', role: 'worker', outcome: 'completed' }] }]
    // A：stat 返回 undefined（会话不在持久层）→ 目录遍历
    var pvA = await previewCleanup(tasks, { blockedIds: new Set(), roots: roots, statSession: async function () { return undefined } })
    assert.equal(pvA.items[0].bytes, 1500, 'stat undefined → 目录遍历兜底（1000+500）')
    // B：stat 抛异常 → 目录遍历
    var pvB = await previewCleanup(tasks, { blockedIds: new Set(), roots: roots, statSession: async function () { throw new Error('backend down') } })
    assert.equal(pvB.items[0].bytes, 1500, 'stat 异常 → 目录遍历兜底')
    // C：snapshot 无 sizeBytes（未物化会话/非 JSONL 后端缺省字段）→ 目录遍历
    var pvC = await previewCleanup(tasks, { blockedIds: new Set(), roots: roots, statSession: async function (id) { return { header: { id: id }, revision: 'r1' } } })
    assert.equal(pvC.items[0].bytes, 1500, 'sizeBytes 缺省 → 目录遍历兜底')
    // D：非法 sizeBytes（负值/NaN 脏值）→ 目录遍历
    var pvD = await previewCleanup(tasks, { blockedIds: new Set(), roots: roots, statSession: async function (id) { return { header: { id: id }, sizeBytes: -3 } } })
    assert.equal(pvD.items[0].bytes, 1500, 'sizeBytes 脏值 → 目录遍历兜底')
    assert.ok(fs.existsSync(sessionDir), '回退路径 preview 同样零副作用')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

// ===== ⑤ 路径逃逸防护：rm 前 isWithin 再验 + id 白名单 =====
test('路径逃逸：isWithin 拒绝桶外路径、runCleanup 拒删逃逸目标', async function () {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cleanup-esc-'))
  try {
    var sessionsRoot = path.join(tmp, 'sessions')
    var projcacheDir = path.join(tmp, 'projcache')
    fs.mkdirSync(sessionsRoot, { recursive: true })
    fs.mkdirSync(projcacheDir, { recursive: true })
    // isWithin 纯函数：根内放行、根外/根本身拒绝
    assert.equal(isWithin(sessionsRoot, path.join(sessionsRoot, 'b1', 'x')), true, '桶内放行')
    assert.equal(isWithin(sessionsRoot, path.join(tmp, 'outside')), false, '桶外拒绝')
    assert.equal(isWithin(sessionsRoot, sessionsRoot), false, '根本身拒绝')
    // runCleanup：sessionDir 指向桶外 → 跳过并拒绝删除
    var outside = path.join(tmp, 'outside-dir')
    fs.mkdirSync(outside, { recursive: true })
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'do-not-delete')
    var rep = await runCleanup([{ id: 'evil', sessionDir: outside, projcachePath: null }], { roots: { sessions: sessionsRoot, projcacheDir: projcacheDir } })
    assert.equal(rep.deleted, 0)
    assert.equal(rep.skipped.length, 1)
    assert.equal(rep.skipped[0].reason, 'path-escape')
    assert.ok(fs.existsSync(path.join(outside, 'keep.txt')), '桶外目录未被删')
    // 含 ../ 的 id 在 runCleanup 层也被 id-invalid 拦下（即使给了合法 sessionDir）
    var rep2 = await runCleanup([{ id: '../evil', sessionDir: path.join(sessionsRoot, 'b1', 'x'), projcachePath: null }], { roots: { sessions: sessionsRoot, projcacheDir: projcacheDir } })
    assert.equal(rep2.deleted, 0)
    assert.equal(rep2.skipped[0].reason, 'id-invalid')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

// ===== ⑥ RPC 端到端：cleanup-preview / cleanup-run（真实 apply + 临时 HOME，卡龄主闸 + 硬回收双阶段）=====
// 硬回收（task-mxwoibh7-2）后「可删」还要过目录闸：目标必须在父目录里有唯一子边、父为活体、宿主 dryRun 可退役。
// 本用例用 mock-ctx 的目录剧本（真实宿主包入口驱动的验收在 cleanup-hard-reclaim.test.mjs）。
test('RPC cleanup-preview/run 端到端 + 留痕 + 活跃/逃逸跳过', async function () {
  var env = createMockCtx()
  plugin.apply(env.ctx)
  try {
    // 可删会话：on-disk 会话目录 + projcache
    var sessionDir = path.join(env.home, '.dsh', 'sessions', 'b1', 'child-abc')
    fs.mkdirSync(sessionDir, { recursive: true })
    fs.writeFileSync(path.join(sessionDir, 'session.v4.jsonl.zstd'), 'z'.repeat(2000))
    var projDir = path.join(env.home, '.dsh', 'storages', 'session_projcache', 'sessions')
    fs.mkdirSync(projDir, { recursive: true })
    var pcPath = path.join(projDir, 'child-abc.json')
    fs.writeFileSync(pcPath, 'w'.repeat(600))
    // 先建一张卡落出看板文件（patchBoard 需文件已存在），再整体覆盖 runs 场景
    await env.rpc('create-task', { sessionId: env.sid, id: 'seed', title: 'seed', description: 'x' })
    var agedAt = new Date(Date.now() - 8 * 86400000).toISOString()
    env.patchBoard(function (d) {
      d.tasks = [
        { id: 't1', title: 't1', status: 'archived', archivedAt: agedAt, runs: [{ id: 'child-abc', role: 'worker', outcome: 'completed' }] },
        { id: 't2', title: 't2', status: 'archived', archivedAt: agedAt, runs: [{ id: 'child-active', role: 'worker', outcome: 'completed' }] },
        { id: 't3', title: 't3', status: 'archived', archivedAt: agedAt, runs: [{ id: '../escape', role: 'worker', outcome: 'completed' }] }
      ]
    })
    // 父目录剧本：两个会话都是本板主会话的直接 continuable 子代理（child-active 另由活跃闸拦下）
    env.catalogAdd(env.sid, 'child-abc')
    env.catalogAdd(env.sid, 'child-active')
    // 活跃会话：child-active 塞进活跃树（agents.list 会返回它）→ 应被「不活跃」底闸跳过
    env.setRoots([env.root, { id: 'child-active' }])
    var pv = await env.rpc('cleanup-preview', { sessionId: env.sid })
    assert.equal(pv.ok, true)
    assert.equal(pv.executable, true, '新宿主可执行')
    assert.equal(pv.total, 1, '只 child-abc 可删（卡龄主闸 + 三底闸全过）')
    assert.deepEqual(pv.items[0].parentRef, { parentId: env.sid, path: 'child-abc', depth: 1 }, 'parentRefs 来自 listDescendants 的 parentId/path')
    assert.ok(pv.totalBytes >= 2600)
    var skipIds = (pv.skipped || []).map(function (s) { return s.id })
    assert.ok(skipIds.indexOf('child-active') >= 0, '活跃会话进跳过清单')
    assert.ok(skipIds.indexOf('../escape') >= 0, '路径逃逸 id 进跳过清单')
    assert.ok(fs.existsSync(sessionDir), 'preview 后会话目录仍在（零副作用）')
    assert.ok(fs.existsSync(pcPath), 'preview 后 projcache 仍在（零副作用）')
    assert.deepEqual(env.retireCalls.map(function (c) { return c.dryRun }), [true], 'preview 只走宿主 dryRun 通道')
    assert.deepEqual(env.catalogRetired, {}, 'preview 零退役追加')
    assert.ok(env.catalogRows(env.sid).some(function (r) { return r.id === 'child-abc' }), 'preview 后目录边仍在')
    // run：confirm:false 拒、confirm:true 真删
    var noConfirm = await env.rpc('cleanup-run', { sessionId: env.sid })
    assert.equal(noConfirm.ok, false, '无 confirm 拒绝')
    assert.ok(fs.existsSync(sessionDir) && fs.existsSync(pcPath), '无 confirm 零写')
    var rep = await env.rpc('cleanup-run', { sessionId: env.sid, confirm: true })
    assert.equal(rep.ok, true)
    assert.equal(rep.deleted, 1)
    assert.equal(rep.retired, 1, '父目录边已退役')
    assert.equal(rep.reclaimed, 1, '物理删除 + 父边退役都成 → 完整回收')
    assert.deepEqual(rep.failed, [], '无部分失败')
    assert.ok(!fs.existsSync(sessionDir), 'run 后会话目录已删')
    assert.ok(!fs.existsSync(pcPath), 'run 后 projcache 已删')
    assert.ok(!env.catalogRows(env.sid).some(function (r) { return r.id === 'child-abc' }), 'run 后目录不再返回该子会话（列表缩短）')
    assert.ok(env.catalogRows(env.sid).some(function (r) { return r.id === 'child-active' }), '活跃会话的目录边保留')
    // preview 预检 1 次 dryRun；run 重新计算清单再预检 1 次 + 执行前复核 1 次，全是 dryRun，最后一次才是真退役
    assert.deepEqual(env.retireCalls.map(function (c) { return c.dryRun }), [true, true, true, false], 'run 先重算清单 + 复核 dryRun 再真退役')
    var board = env.board()
    assert.ok(Array.isArray(board.cleanupLog) && board.cleanupLog.length === 1, 'cleanupLog 留痕')
    assert.equal(board.cleanupLog[0].deleted, 1)
    assert.equal(board.cleanupLog[0].retired, 1)
    assert.equal(board.cleanupLog[0].reclaimed, 1)
    assert.deepEqual(board.cleanupLog[0].ids, ['child-abc'], '留痕 ids 只记完整回收目标')
  } finally {
    await env.cleanup()
  }
})

// ===== ⑥b RPC 端到端（task-mv39ag1e）：snapshot sizeBytes 主源经真实接线生效 =====
test('RPC cleanup-preview/run：sessionPersistence.stat sizeBytes 主源经真实接线生效', async function () {
  var env = createMockCtx()
  plugin.apply(env.ctx)
  try {
    // 盘上真实会话目录 2000 字节 + projcache 600
    var sessionDir = path.join(env.home, '.dsh', 'sessions', 'b1', 'child-snap')
    fs.mkdirSync(sessionDir, { recursive: true })
    fs.writeFileSync(path.join(sessionDir, 'session.v4.jsonl.zstd'), 'z'.repeat(2000))
    var projDir = path.join(env.home, '.dsh', 'storages', 'session_projcache', 'sessions')
    fs.mkdirSync(projDir, { recursive: true })
    fs.writeFileSync(path.join(projDir, 'child-snap.json'), 'w'.repeat(600))
    await env.rpc('create-task', { sessionId: env.sid, id: 'seed', title: 'seed', description: 'x' })
    var agedAt = new Date(Date.now() - 8 * 86400000).toISOString()
    env.patchBoard(function (d) {
      d.tasks = [{ id: 't1', title: 't1', status: 'archived', archivedAt: agedAt, runs: [{ id: 'child-snap', role: 'worker', outcome: 'completed' }] }]
    })
    env.catalogAdd(env.sid, 'child-snap') // 硬回收目录闸：父目录里有这条子边才可回收
    // 官方快照面登记：header 入持久表 + sizeBytes=88888（≠盘上 2000——体积取自快照即证主源生效）
    env.persistedHeaders['child-snap'] = { id: 'child-snap', parentSession: undefined }
    env.persistedSizes['child-snap'] = 88888
    var pv = await env.rpc('cleanup-preview', { sessionId: env.sid })
    assert.equal(pv.ok, true)
    assert.equal(pv.total, 1)
    assert.equal(pv.executable, true)
    assert.equal(pv.totalBytes, 88888 + 600, 'preview 体积=快照 sizeBytes+projcache（目录遍历口径为 2600，不等即证主源）')
    assert.ok(fs.existsSync(sessionDir), 'preview 零副作用不动盘')
    var rep = await env.rpc('cleanup-run', { sessionId: env.sid, confirm: true })
    assert.equal(rep.ok, true)
    assert.equal(rep.deleted, 1)
    assert.equal(rep.reclaimed, 1, '完整回收')
    assert.equal(rep.freedBytes, 88888 + 600, 'run 释放字节同走快照主源')
    assert.ok(!fs.existsSync(sessionDir), 'run 后目录真删')
    var board = env.board()
    assert.ok(Array.isArray(board.cleanupLog) && board.cleanupLog.length === 1, 'cleanupLog 留痕')
  } finally {
    await env.cleanup()
  }
})

// ===== ⑦ buildSessionDirIndex：一次性索引可定位目录（preview 用）=====
test('buildSessionDirIndex：id → 目录路径 索引', function () {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cleanup-idx-'))
  try {
    var sessionsRoot = path.join(tmp, 'sessions')
    var b1 = path.join(sessionsRoot, 'b1')
    var b2 = path.join(sessionsRoot, 'b2')
    fs.mkdirSync(path.join(b1, 'aaa'), { recursive: true })
    fs.mkdirSync(path.join(b2, 'bbb'), { recursive: true })
    fs.writeFileSync(path.join(b1, 'aaa', 'session.jsonl.zstd'), 'x') // 目录里放个文件确保是目录
    fs.writeFileSync(path.join(b2, 'bbb', 'session.jsonl.zstd'), 'y')
    var idx = buildSessionDirIndex(sessionsRoot)
    assert.equal(idx['aaa'], path.join(b1, 'aaa'))
    assert.equal(idx['bbb'], path.join(b2, 'bbb'))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

// ===== ⑧ cleanupRetentionDays：设置项读写（缺省/钳制/get-tasks 透出）+ 客户端文案 =====
test('cleanupRetentionDays：设置项读写 + 缺省/钳制 + 客户端文案', async function () {
  var env = createMockCtx()
  plugin.apply(env.ctx)
  try {
    await env.rpc('create-task', { sessionId: env.sid, id: 'seed', title: 'seed', description: 'x' })
    // 缺省 7
    var g0 = await env.rpc('get-tasks', { sessionId: env.sid })
    assert.equal(g0.cleanupRetentionDays, 7, '缺省 7（get-tasks 透出）')
    // 写入 3 → 透出 3
    await env.rpc('set-board-config', { sessionId: env.sid, key: 'cleanupRetentionDays', value: 3 })
    var g1 = await env.rpc('get-tasks', { sessionId: env.sid })
    assert.equal(g1.cleanupRetentionDays, 3, '写入 3 透出 3')
    // 钳制：999 → 90（上限）；0 → 7（脏值回默认）
    await env.rpc('set-board-config', { sessionId: env.sid, key: 'cleanupRetentionDays', value: 999 })
    assert.equal((await env.rpc('get-tasks', { sessionId: env.sid })).cleanupRetentionDays, 90, '上限钳 90')
    await env.rpc('set-board-config', { sessionId: env.sid, key: 'cleanupRetentionDays', value: 0 })
    assert.equal((await env.rpc('get-tasks', { sessionId: env.sid })).cleanupRetentionDays, 7, '0 回默认 7')
    // 客户端文案（产物 lib/client.js）：设置区「存储清理」小节 + 卡龄口径注释 + 动态天数
    var cli = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
    assert.match(cli, /'归档保留'/)
    assert.match(cli, /cleanupRetentionDays/)
    assert.match(cli, /归档超过 ' \+ \(state\.cleanupRetentionDays \|\| 7\) \+ ' 天/)
  } finally {
    await env.cleanup()
  }
})
