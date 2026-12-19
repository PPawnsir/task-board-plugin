// ===== DSH 0.3.0-rc.4 宿主契约回归（task-mxu08dbk）=====
// 背景：宿主升级 0.3.0-rc.4 后插件曾被 peer 范围拒载（bundle rows=[]、RPC 404），
// 主窗口已把 package.json peerDependencies 加上 ^0.3.0-rc.4（保留该改动）。
// 本文件钉死看板实际消费的 0.3 宿主契约面，防止后续漂移：
//   ① manifest peer 范围接受 0.3.0-rc.4（semver 语义：^0.3.0-rc.4 覆盖 0.3.0-rc.4 及 0.3.x）
//   ② startActivation 请求形状：扁平顶层业务字段 + 嵌套 request 双形态（0.3 d.ts 实测：
//      SubagentActivationSpec extends Omit<SubagentStartRequest,'label'|'signal'>，
//      顶层 provider/label/name?/childId?/signal/delivery；业务字段 prompt/parent/agentOptions?/cwd?/outputSchema?）
//   ③ cwd / prompt / agentOptions 透传（任务级 cwd 与模型覆盖复合 id 拆分）
//   ④ 持久目录（childSessionsOf → listDescendants）与 live 目录（liveChildSessionsOf → agents.list）
//      分轨不变：UI 直查面永不触碰 listDescendants（task-mx2vny9k 挂起根修防线）
//   ⑤ sendMessage(sender, targetId, content, {signal}) 四参与 interrupt(targetSessionId,
//      {kind:'ancestor', agent}) 两参——0.3 d.ts 实测签名逐字对齐（源码锚点钉死全部调用点）
//   ⑥ 宿主事件订阅面：agent/status / agent/assistant-stream / agent/created 三订阅在位
//      （0.3 docs/subsystems/core.md 事件目录仍在，payload {agent,status}/{agent,frame}/{agent,source,signal}）
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createDispatch } from '../lib/dispatch.mjs'
import { childSessionsOf, liveChildSessionsOf } from '../lib/session.mjs'

var SID = 'session-test-0000-0000-000000000000'

// ===== ① manifest peer 范围 =====
// 轻量 semver satisfies（只实现本包 peer 范围里真实出现的形态：^X.Y.Z[-pre] / 精确串）。
// 不引入依赖；不匹配的形态按不满足处理（宁可误拒不误放——manifest 是加载闸，漏放=宿主拒载）。
function parseVer(v) {
  var m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v))
  if (!m) return null
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] || '' }
}
function satisfies(ver, range) {
  var v = parseVer(ver)
  if (!v) return false
  range = String(range).trim()
  if (range[0] === '^') {
    var base = parseVer(range.slice(1))
    if (!base) return false
    if (v.major !== base.major) return false
    // ^0.x 只允许同 minor（npm caret 语义：>=0.3.0-rc.4 <0.4.0）；^1.x+ 才放开 minor
    if (base.major === 0 && v.minor !== base.minor) return false
    // prerelease 版本只被同 [major,minor,patch] 的 prerelease 范围匹配；正式版 >= prerelease 基线
    if (v.pre) return v.minor === base.minor && v.patch === base.patch && (!base.pre || v.pre >= base.pre)
    return v.patch >= base.patch
  }
  return String(ver) === range
}
function peerAccepts(hostVer) {
  var pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  var range = pkg.peerDependencies && pkg.peerDependencies['@deepseek-ai/dsh']
  assert.ok(range, 'peerDependencies["@deepseek-ai/dsh"] 在位')
  for (var i = 0; i < range.split('||').length; i++) {
    if (satisfies(hostVer, range.split('||')[i])) return true
  }
  return false
}

test('0.3契约①：manifest peer 接受 0.3.0-rc.4（且不误放 0.4/1.x）', () => {
  assert.ok(peerAccepts('0.3.0-rc.4'), '宿主 0.3.0-rc.4 必须被 peer 范围接受（加载闸）')
  assert.ok(peerAccepts('0.3.0'), '0.3.0 正式版同样接受')
  assert.ok(peerAccepts('0.3.7'), '^0.3.0-rc.4 覆盖 0.3.x 后续补丁版')
  assert.ok(!peerAccepts('0.4.0'), '0.4.0 不在范围（大版本边界不漂移）')
  assert.ok(!peerAccepts('1.0.0'), '1.x 不在范围')
  assert.ok(!peerAccepts('0.3.0-rc.1'), '低阶 rc 不满足 ^0.3.0-rc.4（npm prerelease 语义）')
})

// ===== ②③ startActivation 请求形状 + 透传（spawnOneShot 真跑，0.3 宿主桩）=====
function mkTask(over) {
  return Object.assign({ id: 't1', title: 'T', description: '', status: 'pending', priority: 'medium', tags: [], parentId: null, assignMode: 'auto', assignee: null, context: { instructions: '' }, acceptance: '', dependsOn: [], pipeline: 'full', claimedBy: null, claimedAt: null, createdAt: '2026-01-01T00:00:00Z', history: [], messages: [] }, over || {})
}
function mkBoard(tasks) { return { version: 11, ownerSession: 's1', boardMode: 'auto', tasks: tasks || [] } }
function mkDispatch(board, ctxOver, depsOver) {
  var dispatch = createDispatch(
    Object.assign({ fs: {}, effect: function () {}, get: function () { return null } }, ctxOver || {}),
    { knownSessions: {}, dispatchedEver: {}, badModels: {}, teamModeCache: {}, activeRuns: {} },
    Object.assign({
      rt: async () => board,
      wt: async () => {},
      mutateLocked: async (sid, fn) => fn(board),
      kickCycle: () => {},
      rootForSession: () => ({ id: SID }),
      sessionCwd: () => '', withTimeout: (p) => p, runsFor: () => ({}), feedbackOn: () => true,
      pushSysNote: () => {}, maybeNotify: () => {}, notifyTaskDone: () => {},
    }, depsOver || {}))
  return dispatch
}
// 0.3 宿主桩：只提供 0.3 契约面（providers Map + getProvider + startActivation），
// 刻意不带 list/start/startContinuable——误走旧路径必然 TypeError 炸出。
function mkHost03Subagents(calls) {
  return {
    providers: new Map([['p1', { name: 'p1', inheritsParentContext: false }]]),
    getProvider: function (name) { return this.providers.get(name) },
    startActivation: async function (spec) {
      calls.push(spec)
      return { childId: 'child-' + calls.length, name: 'agent-' + calls.length, messageId: 'msg-' + calls.length, result: new Promise(function () {}), dispose: async function () {} }
    },
    sendMessage: function () { throw new Error('sendMessage 不在本用例范围') },
    interrupt: function () {},
  }
}

test('0.3契约②：startActivation spec 双形态——扁平顶层业务字段 + 嵌套 request（0.3 d.ts 契约）', async () => {
  var board = mkBoard([mkTask({ status: 'in-progress', claimedBy: 'spawn-pending' })])
  var calls = []
  var dispatch = mkDispatch(board, { subagents: mkHost03Subagents(calls) })
  var sr = await dispatch.spawnOneShot(SID, board.tasks[0], 'worker')
  assert.ok(sr, 'spawn 成功返回 rec')
  assert.equal(calls.length, 1)
  var spec = calls[0]
  // 顶层（SubagentActivationSpec extends Omit<SubagentStartRequest,...>）
  assert.equal(spec.provider, 'p1', '顶层 provider（宿主 startActivation 直读）')
  assert.equal(spec.label, 'worker:t1', '顶层 label')
  assert.equal(spec.delivery, 'parent', 'worker continuable → delivery=parent')
  assert.ok(spec.signal, '顶层 signal')
  assert.ok(Array.isArray(spec.prompt), '扁平顶层 prompt（0.3 宿主读 spec.prompt）')
  assert.ok(spec.parent && spec.parent.id === SID, '扁平顶层 parent（宿主直读 spec.parent.id）')
  assert.equal(spec.request.label, undefined, '嵌套 request 不带 label（Omit 语义）')
  assert.equal(spec.request.signal, undefined, '嵌套 request 不带 signal（Omit 语义）')
  assert.deepEqual(spec.request.prompt, spec.prompt, '双形态 prompt 同源')
  assert.equal(sr.continuable, true, 'worker 缺省 continuable')
  assert.equal(String(sr.id), 'child-1', 'rec.id = activation childId')
})

test('0.3契约③：任务级 cwd / prompt / agentOptions 透传（复合 id 拆 provider/model）', async () => {
  var board = mkBoard([mkTask({ status: 'in-progress', claimedBy: 'spawn-pending', cwd: 'D:\\work\\wt-1' })])
  board.workerModel = 'gsmoma/kimi/kimi-k3'
  var calls = []
  var dispatch = mkDispatch(board, { subagents: mkHost03Subagents(calls) })
  var sr = await dispatch.spawnOneShot(SID, board.tasks[0], 'worker')
  assert.ok(sr, 'spawn 成功')
  var spec = calls[0]
  assert.equal(spec.cwd, 'D:\\work\\wt-1', '任务级 cwd 扁平顶层透传')
  assert.equal(spec.request.cwd, 'D:\\work\\wt-1', 'cwd 嵌套 request 同步透传（双路）')
  assert.deepEqual(spec.agentOptions, { provider: 'gsmoma', model: 'kimi/kimi-k3' }, '复合 id 拆 provider/model 进 agentOptions')
  assert.deepEqual(spec.request.agentOptions, { provider: 'gsmoma', model: 'kimi/kimi-k3' }, 'agentOptions 嵌套 request 同步透传')
  var texts = spec.prompt.map(function (b) { return b && b.type === 'text' ? b.text : '' }).join('')
  assert.ok(texts.length > 0, 'prompt 文本非空（worker 契约 prompt 组装透传）')
})

test('0.3契约③b：未指定 cwd 不补键（父目录继承语义逐字不变）', async () => {
  var board = mkBoard([mkTask({ status: 'in-progress', claimedBy: 'spawn-pending' })])
  var calls = []
  var dispatch = mkDispatch(board, { subagents: mkHost03Subagents(calls) })
  await dispatch.spawnOneShot(SID, board.tasks[0], 'worker')
  assert.equal(calls[0].cwd, undefined, '未指定 cwd → spec 无 cwd 键')
  assert.equal(calls[0].request.cwd, undefined, '未指定 cwd → request 无 cwd 键')
})

// ===== ④ 持久目录与 live 目录分轨（session.mjs 纯函数直测）=====
test('0.3契约④：childSessionsOf 走 listDescendants 持久 catalog，只收直接子会话', async () => {
  var seen = []
  var ctx = {
    subagents: {
      listDescendants: async function (sid, signal) {
        seen.push(sid)
        assert.equal(sid, SID, 'rootSessionId 透传')
        return [
          { sessionId: 'child-a', id: 'child-a', kind: 'child', depth: 1, parentId: SID },
          { sessionId: 'grand-b', id: 'grand-b', kind: 'child', depth: 2, parentId: 'child-a' }, // 孙代理：depth≠1 排除
          { sessionId: 'diag-c', id: 'diag-c', kind: 'diagnostic', depth: 1, parentId: SID }, // 诊断行排除
          { sessionId: 'other-d', id: 'other-d', kind: 'child', depth: 1, parentId: 'session-other' }, // 别家 parent 排除
        ]
      },
    },
    agents: { list: function () { throw new Error('agents.list 不应被触碰（持久主源在位）') } },
  }
  var kids = await childSessionsOf(ctx, SID)
  assert.deepEqual(seen, [SID], 'listDescendants 恰被调用一次（持久 catalog 主源）')
  assert.deepEqual(kids, [{ sessionId: 'child-a', id: 'child-a', label: '' }], '只收 kind=child && depth=1 && parentId=sid 的直接子会话')
})

test('0.3契约④b：liveChildSessionsOf 永不触碰 listDescendants（UI 直查面防线）', async () => {
  var ctx = {
    subagents: {
      listDescendants: function () { throw new Error('listDescendants 被 UI 直查面触碰（task-mx2vny9k 防线被破）') },
    },
    agents: {
      list: function () {
        return [
          { id: 'child-a', label: 'w1', session: { header: { origin: 'subagent', parentSession: SID } } },
          { id: 'child-b', session: { header: { origin: 'subagent', parentSession: SID } } }, // 无 label → 空串
          { id: 'fork-1', session: { header: { origin: 'side', parentSession: SID } } }, // 主 fork：origin≠subagent 排除
          { id: 'grand-1', session: { header: { origin: 'subagent', parentSession: 'child-a' } } }, // 孙代理排除
          { id: 'root-x', session: { header: { origin: 'subagent', parentSession: 'session-other' } } }, // 别家排除
        ]
      },
    },
  }
  var kids = await liveChildSessionsOf(ctx, SID)
  assert.deepEqual(kids, [
    { sessionId: 'child-a', id: 'child-a', label: 'w1' },
    { sessionId: 'child-b', id: 'child-b', label: '' },
  ], 'agents.list 活体过滤只收直接子代理（origin=subagent && parentSession=sid）')
})

test('0.3契约④c：hasChildDirectory 三级能力探测（listChildren/listDescendants/agents.list）', async () => {
  var hasChildDirectory = (await import('../lib/session.mjs')).hasChildDirectory
  assert.equal(hasChildDirectory({ subagents: { listChildren: function () {} } }), true, '旧宿主 listChildren 在位')
  assert.equal(hasChildDirectory({ subagents: { listDescendants: function () {} } }), true, '0.3 listDescendants 在位')
  assert.equal(hasChildDirectory({ agents: { list: function () {} } }), true, 'agents.list 兜底在位')
  assert.equal(hasChildDirectory({}), false, '无任何目录能力')
})

// ===== ⑤ sendMessage / interrupt 调用形状（0.3 d.ts：四参 / 两参 authority）=====
test('0.3契约⑤：sendMessage 四参与 interrupt 两参 authority 的全部调用点源码锚（防漂移）', async () => {
  var src = {
    dispatch: readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8'),
    rpc: readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8'),
    settle: readFileSync(new URL('../lib/settle.mjs', import.meta.url), 'utf8'),
  }
  // sendMessage(sender, targetId, content, options)——0.3 签名 sender 必须是活父 Agent（邻接校验）
  assert.match(src.dispatch, /subagents\.sendMessage\(parent, childId, \[\{ type: 'text', text: text \}\], \{ signal: makeSignal\(\) \}\)/, '续跑冷复活 sendMessage 四参形状')
  assert.match(src.rpc, /subagents\.sendMessage\(parent, childId, m\.content, \{ signal: makeSignal\(\) \}\)/, 'RPC 干预 sendMessage 四参形状')
  // interrupt(targetSessionId, authority: {kind:'ancestor', agent})——0.3 两参契约；
  // 逐行核对：每个 .interrupt( 调用行都必须带 `, { kind: 'ancestor', agent: X }` 尾参（任何回潮立即定位）。
  for (var k of Object.keys(src)) {
    var lines = src[k].split('\n')
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].indexOf('.interrupt(') < 0 || lines[i].trim().indexOf('//') === 0) continue
      assert.match(lines[i], /, \{ kind: 'ancestor', agent: [A-Za-z_$][\w$.\[\]]* \}/, k + '.mjs:' + (i + 1) + ' interrupt 调用必须保持两参 ancestor authority 形状（0.3 契约）')
    }
  }
})

// ===== ⑥ 事件订阅面 + timer/webServer/tools 消费形状（0.3 契约仍在位）=====
test('0.3契约⑥：agent/status / assistant-stream / agent/created 三订阅 + timer/webServer 消费锚点', async () => {
  var dispatchSrc = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  assert.match(dispatchSrc, /ctx\.on\('agent\/status', settle\.onAgentStatus\)/, 'agent/status 订阅（payload {agent,status}）')
  assert.match(dispatchSrc, /ctx\.on\('agent\/assistant-stream', hung\.onAssistantFrame\)/, 'assistant-stream 订阅（payload {agent,frame}）')
  assert.match(dispatchSrc, /ctx\.on\('agent\/created', onAgentCreated\)/, 'agent/created 订阅（serial 模式，payload {agent,source,signal}）')
  // timer：timeout(cb,ms)/timeout(ms)→Promise/interval(cb,ms) 三形态（0.3 Timer 服务签名逐字同款）
  var sessionSrc = readFileSync(new URL('../lib/session.mjs', import.meta.url), 'utf8')
  assert.match(sessionSrc, /timer\.timeout\(ms\)/, 'withTimeout 消费 timeout(ms) promise 形态')
  assert.match(dispatchSrc, /ctx\.timer\.timeout\(cb, ms\)/, '软超时臂消费 timeout(cb, ms) 回调形态')
  // webServer：register({kind:'exact', path, handler})（0.3 WebRoute 契约）
  var rpcSrc = readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8')
  assert.match(rpcSrc, /ctx\.webServer\.register\(\{\s*kind: 'exact',\s*path: '\/dsh-agent-board',\s*handler: async function/, 'webServer.register exact 路由形状')
})
