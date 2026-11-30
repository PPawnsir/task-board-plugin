// dsh-agent-board — 结算≠停止根修（task-mv8wuznb）：一次性 run 落定后主动 interrupt 子会话
// 事故实证（ontology 2026-10-15）：卡 02:02 resolved / verdict 已落账，verifier 子会话仍持续写盘
// 空转到 10:16 被主窗口手杀——8 小时空烧。settle 只关账不杀会话，三盖齐修：
//   ① settleRunRecord 末尾补停（settleRun 的 completed/failed/incomplete 与 reapGhostRecs 幽灵回收
//      收尾的唯一汇合点——事故原形「board_verdict 落账 → 卡 resolved → rec 下轮被幽灵回收」即走这里）；
//   ② reconcileRoot 重启后扫「落定卡 + running 无 endedAt 留档 + 子会话仍活」的孤儿一次性 run 补停；
//   ③ board_verdict late 分支（卡已落定后收到 verdict）落账后按 actor（= 调用它的 verifier 子会话）补停。
// 边界（本文件锁定）：hook 点位不在本卡范围；continuable 豁免经 task-mvbeallq 收紧——仅「续跑位真在
// 本 child 手上」（活跃表新 rec 接管同会话 / resumeTarget 仍指向它）才豁免；continuable 但无续跑位的
// 落定（completed / noResume / 卡面留档被更新的 run 取代）同样补停，堵「续跑豁免」留下的残影续跑窗。
// 用例 A/B/C/F 跑在「真实 index.mjs apply(mockCtx)」上（与 integration.test.mjs 同一 harness），
// 用例 E 走 rpc 直调 harness（verify-timing.test.mjs 同款薄桩）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { createMockCtx } from './helpers/mock-ctx.mjs'
import * as plugin from '../index.mjs'
import { createRpc } from '../lib/rpc.mjs'
import { createDispatch } from '../lib/dispatch.mjs'

// ===== 测试工具（与 integration.test.mjs 同形）=====
async function createTask(env, id, extra) {
  var args = { sessionId: env.sid, id: id, title: '补停任务 ' + id, description: '结算≠停止根修用例 ' + id }
  if (extra) { for (var k in extra) args[k] = extra[k] }
  var r = await env.rpc('create-task', args)
  assert.equal(r.ok, true, 'create-task 成功: ' + id)
  return r.task
}
function runsOf(t, role) { return (t.runs || []).filter(function (r) { return r.role === role }) }
function stopsOn(env, childId) { return env.interrupts.filter(function (x) { return x.childId === childId }) }
// Verifier 结论文本：行首锚定 APPROVED（parseVerdict 口径）
var APPROVE_TEXT = 'APPROVED\n\n## 验证概要\n验收脚本独立复跑通过\n\n## 核对项\n- npm test 全绿'

// ===== ① 一次性 run 正常结算（completed，run.result 通道）→ 子会话收到 interrupt 补停 =====
test('① verifier 一次性 run 正常结算 → interrupt 补停恰一枪；既有 dispose/关账不回归；continuable worker completed 落定亦补停（task-mvbeallq 收紧）', async () => {
  var env = createMockCtx()
  try {
    plugin.apply(env.ctx)
    await createTask(env, 'task-ss-a', { pipeline: 'full', acceptance: 'npm test' })
    await env.clock.advance(50)
    await env.waitFor(function () { return env.continuables.length >= 1 }, 'worker continuable spawn 发生')
    var child = env.continuables[0]
    await env.waitFor(function () { var x = env.task('task-ss-a'); return x && x.status === 'in-progress' ? x : null }, '落卡 in-progress')
    // Worker 上报通道完成 → verifying（continuable rec 经 settleReportedRun 收尾——completed 落定
    // 无续跑位，task-mvbeallq 起同样补停，见下方断言）
    var rep = await env.tools.get('board_report').execute({ taskId: 'task-ss-a', kind: 'complete', summary: '实现', changes: '改了 a', selfTest: 'npm test 全绿', diffStat: '' })
    assert.equal(rep.ok, true)
    await env.clock.advance(50)
    var vrun = await env.waitFor(function () { return env.lastRun('verifier:task-ss-a') }, 'verifier 一次性 spawn 发生')
    // Verifier run.result 落定（正常 completed 路径）→ settleRun → dispose + settleVerifier + 补停
    vrun.resolveWith(APPROVE_TEXT)
    // 直等补停记录（结算链尾序：关账/落卡在先，补停在 settleRunRecord 末尾）
    await env.waitFor(function () { return stopsOn(env, vrun.id).length >= 1 }, 'verifier 结算后 interrupt 补停')
    assert.equal(stopsOn(env, vrun.id).length, 1, '恰好补停一枪（dispose 之外的增量，无重复）')
    assert.equal(stopsOn(env, vrun.id)[0].authority.kind, 'ancestor', 'authority 形状与 endContinuable/doTerminate 同款')
    assert.ok(vrun.disposed, '既有 dispose 收尾不变（补停是增量不是替代）')
    // 结算流程不回归：卡 resolved + verifier run 关账 completed
    await env.waitFor(function () { var x = env.task('task-ss-a'); return x && x.status === 'resolved' && runsOf(x, 'verifier')[0] && runsOf(x, 'verifier')[0].outcome === 'completed' ? x : null }, 'resolved 且 verifier run 关账 completed')
    // continuable worker completed 落定 → 无续跑位 → 补停（task-mvbeallq 豁免收紧直证①）：
    // 上报即完成，会话留着只会残影空转（resumeTarget 只认超时/失败结局，completed 永不续跑）。
    await env.waitFor(function () { return stopsOn(env, child.childId).length >= 1 }, 'continuable worker completed 落定补停')
    assert.equal(stopsOn(env, child.childId).length, 1, '恰好一枪（settleReportedRun→settleRunRecord 尾序补停）')
    assert.equal(stopsOn(env, child.childId)[0].authority.kind, 'ancestor', 'authority 形状同款')
  } finally { await env.cleanup() }
})

// ===== rc.5 停泊释放：hold 终止与后续 sweep 共用 Activation 幂等账（task-mx0divu4）=====
test('rc.5 停泊释放：hold terminate 已 dispose 的子会话，后续 sweep 不重复 dispose，且绝不整树 drain', async () => {
  var env = createMockCtx()
  try {
    var activations = []
    var disposeCalls = 0
    var treeDrains = 0
    env.ctx.subagents.startActivation = async function (spec) {
      var act = {
        childId: 'child-rc5-hold-' + (activations.length + 1), messageId: 'mrc5-' + (activations.length + 1), label: spec.label,
        result: new Promise(function () {}),
        dispose: async function () { disposeCalls++ },
      }
      activations.push(act)
      return act
    }
    env.ctx.subagents.drainDescendants = async function () { treeDrains++ }
    plugin.apply(env.ctx)
    await createTask(env, 'task-rc5-hold', { pipeline: 'work' })
    await env.clock.advance(50)
    await env.waitFor(function () { return activations.length >= 1 }, 'startActivation worker spawn')
    var childId = activations[0].childId
    await env.waitFor(function () { var x = env.task('task-rc5-hold'); return x && x.status === 'in-progress' && x.claimedBy === childId ? x : null }, '落卡 in-progress')
    var term = await env.rpc('terminate-agent', { sessionId: env.sid, taskId: 'task-rc5-hold', hold: true })
    assert.equal(term.ok, true)
    assert.equal(disposeCalls, 1, 'hold 终止先精确 dispose 一次')
    //  terminated 留档已是「永不续跑」候选；后续多轮心跳若漏写 parkedDrained，会在这里二次 dispose。
    await env.clock.advance(50)
    await env.clock.advance(50)
    await new Promise(function (r) { setTimeout(r, 100) })
    assert.equal(disposeCalls, 1, 'hold 与 sweep 共享幂等账：不得重复释放')
    assert.equal(treeDrains, 0, '任何停泊释放路径都不得调用 drainDescendants(root)')
  } finally { await env.cleanup() }
})

// ===== ① 一次性 worker（workerContinuable=false 回退开关）失败结算 → interrupt 补停（盖 failed 路径）=====
test('① 一次性 worker（回退开关关）失败结算 → interrupt 补停；失败重排语义不回归', async () => {
  var env = createMockCtx()
  try {
    plugin.apply(env.ctx)
    var cf = await env.rpc('set-board-config', { sessionId: env.sid, key: 'workerContinuable', value: false })
    assert.equal(cf.ok, true, '回退开关落盘')
    await createTask(env, 'task-ss-b', { pipeline: 'work' })
    await env.clock.advance(50)
    var wrun = await env.waitFor(function () { return env.lastRun('worker:task-ss-b') }, '一次性 worker spawn（开关关 → 不动 continuable 面）')
    assert.equal(env.continuables.length, 0, '回退开关下不走 startContinuable')
    await env.waitFor(function () { var x = env.task('task-ss-b'); return x && x.status === 'in-progress' && x.claimedBy === wrun.id ? x : null }, '落卡 in-progress')
    // 失败落定（timeout/error）：补停同样要盖到——失败≠可以留着子会话空转
    wrun.failWith(new Error('boom'))
    await env.waitFor(function () { return stopsOn(env, wrun.id).length >= 1 }, '失败结算也补停（failed 落定路径）')
    var t = await env.waitFor(function () { var x = env.task('task-ss-b'); return x && x.status === 'pending' && x.runs && x.runs[0] && x.runs[0].outcome === 'timeout/error' ? x : null }, '失败回 pending 且关账 timeout/error（不回归）')
    assert.equal(t.retryCount, 1, '失败计数照旧')
    assert.equal(stopsOn(env, wrun.id).length, 1, '恰好一枪')
  } finally { await env.cleanup() }
})

// ===== ① 事故原形：board_verdict 正常分支落 resolved → 活跃 rec 下轮被幽灵回收 → 收尾补停 =====
// 这是 8h 空烧的真实路径：verdict 经工具通道落账即 resolved，但 run.result 永不落定（turn 未结束），
// settleRun 跑不到、dispose 永不触发；rec 在下轮 poolCycle 被 reapGhostRecs 按「卡面失活」摘除——
// 修复前这里只关账不停会话，修复后 settleRunRecord 末尾补一枪 interrupt。
test('① 事故原形：工具通道 verdict 落 resolved 后，幽灵回收收尾时 interrupt 补停该 verifier', async () => {
  var env = createMockCtx()
  try {
    plugin.apply(env.ctx)
    await createTask(env, 'task-ss-c', { pipeline: 'full', acceptance: 'npm test' })
    await env.clock.advance(50)
    await env.waitFor(function () { return env.continuables.length >= 1 }, 'worker spawn')
    await env.waitFor(function () { var x = env.task('task-ss-c'); return x && x.status === 'in-progress' ? x : null }, '落卡 in-progress')
    var rep = await env.tools.get('board_report').execute({ taskId: 'task-ss-c', kind: 'complete', summary: '实现', changes: '改了 c', selfTest: 'ok', diffStat: '' })
    assert.equal(rep.ok, true)
    await env.clock.advance(50)
    var vrun = await env.waitFor(function () { return env.lastRun('verifier:task-ss-c') }, 'verifier spawn')
    // 工具通道正常分支（卡 verifying → resolved）。注意：本例永不 resolveWith——run.result 不落定，
    // 正是事故原形「空转中的 verifier 先交了 verdict」。
    var vd = await env.tools.get('board_verdict').execute({ taskId: 'task-ss-c', verdict: 'approved', summary: '复跑通过', checks: '## 核对项\n- ok' })
    assert.equal(vd.ok, true)
    await env.waitFor(function () { var x = env.task('task-ss-c'); return x && x.status === 'resolved' ? x : null }, 'verdict 落 resolved')
    assert.equal(stopsOn(env, vrun.id).length, 0, '正常分支 verdict 落账瞬间不补停（③只管 late 分支；此处证明补停来自幽灵回收收尾）')
    await env.clock.advance(50) // 下一轮 poolCycle：卡 resolved ≠ verifying → rec 失活被 reap → settleRunRecord 收尾
    await env.waitFor(function () { return stopsOn(env, vrun.id).length >= 1 }, '幽灵回收收尾时 interrupt 补停（事故原形路径）')
    await env.waitFor(function () { var x = env.task('task-ss-c'); return x && runsOf(x, 'verifier')[0] && runsOf(x, 'verifier')[0].outcome === 'completed' ? x : null }, 'verifier run 由幽灵回收关账 completed')
    assert.equal(stopsOn(env, vrun.id).length, 1, '恰好一枪')
  } finally { await env.cleanup() }
})

// ===== ② reconcile 孤儿补停（重启场景）：落定卡 + running 留档 + 子会话仍活 → interrupt =====
// 重启把内存 rec 清零后，① 的补停再也打不到这些会话；reconcile 顺手按 listChildren 目录补枪。
// 豁免边界同卡锁定：continuable worker 留档不打（留存续跑语义）；已死会话（不在目录）不打（杀无可杀）。
test('② reconcile 孤儿补停：活着的孤儿 verifier/一次性 worker 被 interrupt；continuable 与死会话豁免', async () => {
  var env = createMockCtx()
  try {
    plugin.apply(env.ctx)
    await createTask(env, 'task-ss-d1', { pipeline: 'work' }) // 只为建出看板文件（不 advance，不触发派发）
    // 直接改板构造重启后现场：落定卡上挂 running 无 endedAt 的留档（内存 rec 早已随重启清零）
    env.patchBoard(function (d) {
      var t1 = d.tasks.find(function (x) { return x.id === 'task-ss-d1' })
      t1.status = 'resolved'; t1.resolvedAt = new Date().toISOString()
      t1.runs = [
        { role: 'verifier', id: 'child-orphan-v', at: '2026-01-01T00:00:00Z', outcome: 'running' },
        { role: 'worker', id: 'child-orphan-cont', at: '2026-01-01T00:00:00Z', outcome: 'running', continuable: true },
        { role: 'worker', id: 'child-orphan-w', at: '2026-01-01T00:00:00Z', outcome: 'running' },
      ]
      var t2 = JSON.parse(JSON.stringify(t1))
      t2.id = 'task-ss-d2'; t2.title = '补停任务 task-ss-d2'
      t2.runs = [{ role: 'verifier', id: 'child-orphan-dead', at: '2026-01-01T00:00:00Z', outcome: 'running' }]
      d.tasks.push(t2)
    })
    // 宿主目录：v / cont / w 仍活；dead 已死（不在列）
    env.children.push({ id: 'child-orphan-v' }, { id: 'child-orphan-cont' }, { id: 'child-orphan-w' })
    await env.clock.tick() // 手动触发一次心跳 → poolCycle → 首轮 reconcile（本 host 生命周期只做一次）
    await env.waitFor(function () {
      return stopsOn(env, 'child-orphan-v').length >= 1 && stopsOn(env, 'child-orphan-w').length >= 1
    }, '活着的孤儿 verifier 与一次性 worker 均被补停')
    assert.equal(stopsOn(env, 'child-orphan-cont').length, 0, 'continuable worker 留档豁免（留存续跑语义）')
    assert.equal(stopsOn(env, 'child-orphan-dead').length, 0, '已死会话不补枪（杀无可杀，留档归 sweepZombieRuns 关账）')
    assert.equal(env.interrupts[0].authority.kind, 'ancestor', 'authority 形状同款')
    // 等链尾再 cleanup：同轮 sweepZombieRuns 会把这些僵尸留档关账（stale-closed）落盘——不等它
    // 会撞上 cleanup 删目录的在飞写盘（ENOENT 噪音，harness 纪律见 headless-smoke 同名注记）。
    await env.waitFor(function () {
      var x = env.task('task-ss-d1'); var y = env.task('task-ss-d2')
      return x && y && x.runs.every(function (r) { return r.outcome === 'stale-closed' }) && y.runs.every(function (r) { return r.outcome === 'stale-closed' }) ? true : null
    }, '同轮僵尸留档关账落盘')
  } finally { await env.cleanup() }
})

// ===== ③ board_verdict late 分支补停：卡已落定后收到 verdict → 按 actor 补停该 verifier =====
// 实证：verifier 迟到交付 verdict 落账后又空转 8h——此时它的 rec 早已被幽灵回收，① 打不到，
// 只有 late 分支能按 actor（能调工具即证明还活着）补停。
var LATE_SID = 'session-mock-late-00000000-0001'
function mkLateTask(over) { return Object.assign({ id: 'lt1', title: 'T', description: '', status: 'pending', priority: 'medium', tags: [], parentId: null, assignMode: 'auto', assignee: null, context: { instructions: '' }, acceptance: '', dependsOn: [], pipeline: 'full', claimedBy: null, claimedAt: null, createdAt: '2026-01-01T00:00:00Z', resolvedAt: null, history: [], messages: [] }, over || {}) }
function mkLateBoard(tasks) { return { version: 11, ownerSession: LATE_SID, boardMode: 'auto', verifyUserGuide: true, tasks: tasks || [] } }
// 薄桩 harness（verify-timing.test.mjs 同款）：直捕 tools 表；subagents.interrupt / rootForSession 可剧本化
function mkLateHarness(board, opts) {
  opts = opts || {}
  var state = { handlers: {}, teamModeCache: {}, feedbackCache: {}, epicSplitCache: {}, poolHealth: {} }
  var tools = {}
  var interrupts = []
  var parent = { id: LATE_SID }
  var ctx = {
    tools: { register: function (t) { tools[t.name] = t } },
    effect: function () {},
    webServer: { register: function () { return function () {} } },
  }
  if (!opts.noSubagents) ctx.subagents = { interrupt: function (id, auth) { interrupts.push({ id: id, auth: auth }) } }
  createRpc(ctx, state, {
    getActorId: function () { return opts.actor || 'verifier-child-99' },
    resolveRoot: function () { return LATE_SID },
    toolSessionId: function () { return LATE_SID }, rpcSessionId: function () { return LATE_SID },
    rootForSession: function () { return opts.noRoot ? null : parent },
    deriveWorkMode: function () { return 'solo' },
    runsFor: function () { return {} },
    rt: async function () { return board }, mutateLocked: function (sid, fn) { return fn(board) },
    maybeNotify: function () {}, notifyTaskDone: function () {},
    spawnOneShot: function () {}, accumulateRunUsage: function () {}, readContextPack: async function () { return null },
    pushSysNote: function () {}, sessionCwd: function () { return '' },
    hasActiveRun: function () { return false }, notifyLateReject: function () {},
  })
  return { tools: tools, interrupts: interrupts }
}

test('③ 迟到 verdict 落账后 interrupt 该 verifier 子会话（actor = 调用者）', async () => {
  var board = mkLateBoard([mkLateTask({ id: 'lt1', status: 'resolved', verifiedAt: '2026-01-01T00:01:00Z' })])
  var h = mkLateHarness(board)
  var r = await h.tools['board_verdict'].execute({ taskId: 'lt1', verdict: 'approved', summary: '迟到复跑通过', checks: '## 核对项\n- ok' })
  assert.equal(r.ok, true); assert.equal(r.late, true)
  assert.equal(h.interrupts.length, 1, 'late 落账后补停一枪')
  assert.equal(h.interrupts[0].id, 'verifier-child-99', '补停目标 = 调用者（迟到 verifier 子会话）')
  assert.equal(h.interrupts[0].auth.kind, 'ancestor', 'authority 形状同款')
  assert.equal(h.interrupts[0].auth.agent.id, LATE_SID, '以本板 root 授权')
  assert.ok(board.tasks[0].lateVerdict, '迟到落账本体不回归（lateVerdict 照常落卡）')
  assert.equal(board.tasks[0].status, 'resolved', '卡状态不被改写')
})

test('③ 守卫：主窗口手调（actor=root）/ unknown / 无 interrupt 能力 / 无活 root → 不补停也不炸', async () => {
  // 主窗口手工补录迟到结论：actor=root sid，绝不能打断自己
  var b1 = mkLateBoard([mkLateTask({ id: 'g1', status: 'resolved', verifiedAt: 'x' })])
  var h1 = mkLateHarness(b1, { actor: LATE_SID })
  var r1 = await h1.tools['board_verdict'].execute({ taskId: 'g1', verdict: 'approved', summary: 's' })
  assert.equal(r1.ok, true); assert.equal(r1.late, true)
  assert.equal(h1.interrupts.length, 0, 'actor=root 不补停（防误伤主窗口）')
  // 无调用栈（actor=unknown）：目标不可知，跳过
  var b2 = mkLateBoard([mkLateTask({ id: 'g2', status: 'resolved', verifiedAt: 'x' })])
  var h2 = mkLateHarness(b2, { actor: 'unknown' })
  var r2 = await h2.tools['board_verdict'].execute({ taskId: 'g2', verdict: 'approved', summary: 's' })
  assert.equal(r2.ok, true); assert.equal(r2.late, true)
  assert.equal(h2.interrupts.length, 0, 'actor=unknown 不补停')
  // 宿主无 interrupt 能力（老宿主）：静默跳过，late 落账不受影响
  var b3 = mkLateBoard([mkLateTask({ id: 'g3', status: 'resolved', verifiedAt: 'x' })])
  var h3 = mkLateHarness(b3, { noSubagents: true })
  var r3 = await h3.tools['board_verdict'].execute({ taskId: 'g3', verdict: 'rejected', summary: 's', checks: 'c' })
  assert.equal(r3.ok, true); assert.equal(r3.late, true); assert.equal(r3.lateRejected, true)
  // 无活 root 可授权（root 已死/重建窗口）：跳过
  var b4 = mkLateBoard([mkLateTask({ id: 'g4', status: 'resolved', verifiedAt: 'x' })])
  var h4 = mkLateHarness(b4, { noRoot: true })
  var r4 = await h4.tools['board_verdict'].execute({ taskId: 'g4', verdict: 'approved', summary: 's' })
  assert.equal(r4.ok, true); assert.equal(r4.late, true)
  assert.equal(h4.interrupts.length, 0, '无活 root 不补停')
})

// ===== 边界：continuable worker 失败结算零新增 interrupt（豁免直证，task-mvbeallq 收紧后不回归）=====
// 失败落定（incomplete）→ resumeTarget 指向本 child = 续跑位在手 → 豁免成立：结算收尾只有
// endContinuable 那一枪（打断 turn、留存会话）；settleRunRecord 末尾的补停对它必须原样放行——
// 否则续跑语义（sendMessage 冷复活）被杀掉。
test('边界：continuable worker 失败结算仅 endContinuable 一枪（settleRunRecord 补停豁免）', async () => {
  var env = createMockCtx()
  try {
    plugin.apply(env.ctx)
    await createTask(env, 'task-ss-f', { pipeline: 'work' })
    await env.clock.advance(50)
    await env.waitFor(function () { return env.continuables.length >= 1 }, 'continuable spawn 发生')
    var child = env.continuables[0]
    await env.waitFor(function () { var x = env.task('task-ss-f'); return x && x.status === 'in-progress' ? x : null }, '落卡 in-progress')
    // 事件通道失败结算（空文本）：settleContinuable → settleRun → endContinuable（一枪）→ settleRunRecord（豁免）
    env.emitStatus(child.childId, 'running')
    env.emitStatus(child.childId, 'idle')
    await env.waitFor(function () { var x = env.task('task-ss-f'); return x && x.status === 'pending' && x.runs && x.runs[0] && x.runs[0].outcome === 'incomplete' ? x : null }, '失败重排 pending 且关账 incomplete')
    await env.waitFor(function () { return stopsOn(env, child.childId).length >= 1 }, 'endContinuable 的留存 interrupt 到达')
    await new Promise(function (r) { setTimeout(r, 50) }) // 给结算链尾留收敛窗口（补停若有漏网必在此时露头）
    assert.equal(stopsOn(env, child.childId).length, 1, '仍只有 endContinuable 一枪：settleRunRecord 的补停对 continuable 原样放行')
  } finally { await env.cleanup() }
})

// ===== ① 收紧（task-mvbeallq）：continuable 旧 run 被重派取代（残影形状）→ 幽灵回收收尾补停旧子会话 =====
// ontology 残影事故形状：池故障后旧 run 已死，主窗口重派的新 Worker 占了认领位与最新留档；旧
// continuable 子会话若借「continuable 即跳」豁免续跑 = 残影与新 Worker 同批文件互踩。收紧后：
// resumeTarget 看最新留档（新 run 仍 running）→ 旧 child 无续跑位 → 幽灵回收收尾补停；
// 新 Worker 的留档/认领位/卡面状态一律不动。
test('① 收紧：continuable 旧 run 被重派取代（残影形状）→ 幽灵回收收尾补停旧子会话', async () => {
  var env = createMockCtx()
  try {
    plugin.apply(env.ctx)
    await createTask(env, 'task-ss-g', { pipeline: 'work' })
    await env.clock.advance(50)
    await env.waitFor(function () { return env.continuables.length >= 1 }, 'continuable spawn 发生')
    var child = env.continuables[0]
    await env.waitFor(function () { var x = env.task('task-ss-g'); return x && x.status === 'in-progress' && x.claimedBy === child.childId ? x : null }, '落卡 in-progress（旧 Worker 认领）')
    // 模拟主窗口重派：认领位易主 + 卡面追加一条更新的 worker 留档（新 run 仍 running）
    env.patchBoard(function (d) {
      var t = d.tasks.find(function (x) { return x.id === 'task-ss-g' })
      t.claimedBy = 'child-new-worker'
      t.runs.push({ role: 'worker', id: 'child-new-worker', at: new Date().toISOString(), outcome: 'running' })
    })
    await env.clock.advance(50) // 下一轮 poolCycle：旧 rec 认领位不符 → 幽灵回收 → settleRunRecord 收尾补停
    await env.waitFor(function () { return stopsOn(env, child.childId).length >= 1 }, '旧子会话残影被补停')
    assert.equal(stopsOn(env, child.childId).length, 1, '恰好一枪（回收路径无 endContinuable，唯补停）')
    assert.equal(stopsOn(env, child.childId)[0].authority.kind, 'ancestor', 'authority 形状同款')
    assert.equal(stopsOn(env, 'child-new-worker').length, 0, '补停目标只打旧残影，不误伤新 Worker')
    var t = await env.waitFor(function () { var x = env.task('task-ss-g'); return x && x.runs && x.runs[0] && x.runs[0].outcome === 'incomplete' ? x : null }, '旧留档关账 incomplete')
    assert.equal(t.status, 'in-progress', '卡面状态不被收尾改动（新 Worker 照常干活）')
    assert.equal(t.claimedBy, 'child-new-worker', '新 Worker 认领位不动')
    assert.equal(t.runs[t.runs.length - 1].outcome, 'running', '新 run 留档不被误关')
  } finally { await env.cleanup() }
})

// ===== 续跑健康闸 / 死会话哨兵（task-mvowb2hc 洞②③④）=====
// 原形（task-mvoutja4 实证）：glm-5.3-flash 提供商故障三连洞——洞②续跑不过健康闸（continuable 续跑
// 直接 sendMessage 旧会话，不重新过取模链，病模型照样续跑 38 分钟零产出）；洞③死会话续跑成僵尸
// running（续跑留档挂 running 但会话早已拆除，零结算通道可达，挂到人工终止）。修：tryResumeWorker
// 续跑前查目标会话模型健康（badModels 熔断 + modelCooldown 冷却，healthyModel 双闸），病模型 → 放弃
// 续跑改 fresh spawn 走健康取模链（resume-fallback 消息留痕）；sendMessage 返回后挂死会话哨兵（短延时
// 查活跃目录 listChildren），会话不在且从未观测到 running → 立即失败结算重派，不留 running 假相。
// 健康模型续跑行为逐字不变（洞④回归）。薄桩 harness：与 core.test.mjs mkContinuableDispatch 同形
// （真跑 poolCycle），另加 state 注入（种病模型）、记录式 timer（哨兵手动 fire）、listChildren 可剧本化。
var GATE_SID = 'session-test-gate-0000-0000-000000000000'
function mkGateTask(over) {
  return Object.assign({ id: 'g1', title: '续跑闸卡', description: '', status: 'pending', priority: 'medium', tags: [], parentId: null, assignMode: 'auto', assignee: null, context: { instructions: '' }, acceptance: '', dependsOn: [], pipeline: 'full', claimedBy: null, claimedAt: null, createdAt: '2026-01-01T00:00:00Z', history: [], messages: [] }, over || {})
}
function mkGateBoard(tasks) { return { version: 12, ownerSession: GATE_SID, boardMode: 'auto', tasks: tasks || [] } }
function mkGateDispatch(board, ctxOver, stateOver, depsOver) {
  var listeners = []
  var timerCalls = []
  var notes = []
  var runs = {}
  var activeRuns = {}
  activeRuns[GATE_SID] = runs
  var state = Object.assign({ knownSessions: {}, dispatchedEver: {}, badModels: {}, teamModeCache: {} }, stateOver || {})
  state.activeRuns = activeRuns
  var base = {
    fs: {}, get: function () { return null },
    // 记录式 timer：timeout(cb, ms) 捕获回调与延迟，测试手动 fire（死亡哨兵 5s / 软臂 30min 都经这里）；
    // interval（15s 心跳）只登记不触发——本套用例手动跑 poolCycle，心跳不入 timerCalls 免污染哨兵过滤
    timer: {
      timeout: function (a, b) {
        if (typeof a === 'function') { var h = { cb: a, ms: b, cancelled: false }; timerCalls.push(h); return function () { h.cancelled = true } }
        return new Promise(function () {})
      },
      interval: function () { return function () {} },
    },
    effect: function (f) { var d = f(); return function () {} }, // 真实 effect 立即执行回调——事件订阅当场建立
    on: function (name, fn) { listeners.push({ name: name, fn: fn }); return function () {} },
    subagents: {
      list: function () { return ['mock'] },
      getProvider: function () { return { inheritsParentContext: false } },
      start: async function () { return { id: 'run-x', result: new Promise(function () {}), dispose: async function () {} } },
      startContinuable: async function () { return { childId: 'child-new', messageId: 'm1' } },
    },
  }
  var dispatch = createDispatch(
    Object.assign(base, ctxOver || {}),
    state,
    Object.assign({
      rt: async function () { return board }, wt: async function () {}, mutateLocked: async function (sid, fn) { return fn(board) }, kickCycle: function () {},
      rootForSession: function () { return { id: GATE_SID } },
      withTimeout: function (p) { return p }, runsFor: function () { return runs }, feedbackOn: function () { return true },
      pushSysNote: function (s, text, taskId) { notes.push({ sid: s, text: text, taskId: taskId }) },
      maybeNotify: function () {}, notifyTaskDone: function () {},
    }, depsOver || {}))
  return { dispatch: dispatch, state: state, runs: runs, listeners: listeners, timerCalls: timerCalls, notes: notes, board: board }
}
var flushGate = async function () { for (var i = 0; i < 8; i++) await new Promise(function (r) { setImmediate(r) }) }
// 死会话哨兵的短延时臂（软臂 30min 被排除在窗口外；本桩无 llm 不挂探测臂）
function gateWatchArms(h) { return h.timerCalls.filter(function (c) { return c.ms > 0 && c.ms <= 60000 && !c.cancelled }) }
// 续跑目标行（原形留档形状：continuable + timeout/error + model 随留档）
function gateResumeRow(model) { return { role: 'worker', id: 'child-old', at: '2026-01-01T00:00:00.000Z', model: model, outcome: 'timeout/error', hardMin: 120, continuable: true } }

test('续跑健康闸①（task-mvowb2hc 洞②）：原模型已熔断 → 零续跑投递，改 fresh spawn 走健康取模链（fallback 命中+留痕）', async () => {
  var t = mkGateTask({ runs: [gateResumeRow('prov/glm-5.3-flash')] })
  var board = mkGateBoard([t])
  board.workerModel = 'prov/glm-5.3-flash'
  board.fallbackModels = ['prov/alt-model']
  var badModels = {}
  badModels[GATE_SID + '|prov/glm-5.3-flash'] = true
  var sent = []
  var h = mkGateDispatch(board, {
    subagents: {
      list: function () { return ['mock'] },
      getProvider: function () { return { inheritsParentContext: false } },
      start: async function () { throw new Error('不该走一次性路径') },
      startContinuable: async function () { return { childId: 'child-new', messageId: 'm1' } },
      sendMessage: async function (p, cid, content, opts) { sent.push({ cid: cid, text: content[0].text }); return 'm2' },
    },
  }, { badModels: badModels })
  var origErr = console.error; console.error = function () {} // 压掉链跳过日志
  try {
    await h.dispatch.poolCycle(GATE_SID)
    await flushGate()
    assert.deepEqual(sent, [], '病模型零续跑投递（健康闸拦截，不再空烧病模型）')
    var note = (t.messages || []).find(function (m) { return m.kind === 'resume-fallback' })
    assert.ok(note, '续跑放弃留痕（resume-fallback 消息）')
    assert.match(note.text, /续跑放弃/)
    assert.match(note.text, /prov\/glm-5\.3-flash/)
    assert.equal(t.claimedBy, 'child-new', '回退 fresh spawn 落卡（新 Worker）')
    var last = t.runs[t.runs.length - 1]
    assert.equal(last.model, 'prov/alt-model', 'fresh spawn 走健康取模链：备用链命中首个健康者')
    assert.equal(last.modelSource, 'fallback', 'modelSource=fallback 留档')
  } finally { console.error = origErr }
})

test('续跑健康闸②（task-mvowb2hc 洞②）：原模型冷却中 → 同样放弃续跑改 fresh spawn（healthyModel 双闸覆盖冷却）', async () => {
  var t = mkGateTask({ runs: [gateResumeRow('prov/glm-5.3-flash')] })
  var board = mkGateBoard([t])
  board.workerModel = 'prov/glm-5.3-flash'
  var sent = []
  var cooldown = {}
  cooldown['prov/glm-5.3-flash'] = Date.now() + 60000
  var h = mkGateDispatch(board, {
    subagents: {
      list: function () { return ['mock'] },
      getProvider: function () { return { inheritsParentContext: false } },
      start: async function () { throw new Error('不该走一次性路径') },
      startContinuable: async function () { return { childId: 'child-new', messageId: 'm1' } },
      sendMessage: async function (p, cid, content, opts) { sent.push({ cid: cid, text: content[0].text }); return 'm2' },
    },
  }, { modelCooldown: cooldown })
  var origErr = console.error; console.error = function () {}
  try {
    await h.dispatch.poolCycle(GATE_SID)
    await flushGate()
    assert.deepEqual(sent, [], '冷却中模型零续跑投递')
    var note = (t.messages || []).find(function (m) { return m.kind === 'resume-fallback' })
    assert.ok(note && /续跑放弃/.test(note.text), '续跑放弃留痕')
    assert.equal(t.claimedBy, 'child-new', '回退 fresh spawn（父模型兜底——冷却面不回试同档高位）')
  } finally { console.error = origErr }
})

test('续跑健康闸③（task-mvowb2hc 洞④回归）：健康模型续跑逐字不变——sendMessage 照发、rec 落闸、续跑行 model 补齐归因', async () => {
  var t = mkGateTask({ runs: [gateResumeRow('prov/glm-5.3-flash')] })
  var board = mkGateBoard([t])
  board.workerModel = 'prov/glm-5.3-flash'
  var sent = []
  var h = mkGateDispatch(board, {
    subagents: {
      list: function () { return ['mock'] },
      getProvider: function () { return { inheritsParentContext: false } },
      start: async function () { throw new Error('健康模型续跑命中时不该走一次性路径') },
      startContinuable: async function () { throw new Error('续跑命中时不该 fresh spawn') },
      sendMessage: async function (p, cid, content, opts) { sent.push({ cid: cid, text: content[0].text, options: opts }); return 'm2' },
    },
  })
  await h.dispatch.poolCycle(GATE_SID)
  await flushGate()
  assert.equal(sent.length, 1, '健康模型照常续跑（零回归）')
  assert.equal(sent[0].cid, 'child-old', '冷复活目标是原子会话')
  assert.ok(sent[0].options && sent[0].options.signal, 'sendMessage 选项形态 { signal } 不变')
  var rec = h.runs['g1']
  assert.equal(rec.model, 'prov/glm-5.3-flash', '续跑 rec.model 补齐归因（原形恒空）')
  assert.equal(rec.resumed, true)
  assert.equal(rec.settled, false)
  assert.equal(t.runs[1].resume, true, '续跑留档照旧')
  assert.equal(t.runs[1].model, 'prov/glm-5.3-flash', '续跑行 model 落档（审计补齐）')
  assert.equal(t.claimedBy, 'child-old', '认领位回原子会话')
})

test('续跑健康闸④（task-mvd3li6 连败软闸）：原模型 recentRuns ≥2 全败 → 放弃续跑改 fresh spawn（取模链软闸跳过病模型取次选）', async () => {
  // 病模型在档位槽首位（真实形态：glm-5.2 在 laneModels.light.worker）——续跑闸拦截后 fresh spawn
  // 经取模链软闸跳过病模型，槽内次选接手（完整修复链路：闸拦截 + 链跳过两级都在）
  var t = mkGateTask({ size: 'light', runs: [gateResumeRow('prov/glm-5.3-flash')] })
  var board = mkGateBoard([t])
  board.laneModels = { light: { worker: ['prov/glm-5.3-flash', 'prov/alt-model'], verifier: [] }, standard: { worker: [], verifier: [] }, heavy: { worker: [], verifier: [] } }
  var sent = []
  var h = mkGateDispatch(board, {
    subagents: {
      list: function () { return ['mock'] },
      getProvider: function () { return { inheritsParentContext: false } },
      start: async function () { throw new Error('不该走一次性路径') },
      startContinuable: async function () { return { childId: 'child-new', messageId: 'm1' } },
      sendMessage: async function (p, cid, content, opts) { sent.push({ cid: cid, text: content[0].text }); return 'm2' },
    },
  })
  // 病模型种法：聚合表 recentRuns ≥2 全败（settleRunRecord 每次结算喂给的形态，直种等效）
  h.state.modelHealth[GATE_SID] = { 'prov/glm-5.3-flash': { state: 'unknown', observed: 'unknown', lastSeen: null, lastProbe: null, note: '测试种入', observedNote: '测试种入', recentRuns: [{ ok: false, at: '2026-01-01T00:00:00.000Z', latencyMs: null }, { ok: false, at: '2026-01-01T00:01:00.000Z', latencyMs: null }] } }
  var origErr = console.error; console.error = function () {}
  try {
    await h.dispatch.poolCycle(GATE_SID)
    await flushGate()
    assert.deepEqual(sent, [], '连败软闸拦截：零续跑投递（不再空烧病模型）')
    var note = (t.messages || []).find(function (m) { return m.kind === 'resume-fallback' })
    assert.ok(note && /续跑放弃/.test(note.text), '续跑放弃留痕（resume-fallback 消息）')
    assert.match(note.text, /prov\/glm-5\.3-flash/)
    assert.equal(t.claimedBy, 'child-new', '回退 fresh spawn 落卡（新 Worker）')
    var last = t.runs[t.runs.length - 1]
    assert.equal(last.model, 'prov/alt-model', 'fresh spawn 走健康取模链：槽内软闸跳过病模型，次选接手')
    assert.equal(last.modelSource, 'lane', 'modelSource=lane 留档')
    assert.equal(Object.keys(h.state.badModels).length, 0, '软熔断不落 badModels 黑名单（与硬熔断语义分治）')
  } finally { console.error = origErr }
})

test('死会话哨兵（task-mvowb2hc 洞③）：sendMessage 返回但会话不在活跃目录 → 立即失败重派不留 running 假相', async () => {
  var t = mkGateTask({ runs: [gateResumeRow('prov/glm-5.3-flash')] })
  var board = mkGateBoard([t])
  board.workerModel = 'prov/glm-5.3-flash'
  var kids = [] // 会话不在活跃目录（死会话原形：宿主拆除后冷复活承诺落空）
  var h = mkGateDispatch(board, {
    subagents: {
      list: function () { return ['mock'] },
      getProvider: function () { return { inheritsParentContext: false } },
      start: async function () { throw new Error('续跑命中时不该走一次性路径') },
      startContinuable: async function () { throw new Error('续跑命中时不该 fresh spawn') },
      sendMessage: async function (p, cid, content, opts) { return 'm2' },
      listChildren: async function () { return kids },
    },
  })
  await h.dispatch.poolCycle(GATE_SID)
  await flushGate()
  assert.equal(h.runs['g1'] && h.runs['g1'].resumed, true, '续跑先正常落闸（哨兵随后接管）')
  assert.equal(t.runs.length, 2, '首派 + 续跑各一条')
  assert.equal(t.runs[1].outcome, 'running', '续跑留档先挂 running（哨兵未触发前）')
  assert.ok(gateWatchArms(h).length >= 1, '死亡哨兵短延时臂在位')
  // 触发哨兵：会话不在活跃目录 → 立即失败结算重派（不留 running 假相）
  gateWatchArms(h).forEach(function (c) { c.cb() })
  await flushGate()
  assert.equal(t.status, 'pending', '立即失败重排（原形挂到人工终止，现立即收口）')
  assert.equal(t.retryCount, 1, '失败计数照旧')
  assert.equal(t.runs[1].outcome, 'timeout/error', '续跑留档立即关账（非 running 假相）')
  assert.equal(h.runs['g1'], undefined, '活跃 rec 摘除')
})

test('死会话哨兵·退位（task-mvowb2hc 洞③）：会话在活跃目录 / 已观测到 running → 不误杀（健康续跑零变化）', async () => {
  // Case A：listChildren 命中 child-old（会话真活）→ 哨兵触发但不结算
  var t = mkGateTask({ runs: [gateResumeRow('prov/glm-5.3-flash')] })
  var board = mkGateBoard([t])
  board.workerModel = 'prov/glm-5.3-flash'
  var h = mkGateDispatch(board, {
    subagents: {
      list: function () { return ['mock'] },
      getProvider: function () { return { inheritsParentContext: false } },
      start: async function () { throw new Error('不该走一次性路径') },
      startContinuable: async function () { throw new Error('续跑命中时不该 fresh spawn') },
      sendMessage: async function (p, cid, content, opts) { return 'm2' },
      listChildren: async function () { return [{ id: 'child-old' }] },
    },
  })
  await h.dispatch.poolCycle(GATE_SID)
  await flushGate()
  gateWatchArms(h).forEach(function (c) { c.cb() })
  await flushGate()
  assert.equal(t.status, 'in-progress', '会话在活跃目录：哨兵退位不误杀')
  assert.equal(t.retryCount, undefined, '零失败计数')
  assert.equal(t.runs[1].outcome, 'running', '续跑留档不被误关')
  assert.ok(h.runs['g1'], '活跃 rec 保留（结算归事件/超时通道）')
  // Case B：会话不在目录但已观测到 running 事件（rec.ran=true，会话曾真跑）→ 哨兵退位
  var t2 = mkGateTask({ id: 'g2', runs: [gateResumeRow('prov/glm-5.3-flash')] })
  var board2 = mkGateBoard([t2])
  board2.workerModel = 'prov/glm-5.3-flash'
  var h2 = mkGateDispatch(board2, {
    subagents: {
      list: function () { return ['mock'] },
      getProvider: function () { return { inheritsParentContext: false } },
      start: async function () { throw new Error('不该走一次性路径') },
      startContinuable: async function () { throw new Error('续跑命中时不该 fresh spawn') },
      sendMessage: async function (p, cid, content, opts) { return 'm2' },
      listChildren: async function () { return [] },
    },
  })
  await h2.dispatch.poolCycle(GATE_SID)
  await flushGate()
  h2.listeners[0].fn({ agent: { session: { id: 'child-old' } }, status: 'running' }) // 会话曾真跑起来
  assert.equal(h2.runs['g2'].ran, true)
  gateWatchArms(h2).forEach(function (c) { c.cb() })
  await flushGate()
  assert.equal(t2.status, 'in-progress', '已观测到 running：哨兵退位不误杀')
  assert.ok(h2.runs['g2'], '活跃 rec 保留（结算归事件/超时通道）')
  assert.equal(t2.runs[1].outcome, 'running', '续跑留档不被误关')
})

// ===== 死会话哨兵 rc.5 路径（task-mwzzub2w，子会话目录契约迁移）=====
// 宿主 rc.5：subagents 无 listChildren → 哨兵目录源切 agents.list()+parentSession/origin 过滤。
// 按存活/缺席两分支验收新路径：直接子代理在列（主 fork/孙代理不算）→ 退位不误杀；不在列 → 立即失败重派。
test('死会话哨兵 rc.5 路径（task-mwzzub2w）：无 listChildren 时查 agents.list 直接子代理——在列退位 / 缺席立即结算', async () => {
  // rc.5 形态 subagents（无 listChildren）+ agents.list 剧本
  var rc5Sub = function () {
    return {
      list: function () { return ['mock'] },
      getProvider: function () { return { inheritsParentContext: false } },
      start: async function () { throw new Error('不该走一次性路径') },
      startContinuable: async function () { throw new Error('续跑命中时不该 fresh spawn') },
      sendMessage: async function (p, cid, content, opts) { return 'm2' },
    }
  }
  // Case A：agents.list 含 child-old（parentSession=GATE_SID + origin=subagent）→ 哨兵触发但退位
  // （干扰项：主 fork/seed（depth=0）与孙代理（parent 指向 child-old）都不算本会话子会话）
  var t = mkGateTask({ runs: [gateResumeRow('prov/glm-5.3-flash')] })
  var board = mkGateBoard([t])
  board.workerModel = 'prov/glm-5.3-flash'
  var h = mkGateDispatch(board, {
    agents: {
      list: function () { return [
        { id: 'child-old', session: { header: { id: 'child-old', parentSession: GATE_SID, origin: 'subagent', delegationDepth: 1 } } },
        { id: 'child-fork', session: { header: { id: 'child-fork', parentSession: GATE_SID, delegationDepth: 0, isSeeded: true } } },
        { id: 'child-grand', session: { header: { id: 'child-grand', parentSession: 'child-old', origin: 'subagent', delegationDepth: 2 } } },
      ] },
    },
    subagents: rc5Sub(),
  })
  await h.dispatch.poolCycle(GATE_SID)
  await flushGate()
  assert.ok(gateWatchArms(h).length >= 1, 'rc.5 目录源（agents.list）在位 → 哨兵照挂')
  gateWatchArms(h).forEach(function (c) { c.cb() })
  await flushGate()
  assert.equal(t.status, 'in-progress', '直接子代理在 agents.list 目录：哨兵退位不误杀')
  assert.ok(h.runs['g1'], '活跃 rec 保留（结算归事件/超时通道）')
  assert.equal(t.runs[1].outcome, 'running', '续跑留档不被误关')
  // Case B：agents.list 不含 child-old（会话已拆）→ 立即失败结算重派（不留 running 假相）
  var t2 = mkGateTask({ id: 'g2', runs: [gateResumeRow('prov/glm-5.3-flash')] })
  var board2 = mkGateBoard([t2])
  board2.workerModel = 'prov/glm-5.3-flash'
  var h2 = mkGateDispatch(board2, {
    agents: { list: function () { return [{ id: 'child-fork', session: { header: { id: 'child-fork', parentSession: GATE_SID, delegationDepth: 0, isSeeded: true } } }] } }, // 只有 fork 残影：不算子会话
    subagents: rc5Sub(),
  })
  await h2.dispatch.poolCycle(GATE_SID)
  await flushGate()
  assert.equal(h2.runs['g2'] && h2.runs['g2'].resumed, true, '续跑先正常落闸（哨兵随后接管）')
  gateWatchArms(h2).forEach(function (c) { c.cb() })
  await flushGate()
  assert.equal(t2.status, 'pending', '子会话不在 agents.list 目录（fork 残影不算）：立即失败重排')
  assert.equal(t2.runs[1].outcome, 'timeout/error', '续跑留档立即关账（非 running 假相）')
  assert.equal(h2.runs['g2'], undefined, '活跃 rec 摘除')
})

// ===== 死会话哨兵持久目录红线（task-mx2vny9k）：list-children 切活体目录后，哨兵不得跟着改道 =====
// v1.9.14 重启后 listDescendants 持久查询挂死的真机形态下：哨兵仍走 childSessionsOf 持久主源
// （listDescendants 在位即用之，不回退 agents.list——活体空表不是冷子会话死亡证据，误判=误杀健康
// 续跑）。挂死查询被 withTimeout 超时收口 → 查询失败 → 不判定，交给既有结算通道。
// 本桩 withTimeout：短窗（哨兵/reconcile 的 5s 查询保护）压缩到 20ms（同一「超时→rejection」语义）；
// 长窗（硬超时臂 120min 等）保持本桩既有直通口径——不真挂定时器、不误触硬臂。
test('死会话哨兵持久目录红线（task-mx2vny9k）：listDescendants 永久 pending + agents.list 空 → 超时不判死（不得改活体目录兜底）', async () => {
  var t = mkGateTask({ runs: [gateResumeRow('prov/glm-5.3-flash')] })
  var board = mkGateBoard([t])
  board.workerModel = 'prov/glm-5.3-flash'
  var descCalls = 0
  var h = mkGateDispatch(board, {
    subagents: {
      list: function () { return ['mock'] },
      getProvider: function () { return { inheritsParentContext: false } },
      start: async function () { throw new Error('不该走一次性路径') },
      startContinuable: async function () { throw new Error('续跑命中时不该 fresh spawn') },
      sendMessage: async function () { return 'm2' },
      // v1.9.14 重启后真机形态：持久 catalog 查询永久挂起
      listDescendants: function () { descCalls++; return new Promise(function () {}) },
    },
    // 活体面故意留空：若哨兵误用 liveChildSessionsOf/agents.list 兜底，空表会被当成死亡证据 → 误杀
    agents: { list: function () { return [] } },
  }, null, {
    withTimeout: function (p, ms) {
      if (ms > 10000) return p // 长窗（硬超时臂等）与既有桩口径一致：直通不真挂定时器
      return Promise.race([Promise.resolve(p), new Promise(function (_, rej) { setTimeout(function () { rej(new Error('死会话哨兵 listChildren timeout')) }, 20) })])
    },
  })
  await h.dispatch.poolCycle(GATE_SID)
  await flushGate()
  assert.equal(h.runs['g1'] && h.runs['g1'].resumed, true, '续跑先正常落闸（哨兵随后接管）')
  assert.ok(gateWatchArms(h).length >= 1, '死亡哨兵短延时臂在位')
  // 触发哨兵：持久查询挂死 → withTimeout 超时 rejection → 不判定（不是拿 agents.list 空表判死）
  gateWatchArms(h).forEach(function (c) { c.cb() })
  await new Promise(function (r) { setTimeout(r, 60) }) // 等压缩窗 withTimeout 走完 rejection 分支
  await flushGate()
  assert.ok(descCalls >= 1, '哨兵仍查询持久 listDescendants（childSessionsOf 主源，不改道活体目录）')
  assert.equal(t.status, 'in-progress', '查询超时 → 不判定：健康续跑不被误杀（冷子会话不当死亡证据）')
  assert.ok(h.runs['g1'], '活跃 rec 保留（结算归事件/超时通道）')
  assert.equal(t.runs[1].outcome, 'running', '续跑留档不被误关')
})

// ===== 挂死零产出检测（task-mvqcoz9l）：在跑 worker/verifier run 日志字节零增长判死重派+喂熔断 =====
// 原形（2026-10-27 降级实测）：glm-5.2 续跑挂「连接开着永不响应」——会话不死（死会话哨兵查不出）、
// 不报错（无 settle 事件）、零产出（日志零增长 7 分钟），running 假相直到人工终止。本套与死会话哨兵
// 同 harness（mkGateDispatch，depsOver 增 sessionsRoot 注入真日志文件）：
// <root>/b1/<childId>/session.v4.jsonl.zstd（logSizeOf 按桶探测，与生产布局一致）。
function mkHungLogRoot(childId, bytes) {
  var root = fs.mkdtempSync(path.join(os.tmpdir(), 'tbhung-'))
  var dir = path.join(root, 'b1', childId)
  fs.mkdirSync(dir, { recursive: true })
  var logPath = path.join(dir, 'session.v4.jsonl.zstd')
  fs.writeFileSync(logPath, Buffer.alloc(bytes || 256))
  return { root: root, logPath: logPath }
}
// 挂死形态的活跃 rec（running + continuable worker）
function hungRec(taskId, childId, model) {
  return { id: childId, childId: childId, continuable: true, ran: true, run: null, role: 'worker', taskId: taskId, startedAt: Date.now(), model: model, settled: false }
}
// 预置基线：lastLogBytes 与基线时间（601s 前）——测试里 poolCycle 是快轮、墙钟不推进，600s 墙钟地板
//（task-mvrt9tn5 定稿：固定值，不读健康表）需预置跨过
function seedBaseline(row, bytes) { row.lastLogBytes = bytes; row.zeroGrowthSince = Date.now() - 601000 }

test('挂死检测①（task-mvqcoz9l）：running+日志零增长 40 轮 → 判挂死重派（settleRun 失败臂）+ 熔断连击+1 + 留档关账', async () => {
  var L = mkHungLogRoot('child-old', 256)
  try {
    var t = mkGateTask({ status: 'in-progress', claimedBy: 'child-old', claimedAt: '2026-01-01T00:00:00Z', runs: [{ role: 'worker', id: 'child-old', at: '2026-01-01T00:00:00.000Z', model: 'prov/glm-5.2', outcome: 'running', hardMin: 120, continuable: true }] })
    var board = mkGateBoard([t])
    var sent = []
    var h = mkGateDispatch(board, {
      subagents: {
        list: function () { return ['mock'] },
        getProvider: function () { return { inheritsParentContext: false } },
        start: async function () { throw new Error('挂死续跑命中时不该走一次性路径') },
        startContinuable: async function () { throw new Error('挂死续跑命中时不该 fresh spawn') },
        sendMessage: async function (p, cid, content, opts) { sent.push(cid); return 'm2' },
        interrupt: function () {},
        listChildren: async function () { return [{ id: 'child-old' }] },
      },
    }, null, { sessionsRoot: L.root })
    h.runs['g1'] = hungRec('g1', 'child-old', 'prov/glm-5.2')
    seedBaseline(t.runs[0], 256)
    for (var i = 0; i < 41; i++) { await h.dispatch.poolCycle(GATE_SID); await flushGate() }
    // 第 1-40 轮零增长计数到 40（基线已跨 600s 地板——本用例模型无延迟数据，固定阈值对无数据模型同值 600s），
    // 第 40 轮判挂死；第 41 轮重派续跑
    assert.equal(t.runs[0].outcome, 'timeout/error', '挂死 run 关账（settleRun 失败臂 err 路径 → timeout/error）')
    assert.ok(t.runs[0].endedAt, '关账写 endedAt')
    assert.equal(t.runs[0].lastLogBytes, 256, 'lastLogBytes 每轮写回（比对锚点）')
    assert.match(String(t.lastError || ''), /挂死/, '挂死原因落卡（lastError）')
    assert.match(String(t.lastError || ''), /超挂死墙钟阈值 600s/, '阈值 600s 直述（task-mvrt9tn5 断言③：固定值文案，不分态）')
    assert.doesNotMatch(String(t.lastError || ''), /3×|实测延迟|地板值/, '假精确回归锁：无数据模型不再出现「3×0s」假精确 / 分态文案（干预定稿断言）')
    assert.equal(t.retryCount, 1, '失败计数照旧（失败臂语义不变）')
    assert.equal(h.state.modelFailStreak[GATE_SID + '|prov/glm-5.2'], 1, '熔断连击+1（挂死=模型面故障）')
    assert.ok(!h.state.badModels[GATE_SID + '|prov/glm-5.2'], '连击 1 < 3 不拉黑')
    assert.equal(h.runs['g1'] && h.runs['g1'].resumed, true, '判死后卡重派（新 rec 接手）')
    assert.deepEqual(sent, ['child-old'], '重派=续跑冷复活原子会话')
    assert.equal(t.status, 'in-progress', '重派落卡 in-progress')
    assert.equal(t.claimedBy, 'child-old', '认领位回原子会话')
    assert.equal(t.runs[1].resume, true, '续跑留档照旧')
    assert.equal(t.runs[1].outcome, 'running', '续跑留档挂 running')
    assert.equal(t.runs[1].lastLogBytes, 256, '续跑行下轮首见重记基线（fresh 取自当前日志字节数，非复制旧行）')
    assert.equal(t.runs[1].zeroGrowthRounds, undefined, '续跑行零增长连击从零起算（不继承上一轮连击）')
  } finally { fs.rmSync(L.root, { recursive: true, force: true }) }
})

test('挂死检测②：增长中 run 不误伤——活体增长清零计数刷新基线；写风暴快轮被 600s 墙钟地板兜住不秒判', async () => {
  var L = mkHungLogRoot('child-old', 256)
  try {
    var t = mkGateTask({ status: 'in-progress', claimedBy: 'child-old', claimedAt: '2026-01-01T00:00:00Z', runs: [{ role: 'worker', id: 'child-old', at: '2026-01-01T00:00:00.000Z', model: 'prov/glm-5.2', outcome: 'running', hardMin: 120, continuable: true }] })
    var h = mkGateDispatch(mkGateBoard([t]), {
      subagents: {
        list: function () { return ['mock'] },
        getProvider: function () { return { inheritsParentContext: false } },
        start: async function () { throw new Error('不该走一次性路径') },
        startContinuable: async function () { throw new Error('不该 fresh spawn') },
        sendMessage: async function () { return 'm2' },
        interrupt: function () {},
        listChildren: async function () { return [{ id: 'child-old' }] },
      },
    }, null, { sessionsRoot: L.root })
    h.runs['g1'] = hungRec('g1', 'child-old', 'prov/glm-5.2')
    await h.dispatch.poolCycle(GATE_SID); await flushGate()
    assert.equal(t.runs[0].lastLogBytes, 256, '首见只记基线')
    assert.equal(t.runs[0].zeroGrowthRounds, undefined, '首见不计数（绝不在第一眼判死）')
    // 快轮零增长 40 轮（墙钟不推进）→ 连击按轮累计，但 600s 墙钟地板兜住不判死
    for (var i = 0; i < 40; i++) { await h.dispatch.poolCycle(GATE_SID); await flushGate() }
    assert.equal(t.runs[0].zeroGrowthRounds, 40, '零增长连击按轮累计（每轮写回）')
    assert.equal(t.runs[0].outcome, 'running', '600s 墙钟地板未过 → 不判死（写风暴下纯轮数会秒判刚 spawn 的 run）')
    assert.equal(t.status, 'in-progress', '不误伤')
    assert.ok(h.runs['g1'], '活跃 rec 保留')
    // 活体增长 → 清零计数 + 刷新基线
    fs.appendFileSync(L.logPath, Buffer.alloc(64))
    await h.dispatch.poolCycle(GATE_SID); await flushGate()
    assert.equal(t.runs[0].lastLogBytes, 320, '基线刷新到最新字节数')
    assert.equal(t.runs[0].zeroGrowthRounds, undefined, '活体增长即清零计数')
    // 清零后再零增长 3 轮 → 仍不判死（3 < 40 轮）
    for (var i = 0; i < 3; i++) { await h.dispatch.poolCycle(GATE_SID); await flushGate() }
    assert.equal(t.runs[0].zeroGrowthRounds, 3, '清零后重新计数')
    assert.equal(t.runs[0].outcome, 'running', '3 轮 < 40 不判死')
    assert.equal(t.status, 'in-progress', '全程零误伤')
    assert.ok(!h.state.modelFailStreak || !Object.keys(h.state.modelFailStreak).length, '零熔断连击')
  } finally { fs.rmSync(L.root, { recursive: true, force: true }) }
})

test('挂死检测③（源码级）：40 轮阈值常量化 + 600s 墙钟地板常量（task-mvrt9tn5 定稿：延迟缩放删除）+ poolCycle 挂点 + 熔断连击接线 + 边界', () => {
  var dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  // 拆分第 1 刀（task-mvt8c1yx，仲裁扩权放行）：挂死域（常量/isHungKillFailure/帧活性/hungZeroOutputSweep）
  // 已拆至 lib/hung.mjs（叶子模块）——机制锁断言随源码重指 hung 源；调用点/白名单接线断言仍锁 dispatch 源。
  // 拆分第 3 刀（task-mvt8c1yx-3，仲裁扩权放行）：isModelKillFailure 随熔断连击拆至 lib/model-health.mjs
  // ——isModelKillFailure 白名单机制锁断言随源码重指 model-health 源；settleWorker 调用点接线断言仍锁 dispatch 源。
  // 拆分第 6 刀（task-mvt8c1yx-6，仲裁扩权放行）：settleWorker 失败臂随角色结算搬至 lib/settle.mjs
  // ——挂死熔断文案分态断言随源码重指 settle 源（仲裁放行 test 文件）。
  var hung = readFileSync(new URL('../lib/hung.mjs', import.meta.url), 'utf8')
  var mh = readFileSync(new URL('../lib/model-health.mjs', import.meta.url), 'utf8')
  var stl = readFileSync(new URL('../lib/settle.mjs', import.meta.url), 'utf8')
  assert.match(hung, /var HUNG_ZERO_GROWTH_ROUNDS = 40/, 'N 轮阈值常量化：连续 40 轮零增长判挂死（600s/15s 心跳换算，干预定稿锁死值）')
  assert.match(hung, /var HUNG_WALL_FLOOR_MS = 600000/, '墙钟地板 600s 常量化（task-mvrt9tn5：三连误杀实证定稿，对齐最长正常静默）')
  assert.doesNotMatch(dsp, /HUNG_WALL_LATENCY_MULT|function hungWallOf/, '延迟缩放已删（3×latencyMs 方向作废：延迟与长生成静默无关）')
  assert.doesNotMatch(dsp, /超自适应墙钟阈值/, '判死文案不再引用自适应阈值')
  assert.match(hung, /async function hungZeroOutputSweep\(sid, runs, snap\) \{/, '挂死零产出检测函数')
  assert.match(dsp, /hungN = await hung\.hungZeroOutputSweep\(sid, runs, snap\)/, 'poolCycleBody 挂点（幽灵回收之后、活跃计数之前）')
  assert.match(hung, /lastLogBytes/, 'run 留档基线字段（每轮写回）')
  assert.match(hung, /zeroGrowthRounds/, '零增长连击字段（每轮写回）')
  assert.match(mh, /if \(isHungKillFailure\(s\)\) return true/, '挂死前缀进 isModelKillFailure 白名单 = 计入熔断连击')
  assert.match(stl, /isHungKillFailure\(errText\) \? HUNG_CIRCUIT_WHY : undefined/, 'settleWorker 失败臂挂死熔断文案分态（拆分第 6 刀随源码重指 settle 源）')
  assert.match(hung, /rec\.role === 'worker' \|\| rec\.role === 'verifier'/, '边界：只盖 worker/verifier 在跑 rec（decomposer/hook 不盖）')
  assert.match(hung, /Date\.now\(\) - since >= HUNG_WALL_FLOOR_MS/, '判死双闸：40 轮 × 600s 墙钟地板（固定常量直比）')
  assert.match(hung, /超挂死墙钟阈值 ' \+ wallTxt/, '判死文案带出实际生效阈值（固定值直述，排查时一眼分清误杀 vs 真挂死）')
})

test('挂死检测④：挂死三连击 → badModels 熔断+健康表 circuit+系统通知（挂死分态文案）；worker 三连败阻塞语义照旧适用（挂死=失败）', async () => {
  var L = mkHungLogRoot('child-old', 256)
  try {
    var t = mkGateTask({ status: 'in-progress', claimedBy: 'child-old', claimedAt: '2026-01-01T00:00:00Z', runs: [{ role: 'worker', id: 'child-old', at: '2026-01-01T00:00:00.000Z', model: 'prov/glm-5.2', outcome: 'running', hardMin: 120, continuable: true }] })
    var board = mkGateBoard([t])
    board.workerModel = 'prov/glm-5.2' // 连败软闸拦截后的 fresh spawn 带板级模型，连击可继续累计到 3
    var sent = []
    var h = mkGateDispatch(board, {
      subagents: {
        list: function () { return ['mock'] },
        getProvider: function () { return { inheritsParentContext: false } },
        start: async function () { throw new Error('不该走一次性路径') },
        // task-mvd3li6 连败软闸（healthyModel 增读 recentRuns≥2 全败）后：挂死 #2 的重派续跑被
        // 续跑健康闸拦截改 fresh spawn（这正是「报错一次+挂死一次→第二次派发跳过病模型」的机制），
        // fresh spawn 走 startContinuable——mock 放行（仲裁裁决 A，2026-10-27）
        startContinuable: async function () { return { childId: 'child-new', messageId: 'm1' } },
        sendMessage: async function (p, cid) { sent.push(cid); return 'm2' },
        interrupt: function () {},
        listChildren: async function () { return [{ id: 'child-old' }] },
      },
    }, null, { sessionsRoot: L.root })
    h.runs['g1'] = hungRec('g1', 'child-old', 'prov/glm-5.2')
    seedBaseline(t.runs[0], 256)
    var round = async function () { await h.dispatch.poolCycle(GATE_SID); await flushGate() }
    // 挂死 #1（第 1-40 轮，连击 1）→ 重派续跑（健康闸放行：1 次失败 < 2 未达软闸线）→ 预置新行基线已跨 600s 地板 →
    // 挂死 #2（连击 2）→ 续跑健康闸拦截（连败软闸，recentRuns 2 全败）改 fresh spawn（板级模型接手）→ 挂死 #3（连击 3 → 熔断）
    for (var i = 0; i < 40; i++) await round()
    assert.equal(h.state.modelFailStreak[GATE_SID + '|prov/glm-5.2'], 1, '挂死 #1 连击 1')
    await round(); seedBaseline(t.runs[t.runs.length - 1], 256)
    for (var i = 0; i < 40; i++) await round()
    assert.equal(h.state.modelFailStreak[GATE_SID + '|prov/glm-5.2'], 2, '挂死 #2 连击 2')
    await round(); seedBaseline(t.runs[t.runs.length - 1], 256)
    for (var i = 0; i < 40; i++) await round()
    assert.equal(h.state.modelFailStreak[GATE_SID + '|prov/glm-5.2'], 3, '挂死 #3 连击 3')
    assert.equal(h.state.badModels[GATE_SID + '|prov/glm-5.2'], true, '三连击 → badModels 熔断')
    assert.equal(h.state.modelHealth[GATE_SID]['prov/glm-5.2'].state, 'circuit', '健康表 circuit 覆盖态')
    var circNotes = h.notes.filter(function (n) { return /挂死零产出/.test(n.text) })
    assert.ok(circNotes.length >= 1, '系统通知带挂死分态文案（非秒拆文案）')
    assert.match(circNotes[circNotes.length - 1].text, /prov\/glm-5\.2/)
    assert.match(circNotes[circNotes.length - 1].text, /后续取模链跳过该模型/)
    // worker 三连败阻塞语义照旧适用（挂死=失败）：retryCount 3 → blocked，不再自动重派
    //（熔断后恢复走续跑健康闸 → fresh spawn 健康取模链，该链已有「续跑健康闸①」用例覆盖）
    assert.equal(t.status, 'blocked', 'worker 失败 x3 → blocked（挂死按失败计数，三连败阻塞语义不变）')
    assert.equal(t.retryCount, 3, '三次挂死各计一次失败')
    // task-mvd3li6 连败软闸后：挂死 #1 重派走续跑（1<2 未达软闸线），挂死 #2 起软闸拦截改 fresh spawn，
    // blocked 后零投递——sendMessage 只发生 1 次（核心语义不变：三连击→熔断→blocked 全保留）
    assert.equal(sent.length, 1, '首连重派走 sendMessage 续跑；二连起连败软闸拦截改 fresh spawn，blocked 后零投递')
  } finally { fs.rmSync(L.root, { recursive: true, force: true }) }
})

test('挂死检测⑤：verifier 在跑 run 同样盖到——判挂死走 settleVerifier 失败臂（verifyRetries 重排 + 既有即时熔断语义）', async () => {
  var L = mkHungLogRoot('ver-old', 256)
  try {
    var t = mkGateTask({ status: 'verifying', verifierRun: 'ver-old', verifierRunAt: '2026-01-01T00:00:00Z', runs: [{ role: 'verifier', id: 'ver-old', at: '2026-01-01T00:00:00.000Z', model: 'prov/vm', outcome: 'running', hardMin: 120 }] })
    var h = mkGateDispatch(mkGateBoard([t]), {
      subagents: {
        list: function () { return ['mock'] },
        getProvider: function () { return { inheritsParentContext: false } },
        start: async function () { return { id: 'run-x', result: new Promise(function () {}), dispose: async function () {} } },
        startContinuable: async function () { throw new Error('verifier 恒走一次性面') },
        sendMessage: async function () { return 'm2' },
        interrupt: function () {},
        listChildren: async function () { return [{ id: 'ver-old' }] },
      },
    }, null, { sessionsRoot: L.root })
    // verifier rec 形态与生产一致（一次性面：无 childId，run.id 即子会话 id）
    h.runs['g1'] = { id: 'ver-old', run: { id: 'ver-old', dispose: async function () {} }, role: 'verifier', taskId: 'g1', startedAt: Date.now(), model: 'prov/vm', settled: false }
    seedBaseline(t.runs[0], 256)
    for (var i = 0; i < 40; i++) { await h.dispatch.poolCycle(GATE_SID); await flushGate() }
    assert.equal(t.runs[0].outcome, 'timeout/error', '挂死 verifier 关账（失败臂）')
    assert.equal(t.verifyRetries, 1, 'verifier 失败臂计数（重新排队审查）')
    assert.equal(t.status, 'verifying', '卡仍 verifying（重新排队）')
    assert.match(String(t.lastError || ''), /挂死/, '挂死原因落卡')
    assert.equal(h.state.badModels[GATE_SID + '|prov/vm'], true, 'verifier 失败即时熔断（既有 verifier 语义，非连击）')
    var cur = h.runs['g1']
    assert.ok(!cur || String(cur.id) !== 'ver-old', '原挂死 verifier rec 已摘除（busyTaskIds 释放，新 verifier 当轮接手）')
  } finally { fs.rmSync(L.root, { recursive: true, force: true }) }
})

// ===== 挂死阈值定稿（task-mvrt9tn5 二度校准）：固定 600s，延迟缩放作废 =====
// 三轮生产误杀实证（2026-10-28）：慢模型长生成段 180s+ 零日志被杀；kimi-k3（健康表实测延迟 2s 的
// 快模型）正常干活 10 分钟同样被 180s 闸（=3×2s 地板）误杀——延迟（首 token 速度）与「长生成
// 静默时长」无关。断言（干预定稿）：
//   ① 600s 内静默不判（含 2s 延迟快模型形态——延迟数据在表也不缩放阈值）；
//   ② 超 600s 真挂死照判，文案「阈值 600s」直述，无「3×」假精确。
test('挂死检测⑥（task-mvrt9tn5）：2s 延迟快模型 600s 内静默不判（延迟不缩放阈值）；超 600s 照判且文案「阈值 600s」直述', async () => {
  var L = mkHungLogRoot('child-slow', 256)
  try {
    var t = mkGateTask({ status: 'in-progress', claimedBy: 'child-slow', claimedAt: '2026-01-01T00:00:00Z', runs: [{ role: 'worker', id: 'child-slow', at: '2026-01-01T00:00:00.000Z', model: 'prov/kimi-k3', outcome: 'running', hardMin: 120, continuable: true }] })
    var board = mkGateBoard([t])
    var sent = []
    var h = mkGateDispatch(board, {
      subagents: {
        list: function () { return ['mock'] },
        getProvider: function () { return { inheritsParentContext: false } },
        start: async function () { throw new Error('不该走一次性路径') },
        startContinuable: async function () { throw new Error('此处不该 fresh spawn') },
        sendMessage: async function (p, cid) { sent.push(cid); return 'm2' },
        interrupt: function () {},
        listChildren: async function () { return [{ id: 'child-slow' }] },
      },
    }, null, { sessionsRoot: L.root })
    h.runs['g1'] = hungRec('g1', 'child-slow', 'prov/kimi-k3')
    // 预置健康表：该模型最近观测延迟 2s（kimi-k3 健康表实测形态）——定稿后阈值固定 600s，延迟数据不再参与缩放
    h.state.modelHealth[GATE_SID] = h.state.modelHealth[GATE_SID] || {}
    h.state.modelHealth[GATE_SID]['prov/kimi-k3'] = { state: 'healthy', observed: 'healthy', lastSeen: new Date().toISOString(), latencyMs: 2000, note: '最近 run 成功', observedNote: '最近 run 成功', recentRuns: [{ ok: true, at: new Date().toISOString(), latencyMs: 2000 }] }
    // ---- 阶段 A（不误杀反例）：基线跨 599s（< 600s 阈值）+ 40 轮零增长 → 不判死（旧 3×latencyMs=6s / 180s 地板在此必误杀）----
    seedBaseline(t.runs[0], 256)
    t.runs[0].zeroGrowthSince = Date.now() - 599000 // 压掉 seedBaseline 的 601s，只跨 599s
    for (var i = 0; i < 40; i++) { await h.dispatch.poolCycle(GATE_SID); await flushGate() }
    assert.equal(t.runs[0].zeroGrowthRounds, 40, '轮数半边达线（40 轮零增长——轮数闸语义不变）')
    assert.equal(t.runs[0].outcome, 'running', '599s < 600s 阈值 → 不判死（2s 延迟模型正常干活的 3 分钟+ 静默窗口不被误杀）')
    assert.equal(t.status, 'in-progress', '快模型不误杀（task-mvrt9tn5 断言①：延迟数据在表也不缩放阈值）')
    assert.ok(!h.state.modelFailStreak || !h.state.modelFailStreak[GATE_SID + '|prov/kimi-k3'], '零误杀 → 零熔断连击')
    assert.equal(sent.length, 0, '未判死 → 无重派投递')
    // ---- 阶段 B（真挂死照判）：基线倒推 601s（> 600s 阈值）→ 下一轮判死，文案「阈值 600s」直述 ----
    t.runs[0].zeroGrowthSince = Date.now() - 601000
    await h.dispatch.poolCycle(GATE_SID); await flushGate()
    assert.equal(t.runs[0].outcome, 'timeout/error', '超阈值真挂死照判（task-mvrt9tn5 断言②）——关账走 settleRun 失败臂')
    assert.match(String(t.lastError || ''), /超挂死墙钟阈值 600s/, '判死文案固定值直述（600s，不引用延迟）')
    assert.doesNotMatch(String(t.lastError || ''), /3×|实测延迟|地板值/, '假精确回归锁：不再出现「3×Ns 实测延迟」/分态文案')
    assert.equal(h.state.modelFailStreak[GATE_SID + '|prov/kimi-k3'], 1, '真挂死照喂熔断连击（挂死=模型面故障语义不变）')
  } finally { fs.rmSync(L.root, { recursive: true, force: true }) }
})

// ===== 野跑看门狗（task-mvyzshi7）：非落定卡 running 留档超 hardMin 墙钟即结算 =====
// 事故（本体板 2026-11-02 实证，task-mvyyxs5u）：DSH 重启把 armTimeouts 两级超时臂（内存 setTimeout）
// 清零，reconcileRoot 只重建 continuable Worker 的观测与超时臂——一次性 verifier run 的超时臂永不恢复，
// hardMin 硬超时彻底失效，run 无任何上限可无限野跑（verifier 跑 8 小时 2 分仍在活跃写盘；日志持续增长，
// 600s 零增长挂死闸也抓不到）。修法：每轮 poolCycle 墙钟兜底扫描 sweepWildRuns（lib/settle.mjs）。
// 本套与上方挂死套同一 mkGateDispatch harness；subagents 均不带 listChildren → reconcile 整段跳过，
// 看门狗是唯一收口者（隔离断言）。留档年龄用真实墙钟（mock 时钟只接管 ctx.timer），at 直接预置到过去。
var wildAt = function (minsAgo) { return new Date(Date.now() - minsAgo * 60000).toISOString() }
var wildSubagents = function (stopped, extra) {
  var s = {
    list: function () { return ['mock'] },
    getProvider: function () { return { inheritsParentContext: false } },
    start: async function () { return { id: 'run-new', result: new Promise(function () {}), dispose: async function () {} } },
    startContinuable: async function () { throw new Error('本用例不该 fresh spawn') },
    sendMessage: async function () { throw new Error('本用例零续跑') },
    interrupt: function (childId, authority) { if (stopped) stopped.push({ childId: childId, authority: authority }) },
  }
  for (var k in (extra || {})) s[k] = extra[k]
  return s
}

test('野跑看门狗①（断言①+⑥）：verifying 卡超龄 verifier 留档（重启丢臂原形）→ 关账 timeout/error+清占位+连击+1+补停+当轮重派新 verifier；新 run 二轮零误伤', async () => {
  var t = mkGateTask({ id: 'wv1', status: 'verifying', verifierRun: 'v-wild', verifierRunAt: '2026-01-01T00:00:00Z',
    runs: [{ role: 'verifier', id: 'v-wild', at: wildAt(8 * 60), model: 'prov/glm-5.2', outcome: 'running', hardMin: 360 }] })
  var stopped = []
  var h = mkGateDispatch(mkGateBoard([t]), { subagents: wildSubagents(stopped, {
    startContinuable: async function () { throw new Error('verifier 恒走一次性面') },
  }) })
  await h.dispatch.poolCycle(GATE_SID); await flushGate()
  // 断言①：结算 timeout/error + 留痕 + 占位清除（8h 野跑的墙钟收口）
  assert.equal(t.runs[0].outcome, 'timeout/error', '超龄留档关账 timeout/error（settleRun 超时臂同款结局）')
  assert.ok(t.runs[0].endedAt, '关账写 endedAt')
  assert.equal(t.runs[0].note, '野跑看门狗墙钟结算（重启后超时臂丢失）', '关账 note 留痕')
  assert.match(String(t.lastError || ''), /超出硬超时上限.*野跑/, 'lastError 野跑文案落卡')
  assert.equal(t.status, 'verifying', '验收卡保持 verifying（重排审查语义）')
  assert.equal(t.verifyRetries, 1, '审查重试计数 +1（settleVerifier 失败臂同款）')
  assert.ok((t.history || []).some(function (x) { return /野跑超硬超时，重新排队审查 \(1\/3\)/.test(x.note || '') }), '重排审查 history 留痕')
  assert.equal(h.state.modelFailStreak[GATE_SID + '|prov/glm-5.2'], 1, '熔断连击 +1（按模型面故障结算）')
  assert.ok(!h.state.badModels[GATE_SID + '|prov/glm-5.2'], '连击 1 < 3 不拉黑（看门狗保守：不即时欺负模型）')
  assert.equal(stopped.length, 1, '野跑子会话补停恰一枪（8h 空烧根修：关账必须连带停会话）')
  assert.equal(stopped[0].childId, 'v-wild')
  assert.equal(stopped[0].authority.kind, 'ancestor', 'authority 形状与 stopSettledOneShot/endContinuable 同款')
  // 断言⑥：占位清除后当轮重派，新 verifier run 留档不受影响
  assert.equal(t.verifierRun, 'run-new', 'verifierRun 已清并当轮换新 verifier')
  assert.equal(t.runs.length, 2, '重派追加新留档')
  assert.equal(t.runs[1].outcome, 'running', '新 run 留档照常挂 running')
  await h.dispatch.poolCycle(GATE_SID); await flushGate()
  assert.equal(t.runs[1].outcome, 'running', '二轮零误伤：新 run 年轻，看门狗不碰')
  assert.equal(t.runs[0].outcome, 'timeout/error', '已关账留档不被二次改写（幂等）')
  assert.equal(stopped.length, 1, '新 run 不补停')
  assert.equal(t.verifyRetries, 1, '不重复计数（幂等）')
})

test('野跑看门狗②④（断言②+④）：年龄未超线零动作；在飞 rec（reconcile 重建/续跑刚接手）双闸零误伤——超龄留档也不抢在飞臂的活', async () => {
  // reconcile 重建形状：重启后 rec 已重建+重挂超时臂（startedAt=5 分钟前），留档 at 还是重启前的（超龄 7h）
  var reb = mkGateTask({ id: 'wreb', status: 'in-progress', claimedBy: 'child-reb', claimedAt: new Date().toISOString(),
    runs: [{ role: 'worker', id: 'child-reb', at: wildAt(7 * 60), model: 'prov/glm-5.2', outcome: 'running', hardMin: 360, continuable: true }] })
  // 断言②形状：无 rec 但年龄 10 分钟 << hardMin 360 → 零动作
  var yng = mkGateTask({ id: 'wyng', status: 'in-progress', claimedBy: 'w-young', claimedAt: new Date().toISOString(),
    runs: [{ role: 'worker', id: 'w-young', at: wildAt(10), model: 'prov/glm-5.2', outcome: 'running', hardMin: 360 }] })
  var stopped = []
  var h = mkGateDispatch(mkGateBoard([reb, yng]), { subagents: wildSubagents(stopped) })
  h.runs['wreb'] = { id: 'child-reb', childId: 'child-reb', continuable: true, ran: true, run: null, role: 'worker', taskId: 'wreb', startedAt: Date.now() - 5 * 60000, model: 'prov/glm-5.2', settled: false }
  await h.dispatch.poolCycle(GATE_SID); await flushGate()
  // 断言④：留档超龄但 rec 年轻（超时臂在位）→ 双闸放行在飞臂，看门狗零动作
  assert.equal(reb.runs[0].outcome, 'running', '在飞 rec 年轻：超龄留档不结算（reconcile 重建/续跑零误杀）')
  assert.equal(reb.runs[0].endedAt, undefined, '不写 endedAt')
  assert.equal(reb.status, 'in-progress', '卡面不动')
  assert.equal(reb.claimedBy, 'child-reb', '认领位不动')
  assert.equal(reb.retryCount, undefined, '零失败计数')
  assert.ok(!(reb.history || []).some(function (x) { return /野跑/.test(x.note || '') }), '零野跑留痕')
  // 断言②：年龄未超线且无 rec → 零动作
  assert.equal(yng.runs[0].outcome, 'running', '年龄未超线：不结算（零动作）')
  assert.equal(yng.runs[0].endedAt, undefined, '不写 endedAt')
  assert.equal(yng.status, 'in-progress', '零动作')
  assert.equal(yng.lastError, undefined, '零 lastError')
  assert.deepEqual(stopped, [], '零补停（双闸与年龄闸都拦住，无任何误伤面）')
  assert.ok(!h.state.modelFailStreak || !Object.keys(h.state.modelFailStreak).length, '零熔断连击')
})

test('野跑看门狗③（断言③）：hardMin 缺省 360 生效（5h 未到线不动）；留档自带 hardMin=60 覆盖缺省（70min 超线结算）——worker 失败臂同款重排', async () => {
  var ndef = mkGateTask({ id: 'wnd', status: 'in-progress', claimedBy: 'w-ndef', claimedAt: new Date().toISOString(),
    runs: [{ role: 'worker', id: 'w-ndef', at: wildAt(5 * 60), model: 'prov/glm-5.2', outcome: 'running' }] }) // 无 hardMin 字段（老留档形状）→ 缺省 360
  var ovr = mkGateTask({ id: 'wovr', status: 'in-progress', claimedBy: 'w-hm60', claimedAt: new Date().toISOString(),
    runs: [{ role: 'worker', id: 'w-hm60', at: wildAt(70), model: 'prov/glm-5.2', outcome: 'running', hardMin: 60 }] })
  var board = mkGateBoard([ndef, ovr])
  board.boardMode = 'manual' // 关 worker 派发：隔离看门狗结算面（当轮重派面由用例①覆盖）
  var stopped = []
  var h = mkGateDispatch(board, { subagents: wildSubagents(stopped) })
  await h.dispatch.poolCycle(GATE_SID); await flushGate()
  assert.equal(ndef.runs[0].outcome, 'running', '无 hardMin → 缺省 360 生效：5h（300min）< 360min 不结算')
  assert.equal(ndef.status, 'in-progress', '缺省闸内零动作')
  assert.equal(ovr.runs[0].outcome, 'timeout/error', '留档自带 hardMin=60 覆盖缺省：70min > 60min 超线结算')
  assert.ok(ovr.runs[0].endedAt, '关账写 endedAt')
  assert.equal(ovr.status, 'pending', 'worker 失败臂同款：回 pending 重新排队')
  assert.equal(ovr.claimedBy, null, '认领位清除')
  assert.equal(ovr.claimedAt, null, '认领时间清除')
  assert.equal(ovr.retryCount, 1, '失败计数 +1')
  assert.match(String(ovr.lastError || ''), /超出硬超时上限/, '失败原因落卡')
  assert.ok((ovr.history || []).some(function (x) { return /worker 失败（.*野跑.*），重新排队 \(1\/3\)/.test(x.note || '') }), '重排 history 留痕')
  assert.deepEqual(stopped.map(function (s) { return s.childId }), ['w-hm60'], '补停只打超线结算的野跑子会话')
  assert.equal(h.state.modelFailStreak[GATE_SID + '|prov/glm-5.2'], 1, 'worker 野跑同喂熔断连击')
})

test('野跑看门狗⑤（断言⑤）：落定卡超龄 running 留档仍走原 sweepZombieRuns 语义（stale-closed），看门狗不抢不碰', async () => {
  var res = mkGateTask({ id: 'wres', status: 'resolved', resolvedAt: '2026-01-01T00:00:00Z', verifierRun: 'v-dead', verifierRunAt: '2026-01-01T00:00:00Z',
    runs: [{ role: 'verifier', id: 'v-dead', at: wildAt(8 * 60), model: 'prov/glm-5.2', outcome: 'running', hardMin: 360 }] })
  var stopped = []
  var h = mkGateDispatch(mkGateBoard([res]), { subagents: wildSubagents(stopped) })
  await h.dispatch.poolCycle(GATE_SID); await flushGate()
  assert.equal(res.runs[0].outcome, 'stale-closed', '落定卡归 sweepZombieRuns：stale-closed（非看门狗的 timeout/error——管辖权不重叠）')
  assert.equal(res.runs[0].note, 'host 重启僵尸留档清扫', '僵尸清扫 note 原样')
  assert.equal(res.verifierRun, null, '僵尸清扫清位原样')
  assert.equal(res.lastError, undefined, '看门狗不落 lastError（没抢跑）')
  assert.deepEqual(stopped, [], '落定卡留档不由看门狗补停（reconcile 孤儿补停/僵尸清扫辖区，与本卡改动无关）')
})

test('野跑看门狗⑥：continuable 野跑补停失败（interrupt 抛错）→ noResume 落档（重派回退 fresh spawn，不空唤醒）', async () => {
  var t = mkGateTask({ id: 'wnr', status: 'in-progress', claimedBy: 'child-wild', claimedAt: new Date().toISOString(),
    runs: [{ role: 'worker', id: 'child-wild', at: wildAt(8 * 60), model: 'prov/glm-5.2', outcome: 'running', hardMin: 360, continuable: true }] })
  var board = mkGateBoard([t])
  board.boardMode = 'manual'
  var h = mkGateDispatch(board, { subagents: wildSubagents(null, {
    interrupt: function () { throw new Error('杀无可杀（会话已死/无 root 授权）') },
  }) })
  var origErr = console.error; console.error = function () {} // 补停失败留痕日志
  try {
    await h.dispatch.poolCycle(GATE_SID); await flushGate()
    assert.equal(t.runs[0].outcome, 'timeout/error', '超龄关账照旧')
    assert.equal(t.runs[0].noResume, true, 'interrupt 失败 → noResume 落档（续跑资格作废，重派直接 fresh spawn）')
    assert.equal(t.status, 'pending', '回 pending 重排')
    assert.equal(t.retryCount, 1, '失败计数照旧')
  } finally { console.error = origErr }
})

test('野跑看门狗⑦：双闸兜底半边——rec 在表但年龄也超线（臂应到期却没结算的形状）→ 照样结算；残 rec 由同轮幽灵回收摘除收尾（口径不另立）', async () => {
  var t = mkGateTask({ id: 'wage', status: 'in-progress', claimedBy: 'child-age', claimedAt: new Date().toISOString(),
    runs: [{ role: 'worker', id: 'child-age', at: wildAt(8 * 60), model: 'prov/glm-5.2', outcome: 'running', hardMin: 360, continuable: true }] })
  var board = mkGateBoard([t])
  board.boardMode = 'manual'
  var stopped = []
  var h = mkGateDispatch(board, { subagents: wildSubagents(stopped) })
  // rec 在表且年龄也超线（startedAt 7h 前）——双闸的「rec 存在但 age 也超线」半边放行结算
  h.runs['wage'] = { id: 'child-age', childId: 'child-age', continuable: true, ran: true, run: null, role: 'worker', taskId: 'wage', startedAt: Date.now() - 7 * 3600000, model: 'prov/glm-5.2', settled: false }
  await h.dispatch.poolCycle(GATE_SID); await flushGate()
  assert.equal(t.runs[0].outcome, 'timeout/error', 'rec 在表但年龄也超线 → 结算（双闸放行的兜底半边）')
  assert.equal(t.status, 'pending', '回 pending 重排')
  assert.ok(!h.runs['wage'], '被结算卡上的残 rec 由同轮幽灵回收按卡面失活摘除（看门狗只结算不摘表项，口径不另立）')
  assert.equal(t.runs[0].outcome, 'timeout/error', 'reap 收尾不覆盖已关账结局（closeRunHistory 只关 running 条目——双结算收敛为单结局）')
  assert.deepEqual(stopped.map(function (s) { return s.childId }), ['child-age'], '补停照打（超时臂同款：结算即停）')
})

test('野跑看门狗⑧（源码级）：sweepWildRuns 定义/年龄闸/双闸/落定卡门禁/连击/补停 + settle 返回集导出 + poolCycleBody 挂点次序', () => {
  const stl = readFileSync(new URL('../lib/settle.mjs', import.meta.url), 'utf8')
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  assert.match(stl, /async function sweepWildRuns\(sid, snap\) \{/, '看门狗函数定义')
  assert.match(stl, /function wildHardMinOf\(r\) \{ var hm = Number\(r && r\.hardMin\); return hm > 0 \? hm : 360 \}/, 'hardMin：留档自带值优先，缺省 360')
  assert.match(stl, /if \(Date\.now\(\) - atT < hardMs\) return false/, '年龄闸：墙钟直比（不依赖内存计时器——重启丢臂的兜底）')
  assert.match(stl, /if \(!\(recStart > 0\) \|\| Date\.now\(\) - recStart < hardMs\) return false/, '保守双闸：在飞 rec 年轻 → 留给在飞臂（reconcile 重建/续跑零误伤）')
  assert.match(stl, /pt\.status === 'resolved' \|\| pt\.status === 'cancelled' \|\| pt\.status === 'archived'/, '预扫只过非落定卡（落定卡归 sweepZombieRuns，口径不重叠）')
  assert.match(stl, /r\.outcome = 'timeout\/error'/, '关账结局=超时臂同款')
  assert.match(stl, /r\.note = WILD_RUN_NOTE/, '关账 note 留痕')
  assert.match(stl, /feedModelFailure\(sid, sw\.model, WILD_CIRCUIT_WHY\)/, '喂熔断连击（三连拉黑，非即时熔断）')
  assert.match(stl, /subagents\.interrupt\(sw\.rid, \{ kind: 'ancestor', agent: parent \}\)/, '野跑子会话补停（8h 空烧根修）')
  assert.match(stl, /sweepWildRuns: sweepWildRuns/, 'settle 返回集导出')
  // 挂点次序：sweepZombieRuns（落定卡）→ sweepWildRuns（非落定卡）→ reapGhostRecs
  const iZ = dsp.indexOf('settle.sweepZombieRuns(sid, snap)')
  const iW = dsp.indexOf('settle.sweepWildRuns(sid, snap)')
  const iR = dsp.indexOf('reapedN = await settle.reapGhostRecs(sid, snap)')
  assert.ok(iZ >= 0 && iW > iZ && iR > iW, 'poolCycleBody 挂点次序：僵尸清扫 → 野跑看门狗 → 幽灵回收')
})
