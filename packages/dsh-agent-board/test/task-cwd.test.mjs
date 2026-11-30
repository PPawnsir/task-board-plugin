// 任务级 cwd/worktree 派发门禁（task-mx3p7r74）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as core from '../lib/core.mjs'
import { createRpc } from '../lib/rpc.mjs'
import { createDispatch } from '../lib/dispatch.mjs'

const SID = 'session-test-0000-0000-000000000000'
function mkTask(over) {
  return Object.assign({ id: 't1', title: 'T', description: '', status: 'pending', priority: 'medium', tags: [], parentId: null, assignMode: 'auto', assignee: null, context: { instructions: '' }, acceptance: '', dependsOn: [], pipeline: 'full', claimedBy: null, claimedAt: null, createdAt: '2026-01-01T00:00:00Z', history: [], messages: [] }, over || {})
}
function mkBoard(tasks) { return { version: 12, ownerSession: SID, boardMode: 'auto', teamMode: false, tasks: tasks || [], configLog: [], opsLog: [] } }
function mkRpc(board, extra) {
  const state = { handlers: {}, teamModeCache: {}, feedbackCache: {}, epicSplitCache: {} }
  const tools = {}
  const ctx = { tools: { register(t) { tools[t.name] = t } }, effect() {}, webServer: { register() { return () => {} } } }
  const deps = Object.assign({
    getActorId: () => 'tester', resolveRoot: (x) => x,
    toolSessionId: () => SID, rpcSessionId: () => SID,
    rootForSession: () => null, deriveWorkMode: () => 'solo', runsFor: () => ({}),
    rt: async () => board, mutateLocked: (sid, fn) => fn(board),
    maybeNotify() {}, notifyTaskDone() {}, spawnOneShot() {}, accumulateRunUsage() {},
    readContextPack: async () => null, pushSysNote() {}, sessionCwd: () => '',
  }, extra || {})
  createRpc(ctx, state, deps)
  state.handlers.__tools = tools
  return state.handlers
}
function mkDispatch(board, subagents) {
  const runs = {}
  return createDispatch(
    { fs: {}, effect() {}, get() { return null }, subagents },
    { knownSessions: {}, dispatchedEver: {}, badModels: {}, teamModeCache: {}, activeRuns: {} },
    {
      rt: async () => board, wt: async () => {}, mutateLocked: async (sid, fn) => fn(board),
      kickCycle() {}, rootForSession: () => ({ id: SID }), sessionCwd: () => '',
      withTimeout: (p) => p, runsFor: () => runs, feedbackOn: () => true,
      pushSysNote() {}, maybeNotify() {}, notifyTaskDone() {},
    })
}
function pendingActivation(calls) {
  return {
    list: () => ['p1'], getProvider: () => ({ inheritsParentContext: false }),
    startActivation: async (spec) => {
      calls.push(spec)
      return { childId: 'child-' + calls.length, messageId: 'm' + calls.length, result: new Promise(() => {}), dispose: async () => {} }
    },
  }
}

test('normalizeTaskCwd：trim、空值继承、绝对路径归一与相对路径拒绝', () => {
  for (const empty of [undefined, null, '', '   ']) assert.deepEqual(core.normalizeTaskCwd(empty), { cwd: '' })
  assert.match(core.normalizeTaskCwd(42).error, /绝对目录路径字符串/)
  for (const rel of ['relative/work', './relative', 'C:relative']) assert.match(core.normalizeTaskCwd(rel).error, /绝对路径/)
  const absolute = path.resolve(os.tmpdir(), 'task-cwd-normalize')
  assert.deepEqual(core.normalizeTaskCwd('  ' + absolute + '  '), { cwd: path.normalize(absolute) })
  assert.equal(core.normalizeTaskCwd(' /tmp/work/../work ').cwd, '/tmp/work')
  assert.equal(core.normalizeTaskCwd('D:\\Code\\ontology_ai-center').cwd, 'D:\\Code\\ontology_ai-center')
  assert.equal(core.normalizeTaskCwd('\\\\server\\share\\work').cwd, '\\\\server\\share\\work')
})

test('cwd prompt：Worker 首写前核对目录/分支，Verifier 同目录复跑；无 cwd 不注入', () => {
  const t = mkTask({ id: 'cwd-prompt', cwd: 'D:\\Code\\ontology_ai-center', description: '预期分支 dev_center', acceptance: 'npm test' })
  const worker = core.buildWorkerPrompt(t, '', false)
  assert.match(worker, /本卡工作目录（cwd\/worktree）= D:\\Code\\ontology_ai-center/)
  assert.match(worker, /所有命令、写盘与硬性验收脚本均须以此目录为 cwd/)
  assert.match(worker, /git rev-parse --show-toplevel/)
  assert.match(worker, /git rev-parse --abbrev-ref HEAD/)
  assert.match(worker, /board_report（kind=escalate, taskId=cwd-prompt/)
  assert.match(worker, /禁止动笔/)
  const verifier = core.buildVerifierPrompt(t, '', false)
  assert.match(verifier, /本卡工作目录（cwd\/worktree）= D:\\Code\\ontology_ai-center/)
  assert.match(verifier, /硬性验收脚本必须以此目录为 cwd 独立复跑/)
  assert.match(verifier, /git rev-parse --show-toplevel/)
  assert.match(verifier, /git rev-parse --abbrev-ref HEAD/)
  assert.match(verifier, /即 escalation：用 board_verdict（verdict=rejected）/)
  const plain = mkTask({ id: 'plain' })
  assert.doesNotMatch(core.buildWorkerPrompt(plain, '', false), /本卡工作目录/)
  assert.doesNotMatch(core.buildVerifierPrompt(plain, '', false), /本卡工作目录/)
})

test('RPC/工具：cwd 持久化、非法路径拒建、运行卡主窗口可纠正且子代理拒改', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'task-cwd-rpc-'))
  const file = path.join(tmp, 'file.txt')
  fs.writeFileSync(file, 'x')
  try {
    const board = mkBoard([])
    const h = mkRpc(board)
    assert.equal(h.__tools.task_create.parameters.properties.cwd.type, 'string')
    assert.equal(h.__tools.task_update.parameters.properties.cwd.type, 'string')
    const created = await h['create-task']({ id: 'cwd-ok', title: 'cwd', description: 'd', cwd: '  ' + tmp + '  ' })
    assert.equal(created.ok, true)
    assert.equal(created.task.cwd, path.normalize(tmp))
    assert.equal(JSON.parse(JSON.stringify(created.task)).cwd, path.normalize(tmp), 'JSON 持久化后 cwd 仍在')
    const empty = await h['create-task']({ id: 'cwd-empty', title: 'empty', description: 'd', cwd: '   ' })
    assert.equal(empty.ok, true)
    assert.equal(Object.prototype.hasOwnProperty.call(empty.task, 'cwd'), false, '空值不落 cwd 键')
    for (const bad of [
      { cwd: 'relative/path', re: /绝对路径/ },
      { cwd: path.join(tmp, 'missing'), re: /不存在/ },
      { cwd: file, re: /不是目录/ },
    ]) {
      const before = board.tasks.length
      const r = await h['create-task']({ title: 'bad', description: 'd', cwd: bad.cwd })
      assert.equal(r.ok, false)
      assert.match(r.error, bad.re)
      assert.equal(board.tasks.length, before, '拒建不得产生卡片')
    }
    const toolCreated = await h.__tools.task_create.execute({ id: 'cwd-tool', title: 'tool', description: 'd', cwd: tmp })
    assert.equal(toolCreated.ok, true)
    assert.equal(toolCreated.task.cwd, path.normalize(tmp), 'task_create 与 RPC 同口径')
    board.tasks.push(mkTask({ id: 'running', status: 'in-progress', claimedBy: 'worker-1' }))
    const updated = await h['update-task']({ taskId: 'running', cwd: tmp })
    assert.equal(updated.ok, true, '主窗口可安全纠正运行卡 cwd')
    assert.equal(board.tasks.find((t) => t.id === 'running').cwd, path.normalize(tmp))
    const running = board.tasks.find((t) => t.id === 'running')
    assert.match(running.history[running.history.length - 1].note, /cwd 更新：/)
    const child = { resolveRoot: () => 'root-other' }
    const denied = await mkRpc(board, child)['update-task']({ taskId: 'running', cwd: os.tmpdir() })
    assert.equal(denied.ok, false)
    assert.match(denied.error, /cwd 更新仅主窗口可用/)
    const deniedTool = await mkRpc(board, child).__tools.task_update.execute({ taskId: 'running', cwd: os.tmpdir() })
    assert.equal(deniedTool.ok, false)
    assert.match(deniedTool.error, /cwd 更新仅主窗口可用/)
    assert.equal(running.cwd, path.normalize(tmp), '子代理拒写不得改卡')
    const cleared = await h.__tools.task_update.execute({ taskId: 'running', cwd: '' })
    assert.equal(cleared.ok, true)
    assert.equal(Object.prototype.hasOwnProperty.call(running, 'cwd'), false, '空串清除并恢复继承')
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('旧宿主 spawn：Worker/Verifier 收到任务 cwd；未指定时请求键集合逐字保持旧形状', async () => {
  const cwd = path.normalize(os.tmpdir())
  const board = mkBoard([])
  const rpc = mkRpc(board)
  const created = await rpc['create-task']({ id: 'with-cwd', title: 'with cwd', description: 'd', cwd })
  const inherited = await rpc['create-task']({ id: 'legacy', title: 'legacy', description: 'd' })
  assert.equal(created.ok, true)
  assert.equal(inherited.ok, true)
  const withCwd = board.tasks.find((t) => t.id === 'with-cwd')
  const legacy = board.tasks.find((t) => t.id === 'legacy')
  assert.equal(created.task.cwd, withCwd.cwd, 'RPC 响应与持久化卡面 cwd 一致')
  assert.equal(Object.prototype.hasOwnProperty.call(legacy, 'cwd'), false)
  withCwd.status = 'in-progress'; withCwd.claimedBy = 'spawn-pending'
  legacy.status = 'in-progress'; legacy.claimedBy = 'spawn-pending'
  const continuables = []
  const starts = []
  const subagents = {
    list: () => ['p1'], getProvider: () => ({ inheritsParentContext: false }),
    startContinuable: async (spec) => { continuables.push(spec); return { childId: 'child-' + continuables.length, messageId: 'm' + continuables.length } },
    start: async (provider, req) => { starts.push(req); return { id: 'run-' + starts.length, result: new Promise(() => {}), dispose: async () => {} } },
  }
  const dispatch = mkDispatch(board, subagents)
  const workerRun = await dispatch.spawnOneShot(SID, withCwd, 'worker')
  const verifierRun = await dispatch.spawnOneShot(SID, withCwd, 'verifier')
  assert.ok(workerRun && workerRun.id && !workerRun.vetoed, 'Worker 必须真实派发，不得落闸弃权: ' + JSON.stringify({ rec: workerRun, status: withCwd.status, claimedBy: withCwd.claimedBy, dependsOn: withCwd.dependsOn }))
  assert.ok(verifierRun && verifierRun.id && !verifierRun.vetoed, 'Verifier 必须真实派发')
  assert.equal(continuables[0].request.cwd, cwd, 'continuable Worker req.cwd')
  assert.equal(starts[0].cwd, cwd, '一次性 Verifier req.cwd')
  assert.match(continuables[0].request.prompt[0].text, /本卡工作目录/)
  assert.match(starts[0].prompt[0].text, /本卡工作目录/)
  const legacyWorkerRun = await dispatch.spawnOneShot(SID, legacy, 'worker')
  const legacyVerifierRun = await dispatch.spawnOneShot(SID, legacy, 'verifier')
  assert.ok(legacyWorkerRun && legacyWorkerRun.id && !legacyWorkerRun.vetoed, '无 cwd Worker 真实派发')
  assert.ok(legacyVerifierRun && legacyVerifierRun.id && !legacyVerifierRun.vetoed, '无 cwd Verifier 真实派发')
  const legacyWorkerReq = continuables[1].request
  const legacyVerifierReq = starts[1]
  assert.deepEqual(Object.keys(legacyWorkerReq).sort(), ['label', 'parent', 'prompt', 'signal'], '无 cwd Worker 请求不增任何键')
  assert.deepEqual(Object.keys(legacyVerifierReq).sort(), ['label', 'parent', 'persona', 'prompt', 'signal', 'toolFilter'], '无 cwd Verifier 请求不增任何键')
  assert.equal('cwd' in legacyWorkerReq, false)
  assert.equal('cwd' in legacyVerifierReq, false)
  assert.doesNotMatch(legacyWorkerReq.prompt[0].text, /本卡工作目录/)
  assert.doesNotMatch(legacyVerifierReq.prompt[0].text, /本卡工作目录/)
})

test('startActivation：cwd 同时进入扁平 spec 与嵌套 request；未指定仍省略', async () => {
  const cwd = path.normalize(os.tmpdir())
  const withCwd = mkTask({ id: 'activation-cwd', cwd, status: 'in-progress', claimedBy: 'spawn-pending' })
  const legacy = mkTask({ id: 'activation-legacy', status: 'in-progress', claimedBy: 'spawn-pending' })
  const calls = []
  const dispatch = mkDispatch(mkBoard([withCwd, legacy]), pendingActivation(calls))
  const workerRun = await dispatch.spawnOneShot(SID, withCwd, 'worker')
  const verifierRun = await dispatch.spawnOneShot(SID, withCwd, 'verifier')
  assert.ok(workerRun && workerRun.id && !workerRun.vetoed, 'Worker 必须真实派发，不得落闸弃权: ' + JSON.stringify({ rec: workerRun, status: withCwd.status, claimedBy: withCwd.claimedBy, dependsOn: withCwd.dependsOn }))
  assert.ok(verifierRun && verifierRun.id && !verifierRun.vetoed, 'Verifier 必须真实派发')
  for (const spec of calls) {
    assert.equal(spec.cwd, cwd, 'rc.5 扁平 cwd')
    assert.equal(spec.request.cwd, cwd, 'v0.2.1 嵌套 request.cwd')
  }
  assert.equal(calls[0].delivery, 'parent')
  assert.equal(calls[1].delivery, 'caller')
  const legacyWorkerRun = await dispatch.spawnOneShot(SID, legacy, 'worker')
  const legacyVerifierRun = await dispatch.spawnOneShot(SID, legacy, 'verifier')
  assert.ok(legacyWorkerRun && legacyWorkerRun.id && !legacyWorkerRun.vetoed, '无 cwd Worker 真实派发')
  assert.ok(legacyVerifierRun && legacyVerifierRun.id && !legacyVerifierRun.vetoed, '无 cwd Verifier 真实派发')
  for (const spec of calls.slice(2)) {
    assert.equal('cwd' in spec, false, '扁平 spec 不补 cwd')
    assert.equal('cwd' in spec.request, false, '嵌套 request 不补 cwd')
  }
})

