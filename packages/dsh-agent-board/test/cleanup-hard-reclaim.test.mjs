// dsh-agent-board — 看板关联子代理硬回收套件（task-mxwoibh7-2）
// 真实宿主包入口驱动（不绕过、不伪造宿主能力）：
//   · @deepseek-ai/dsh-subagent 的 SubagentRuntime —— listDescendants / retireCatalogChild（父边退役，dryRun 零追加）
//   · @deepseek-ai/dsh-tool-subagent-control 的真实 list_agents 工具 —— 证明「已收目标从真实列表消失」
//   · 真实 Session / 投影注册表 / catalog 追加（退役是纯 append，历史事件逐字保留）
// 只有契约不拥有的宿主服务用测试替身（sessions 查表、agents 注册表、sessionQuery、workingDirectory、
// tools、systemPrompt）——与宿主自带 catalog-retirement.test.mjs / list-agents-retirement.test.mjs 同款。
// 看板插件本体走真实 index.mjs apply + 真 RPC 路由（POST /dsh-agent-board → readBody → handler）。
// 覆盖：preview 零写 / 无 confirm 零写 / 全部安全闸与路径逃逸 / 旧宿主零删除 / 重验竞态 / 部分失败如实分项 /
//       cleanupLog 留痕 / 真实 listDescendants + list_agents 证明已收目标消失、活跃·当前血统·待输入·未落定目标保留。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createMockCtx } from './helpers/mock-ctx.mjs'
import * as plugin from '../index.mjs'
import { previewHardReclaim, runHardReclaim, lineageChainOf } from '../lib/cleanup.mjs'

var nodeRequire = createRequire(import.meta.url)
var TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
var CREATED_AT = 1700000000000
var RETIREMENT_TYPE = 'subagent/catalog-retirement'
var DAY = 86400000

// 宿主安装根：DSH_HOST_ROOT 显式指定优先，其次各平台 npm 全局根，最后本仓库 node_modules。
// 找不到 → 真实宿主用例整组跳过（绝不退化成自造退役能力）；包入口缺 retireCatalogChild 时用例会硬失败。
function findDshRoot() {
  var cands = []
  if (process.env.DSH_HOST_ROOT) cands.push(process.env.DSH_HOST_ROOT)
  if (process.env.APPDATA) cands.push(path.join(process.env.APPDATA, 'npm', 'node_modules', '@deepseek-ai', 'dsh'))
  if (process.env.HOME) cands.push(path.join(process.env.HOME, '.npm-global', 'lib', 'node_modules', '@deepseek-ai', 'dsh'))
  cands.push('/usr/local/lib/node_modules/@deepseek-ai/dsh', '/usr/lib/node_modules/@deepseek-ai/dsh')
  cands.push(path.resolve(TEST_DIR, '..', '..', '..', '..', 'node_modules', '@deepseek-ai', 'dsh'))
  for (var i = 0; i < cands.length; i++) {
    try {
      var pkg = JSON.parse(fs.readFileSync(path.join(cands[i], 'package.json'), 'utf8'))
      if (pkg && pkg.name === '@deepseek-ai/dsh') return cands[i]
    } catch (_) {}
  }
  return null
}

async function loadHostModules(root) {
  async function load(name) { return import(pathToFileURL(nodeRequire.resolve(name, { paths: [root] })).href) }
  var cordis = await load('@deepseek-ai/cordis')
  var sess = await load('@deepseek-ai/dsh-session')
  var data = await load('@deepseek-ai/dsh-session-data')
  var store = await load('@deepseek-ai/dsh-session-store')
  var proj = await load('@deepseek-ai/dsh-session-projection')
  var sub = await load('@deepseek-ai/dsh-subagent')
  var control = await load('@deepseek-ai/dsh-tool-subagent-control')
  return {
    Context: cordis.Context, Service: cordis.Service,
    SESSION_FORMAT_VERSION: sess.SESSION_FORMAT_VERSION, checkSessionLog: sess.checkSessionLog,
    ArraySessionData: data.ArraySessionData, SessionDataService: data.SessionDataService,
    Session: store.Session, SessionProjectionRegistry: proj.default,
    SubagentRuntime: sub.SubagentRuntime, controlApply: control.apply,
  }
}

var DSH_ROOT = findDshRoot()
var H = DSH_ROOT ? await loadHostModules(DSH_ROOT) : null
var REAL_HOST_SKIP = '未找到 @deepseek-ai/dsh 安装根（可设 DSH_HOST_ROOT 指定），真实宿主包入口用例跳过'
// 哨兵：包入口必须真的带 retireCatalogChild——缺了就是宿主能力缺失，用例硬失败而不是悄悄绕过
if (H && typeof H.SubagentRuntime.prototype.retireCatalogChild !== 'function') {
  throw new Error('真实包入口 SubagentRuntime.prototype.retireCatalogChild 缺失：宿主目录退役能力不可用')
}

// ===== 真实宿主（真实数据层 + 真实投影注册表 + 真实 ctx.subagents + 真实 list_agents）=====
async function createRealHost() {
  var Context = H.Context, Service = H.Service
  class MemorySessionData extends H.SessionDataService {
    async createData(header, options) {
      var log = H.checkSessionLog(header.id, header, options && options.seed, options && options.inheritedEventCount, 'snapshot')
      return new H.ArraySessionData(log, this)
    }
    async open() { throw new Error('本 harness 直接建 Session，不走 open') }
  }
  class WorkingDirectoryDouble extends Service { constructor(ctx) { super(ctx, 'workingDirectory') } }
  class SessionsDouble extends Service {
    constructor(ctx) { super(ctx, 'sessions'); this.byId = new Map() }
    get(id) { return this.byId.get(id) }
    list() { return Array.from(this.byId.values()) }
  }
  class AgentsDouble extends Service {
    constructor(ctx) { super(ctx, 'agents'); this.byId = new Map() }
    get(id) { return this.byId.get(id) }
    list() { return Array.from(this.byId.values()) }
  }
  // 休眠子的持久待处理输入面；calls/pendingOnCall/throwOnCall 用于「预览后状态变化」的竞态与部分失败剧本
  class SessionQueryDouble extends Service {
    constructor(ctx) { super(ctx, 'sessionQuery'); this.pending = {}; this.calls = 0; this.pendingOnCall = 0; this.throwOnCall = 0 }
    async observeSession(id) {
      this.calls++
      if (this.throwOnCall && this.calls === this.throwOnCall) throw new Error('child session is unreadable')
      var inbox = this.pending[id] || { 'next-turn': [], 'next-step': [] }
      if (this.pendingOnCall && this.calls === this.pendingOnCall) inbox = { 'next-turn': [{ id: 'queued' }], 'next-step': [] }
      return { projections: { values: { inbox: inbox } }, [Symbol.dispose]() {} }
    }
  }
  class ToolsDouble extends Service { constructor(ctx) { super(ctx, 'tools'); this.registered = [] } register(d) { this.registered.push(d) } }
  class SystemPromptDouble extends Service { constructor(ctx) { super(ctx, 'systemPrompt') } context() {} getContextOrder() { return 100 } }
  var ctx = new Context()
  ctx.plugin(MemorySessionData); ctx.plugin(H.SessionProjectionRegistry); ctx.plugin(WorkingDirectoryDouble)
  ctx.plugin(SessionsDouble); ctx.plugin(AgentsDouble); ctx.plugin(SessionQueryDouble); ctx.plugin(ToolsDouble); ctx.plugin(SystemPromptDouble)
  ctx.plugin(H.SubagentRuntime, { maxDepth: 1, maxActiveSubagents: 8 })
  await new Promise(function (r) { setTimeout(r, 50) })
  H.controlApply(ctx, { interrupt: false })
  var dataService = ctx.get('sessionData')
  var sessions = ctx.get('sessions')
  var agents = ctx.get('agents')
  var headers = {} // sessionPersistence 替身：id → header（parentSession 驱动血统链；体积走目录遍历）
  var host = {
    ctx: ctx, runtime: ctx.get('subagents'), sessions: sessions, agents: agents, query: ctx.get('sessionQuery'), headers: headers,
    listAgentsDef: ctx.get('tools').registered.filter(function (d) { return d.name === 'list_agents' })[0],
    drainCalls: 0,
    createSession: function (id) {
      var header = { version: H.SESSION_FORMAT_VERSION, id: String(id), createdAt: CREATED_AT, isSeeded: false }
      var s = H.Session.fromData(new H.ArraySessionData(H.checkSessionLog(String(id), header, undefined, 0, 'snapshot'), dataService), { mode: 'create' })
      sessions.byId.set(String(id), s)
      headers[String(id)] = { id: String(id) }
      return s
    },
    addChild: function (parent, childId, name, mode) {
      var data = { version: 3, childId: String(childId), childCreatedAt: CREATED_AT + 1, mode: mode || 'continuable', label: 'label-' + String(childId) }
      var nm = name === undefined ? String(childId) : name
      if (nm !== null) data.name = nm
      parent.append('subagent/catalog', data)
    },
    addAgent: function (session, status, nextTurn, nextStep) {
      var a = { id: session.id, session: session, status: status || 'idle', inbox: { nextTurn: nextTurn || [], nextStep: nextStep || [] } }
      agents.byId.set(a.id, a)
      return a
    },
  }
  return host
}

// ===== 插件接线：宿主能力取真实 runtime，其余（timer/tools/webServer/看板文件）取 mock-ctx =====
// opts.oldHost → ctx.subagents 只暴露旧宿主面（listChildren 在、listDescendants/retireCatalogChild 不在）。
function attachPlugin(host, env, opts) {
  opts = opts || {}
  var real = host.runtime
  var subFacade = real
  if (opts.oldHost) {
    subFacade = { listChildren: async function () { return [] } }
    ;['rootOf', 'capacityOf', 'namesOf', 'sendMessage', 'interrupt', 'selectModel', 'registerProvider', 'getProvider'].forEach(function (k) {
      if (typeof real[k] === 'function') subFacade[k] = real[k].bind(real)
    })
  }
  if (opts.listThrows) {
    subFacade = Object.create(real)
    subFacade.listDescendants = function () { return Promise.reject(new Error('catalog read failed')) }
  }
  env.ctx.subagents = subFacade
  env.ctx.agents = {
    currentInitiator: function () { return { id: env.actor } },
    list: function () { return host.agents.list() },
    get: function (id) { return host.agents.get(String(id)) },
    isOwnedBy: function () { return false },
  }
  var baseGet = env.ctx.get
  env.ctx.get = function (name) {
    if (name === 'sessionPersistence') return { stat: async function (id) { var h = host.headers[String(id)]; return h ? { header: h } : undefined } }
    if (name === 'subagents') return subFacade
    if (name === 'agents') return env.ctx.agents
    return baseGet.call(env.ctx, name)
  }
  // drainDescendants 哨兵：硬回收永不整树 drain
  var origDrain = real.drainDescendants
  real.drainDescendants = function () { host.drainCalls++; return origDrain.apply(real, arguments) }
  plugin.apply(env.ctx)
}

// ===== 盘面与断言助手 =====
function sessionDirOf(env, id) { return path.join(env.home, '.dsh', 'sessions', 'b1', String(id)) }
function projcachePathOf(env, id) { return path.join(env.home, '.dsh', 'storages', 'session_projcache', 'sessions', String(id) + '.json') }
function makeOnDisk(env, id) {
  var dir = sessionDirOf(env, id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), 'x'.repeat(1000))
  var pc = projcachePathOf(env, id)
  fs.mkdirSync(path.dirname(pc), { recursive: true })
  fs.writeFileSync(pc, 'y'.repeat(500))
  return { dir: dir, pc: pc }
}
function agedCard(id, runId, extra) {
  var c = { id: id, title: id, status: 'archived', archivedAt: new Date(Date.now() - 8 * DAY).toISOString(), runs: [{ id: runId, role: 'worker', outcome: 'completed' }] }
  if (extra) for (var k in extra) c[k] = extra[k]
  return c
}
async function seedBoard(env, tasks) {
  await env.rpc('create-task', { sessionId: env.sid, id: 'seed', title: 'seed', description: 'x' })
  env.patchBoard(function (d) { d.tasks = tasks })
}
function retirementEvents(session) { return session.snapshotEvents().filter(function (e) { return e.type === RETIREMENT_TYPE }) }
async function descendantIds(host, rootId) {
  var rows = await host.runtime.listDescendants(rootId)
  return rows.filter(function (r) { return r.kind === 'child' }).map(function (r) { return r.id })
}
async function listAgentNames(host, rootAgent) {
  var v = await host.listAgentsDef.execute({}, { agent: rootAgent, signal: new AbortController().signal, deferContext() {}, concludeTurn() {} })
  return v.agents.map(function (a) { return a.name })
}
function skipReasonOf(rep, id) {
  var hit = (rep.skipped || []).filter(function (s) { return s.id === id })[0]
  return hit ? hit.reason : null
}
function skipEntryOf(rep, id) { return (rep.skipped || []).filter(function (s) { return s.id === id })[0] }

// 一个最小场景：真实宿主 + 本板主会话（root，running）+ 插件 apply
async function scenario(opts) {
  var env = createMockCtx({ subagentHost: 'old' })
  var host = await createRealHost()
  var root = host.createSession(env.sid)
  var rootAgent = host.addAgent(root, 'running')
  attachPlugin(host, env, opts)
  return { env: env, host: host, root: root, rootAgent: rootAgent }
}

// ===== ① preview 零写：零删除、零退役追加；parentRefs 取自 listDescendants 的 parentId/path =====
test('[real-host] preview 零写：零删除 / 零退役追加 / parentRefs=parentId+path', { skip: !H && REAL_HOST_SKIP }, async function () {
  var s = await scenario()
  var env = s.env, host = s.host
  try {
    host.createSession('child-old')
    host.addChild(s.root, 'child-old')
    var disk = makeOnDisk(env, 'child-old')
    await seedBoard(env, [agedCard('t1', 'child-old')])
    var before = s.root.snapshotEvents()
    var pv = await env.rpc('cleanup-preview', { sessionId: env.sid })
    assert.equal(pv.ok, true)
    assert.equal(pv.executable, true, '真实包入口带 retireCatalogChild → 可执行')
    assert.deepEqual(pv.host, { retire: true, list: true })
    assert.equal(pv.total, 1)
    assert.deepEqual(pv.items[0].parentRef, { parentId: env.sid, path: 'child-old', depth: 1 }, 'parentRefs 来自 listDescendants 行')
    assert.ok(pv.items[0].bytes >= 1500, '体积=会话目录+projcache')
    assert.ok(fs.existsSync(disk.dir) && fs.existsSync(disk.pc), 'preview 后会话目录与 projcache 仍在')
    assert.deepEqual(s.root.snapshotEvents(), before, '父会话日志零追加（dryRun 不写）')
    assert.equal(retirementEvents(s.root).length, 0, '零退役事件')
    assert.deepEqual(await descendantIds(host, env.sid), ['child-old'], '真实 listDescendants 仍返回目标')
    assert.deepEqual(await listAgentNames(host, s.rootAgent), ['lead', 'child-old'], '真实 list_agents 未变')
    assert.equal(host.drainCalls, 0, '永不 drainDescendants')
  } finally { await env.cleanup() }
})

// ===== ④ 安全闸矩阵（preview）：每条稳定跳过原因各一例，零删除零退役 =====
test('[real-host] 安全闸矩阵：未落定任务/验收/歧义、卡龄、目录缺失、自身有子、external、父非活体、非法 id', { skip: !H && REAL_HOST_SKIP }, async function () {
  var s = await scenario()
  var env = s.env, host = s.host
  try {
    var plain = ['child-open-task', 'child-open-verif', 'child-open-esc', 'child-young', 'child-notarchived', 'child-ghost', 'child-kids', 'child-ext', 'child-mid', 'child-leaf']
    var sess = {}
    plain.forEach(function (id) { sess[id] = host.createSession(id); makeOnDisk(env, id) })
    host.createSession('child-kid')
    makeOnDisk(env, 'child-kid')
    host.createSession('child-nodir'); host.addChild(s.root, 'child-nodir') // 目录里在、盘上没有：悬空边
    host.addChild(s.root, 'child-open-task'); host.addChild(s.root, 'child-open-verif'); host.addChild(s.root, 'child-open-esc')
    host.addChild(s.root, 'child-young'); host.addChild(s.root, 'child-notarchived')
    host.addChild(s.root, 'child-kids'); host.addChild(sess['child-kids'], 'child-kid') // 目标自身仍有子代理目录
    host.addChild(s.root, 'child-ext', 'child-ext', 'external') // 非 continuable：宿主不可退役
    host.addChild(s.root, 'child-mid'); host.addChild(sess['child-mid'], 'child-leaf') // 孙代理：父不是活体 Agent
    var young = agedCard('t-young', 'child-young', { archivedAt: new Date(Date.now() - 3 * DAY).toISOString() })
    var notArchived = agedCard('t-notarch', 'child-notarchived', { status: 'resolved' })
    await seedBoard(env, [
      agedCard('t1', 'child-open-task'), { id: 't1b', title: 't1b', status: 'in-progress', claimedBy: 'child-open-task', runs: [] },
      agedCard('t2', 'child-open-verif'), { id: 't2b', title: 't2b', status: 'verifying', verifierRun: 'child-open-verif', runs: [] },
      agedCard('t3', 'child-open-esc'), { id: 't3b', title: 't3b', status: 'in-progress', escalation: { question: 'q', at: new Date().toISOString(), by: 'child-open-esc' }, runs: [] },
      young, notArchived,
      agedCard('t6', 'child-ghost'), agedCard('t7', 'child-kids'), agedCard('t8', 'child-ext'), agedCard('t9', 'child-leaf'),
      agedCard('t10', '../escape'), agedCard('t11', 'child-nodir'),
    ])
    var before = s.root.snapshotEvents()
    var pv = await env.rpc('cleanup-preview', { sessionId: env.sid })
    assert.equal(pv.ok, true)
    assert.equal(pv.executable, true)
    assert.equal(pv.total, 0, '全部被闸门拦下')
    assert.deepEqual(pv.items, [])
    assert.equal(skipReasonOf(pv, 'child-open-task'), 'open-task')
    assert.equal(skipReasonOf(pv, 'child-open-verif'), 'open-verification')
    assert.equal(skipReasonOf(pv, 'child-open-esc'), 'open-escalation')
    assert.equal(skipReasonOf(pv, 'child-young'), 'too-young')
    assert.equal(skipReasonOf(pv, 'child-notarchived'), 'not-archived')
    assert.equal(skipReasonOf(pv, 'child-ghost'), 'catalog-missing')
    assert.equal(skipReasonOf(pv, 'child-kids'), 'has-descendants')
    assert.equal(skipReasonOf(pv, 'child-ext'), 'not-continuable')
    assert.equal(skipReasonOf(pv, 'child-leaf'), 'parent-unavailable')
    assert.equal(skipReasonOf(pv, '../escape'), 'id-invalid')
    assert.equal(skipReasonOf(pv, 'child-nodir'), 'session-missing')
    assert.deepEqual(s.root.snapshotEvents(), before, 'preview 零退役追加')
    plain.concat(['child-kid']).forEach(function (id) { assert.ok(fs.existsSync(sessionDirOf(env, id)), id + ' 目录保留') })
    // confirm 也无目标可收 → 零写、不留痕
    var rep = await env.rpc('cleanup-run', { sessionId: env.sid, confirm: true })
    assert.equal(rep.ok, true)
    assert.equal(rep.note, '无可回收会话')
    assert.deepEqual([rep.deleted, rep.retired, rep.reclaimed], [0, 0, 0])
    assert.deepEqual(s.root.snapshotEvents(), before)
    assert.equal(env.board().cleanupLog, undefined)
    assert.equal(host.drainCalls, 0)
  } finally { await env.cleanup() }
})

// ===== ⑦ 旧宿主（ctx.subagents 无 retireCatalogChild）：preview executable:false；confirm 也零删除、不伪报列表缩短 =====
test('[real-host] 旧宿主无 retireCatalogChild：preview executable:false，confirm 零删除、不伪报列表缩短', { skip: !H && REAL_HOST_SKIP }, async function () {
  var s = await scenario({ oldHost: true })
  var env = s.env, host = s.host
  try {
    host.createSession('child-old')
    host.addChild(s.root, 'child-old')
    var disk = makeOnDisk(env, 'child-old')
    await seedBoard(env, [agedCard('t1', 'child-old')])
    var before = s.root.snapshotEvents()
    var pv = await env.rpc('cleanup-preview', { sessionId: env.sid })
    assert.equal(pv.ok, true)
    assert.equal(pv.executable, false, '旧宿主不可执行')
    assert.equal(pv.blocked, 'retirement-unsupported')
    assert.match(pv.blockedReason, /retireCatalogChild/)
    assert.deepEqual(pv.host, { retire: false, list: false })
    assert.equal(pv.total, 0)
    assert.deepEqual(pv.items, [])
    assert.equal(skipReasonOf(pv, 'child-old'), 'retirement-unsupported')
    var rep = await env.rpc('cleanup-run', { sessionId: env.sid, confirm: true })
    assert.equal(rep.ok, false, 'confirm:true 也拒绝')
    assert.equal(rep.executable, false)
    assert.equal(rep.blocked, 'retirement-unsupported')
    assert.match(rep.error, /未删除任何文件/)
    assert.deepEqual([rep.deleted, rep.retired, rep.reclaimed], [0, 0, 0])
    assert.ok(fs.existsSync(disk.dir) && fs.existsSync(disk.pc), '零删除')
    assert.deepEqual(s.root.snapshotEvents(), before, '零退役追加')
    assert.equal(retirementEvents(s.root).length, 0)
    assert.deepEqual(await descendantIds(host, env.sid), ['child-old'], '真实目录未变')
    assert.deepEqual(await listAgentNames(host, s.rootAgent), ['lead', 'child-old'], '真实 list_agents 未缩短（不伪报）')
    assert.equal(env.board().cleanupLog, undefined, '拒绝路径不留痕')
    assert.equal(host.drainCalls, 0)
  } finally { await env.cleanup() }
})

// ===== ⑧ 目录不可查 / 会话根不可读：preview 明确 blocked，run 零写 =====
test('[real-host] 目录不可查（listDescendants 抛错）与会话根不可读：blocked + 零写', { skip: !H && REAL_HOST_SKIP }, async function () {
  var s1 = await scenario({ listThrows: true })
  try {
    var env = s1.env, host = s1.host
    s1.host.createSession('child-old'); s1.host.addChild(s1.root, 'child-old')
    var disk = makeOnDisk(env, 'child-old')
    await seedBoard(env, [agedCard('t1', 'child-old')])
    var before = s1.root.snapshotEvents()
    var pv = await env.rpc('cleanup-preview', { sessionId: env.sid })
    assert.equal(pv.executable, false)
    assert.equal(pv.blocked, 'catalog-unavailable')
    assert.equal(pv.total, 0)
    var rep = await env.rpc('cleanup-run', { sessionId: env.sid, confirm: true })
    assert.equal(rep.ok, false)
    assert.equal(rep.blocked, 'catalog-unavailable')
    assert.ok(fs.existsSync(disk.dir) && fs.existsSync(disk.pc), '零删除')
    assert.deepEqual(s1.root.snapshotEvents(), before, '零退役追加')
    assert.deepEqual(await listAgentNames(host, s1.rootAgent), ['lead', 'child-old'])
  } finally { await s1.env.cleanup() }
  var s2 = await scenario()
  try {
    s2.host.createSession('child-old'); s2.host.addChild(s2.root, 'child-old') // 故意不建会话根目录
    await seedBoard(s2.env, [agedCard('t1', 'child-old')])
    var before2 = s2.root.snapshotEvents()
    var pv2 = await s2.env.rpc('cleanup-preview', { sessionId: s2.env.sid })
    assert.equal(pv2.executable, false)
    assert.equal(pv2.blocked, 'roots-unavailable')
    var rep2 = await s2.env.rpc('cleanup-run', { sessionId: s2.env.sid, confirm: true })
    assert.equal(rep2.ok, false)
    assert.equal(rep2.blocked, 'roots-unavailable')
    assert.deepEqual(s2.root.snapshotEvents(), before2, '零退役追加')
    assert.deepEqual(await listAgentNames(s2.host, s2.rootAgent), ['lead', 'child-old'])
  } finally { await s2.env.cleanup() }
})

// ===== ⑨ 纯函数闸门（不依赖宿主）：runHardReclaim 路径逃逸 / 能力缺失 / 父引用缺失 一律零写 =====
test('runHardReclaim：路径逃逸、非法 id、父引用缺失、宿主能力缺失 → 全部零写', async function () {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-hard-run-'))
  try {
    var sessionsRoot = path.join(tmp, 'sessions')
    var projcacheDir = path.join(tmp, 'projcache')
    fs.mkdirSync(path.join(sessionsRoot, 'b1'), { recursive: true })
    fs.mkdirSync(projcacheDir, { recursive: true })
    var outside = path.join(tmp, 'outside')
    fs.mkdirSync(outside, { recursive: true })
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'do-not-delete')
    var inside = path.join(sessionsRoot, 'b1', 'child-x')
    fs.mkdirSync(inside, { recursive: true })
    var calls = []
    var host = {
      agentOf: function (id) { return { id: id } },
      retireCatalogChild: async function (p, id, o) { var d = !!(o && o.dryRun); calls.push({ id: id, dryRun: d }); return { childId: id, dryRun: d, retired: !d, retirable: true } },
    }
    var roots = { sessions: sessionsRoot, projcacheDir: projcacheDir }
    var rep = await runHardReclaim([
      { id: 'evil', sessionDir: outside, projcachePath: null, parentRef: { parentId: 'p1', path: 'evil', depth: 1 } },
      { id: 'child-x', sessionDir: inside, projcachePath: null, parentRef: null },
      { id: '../evil', sessionDir: inside, projcachePath: null, parentRef: { parentId: 'p1', path: null, depth: 1 } },
      { id: 'child-x', sessionDir: inside, projcachePath: path.join(tmp, 'outside-pc.json'), parentRef: { parentId: 'p1', path: null, depth: 1 } },
      { id: 'child-nodir', sessionDir: null, projcachePath: null, parentRef: { parentId: 'p1', path: null, depth: 1 } },
    ], { roots: roots, host: host })
    assert.deepEqual([rep.deleted, rep.retired, rep.reclaimed], [0, 0, 0])
    assert.deepEqual(rep.skipped.map(function (x) { return x.id + ':' + x.reason }), ['evil:path-escape', 'child-x:catalog-missing', '../evil:id-invalid', 'child-x:path-escape', 'child-nodir:session-missing'])
    assert.deepEqual(calls, [], '零退役调用（先整体校验再删）')
    assert.ok(fs.existsSync(path.join(outside, 'keep.txt')), '桶外目录未被删')
    assert.ok(fs.existsSync(inside), '桶内目录同样未被删')
    // 宿主能力缺失（retireCatalogChild 不在）：整批零写
    var rep2 = await runHardReclaim([{ id: 'child-x', sessionDir: inside, projcachePath: null, parentRef: { parentId: 'p1', path: null, depth: 1 } }], { roots: roots, host: { agentOf: function () { return {} } } })
    assert.equal(rep2.skipped[0].reason, 'retirement-unsupported')
    assert.ok(fs.existsSync(inside), '能力缺失时零删除')
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

// ===== ⑩ 纯函数闸门：previewHardReclaim 的多父引用 / 血统 / 未结算 run / 父不可用 / diagnostic 行 =====
test('previewHardReclaim：多父引用、当前血统、未结算 run、父不可用、diagnostic 行的稳定原因', async function () {
  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-hard-pv-'))
  try {
    var sessionsRoot = path.join(tmp, 'sessions')
    fs.mkdirSync(path.join(sessionsRoot, 'b1'), { recursive: true })
    function row(id, parentId, kind) { return { kind: kind || 'child', id: id, parentId: parentId, depth: 1, path: id, mode: 'continuable', hasChildren: false } }
    fs.mkdirSync(path.join(sessionsRoot, 'b1', 'c-ok'), { recursive: true }) // 只有 c-ok 盘上有会话目录
    var rows = [row('c-multi', 'p1'), row('c-multi', 'p2'), row('c-anc', 'p1'), row('c-run', 'p1'), row('c-noparent', 'p9'), row('c-ok', 'p1'), row('c-diag', 'p1', 'diagnostic'), row('c-nodir', 'p1')]
    var headers = { root: { id: 'root', parentSession: 'c-anc' }, 'c-anc': { id: 'c-anc' } }
    var dryCalls = []
    var host = {
      listDescendants: async function () { return rows },
      statSession: async function (id) { return headers[id] ? { header: headers[id] } : undefined },
      agentOf: function (id) { return id === 'p1' ? { id: 'p1' } : undefined },
      retireCatalogChild: async function (p, id, o) { dryCalls.push({ id: id, dryRun: !!(o && o.dryRun) }); return { childId: id, dryRun: true, retired: false, retirable: true } },
    }
    var tasks = ['c-multi', 'c-anc', 'c-run', 'c-noparent', 'c-ok', 'c-diag', 'c-nodir'].map(function (id, i) { return agedCard('t' + i, id) })
    var pv = await previewHardReclaim(tasks, { sid: 'root', roots: { sessions: sessionsRoot, projcacheDir: path.join(tmp, 'pc') }, host: host, activeRunIds: { 'c-run': true } })
    assert.equal(pv.executable, true)
    assert.deepEqual(pv.items.map(function (x) { return x.id }), ['c-ok'])
    assert.deepEqual(pv.items[0].parentRef, { parentId: 'p1', path: 'c-ok', depth: 1 })
    assert.equal(skipReasonOf(pv, 'c-multi'), 'multi-parent')
    assert.equal(skipReasonOf(pv, 'c-anc'), 'current-lineage')
    assert.equal(skipReasonOf(pv, 'c-run'), 'running')
    assert.equal(skipReasonOf(pv, 'c-noparent'), 'parent-unavailable')
    assert.equal(skipReasonOf(pv, 'c-diag'), 'catalog-missing')
    assert.equal(skipReasonOf(pv, 'c-nodir'), 'session-missing')
    assert.deepEqual(dryCalls, [{ id: 'c-ok', dryRun: true }, { id: 'c-nodir', dryRun: true }], '只有通过前置闸门的目标才走宿主 dryRun；悬空边在盘面检查处被拦')
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

// ===== ⑪ 血统链：持久表优先、活体 header 兜底、环与异常截断 =====
test('lineageChainOf：持久表优先 / 活体兜底 / 环与异常截断', async function () {
  var chain = await lineageChainOf('a', {
    statSession: async function (id) { return { header: { id: id, parentSession: id === 'a' ? 'b' : (id === 'b' ? 'c' : undefined) } } },
    agentOf: function () { return undefined },
  })
  assert.deepEqual(chain, ['a', 'b', 'c'])
  var cyc = await lineageChainOf('x', {
    statSession: async function () { return undefined },
    agentOf: function (id) { return id === 'x' ? { session: { header: { parentSession: 'y' } } } : (id === 'y' ? { session: { header: { parentSession: 'x' } } } : undefined) },
  })
  assert.deepEqual(cyc, ['x', 'y'], '环截断不死循环')
  var boom = await lineageChainOf('z', { statSession: async function () { throw new Error('down') }, agentOf: function () { return undefined } })
  assert.deepEqual(boom, ['z'], '异常截断')
  assert.deepEqual(await lineageChainOf('n', null), ['n'], '无宿主能力 → 只含自身')
})

// ===== ⑤ 重验竞态：预览通过 → 执行前宿主 dryRun 复核拦下（零删除、零退役），其余目标照常回收 =====
test('[real-host] 重验竞态：预览后目标出现待处理输入 → 执行前复核拦下，零删除零退役', { skip: !H && REAL_HOST_SKIP }, async function () {
  var s = await scenario()
  var env = s.env, host = s.host
  try {
    var sess = {}
    ;['child-race', 'child-race2'].forEach(function (id) { sess[id] = host.createSession(id); host.addChild(s.root, id); makeOnDisk(env, id) })
    await seedBoard(env, [agedCard('t1', 'child-race'), agedCard('t2', 'child-race2')])
    var pv = await env.rpc('cleanup-preview', { sessionId: env.sid })
    assert.equal(pv.total, 2, '预览时两个目标都可回收')
    // 预览后状态变化：run 的「重算清单预检 + 执行前复核」各 1 次，第 3 次观察（=执行前复核）起 child-race 有待处理输入
    host.query.pendingOnCall = host.query.calls + 3
    var rep = await env.rpc('cleanup-run', { sessionId: env.sid, confirm: true })
    assert.equal(rep.ok, true)
    assert.deepEqual([rep.deleted, rep.retired, rep.reclaimed], [1, 1, 1])
    assert.deepEqual(rep.reclaimedIds, ['child-race2'])
    var sk = skipEntryOf(rep, 'child-race')
    assert.equal(sk.reason, 'pending-input')
    assert.equal(sk.phase, 'recheck', '拦在执行前复核（宿主 dryRun）')
    assert.ok(fs.existsSync(sessionDirOf(env, 'child-race')) && fs.existsSync(projcachePathOf(env, 'child-race')), '竞态目标零删除')
    assert.deepEqual(retirementEvents(s.root).map(function (e) { return e.data.childId }), ['child-race2'], '竞态目标零退役')
    var names = await listAgentNames(host, s.rootAgent)
    assert.ok(names.indexOf('child-race') >= 0, '真实 list_agents 仍保留竞态目标')
    assert.ok(names.indexOf('child-race2') < 0, '真实 list_agents 已不含已收目标')
    var log = env.board().cleanupLog
    assert.equal(log.length, 1)
    assert.deepEqual(log[0].skipped, [{ id: 'child-race', reason: 'pending-input', phase: 'recheck' }], 'cleanupLog 留痕竞态跳过项')
    assert.equal(host.drainCalls, 0)
  } finally { await env.cleanup() }
})

// ===== ⑤b 重算清单：预览后目标变为运行中 → confirm 重算时按 running 跳过，整批零写 =====
test('[real-host] 重算清单：预览后目标变为运行中 → confirm 重算时跳过，零写', { skip: !H && REAL_HOST_SKIP }, async function () {
  var s = await scenario()
  var env = s.env, host = s.host
  try {
    var child = host.createSession('child-live')
    host.addChild(s.root, 'child-live')
    makeOnDisk(env, 'child-live')
    await seedBoard(env, [agedCard('t1', 'child-live')])
    var pv = await env.rpc('cleanup-preview', { sessionId: env.sid })
    assert.equal(pv.total, 1)
    var before = s.root.snapshotEvents()
    host.addAgent(child, 'running') // 预览后：目标被拉起运行
    var rep = await env.rpc('cleanup-run', { sessionId: env.sid, confirm: true })
    assert.equal(rep.ok, true)
    assert.equal(rep.note, '无可回收会话')
    assert.deepEqual([rep.deleted, rep.retired, rep.reclaimed], [0, 0, 0])
    assert.equal(skipReasonOf(rep, 'child-live'), 'running')
    assert.ok(fs.existsSync(sessionDirOf(env, 'child-live')), '零删除')
    assert.deepEqual(s.root.snapshotEvents(), before, '零退役追加')
    assert.deepEqual(await listAgentNames(host, s.rootAgent), ['lead', 'child-live'])
    assert.equal(env.board().cleanupLog, undefined, '无目标可收 → 不留痕')
    assert.equal(host.drainCalls, 0)
  } finally { await env.cleanup() }
})

// ===== ⑥ 部分失败：目录已删但父边退役失败 → 计入 failed，不算完整回收，列表未缩短如实上报 =====
test('[real-host] 部分失败：父边退役失败 → failed 分项、reclaimed 不计、cleanupLog 留痕', { skip: !H && REAL_HOST_SKIP }, async function () {
  var s = await scenario()
  var env = s.env, host = s.host
  try {
    host.createSession('child-partial')
    host.addChild(s.root, 'child-partial')
    var disk = makeOnDisk(env, 'child-partial')
    await seedBoard(env, [agedCard('t1', 'child-partial')])
    var pv = await env.rpc('cleanup-preview', { sessionId: env.sid })
    assert.equal(pv.total, 1)
    // run：重算清单预检(+1) → 执行前复核(+2) → 真退役(+3)；真退役时子会话读不到 → 宿主抛错
    host.query.throwOnCall = host.query.calls + 3
    var rep = await env.rpc('cleanup-run', { sessionId: env.sid, confirm: true })
    assert.equal(rep.ok, true)
    assert.equal(rep.partial, true, '部分失败如实标记')
    assert.deepEqual([rep.deleted, rep.retired, rep.reclaimed], [1, 0, 0], '物理删了 1、退役 0、完整回收 0')
    assert.equal(rep.failed.length, 1)
    assert.equal(rep.failed[0].id, 'child-partial')
    assert.equal(rep.failed[0].reason, 'retire-failed')
    assert.deepEqual([rep.failed[0].deleted, rep.failed[0].retired], [true, false])
    assert.deepEqual(rep.reclaimedIds, [])
    assert.ok(!fs.existsSync(disk.dir) && !fs.existsSync(disk.pc), '目录与 projcache 已删')
    assert.equal(retirementEvents(s.root).length, 0, '父边未退役')
    assert.deepEqual(await listAgentNames(host, s.rootAgent), ['lead', 'child-partial'], '真实 list_agents 未缩短（如实）')
    var log = env.board().cleanupLog
    assert.equal(log.length, 1)
    assert.deepEqual([log[0].deleted, log[0].retired, log[0].reclaimed], [1, 0, 0])
    assert.deepEqual(log[0].ids, [], '留痕 ids 不含部分失败目标')
    assert.deepEqual(log[0].failed, [{ id: 'child-partial', reason: 'retire-failed', deleted: true, retired: false }])
    assert.equal(host.drainCalls, 0)
  } finally { await env.cleanup() }
})

// ===== ② 无 confirm：零写（不删、不退役、不留痕）=====
test('[real-host] 无 confirm：cleanup-run 零写', { skip: !H && REAL_HOST_SKIP }, async function () {
  var s = await scenario()
  var env = s.env, host = s.host
  try {
    host.createSession('child-old')
    host.addChild(s.root, 'child-old')
    var disk = makeOnDisk(env, 'child-old')
    await seedBoard(env, [agedCard('t1', 'child-old')])
    var before = s.root.snapshotEvents()
    var rep = await env.rpc('cleanup-run', { sessionId: env.sid })
    assert.equal(rep.ok, false, '无 confirm 拒绝')
    assert.match(rep.error, /confirm/)
    assert.deepEqual([rep.deleted, rep.retired, rep.reclaimed], [0, 0, 0])
    assert.ok(fs.existsSync(disk.dir) && fs.existsSync(disk.pc), '零删除')
    assert.deepEqual(s.root.snapshotEvents(), before, '零退役追加')
    assert.deepEqual(await listAgentNames(host, s.rootAgent), ['lead', 'child-old'], '列表未变')
    assert.equal(env.board().cleanupLog, undefined, '拒绝路径不写 cleanupLog')
    assert.equal(host.drainCalls, 0)
  } finally { await env.cleanup() }
})

// ===== ③ confirm：删目标子会话目录 + projcache → 退役精确父边；真实 listDescendants / list_agents 缩短 =====
// 保留项（活跃 running / 活体 idle / 待输入 / 当前血统 / 未落定 run）一个都不许动。
test('[real-host] confirm：完整回收后真实 listDescendants / list_agents 缩短，保留项不动', { skip: !H && REAL_HOST_SKIP }, async function () {
  var s = await scenario()
  var env = s.env, host = s.host
  try {
    var ids = ['child-old-a', 'child-old-b', 'child-running', 'child-idle', 'child-pending', 'session-fork', 'child-unsettled']
    var sess = {}
    ids.forEach(function (id) { sess[id] = host.createSession(id); host.addChild(s.root, id); makeOnDisk(env, id) })
    host.addAgent(sess['child-running'], 'running')
    host.addAgent(sess['child-idle'], 'idle')
    host.query.pending['child-pending'] = { 'next-turn': [{ id: 'queued' }], 'next-step': [] }
    host.headers[env.sid] = { id: env.sid, parentSession: 'session-fork' } // 当前会话血统：自身 + fork 祖先
    await seedBoard(env, [
      agedCard('t1', 'child-old-a'), agedCard('t2', 'child-old-b'), agedCard('t3', 'child-running'), agedCard('t4', 'child-idle'),
      agedCard('t5', 'child-pending'), agedCard('t6', 'session-fork'),
      agedCard('t7', 'child-unsettled', { runs: [{ id: 'child-unsettled', role: 'worker', outcome: 'running' }] }),
    ])
    var rootBefore = s.root.snapshotEvents()
    var childABefore = sess['child-old-a'].snapshotEvents()
    var childBBefore = sess['child-old-b'].snapshotEvents()
    var rep = await env.rpc('cleanup-run', { sessionId: env.sid, confirm: true })
    assert.equal(rep.ok, true)
    assert.equal(rep.executable, true)
    assert.equal(rep.partial, false, '无部分失败')
    assert.deepEqual([rep.deleted, rep.retired, rep.reclaimed], [2, 2, 2], '物理删除 2 / 父边退役 2 / 完整回收 2')
    assert.deepEqual(rep.reclaimedIds, ['child-old-a', 'child-old-b'])
    assert.deepEqual(rep.deletedIds, ['child-old-a', 'child-old-b'])
    assert.deepEqual(rep.failed, [])
    // 保留项的稳定跳过原因
    assert.equal(skipReasonOf(rep, 'child-running'), 'running')
    assert.equal(skipReasonOf(rep, 'child-idle'), 'active')
    assert.equal(skipReasonOf(rep, 'child-pending'), 'pending-input')
    assert.equal(skipReasonOf(rep, 'session-fork'), 'current-lineage')
    assert.equal(skipReasonOf(rep, 'child-unsettled'), 'not-settled')
    // 物理删除只落在两个目标上
    assert.ok(!fs.existsSync(sessionDirOf(env, 'child-old-a')) && !fs.existsSync(projcachePathOf(env, 'child-old-a')), '目标 a 目录 + projcache 已删')
    assert.ok(!fs.existsSync(sessionDirOf(env, 'child-old-b')) && !fs.existsSync(projcachePathOf(env, 'child-old-b')), '目标 b 目录 + projcache 已删')
    ;['child-running', 'child-idle', 'child-pending', 'session-fork', 'child-unsettled'].forEach(function (id) {
      assert.ok(fs.existsSync(sessionDirOf(env, id)) && fs.existsSync(projcachePathOf(env, id)), id + ' 盘面保留')
    })
    // 退役是纯 append：父日志只多两条退役事件，历史事件逐字保留；子会话自己的日志一字未动（不碰压缩历史）
    var rootAfter = s.root.snapshotEvents()
    assert.deepEqual(rootAfter.slice(0, rootBefore.length), rootBefore, '父会话历史事件逐字保留')
    assert.equal(rootAfter.length, rootBefore.length + 2, '只追加两条退役事件')
    assert.deepEqual(retirementEvents(s.root).map(function (e) { return e.data }), [{ version: 1, childId: 'child-old-a' }, { version: 1, childId: 'child-old-b' }])
    assert.deepEqual(sess['child-old-a'].snapshotEvents(), childABefore, '目标子会话自身日志未被改写')
    assert.deepEqual(sess['child-old-b'].snapshotEvents(), childBBefore)
    // 真实目录与真实 list_agents 同步缩短
    assert.deepEqual(await descendantIds(host, env.sid), ['child-running', 'child-idle', 'child-pending', 'session-fork', 'child-unsettled'])
    assert.deepEqual(await listAgentNames(host, s.rootAgent), ['lead', 'child-running', 'child-idle', 'child-pending', 'session-fork', 'child-unsettled'])
    // cleanupLog 分项留痕
    var log = env.board().cleanupLog
    assert.equal(log.length, 1)
    assert.deepEqual([log[0].deleted, log[0].retired, log[0].reclaimed], [2, 2, 2])
    assert.deepEqual(log[0].ids, ['child-old-a', 'child-old-b'], '留痕 ids 只记完整回收目标')
    assert.deepEqual(log[0].failed, [])
    assert.deepEqual(log[0].skipped.map(function (x) { return x.id }).sort(), ['child-idle', 'child-pending', 'child-running', 'child-unsettled', 'session-fork'])
    assert.equal(host.drainCalls, 0, '永不 drainDescendants')
  } finally { await env.cleanup() }
})
