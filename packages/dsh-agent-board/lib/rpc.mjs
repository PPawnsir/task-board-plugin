// dsh-agent-board — RPC 与工具接线层（lib/rpc.mjs）
// createRpc(ctx, state, deps)：task_* 工具注册（cordis tools 契约）+ client↔host RPC 方法表 +
// POST /dsh-agent-board 路由。工具名 / RPC 方法名 / 参数与返回体形态全部保持原契约（纯搬迁）。
// 零外部依赖：link: 安装的包从真实路径解析，裸 import '@deepseek-ai/dsh-tools'
// 会解析失败（ERR_MODULE_NOT_FOUND）。defineTool 本体只是 校验+包装 出
// {name, description, parameters, output, execute} 普通对象，这里内联等价实现。
// parameters 已是完整 JSON Schema，原样透传；output 透传 schema+render。
import * as core from './core.mjs'
import path from 'node:path'
import fsNode from 'node:fs'
import { findRunLog, readLogBytes, readLogFrames, aggregateUsageSummary, readMainWindowUsage, buildScoreboard, modelPerfHint, qualityChangeHints } from './usage.mjs'
import { TASK_SIZE_CONTRACT, PIPELINE_SCENE_CONTRACT, SIZE_TIER_SAMPLES, DECOMPOSE_STRATEGIES, withSplitHint, pushRejectLesson, pushArbitrationLesson } from './policy.mjs'
import { makeMsg } from './notify.mjs'
import { computeHealthHints, computeRuntimeHealthHints } from './health.mjs'
import { isFullSessionId, isRootSessionHeader, childSessionsOf, liveChildSessionsOf } from './session.mjs' // 幻影板防线 + fork/seed 判根同源口径 + 子会话目录统一源（恢复/哨兵/终止核验面，rc.5 迁移 task-mwzzub2w）+ 活体目录（UI list-children 直查面，task-mx2vny9k 挂起根修）
import { previewHardReclaim, runHardReclaim } from './cleanup.mjs' // 看板关联子代理硬回收（task-mxwoibh7-2：dry-run → confirm）
import { HUNG_SUSPECT_REARM_MS } from './hung.mjs' // 「继续观察」豁免防抖窗（与疑似阈值同值，task-mvxmxkq1）
const { ah, isb, gsb, gpt, vt, validateDeps, classifyPipeline, cfg, claimCheck, claimApply, resolveApply, verifyApply, lateVerdictApply, verdictErr, rejectionReasonErr, lateNoticeFp, archiveApply, cancelApply, maybeAutoCloseParent, PRIO_RANK, touchesConflict, holdsFiles, boardHome, aggregateChildStats, createTaskWarnings, epicPrecheck, epicPrecheckNote, attachContextSuggestions, REJECT_REDISPATCH_HINT, tasksHash, normalizeHooks, mergeHooks, pushRejection, normalizeUserTest, draftLint, appendDispatchWarning, TASK_SIZES, opsLogLine } = core

function defineTool(options) {
  var userExecute = options.execute
  var userRender = options.output && options.output.render
  return {
    name: options.name,
    description: options.description,
    parameters: options.parameters,
    output: {
      schema: options.output.schema,
      render: userRender ? function (args, value) { return userRender(args, value) } : undefined,
    },
    execute: function (args, exec) { return userExecute(args, exec) },
  }
}

    function jo() { return { schema: { type: 'object', additionalProperties: true }, render: function (a, v) { return [{ type: 'text', text: JSON.stringify(v, null, 2) }] } } }
    // touches（文件级排他声明）归一化：非字符串项过滤掉，空数组 = 不声明（无锁语义）。
    // 上限 20 条，与 contextFiles 上限一致，防止 prompt/看板文件被超长清单撑爆。
    function normTouches(v) { return Array.isArray(v) ? v.filter(function (x) { return typeof x === 'string' && x.trim() }).slice(0, 20).map(function (x) { return x.trim() }) : [] }
    // cwd/worktree 写入门禁（task-mx3p7r74）：core 负责纯路径归一，本层只补真实磁盘边界。
    // 不自动创建目录/worktree；空值由原调用方解释为「未指定/清除」，保持旧父目录继承行为。
    function validateTaskCwd(raw) {
      var n = core.normalizeTaskCwd(raw)
      if (n.error || !n.cwd) return n
      try { if (!fsNode.statSync(n.cwd).isDirectory()) return { error: 'cwd 不是目录: ' + n.cwd } }
      catch (e) { return { error: 'cwd ' + (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR') ? '不存在' : '不可访问') + ': ' + n.cwd } }
      return n
    }

    // ===== 思考等级元数据（task-mwkbm37s）：enumModels 逐模型补 llm.resolveModelInfo 拿 reasoning =====
    // 宿主契约（dsh-llm）：resolveModelInfo(provider, model) → LlmResolvedModelInfo，其中 reasoning =
    // { efforts: [{id, name, description?}...], defaultEffort? }——每个模型支持哪几档思考等级、默认哪档，
    // 宿主自己知道，不用手填。本层只读透出：list-models 每个模型对象加 efforts: string[]（可用档位 id
    // 清单，模型不支持思考等级时空数组）与 defaultEffort: string（默认档，缺席/空则省略）。
    // 进程级缓存（模块级 Map）：模型目录不常变（宿主 llm/models-updated 才变），list-models 与
    // set-board-config/cardModelErr 校验共用 enumModels，缓存把逐模型异步调用摊薄到进程生命周期一次。
    // 值语义：{efforts, defaultEffort}（已解析，efforts 可为空=模型不支持）；Map 缺键=未缓存。
    var REASONING_INFO_CACHE = new Map()
    // 单模型 reasoning 解析（纯读宿主元数据，enumModels 并行调用）：成功（含模型不支持=reasoning
    // 缺席/efforts 空）→ 归一值入缓存并返回；resolveModelInfo 抛错 → 返回 null 且**不入缓存**
    // （调用方降级该模型 efforts 空数组，下次枚举可重试——瞬态失败不粘死）。
    // 归一纪律：efforts 只收非空 string id（宿主 dsh-llm 已做过唯一性校验，这里只做形态防御）；
    // defaultEffort 仅非空 string 透出，否则视同缺席。
    async function resolveReasoningInfo(llm, providerId, modelId) {
      var key = providerId + '/' + modelId
      if (REASONING_INFO_CACHE.has(key)) return REASONING_INFO_CACHE.get(key)
      try {
        var info = await llm.resolveModelInfo(providerId, modelId)
        var reasoning = info && info.reasoning
        var efforts = []
        var defaultEffort = ''
        if (reasoning && Array.isArray(reasoning.efforts)) {
          for (var i = 0; i < reasoning.efforts.length; i++) {
            var e = reasoning.efforts[i]
            if (e && typeof e.id === 'string' && e.id) efforts.push(e.id)
          }
          if (typeof reasoning.defaultEffort === 'string' && reasoning.defaultEffort) defaultEffort = reasoning.defaultEffort
        }
        var val = { efforts: efforts, defaultEffort: defaultEffort }
        REASONING_INFO_CACHE.set(key, val)
        return val
      } catch (_) {
        return null // 单模型失败降级：不入缓存（下次枚举可重试）
      }
    }

export function createRpc(ctx, state, deps) {
    // deps：session/store/notify/dispatch 各模块公共 API（index.mjs 接线注入）
    var getActorId = deps.getActorId, resolveRoot = deps.resolveRoot, toolSessionId = deps.toolSessionId, rpcSessionId = deps.rpcSessionId
    // ===== GUI RPC 操作者回退（task-mv493xjs，巡检次生观察①）=====
    // 面板 HTTP RPC 没有 agent 调用栈（currentInitiator 为空），getActorId() 落 'unknown'，
    // 流转轨迹 actor 列就显示 unknown。GUI rpc 助手（kernel.js）必带 sessionId 入参，
    // 这里回退到 rpcSessionId(args)（显式 sessionId 优先，缺失时退化解为 actor 归一值），
    // 历史行 actor 落真实会话身份。工具通道（task_*）有真实 initiator，不走本回退。
    function rpcActor(args) { var a = getActorId(); if (a && a !== 'unknown') return a; return rpcSessionId(args) }
    var rootForSession = deps.rootForSession, deriveWorkMode = deps.deriveWorkMode, runsFor = deps.runsFor
    var rt = deps.rt, mutateLocked = deps.mutateLocked
    // 续跑资格判定（task-mv6c7cbo）：doIntervene 无活跃 rec 时细分「续跑窗口 / 真无 run」。
    // 与 dispatch 同一函数（createDispatch 返回体透出，index.mjs 接线注入），不另写第二套口径；
    // 老宿主/测试桩未注入时退化空函数——claimedBy 窗口判定仍可命中，语义只降不炸。
    var resumeTarget = typeof deps.resumeTarget === 'function' ? deps.resumeTarget : function () { return '' }
    // 主窗口消耗（task-muwsol23）：测试可注入临时日志根；生产 undefined → findRunLog 回退 ~/.dsh/sessions
    var sessionsRoot = (typeof deps.sessionsRoot === 'string' && deps.sessionsRoot) ? deps.sessionsRoot : undefined
    // ===== 已结算会话清理（task-mv2131cz）：路径根 + 活跃/血统保护集 =====
    // 会话日志与 projcache 布局（与 usage.mjs findRunLog 同源）：~/.dsh/sessions/<bucket>/<id>/、
    // ~/.dsh/storages/session_projcache/sessions/<id>.json；注册表索引 ~/.dsh/storages/session_projcache.json
    // 是宿主托管（version/seq 结构），**不清理**（残留形态见 README「存储清理」小节）。
    var cleanupRoots = {
      sessions: path.join(boardHome(), 'sessions'),
      projcacheDir: path.join(boardHome(), 'storages', 'session_projcache', 'sessions'),
    }
    // 体积估算主源（task-mv39ag1e）：官方 SessionPersistenceSnapshot.sizeBytes——stat(id) 只读元数据
    // （不读事件日志、不取写所有权，preview 零副作用不破），替代逐会话目录递归（消全量预览 ~340ms 同步 IO）。
    // 老宿主/测试桩无 sessionPersistence → statSession=null → cleanup 层回退目录遍历（双轨降级不炸）。
    var cleanupSp = ctx.get && ctx.get('sessionPersistence')
    var statSession = (cleanupSp && typeof cleanupSp.stat === 'function') ? function (id) { return cleanupSp.stat(id) } : null
    // 硬回收宿主适配（task-mxwoibh7-2）：能力探测 + 精确活体父 Agent + 宿主 dryRun/退役，只经 ctx.subagents/ctx.agents。
    // 旧宿主无 retireCatalogChild → retireSupported=false：preview 报 executable:false，run 在任何 rm 之前拒绝
    // （只删子会话文件不会让 list_agents 变短，绝不伪报列表缩短）。宿主退役要求**精确活体父 Agent**
    // （agents.get(parent.id) === parent），故 agentOf 直接回传 ctx.agents.get 的同一对象。
    var cleanupSubs = ctx.subagents || {}
    var cleanupRetireOk = typeof cleanupSubs.retireCatalogChild === 'function'
    var cleanupListOk = typeof cleanupSubs.listDescendants === 'function'
    var cleanupHost = {
      retireSupported: cleanupRetireOk,
      listSupported: cleanupListOk,
      statSession: statSession,
      agentOf: function (id) { try { return (ctx.agents && typeof ctx.agents.get === 'function') ? ctx.agents.get(String(id)) : undefined } catch (_) { return undefined } },
      // 能力缺失时两个调用面必须是 null（不是恒真函数）——cleanup.mjs 以 typeof 判定可否执行
      listDescendants: cleanupListOk ? function (rootId) { return Promise.resolve().then(function () { return cleanupSubs.listDescendants.call(cleanupSubs, rootId) }) } : null,
      retireCatalogChild: cleanupRetireOk ? function (parentAgent, childId, o) { return Promise.resolve().then(function () { return cleanupSubs.retireCatalogChild.call(cleanupSubs, parentAgent, childId, o || {}) }) } : null,
    }
    // 未结算 run（内存活跃表）：这些会话 id 一律不回收（预览与执行同一口径；活体/血统/未落定引用在 cleanup.mjs 硬闸门）
    function cleanupActiveRunIds(sid) {
      var s = {}
      try {
        var tbl = runsFor(sid) || {}
        for (var k in tbl) { var rec = tbl[k]; if (rec && !rec.settled && rec.id) s[String(rec.id)] = true }
      } catch (_) {}
      return s
    }
    function cleanupViewOpts(sid, d) {
      return { sid: sid, roots: cleanupRoots, retentionDays: cfg(d).cleanupRetentionDays, statSession: statSession, host: cleanupHost, activeRunIds: cleanupActiveRunIds(sid) }
    }
    var maybeNotify = deps.maybeNotify, notifyTaskDone = deps.notifyTaskDone
    var notifyLateReject = (typeof deps.notifyLateReject === 'function') ? deps.notifyLateReject : null // 迟到驳回 err 级通知（未接线 → 静默跳过）
    var notifyLateApprove = (typeof deps.notifyLateApprove === 'function') ? deps.notifyLateApprove : null // 迟到复核 notice 级通知（三连根修②，未接线 → 静默跳过）
    var spawnOneShot = deps.spawnOneShot, accumulateRunUsage = deps.accumulateRunUsage, readContextPack = deps.readContextPack
    // 手动终止的 run 关账（outcome:'terminated'，task-mv1pqy27 死结窗口根修）：与状态无关，
    // 凡 terminate 命中该卡的 run 就关。未注入（老宿主/测试桩）→ 静默跳过，行为与改造前逐字一致。
    var closeRunHistory = (typeof deps.closeRunHistory === 'function') ? deps.closeRunHistory : function () {}
    // 上报通道的 run 收尾（task-muwkhqf8）：board_report/board_verdict 推进任务落定后，对当前 continuable
    // Worker rec 补做「关 run 结局 + usage 落账 + 摘超时臂」。未接线（老宿主/测试桩）→ 静默跳过，
    // 行为与本次改造前逐字一致（那时本来就没人做这件事）。
    var reportRunSettled = (typeof deps.reportRunSettled === 'function') ? deps.reportRunSettled : null
    // 上报即收尾的统一调用点：失败只记日志、绝不影响工具返回值（收尾是附加动作，工具通道的结果已落定）。
    function settleReportedRun(taskId) {
      if (!reportRunSettled) return Promise.resolve(false)
      return Promise.resolve(reportRunSettled(toolSessionId(), taskId, { outcome: 'completed' }))
        .catch(function (e) { console.error('[task-board] 上报通道 run 收尾失败 (task ' + taskId + '):', String(e)); return false })
    }
    var pushSysNote = deps.pushSysNote, sessionCwd = deps.sessionCwd // 调研门禁③：epic 发布预检的投递通道与路径解析根
    // 僵尸 epic 出清（反馈 n-mutma3mmwceq）：archive 门禁的活性判定由 index.mjs 接线注入
    // （runsFor(sid)[taskId] 存在且 !settled 即活跃）。未注入时按「有活跃 run」兜底——
    // 保守保持旧门禁行为（in-progress 一律拒归档），绝不因缺依赖误放走在跑的任务。
    var hasActiveRun = typeof deps.hasActiveRun === 'function' ? deps.hasActiveRun : function () { return true }
    // ===== 活跃 run 判定（验收时序三洞 ①②，用户 n-mv0ebretgv1o）=====
    // 口径：内存活跃表（runsFor）是「仍活着」的权威信号（未 settled）；卡面 runs 留档（outcome 仍
    // running 且无 endedAt、且 id 匹配当前认领位 claimedBy/verifierRun）是持久化兜底（内存表丢失/重启后）。
    // 只匹配「当前认领位」：手动终止/重派会把认领位换新，旧 run 的 running 留档不再被误判为活跃。
    // 返回 { role, id } 或 null。role 归一 verifier/worker（hook run 走 verifierRun 位，但归档/验收
    // 竞态只关心 worker/verifier 两族；未知角色按 worker 兜底文案）。
    function activeRunOf(sid, t) {
      var rec = runsFor(sid)[t.id]
      if (rec && !rec.settled) return { role: rec.role === 'verifier' ? 'verifier' : 'worker', id: String(rec.id) }
      var trs = Array.isArray(t.runs) ? t.runs : []
      function liveEntry(runId, role) {
        if (!runId || runId === 'spawn-pending') return null
        for (var i = trs.length - 1; i >= 0; i--) {
          var r = trs[i]
          if (r && r.role === role && String(r.id) === String(runId) && (!r.outcome || r.outcome === 'running') && !r.endedAt) return r
        }
        return null
      }
      if (liveEntry(t.verifierRun, 'verifier')) return { role: 'verifier', id: String(t.verifierRun) }
      if (liveEntry(t.claimedBy, 'worker')) return { role: 'worker', id: String(t.claimedBy) }
      return null
    }
    // 迟到驳回 healthHint 落点（内存心跳，sticky——host 重启才清）：board_verdict 迟到驳回分支写
    function markLateRejectHealth(sid, taskId) {
      if (!state.poolHealth) state.poolHealth = {}
      var ph = state.poolHealth[sid] || (state.poolHealth[sid] = { bornAt: Date.now() })
      ph.lateRejectNote = { taskId: taskId, at: Date.now() }
    }
    // 迟到通知同指纹去重（三连根修③，task-mvf7nve8）：指纹（taskId+by+verdict）记入
    // poolHealth[sid].lastLateNotice（sticky 内存级），已投过返回 false——同一结论经 RPC+
    // settle 兜底+模型重调多次落账时零重复通知。
    function lateNoticeOnce(sid, t) {
      if (!state.poolHealth) state.poolHealth = {}
      var ph = state.poolHealth[sid] || (state.poolHealth[sid] = { bornAt: Date.now() })
      var fp = lateNoticeFp(t)
      if (ph.lastLateNotice === fp) return false
      ph.lastLateNotice = fp
      return true
    }
    // 终止未生效 healthHint 落点（terminate 假杀根修②，task-mv8jfu1v，事故实证 n-mv8cfndmvfcv）：
    // doTerminate 的 interrupt 抛错/无中断能力/补杀核验未过时写。与 lateRejectNote 同款 sticky——
    // 僵尸 Worker 继续写盘是进行中的数据安全事故，亮到人来处理（host 重启才清）。
    function markTerminateFailHealth(sid, taskId, childId) {
      if (!state.poolHealth) state.poolHealth = {}
      var ph = state.poolHealth[sid] || (state.poolHealth[sid] = { bornAt: Date.now() })
      ph.terminateFailNote = { taskId: taskId, childId: String(childId || ''), at: Date.now() }
    }
    // archive 门禁（archive-task RPC 与 task_archive 工具同一口径，返回错误串或 null 放行）：
    //   任一 run（含 verifier）仍活跃（outcome running 且无 endedAt / 内存表未 settled）→ 拒绝（先查，宁拦勿漏）
    //   resolved / cancelled         → 放行（既有行为）
    //   in-progress 且无活跃 run     → 放行（parentKick 僵尸态出清：direct epic 被
    //     parentKickOnDispatch 推进到 in-progress 后子任务已归档、无 run、claimedBy=null，
    //     此前 archive（非 resolved/cancelled）与 resolve（not claimed by you）双拒，
    //     只能 resetToPending→delete 三段舞）
    //   in-progress 有活跃 run / 其余状态 → 拒绝
    function archiveErr(sid, t) {
      var act = activeRunOf(sid, t)
      if (act) return '有活跃 run（' + (act.role === 'verifier' ? 'verifier ' : 'worker ') + act.id + ' 仍在跑），等它落定或先 terminate'
      if (t.status === 'resolved' || t.status === 'cancelled') return null
      if (t.status === 'in-progress' && !hasActiveRun(sid, t.id)) return null
      return 'cannot archive'
    }
    // 共享状态别名（本体由 index.mjs apply 统一构建并逐模块注入）
    var teamModeCache = state.teamModeCache
    var feedbackCache = state.feedbackCache
    var epicSplitCache = state.epicSplitCache
    // 主窗口消耗增量尾读缓存（task-muwsol23）：本体在 index.mjs state 构建；测试桩 state 缺字段时就地补
    if (!state.mainWindowUsageCache) state.mainWindowUsageCache = {}
    // 记分卡聚合缓存（task-muxhtgh9 卡2）：与 mainWindow 尾读缓存并列；sid → { taskCount, stamp, recs }
    if (!state.scoreboardCache) state.scoreboardCache = {}
    // 运行时健康自检心跳表（task-muxhrkbg）：本体在 index.mjs state 构建；测试桩缺字段时就地补
    if (!state.poolHealth) state.poolHealth = {}
    // RPC handlers 表必须在最前面初始化：后面的 handle(...) 调用依赖它（var 只提升声明不提升赋值）
    var handlers = state.handlers
    function handle(method, fn) { handlers[method] = fn }

    // ===== 调研门禁③配套：epic 发布预检 =====
    // 路径存在性判定：相对路径按「该会话工作区」解析（不靠进程 cwd）；
    // existsSync 同步轻量，只在 publish 时跑一遍（每子任务 ≤20 条路径，不读全文）。
    // 注意：这是**唯一**还按会话工作区解析路径的地方（派发侧预研清单已不读盘，见 dispatch.readContextPack）。
    function existsInSession(sid) {
      var cwd = typeof sessionCwd === 'function' ? sessionCwd(sid) : ''
      return function (p) { try { return fsNode.existsSync(path.isAbsolute(p) ? p : (cwd ? path.join(cwd, p) : p)) } catch (_) { return false } }
    }
    // 起草 lint 的 IO 注入（双仓库歧义读盘）：root=看板工作区（ownerCwd 优先，回退 sessionCwd），
    // subdirs=root 下直接子目录名（readdirSync + isDirectory 过滤），dirExists=判目录存在。
    // 读不到/异常一律按空处理（lint 是软提示，宁缺勿误报，绝不能因 IO 抛异常阻断建卡）。
    function draftLintIo(sid, ownerCwd) {
      var cwd = typeof sessionCwd === 'function' ? sessionCwd(sid) : ''
      var root = String(ownerCwd || cwd || '')
      var subdirs = []
      if (root) {
        try {
          subdirs = fsNode.readdirSync(root, { withFileTypes: true })
            .filter(function (e) { return e && e.isDirectory() })
            .map(function (e) { return e.name })
        } catch (_) { subdirs = [] }
      }
      return {
        root: root,
        subdirs: subdirs,
        dirExists: function (p) {
          if (!p) return false
          try { return fsNode.existsSync(p) && fsNode.statSync(p).isDirectory() } catch (_) { return false }
        }
      }
    }
    // 预检有缺失才 pushSysNote 汇总给主窗口；全部有材料不打扰（响应体同样不挂字段）。锁外调用，不拖长写锁。
    function afterPublishPrecheck(sid, taskId, result) {
      var pre = result && result.ok && result.epicPrecheck
      if (!pre || !pre.missing || !pre.missing.length) return
      if (typeof pushSysNote === 'function') pushSysNote(sid, epicPrecheckNote(pre), taskId)
    }

    // ===== hooks（史诗 hooks=agent run）只许主窗口设置 =====
    // 工具任务链早已有「看板管理工具仅主窗口可用」门禁（resolveRoot(actor) === actor），这里单独再拦一道：
    // hooks 是高权限入口（会 spawn 真的 agent run 去动代码/跑收口），RPC 通道同样只放行主窗口。
    var HOOKS_MAIN_ONLY = 'hooks 仅主窗口可设（子代理无 hooks 权限）'
    function hooksDenied(actor) { return resolveRoot(actor) !== actor }
    // hooks 浅校验 + 与既有值浅合并；返回 { hooks } 或 { error }（口径唯一在 core.normalizeHooks）。
    // 传 hooks=null 表示整体清除；传 { pre: null } 表示只撤 pre 点位；未提交的点位保留原值。
    function applyHooks(target, incoming) {
      var n = normalizeHooks(incoming)
      if (n.error) return n
      var merged = mergeHooks(target.hooks, n.hooks)
      if (Object.keys(merged).length) target.hooks = merged
      else delete target.hooks
      return { ok: true }
    }

    // ===== touches 更新通道（task-mvxw7hn5）：锁声明替换式更新，主窗口/GUI 专享·生命周期保护 =====
    // 归一化口径与 create-task 同款（normTouches：非字符串过滤 + trim + 上限 20；空数组=清除声明
    // 回「无锁」态）。生命周期门禁（主窗口 2026-11-01 拍板）：
    //   · draft/pending/blocked/cancelled/resolved（未持锁态：规划期纠正权 + 落定后修正权）→ 可直改；
    //   · in-progress/verifying（持锁运行态）→ **主窗口也不可**直改——此阶段边界由 Worker 以实际
    //     覆盖面申报为准（board_report escalate → task_arbitrate expandTouches 既有通道）；
    //     verifying 态过窄/过宽由 Verifier 在验收意见里点名，主窗口落定后再修正或按验收放行。
    // history 留审计轨（原值进留痕，超长截断）。Worker/子代理禁（hooksDenied 同款闸，双通道接线在
    // update-task RPC 与 task_update 工具）；extraTouches 语义不动（它仍是「扩权留原值」的独立轨）。
    var TOUCHES_MAIN_ONLY = 'touches 更新仅主窗口可用（子代理无改锁权限）'
    var CWD_MAIN_ONLY = 'cwd 更新仅主窗口可用（运行中的 Worker/子代理不可自助修改工作目录）'
    var TOUCHES_RUNNING_ERR = '运行中的任务 touches 由 Worker 以实际覆盖面申报——请 escalate 或由主窗口仲裁扩权；待任务落定后再修正'
    function applyTouchesUpdate(t, actor, raw) {
      if (t.status === 'in-progress' || t.status === 'verifying') return { error: TOUCHES_RUNNING_ERR }
      var old = Array.isArray(t.touches) ? t.touches : []
      var next = normTouches(raw)
      var oldText = old.length ? old.join('、') : '无'
      if (oldText.length > 120) oldText = oldText.slice(0, 120) + '…'
      t.touches = next
      ah(t, t.status, t.status, actor, 'touches 更新：' + old.length + ' 项 → ' + next.length + ' 项（原：' + oldText + '）')
      return {}
    }

    // ===== 派发后静默等回执（task-mx4m4sez，用户 2026-12-01 明确定稿）=====
    // 用户原话：「不用主动等啊，派发卡片不要主动挂起，静默等回执就行，这个也加到 create task 的提示词中吧」。
    // 病灶：建卡/发布后主动 wait_agent 或挂起，或轮询 task_context/task_list 等回执——把主会话钉死在等待上，
    // 用户新指令与下一张卡规划全被堵住；而回执本来就由看板异步主动送达，不需要谁去守。
    // 边界：只改提示契约（本段随 description 快照进 request header），调度/通知/回执投递链路零改动。
    // 同一句核心文案在 dispatch.mjs 的 Team 注入段（TEAM_HANDOFF_RULE）逐字同款——测试把两处焊死防漂移。
    var HANDOFF_CONTRACT = ' 派发后静默等回执：建卡/发布后立即交还当前会话——不主动 wait_agent、不挂起等待回执，也不为等进度轮询 task_context/task_list；完成/阻塞/歧义由看板回执主动送达，收到再处理。'

    // ===== Tools =====
    ctx.tools.register(defineTool({ name: 'task_list', description: '列出当前会话任务。返回体 recentOps=最近人工/外部操作尾部 5 条单行摘要（HTTP 通道写集留痕，Team 模式下对齐「人动了什么」）。', parameters: { type: 'object', properties: { status: { type: 'string', enum: ['pending', 'in-progress', 'verifying', 'resolved', 'blocked', 'cancelled'] }, priority: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] }, tag: { type: 'string' }, parentId: { type: 'string' }, includeArchived: { type: 'boolean' }, limit: { type: 'number' } }, required: [] }, output: jo(), execute: async function (args) { var __ra = getActorId(); if (resolveRoot(__ra) !== __ra) return { ok: false, error: '看板管理工具仅主窗口可用（子代理无看板权限）' }; var sid = toolSessionId(); var d = await rt(sid); var a = d.tasks; var ts = a; if (!args.includeArchived) ts = ts.filter(function (x) { return x.status !== 'archived' }); if (args.status) ts = ts.filter(function (x) { return x.status === args.status }); if (args.priority) ts = ts.filter(function (x) { return x.priority === args.priority }); if (args.tag) ts = ts.filter(function (x) { return (x.tags || []).indexOf(args.tag) >= 0 }); if (args.parentId === 'null') ts = ts.filter(function (x) { return !isb(x) }); else if (args.parentId) ts = ts.filter(function (x) { return x.parentId === args.parentId }); var po = PRIO_RANK; ts.sort(function (a, b) { var dd = (po[b.priority] || 0) - (po[a.priority] || 0); return dd !== 0 ? dd : (a.createdAt || '').localeCompare(b.createdAt || '') }); var lim = Math.min(args.limit || 20, 100); var res = ts.slice(0, lim).map(function (x) { var e = Object.assign({}, x); if (isb(x)) { var p = gpt(x, a); if (p) e.parentSummary = { id: p.id, title: p.title, status: p.status } }; var ch = gsb(x.id, a); if (ch.length) { e.subtaskCount = ch.length; e.subtaskResolved = ch.filter(function (y) { return y.status === 'resolved' }).length }; return e }); var out = { tasks: res, total: ts.length, session: sid, actor: getActorId(), boardMode: d.boardMode || 'auto', teamMode: !!d.teamMode, poolStatus: d.poolStatus, recentOps: (Array.isArray(d.opsLog) ? d.opsLog : []).slice(-5).map(opsLogLine).filter(function (s) { return s.length > 0 }) }; if (d.teamMode) out.teamHint = 'Team 模式已开启：实质性改动请优先 task_create 提交看板由池执行；调研/读取/讨论可直接进行；Worker 歧义会上报等你裁决。'; return out } }))
    ctx.tools.register(defineTool({ name: 'task_context', description: '获取任务完整上下文。', parameters: { type: 'object', properties: { taskId: { type: 'string' }, expandFiles: { type: 'boolean' }, includeParent: { type: 'boolean' }, includeSubtasks: { type: 'boolean' } }, required: ['taskId'] }, output: jo(), execute: async function (args) { var __ra = getActorId(); if (resolveRoot(__ra) !== __ra) return { ok: false, error: '看板管理工具仅主窗口可用（子代理无看板权限）' }; var sid = toolSessionId(); var d = await rt(sid); var t = d.tasks.find(function (x) { return x.id === args.taskId }); if (!t) return { ok: false, error: 'not found: ' + args.taskId }; return { ok: true, context: { task: t, inheritedContext: t.context || {} } } } }))
    ctx.tools.register(defineTool({ name: 'task_preview_context', description: '派发前上下文预览：预演 task_create 的 contextFiles/contextNotes 将注入给子代理的瘦身清单形态（调研笔记全文 + 文件清单行「路径:L行号 — 一句用途」；文件内容本体不进 prompt，由子代理按需 read 自取），用于确认材料是否足够。不创建任务。返回 ok=false/empty=true 说明无可注入内容。', parameters: { type: 'object', properties: { contextFiles: { type: 'array', items: { type: 'string' }, description: '预演的文件路径列表；支持「路径:L1-L2」锚点与可选「 — 一句用途」写法' }, contextNotes: { type: 'string', description: '预演的调研笔记' } }, required: [] }, output: jo(), execute: async function (args) { var __ra = getActorId(); if (resolveRoot(__ra) !== __ra) return { ok: false, error: '看板管理工具仅主窗口可用（子代理无看板权限）' }; toolSessionId(); /* 副作用：注册已知会话（心跳集合）；清单组装不依赖会话 id */ var files = Array.isArray(args.contextFiles) ? args.contextFiles.map(String).slice(0, 20) : []; var notes = typeof args.contextNotes === 'string' ? args.contextNotes.slice(0, 8000) : ''; if (!files.length && !notes.trim()) return { ok: false, error: 'contextFiles/contextNotes 至少提供一个' }; try { var pack = readContextPack({ context: { files: files, notes: notes } }); return { ok: true, empty: !pack, pack: pack } } catch (e) { return { ok: false, error: String(e).slice(0, 200) } } } }))
    ctx.tools.register(defineTool({ name: 'task_claim', description: '领取待办任务→in-progress。', parameters: { type: 'object', properties: { taskId: { type: 'string' }, reason: { type: 'string' } }, required: ['taskId'] }, output: jo(), execute: async function (args) { var __ra = getActorId(); if (resolveRoot(__ra) !== __ra) return { ok: false, error: '看板管理工具仅主窗口可用（子代理无看板权限）' }; var sid = toolSessionId(); var actor = getActorId(); return mutateLocked(sid, function (d) { var t = d.tasks.find(function (x) { return x.id === args.taskId }); if (!t) return { ok: false, error: 'not found' }; var err = claimCheck(d, t, actor); if (err) return { ok: false, error: err }; claimApply(d, t, actor, args.reason || 'claimed'); return { ok: true, task: t, context: { task: t, inheritedContext: t.context || {} } } }) } }))
    // task_resolve 认领守卫对齐 RPC resolve-task 口径（反馈 n-muw706h1uymy）：claimedBy 为空
    //（parentKick 僵尸 epic / 手动置 in-progress 的无人认领卡）放行主窗口——本工具已有「仅主窗口可用」
    // 门禁，旧守卫 `t.claimedBy !== actor` 对 null 零容忍 = 谁都解不了，手动兜底被堵死；
    // claimedBy 非空且非本人时照旧拒（既有守卫语义不变）。
    ctx.tools.register(defineTool({ name: 'task_resolve', description: '提交验证(verifying)或阻塞(blocked)。', parameters: { type: 'object', properties: { taskId: { type: 'string' }, status: { type: 'string', enum: ['verifying', 'blocked'] }, resolution: { type: 'string' } }, required: ['taskId', 'status'] }, output: jo(), execute: async function (args) { var __ra = getActorId(); if (resolveRoot(__ra) !== __ra) return { ok: false, error: '看板管理工具仅主窗口可用（子代理无看板权限）' }; var sid = toolSessionId(); var actor = getActorId(); return mutateLocked(sid, function (d) { var t = d.tasks.find(function (x) { return x.id === args.taskId }); if (!t) return { ok: false, error: 'not found' }; if (t.status !== 'in-progress') return { ok: false, error: 'not in-progress' }; if (t.claimedBy && t.claimedBy !== actor) return { ok: false, error: 'not claimed by you' }; if (args.status === 'verifying' && !args.resolution) return { ok: false, error: 'resolution required' }; return resolveApply(d, t, actor, args.status, args.resolution, args.resolution || args.status) }) } }))
    ctx.tools.register(defineTool({ name: 'task_verify', description: '验收：approved→resolved，rejected→in-progress。子任务全完成父任务自动verifying。Verifier 仍在跑（无 endedAt/run outcome 仍 running）时默认拦截并返回提示；确认提前裁决请加 force:true。', parameters: { type: 'object', properties: { taskId: { type: 'string' }, verdict: { type: 'string', enum: ['approved', 'rejected'] }, comment: { type: 'string' }, force: { type: 'boolean' } }, required: ['taskId', 'verdict'] }, output: jo(), execute: async function (args) { var __ra = getActorId(); if (resolveRoot(__ra) !== __ra) return { ok: false, error: '看板管理工具仅主窗口可用（子代理无看板权限）' }; var sid = toolSessionId(); var actor = getActorId(); return mutateLocked(sid, function (d) { var t = d.tasks.find(function (x) { return x.id === args.taskId }); if (!t) return { ok: false, error: 'not found' }; if (t.status !== 'verifying') return { ok: false, error: 'not verifying' }; var __act = activeRunOf(sid, t); if (__act && __act.role === 'verifier' && args.force !== true) return { ok: false, error: 'Verifier 还在跑（run ' + __act.id + '），提前裁决将丢弃它的独立结论。确认提前裁决请加 force:true', verifierActive: __act.id }; var __vr = verifyApply(d, t, actor, args.verdict, args.comment); if (args.verdict === 'rejected') { t.verification = { verdict: 'rejected', summary: args.comment || '', checks: '', at: new Date().toISOString(), by: actor }; pushRejection(t, args.comment, '', t.verification.at, actor); __vr.hint = REJECT_REDISPATCH_HINT } return __vr }) } }))
    ctx.tools.register(defineTool({ name: 'task_archive', description: '归档已解决/已取消任务（无活跃 run 的 in-progress 僵尸卡也可归档，用于 parentKick 僵尸态出清）。', parameters: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'] }, output: jo(), execute: async function (args) { var __ra = getActorId(); if (resolveRoot(__ra) !== __ra) return { ok: false, error: '看板管理工具仅主窗口可用（子代理无看板权限）' }; var sid = toolSessionId(); var actor = getActorId(); return mutateLocked(sid, function (d) { var t = d.tasks.find(function (x) { return x.id === args.taskId }); if (!t) return { ok: false, error: 'not found' }; var __ae = archiveErr(sid, t); if (__ae) return { ok: false, error: __ae }; return archiveApply(d, t, actor, 'archived') }) } }))
    ctx.tools.register(defineTool({ name: 'task_cancel', description: '取消任务：draft/pending/blocked 态可取消（取消后不再派发，可在归档 tab 恢复待办）。in-progress/verifying 需先 terminate-agent，resolved 请用归档。reason 可选，落流转轨迹。', parameters: { type: 'object', properties: { taskId: { type: 'string' }, reason: { type: 'string', description: '取消理由（可选，随流转轨迹留档）' } }, required: ['taskId'] }, output: jo(), execute: async function (args) { var __ra = getActorId(); if (resolveRoot(__ra) !== __ra) return { ok: false, error: '看板管理工具仅主窗口可用（子代理无看板权限）' }; return doCancel(toolSessionId(), getActorId(), args.taskId, args.reason) } }))
    ctx.tools.register(defineTool({ name: 'task_update', description: '更新任务字段，可选重置为 pending。cwd 可设置/清除任务级绝对工作目录（仅主窗口；须为已存在目录，更新留痕）。dependsOn/pipeline 也可更新（环检测会拒绝成环依赖）。contextFiles 可更新预研文件清单。touches 可替换式更新（仅主窗口：空数组=清除声明回「无锁」态；in-progress/verifying 运行态拒写——边界由 Worker 以实际覆盖面申报，落定后再修正）。unfreeze:true 解除裁决挂起冻结（frozen）并触发派发。', parameters: { type: 'object', properties: { taskId: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' }, cwd: { type: 'string', description: '任务级工作目录/worktree 根：须为已存在目录的绝对路径（支持 Windows/UNC/POSIX）；空串=清除并恢复父会话目录继承。仅主窗口可更新，Worker/子代理不可自助修改' }, priority: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] }, assignMode: { type: 'string', enum: ['auto', 'manual'] }, assignee: { type: 'string' }, dependsOn: { type: 'array', items: { type: 'string' } }, contextFiles: { type: 'array', items: { type: 'string' }, description: '预研文件路径（替换式更新），派发时以文件清单（路径:L行号 — 一句用途）随首条 prompt 注入，内容由子代理按需 read 自取' }, contextNotes: { type: 'string', description: '预研笔记（替换式更新）：调研结论/原始需求/思路' }, touches: { type: 'array', items: { type: 'string' }, description: '本任务将要改动的文件路径/glob（替换式更新，仅主窗口可用；归一化与 task_create 同款：非字符串过滤+上限 20，空数组=清除声明回「无锁」态）。生命周期门禁：draft/pending/blocked/cancelled/resolved（锁未生效/已释放）可直改；in-progress/verifying（运行中持锁）拒写——此阶段边界由 Worker 以实际覆盖面申报（board_report escalate → task_arbitrate expandTouches），落定后再修正。Worker/子代理禁' }, pipeline: { type: 'string', enum: ['full', 'work', 'direct'] }, resetToPending: { type: 'boolean' }, unfreeze: { type: 'boolean', description: '解除冻结（frozen）并立即触发派发，用于 hold 裁决补完上下文后重新入池' }, publish: { type: 'boolean', description: '发布草稿为 pending（仅 draft 状态有效）' }, size: { type: 'string', enum: ['light', 'standard', 'heavy', ''], description: '力度档位（查板级 laneModels 路由表）：light/standard/heavy；空串=清除（回标档语义），非法值拒写' }, model: { type: 'string', description: '卡级模型特例（取模链最高优先，provider/model 复合格式）：空串=清除；非空走合法清单校验，非法拒写' }, hooks: { type: 'object', additionalProperties: true, description: '史诗 hook 点位（仅主窗口可设）：{ pre?: { enabled?, prompt }, post?: { enabled?, prompt } } —— hook 点=一次真实 agent 运行（不是声明式命令）：pre 在子任务派发前跑一遍前置准备（未完成前该 epic 的子任务一张都不派），post 在全部子任务了结后跑一遍收口（完成后 epic 才转 verifying）。prompt 是薄框架契约（做什么由 hook agent 判断，吃不准会歧义上报）。传 null 清除，传 { pre: null } 只撤该点位。' } }, required: ['taskId'] }, output: jo(), execute: async function (args) { var __ra = getActorId(); if (args.hooks !== undefined && resolveRoot(__ra) !== __ra) return { ok: false, error: 'hooks 仅主窗口可设（子代理无 hooks 权限）' }; if (args.touches !== undefined && resolveRoot(__ra) !== __ra) return { ok: false, error: TOUCHES_MAIN_ONLY }; if (args.cwd !== undefined && resolveRoot(__ra) !== __ra) return { ok: false, error: CWD_MAIN_ONLY }; if (resolveRoot(__ra) !== __ra) return { ok: false, error: '看板管理工具仅主窗口可用（子代理无看板权限）' }; var sid = toolSessionId(); var actor = getActorId(); var cwdV = args.cwd !== undefined ? validateTaskCwd(args.cwd) : null; if (cwdV && cwdV.error) return { ok: false, error: cwdV.error }; var existsFn = existsInSession(sid); /* 力度路由卡级字段（task-mvnemvf5）：size 枚举校验 + model 合法清单校验（空串=清除）；model 校验要异步拉网关清单，必须在锁外完成 */ if (args.size !== undefined) { var __szV = typeof args.size === 'string' ? args.size.trim() : ''; if (__szV !== '' && TASK_SIZES.indexOf(__szV) < 0) return { ok: false, error: '非法 size: ' + String(args.size) + '（合法值: light/standard/heavy，空串=清除）' } } if (args.model !== undefined) { var __cmv = typeof args.model === 'string' ? args.model.trim() : ''; if (__cmv) { var __cme = await cardModelErr(__cmv); if (__cme) return { ok: false, error: __cme } } } var __res = await mutateLocked(sid, function (d) { var t = d.tasks.find(function (x) { return x.id === args.taskId }); if (!t) return { ok: false, error: 'not found' }; var __pre = null; var __depWarn = null; /* dependsOn 后补软提示（task-mv9yupm4②）：在飞卡写依赖时挂返回体 warning 字段 */
      /* ===== 锁内全量 preflight（反馈 n-mx6jxuoqx1ku）：任何 ok:false 必须零副作用 =====
         根因：mutateLocked 对非 null 返回（含 ok:false）一律 wt 整板落盘——校验若发生在写入之后，
         拒绝返回时已写入的字段会被持久化（事故：in-progress 卡一次误带 description=''+touches=[]，
         返回 ok:false 但 description 已被清空落盘）。锁内一切可失败校验（touches 生命周期 / dependsOn
         环检测 / publish 双闸 / hooks 形状）全部前移到任何字段写入之前；preflight 只读不写，失败整单
         零副作用（不改 task 任何字段、不落 history/messages）；通过后进入写入阶段，顺序/留痕/软提示
         语义逐字保持。锁外预校验（角色门禁/cwd/size/model）本就先于 mutateLocked，无需动。失败点相对序
         （touches→dependsOn→publish→hooks）与旧实现一致，同一批错误入参返回同一错误。 */
      if (args.touches !== undefined && (t.status === 'in-progress' || t.status === 'verifying')) return { ok: false, error: TOUCHES_RUNNING_ERR };
      if (args.dependsOn !== undefined) { var __pfDep = validateDeps(d, t.id, args.dependsOn); if (__pfDep) return { ok: false, error: __pfDep } }
      if (args.publish) {
        if (t.status !== 'draft') return { ok: false, error: 'not a draft' };
        /* Team 硬闸（task-mvomad2c）：缺档草稿拒发布。size 有效值=本次传入优先——旧写入顺序里 size
           落卡发生在 publish 门禁之前，「同调用先赋 size 再发布一把过」语义在此等价预演 */
        var __pfSize = args.size !== undefined ? (typeof args.size === 'string' ? args.size.trim() : '') : t.size;
        if (d.teamMode && TASK_SIZES.indexOf(__pfSize) < 0) return { ok: false, error: core.TEAM_SIZE_REQUIRED_ERR };
      }
      if (args.hooks !== undefined) { var __pfHooks = normalizeHooks(args.hooks); if (__pfHooks.error) return { ok: false, error: __pfHooks.error } }
      /* ===== 写入阶段（可失败校验已全数通过，以下只写不退） ===== */ if (args.title !== undefined) t.title = args.title; if (args.description !== undefined) t.description = args.description; /* cwd/worktree 主窗口安全修正：允许在飞卡纠错，但子代理在入口已被拒；实际变更落 history */ if (args.cwd !== undefined) { var __oldCwd = typeof t.cwd === 'string' ? t.cwd : ''; var __nextCwd = cwdV.cwd; if (__nextCwd) t.cwd = __nextCwd; else delete t.cwd; if (__oldCwd !== __nextCwd) ah(t, t.status, t.status, actor, 'cwd 更新：' + (__oldCwd || '（继承父会话）').slice(0, 160) + ' → ' + (__nextCwd || '（继承父会话）').slice(0, 160)) } /* touches 更新通道（task-mvxw7hn5）：运行态门禁已在 preflight 前置拦截；applyTouchesUpdate 保归一化+留痕单一口径（其内置生命周期门禁留作纵深防御，写阶段状态未变故不可达） */ if (args.touches !== undefined) { var __txe = applyTouchesUpdate(t, actor, args.touches); if (__txe.error) return { ok: false, error: __txe.error } } if (args.priority !== undefined) t.priority = args.priority; if (args.assignMode !== undefined) t.assignMode = args.assignMode; if (args.assignee !== undefined) t.assignee = args.assignee || null; /* 力度路由卡级字段落卡（task-mvnemvf5）：合法性已在锁外验过；空串=删字段清除（缺字段=标档/无特例语义，存量卡零迁移） */ if (args.size !== undefined) { var __sv = typeof args.size === 'string' ? args.size.trim() : ''; if (__sv) t.size = __sv; else delete t.size } if (args.model !== undefined) { var __mv2 = typeof args.model === 'string' ? args.model.trim() : ''; if (__mv2) t.model = __mv2; else delete t.model } if (args.dependsOn !== undefined) { t.dependsOn = args.dependsOn; /* 环检测已在 preflight 前置通过 */ /* task-mv9yupm4②：在飞卡（in-progress 含 spawn-pending 占位 / verifying）写依赖只软提示——本次 run 的 prompt 已注入、不受新依赖影响（在途 spawn 由落闸锁内重验 depsSatisfied 兜底否决）；不拒写不写历史 */ if (t.status === 'in-progress' || t.status === 'verifying') __depWarn = '卡已在执行中，依赖变更不影响本次 run' } if (args.pipeline !== undefined) { t.pipeline = args.pipeline; t.pipelineAuto = false } if (args.contextFiles !== undefined) { if (!t.context) t.context = { files: [], docs: [], instructions: '', notes: '', relatedTasks: [], prerequisites: '' }; t.context.files = Array.isArray(args.contextFiles) ? args.contextFiles.map(String).slice(0, 20) : [] } if (args.contextNotes !== undefined) { if (!t.context) t.context = { files: [], docs: [], instructions: '', notes: '', relatedTasks: [], prerequisites: '' }; t.context.notes = typeof args.contextNotes === 'string' ? args.contextNotes.slice(0, 8000) : '' } if (args.publish) { t.status = 'pending'; /* not-a-draft 与 Team 缺档双闸已在 preflight 前置通过 */ ah(t, 'draft', 'pending', actor, 'published'); /* 调研门禁③：发布的是 epic（有子任务）时轻量预检子任务调研注入，缺失挂返回值由锁外 pushSysNote 汇总 */ __pre = epicPrecheck(d.tasks, t.id, existsFn) } if (args.unfreeze && t.frozen) { delete t.frozen; delete t.frozenAt; delete t.frozenBy; delete t.waitingLock; ah(t, t.status, t.status, actor, '解除冻结，重新进入派发池') } if (args.resetToPending) { var ps = t.status; t.status = 'pending'; t.claimedBy = null; t.claimedAt = null; t.resolvedAt = null; t.resolution = null; delete t.retryCount; delete t.stuckSince; delete t.cancelledAt; ah(t, ps, 'pending', actor, 'reset to pending after edit') }; if (args.hooks !== undefined) applyHooks(t, args.hooks); /* 形状已在 preflight 验过，此处只合并落卡 */ t.lintWarnings = draftLint(t, draftLintIo(sid, d.ownerCwd)); var __out = { ok: true, task: t }; if (__depWarn) __out.warning = __depWarn; if (__pre && __pre.missing.length) __out.epicPrecheck = __pre; return __out }); afterPublishPrecheck(sid, args.taskId, __res); return __res } }))
    ctx.tools.register(defineTool({ name: 'task_create', description: '创建新任务到当前会话看板。cwd 可选：已存在目录的绝对路径（等同 worktree 根），Worker/Verifier 均在该目录运行；缺省/空串沿用父会话目录。acceptance 可选：硬性验收脚本命令（如 "node --test src/x.test.js"），Worker 必须实际运行、Verifier 必须独立复跑。dependsOn 可选：依赖任务 id 数组，依赖全部完成后才会被派发。pipeline 可选（按场景选，别一律 full）：work=回归测试/巡检/文档/纯查询/纯报表（只做不验）；full=代码改动/修 bug/新特性（默认，要 Verifier 独立复跑验收）；direct=不进池、主窗口直接处理（epic 父卡用这个）。用户说做回归/巡检/盘点 → 归 work。contextFiles 可选：你在调研中已经读过的关键文件路径数组——派发时以「文件清单」（每行「路径:L起-L止 — 一句用途」）随首条 prompt 一次性注入，只给路径与行号、不含内容本体（子代理用 read 工具按行号范围按需自取：执行时盘面更新鲜，也免了大文件正文撑爆 prompt 与随快照每轮重发），避免子代理从零重复调研。contextNotes 可选：调研结论/原始需求/思路等非文件类上下文，全文随首条 prompt 一次性注入（≤8000 字符）。【开发类任务（涉及代码改动/修复/特性）务必带文件调研】：把调研中读过的关键文件路径放进 contextFiles、结论思路放进 contextNotes——实测可让 Worker 省去 10~15 分钟从零 grep 定位的时间，且方向感天壤之别（无调研的 Worker 只能靠标题猜需求、极易跑偏）。调研门禁：pipeline=full/work 且 touches 非空而未带调研上下文时，返回将附 warning 提示。touches 可选：本任务将要改动的文件路径/glob 数组（如 "src/x.mjs"、"src/**"）——派发器在同一时刻只派发 touches 不冲突的任务，避免并行 Worker 改同一批文件互踩；任务持有文件锁（in-progress/verifying 持有，状态流转到 resolved/cancelled/archived 即释放——锁只护正在写的阶段，验收后-提交前的窗口期由主窗口提交纪律 + 史诗 post-hook 承接）。' + TASK_SIZE_CONTRACT + PIPELINE_SCENE_CONTRACT + HANDOFF_CONTRACT, parameters: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' }, cwd: { type: 'string', description: '任务级工作目录/worktree 根：须为已存在目录的绝对路径（支持 Windows/UNC/POSIX）；缺省/空串=未指定，保持父会话目录继承；不会自动创建目录或 worktree' }, priority: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] }, tags: { type: 'array', items: { type: 'string' } }, parentId: { type: 'string' }, instructions: { type: 'string' }, acceptance: { type: 'string' }, dependsOn: { type: 'array', items: { type: 'string' } }, contextFiles: { type: 'array', items: { type: 'string' }, description: '预研文件路径（相对 workspace 或绝对路径；可写「路径:L1-L2 — 一句用途」），派发时以文件清单随首条 prompt 注入（只给路径行号，内容由子代理按需 read 自取）' }, contextNotes: { type: 'string', description: '预研笔记：调研结论/原始需求/思路等（≤8000 字符），全文随首条 prompt 一次性注入' }, pipeline: { type: 'string', enum: ['full', 'work', 'direct'], description: '管线（按场景选，别一律 full）：work=回归测试/巡检/文档/纯查询/纯报表（只做不验，不需 Verifier 复跑）；full=代码改动/修 bug/新特性（默认，要 Verifier 独立复跑验收）；direct=不进池、主窗口亲办。用户说做回归/巡检/盘点 → 归 work' }, size: { type: 'string', enum: ['light', 'standard', 'heavy'], description: '力度档位（查板级 laneModels 路由表）：light=单文件小改/文案/配置/断言增补/≤15 分钟，standard=单模块多文件/常规特性/需新断言，heavy=跨模块/改判定链核心/拆分类/高风险（三档具象样例：' + SIZE_TIER_SAMPLES + '）；Team 模式板为必填硬闸（缺 size 拒建拒发布），非 Team 板可省（缺省=标档语义，不落字段）' }, touches: { type: 'array', items: { type: 'string' }, description: '本任务将改动的文件路径/glob（文件级排他锁）：与活动任务 touches 冲突时不派发，等锁释放；支持 "src/**" 目录、"./a/b.mjs"、裸文件名等写法' }, draft: { type: 'boolean', description: '创建为草稿（不派发）。Team 模式下缺省即为 true——补全 dependsOn/上下文后用 task_update publish=true 统一发布；非 Team 模式缺省 false（建卡即立即派发：约 1s 内被 Worker 领取烧 token），显式 draft:false 可跳过草稿——不派发的占位/测试卡请显式 draft:true' }, hooks: { type: 'object', additionalProperties: true, description: '史诗 hook 点位（仅主窗口可设）：{ pre?: { enabled?, prompt }, post?: { enabled?, prompt } } —— hook 点=一次真实 agent 运行（不是声明式命令）：pre 在子任务派发前跑一遍前置准备（未完成前该 epic 的子任务一张都不派），post 在全部子任务了结后跑一遍收口（完成后 epic 才转 verifying）。prompt 是薄框架契约（做什么由 hook agent 判断，吃不准会歧义上报）。传 null 清除，传 { pre: null } 只撤该点位。' } }, required: ['title'] }, output: jo(), execute: async function (args) { var __ra = getActorId(); if (args.hooks !== undefined && resolveRoot(__ra) !== __ra) return { ok: false, error: 'hooks 仅主窗口可设（子代理无 hooks 权限）' }; if (resolveRoot(__ra) !== __ra) return { ok: false, error: '看板管理工具仅主窗口可用（子代理无看板权限）' }; var sid = toolSessionId(); var actor = getActorId(); var cwdV = validateTaskCwd(args.cwd); if (cwdV.error) return { ok: false, error: cwdV.error }; return mutateLocked(sid, function (d) { if (args.id && d.tasks.find(function (x) { return x.id === args.id })) return { ok: false, error: 'duplicate id: ' + args.id }; if (args.dependsOn && args.dependsOn.length) { var derr = validateDeps(d, args.id || '(pending)', args.dependsOn); if (derr) return { ok: false, error: derr } }; var now = new Date().toISOString(); /* Team 模式护栏：draft 缺省跟随 teamMode（先补齐依赖/上下文再统一 publish）；显式 draft:false 保留为立即派发的逃生门 */ var asDraft = args.draft === undefined ? !!d.teamMode : !!args.draft; /* size 普适化（task-mvomad2c）：白名单校验（双模式）+ Team 硬闸（缺档拒建，非 Team 零约束零提示） */ var __sz = typeof args.size === 'string' ? args.size.trim() : ''; if (__sz && TASK_SIZES.indexOf(__sz) < 0) return { ok: false, error: '非法 size: ' + String(args.size) + '（合法值: light/standard/heavy）' }; if (d.teamMode && !__sz) return { ok: false, error: core.TEAM_SIZE_REQUIRED_ERR }; var t = { id: args.id || ('task-' + Date.now().toString(36)), title: args.title, description: args.description || '', ...(cwdV.cwd ? { cwd: cwdV.cwd } : {}), status: asDraft ? 'draft' : 'pending', priority: args.priority || 'medium', tags: args.tags || [], parentId: args.parentId || null, subtaskStrategy: null, assignMode: 'auto', assignee: null, context: { files: (Array.isArray(args.contextFiles) ? args.contextFiles.map(String).slice(0, 20) : []), docs: [], instructions: args.instructions || '', notes: (typeof args.contextNotes === 'string' ? args.contextNotes.slice(0, 8000) : ''), relatedTasks: [], prerequisites: '' }, acceptance: args.acceptance || '', dependsOn: args.dependsOn || [], touches: normTouches(args.touches), pipeline: args.pipeline || '', claimedBy: null, claimedAt: null, createdAt: now, resolvedAt: null, verifiedAt: null, verifiedBy: null, archivedAt: null, resolution: null, waitingForTouches: null, messages: [], history: [{ from: 'created', to: asDraft ? 'draft' : 'pending', timestamp: now, actor: actor, note: asDraft ? 'created as draft' : 'created' }] }; if (__sz) t.size = __sz; if (args.hooks !== undefined) { var __hn = normalizeHooks(args.hooks); if (__hn.error) return { ok: false, error: __hn.error }; if (__hn.hooks && Object.keys(__hn.hooks).length) t.hooks = __hn.hooks } if (!t.pipeline) t.pipeline = classifyPipeline(t); t.pipelineAuto = !args.pipeline; d.tasks.push(t); t.lintWarnings = draftLint(t, draftLintIo(sid, d.ownerCwd)); /* 调研门禁 warning 族（与 create-task RPC 同口径，core 纯函数）：空描述/无调研上下文/整树 glob 三类软提示合并为一条（；分隔），不拦截创建 */ var __out = withSplitHint({ ok: true, task: t }, t, cfg(d).epicSplit); appendDispatchWarning(__out, d, t); /* 派发预警（task-mvbealtf）：将自动派发形态的建卡返回体 lintWarnings 追加一行瞬态提示（不落卡） */ var __warns = createTaskWarnings(t); attachContextSuggestions(__out, __warns, t.touches, existsInSession(sid)); if (__warns.length) __out.warning = __warns.join('；'); return __out }) } }))
    // ===== 拆解官（task-mvnenrwk）：task_decompose 工具（仅主窗口门禁同 task_create）=====
    // 设计（需求定稿）：拆解官=一次性 run，outputSchema 强箍结构化提案；拆解官**零建卡工具**——
    // 提案由 host 读 result.structured 后物化成 draft 子卡（权限口子=根本不需要开）。
    // 门禁：源卡须 draft/pending（执行中/已落定卡不拆）；同卡已有活跃 decomposer run → 拒（幂等防重）。
    // 物化侧幂等（dispatch.settleDecompose → applyDecomposeProposal）：新提案落地时清掉上次未发布的提案子卡。
    // 参数（task-mwqu2mmq）：strategy=本次拆解偏好（auto/parallel/vertical/fine，缺省 auto）+
    // guidance=自由指引；两者随源卡落盘（t.decomposePlan）供拆解官 prompt 读取。验收不变量不受影响。
    ctx.tools.register(defineTool({ name: 'task_decompose', description: '拆解官：对 draft/pending 源卡 spawn 一次性拆解 run（outputSchema 强箍结构化提案，role=decomposer 计入 verifier 并发位、不占 worker 位）。可选 strategy（auto/parallel/vertical/fine，缺省 auto）表达本次拆解偏好：parallel=并行优先、vertical=纵切交付优先、fine=细粒度小步；guidance=自由文本指引。「每张子卡可独立验收」是系统不变量，不随策略改变。调用前应先征询用户偏好。落定后 host 自动把提案物化为 draft 子卡（size/model/touches/acceptance/dependsOn 落位，上限 8 张；超上限整批拒收并回报）并通知主窗口；物化后源卡只推一格 draft→pending（进入待执行，不进 in-progress），子卡仍 draft，确认后逐张 task_update publish=true 发布。幂等：重拆自动清掉上次未发布的提案子卡。', parameters: { type: 'object', properties: { taskId: { type: 'string', description: '待拆解的源卡 id（须为 draft/pending）' }, strategy: { type: 'string', enum: ['auto', 'parallel', 'vertical', 'fine'], description: '本次拆解偏好：auto=按需求自适应（缺省）/parallel=并行优先/vertical=纵切交付优先/fine=细粒度小步' }, guidance: { type: 'string', description: '自由文本拆解指引（如「按模块拆」「先出最小可运行链路」），不解析、原样注入拆解官 prompt' } }, required: ['taskId'] }, output: jo(), execute: async function (args) {
      var __ra = getActorId(); if (resolveRoot(__ra) !== __ra) return { ok: false, error: '看板管理工具仅主窗口可用（子代理无看板权限）' }
      var sid = toolSessionId()
      var strat = (args.strategy === undefined || args.strategy === null || args.strategy === '') ? 'auto' : String(args.strategy).trim()
      if (DECOMPOSE_STRATEGIES.indexOf(strat) < 0) return { ok: false, error: '非法 strategy: ' + String(args.strategy) + '（合法值: ' + DECOMPOSE_STRATEGIES.join('/') + '）' }
      var guide = typeof args.guidance === 'string' ? args.guidance.trim().slice(0, 2000) : ''
      var d = await rt(sid)
      var t = d.tasks.find(function (x) { return x.id === args.taskId })
      if (!t) return { ok: false, error: 'not found: ' + args.taskId }
      if (t.status !== 'draft' && t.status !== 'pending') return { ok: false, error: '源卡须为 draft/pending（当前 ' + t.status + '）——执行中/已落定卡不支持拆解' }
      var act = runsFor(sid)[t.id]
      if (act && !act.settled && act.role === 'decomposer') return { ok: false, error: '拆解官已在运行中（run ' + act.id + '），等它落定再重拆', runId: String(act.id) }
      if (typeof spawnOneShot !== 'function') return { ok: false, error: 'spawn 通道未接线（老宿主/测试桩）' }
      // 策略随源卡落盘（同一把锁）：spawn 读卡面快照即拿到本次偏好；重拆无参数时覆盖回 auto（不留陈旧偏好）
      var saved = await mutateLocked(sid, function (d2) {
        var t2 = d2.tasks.find(function (x) { return x.id === args.taskId })
        if (!t2) return null
        t2.decomposePlan = { strategy: strat, guidance: guide, at: new Date().toISOString() }
        return { t: t2 }
      }, true)
      if (!saved || !saved.t) return { ok: false, error: 'not found: ' + args.taskId }
      var rec = await spawnOneShot(sid, saved.t, 'decomposer')
      if (!rec) return { ok: false, error: 'spawn 失败（无 root/provider 或落闸被否），详见 host 日志' }
      return { ok: true, runId: String(rec.id), taskId: saved.t.id, strategy: strat, guidance: guide, note: '拆解官运行中（策略 ' + strat + '）；落定后提案自动物化为 draft 子卡并通知主窗口（源卡只推一格 draft→pending，子卡仍 draft，确认后逐张 publish）' }
    } }))

    // ===== RPC =====
    // get-tasks 是纯读路径（rt 只读文件）——poolCycle 由 15s 心跳 + 写入后 kickCycle 驱动，
    // 客户端 3s 轮询不再触发池计算/写盘（之前每轮询一次就 poolCycle+写盘一次，切会话时多会话轮询挤在文件锁上）
    // isRoot 持久语义（banner 入口瞬态/持久消失修复）：判根统一走 isRootSessionHeader，不读活跃 roots() 集。
    // 主源 sessionPersistence.stat(sid)（持久表，休眠会话也读得到）；普通根=无 parentSession，
    // fork/seed 主会话（parentSession 有值但 delegationDepth===0 且 origin≠subagent）同样认根；
    //   （task-mv59nn9m：「本体数据平台开发」fork 会话被旧判据误判非根导致看板不可见）；
    //   老宿主/测试桩无 sessionPersistence → 回退活跃 agent 的同一判根助手；都取不到时维持既有默认。
    // 防抖仍在客户端：kernel.js applyIsRoot——曾确认 true 的会话需连续 3 次 false（3s 心跳≈9s）才收抽屉；
    // 从未 true 的子代理会话仍即时收起（反馈 n-muuerxv9ijxs / task-muupr8ld）。
    async function isRootPersistent(sid) {
      var sp = ctx.get && ctx.get('sessionPersistence')
      if (sp && typeof sp.stat === 'function') {
        // 判据改用 delegationDepth（task-mv59nn9m）：无父 = 根；有父但 delegationDepth===0 的 fork/seed
        // 会话同样认根；delegationDepth 缺省（v3 时代老会话无此字段）且有 parentSession 时维持非根
        // 保守判定——兼容 v3 时代子代理不误放行。
        try { var snap = await sp.stat(sid); if (snap && snap.header) return isRootSessionHeader(snap.header) } catch (_) {}
      }
      var ag = ctx.agents
      if (ag) {
        // rc.5 契约迁移：agents.roots() 已移除；活跃回退与持久主源共用 isRootSessionHeader，
        // fork/seed 主会话（parentSession + delegationDepth=0）不再误判为子代理。
        var all = (typeof ag.list === 'function') ? (ag.list() || []) : []
        for (var i = 0; i < all.length; i++) {
          if (String(all[i].id) !== String(sid)) continue
          return isRootSessionHeader(all[i].session && all[i].session.header)
        }
        return false
      }
      return true
    }
    handle('get-tasks', async function (args) { var sid = rpcSessionId(args); var d = await rt(sid); d.sessionId = sid; d.isRoot = await isRootPersistent(sid)
      // poolStatus 防幽灵：只保留指向当前活跃任务的条目（重启后内存 runs 清空，文件快照可能残留）
      // decomposer 豁免（task-mvomad6c 拆解官可见性①，主窗口裁决放行）：其源卡全程停 draft/pending
      //（recIsLive 口径，dispatch.mjs），永不在 __act 活跃集——按通用口径过滤会把在跑拆解官的
      // poolStatus 条目当幽灵摘光（池条「🧩 拆解中」永不亮的数据面根因）。新鲜度由 poolCycle 每轮
      // 从活跃 run 重建快照兜底（重启残留 ≤1 个心跳周期自清）；老快照条目无 role 字段不命中豁免，
      // 行为与现状逐字一致。纯读路径放行，不动调度/并发位/结算任何语义。
      if (d.poolStatus) { var __act = {}; (d.tasks || []).forEach(function (t) { if (t.status === 'in-progress' || t.status === 'verifying') __act[t.id] = true }); d.poolStatus.workers = (d.poolStatus.workers || []).filter(function (w) { return __act[w.taskId] }); d.poolStatus.verifiers = (d.poolStatus.verifiers || []).filter(function (v) { return __act[v.taskId] || v.role === 'decomposer' }) }
      // 学习飞轮 v1：把 feedbackEnabled 显式放进返回体（normalizeBoard 已按老看板补默认 true），
      // 客户端据此做能力检测——开关关闭时渲染层不生成候选、不显示「沉淀」按钮。
      d.feedbackEnabled = cfg(d).feedbackEnabled
      // 回执开关（设置区「通知」小节）同法显式透出：老 host 不返回时客户端按「缺字段=开」兜底，
      // 这里给出确定布尔值，UI 勾选态不依赖客户端各自的兜底写法。
      d.notifyDispatch = cfg(d).notifyDispatch
      d.notifyDone = cfg(d).notifyDone
      // Worker 可续跑开关（workerContinuable，缺省 true）：与上面两键同款——读路径用 cfg 归一后的值，
      // 老看板缺字段也返回 true（新行为即默认），客户端不需要自己猜缺省。消费点只在派发引擎。
      d.workerContinuable = cfg(d).workerContinuable
      // 史诗拆分总开关（设置区「功能」小节）同法显式透出确定布尔值：老 host 不返回时客户端按「缺字段=开」兜底，
      // UI 勾选态不依赖各自兜底写法。
      d.epicSplit = cfg(d).epicSplit
      // 自测指南开关（设置区「验收」小节）同法透出：缺字段=开，只有显式 false 才关
      d.verifyUserGuide = cfg(d).verifyUserGuide
      // 板级配置审计行（task-mv9yuq2l）透出：轻量卡外字段，set-board-config 成功写入时落
      // {key, from, to, actor, at}（截尾 50 条）；老看板缺字段透出空数组（读路径归一，不落盘）。
      d.configLog = Array.isArray(d.configLog) ? d.configLog.slice(-50) : []
      // 人工/外部操作留痕（task-mvnf3gly）透出：HTTP 写集成功时落 {at, op, taskId, summary, actor}
      // （截尾 50 落盘，这里透尾部 20 条）；老看板缺字段透出空数组（读路径归一，不落盘）。
      // 与 configLog 同纪律：不进 tasksHash 序列化口径（hash 一致轮询轮会跳过本字段更新，可接受——
      // 消费面是 task_list/Team 注入段现算，GUI v1 不渲染本字段）。
      d.opsLog = Array.isArray(d.opsLog) ? d.opsLog.slice(-20) : []
      // 清理保留天数（设置区「存储清理」小节）：cfg 归一（缺字段/脏值=7，钳 1-90）后透出确定数值，
      // 客户端设置区天数输入与 StorageCleanup 文案都读这一个字段（口径单一，不各自猜缺省）。
      d.cleanupRetentionDays = cfg(d).cleanupRetentionDays
      // 力度路由表（task-mvnemvf5）：cfg 归一后透出确定形态（三档×双角色，槽位=有序数组——
      // task-mvnxckhq 同档优先序，第一位=首选；空数组槽位=继承下一级），
      // 老看板缺字段也透出全空缺省——客户端不需要各自猜兜底（与上方开关系列同纪律）。
      d.laneModels = cfg(d).laneModels
      // 备用模型链（task-mvnqxlpn）：cfg 归一后透出（空数组=未启用），与 laneModels 同纪律——
      // 读路径归一不落盘，老看板缺字段透空数组；GUI v1 不消费本字段（配置先走 set-board-config 对话/RPC）。
      d.fallbackModels = cfg(d).fallbackModels
      // 模型健康统一视图：主动探测开关/间隔 + 本板已配置模型的冷却/熔断/最近 run/延迟聚合。
      // 内部按 sid 分桶（熔断键本就含 sid），公开仅含本板配置模型；unchanged 轻量响应也照常透出。
      d.probeEnabled = cfg(d).probeEnabled
      d.probeIntervalMin = cfg(d).probeIntervalMin
      var __mh = state.modelHealth || {}
      d.modelHealth = core.modelHealthView(d, __mh[sid], { sid: sid, badModels: state.badModels, modelCooldown: state.modelCooldown, now: Date.now() })
      // 工作模式派生字段：UI 只读这一个字段决定三档选中态（不落盘，写入仍走 boardMode/teamMode）
      d.workMode = deriveWorkMode(d)
      // ===== board 级 token 消耗聚合（现算，不落盘）：总量 + 输入/输出/缓存读 + 按模型 + 任务 Top8 =====
      // 统计范围（args.range 可选 { from, to } 本地日）：仪表盘的「统计范围」筛选对 Token 区的
      // 模型分布 / Top8 / 累计生效——run 级数据只在 host，所以过滤必须在 host 做（客户端只拿聚合，没法自己裁）。
      // 缺省/空范围 = 现状逐字不变（aggregateUsageSummary 内部判定，空串不算范围）。
      d.usageSummary = aggregateUsageSummary(d.tasks, args && args.range)
      // ===== 记分卡聚合底座（task-muxhtgh9 卡2）：usageSummary.scoreboard =====
      // 模型×角色×规模段八指标桶 + 全局质量趋势 rollup；与 usageSummary 同一 range 口径（run 日落点裁剪）。
      // 增量缓存 state.scoreboardCache[sid]：键=(taskCount, 最新落定时刻)，命中则提取层零重算，
      // 范围裁剪在装配层现算（缓存的是未裁剪归一化记录，不随范围漂移）。
      d.usageSummary.scoreboard = buildScoreboard(d.tasks, args && args.range, state.scoreboardCache[sid] || (state.scoreboardCache[sid] = {}))
      // ===== 主窗口（本会话对话）消耗单列（task-muwsol23）=====
      // 数据源 = 本看板所属主会话自己的 v4 日志，readMainWindowUsage 增量尾读聚合
      // （缓存 state.mainWindowUsageCache，键=会话 id：文件不变零读、变大只读增量、变小/轮换全量重读一次）。
      // 隔离红线：只挂 usageSummary.mainWindow——**不进 Top8 / 「本看板累计」/ 架构健康与学习飞轮基数**
      // （那些仍只读 d.tasks 的 run 留账，本行挂账发生在聚合完成之后，互不影响）。
      // 随统计范围裁剪（assistant/message 事件本地日落点）；读不到/无 usage/任何失败 → null 不挂字段
      // （客户端静默不渲染该行），函数本体全 try/catch 绝不抛进 3s 轮询。
      var __mw = readMainWindowUsage(sid, sessionsRoot, args && args.range, state.mainWindowUsageCache)
      if (__mw) d.usageSummary.mainWindow = __mw
      // 架构自省 L1：healthHints 现算（纯函数零存储零 IO，近 50 卡窗口），客户端「架构健康」区超阈值才显示
      // 运行时健康自检（task-muxhrkbg）：dispatch.mjs 在 poolCycle 成功轮 / settleRunRecord 成功结算 /
      // 幽灵回收 >0 三处记内存心跳（state.poolHealth[sid]，不落盘），这里现算运行时 hint 拼在静态信号
      // **前面**（进行中的运行事故优先于架构建议）。capW 与 poolCycleBody 同口径：auto 模式且 root 存活
      // 才有派发义务（manual / 死会话 capW=0 → ①不判；alive=false → ②也不判——死会话不是冻结）。
      var __ph = state.poolHealth[sid] || (state.poolHealth[sid] = { bornAt: Date.now() })
      var __alive = !!rootForSession(sid)
      var __aw = 0
      var __rr = runsFor(sid)
      Object.keys(__rr).forEach(function (k) { var r0 = __rr[k]; if (r0 && r0.role === 'worker') __aw++ })
      var __capW = (__alive && (d.boardMode || 'auto') === 'auto') ? Math.max(0, cfg(d).maxWorkers - __aw) : 0
      var __rh = computeRuntimeHealthHints(d, __ph, { capW: __capW, now: Date.now(), alive: __alive })
      if (__rh.consumeReapNote) delete __ph.reapNote // 幽灵回收记录一次性：读一次即灭（过期未读也清，不留残渣）
      // 按表现荐模型 hint（卡5③，task-muxhu1zv）：scoreboard 已在上方就位，纯函数现算（中小卡 worker 桶
      // 合并后 runs≥10 且一次通过率≥90% 且有效均值较其他合格模型严格低 >30% → 黄条建议设默认 workerModel；
      // 无足够数据返回 null 不亮）。拼在尾部——运行时事故 > 架构信号 > 模型建议（建议性 hint 最不紧急）。
      var __mph = modelPerfHint(d.usageSummary.scoreboard)
      // 质量异动告警（异常驱动审视②）：scoreboard.trends 环比（一次通过率跌 / 超时率涨 / 驳回率涨），
      // 拼在静态架构信号之后、荐模型建议之前——质量事故 > 架构建议 > 模型建议（最不紧急垫底）。
      var __qch = qualityChangeHints(d.usageSummary.scoreboard)
      d.healthHints = __rh.hints.concat(computeHealthHints(d.tasks, cfg(d).artifacts)).concat(__qch).concat(__mph ? [__mph] : [])
      // 史诗父卡语义层：childStats 现算（零存储）——{ <parentId>: { total, settled, resolved, active, activeTitle } }，
      // 父卡列位置/进度展示的数据源；total 含已归档子任务，settled=resolved|cancelled|archived（resolved 为
      // 兼容别名同值），因此归档子卡不会让进度分母缩水（task-muupgfot）；只有无任何子任务的父卡才不出键
      d.childStats = aggregateChildStats(d.tasks)
      // ===== 风险队列「待你过目」：reviewHint 现算不落库（异常驱动审视①，task-muzikj1y）=====
      // 四硬信号 + 两软信号（软信号仅质量异动告警激活期间计入，读 __qch 非空）现算后挂到每张卡，
      // get-tasks 透出；唯一新落库字段=reviewedAt（mark-reviewed RPC 落）。挂在 tasksHash 之前——
      // reviewHint + reviewedAt 都驱动列表渲染，须进 hash 序列化口径（否则已阅/软信号联动不重渲染）。
      var __rhints = core.computeReviewHints(d.tasks, { qualityAlertActive: __qch.length > 0 })
      for (var __ri = 0; __ri < (d.tasks || []).length; __ri++) {
        var __rkt = d.tasks[__ri]
        if (__rkt && __rhints[__rkt.id]) __rkt.reviewHint = __rhints[__rkt.id]
      }
      // 渲染变更检测（反馈 n-mut9rzs2mkhg）：tasks 关键字段的稳定 hash（纯函数，口径见 core.tasksHash），
      // 客户端 3s 轮询 hash 相同则跳过 state.tasks 赋值 + notify
      d.tasksHash = tasksHash(d.tasks)
      // ===== 条件请求瘦身（task-mv492for，巡检实证 n-mv2turd1o3iv）：轮询载荷 1.34MB→KB 级 =====
      // 客户端轮询带上轮 tasksHash 作 args.ifHash：一致说明任务列表实质没变——reviewHint 挂在卡上
      // 已进 hash 序列化口径；childStats 纯由 tasks 派生（输入 status/parentId 已覆盖）；usageSummary/
      // healthHints/poolStatus/childStats/各开关是 KB 级聚合，unchanged 分支照常现算返回（上方赋值链不动）。
      // 响应只剔 tasks 全量（description/context/runs/deliverable 全文——1.34MB 大头全在这），
      // 客户端收 unchanged:true 保留 state.tasks 不动（见 kernel.js fetchTasks 的 unchanged 分支）。
      // 不带 ifHash 的老客户端与 includeArchived（归档 tab 数据源 fetchArchived）一律走原有全量分支，零回归。
      if (args && args.ifHash && args.ifHash === d.tasksHash && !args.includeArchived) {
        var __light = Object.assign({}, d)
        delete __light.tasks
        __light.unchanged = true
        return __light
      }
      return d })
    // 派发前上下文预览：主 agent 用它确认"我将注入给子代理的瘦身清单"是否足够（不发任务、不落盘）
    handle('preview-context', async function (args) {
      rpcSessionId(args) // 副作用保留：注册已知会话（15s 心跳轮询集合）；清单组装本身已不依赖会话工作区
      var files = Array.isArray(args.contextFiles) ? args.contextFiles.map(String).slice(0, 20) : []
      var notes = typeof args.contextNotes === 'string' ? args.contextNotes.slice(0, 8000) : ''
      if (!files.length && !notes.trim()) return { ok: false, error: 'contextFiles/contextNotes 至少提供一个' }
      var pack = ''
      try { pack = readContextPack({ context: { files: files, notes: notes } }) } catch (e) { return { ok: false, error: '清单组装失败: ' + String(e).slice(0, 120) } }
      return { ok: true, filesCount: files.length, notesLen: notes.length, pack: pack, empty: !pack }
    })
    // 活动心跳：读子代理会话日志的最后一帧，提取最近的动作摘要（卡片/详情页展示"现在跑到哪了"）
    handle('agent-activity', async function (args) {
      var sid = rpcSessionId(args)
      var rec = runsFor(sid)[args.taskId]
      if (!rec) return { ok: true, activity: null, reason: 'no active run' }
      // 会话 id 统一取 rec.id：continuable Worker 的 rec 没有 run（rec.run=null，只有 childId），
      // 一次性 run 的 rec.id === rec.run.id——两条路径在这里同构。
      var child = String(rec.id)
      try {
        // 子会话日志定位：直接扫描 ~/.dsh/sessions/*/<child>/session.vN.jsonl.zstd
        // （不再从看板路径反推 workspace——那依赖进程 cwd 凑巧等于工作区，曾是隐性 bug）
        // v0.1.7 起日志文件名带格式版本号（session.v4.jsonl.zstd），旧会话是
        // session.v3.jsonl.zstd / session.jsonl.zstd——按新到旧逐个探测。
        // 定位与分帧和 readRunUsage 共用同一套 helper（findRunLog / readLogBytes / readLogFrames）。
        var log = findRunLog(child)
        if (!log) return { ok: true, activity: null, reason: 'log not found' }
        // 只同步读末尾 2MB（日志追加写，末帧必在尾部）——整文件 readFileSync 在大日志上
        // 会造成数十毫秒级同步 I/O，多任务轮询时叠加成全局卡顿
        var buf = readLogBytes(log, 2 * 1024 * 1024)
        if (!buf) return { ok: true, activity: null, reason: 'log unreadable' }
        // 追加写多帧格式：最新事件在末帧。但末帧可能只有 step/end、turn/end 这类
        // 结算事件（v4 一帧只装一个step的增量），单解一帧经常捞不到动作 → 从新到旧
        // 最多回扫 3 帧，找到第一个动作摘要即止（成本仍受控：每帧只是一次 zstd 解压）
        var frames = readLogFrames(buf, 3)
        var activity = null
        for (var fi = 0; fi < frames.length && !activity; fi++) {
          var evs = frames[fi]
          for (var i = evs.length - 1; i >= 0 && !activity; i--) {
            var e = evs[i]
            var dta = (e && e.data) || {}
            if (e && e.type === 'tool/call' && dta.name) activity = '🔧 ' + dta.name + ' ' + String(dta.arguments || '').replace(/\s+/g, ' ').slice(0, 90)
            // v4：助手文本在 assistant/message 的 content 块里；v3 及以前是 assistant/chunk 流片
            else if (e && e.type === 'assistant/message') {
              var msg = dta.message || {}
              var blocks = Array.isArray(msg.content) ? msg.content : []
              for (var b = blocks.length - 1; b >= 0; b--) { if (blocks[b] && blocks[b].type === 'text' && String(blocks[b].text || '').trim()) { activity = '💬 ' + String(blocks[b].text).replace(/\s+/g, ' ').slice(0, 120); break } }
            }
            else if (e && e.type === 'assistant/chunk' && dta.block && dta.block.type === 'text' && dta.block.text && dta.block.text.trim()) activity = '💬 ' + dta.block.text.replace(/\s+/g, ' ').slice(0, 120)
          }
        }
        return { ok: true, activity: activity }
      } catch (e) { return { ok: true, activity: null, reason: String(e).slice(0, 80) } }
    })
    // 全局多会话总览：聚合本机所有看板的任务计数（只读，供 dashboard 跨会话视图）
    handle('list-boards', async function (args) {
      var home = boardHome()
      var out = []
      var files
      try { files = fsNode.readdirSync(home).filter(function (f) { return f.indexOf('tasks-') === 0 && f.slice(-5) === '.json' }) } catch (e) { return { ok: true, boards: [] } }
      for (var i = 0; i < files.length; i++) {
        try {
          var d = JSON.parse(fsNode.readFileSync(path.join(home, files[i]), 'utf8'))
          if (!vt(d)) continue
          var counts = { pending: 0, inProgress: 0, verifying: 0, resolved: 0, blocked: 0 }
          var titles = []
          var lastTs = ''
          d.tasks.forEach(function (t) {
            if (t.status === 'archived') return
            if (counts[t.status] !== undefined) counts[t.status]++
            if (t.status === 'in-progress' || t.status === 'verifying' || t.status === 'blocked') titles.push(t.title)
            ;(t.history || []).forEach(function (h) { if (h.timestamp > lastTs) lastTs = h.timestamp })
          })
          out.push({ session: d.ownerSession, boardMode: d.boardMode || 'auto', teamMode: !!d.teamMode, counts: counts, activeTitles: titles.slice(0, 3), lastActivity: lastTs })
        } catch (_) {}
      }
      out.sort(function (a, b) { return (b.lastActivity || '').localeCompare(a.lastActivity || '') })
      return { ok: true, boards: out }
    })
    handle('claim-task', async function (args) { var sid = rpcSessionId(args); var actor = rpcActor(args); return mutateLocked(sid, function (d) { var t = d.tasks.find(function (x) { return x.id === args.taskId }); if (!t) return { ok: false, error: 'not found' }; var err = claimCheck(d, t, actor); if (err) return { ok: false, error: err }; claimApply(d, t, actor, 'manual claim via board'); return { ok: true, task: t } }) })
    handle('resolve-task', async function (args) { var sid = rpcSessionId(args); var actor = rpcActor(args); return mutateLocked(sid, function (d) { var t = d.tasks.find(function (x) { return x.id === args.taskId }); if (!t) return { ok: false, error: 'not found' }; if (t.status !== 'in-progress') return { ok: false, error: 'not in-progress' }; return resolveApply(d, t, actor, args.status, args.resolution, args.resolution || args.status) }) })
    handle('verify-task', async function (args) { var sid = rpcSessionId(args); var actor = rpcActor(args); return mutateLocked(sid, function (d) { var t = d.tasks.find(function (x) { return x.id === args.taskId }); if (!t) return { ok: false, error: 'not found' }; if (t.status !== 'verifying') return { ok: false, error: 'not verifying' }; var __act = activeRunOf(sid, t); if (__act && __act.role === 'verifier' && args.force !== true) return { ok: false, error: 'Verifier 还在跑（run ' + __act.id + '），提前裁决将丢弃它的独立结论。确认提前裁决请加 force:true', verifierActive: __act.id }; delete t.escalation; delete t.verifyRetries; var r = verifyApply(d, t, actor, args.verdict, args.comment); if (args.verdict === 'rejected') { t.verification = { verdict: 'rejected', summary: args.comment || '', checks: '', at: new Date().toISOString(), by: actor }; pushRejection(t, args.comment, '', t.verification.at, actor); pushRejectLesson(d, t, args.comment); r.hint = REJECT_REDISPATCH_HINT } return r }) })
    handle('archive-task', async function (args) { var sid = rpcSessionId(args); var actor = rpcActor(args); return mutateLocked(sid, function (d) { var t = d.tasks.find(function (x) { return x.id === args.taskId }); if (!t) return { ok: false, error: 'not found' }; var __ae = archiveErr(sid, t); if (__ae) return { ok: false, error: __ae }; return archiveApply(d, t, actor, 'manual archive') }) })
    // ===== 已阅落账（异常驱动审视①③）：打开详情页即幂等落 reviewedAt（唯一新落库字段）=====
    // 幂等只写一次：已有 reviewedAt 就原样返回、绝不重写（时间戳不漂移、history 不刷屏）；
    // 后续重复打开详情页零副作用。reviewedAt 进 tasksHash 序列化口径 → 落账后下一轮 get-tasks hash 变化，
    // 客户端列表徽章/chip 即时消失（配合 kernel.fetchTasks 的 hash 短路渲染节约）。
    handle('mark-reviewed', async function (args) { var sid = rpcSessionId(args); return mutateLocked(sid, function (d) { var t = d.tasks.find(function (x) { return x.id === args.taskId }); if (!t) return { ok: false, error: 'not found' }; if (!t.reviewedAt) t.reviewedAt = new Date().toISOString(); return { ok: true, taskId: t.id, reviewedAt: t.reviewedAt } }) })
    // ===== 任务删除通道（真删，无 undo）=====
    // 背景：archive-task 只收 resolved/cancelled，草稿/误建卡片此前没有任何下线通道（只能永远挂着）。
    // 状态门禁（delete-task 与 batch-op delete 共用本函数，保证两条入口语义完全一致）：
    //   draft / pending / blocked → 允许删（未产生任何执行痕迹，删了不丢信息）
    //   in-progress / verifying   → 拒绝，提示先 terminate-agent 终止（避免把在跑的 run 变成孤儿）
    //   resolved / cancelled      → 拒绝，引导用 archive-task（已落定任务留档可检索）
    //   archived                  → 幂等 ok（已不在活跃看板里，重复调用不报错）
    // 未归档子任务（parentId 指向本任务且 status !== 'archived'）存在时拒删：父卡一删子任务的
    // parentId 就成了悬空引用（checkParentAuto / 上下文继承都会失效），必须先处理子任务。
    // 返回 { err: '...' } 或 { mode: 'already' }；调用方按需转成各自的返回体。
    function deleteGate(d, t) {
      if (t.status === 'in-progress' || t.status === 'verifying') return { err: '任务正在执行中，请先用 terminate-agent 终止（in-progress 回待办、verifying 换 verifier 接手）再删除' }
      if (t.status === 'resolved' || t.status === 'cancelled') return { err: '已落定任务请用归档（archive-task），不要删除' }
      if (t.status === 'archived') return { mode: 'already' }
      // 允许态只剩 draft / pending / blocked；其他未知状态（老看板/人工改档）一律拒删，宁可保守
      if (t.status !== 'draft' && t.status !== 'pending' && t.status !== 'blocked') return { err: '任务状态 ' + t.status + ' 不在可删除范围（仅草稿/待办/阻塞可删）' }
      var live = gsb(t.id, d.tasks).filter(function (c) { return c.status !== 'archived' })
      if (live.length) return { err: '该任务还有 ' + live.length + ' 个未归档子任务（' + live.map(function (c) { return c.title || c.id }).slice(0, 3).join('、') + '），请先删除或归档子任务' }
      return { mode: 'ok' }
    }
    // 单任务删除：真删（从 d.tasks 数组移除），不写 history（记录随任务一起消失），不留档、无 undo。
    // console.error 留一行操作日志，便于事后溯源"某个卡片什么时候被谁删了"。
    handle('delete-task', async function (args) {
      var sid = rpcSessionId(args); var actor = rpcActor(args)
      if (!args.taskId) return { ok: false, error: 'taskId required' }
      return mutateLocked(sid, function (d) {
        var t = d.tasks.find(function (x) { return x.id === args.taskId })
        if (!t) return { ok: false, error: 'not found' }
        var g = deleteGate(d, t)
        if (g.mode === 'already') return { ok: true, deleted: t.id, alreadyArchived: true }
        if (g.err) return { ok: false, error: g.err }
        d.tasks = d.tasks.filter(function (x) { return x.id !== t.id })
        console.error('[task-board] delete-task: ' + t.id + ' «' + String(t.title || '').slice(0, 60) + '» (status=' + t.status + ') by ' + actor)
        return { ok: true, deleted: t.id }
      })
    })
    // ===== 任务取消通道（task_cancel 工具与 cancel-task RPC 共享，单一行为口径）=====
    // 背景：主窗口作废一张 pending/draft/blocked 卡无正规通道——archive 拒收、update 无 status、
    // delete 是真删（丢留档）。取消=显式放弃：置 cancelled + 留档可检索、可在归档 tab 恢复待办。
    // 状态门禁（与 deleteGate 同居「门禁在接线层」分工）：
    //   draft / pending / blocked             → 允许（未产生执行痕迹）
    //   in-progress 且 claimedBy=spawn-pending → 允许（派发瞬时占位，无真实 run，cancelApply 内回退占位）
    //   in-progress（真实 run）/ verifying     → 拒绝，提示先 terminate-agent 终止
    //   resolved                              → 拒绝，引导用 archive-task（已落定任务留档可检索）
    //   cancelled / archived                  → 幂等 ok（已在取消/归档态）
    // 返回 null（放行）或 { err }（拒绝）或 { mode: 'already' }（幂等）。
    function cancelGate(t) {
      if (t.status === 'in-progress' && t.claimedBy === 'spawn-pending') return null
      if (t.status === 'in-progress' || t.status === 'verifying') return { err: '任务正在执行中，请先用 terminate-agent 终止（in-progress 回待办、verifying 换 verifier 接手）再取消' }
      if (t.status === 'resolved') return { err: '已落定任务请用归档（archive-task），不要取消' }
      if (t.status === 'cancelled' || t.status === 'archived') return { mode: 'already' }
      if (t.status !== 'draft' && t.status !== 'pending' && t.status !== 'blocked') return { err: '任务状态 ' + t.status + ' 不在可取消范围（仅草稿/待办/阻塞可取消）' }
      return null
    }
    async function doCancel(sid, actor, taskId, reason) {
      return mutateLocked(sid, function (d) {
        var t = d.tasks.find(function (x) { return x.id === taskId })
        if (!t) return { ok: false, error: 'not found' }
        var g = cancelGate(t)
        if (g) {
          if (g.mode === 'already') return { ok: true, task: t, alreadyCancelled: true }
          return { ok: false, error: g.err }
        }
        var note = (reason && String(reason).trim()) ? ('取消: ' + String(reason).trim().slice(0, 200)) : '取消'
        return cancelApply(d, t, actor, note)
      })
    }
    handle('cancel-task', async function (args) { return doCancel(rpcSessionId(args), rpcActor(args), args.taskId, args.reason) })
    handle('update-task', async function (args) { var sid = rpcSessionId(args); var actor = rpcActor(args); if (args.hooks !== undefined && hooksDenied(actor)) return { ok: false, error: HOOKS_MAIN_ONLY }; if (args.touches !== undefined && hooksDenied(actor)) return { ok: false, error: TOUCHES_MAIN_ONLY }; var existsFn = existsInSession(sid); if (args.cwd !== undefined && hooksDenied(actor)) return { ok: false, error: CWD_MAIN_ONLY }; var cwdV = args.cwd !== undefined ? validateTaskCwd(args.cwd) : null; if (cwdV && cwdV.error) return { ok: false, error: cwdV.error }; /* 力度路由卡级字段（task-mvnemvf5）：size 枚举校验 + model 合法清单校验（空串=清除）；model 校验要异步拉网关清单，必须在锁外完成 */ if (args.size !== undefined) { var __szV = typeof args.size === 'string' ? args.size.trim() : ''; if (__szV !== '' && TASK_SIZES.indexOf(__szV) < 0) return { ok: false, error: '非法 size: ' + String(args.size) + '（合法值: light/standard/heavy，空串=清除）' } } if (args.model !== undefined) { var __cmv = typeof args.model === 'string' ? args.model.trim() : ''; if (__cmv) { var __cme = await cardModelErr(__cmv); if (__cme) return { ok: false, error: __cme } } } var __res = await mutateLocked(sid, function (d) { var t = d.tasks.find(function (x) { return x.id === args.taskId }); if (!t) return { ok: false, error: 'not found' }; var __pre = null; var __depWarn = null; /* dependsOn 后补软提示（task-mv9yupm4②）：在飞卡写依赖时挂返回体 warning 字段 */
      /* ===== 锁内全量 preflight（反馈 n-mx6jxuoqx1ku）：任何 ok:false 必须零副作用 =====
         根因：mutateLocked 对非 null 返回（含 ok:false）一律 wt 整板落盘——校验若发生在写入之后，
         拒绝返回时已写入的字段会被持久化（事故：in-progress 卡一次误带 description=''+touches=[]，
         返回 ok:false 但 description 已被清空落盘）。锁内一切可失败校验（touches 生命周期 / dependsOn
         环检测 / publish 双闸 / hooks 形状）全部前移到任何字段写入之前；preflight 只读不写，失败整单
         零副作用（不改 task 任何字段、不落 history/messages）；通过后进入写入阶段，顺序/留痕/软提示
         语义逐字保持。锁外预校验（角色门禁/cwd/size/model）本就先于 mutateLocked，无需动。失败点相对序
         （touches→dependsOn→publish→hooks）与旧实现一致，同一批错误入参返回同一错误。 */
      if (args.touches !== undefined && (t.status === 'in-progress' || t.status === 'verifying')) return { ok: false, error: TOUCHES_RUNNING_ERR };
      if (args.dependsOn !== undefined) { var __pfDep = validateDeps(d, t.id, args.dependsOn); if (__pfDep) return { ok: false, error: __pfDep } }
      if (args.publish) {
        if (t.status !== 'draft') return { ok: false, error: 'not a draft' };
        /* Team 硬闸（task-mvomad2c）：缺档草稿拒发布。size 有效值=本次传入优先——旧写入顺序里 size
           落卡发生在 publish 门禁之前，「同调用先赋 size 再发布一把过」语义在此等价预演 */
        var __pfSize = args.size !== undefined ? (typeof args.size === 'string' ? args.size.trim() : '') : t.size;
        if (d.teamMode && TASK_SIZES.indexOf(__pfSize) < 0) return { ok: false, error: core.TEAM_SIZE_REQUIRED_ERR };
      }
      if (args.hooks !== undefined) { var __pfHooks = normalizeHooks(args.hooks); if (__pfHooks.error) return { ok: false, error: __pfHooks.error } }
      /* ===== 写入阶段（可失败校验已全数通过，以下只写不退） ===== */ if (args.title !== undefined) t.title = args.title; if (args.description !== undefined) t.description = args.description; /* cwd/worktree 主窗口安全修正：允许在飞卡纠错，但子代理在入口已被拒；实际变更落 history */ if (args.cwd !== undefined) { var __oldCwd = typeof t.cwd === 'string' ? t.cwd : ''; var __nextCwd = cwdV.cwd; if (__nextCwd) t.cwd = __nextCwd; else delete t.cwd; if (__oldCwd !== __nextCwd) ah(t, t.status, t.status, actor, 'cwd 更新：' + (__oldCwd || '（继承父会话）').slice(0, 160) + ' → ' + (__nextCwd || '（继承父会话）').slice(0, 160)) } /* touches 更新通道（task-mvxw7hn5）：运行态门禁已在 preflight 前置拦截；applyTouchesUpdate 保归一化+留痕单一口径（其内置生命周期门禁留作纵深防御，写阶段状态未变故不可达） */ if (args.touches !== undefined) { var __txe = applyTouchesUpdate(t, actor, args.touches); if (__txe.error) return { ok: false, error: __txe.error } } if (args.priority !== undefined) t.priority = args.priority; if (args.tags !== undefined) t.tags = Array.isArray(args.tags) ? args.tags.map(function (s) { return String(s).trim() }).filter(function (s) { return s.length > 0 }) : []; if (args.assignMode !== undefined) t.assignMode = args.assignMode; if (args.assignee !== undefined) t.assignee = args.assignee || null; /* 力度路由卡级字段落卡（task-mvnemvf5）：合法性已在锁外验过；空串=删字段清除（缺字段=标档/无特例语义，存量卡零迁移） */ if (args.size !== undefined) { var __sv = typeof args.size === 'string' ? args.size.trim() : ''; if (__sv) t.size = __sv; else delete t.size } if (args.model !== undefined) { var __mv2 = typeof args.model === 'string' ? args.model.trim() : ''; if (__mv2) t.model = __mv2; else delete t.model } if (args.dependsOn !== undefined) { t.dependsOn = args.dependsOn; /* 环检测已在 preflight 前置通过 */ /* task-mv9yupm4②：在飞卡（in-progress 含 spawn-pending 占位 / verifying）写依赖只软提示——本次 run 的 prompt 已注入、不受新依赖影响（在途 spawn 由落闸锁内重验 depsSatisfied 兜底否决）；不拒写不写历史 */ if (t.status === 'in-progress' || t.status === 'verifying') __depWarn = '卡已在执行中，依赖变更不影响本次 run' } if (args.pipeline !== undefined) { t.pipeline = args.pipeline; t.pipelineAuto = false } if (args.contextFiles !== undefined) { if (!t.context) t.context = { files: [], docs: [], instructions: '', notes: '', relatedTasks: [], prerequisites: '' }; t.context.files = Array.isArray(args.contextFiles) ? args.contextFiles.map(String).slice(0, 20) : [] } if (args.contextNotes !== undefined) { if (!t.context) t.context = { files: [], docs: [], instructions: '', notes: '', relatedTasks: [], prerequisites: '' }; t.context.notes = typeof args.contextNotes === 'string' ? args.contextNotes.slice(0, 8000) : '' } if (args.publish) { t.status = 'pending'; /* not-a-draft 与 Team 缺档双闸已在 preflight 前置通过 */ ah(t, 'draft', 'pending', actor, 'published'); /* 调研门禁③：发布的是 epic（有子任务）时轻量预检子任务调研注入，缺失挂返回值由锁外 pushSysNote 汇总 */ __pre = epicPrecheck(d.tasks, t.id, existsFn) } if (args.unfreeze && t.frozen) { delete t.frozen; delete t.frozenAt; delete t.frozenBy; delete t.waitingLock; ah(t, t.status, t.status, actor, '解除冻结，重新进入派发池') } if (args.resetToPending) { var ps = t.status; t.status = 'pending'; t.claimedBy = null; t.claimedAt = null; t.resolvedAt = null; t.resolution = null; delete t.retryCount; delete t.stuckSince; delete t.cancelledAt; ah(t, ps, 'pending', actor, 'reset to pending after edit') }; if (args.hooks !== undefined) applyHooks(t, args.hooks); /* 形状已在 preflight 验过，此处只合并落卡 */ t.lintWarnings = draftLint(t, draftLintIo(sid, d.ownerCwd)); var __out = { ok: true, task: t }; if (__depWarn) __out.warning = __depWarn; if (__pre && __pre.missing.length) __out.epicPrecheck = __pre; return __out }); afterPublishPrecheck(sid, args.taskId, __res); return __res })
    handle('set-board-mode', async function (args) { var sid = rpcSessionId(args); return mutateLocked(sid, function (d) { d.boardMode = args.mode === 'manual' ? 'manual' : 'auto'; if (d.boardMode === 'manual' && d.teamMode) { d.teamMode = false; teamModeCache[sid] = false }; return { ok: true, boardMode: d.boardMode, teamMode: !!d.teamMode, workMode: deriveWorkMode(d) } }) })
    handle('set-team-mode', async function (args) { var sid = rpcSessionId(args); return mutateLocked(sid, function (d) { d.teamMode = !!args.enabled; if (d.teamMode) d.boardMode = 'auto'; teamModeCache[sid] = d.teamMode; return { ok: true, teamMode: d.teamMode, boardMode: d.boardMode, workMode: deriveWorkMode(d) } }) })
    // 工作模式三档单入口（v75 UI 收敛）：一次写入 boardMode+teamMode 两个字段，
    // 复用与老 RPC 完全相同的写入语义（team 档强制 auto；list 档关 team）——
    // 老 RPC set-board-mode/set-team-mode 原样保留，旧客户端/脚本/E2E 不受影响。
    handle('set-work-mode', async function (args) {
      var sid = rpcSessionId(args)
      var m = args && args.mode
      var mode = (m === 'list' || m === 'team') ? m : 'auto' // 缺省/非法值兜底 auto
      return mutateLocked(sid, function (d) {
        if (mode === 'list') { d.boardMode = 'manual'; d.teamMode = false }
        else if (mode === 'team') { d.boardMode = 'auto'; d.teamMode = true }
        else { d.boardMode = 'auto'; d.teamMode = false }
        teamModeCache[sid] = !!d.teamMode // 同步 systemPrompt 引导段的 teamMode 缓存
        return { ok: true, mode: mode, workMode: deriveWorkMode(d), boardMode: d.boardMode, teamMode: !!d.teamMode }
      })
    })
    // 裁决回流（v74 一次性模型）：原 Worker 已结束，答案写入 history 后任务回 pending，
    // 下个派发周期 spawn 新 Worker，裁决内容随 prompt 注入（histNotes 匹配"裁决"）
    // 结构化动作（裁决竞态保护）：
    //   action='resume'（默认，保持现状）= 裁决后立即回到派发池，~50ms 内被自动重派；
    //   action='hold' = 任务置 frozen 冻结，不参与任何自动派发（pickDispatch 跳过），
    //     留给主窗口补 dependsOn/补上下文的时间窗口，补完再显式解冻（unfreeze-task）。
    //   hold 时 mutateLocked 传 skipKick：冻结任务本就不该派发，省掉一次无意义的 poolCycle。
    // ===== 仲裁扩权入锁（task-mvonytz3①③⑤，实证缝隙：运行中扩权的文件不进锁注册表）=====
    // expandTouches:[...]：host 校验路径形态（normTouch 归一 + 非空字符串过滤 + 去重）后并入
    // 卡上 extraTouches 运行时字段落盘（touches 审计原值不动）+ history/messages 双留痕——
    // 扩权即刻参与锁语义（core 读侧三处按有效锁集取）。仅主窗口可写（角色门禁同 hooks：
    // 子代理给自己的锁边界扩权 = 既当运动员又当裁判，直接拒）。
    // 冲突预检（不阻断）：扩出的文件正被他卡有效锁持有 → 返回体 conflictWarning 点名持锁卡，
    // 由主窗口决策并行/错时。hold + 撞锁 → 落 waitingLock:{files,heldBy,at} 结构化字段
    //（与 frozen 共存）——等锁自动复工链：poolCycle 每轮扫到锁全释放即自动解冻回派发池。
    // extraTouches 安全配额（task-mx3p5zum，n-mx37jvre3sqy 实证）：正常 touches 声明上限仍是
    // 20（normTouches，勿动）——扩权是运行中边界修正，仲裁一次放行整目录文件清单（实证 27 项）
    // 必须整批可落；200 是防失控清单撑爆 prompt/看板文件的兜底闸，超限整批拒绝（见 doResolveEscalation）。
    var MAX_EXTRA_TOUCHES = 200
    async function doResolveEscalation(sid, actor, taskId, answer, action, expandTouches) {
      var act = action === 'hold' ? 'hold' : 'resume'
      var expandIn = null
      if (expandTouches !== undefined && expandTouches !== null) {
        if (hooksDenied(actor)) return { ok: false, error: 'expandTouches 仅主窗口可登记（子代理无扩权权限）' }
        if (!Array.isArray(expandTouches)) return { ok: false, error: 'expandTouches 需为路径字符串数组（如 ["src/x.mjs"]）' }
        expandIn = []
        for (var ei = 0; ei < expandTouches.length; ei++) {
          var eraw = expandTouches[ei]
          if (typeof eraw !== 'string') continue
          var ev = core.normTouch(eraw)
          if (ev && expandIn.indexOf(ev) < 0) expandIn.push(ev)
        }
        if (expandTouches.length && !expandIn.length) return { ok: false, error: 'expandTouches 无有效路径（条目需为非空字符串路径）' }
      }
      var result = await mutateLocked(sid, function (d) {
        var t = d.tasks.find(function (x) { return x.id === taskId })
        if (!t) return { ok: false, error: 'not found' }
        if (!t.escalation) return { ok: false, error: 'not escalated' }
        // 扩权配额预检（task-mx3p5zum）：在任何落账动作之前判定——超限整批拒绝（ok:false、
        // escalation/answer/messages 零改动，卡保持 escalated，主窗口可缩清单〔如改按目录 glob〕
        // 重新仲裁）。禁止部分成功：旧版静默截断（只落前 20 项、余项丢失且无任何回显）正是要
        // 消灭的形态；去重后已在卡上的项不占新增配额（extFresh 只数真正要新落的）。
        if (expandIn) {
          var extNow = Array.isArray(t.extraTouches) ? t.extraTouches : []
          var extFresh = []
          for (var pi = 0; pi < expandIn.length; pi++) if (extNow.indexOf(expandIn[pi]) < 0) extFresh.push(expandIn[pi])
          if (extNow.length + extFresh.length > MAX_EXTRA_TOUCHES) {
            return { ok: false, error: 'expandTouches 超出 extraTouches 安全上限 ' + MAX_EXTRA_TOUCHES + ' 条（卡上现存 ' + extNow.length + ' + 本次拟新增 ' + extFresh.length + '）——为杜绝静默截断/部分成功，本批整体拒绝且卡保持 escalated；请缩减清单（如改用目录 glob 声明）后重新仲裁' }
          }
        }
        var escQ = String(t.escalation.question || '') // 先留档：下面 delete 后就没得取了
        delete t.escalation
        if (!Array.isArray(t.messages)) t.messages = []
        var arbAt = new Date().toISOString()
        t.messages.push({ kind: 'arbitration', text: answer || '', at: arbAt, by: actor, action: act })
        // 学习飞轮 v1：主窗口的裁决结论是最值钱的教训来源（Worker 会在同一个坑里反复上报）
        // → 生成候选教训（场景/疑问/裁决结论），由主窗口决定要不要沉淀进笔记/记忆工具。
        pushArbitrationLesson(d, t, escQ, answer || '', arbAt)
        ah(t, t.status, t.status, actor, (act === 'hold' ? '主窗口裁决（挂起冻结）: ' : '主窗口裁决: ') + (answer || '').slice(0, 200))
        // ===== 仲裁扩权落账（task-mvonytz3①）：并入 extraTouches + 双留痕 =====
        // 原子全量登记（task-mx3p5zum）：旧版按「卡上 extraTouches 20 项」的循环上界静默截断
        //（length<20 条件），27 项清单只落前 20、余 7 项丢失且无任何回显（第二次仲裁时卡已回
        // pending 报 not escalated）。现配额预检已把超限整批挡在落账之前（上方），这里必然在
        // 配额内——全量原子登记；去重语义不变：已在卡上的项跳过入账、进 expandSkipped 回显。
        var expandAdded = [], expandSkipped = []
        if (expandIn && expandIn.length) {
          if (!Array.isArray(t.extraTouches)) t.extraTouches = []
          for (var ai = 0; ai < expandIn.length; ai++) {
            if (t.extraTouches.indexOf(expandIn[ai]) < 0) { t.extraTouches.push(expandIn[ai]); expandAdded.push(expandIn[ai]) }
            else expandSkipped.push(expandIn[ai])
          }
          if (expandAdded.length) {
            ah(t, t.status, t.status, actor, '主窗口裁决扩权登记：extraTouches 并入 ' + expandAdded.length + ' 项（' + expandAdded.join('、') + '），即刻参与文件锁语义')
            // 卡消息留一条：重派/续跑的 Worker prompt 经 buildMessages 带上——下任 Worker 能看到真实边界已扩
            t.messages.push({ kind: 'touches-expand', text: '🔓 仲裁扩权：本卡文件边界新增 ' + expandAdded.join('、') + '（已并入 extraTouches，参与文件锁语义与计划闸口边界比对）', at: arbAt, by: actor })
          }
        }
        // ===== 冲突预检（task-mvonytz3③，不阻断）+ 撞锁等锁登记（⑤）=====
        var lockHits = expandAdded.length ? core.planLockConflicts(d, t.id, expandAdded) : []
        var conflictWarning = ''
        if (lockHits.length) conflictWarning = '⚠️ 扩权冲突预检：' + lockHitText(lockHits) + '——已照常登记（不阻断）；请评估与持锁卡错时并行，或 action=hold 进等锁自动复工链'
        if (act === 'hold' && lockHits.length) {
          var heldBy = []
          lockHits.forEach(function (h) { h.holders.forEach(function (x) { if (heldBy.indexOf(x.id) < 0) heldBy.push(x.id) }) })
          t.waitingLock = { files: lockHits.map(function (h) { return h.file }), heldBy: heldBy, at: arbAt }
          ah(t, t.status, t.status, actor, '撞锁等锁：waitingLock 落卡（' + t.waitingLock.files.join('、') + ' ← ' + heldBy.join('、') + '），持锁卡释放后自动解冻复工')
        }
        // in-progress 的歧义任务：回 pending 重派（新 Worker 带裁决上下文）；verifying 的 verifier 故障升级：保持待审，下轮派新 verifier
        if (t.status === 'in-progress') { var ps = t.status; t.status = 'pending'; t.claimedBy = null; t.claimedAt = null; ah(t, ps, 'pending', 'system', act === 'hold' ? '带裁决挂起冻结（不参与自动派发）' : '带裁决重新排队') }
        if (act === 'hold') { t.frozen = true; t.frozenAt = new Date().toISOString(); t.frozenBy = actor; ah(t, t.status, t.status, actor, '冻结：不参与自动派发，待主窗口补完上下文后解冻') }
        else { delete t.frozen; delete t.frozenAt; delete t.frozenBy; delete t.waitingLock } // resume 一律清等锁标记（不等锁即复工）
        var out = { ok: true, task: t, answer: answer || '', action: act, frozen: !!t.frozen }
        if (expandIn) out.extraTouches = Array.isArray(t.extraTouches) ? t.extraTouches.slice() : []
        // 扩权可观测字段（task-mx3p5zum，n-mx37jvre3sqy）：added=本次新落账 / skipped=去重跳过
        //（已在卡上） / dropped=预检阶段被过滤的无效与入参重复条目数 / remaining=配额余量。
        // added+skipped=本次有效清单全量（无静默丢失，可与 extraTouches 长度差交叉核对）。
        if (expandIn) {
          out.expandAdded = expandAdded
          out.expandSkipped = expandSkipped
          out.expandDropped = expandTouches.length - expandIn.length
          out.expandRemaining = MAX_EXTRA_TOUCHES - (Array.isArray(t.extraTouches) ? t.extraTouches.length : 0)
        }
        if (conflictWarning) out.conflictWarning = conflictWarning
        return out
      }, act === 'hold')
      return result
    }
    // 解冻（竞态保护配套通道）：清 frozen + 记历史 + 触发派发（mutateLocked 默认 kickCycle）
    async function doUnfreezeTask(sid, actor, taskId) {
      return mutateLocked(sid, function (d) {
        var t = d.tasks.find(function (x) { return x.id === taskId })
        if (!t) return { ok: false, error: 'not found' }
        if (!t.frozen) return { ok: false, error: 'not frozen' }
        delete t.frozen; delete t.frozenAt; delete t.frozenBy
        delete t.waitingLock // 手动解冻优先于等锁链（task-mvonytz3⑤）：人已放行，不再等锁
        ah(t, t.status, t.status, actor, '解除冻结，重新进入派发池')
        return { ok: true, task: t, unfrozen: true }
      })
    }
    handle('unfreeze-task', async function (args) { return doUnfreezeTask(rpcSessionId(args), rpcActor(args), args.taskId) })
    // 高优介入（v74）：有活跃 run 则直接打进其会话；无则只记录 history（下次派发随 prompt 注入）
    // 通道选择（v1.2.4）：steer 优先——下一个 step 边界即消费；followup 要等整个 turn 结束，
    // 长 turn 下干预形同失联（实测：Worker 单 turn 跑 10+ 分钟，「口径重写」类干预到位时活已按旧口径干完）。
    // steer 不可用（老宿主无此方法）或抛错时回退 followup。
    //
    // ===== continuable 通道补齐（task-muwox2ii，发版门禁 steer 套件 4/8 红的根因）=====
    // 病根：投递条件写的是 rec.run.localAgent——那是**一次性 run 的句柄**；continuable rec 没有 run
    //（持久子会话，卡1 起改由宿主续跑管理器持有，见 spawnOneShot 的 rec 形态），于是整段投递被跳过：
    // 干预没进任何会话、delivered 恒 false、channel 恒 ''，Worker 全程收不到指令（steer e2e 的
    // 「上报内容含干预标记」必红），而详情页仍记着「已干预」——人以为送达了。
    // 修法：continuable rec 改走与卡2 续跑同一族通道，三态降级（能实时送达就绝不留成「事后注入」）：
    //   ① 宿主 host-protocol 投递：Symbol.for('dsh.subagent.deliverPrompt') 是宿主为「适配器保留自有
    //     source 描述」留的符号键入口（dsh-subagent 里 Symbol.for 注册、实例上挂同名方法），
    //     delivery='steer' → 就近 step 边界消费；走它，子会话日志里记的仍是
    //     source.kind='plugin:dsh-agent-board' 的看板消息——与一次性路径 agent.steer(插件消息) 的存档
    //     形态一致（e2e 的「干预被消费」断言口径因此不用改）；
    //   ② 该符号不可用/抛错（老宿主、跨进程代理面）→ 回退公开 sendMessage（卡2 续跑同通道；宿主内部
    //     也是按 delivery='steer' 投递，只是 source 会被记成 agent-message）；
    //   ③ 仍然送不到（无 childId / root 不在线 / 会话已死）→ 回退既有记录注入（现状行为：干预文本进
    //     t.messages，下次派发随 prompt 注入），并在 history 里写明「未实时送达」，不让它冒充已送达。
    // 一次性 rec 走的仍是原分支：agent.steer → agent.followup 逐字不变。
    var DELIVER_PROMPT = (function () { try { return Symbol.for('dsh.subagent.deliverPrompt') } catch (_) { return null } })()
    // 投递用的取消信号（与 dispatch.mjs 的 makeSignal 同形）：只覆盖「入队前」的取消，构造不出来时退化为哑信号。
    function makeSignal() { try { return new AbortController().signal } catch (_) { return { aborted: false, addEventListener: function () {}, removeEventListener: function () {} } } }
    async function deliverContinuableIntervention(sid, taskId, rec, msg) {
      var childId = String((rec && rec.childId) || '')
      var subagents = ctx.subagents
      var parent = rootForSession(sid)
      // 判活口径（主窗口 2026-10-06 干预锐化）：continuable rec 的「能不能安全投递」=
      // childId 在 + **未被标记 settled**（立旗 = 结算通道正在认领 / 会话正在收尾，此刻投递要么打在
      // 正在关门的会话上、要么静默丢失）；任一不满足即不投，直接落「未实时送达」记录注入。
      // 刻意不照抄 dispatch.mjs 的 recIsLive：那是「幽灵回收」的**卡面证据**口径（注释明写不认
      // rec.settled——抢先摘表项会丢交付物），回答的是「这条表项还算不算在跑」；这里只回答「能不能投」。
      if (!childId || rec.settled === true || !subagents || !parent) return { delivered: false }
      // 干预消息形态与一次性路径**同一个构造**（makeMsg）：文案/source 逐字一致，两条通道的存档可对齐比对。
      var m = makeMsg('[高优先级干预] 来自主窗口/用户的指令：\n\n' + msg + '\n\n请优先响应此指令，然后继续当前任务。', 'notice', '高优干预: ' + taskId)
      // 符号键读取本身也包 try：跨进程代理面对未知符号的取属性可能直接抛（取不到就按「老宿主」降级）
      var host = null
      try { host = DELIVER_PROMPT ? subagents[DELIVER_PROMPT] : null } catch (_) { host = null }
      if (typeof host === 'function') {
        try {
          await host.call(subagents, parent, childId, m.content, m.source, makeSignal(), 'steer')
          return { delivered: true, channel: 'steer' }
        } catch (e) { console.error('[task-board] continuable 干预 host 投递失败 (task ' + taskId + '):', String(e)) }
      }
      if (typeof subagents.sendMessage === 'function') {
        try {
          await subagents.sendMessage(parent, childId, m.content, { signal: makeSignal() })
          return { delivered: true, channel: 'steer' }
        } catch (e) { console.error('[task-board] continuable 干预 sendMessage 回退失败 (task ' + taskId + '):', String(e)) }
      }
      return { delivered: false }
    }
    async function doIntervene(sid, actor, taskId, msg) {
      if (!(msg || '').trim()) return { ok: false, error: 'message required' }
      var rec = runsFor(sid)[taskId]
      var delivered = false
      var channel = ''
      var missedNote = ''
      if (rec && rec.continuable === true) {
        // continuable：没有本地 Agent 句柄，只能经宿主投递（三态降级见上）
        var ivr = await deliverContinuableIntervention(sid, taskId, rec, msg)
        delivered = ivr.delivered === true
        channel = ivr.channel || ''
        if (!delivered) missedNote = '（干预未能实时送达（会话不可用），已转为重派注入）'
      } else if (rec && rec.run && rec.run.localAgent) {
        var agent = rec.run.localAgent
        var m = makeMsg('[高优先级干预] 来自主窗口/用户的指令：\n\n' + msg + '\n\n请优先响应此指令，然后继续当前任务。', 'notice', '高优干预: ' + taskId)
        if (typeof agent.steer === 'function') {
          try { agent.steer(m); delivered = true; channel = 'steer' } catch (_) {}
        }
        if (!delivered) {
          try { agent.followup(m); delivered = true; channel = 'followup' } catch (_) {}
        }
      }
      // ===== 无活跃 rec 的送达提示两态细分（task-mv6c7cbo，实证 n-mv65bhk0mg5w）=====
      // intervene 时刻 run 可能刚结算（incomplete，rec 已摘除）而卡仍在续跑/重排窗口——「无活跃 run」
      // 技术为真但对用户误导：干预落进 t.messages，续跑指令经 buildMessages 原文带上，注入语义依旧成立。
      // 锁内新鲜快照判两态：① resumeTarget(t)!==''（下次重派走续跑）或 claimedBy 还在（结算/重排窗口）
      //   → 文案如实写「随续跑注入」，state='resume-pending'；
      // ② 真无 run（无续跑资格且无认领位）→ 维持原「随下次派发注入」文案，state='no-run'。
      // state 全枚举：delivered（实时送达）/ redispatch（会话不可用转重派注入）/ resume-pending / no-run，
      // 供 GUI 区分提示色。
      var state = delivered ? 'delivered' : (missedNote ? 'redispatch' : '')
      await mutateLocked(sid, function (d) {
        var t = d.tasks.find(function (x) { return x.id === taskId })
        if (t) {
          if (!Array.isArray(t.messages)) t.messages = []
          t.messages.push({ kind: 'intervention', text: msg, at: new Date().toISOString(), by: actor })
          var note = delivered ? '' : missedNote
          if (!delivered && !note) {
            if (resumeTarget(t) !== '' || t.claimedBy) {
              note = '（run 刚结算/续跑窗口，干预将随续跑注入）'
              state = 'resume-pending'
            } else {
              note = '（无活跃 run，随下次派发注入）'
              state = 'no-run'
            }
          }
          ah(t, t.status, t.status, actor, '高优干预: ' + msg.slice(0, 200) + note)
        }
        return t
      })
      if (!state) state = 'no-run' // 兜底：卡已不存在等异常形态也给确定态（此时干预无处落卡）
      return { ok: true, delivered: delivered, channel: channel, state: state }
    }
    // 终止执行某任务的 run：一次性 dispose / continuable interrupt 后回 pending（verifying 则保持待审，由新 verifier 接手）
    // opts.hold（根修③，task-mv8jfu1v）：true 时同一次 mutateLocked 连带 assignMode='manual'——终止+停派
    // 原子落账。否则「先 terminate 再 task_update manual」两步之间必撞 terminate→pending→poolCycle 抢派
    // 竞态（实证：终止后 70ms 内被 Dispatcher 再派新 Worker）；hold 后要再派只能人工 dispatch-task。
    async function doTerminate(sid, actor, taskId, opts) {
      var hold = !!(opts && opts.hold)
      var rec = runsFor(sid)[taskId]
      var label = 'no-active-run'
      // ===== 根修①（task-mv8jfu1v，事故实证 n-mv8cfndmvfcv）：无 rec 也要杀 =====
      // 旧逻辑 interrupt/closeRunHistory 全在 if(rec) 里——rec 已不在内存表时（结算竞态被先摘 / 清扫器
      // 先动 / 重启后 reconcile 未跑）terminate 只清认领位，子会话毫发无损继续写盘（ae9cf32a 被 terminate
      // 后又跑了 8 分钟，险毁已验收资产）。修法：无 rec 时读卡面快照，命中「in-progress + claimedBy 是真实
      // 子会话 id + 末条 worker 留档 continuable 且仍 running 且 id 与 claimedBy 一致」（与 reconcile 候选
      // 同口径，状态可疑宁可不动）→ 照样按 claimedBy interrupt 补杀 + 关账卡面 running 留档。
      var cardT = null
      if (!rec) {
        try {
          var snap0 = await rt(sid)
          var list0 = (snap0 && Array.isArray(snap0.tasks)) ? snap0.tasks : []
          for (var fi = 0; fi < list0.length; fi++) { if (list0[fi] && list0[fi].id === taskId) { cardT = list0[fi]; break } }
        } catch (_) {}
      }
      var blindTarget = ''
      if (!rec && cardT && cardT.status === 'in-progress' && cardT.claimedBy && cardT.claimedBy !== 'spawn-pending') {
        var bruns = Array.isArray(cardT.runs) ? cardT.runs : []
        for (var bri = bruns.length - 1; bri >= 0; bri--) {
          var br = bruns[bri]
          if (br && br.role === 'worker') { // 只看末条 worker 留档：更早的会话已被取代（与 resumeTarget 同口径）
            if (br.continuable === true && (!br.outcome || br.outcome === 'running') && !br.endedAt && String(br.id) === String(cardT.claimedBy)) blindTarget = String(cardT.claimedBy)
            break
          }
        }
      }
      // ===== 根修②：失败可见化 =====
      // killFail 非空 = 终止未生效/无法确认（interrupt 抛错 / 宿主无中断能力或无活 root / 补杀核验未过）。
      // 旧代码全部静默跳过——ae9cf32a 事故的帮凶。现在锁外统一 pushSysNote err 级 + healthHint。
      var killFail = '', killWhy = ''
      if (rec) {
        delete runsFor(sid)[taskId]; label = rec.role + ':' + taskId
        // 终止认领即立首胜旗（task-mvnyk55n 驳回根修）：hold 终止的 dispose 会按宿主契约落定
        // activation.result，dispatch 的拆除结算兜底臂接到落定就结算——不先立旗，兜底臂会抢在
        // 下方 hold 落账（mutateLocked）之前把本次手动终止误记成一次 Worker 失败
        // （retryCount+1 / lastError=子会话被宿主拆除 / history 落「worker 失败…重新排队」，
        // retryCount=2 的卡直接被打成 blocked，与「hold=停派」语义正面冲突）。
        // 终止的账由本函数自己结（accumulateRunUsage + closeRunHistory + mutateLocked），立旗后
        // 兜底臂/超时臂/idle 事件通道对这条 rec 的迟到落定一律空转——与落闸弃权臂
        // （lib/dispatch.mjs 的 spawn 落闸处置）同一纪律，且补上「离开活跃表的 rec 必然已立
        // settled 旗」不变式的最后一个缺口。
        rec.settled = true
        // 清理：一次性 run 走 dispose（既有语义逐字不变）；continuable 的 rec 没有 run（持久子会话），
        // 卡2 起改走 **interrupt 留存**（task-muw5h2ps）：只打断当前 turn、不销毁子会话——否则「手动终止」
        // 之后旧 Worker 仍在改同一棵树，与新派发的 Worker 并行写盘（终止按钮反而制造双写）。
        // 终止分态细化（task-mvnyk55n）：hold:true（不再重派）且新契约 activation 在手（rec.act）→
        // 先 interrupt 再 dispose **销毁**子会话——终止=不再续，interrupt 留存只会淤积成停泊残影
        // （ontology EW-B 实证：被终止者 8 小时后被误唤醒与现任并行）；默认终止（会重派）保持
        // interrupt 留存（续跑位要留）。dispose 失败一律降级 interrupt 留存，记 console.error 不阻断。
        // interrupt 失败（会话已死 / 无 root 可授权）：任务照常回 pending 重排，不卡死——但不再静默（根修②）。
        try { if (rec.run) await rec.run.dispose() } catch (_) {}
        if (rec.continuable) {
          var subs = ctx.subagents, rroot = rootForSession(sid)
          if (hold && rec.act && typeof rec.act.dispose === 'function') {
            // hold 终止 + activation 在手：先 interrupt 打断当前 turn（与落闸弃权臂同序，停损信号先行），
            // 再 dispose 销毁。dispose 不依赖 rroot（activation 自带句柄）；双双失败才记 killFail。
            var stopped = false
            if (subs && typeof subs.interrupt === 'function' && rroot) {
              try { subs.interrupt(rec.childId, { kind: 'ancestor', agent: rroot }); stopped = true } catch (_) {}
            }
            try { await rec.act.dispose() }
            catch (e) {
              console.error('[task-board] terminate(hold) dispose 失败，降级 interrupt 留存 (task ' + taskId + ' child ' + rec.childId + '):', String(e))
              if (!stopped) { killFail = String(rec.childId || ''); killWhy = 'dispose 抛错且无 interrupt 兜底: ' + String(e) }
            }
          }
          else if (subs && typeof subs.interrupt === 'function' && rroot) {
            try { subs.interrupt(rec.childId, { kind: 'ancestor', agent: rroot }) }
            catch (e) { killFail = String(rec.childId || ''); killWhy = 'interrupt 抛错: ' + String(e); console.error('[task-board] terminate interrupt 失败 (task ' + taskId + ' child ' + rec.childId + '):', String(e)) }
          } else { killFail = String(rec.childId || ''); killWhy = '宿主无 interrupt 能力或无活 root 可授权' }
        }
        // 手动终止的 run 不会走 settleRun（runsFor 已摘除，结算路径会早退），
        // 但它确实消耗了 token——在这里补一次结算，避免终止即丢账。
        await accumulateRunUsage(sid, rec)
        // 关 run 结局 outcome:'terminated'（与状态无关，task-mv1pqy27 死结窗口根修）：
        // terminate 命中该卡的 run 就关账，否则卡面 runs 留档停在 running 且无 endedAt，
        // activeRunOf 的卡面兜底会把它误判为活跃 → archive 永久拒（~50ms 结算窗口）。
        // terminated 不满足 resumeTarget 的续跑判据（只认 timeout/error|incomplete）→ 仍不留续跑资格。
        try { await closeRunHistory(sid, taskId, String(rec.id), 'terminated') } catch (_) {}
      } else if (blindTarget) {
        label = 'worker:' + taskId // 补杀命中：不再是 no-active-run 空转
        var subs2 = ctx.subagents, rroot2 = rootForSession(sid)
        if (subs2 && typeof subs2.interrupt === 'function' && rroot2) {
          try { subs2.interrupt(blindTarget, { kind: 'ancestor', agent: rroot2 }) }
          catch (e) { killFail = blindTarget; killWhy = 'interrupt 抛错: ' + String(e); console.error('[task-board] terminate 补杀 interrupt 抛错 (task ' + taskId + ' child ' + blindTarget + '):', String(e)) }
        } else { killFail = blindTarget; killWhy = '宿主无 interrupt 能力或无活 root 可授权' }
        // 核验（根修②）：interrupt 是 fire-and-return（信号发出≠对方已停），且此路径无 rec 可观测，
        // 只能拿子会话目录佐证——子会话已不在目录 = 会话不存在，杀无可杀，核验通过；仍在目录 =
        // 无法确认它停了（continuable 留存语义下成功的 interrupt 也还在列——宁误报勿漏报）；目录
        // 不可用/超时 = 无法核验，同样摆上台面。核验挂死不能拖住 terminate：3s 超时兜底。
        // rc.5 契约迁移（task-mwzzub2w）：目录统一走 childSessionsOf（session.mjs）——旧宿主
        // listChildren 原样兼容（signal 透传），rc.5 无旧 API 时改 agents.list()+parentSession/origin
        // 过滤直接子代理；两者都无 → 维持「无法核验」可见化，不冒 TypeError。
        if (!killFail) {
          var kidsQ = childSessionsOf(ctx, sid, makeSignal())
          if (kidsQ) {
            var kids2 = null
            try {
              kids2 = await Promise.race([
                kidsQ,
                new Promise(function (_, rej) { setTimeout(function () { rej(new Error('listChildren 核验超时')) }, 3000) })
              ])
            } catch (e2) { killFail = blindTarget; killWhy = '核验失败: ' + String(e2) }
            if (!killFail) {
              var stillThere = false
              for (var ki = 0; ki < (kids2 || []).length; ki++) { var kc = kids2[ki]; if (kc && String(kc.sessionId || kc.id || '') === blindTarget) { stillThere = true; break } }
              if (stillThere) { killFail = blindTarget; killWhy = '核验未过：子会话仍在目录中，无法确认中断已生效' }
            }
          } else { killFail = blindTarget; killWhy = '宿主无子会话目录能力（listChildren/agents.list），无法核验' }
        }
        // 关账（根修①后半）：不只靠 rec.id——按卡面最后一条 outcome==='running' 且无 endedAt 的留档关
        // terminated（否则留档停在 running，activeRunOf 卡面兜底误判活跃 → archive 永久拒，巡检也被误导）。
        var lastRunId = ''
        var trs0 = Array.isArray(cardT.runs) ? cardT.runs : []
        for (var ri0 = trs0.length - 1; ri0 >= 0; ri0--) { var r0e = trs0[ri0]; if (r0e && (!r0e.outcome || r0e.outcome === 'running') && !r0e.endedAt) { lastRunId = String(r0e.id); break } }
        if (lastRunId) { try { await closeRunHistory(sid, taskId, lastRunId, 'terminated') } catch (_) {} }
      }
      await mutateLocked(sid, function (d) {
        var t = d.tasks.find(function (x) { return x.id === taskId })
        if (!t) return null
        delete t.stuckSince
        // 豁免防抖窗与卡死标记同生命周期清理（task-mvxmxkq1）：终止后重排队的新 run 不应受上一轮窗口压制
        delete t.stuckRearmUntil
        // 认领位清理与状态无关（task-mv1pqy27 死结窗口根修）：凡 terminate 命中该卡的 run（rec 在内存表），
        // 按 rec.role 清对应认领位——覆盖 resolved/archived/cancelled 态（卡已落定但 run 尚在结算窗口）的
        // 死结：否则 verifierRun/claimedBy 仍指向已终止 run 的 running 留档 → activeRunOf 卡面兜底误判活跃 → archive 永久拒。
        if (rec) {
          if (rec.role === 'verifier') { t.verifierRun = null; delete t.verifierRunAt }
          else { t.claimedBy = null; t.claimedAt = null }
        }
        if (t.status === 'in-progress') { var ps = t.status; t.status = 'pending'; t.claimedBy = null; t.claimedAt = null; ah(t, ps, 'pending', actor, '手动终止，任务重新排队') }
        // 无活跃 rec 的 stale 卡（重启/已摘除）也要按状态兜底清认领位：in-progress 清 claimedBy 同口径，
        // 否则卡面 verifierRun 仍指向已死 run 的 running 留档 → archive 永久拒（rec 不存在时 rec.role 无从判定）。
        else if (t.status === 'verifying') { t.verifierRun = null; delete t.verifierRunAt; ah(t, 'verifying', 'verifying', actor, '手动终止审查，等待新 verifier 接手') }
        // hold 原子化（根修③）：同一次持锁连带 assignMode='manual'——终止+停派一笔落账，
        // poolCycle 下轮不再自动派发本卡（manual 闸门），堵死 terminate→重派竞态窗。
        if (hold && t.assignMode !== 'manual') { t.assignMode = 'manual'; ah(t, t.status, t.status, actor, 'hold：连带转手动派发（assignMode=manual），不再自动派发') }
        return t
      })
      // 根修②锁外可见化：err 级系统通知（不带 taskId——卡已翻 pending，带 taskId 会在冲刷时按状态过滤
      // 被丢弃，告警必须送达；任务与子会话 id 写进文案）+ healthHint 红条（sticky，3s 轮询即亮）。
      if (killFail) {
        try { if (typeof pushSysNote === 'function') pushSysNote(sid, '🚨 任务（' + taskId + '）终止未生效：' + killWhy + '——Worker 子会话 ' + killFail + ' 可能仍在跑，请用 interrupt_agent（agent_id: ' + killFail + '）补刀') } catch (_) {}
        markTerminateFailHealth(sid, taskId, killFail)
      }
      var ret = { ok: true, terminated: label }
      if (killFail) ret.killUnconfirmed = killFail // 调用方可直接感知「终止未确认生效」
      return ret
    }
    // 继续观察：清除卡死标记 + 重置判定基线（task-mvxmxkq1）
    // 根因：旧实现只清 t.stuckSince，判定输入（run 级 frameSilenceSince 帧静默基线）未重置——模型仍在静默
    // （≥120s）时下一 sweep 立刻重标，「继续观察」等于没点。修法两层：
    //   ① 基线重置：该卡最新在跑留档（worker/verifier）的帧静默基线置 now——模型需再静默满 120s 才可能重标；
    //      日志兜底路径（无帧能力宿主）同款重置 zeroGrowthSince，600s 墙钟重新起算（同款两闸，语义一键对齐）。
    //   ② 防抖窗：t.stuckRearmUntil=now+120s，窗内判定跳过重标（兜 sweep 在飞时读到旧基线的竞态边缘）；
    //      一次性，重标成功/帧恢复即清（见 hung.mjs）。判死 600s 闸不拦——豁免不永续。
    async function doDismiss(sid, actor, taskId) {
      await mutateLocked(sid, function (d) {
        var t = d.tasks.find(function (x) { return x.id === taskId })
        if (!t) return null
        delete t.stuckSince
        var nowMs = Date.now()
        // ① 基线重置：倒序取最新一条在跑留档（同 sweep 的 row 选取口径）；role 缺省按 worker（存量行无 role）
        var trs = Array.isArray(t.runs) ? t.runs : []
        for (var i = trs.length - 1; i >= 0; i--) {
          var row = trs[i]
          if (!row || row.outcome !== 'running') continue
          if (row.role && row.role !== 'worker' && row.role !== 'verifier') continue
          row.frameSilenceSince = nowMs // 帧主路径基线（缺失也先立，杜绝按 lastFrameAt/startedAt 旧值秒重标）
          row.zeroGrowthSince = nowMs // 日志双闸兜底基线（无帧能力宿主：600s 墙钟重新起算）
          break
        }
        // ② 防抖窗：与疑似阈值同值 120s（「观察一轮」本义）
        t.stuckRearmUntil = nowMs + HUNG_SUSPECT_REARM_MS
        ah(t, t.status, t.status, actor, '清除卡死标记，继续观察（基线已重置）')
        return t
      })
      return { ok: true }
    }
    handle('terminate-agent', async function (args) { return doTerminate(rpcSessionId(args), rpcActor(args), args.taskId, { hold: args.hold === true }) })
    handle('dismiss-suspect', async function (args) { return doDismiss(rpcSessionId(args), rpcActor(args), args.taskId) })
    ctx.tools.register(defineTool({ name: 'task_terminate', description: 'Team 模式：终止执行某任务的池中 Agent（卡死/跑偏时）。in-progress 任务回 pending 重派，verifying 由新 verifier 接手。hold:true 时同一次落账连带 assignMode=manual（终止+停派原子完成，防 terminate→重派竞态）。', parameters: { type: 'object', properties: { taskId: { type: 'string' }, hold: { type: 'boolean', description: 'true 时终止+转手动原子完成：同一次落账连带 assignMode=manual，poolCycle 不再自动派发本卡（再派需人工 dispatch-task）' } }, required: ['taskId'] }, output: jo(), execute: async function (args) { var __ra = getActorId(); if (resolveRoot(__ra) !== __ra) return { ok: false, error: '看板管理工具仅主窗口可用（子代理无看板权限）' }; return doTerminate(toolSessionId(), getActorId(), args.taskId, { hold: args.hold === true }) } }))
    // 手动触发单任务派发（manual 模式下"派发给 Worker"按钮，或 auto 模式手动补派）
    // touches 文件级排他：默认尊重文件锁——候选与活动任务 touches 冲突时返回
    // { ok:false, error:'touches-conflict', conflicts:[...] }（客户端 confirm 后带 force:true 重发）。
    // force:true 是人工越权通道：明知会与在跑 Worker 改同一批文件，由人决定是否强行并行。
    handle('dispatch-task', async function (args) {
      var sid = rpcSessionId(args)
      var role = args.role === 'verifier' ? 'verifier' : 'worker'
      var force = args.force === true
      var claimed = await mutateLocked(sid, function (d) {
        var t = d.tasks.find(function (x) { return x.id === args.taskId })
        if (!t) return { ok: false, error: 'not found' }
        if (role === 'worker') {
          if (t.status !== 'pending') return { ok: false, error: 'not pending (状态: ' + t.status + ')' }
          if (t.claimedBy) return { ok: false, error: 'already claimed' }
          if (!force) { var cf = touchesConflict(t, holdsFiles(d)); if (cf.length) return { ok: false, error: 'touches-conflict', conflicts: cf } }
          claimApply(d, t, 'spawn-pending', 'manual dispatch' + (force ? '（force 越权：忽略 touches 冲突）' : ''))
        }
        else { if (t.status !== 'verifying') return { ok: false, error: 'not verifying (状态: ' + t.status + ')' }; if (t.escalation) return { ok: false, error: 'escalated, 待裁决' } }
        return { ok: true }
      })
      if (!claimed || !claimed.ok) return claimed
      var d = await rt(sid)
      var t = d.tasks.find(function (x) { return x.id === args.taskId })
      if (!t) return { ok: false, error: 'task disappeared' }
      var rec = await spawnOneShot(sid, t, role)
      // 落闸弃权（task-mv6c7cdm）：spawn 在途被 terminate 等路径翻卡——闸门已停掉刚建的子会话，
      // 占位由翻卡那笔写清掉。返回显式错误（误报 spawn failed 会误导成「再点一次」，实际是状态变了）
      if (rec && rec.vetoed) return { ok: false, error: 'spawn-vetoed：派发途中任务状态已变更（可能刚被终止/重排），本轮已放弃，请查看卡片后重试' }
      if (rec) {
        if (role === 'worker') { await mutateLocked(sid, function (d) { var t2 = d.tasks.find(function (x) { return x.id === args.taskId }); if (t2 && t2.claimedBy === 'spawn-pending') t2.claimedBy = String(rec.id); return t2 }, true) }
        if (role === 'verifier') { await mutateLocked(sid, function (d) { var t2 = d.tasks.find(function (x) { return x.id === args.taskId }); if (t2) t2.verifierRun = String(rec.id); return t2 }, true) }
        return { ok: true, runId: String(rec.id) }
      }
      // spawn 失败 → 回退
      if (role === 'worker') { await mutateLocked(sid, function (d) { var t2 = d.tasks.find(function (x) { return x.id === args.taskId }); if (t2 && t2.status === 'in-progress' && t2.claimedBy === 'spawn-pending') { t2.status = 'pending'; t2.claimedBy = null; t2.claimedAt = null; ah(t2, 'in-progress', 'pending', 'system', 'spawn 失败') }; return t2 }, true) }
      return { ok: false, error: 'spawn failed' }
    })
    handle('resolve-escalation', async function (args) { return doResolveEscalation(rpcSessionId(args), rpcActor(args), args.taskId, args.answer, args.action, args.expandTouches) })
    handle('intervene-agent', async function (args) { return doIntervene(rpcSessionId(args), rpcActor(args), args.taskId, args.message) })
    // 主 Agent 工具版（Team 模式下主 Agent 通过工具裁决/介入）
    // 主窗口纪律（task-mvonytz3⑦）：仲裁含文件扩权必须用 expandTouches 逐条登记——扩出的文件进
    // extraTouches 锁注册表（并行卡冲突可检、闸口可点名）；只在 answer 文字里放行 = 锁注册表查无此项，
    // 并行卡互踩零警示（用户 2026-10-26 三起实证）。撞锁时 action=hold 即进等锁自动复工链。
    ctx.tools.register(defineTool({ name: 'task_arbitrate', description: 'Team 模式：裁决 Worker 上报的歧义（escalation）。action=resume（默认）裁决后任务回派发池立即重派；action=hold 任务挂起冻结、不参与自动派发（留给主窗口补 dependsOn/上下文，补完后用 task_update unfreeze:true 解冻）。裁决若涉及允许 Worker 改动 touches 声明之外的文件，必须用 expandTouches:[...] 逐条登记扩权文件（host 校验后并入卡上 extraTouches：即刻参与文件锁语义+返回 conflictWarning 冲突预检点名持锁卡），禁止只在 answer 文字里放行（纯文字不进锁注册表，并行卡互踩零警示）；撞锁时选 hold 即自动进入等锁复工链（waitingLock 落卡，持锁卡释放后自动解冻重派）。', parameters: { type: 'object', properties: { taskId: { type: 'string' }, answer: { type: 'string' }, action: { type: 'string', enum: ['resume', 'hold'], description: 'resume（默认）=裁决后重新派发；hold=挂起冻结不派发' }, expandTouches: { type: 'array', items: { type: 'string' }, description: '仲裁扩权文件清单（可选）：host 校验路径形态后并入卡上 extraTouches（独立于 touches 审计原值），即刻参与锁语义；与他卡有效锁冲突时返回体带 conflictWarning 点名持锁卡（不阻断）；action=hold 且撞锁时落 waitingLock 进等锁自动复工链' } }, required: ['taskId', 'answer'] }, output: jo(), execute: async function (args) { var __ra = getActorId(); if (resolveRoot(__ra) !== __ra) return { ok: false, error: '看板管理工具仅主窗口可用（子代理无看板权限）' }; return doResolveEscalation(toolSessionId(), getActorId(), args.taskId, args.answer, args.action, args.expandTouches) } }))
    ctx.tools.register(defineTool({ name: 'task_intervene', description: 'Team 模式：向执行某任务的池中 Agent 发起高优先级指令（steer 通道，当前 step 结束即响应；无活跃 run 时记录随下次派发注入——run 刚结算/续跑窗口内随续跑注入，真无 run 随下次派发注入，返回体 state 字段区分：delivered / redispatch / resume-pending / no-run）。', parameters: { type: 'object', properties: { taskId: { type: 'string' }, message: { type: 'string' } }, required: ['taskId', 'message'] }, output: jo(), execute: async function (args) { var __ra = getActorId(); if (resolveRoot(__ra) !== __ra) return { ok: false, error: '看板管理工具仅主窗口可用（子代理无看板权限）' }; return doIntervene(toolSessionId(), getActorId(), args.taskId, args.message) } }))
    // ===== 池中 Agent 结构化回报工具（双模：工具优先，文本分段为降级路径）=====
    // 开工计划闸口比对（task-mvneoyba）：board_report progress 分支命中『计划改动：』前缀时调用。
    // 只警示不阻断（阻断会把 Worker 卡死在工具调用里）；三通道=①卡 messages 警示行 ②主窗口通知
    //（planGateNotify 字段带出锁外 pushSysNote，投递随回执聚合窗）③工具返回体 warning（Worker 自己最直接看到）。
    // messages 幂等防刷屏：同内容闸口行不重复记（重复上报同一计划不产生第二条）；通知也跟着去重——
    // 闸口行被幂等吞掉时不再重复惊动主窗口。
    function planGateMsg(t, text, at, by) {
      for (var i = 0; i < t.messages.length; i++) { var m = t.messages[i]; if (m && m.kind === 'plan-gate' && m.text === text) return false }
      t.messages.push({ kind: 'plan-gate', text: text, at: at, by: by })
      return true
    }
    // 撞锁点名文案（task-mvonytz3④）：计划闸口双查 / 仲裁扩权冲突预检共用同一措辞（单一事实源）。
    // 单持锁卡在跑形态：「⚔️ lib/x.mjs 正被 task-a 持锁（该卡 Worker 在跑）」；verifying 持锁卡标「该卡验收中」。
    function lockHitText(hits) {
      return (Array.isArray(hits) ? hits : []).map(function (h) {
        var hs = (Array.isArray(h.holders) ? h.holders : []).map(function (x) { return x.id + ' 持锁（' + (x.status === 'verifying' ? '该卡验收中' : '该卡 Worker 在跑') + '）' }).join('、')
        return '⚔️ ' + h.file + ' 正被 ' + hs
      }).join('；')
    }
    // 撞锁视图像（返回体 planGate.lockConflicts）：纯 id 清单（状态在文案里已分态，视图保持轻量）
    function lockConflictsView(hits) { return (Array.isArray(hits) ? hits : []).map(function (h) { return { file: h.file, holders: (Array.isArray(h.holders) ? h.holders : []).map(function (x) { return x.id }) } }) }
    // 生成物提示文案（task-mw00g0sl，板级 artifacts 声明式）：单一出口，全合规/警示两分支共用。
    function artifactHintText(files) {
      return '计划改动含生成物 ' + (Array.isArray(files) ? files : []).join('、') + '（板上已声明为 artifacts）——应改其源文件后按工程命令重新生成，不要手改产物'
    }
    // 被拒理由摘要（task-mw7j4oy4 可观测性，只写文案不改判定）：零路径分支把每段拒选理由台账摘进
    // warning——「被拒明细：N 条 —— '段原文'(rule)、…」每类最多列 2 例（按出现序取前 2）、总长截断
    // 200 字符。此前 Worker 只见「清单为空」不知道自己哪一行被谁判掉、按什么规则拒——只能 escalate
    // 或瞎改重报。rule 字面量唯一出处是 core REJECT_RULES，此处只引用 items[].rule。
    function rejectSummaryText(items) {
      var list = Array.isArray(items) ? items : []
      var rej = []
      for (var i = 0; i < list.length; i++) { var x = list[i]; if (x && x.kept === false) rej.push(x) }
      if (!rej.length) return ''
      var seen = {}, parts = []
      for (var j = 0; j < rej.length; j++) {
        var it = rej[j]
        if ((seen[it.rule] || 0) >= 2) continue
        seen[it.rule] = (seen[it.rule] || 0) + 1
        parts.push('\'' + it.raw + '\'(' + it.rule + ')')
      }
      return ('被拒明细：' + rej.length + ' 条 —— ' + parts.join('、')).slice(0, 200)
    }
    // 解析结果摘要（task-mw7j4oy4 可观测性）：全量越界分支先分清「解析歧义」还是「真越界」——
    // 「解析结果：N 条入选 / M 条被拒（理由分布：rule×n、…）」。M=0 即解析面干净、越界是真实边界
    // 问题；M>0 看理由分布定位哪几行被判掉。N 与 planGate.files 同源（去重后入选数）；有拒段才带
    // 括号理由分布，M=0 时干净收尾不挂空括号。
    function parseSummaryText(keptCount, items) {
      var list = Array.isArray(items) ? items : []
      var counts = {}, order = [], m = 0
      for (var i = 0; i < list.length; i++) {
        var it = list[i]
        if (!it || it.kept !== false) continue
        m++
        if (!counts[it.rule]) { counts[it.rule] = 0; order.push(it.rule) }
        counts[it.rule]++
      }
      var text = '解析结果：' + keptCount + ' 条入选 / ' + m + ' 条被拒'
      if (m > 0) {
        var dist = []
        for (var j = 0; j < order.length; j++) dist.push(order[j] + '×' + counts[order[j]])
        text += '（理由分布：' + dist.join('、') + '）'
      }
      return text
    }
    // planGateApply(t, planFiles, actor, pat, d)：d=看板数据（board_report 持锁段在调，必然有）——
    // 双查第二查「撞他卡有效锁」要用它现算他卡持锁（core.planLockConflicts）；explainItems=
    // core.explainPlanFiles 的每段判定台账（task-mw7j4oy4 可观测性：零路径/全量越界两分支把拒选
    // 理由摘进 warning，让 Worker 自纠而不是 escalate——只写文案，入选/拒选与 outside 判定零变更）。
    function planGateApply(t, planFiles, actor, pat, d, explainItems) {
      // 有效边界 = touches ∪ extraTouches（task-mvonytz3：仲裁扩权登记的文件即本卡合法边界，
      // 不再误报越界；touches 审计原值不动——边界展示带「含仲裁扩权」标注以资区别）。
      // 含 extraTouches（task-mvtz2jjq 勘误）：此处自 task-mvonytz3 起就按有效锁集比对，此前
      // 「闸口不认 extraTouches」的诊断系解析伪影误判——真因在 core.parsePlanFiles 把「调用点/
      // 接线断言仍锁」这类中文散文片与 `/if \(...` 正则残片误判成路径，残片永远不在边界内。
      var boundary = core.effectiveTouches(t)
      var hasExtra = Array.isArray(t.extraTouches) && t.extraTouches.length > 0
      // 卡无有效边界 → 无越界可比；但计划仍可能撞他卡锁（无边界卡的静默漂移同样现形）
      if (!boundary.length) {
        var hits0 = d ? core.planLockConflicts(d, t.id, planFiles) : []
        if (!hits0.length) {
          planGateMsg(t, '计划闸口：本卡未声明 touches，跳过比对直接过（' + planFiles.length + ' 个文件）', pat, actor)
          return { ok: true, progress: t.lastProgress, planGate: { skipped: true, files: planFiles.length } }
        }
        var lt0 = lockHitText(hits0)
        var appended0 = planGateMsg(t, '计划闸口：本卡未声明 touches，跳过边界比对；' + lt0 + '——主窗口可 task_intervene 协调或错时执行', pat, actor)
        var res0 = { ok: true, progress: t.lastProgress, planGate: { skipped: true, files: planFiles.length, outside: [], lockConflicts: lockConflictsView(hits0) }, warning: lt0 + '——请与他卡错时改写这些文件，或 board_report kind=escalate 请主窗口协调' }
        if (appended0) res0.planGateNotify = '⚔️ ' + t.id + ' 计划改动撞他卡文件锁：' + lt0 + '——可 task_intervene 协调'
        return res0
      }
      // 有前缀但没解析到路径 → 不通知主窗口，返回体 warning 让 Worker 自纠正重报；task-mw7j4oy4：
      // 清单为空即所有段都被拒——追加被拒明细（原文案保留，台账见 rejectSummaryText），Worker 一眼
      // 看到自己哪一行被谁判掉、按什么规则拒，自纠不再 escalate。
      if (!planFiles.length) {
        var rejText = rejectSummaryText(explainItems)
        planGateMsg(t, '计划闸口：未解析到文件路径——以『计划改动：』开头、每行一个路径重报', pat, actor)
        return { ok: true, progress: t.lastProgress, planGate: { files: 0, outside: [] }, warning: '计划改动清单为空——请以『计划改动：』开头、每行一个路径列出将要修改/新建的文件后重报' + (rejText ? '\n' + rejText : '') }
      }
      var outside = core.planOutsideTouches(boundary, planFiles)
      // 双查第二查（task-mvonytz3④）：计划文件命中其他 in-progress/verifying 卡的有效锁 → 点名持锁卡。
      // 两个在跑 Worker 各自报计划时都会看到对方持锁——静默漂移在动笔前现形。只警示不阻断。
      var hits = d ? core.planLockConflicts(d, t.id, planFiles) : []
      // 生成物认知提示（task-mw00g0sl，板级 artifacts 声明式）：计划改动命中板上声明的生成物清单 →
      // 返回体加一行非阻断提示（不记卡 messages、不通知主窗口、不新增 planGate section、不影响
      // outside/撞锁判定——「改产物不对」与「越没越界」正交：生成物不在 touches 内仍照常算越界）。
      // 全合规分支同样提示：合规只说明在边界内，「手改生成物」的工序错误与边界无关。
      // 无声明（cfg().artifacts 为空）时零命中零提示，行为与旧版逐字一致。
      var artHits = []
      var artList = d ? cfg(d).artifacts : []
      for (var ai = 0; ai < planFiles.length && artList.length; ai++) {
        for (var aj = 0; aj < artList.length; aj++) {
          if (core.touchCovers(artList[aj], planFiles[ai])) { artHits.push(planFiles[ai]); break }
        }
      }
      // 全合规 → 记一行过闸（幂等），不打扰主窗口
      if (!outside.length && !hits.length) {
        planGateMsg(t, '计划闸口已过（' + planFiles.length + ' 个文件均在 touches 内）', pat, actor)
        var okRes = { ok: true, progress: t.lastProgress, planGate: { files: planFiles.length, outside: [] } }
        if (artHits.length) okRes.warning = artifactHintText(artHits)
        return okRes
      }
      // 越界/撞锁 → 三通道警示（兼有=合并；无扩权且越界无锁=原文案逐字不变）
      var oobText = outside.join('、')
      var boundaryText = hasExtra ? boundary.join('、') + '（含仲裁扩权 extraTouches）' : boundary.join('、')
      var msgParts = []
      if (outside.length) msgParts.push('⚠️ 计划改动越界：' + oobText + ' 不在 touches（' + boundaryText + '）内')
      if (hits.length) msgParts.push(lockHitText(hits))
      var appended = planGateMsg(t, msgParts.join('；') + '——主窗口可 task_intervene ' + (outside.length ? '纠正或放行' : '协调或错时执行'), pat, actor)
      var warnParts = []
      if (outside.length) warnParts.push('计划改动越界：' + oobText + ' 不在本卡 touches 内——请修正计划（只改 touches 范围内的文件），或 board_report kind=escalate 请主窗口放行')
      // 相对路径诊断提示（task-mw5ejg4r，反馈 n-mw506xo40hma 辅修）：全量越界（每个计划文件都越界）
      // 且有效边界含目录通配（'/**' 结尾）→ warning 追加一段诊断——Worker 清单若是相对该目录的短
      // 路径（如 tests/x.py），会因前缀不匹配全量误报。只提示、不阻断、不放行（锁严格性不容错配
      // 误放，outside 判定语义逐字不动）；命中条件严格（全量越界 + 有 glob）才出现，正常场景零附加。
      if (outside.length && outside.length === planFiles.length) {
        var globHit = ''
        for (var gi = 0; gi < boundary.length; gi++) {
          var gnorm = core.normTouch(boundary[gi])
          if (/\/\*\*$/.test(gnorm)) { globHit = gnorm; break }
        }
        // task-mw7j4oy4：解析结果摘要先行——先分清「解析歧义」（有段被拒）还是「真越界」（解析面
        // 干净、只是全不在边界内）再谈修正；短路径引导后置（最具体的行动提示放最后）。
        warnParts.push(parseSummaryText(planFiles.length, explainItems))
        if (globHit) warnParts.push('另注意：本卡 touches 含目录通配（' + globHit + '），若你的清单是相对该目录的短路径（如 tests/x.py），请补全为仓库根相对路径重报')
      }
      if (hits.length) warnParts.push(lockHitText(hits) + '——请与他卡错时改写这些文件，或 board_report kind=escalate 请主窗口协调')
      if (artHits.length) warnParts.push(artifactHintText(artHits))
      var res = {
        ok: true,
        progress: t.lastProgress,
        planGate: { files: planFiles.length, outside: outside },
        warning: warnParts.join('\n')
      }
      if (hits.length) res.planGate.lockConflicts = lockConflictsView(hits)
      if (appended) {
        var notParts = []
        if (outside.length) notParts.push('⚠️ ' + t.id + ' 计划改动越界：' + oobText + ' 不在 touches 内')
        if (hits.length) notParts.push('⚔️ ' + t.id + ' 计划改动撞他卡文件锁：' + lockHitText(hits))
        res.planGateNotify = notParts.join('；') + '——可 task_intervene ' + (outside.length ? '纠正或放行' : '协调')
      }
      return res
    }
    ctx.tools.register(defineTool({ name: 'board_report', description: '[任务看板 Worker 专用] 上报任务结果。kind=complete 时填 summary/changes/selfTest/diffStat（git 仓库内改动附 git diff --stat 概要）；kind=escalate 时填 question（歧义上报，等待主窗口裁决）；kind=progress 时填 question（一行里程碑进展摘要，≤200 字符）——只在有实际产物/结论时报，禁止定时或表演式汇报，静默不通知主窗口。可选 sizeHint（light/standard/heavy）：执行中/验收中自报档位修正——仅 in-progress/verifying 受理，与现档不同才写入（history+messages 双留痕审计）；当前 run 模型不变，修正对失败重试/续跑/验收的下一次派发生效。', parameters: { type: 'object', properties: { taskId: { type: 'string' }, kind: { type: 'string', enum: ['complete', 'escalate', 'progress'] }, summary: { type: 'string' }, changes: { type: 'string' }, selfTest: { type: 'string' }, diffStat: { type: 'string', description: '变更概要：git diff --stat（含 git status --short）输出，≤1500 字符' }, question: { type: 'string', description: 'kind=escalate：歧义原文；kind=progress：一行里程碑进展摘要（≤200 字符）' }, sizeHint: { type: 'string', enum: ['light', 'standard', 'heavy'], description: '档位自修正（可选）：light/standard/heavy；仅 in-progress/verifying 受理，同值幂等跳过，不同则写入并双留痕（history+messages），对下一次派发生效' } }, required: ['taskId', 'kind'] }, output: jo(), execute: async function (args) {
      var sid = toolSessionId(); var actor = getActorId()
      var result = await mutateLocked(sid, function (d) {
        var t = d.tasks.find(function (x) { return x.id === args.taskId })
        if (!t) return { ok: false, error: 'not found' }
        // ===== 档位自修正（task-mvnesb3j）：board_report.sizeHint 可选字段 =====
        // 受理窗口：in-progress（Worker 执行中）/ verifying（Verifier 验收中）——resolved/archived 等落定态拒收。
        // 枚举口径复用 TASK_SIZES（与 task_update size 同款）；sizeHint 与现档（缺省=standard 语义）不同才写入：
        // t.size=sizeHint + history 一条（actor=上报者，note 记档位变迁与判定来源）+ 卡 messages 一行同款（双留痕审计）；
        // 同值幂等跳过（零写入零留痕，防刷屏）。生效面零接线：spawnOneShot 每次 spawn 现读 t.size（rt 新鲜快照），
        // 修正对失败重试/续跑/验收的下一次派发自动生效；当前 run 不换模型（宿主不支持中途换）。
        // 自肥风险（Worker 给自己升档要更强模型）只靠留痕+可见性约束，不设审批（额度治理是另一个 epic 的事）。
        var sizeFix = null
        if (args.sizeHint !== undefined && args.sizeHint !== null && String(args.sizeHint).trim() !== '') {
          var hint = String(args.sizeHint).trim()
          if (TASK_SIZES.indexOf(hint) < 0) return { ok: false, error: '非法 sizeHint: ' + String(args.sizeHint) + '（合法值: light/standard/heavy）' }
          if (t.status !== 'in-progress' && t.status !== 'verifying') return { ok: false, error: 'sizeHint 仅 in-progress/verifying 受理（当前状态: ' + t.status + '）' }
          var curSize = TASK_SIZES.indexOf(t.size) >= 0 ? t.size : 'standard'
          if (hint === curSize) sizeFix = { skipped: true, size: curSize }
          else {
            var who = t.status === 'verifying' ? 'Verifier 验收中判定' : 'Worker 执行中判定'
            t.size = hint
            ah(t, t.status, t.status, actor, '档位自修正：' + curSize + '→' + hint + '（' + who + '）')
            if (!Array.isArray(t.messages)) t.messages = []
            t.messages.push({ kind: 'size-hint', text: '🎚 档位自修正：' + curSize + '→' + hint + '（' + who + '；当前 run 模型不变，对下一次派发生效）', at: new Date().toISOString(), by: actor })
            sizeFix = { applied: true, from: curSize, to: hint }
          }
        }
        if (t.status !== 'in-progress') {
          // verifying 卡的 sizeHint 专报通道（Verifier 侧，kind=progress）：只受理 sizeHint 部分，不进 Worker 进展流
          if (sizeFix && args.kind === 'progress') return { ok: true, sizeHint: sizeFix }
          return { ok: false, error: 'not in-progress (状态: ' + t.status + ')' }
        }
        if (!Array.isArray(t.messages)) t.messages = []
        // ===== 里程碑进展通道（kind=progress）=====
        // 定位：长任务执行期间的「还在正确路上」的轻量证明；不进回执聚合、不通知主窗口（纯静默可见）。
        // 防表演式汇报：只在有实际产物/结论时报（契约写在 buildWorkerPrompt 里），且不写 ah() 历史（避免刷屏）。
        if (args.kind === 'progress') {
          var rawQ = String(args.question || '').trim()
          // 开工计划闸口（task-mvneoyba）：『计划改动：』前缀的 progress 进入 touches 边界比对。
          // 计划清单是多行路径（天然超 200 字），放宽到 2000（与歧义上报同档）；普通进展仍 200。
          // 解析一次、诊断零重跑（task-mw7j4oy4）：explainPlanFiles 与 parsePlanFiles 共用同一条
          // 流水线且 files 逐字等值——比对直接用 explain.files，每段判定台账 items 随参数下发
          // planGateApply（零路径/全量越界两分支写文案用），不二次解析。
          var explain = core.explainPlanFiles(rawQ)
          var planFiles = explain ? explain.files : null
          var ptext = rawQ.slice(0, explain ? 2000 : 200)
          if (!ptext) { if (sizeFix) return { ok: true, sizeHint: sizeFix }; return { ok: false, error: 'question required for progress (一行进展摘要)' } } // 纯档位自修正（sizeHint 不带进展文案）：受理 sizeHint 即可，不强制补 question
          var pat = new Date().toISOString()
          t.messages.push({ kind: 'progress', text: ptext, at: pat, by: actor })
          t.lastProgress = { text: ptext, at: pat } // 覆盖式：卡片只展示最新一条
          if (explain) { var pgr = planGateApply(t, planFiles, actor, pat, d, explain.items); if (sizeFix) pgr.sizeHint = sizeFix; return pgr }
          var pr = { ok: true, progress: t.lastProgress }; if (sizeFix) pr.sizeHint = sizeFix; return pr
        }
        if (args.kind === 'escalate') {
          var at = new Date().toISOString()
          t.escalation = { question: (args.question || '').slice(0, 2000), at: at, by: actor }
          t.messages.push({ kind: 'escalation', text: (args.question || '').slice(0, 4000), at: at, by: actor })
          ah(t, 'in-progress', 'in-progress', actor, '上报歧义（工具通道），待主窗口裁决')
          var er = { ok: true, escalated: true, task: t }; if (sizeFix) er.sizeHint = sizeFix; return er
        }
        delete t.escalation
        delete t.retryCount // v72：成功完成清零超时重试计数（工具直报路径）
        delete t.stuckSince
        t.deliverable = { summary: args.summary || '', changes: args.changes || '', selfTest: args.selfTest || '', diff: (args.diffStat || '').slice(0, 4000), at: new Date().toISOString(), by: actor }
        var r = resolveApply(d, t, actor, 'verifying', (args.summary || '') + (args.selfTest ? '\n\n自测: ' + args.selfTest.slice(0, 300) : ''), 'worker 工具上报完成')
        r.ok = true; r.task = t
        if (sizeFix) r.sizeHint = sizeFix
        return r
      })
      // 计划闸口越界警示（task-mvneoyba）：走系统异常通道（带 taskId，投递时按任务现状过滤——
      // 任务已落定的过期警示直接丢弃），锁外调用不拖长写锁；字段带出后即删，不进工具返回体。
      if (result && result.ok && result.planGateNotify) {
        try { if (typeof pushSysNote === 'function') pushSysNote(sid, result.planGateNotify, args.taskId) } catch (_) {}
        delete result.planGateNotify
      }
      if (result && result.ok && result.escalated) maybeNotify(sid, result.task)
      if (result && result.ok && result.task && result.task.status === 'resolved') notifyTaskDone(sid, result.task, 'resolved') // 工具直报路径也要回执（work 档 board_report 直接落 resolved）
      // ===== 上报通道收尾（task-muwkhqf8）=====
      // 工具通道把任务推进到落定态（verifying/resolved）即代表这一轮 Worker 交付完成——此刻就把该 run
      // 的记录收掉（关结局 + usage 落账 + 摘超时臂）。为什么不能只等 agent/status 的 idle：continuable
      // Worker 的 idle 可能压根不到（伪 idle 被 rec.ran 二次守卫挡下 / 冷窗口 / 重启 / 事件丢失），
      // 那时 run 记录永久停在 running → 软超时误报 + usage 漏计 + 硬超时对闲置会话补枪（本卡三症状）。
      // 必须 await：上报返回前收尾落地，「上报成功但记录仍开着」的窗口归零。
      // 失败/无活跃 rec 静默（收尾是附加动作，绝不因它让上报失败）；progress/escalate 不在此列。
      if (result && result.ok && result.task && result.task.status !== 'in-progress') await settleReportedRun(result.task.id)
      return result
    } }))
    ctx.tools.register(defineTool({ name: 'board_verdict', description: '[任务看板 Verifier 专用] 提交验收结论。verdict=approved/rejected；summary=测试概要；checks=逐条核对证据。rejected 必须在 summary 或 checks 至少其一写可定位原因（失败命令与真实输出/未过的断言/文件:行号/实际vs预期），空文本、纯标点或占位语（无/暂无/未填写/none 等）将被拒收：不落账、不重派，请在同一 run 补写后重调。userTest 可选：自测指南四字段 {gist=一句人话, steps=[用户操作步骤], expect=预期看到什么, tier=ui|metric|internal}（板级开关 verifyUserGuide 开启时随结论一并提交；tier=internal 时 steps 可空、expect 写「验证靠测试套件」）。', parameters: { type: 'object', properties: { taskId: { type: 'string' }, verdict: { type: 'string', enum: ['approved', 'rejected'] }, summary: { type: 'string' }, checks: { type: 'string' }, userTest: { type: 'object', properties: { gist: { type: 'string' }, steps: { type: 'array', items: { type: 'string' } }, expect: { type: 'string' }, tier: { type: 'string', enum: ['ui', 'metric', 'internal'] } } } }, required: ['taskId', 'verdict'] }, output: jo(), execute: async function (args) {
      var sid = toolSessionId(); var actor = getActorId()
      // 入参校验（三连根修①，task-mvf7nve8）：verdict 缺失/非法 → 拒收带指引，不落账不通知
      // （实证：Verifier 漏带 verdict，undefined 落账被 lateRejected 当驳回 → err 误报+重复投递）。
      // 只闸本工具的 verifier 通道与 late 分支；主窗口 task_verify/verify-task 人工通道不受此限。
      var __vErr = verdictErr(args.verdict)
      if (__vErr) return { ok: false, error: __vErr }
      var approved = args.verdict === 'approved'
      // 空理由硬闸门（task-mx4lc7ob，反馈 n-mx4c1wt8rbs0）：rejected 但 summary/checks 均无有效理由
      // → mutate 前拒收（ok:false + 补写指引），零落账（verification/rejectCount/messages/history 不动）
      // 零通知零重派；Verifier 拿到错误可在同一 run 补写后重调。位置在 mutateLocked 之前——
      // 正常路径（verifying）与迟到路径（已落定卡上的 rejected）一并拦住：迟到驳回会触发 err 级
      // 通知，空理由不该落 lateVerdict。approved 不限；人工通道 task_verify/verify-task 不经此闸。
      if (!approved) {
        var __rErr = rejectionReasonErr(args.summary, args.checks)
        if (__rErr) return { ok: false, error: __rErr }
      }
      var result = await mutateLocked(sid, function (d) {
        var t = d.tasks.find(function (x) { return x.id === args.taskId })
        if (!t) return { ok: false, error: 'not found' }
        if (t.status !== 'verifying') {
          // 迟到落账（验收时序三洞 ③）：卡已落定（resolved/archived/cancelled）→ verifier 结论不再静默丢弃
          if (t.status === 'resolved' || t.status === 'archived' || t.status === 'cancelled') {
            var lr = lateVerdictApply(t, args.verdict, args.summary, args.checks, args.userTest, new Date().toISOString(), actor, cfg(d).verifyUserGuide)
            return { ok: true, late: true, lateRejected: lr.lateRejected && lr.wasApproved, task: t }
          }
          return { ok: false, error: 'not verifying (状态: ' + t.status + ')' }
        }
        delete t.escalation; delete t.verifyRetries // verifier 恢复产出：清人工验收标记
        t.verification = { verdict: args.verdict, summary: args.summary || '', checks: args.checks || '', at: new Date().toISOString(), by: actor }
        // 自测指南落账（verifyUserGuide 开关门禁，task-muxyyvg0）：normalizeUserTest 归一（tier 三档
        // 非法归 internal、空指南归 null）；开关关/字段空 → 不挂 userTest（client 整块不渲染）
        var ut = cfg(d).verifyUserGuide !== false ? normalizeUserTest(args.userTest) : null
        if (ut) t.verification.userTest = ut
        verifyApply(d, t, actor, args.verdict, (args.summary || '').slice(0, 200))
        if (!approved) { t.rejectCount = (t.rejectCount || 0) + 1; if (t.rejectCount >= 3) { t.status = 'blocked'; ah(t, 'in-progress', 'blocked', 'system', 'verifier 驳回 x' + t.rejectCount + '，待人工裁决') } }
        // 学习飞轮 v1：工具通道驳回同样生成候选教训（与文本通道同一条判重口径，不会重复落）
        if (!approved) pushRejectLesson(d, t, (args.summary || '') + (args.checks ? '\n' + args.checks : ''), t.verification.at)
        // 驳回包全量带回（task-muvg15p5）：checks（逐条核对证据）此前只进 history 且被截到 200 字——
        // 现落一条 kind='rejection' 全量包，随 buildMessages 注入重派 Worker prompt（见 core.pushRejection）
        if (!approved) pushRejection(t, args.summary, args.checks, t.verification.at, actor)
        return { ok: true, task: t }
      })
      if (result && result.ok && result.task && !result.late) {
        if (result.task.status === 'resolved') notifyTaskDone(sid, result.task, 'resolved')
        if (result.task.status === 'blocked') notifyTaskDone(sid, result.task, 'blocked')
      }
      if (result && result.ok && !approved && result.task && !result.late) {
        // v74 一次性模型：原 Worker 已销毁，驳回任务回 pending 重派新 Worker（完整驳回包已落 t.messages，
        // 经 buildMessages 全量随 prompt 注入；history 只是审计轨）
        var bt = result.task
        if ((bt.rejectCount || 0) < 3) { await mutateLocked(sid, function (d) { var t2 = d.tasks.find(function (x) { return x.id === bt.id }); if (t2 && t2.status === 'in-progress') { t2.status = 'pending'; t2.claimedBy = null; t2.claimedAt = null }; return t2 }, true) }
      }
      // 迟到通知分态（三连根修②③，task-mvf7nve8）：verdict=rejected 且卡已 approved → err 级
      // 「🚨 迟到驳回」直投 + healthHint（banner 只 rejected 亮）；verdict=approved → notice 级
      // 「✅ 迟到复核：维持原判（全过追认）」直投同通道。同指纹（taskId+by+verdict）已投过 → 跳过。
      if (result && result.ok && result.late) {
        var __once = lateNoticeOnce(sid, result.task)
        if (result.lateRejected) {
          markLateRejectHealth(sid, result.task.id) // banner 幂等 sticky，不受去重闸影响
          if (__once && notifyLateReject) notifyLateReject(sid, result.task)
        } else if (__once && notifyLateApprove && result.task.lateVerdict && result.task.lateVerdict.verdict === 'approved') {
          notifyLateApprove(sid, result.task)
        }
      }
      // ===== 结算≠停止根修③（task-mv8wuznb，实证：verifier 迟到交付 verdict 落账后又空转 8h）=====
      // 迟到落账时该 verifier 的活跃 rec 通常早已被幽灵回收（卡落定即失活），settleRunRecord 的补停
      // 打不到它——这里按 actor（= 调本工具的 verifier 子会话 id，能调工具即证明它还活着）直接补一枪。
      // 守卫：actor 非空/非 unknown/非本板 root（主窗口手调 board_verdict 时 actor=root，绝不能打断
      // 自己）；宿主无 interrupt 能力或无活 root → 静默跳过；interrupt 抛错只 console.error——
      // 落账已完成，残留空转只影响 token 不影响正确性。与 settle 路径的补停幂等叠加（取消信号可重复发）。
      if (result && result.ok && result.late) {
        try {
          var vsubs = ctx.subagents
          var vactor = String(actor || '')
          if (vsubs && typeof vsubs.interrupt === 'function' && vactor && vactor !== 'unknown' && vactor !== String(sid)) {
            var vroot = rootForSession(sid)
            if (vroot) vsubs.interrupt(vactor, { kind: 'ancestor', agent: vroot })
          }
        } catch (e) { console.error('[task-board] 迟到 verdict 落账后 interrupt verifier 失败（task ' + args.taskId + ' child ' + actor + '）:', String(e)) }
      }
      return result
    } }))
    // 枚举当前网关可用模型（list-models handler 与 set-board-config 模型校验共用）：
    // llm.listProviders + listModels；llm 服务缺失（老宿主）返回 null——调用方据此降级，不炸。
    // 思考等级元数据（task-mwkbm37s）：宿主带 resolveModelInfo 时逐模型并行补调拿 reasoning
    // （Promise.all 并行 + 单模型失败降级为 efforts 空数组不阻塞整体 + resolveReasoningInfo
    // 进程级缓存），每个模型对象加 efforts（档位 id 清单，模型不支持=空数组）与 defaultEffort
    // （默认档，缺席省略）——list-models 据此透出，UI 侧据 efforts 空/缺席不显示 effort 选择器。
    // 老宿主无 resolveModelInfo 方法 → 跳过元数据面：模型对象形态与升级前逐字一致，不报错。
    async function enumModels() {
      var llm = ctx.get('llm'); if (!llm) return null
      var providers = llm.listProviders()
      var out = []
      var pairs = [] // 与 out 同序的 [providerId, modelId] 对：resolveModelInfo 按裸二元组调（不拆复合 id，防 provider/model 自带 '/' 的拆分歧义）
      for (var i = 0; i < providers.length; i++) {
        try {
          var models = await llm.listModels(providers[i].id)
          for (var j = 0; j < models.length; j++) {
            out.push({ id: providers[i].id + '/' + models[j].id, name: models[j].name || models[j].id, provider: providers[i].name || providers[i].id })
            pairs.push([providers[i].id, models[j].id])
          }
        } catch (_) { /* 某 provider 枚举失败不阻塞整体 */ }
      }
      if (typeof llm.resolveModelInfo !== 'function') return out // 老宿主降级：无元数据面，不报错
      var infos = await Promise.all(pairs.map(function (pair) { return resolveReasoningInfo(llm, pair[0], pair[1]) }))
      for (var k = 0; k < out.length; k++) {
        out[k].efforts = infos[k] ? infos[k].efforts : [] // 解析失败（null）或模型不支持 → 空数组
        if (infos[k] && infos[k].defaultEffort) out[k].defaultEffort = infos[k].defaultEffort
      }
      return out
    }
    // ===== 卡级 model / laneModels 槽位共用的合法清单校验（task-mvnemvf5，与 set-board-config 模型校验同口径）=====
    // 入参是 trim 后的非空模型 id；返回 null=放行，否则报错文案（带合法清单样例）。
    // 空串=清除不走进来；llm 缺失（老宿主，enumModels 返回 null）降级放行——配置面绝不因宿主能力缺失而炸。
    async function cardModelErr(mval) {
      var legal = await enumModels()
      if (!legal) return null
      for (var i = 0; i < legal.length; i++) { if (legal[i].id === mval) return null }
      var sample = legal.slice(0, 8).map(function (m) { return m.id })
      return '非法模型 id: ' + mval + '（不在当前网关可用清单）。合法清单（' + legal.length + ' 个，示前 ' + sample.length + ' 个）：' + (sample.join('、') || '(空)') + '。完整清单见 list-models'
    }
    // ===== 模型键最终态计算（task-mwcw0z5 修删除死锁）：set-board-config 的 diff 校验与实际写入共用，防两处逻辑漂移 =====
    // 口径与下方 mutateLocked 写入分支逐字一致：workerModel/verifierModel = 字符串直写（trim）或 {id,effort?}
    // 复合对象归一（task-mwkbmu9k），其余形态 → ''=清除；laneModels = cfg(d) 归一基座上只合显式给出的槽位
    //（未给槽位保留现值，槽位项支持字符串/复合对象）；fallbackModels = 整数组覆盖（归一，项同前）。
    // 纯函数（cfg/normalizeLaneSlot/normalizeFallbackModels 均产新对象，不动入参 d）：diff 校验拿它算最终态，
    // 写入口拿它落盘——两处永远同一形态，改一处不会漂。
    function computeNextConfig(d, key, value) {
      if (key === 'workerModel' || key === 'verifierModel') return core.normalizeModelSlot(value)
      if (key === 'fallbackModels') return core.normalizeFallbackModels(value)
      if (key === 'laneModels') {
        var __cnBase = cfg(d).laneModels
        for (var __cnI = 0; __cnI < TASK_SIZES.length; __cnI++) {
          var __cnPl = value && value[TASK_SIZES[__cnI]]
          if (!__cnPl) continue
          if (__cnPl.worker !== undefined) __cnBase[TASK_SIZES[__cnI]].worker = core.normalizeLaneSlot(__cnPl.worker)
          if (__cnPl.verifier !== undefined) __cnBase[TASK_SIZES[__cnI]].verifier = core.normalizeLaneSlot(__cnPl.verifier)
        }
        return __cnBase
      }
      return value
    }
    // ===== 复合槽位形态结构校验（task-mwkbmu9k，fail-loud）：{id, effort?} 对象的字段闸 =====
    // 只管形态（id 非空字符串 / effort 省略或非空字符串 / 无未知键——防 effort 拼错被静默吞成「未配」）；
    // effort 合法性（模型支不支持这档）在 set-board-config 的 diff 段用 enumModels 的 efforts 清单校验。
    // 返回 null=合法；否则报错文案（调用方拼槽位路径前缀）。
    function slotObjErr(v) {
      if (typeof v.id !== 'string' || !v.id.trim()) return 'id 需为非空字符串（provider/model 复合格式）'
      if (v.effort !== undefined && (typeof v.effort !== 'string' || !v.effort.trim())) return 'effort 需为非空字符串（思考等级档位，如 low/medium/high；省略=模型默认档）'
      var ks = Object.keys(v)
      for (var i = 0; i < ks.length; i++) { if (ks[i] !== 'id' && ks[i] !== 'effort') return '含未知键 ' + ks[i] + '（复合形态只允许 id 与 effort）' }
      return null
    }
    // 枚举当前网关可用模型（供 Verifier 模型下拉选择）：llm.listProviders + listModels
    //（task-mwkbm37s 起宿主带 resolveModelInfo 时模型对象可带 efforts/defaultEffort 思考等级
    // 元数据——enumModels 统一补齐，此处透出即得，UI 侧据 efforts 空不显示 effort 选择器）
    handle('list-models', async function () {
      var models = await enumModels()
      if (!models) return { ok: false, error: 'llm service unavailable' }
      return { ok: true, models: models }
    })
    // ===== 学习飞轮 v1：沉淀推送通道（push-lesson）=====
    // 详情页「沉淀」按钮 → 把结构化候选教训 followup 给主窗口 agent，由它用自己可用的
    // 笔记/记忆工具（如 note_manage）决定沉淀到哪、或评估后忽略。
    // 这就是全部：看板不知道对方有没有记忆工具、也不知道最终存到哪（零耦合红线）。
    // feedbackEnabled 关闭 → 直接拒绝（UI 侧也不会渲染按钮，这里是双保险）。
    handle('push-lesson', async function (args) {
      var sid = rpcSessionId(args)
      var text = (typeof args.text === 'string') ? args.text.trim().slice(0, 4000) : ''
      if (!text) return { ok: false, error: 'text required' }
      var d = await rt(sid)
      if (!cfg(d).feedbackEnabled) return { ok: false, error: 'feedback disabled' }
      var root = rootForSession(sid)
      if (!root) return { ok: false, error: 'no root agent for session' }
      var delivered = false
      try {
        root.followup(makeMsg('📚 [任务看板] 候选教训沉淀请求\n\n' + text + '\n\n请用你可用的笔记/记忆工具（如 note_manage）沉淀，或评估后忽略。', 'notice', '教训沉淀: ' + String(args.taskId || '')))
        delivered = true
      } catch (e) { console.error('[task-board] push-lesson followup failed:', String(e)) }
      return { ok: true, delivered: delivered }
    })
    // 板级配置写入（设置区单入口）：数值键钳制范围、字符串键 trim、布尔键原样存。
    // 回执开关 notifyDispatch/notifyDone（UI「通知」小节）：布尔原样落盘，缺省 true 由 normalizeBoard 补；
    // 生效点在派发侧读 cfg(snap)（不回填缓存），下一次派发/结算周期即生效。
    // 史诗拆分总开关 epicSplit（UI「功能」小节）：布尔原样落盘 + **当场回填 epicSplitCache**——Team 提示词
    // 组装是同步函数只能读缓存，不回填就得等下一次 rt() 读盘才生效（关掉后仍按旧的劝拆一轮，体感是开关没生效）。
    // 与 feedbackEnabled 同款双写；机制面（parentId 建子卡/自动收口/hooks）不看这个键。
    handle('set-board-config', async function (args) {
      var sid = rpcSessionId(args)
      var actor = rpcActor(args) // 审计行 actor：谁改的（工具调用方 agent id，缺省回退会话 id）
      // ===== 模型字段 diff 校验（task-mwcw0z5 修删除死锁；合流 task-mv73ym2k 非法 id 防线 + task-mvnemvf5/task-mvnqxlpn 槽位/链校验）：仅「最终态首次出现的新值」必过合法清单 =====
      // 原形（用户 2026-11-12 截图实证）：板级 laneModels 残留已下架模型（momabp/kimi/kimi-k3 等），用户点芯片 ×
      // 删除 → OrderedModelsEditor 提交剩余数组 → 旧口径对提交值逐项全量校验 → 首个非法值即整包拒写 →
      // 删除被自己的校验锁死，整槽无法编排。根因不是「校验太严」而是「没有一条只删不增的合法表达路径」。
      // 新口径（diff 在合并后的最终态上算）：先把当前配置与提交值合并出最终态（computeNextConfig，与下方
      // mutateLocked 实际写入同源），再对最终态里每个模型 id 判「它在当前配置（core.configuredModelIds 全板
      // 模型面：workerModel/verifierModel/laneModels/fallbackModels）里是否已存在」：
      //   · 已存在（历史合法值或已下架残留）→ 重存/删除/挪槽不重新校验——纯删除与重存的最终态没有新值，天然放行；
      //   · 首次出现的新值 → 必过 enumModels 合法清单，非法拒写（新增/替换防护零损失，仍不落半截合并结果）。
      // ⚠️ diff 基线必须取「合并前的当前配置」：拿合并后的最终态当基线会让所有提交值被判「已存在」，非法 id
      // 直接落盘（lane-models 地基②「非法整体拒写」断言拦的就是这个洞）。
      // 聚合报错（同卡附带修复）：收集本次写入涉及的全部非法 id（去重）一次性报出，不再「首个非法即停」——
      // 用户截图里三个下架模型只有一个报错（其余根本没被检查到）；文案末尾「仅新增值校验」句是用户理解
      // 新行为的钥匙，不得删。
      // 降级纪律不变：llm 服务缺失（老宿主，enumModels 返回 null）跳过校验直接放行——配置面绝不因宿主能力缺失而炸。
      // 卡级 model（update-task 走 cardModelErr 单值校验）不在本口径：卡级清空走空串、换新值必校验，照旧。
      var __mk = (args.key === 'workerModel' || args.key === 'verifierModel' || args.key === 'laneModels' || args.key === 'fallbackModels') ? args.key : null
      if (__mk) {
        // ① 结构 fail-loud（防手滑写废整张表，文案与旧口径逐字一致）：laneModels 需部分合并对象、档位/角色键
        // 白名单、槽位 string|string[]（数组项非字符串/空串拒写；字符串空串=清槽放行）；fallbackModels 需
        // 字符串数组（项非字符串/空串拒写）；workerModel/verifierModel 无形态约束（非字符串=清除，见 computeNextConfig）。
        if (__mk === 'laneModels') {
          var __lv = args.value
          if (!__lv || typeof __lv !== 'object' || Array.isArray(__lv)) return { ok: false, error: 'laneModels 需为部分合并对象（如 {heavy:{worker:"provider/model"}} 或 {heavy:{worker:["首选","次选"]}}）' }
          var __lanes = Object.keys(__lv)
          for (var __li = 0; __li < __lanes.length; __li++) {
            var __ln = __lanes[__li]
            if (TASK_SIZES.indexOf(__ln) < 0) return { ok: false, error: 'laneModels 未知档位: ' + __ln + '（合法: light/standard/heavy）' }
            var __lobj = __lv[__ln]
            if (!__lobj || typeof __lobj !== 'object' || Array.isArray(__lobj)) return { ok: false, error: 'laneModels.' + __ln + ' 需为对象 {worker?, verifier?}' }
            var __rks = Object.keys(__lobj)
            for (var __ri2 = 0; __ri2 < __rks.length; __ri2++) {
              var __rk = __rks[__ri2]
              if (__rk !== 'worker' && __rk !== 'verifier') return { ok: false, error: 'laneModels.' + __ln + ' 未知角色键: ' + __rk + '（合法: worker/verifier）' }
              var __raw = __lobj[__rk]
              if (Array.isArray(__raw)) {
                // 数组形态（同档优先序）：逐项字符串（trim 后非空——空串项 fail-loud，清槽请传 [] 或 ''）
                // 或 {id, effort?} 复合对象（task-mwkbmu9k，slotObjErr 字段闸）
                for (var __ai = 0; __ai < __raw.length; __ai++) {
                  var __it = __raw[__ai]
                  if (typeof __it === 'string') {
                    if (!__it.trim()) return { ok: false, error: 'laneModels.' + __ln + '.' + __rk + '[' + __ai + '] 为空串（清槽请传空数组 [] 或空串）' }
                  } else if (__it && typeof __it === 'object' && !Array.isArray(__it)) {
                    var __oe = slotObjErr(__it)
                    if (__oe) return { ok: false, error: 'laneModels.' + __ln + '.' + __rk + '[' + __ai + '] ' + __oe }
                  } else {
                    return { ok: false, error: 'laneModels.' + __ln + '.' + __rk + '[' + __ai + '] 需为字符串或 {id, effort?} 对象（provider/model 复合格式 + 可选思考等级）' }
                  }
                }
              } else if (typeof __raw !== 'string') {
                // 单对象槽位（复合形态）：过字段闸；其余非字符串形态照旧 fail-loud
                if (__raw && typeof __raw === 'object') {
                  var __oe2 = slotObjErr(__raw)
                  if (__oe2) return { ok: false, error: 'laneModels.' + __ln + '.' + __rk + ' ' + __oe2 }
                } else {
                  return { ok: false, error: 'laneModels.' + __ln + '.' + __rk + ' 需为字符串、字符串数组或 {id, effort?} 对象（有序=同档优先序，空串/空数组=清槽）' }
                }
              }
            }
          }
        }
        if (__mk === 'fallbackModels') {
          if (!Array.isArray(args.value)) return { ok: false, error: 'fallbackModels 需为字符串数组（项允许字符串或 {id, effort?} 复合对象；有序备用链，如 ["gsmoma/kimi/kimi-k3",{id:"kimi/kimi-k3",effort:"low"}]；空数组=清链）' }
          for (var __fi = 0; __fi < args.value.length; __fi++) {
            var __fbIt = args.value[__fi]
            if (typeof __fbIt === 'string') {
              if (!__fbIt.trim()) return { ok: false, error: 'fallbackModels[' + __fi + '] 为空串（清链请传空数组 []）' }
            } else if (__fbIt && typeof __fbIt === 'object' && !Array.isArray(__fbIt)) {
              var __oeFb = slotObjErr(__fbIt)
              if (__oeFb) return { ok: false, error: 'fallbackModels[' + __fi + '] ' + __oeFb }
            } else {
              return { ok: false, error: 'fallbackModels[' + __fi + '] 需为字符串或 {id, effort?} 对象（provider/model 复合格式 + 可选思考等级）' }
            }
          }
        }
        // 复合形态（task-mwkbmu9k）：workerModel/verifierModel 值为对象时过字段闸（字符串/其余形态零约束，
        // 老口径「非字符串=清除」不变——结构闸只拦「想写复合形态但写错了」的手滑，如 effort 拼错键名）。
        if (__mk === 'workerModel' || __mk === 'verifierModel') {
          var __wv = args.value
          if (__wv && typeof __wv === 'object' && !Array.isArray(__wv)) {
            var __oeW = slotObjErr(__wv)
            if (__oeW) return { ok: false, error: __mk + ' ' + __oeW }
          }
        }
        // ② diff 校验：最终态里「当前配置没有的 id」= 首次出现的新值，必过合法清单（enumModels 至多拉一次；
        //    纯删除/重存（无新值）零枚举零校验，天然放行）。复合形态（task-mwkbmu9k）取对象里的 id 参与同一
        //    diff——槽位值形态变了，id 级 diff 口径不变。
        // ③ effort 校验（task-mwkbmu9k）：**提交值**里带 effort 的 (id, effort) 对，必过 enumModels 的 efforts
        //    清单——模型不支持该档 / 模型无 reasoning（efforts 空）→ 拒写。只查提交值不查最终态携带的存量值：
        //    未被本次触碰的旧槽不因宿主侧 efforts 变化被连坐（与 diff 口径同哲学，删除/重排路径不被锁死）。
        function __slotId(v) { return typeof v === 'string' ? v : (v && typeof v.id === 'string' ? v.id : '') }
        var __cur = null
        try { __cur = await rt(sid) } catch (_) { __cur = null } // 合并前当前配置=diff 基线；读不到按空板（等价全量校验，同旧口径）
        var __curIds = __cur ? core.configuredModelIds(__cur) : []
        var __next = computeNextConfig(__cur || {}, __mk, args.value)
        var __cand = [] // 候选新值（按序去重；workerModel/verifierModel 至多 1 个）
        if (__mk === 'workerModel' || __mk === 'verifierModel') {
          var __nv = __slotId(__next)
          if (__nv && __curIds.indexOf(__nv) < 0) __cand.push(__nv)
        } else if (__mk === 'fallbackModels') {
          for (var __fi2 = 0; __fi2 < __next.length; __fi2++) { var __fbId = __slotId(__next[__fi2]); if (__fbId && __curIds.indexOf(__fbId) < 0 && __cand.indexOf(__fbId) < 0) __cand.push(__fbId) }
        } else {
          for (var __li2 = 0; __li2 < TASK_SIZES.length; __li2++) {
            for (var __ri3 = 0; __ri3 < 2; __ri3++) {
              var __slot = __next[TASK_SIZES[__li2]][__ri3 === 0 ? 'worker' : 'verifier']
              for (var __si = 0; __si < __slot.length; __si++) { var __svId = __slotId(__slot[__si]); if (__svId && __curIds.indexOf(__svId) < 0 && __cand.indexOf(__svId) < 0) __cand.push(__svId) }
            }
          }
        }
        // effort 候选收集：只收「提交值里显式带 effort」的对象（结构闸已过，这里仍防形态）；同 (id,effort) 去重。
        var __effCand = []
        function __pushEff(o) {
          var id = typeof o.id === 'string' ? o.id.trim() : ''
          var eff = typeof o.effort === 'string' ? o.effort.trim() : ''
          if (!id || !eff) return
          for (var q = 0; q < __effCand.length; q++) { if (__effCand[q].id === id && __effCand[q].effort === eff) return }
          __effCand.push({ id: id, effort: eff })
        }
        if (__mk === 'workerModel' || __mk === 'verifierModel') {
          if (args.value && typeof args.value === 'object' && !Array.isArray(args.value)) __pushEff(args.value)
        } else if (__mk === 'fallbackModels') {
          for (var __fi3 = 0; __fi3 < args.value.length; __fi3++) { if (args.value[__fi3] && typeof args.value[__fi3] === 'object' && !Array.isArray(args.value[__fi3])) __pushEff(args.value[__fi3]) }
        } else {
          // laneModels：提交的槽位逐个走（单对象槽/数组对象项都收；字符串项 __pushEff 自守卫跳过）
          var __lvKeys = Object.keys(args.value)
          for (var __lk = 0; __lk < __lvKeys.length; __lk++) {
            var __lvv = args.value[__lvKeys[__lk]]
            if (!__lvv || typeof __lvv !== 'object' || Array.isArray(__lvv)) continue
            for (var __rk2 = 0; __rk2 < 2; __rk2++) {
              var __rawSlot = __lvv[__rk2 === 0 ? 'worker' : 'verifier']
              if (__rawSlot === undefined) continue
              var __items = Array.isArray(__rawSlot) ? __rawSlot : [__rawSlot]
              for (var __ii = 0; __ii < __items.length; __ii++) {
                if (__items[__ii] && typeof __items[__ii] === 'object' && !Array.isArray(__items[__ii])) __pushEff(__items[__ii])
              }
            }
          }
        }
        if (__cand.length || __effCand.length) {
          var __legal = await enumModels()
          if (__legal) {
            var __bad = [] // 全部非法 id（聚合报出，不再首个即停）
            for (var __ci = 0; __ci < __cand.length; __ci++) {
              var __mh = false
              for (var __gi = 0; __gi < __legal.length; __gi++) { if (__legal[__gi].id === __cand[__ci]) { __mh = true; break } }
              if (!__mh) __bad.push(__cand[__ci])
            }
            if (__bad.length) {
              var __sample = __legal.slice(0, 8).map(function (m) { return m.id })
              return { ok: false, error: '非法模型 id: ' + __bad.join('、') + '（已不在当前网关可用清单）。合法清单（' + __legal.length + ' 个，示前 ' + __sample.length + ' 个）：' + (__sample.join('、') || '(空)') + '。完整清单见 list-models；如需移除已下架的残留项，直接删除即可（仅新增值校验）' }
            }
            // ===== effort 合法性校验（task-mwkbmu9k）：提交值带 effort 的模型，efforts 清单必须含该档 =====
            // 跳过面（与既有降级纪律一致）：模型不在清单（新 id 已由上方 id 校验拒写；已存在残留不重校——
            // 防「删除死锁」同款复发）；模型对象无 efforts 字段（老宿主无 resolveModelInfo，无元数据可校）。
            // efforts 空（在册模型无 reasoning）→ 拒；efforts 非空但不含该档 → 拒（文案带支持清单）。
            if (__effCand.length) {
              var __badEff = []
              for (var __ei = 0; __ei < __effCand.length; __ei++) {
                var __em = null
                for (var __gi2 = 0; __gi2 < __legal.length; __gi2++) { if (__legal[__gi2].id === __effCand[__ei].id) { __em = __legal[__gi2]; break } }
                if (!__em) continue
                if (!Array.isArray(__em.efforts)) continue
                if (!__em.efforts.length) { __badEff.push('模型 ' + __effCand[__ei].id + ' 不支持思考等级配置（该模型无可用思考等级）'); continue }
                if (__em.efforts.indexOf(__effCand[__ei].effort) < 0) __badEff.push('模型 ' + __effCand[__ei].id + ' 不支持思考等级 ' + __effCand[__ei].effort + '（支持：' + __em.efforts.join('/') + '）')
              }
              if (__badEff.length) return { ok: false, error: __badEff.join('；') + '。完整 efforts 清单见 list-models；如需模型默认档请用纯字符串槽位值' }
            }
          }
        }
      }
      // ===== 板级 artifacts 生成物声明（task-mw00g0sl，L1 跨生态）：字符串数组（glob 原样），非数组 fail-loud 拒写 =====
      // value 形态为字符串数组（生成物路径/glob 清单，如 ["lib/client.js","dist/**","*_pb2.py"]）；元素归一去重、
      // 上限 50 由 core.normalizeArtifacts 单口径收口（与 cfg() 读路径同源）；空数组=清除声明；非数组形态拒写
      //（防手滑传字符串被静默收敛成 []——「清除」必须是显式语义）。成功写入落 configLog 审计行（下方 __hit 链）。
      if (args.key === 'artifacts') {
        if (!Array.isArray(args.value)) return { ok: false, error: 'artifacts 需为字符串数组（生成物路径/glob 清单，如 ["lib/client.js","dist/**","*_pb2.py"]；空数组=清除声明）' }
      }
      // ===== maxWorkers falsy 陷阱修复（task-mvzoq3ov，实证 n-mvmtsf9axnn4）=====
      // 旧写 `Math.max(1, Math.min(10, args.value || 3))`：0 是 falsy → 被吞成缺省 3。用户设 0 想「暂停派发」，
      // 实际落 3 且 configLog 留一条 from→to:3 的「越调越大」错向审计行——静默改写比报错难查得多。
      // 新口径：缺省只认 undefined/null/''（语义不变，落 3）；其余一律 Number() 后校验，非 1-10 整数**显式拒写**
      // （零落盘、零 configLog），错误文案指路「暂停派发请切清单模式」。
      var __mwWrite = 3 // maxWorkers 落盘值：缺省取 3；显式值在下方校验通过后写入
      if (args.key === 'maxWorkers') {
        var __mwMissing = args.value === undefined || args.value === null || args.value === ''
        if (!__mwMissing) {
          var __mwN = Number(args.value)
          if (!isFinite(__mwN) || Math.floor(__mwN) !== __mwN || __mwN < 1 || __mwN > 10) {
            return { ok: false, error: 'maxWorkers 合法范围 1-10（不支持 0——如需暂停派发请切「清单模式」或停用看板插件）。收到: ' + String(args.value) }
          }
          __mwWrite = __mwN
        }
      }
      // ===== 板级配置审计行（task-mv9yuq2l，实证 n-mv8ki92qnhdq：verifierModel 神隐回退 flash 零留痕无从审计）=====
      // 白名单键成功写入即追加一行 {key, from, to, actor, at} 到 d.configLog（随看板落盘），截尾留最新 50 条——
      // 审计是「近期谁动了什么」的线索面，不做无限增长。from/to 取 d 的平铺顶层字段（白名单键全是顶层字段），
      // to 记钳制/归一后的实际落盘值（审计关心的是真值不是入参）。模型校验拒写在上方已提前 return，
      // 进不到 mutate；未命中白名单的键（__hit=false）照返 ok:true（老契约不变）但不落审计行（无实际写入）。
      return mutateLocked(sid, function (d) {
        var __from = d[args.key] === undefined ? null : d[args.key] // 写前留旧值（JSON 落盘不容 undefined，归一成 null）
        var __hit = true
        if (args.key === 'maxWorkers') d.maxWorkers = __mwWrite; else if (args.key === 'maxVerifiers') d.maxVerifiers = Math.max(0, Math.min(5, args.value || 0)); else if (args.key === 'workerModel') d.workerModel = computeNextConfig(d, args.key, args.value); else if (args.key === 'verifierModel') d.verifierModel = computeNextConfig(d, args.key, args.value); else if (args.key === 'softTimeoutMin') d.softTimeoutMin = Math.max(1, Math.min(480, Number(args.value) || 30)); else if (args.key === 'hardTimeoutMin') d.hardTimeoutMin = Math.max(1, Math.min(1440, Number(args.value) || 120)); else if (args.key === 'cleanupRetentionDays') d.cleanupRetentionDays = Math.max(1, Math.min(90, Number(args.value) || 7)); else if (args.key === 'feedbackEnabled') { d.feedbackEnabled = !!args.value; feedbackCache[sid] = d.feedbackEnabled } else if (args.key === 'notifyDispatch') d.notifyDispatch = !!args.value; else if (args.key === 'notifyDone') d.notifyDone = !!args.value; else if (args.key === 'workerContinuable') d.workerContinuable = !!args.value; else if (args.key === 'verifyUserGuide') d.verifyUserGuide = !!args.value; else if (args.key === 'probeEnabled') d.probeEnabled = !!args.value; else if (args.key === 'probeIntervalMin') d.probeIntervalMin = core.normalizeProbeIntervalMin(args.value); else if (args.key === 'epicSplit') { d.epicSplit = !!args.value; epicSplitCache[sid] = d.epicSplit } else if (args.key === 'laneModels') { d.laneModels = computeNextConfig(d, args.key, args.value) } else if (args.key === 'fallbackModels') { d.fallbackModels = computeNextConfig(d, args.key, args.value) } else if (args.key === 'artifacts') { d.artifacts = core.normalizeArtifacts(args.value) } else __hit = false
        if (__hit) {
          if (!Array.isArray(d.configLog)) d.configLog = []
          d.configLog.push({ key: String(args.key), from: __from, to: d[args.key] === undefined ? null : d[args.key], actor: actor, at: new Date().toISOString() })
          if (d.configLog.length > 50) d.configLog = d.configLog.slice(-50) // 截尾 50 条：只留最新，防无限增长
        }
        return { ok: true }
      })
    })
    handle('create-task', async function (args) { var sid = rpcSessionId(args); /* 短 id 防幻影板（task-muuf0o7a）：截断/不完整 sessionId 建出的板永远匹配不到活 root（每 15s 刷屏元凶），显式报错优于静默建幻影板；import- 前缀板由 isFullSessionId 放行 */ if (!isFullSessionId(sid)) return { ok: false, error: 'sessionId 不完整（疑似截断短 id），拒绝创建任务: ' + sid }; var actor = rpcActor(args); /* hooks 只许主窗口设置（角色门禁） */ if (args.hooks !== undefined && hooksDenied(actor)) return { ok: false, error: HOOKS_MAIN_ONLY }; var cwdV = validateTaskCwd(args.cwd); if (cwdV.error) return { ok: false, error: cwdV.error }; return mutateLocked(sid, function (d) { var nHooks = null; if (args.hooks !== undefined) { var hn = normalizeHooks(args.hooks); if (hn.error) return { ok: false, error: hn.error }; nHooks = hn.hooks } if (args.id && d.tasks.find(function (x) { return x.id === args.id })) return { ok: false, error: 'duplicate id' }; if (args.dependsOn && args.dependsOn.length) { var derr = validateDeps(d, args.id || '(pending)', args.dependsOn); if (derr) return { ok: false, error: derr } }; var now = new Date().toISOString(); /* Team 模式护栏：draft 缺省跟随 teamMode（先补齐依赖/上下文再统一 publish）；显式 draft:false 保留为立即派发的逃生门 */ var asDraft = args.draft === undefined ? !!d.teamMode : !!args.draft; /* size 普适化（task-mvomad2c）：白名单校验（双模式）+ Team 硬闸（缺档拒建，非 Team 零约束零提示） */ var __sz = typeof args.size === 'string' ? args.size.trim() : ''; if (__sz && TASK_SIZES.indexOf(__sz) < 0) return { ok: false, error: '非法 size: ' + String(args.size) + '（合法值: light/standard/heavy）' }; if (d.teamMode && !__sz) return { ok: false, error: core.TEAM_SIZE_REQUIRED_ERR }; var t = { id: args.id || ('task-' + Date.now().toString(36)), title: args.title || 'Untitled', description: args.description || '', ...(cwdV.cwd ? { cwd: cwdV.cwd } : {}), status: asDraft ? 'draft' : 'pending', priority: args.priority || 'medium', tags: args.tags || [], parentId: args.parentId || null, subtaskStrategy: null, assignMode: 'auto', assignee: null, context: { files: (Array.isArray(args.contextFiles) ? args.contextFiles.map(String).slice(0, 20) : []), docs: [], instructions: args.instructions || '', notes: (typeof args.contextNotes === 'string' ? args.contextNotes.slice(0, 8000) : ''), relatedTasks: [], prerequisites: '' }, acceptance: args.acceptance || '', dependsOn: args.dependsOn || [], touches: normTouches(args.touches), pipeline: args.pipeline || '', claimedBy: null, claimedAt: null, createdAt: now, resolvedAt: null, verifiedAt: null, verifiedBy: null, archivedAt: null, resolution: null, waitingForTouches: null, messages: [], history: [{ from: 'created', to: asDraft ? 'draft' : 'pending', timestamp: now, actor: actor, note: asDraft ? 'created as draft' : 'created' }] }; if (__sz) t.size = __sz; if (nHooks && Object.keys(nHooks).length) t.hooks = nHooks; if (!t.pipeline) { t.pipeline = classifyPipeline(t); t.pipelineAuto = true }; d.tasks.push(t); t.lintWarnings = draftLint(t, draftLintIo(sid, d.ownerCwd)); /* 调研门禁 warning 族（与并行 UI 卡约定字段名 warning，core 纯函数统一口径）：空描述/无调研上下文/整树 glob 三类软提示合并为一条（；分隔），不拦截创建；字段可选，老 client 无感 */ var out = withSplitHint({ ok: true, task: t }, t, cfg(d).epicSplit); appendDispatchWarning(out, d, t); /* 派发预警（task-mvbealtf）：与 task_create 工具同口径，返回体瞬态提示不落卡 */ var warns = createTaskWarnings(t); attachContextSuggestions(out, warns, t.touches, existsInSession(sid)); if (warns.length) out.warning = warns.join('；'); return out }) })
    // list-children（截图故障点 n-mwzztin5okiv：rc.5 宿主 subagents 无 listChildren → 旧实现
    // subs.listChildren is not a function，客户端弹「子任务列表刷新失败」；v1.9.14 重启后
    // listDescendants 持久查询真机挂死 task-mx2vny9k：get-tasks 200 正常而 list-children >120s
    // 无返回——UI 无超时直查面不得等持久 catalog）：统一走 liveChildSessionsOf 活体目录
    // （session.mjs）——旧宿主 listChildren 原样兼容，rc.5 用 agents.list()+parentSession/origin
    // 过滤只收直接子代理，永不触碰 listDescendants（持久主源仍由 reconcile/死会话哨兵/终止核验
    // 经 childSessionsOf 消费，那边自带超时保护；agents.list 空结果不得当冷会话死亡证据）。
    // 无任何目录能力 → 空列表 ok:true（目录能力缺失不是本板故障，不冒错）；查询失败仍按旧口径
    // 透出 error（客户端可见化）。归一化已在 session.mjs 做，这里只剩形状透传。
    handle('list-children', async function (args) { var sid = rpcSessionId(args); var q = liveChildSessionsOf(ctx, sid); if (!q) return { ok: true, children: [] }; try { var kids = await q; var children = (kids || []).map(function (c) { return { id: String(c.sessionId || c.id || ''), label: String(c.label || '') } }).filter(function (c) { return c.id.length > 0 }); return { ok: true, children: children } } catch (e) { return { ok: true, children: [], error: String(e) } } })
    // ===== #14 批量操作：archive（仅 resolved/cancelled）/ set-priority（全部）/ delete（真删，无 undo）/ publish（仅 draft → pending）=====
    // delete op 与单任务 delete-task 走同一套 deleteGate 门禁（状态 + 未归档子任务），
    // done/skipped 语义与 archive 完全一致：门禁不过就进 skipped（附 reasons[id] 一行原因）。
    // 注意：批量删除是**真删**（从 tasks 数组移除），不产生 undo 快照——batch-undo 对 delete 无意义。
    handle('batch-op', async function (args) {
      var sid = rpcSessionId(args); var actor = rpcActor(args)
      var ids = Array.isArray(args.ids) ? args.ids : []
      if (ids.length === 0) return { ok: false, error: 'no ids' }
      return mutateLocked(sid, function (d) {
        var done = 0, skipped = [], reasons = {}
        var archived = [] // archive op 落定的卡：整批做完后统一跑父卡收口检查（末子卡归档才凑得齐终态集）
        // skip 点统一收口：追加 id + 原因（原因只进 reasons，不改 skipped 的 string[] 老契约）
        function skip(id, why) { skipped.push(id); if (why) reasons[id] = why }
        ids.forEach(function (id) {
          var t = d.tasks.find(function (x) { return x.id === id })
          if (!t) { skip(id, '任务不存在'); return }
          if (args.op === 'delete') {
            var g = deleteGate(d, t)
            if (g.err) { skip(id, g.err); return }
            // archived 幂等：已归档的不再删（也不计入 done，与 archive 对已归档项的处理保持一致）
            if (g.mode === 'already') { skip(id, '已归档'); return }
            d.tasks = d.tasks.filter(function (x) { return x.id !== id })
            console.error('[task-board] batch delete: ' + id + ' «' + String(t.title || '').slice(0, 60) + '» (status=' + t.status + ') by ' + actor)
            done++
          } else if (args.op === 'archive') {
            var __act = activeRunOf(sid, t)
            if (__act) { skip(id, '有活跃 run（' + (__act.role === 'verifier' ? 'verifier ' : 'worker ') + __act.id + ' 仍在跑），等它落定或先 terminate'); return }
            if (t.status !== 'resolved' && t.status !== 'cancelled') { skip(id, 'cannot archive'); return }
            var ps = t.status; t.status = 'archived'; t.archivedAt = new Date().toISOString(); ah(t, ps, 'archived', actor, 'batch archive'); done++
            archived.push(t)
          } else if (args.op === 'set-priority') {
            if (['low', 'medium', 'high', 'critical'].indexOf(args.value) < 0) { skipped.push(id); return }
            t.priority = args.value; ah(t, t.status, t.status, actor, '批量设优先级: ' + args.value); done++
          } else if (args.op === 'publish') {
            // 批量发布草稿（task-mvneoy1u 确认流）：复用单卡 publish 语义——仅 draft → pending（翻卡即入派发池）；
            // 非 draft 进 skipped 并附原因（与 archive 的 'cannot archive' 同收口，客户端渲成「标题：原因」列表）。
            if (t.status !== 'draft') { skip(id, '仅草稿可发布（当前状态 ' + t.status + '）'); return }
            // Team 硬闸（task-mvomad2c）：缺档草稿跳过附原因（整批不熔断，与既有 skip 语义一致）
            if (d.teamMode && TASK_SIZES.indexOf(t.size) < 0) { skip(id, 'Team 板缺力度档位 size——先 task_update 设档（light/standard/heavy）再发布'); return }
            t.status = 'pending'; ah(t, 'draft', 'pending', actor, 'batch publish'); done++
          } else { skipped.push(id) }
        })
        // 父卡自动收口（反馈 n-muw706h1uymy 同根修）：批量归档与单卡归档同一收口口径——
        // 整批落定后对每张归档卡跑一遍父卡检查（maybeAutoCloseParent 幂等，重复调用零副作用）。
        // 刻意不级联归档子卡：批量语义只动显式选中的 id（与单卡 archiveApply 的级联不同，保持老行为）。
        var parentsClosed = 0
        for (var ai = 0; ai < archived.length; ai++) { if (maybeAutoCloseParent(d, archived[ai])) parentsClosed++ }
        // reasons 在 delete（deleteGate 门禁原因）/ archive（cannot archive）/ publish（非草稿）op 下有内容；
        // 老客户端只读 skipped.length，多一个可选字段无感。
        var out = { ok: true, done: done, skipped: skipped, reasons: reasons }
        if (parentsClosed) out.parentsClosed = parentsClosed
        return out
      })
    })
    // #16 批量撤销：按快照恢复 priority（任何状态）与 status（仅 archive→resolved 回滚）
    // 明确不支持 op='delete'：删除是真删（任务对象已从 tasks 数组移除，快照里只剩 id/priority/status），
    // 没有任何可恢复的原始字段，撤销只能凭空造一张残缺卡片——所以 delete 不产生 undo 快照，
    // 客户端也不为 delete 显示「↩️ 撤销」按钮（snapshot 只在 done>0 且 op!=='delete' 时保留）。
    // 若老客户端硬发 op='delete' 快照进来，落到 else 分支只做 priority 回填，不会凭空复活任务。
    handle('batch-undo', async function (args) {
      var sid = rpcSessionId(args); var actor = rpcActor(args)
      var snap = args && args.snapshot
      if (!snap || !Array.isArray(snap.items) || snap.items.length === 0) return { ok: false, error: 'no snapshot' }
      return mutateLocked(sid, function (d) {
        var done = 0, skipped = []
        snap.items.forEach(function (it) {
          var t = d.tasks.find(function (x) { return x.id === it.id })
          if (!t) { skipped.push(it.id); return }
          t.priority = it.priority || t.priority
          if (snap.op === 'archive' && t.status === 'archived' && (it.status === 'resolved' || it.status === 'cancelled')) {
            t.status = it.status; delete t.archivedAt
            ah(t, 'archived', it.status, actor, '撤销批量归档')
          } else {
            ah(t, t.status, t.status, actor, '撤销批量优先级: ' + t.priority)
          }
          done++
        })
        return { ok: true, done: done, skipped: skipped }
      })
    })

    // ===== 看板关联子代理硬回收（task-mxwoibh7-2）：cleanup-preview / cleanup-run =====
    // preview：dry-run。聚合闸门（同一 id 全部 run 落定 ∧ 全部关联卡已归档且满保留期）+ 硬闸门（当前血统 /
    //          活跃 / 待输入 / 未落定任务·验收·歧义 / 目录父引用 / 父活体 / 宿主 dryRun），返回 parentRefs；
    //          **零删除、零退役追加**。宿主不可退役 → executable:false + blocked 原因，items 恒空。
    // run：confirm 才执行。先重算清单 + 宿主 dryRun 复核，再「删目标子会话目录 + projcache → 退役精确父目录边」；
    //      仅两者皆成计 reclaimed，部分失败逐项进 failed；写 board.cleanupLog 分项留痕。
    //      禁止 drainDescendants、禁止改写会话日志内容（不碰压缩历史）；无 confirm / 不可执行时零写。
    handle('cleanup-preview', async function (args) {
      var sid = rpcSessionId(args)
      var d = await rt(sid)
      var view = await previewHardReclaim(d.tasks || [], cleanupViewOpts(sid, d))
      return { ok: true, executable: view.executable, blocked: view.blocked, blockedReason: view.blockedReason, total: view.total, totalBytes: view.totalBytes, items: view.items, skipped: view.skipped, byTask: view.byTask, host: view.host }
    })
    handle('cleanup-run', async function (args) {
      var sid = rpcSessionId(args)
      if (args.confirm !== true) return { ok: false, executable: false, error: '删除不可恢复，需 confirm:true 确认（token 账已入卡不受影响）', deleted: 0, retired: 0, reclaimed: 0, freedBytes: 0, failed: [], skipped: [] }
      var d = await rt(sid)
      var view = await previewHardReclaim(d.tasks || [], cleanupViewOpts(sid, d))
      // 能力闸：宿主不可退役 / 目录不可查 / 会话根不可读 → 在任何 rm 之前拒绝，零写、不留痕
      if (!view.executable) return { ok: false, executable: false, blocked: view.blocked, error: '硬回收不可执行（' + (view.blockedReason || view.blocked) + '）：未删除任何文件，列表未缩短', deleted: 0, retired: 0, reclaimed: 0, freedBytes: 0, failed: [], skipped: view.skipped }
      if (!view.items || !view.items.length) return { ok: true, executable: true, deleted: 0, retired: 0, reclaimed: 0, freedBytes: 0, failed: [], skipped: view.skipped, note: '无可回收会话' }
      var report = await runHardReclaim(view.items, { roots: cleanupRoots, statSession: statSession, host: cleanupHost })
      var allSkipped = view.skipped.concat(report.skipped)
      // 留痕：board.cleanupLog 追加一条分项记录（deleted / retired / reclaimed / failed / skipped），不逐卡写 history 防刷屏
      await mutateLocked(sid, function (dd) {
        if (!Array.isArray(dd.cleanupLog)) dd.cleanupLog = []
        dd.cleanupLog.push({
          at: new Date().toISOString(), by: rpcActor(args),
          deleted: report.deleted, retired: report.retired, reclaimed: report.reclaimed, freedBytes: report.freedBytes,
          ids: report.reclaimedIds, deletedIds: report.deletedIds, retiredIds: report.retiredIds,
          failed: report.failed.map(function (f) { return { id: f.id, reason: f.reason, deleted: f.deleted, retired: f.retired } }),
          skipped: allSkipped.map(function (s) { return { id: s.id, reason: s.reason, phase: s.phase } }),
        })
        if (dd.cleanupLog.length > 50) dd.cleanupLog = dd.cleanupLog.slice(-50)
        return { ok: true }
      }, true)
      return { ok: true, executable: true, partial: report.failed.length > 0, deleted: report.deleted, retired: report.retired, reclaimed: report.reclaimed, freedBytes: report.freedBytes, deletedIds: report.deletedIds, retiredIds: report.retiredIds, reclaimedIds: report.reclaimedIds, ids: report.reclaimedIds, failed: report.failed, skipped: allSkipped }
    })

    // ===== client ↔ host RPC：POST /dsh-agent-board { method, args } → JSON =====
    // ===== 人工/外部操作留痕（task-mvnf3gly）：HTTP 写集成功即落 d.opsLog（截尾 50，仿 configLog）=====
    // 通道边界：HTTP 入口=人/外部（GUI 面板、脚本），ctx.tools=agent（agent 自己的操作本就在它上下文里，不记）。
    // 「人工/外部」是诚实的近似——HTTP 通道也可能是脚本，语义就是「非 agent 工具通道」。
    // 写集=改变盘面/运行态的方法（任务书列举 ∪ 实际 GUI 写方法名：terminate-task→terminate-agent、
    // publish 走 update-task）；读集（get-tasks/list-children 等）不记，ok:false 不记；
    // mark-reviewed（详情页自动触发，噪音）/set-board-config（configLog 专道）/cleanup-run（cleanupLog 专道）不记。
    var OPS_WRITE_SET = { 'create-task': 1, 'update-task': 1, 'delete-task': 1, 'archive-task': 1, 'restore-task': 1, 'publish-task': 1, 'dispatch-task': 1, 'terminate-task': 1, 'terminate-agent': 1, 'batch-op': 1, 'batch-undo': 1, 'resolve-escalation': 1, 'intervene-agent': 1, 'verify-task': 1, 'claim-task': 1, 'resolve-task': 1, 'cancel-task': 1, 'unfreeze-task': 1, 'dismiss-suspect': 1, 'set-board-mode': 1, 'set-team-mode': 1, 'set-work-mode': 1, 'push-lesson': 1 }
    // 一句话摘要（单行，供 task_list recentOps / Team 注入段共用 opsLogLine 渲染）
    function opSummary(method, a) {
      a = a || {}
      if (method === 'update-task') { var ks = Object.keys(a).filter(function (k) { return k !== 'sessionId' && k !== 'taskId' && a[k] !== undefined }); return 'update-task ' + (ks.slice(0, 4).join('/') || '(无字段)') + (ks.length > 4 ? '…' : '') }
      if (method === 'batch-op') return 'batch-op ' + String(a.op || '?') + ' ×' + (Array.isArray(a.ids) ? a.ids.length : 0)
      if (method === 'batch-undo') return 'batch-undo ×' + (a.snapshot && Array.isArray(a.snapshot.items) ? a.snapshot.items.length : 0)
      if (method === 'verify-task') return 'verify-task ' + String(a.verdict || '?')
      if (method === 'resolve-task') return 'resolve-task →' + String(a.status || '?')
      if (method === 'resolve-escalation') return 'resolve-escalation ' + String(a.action || 'resume')
      if (method === 'create-task') return 'create-task 「' + String(a.title || '').slice(0, 30) + '」'
      if (method === 'dispatch-task') return 'dispatch-task' + (a.role ? ' ' + String(a.role) : '') + (a.force === true ? '（force）' : '')
      if (method === 'set-board-mode' || method === 'set-work-mode') return method + ' ' + String(a.mode)
      if (method === 'set-team-mode') return 'set-team-mode ' + (a.enabled ? 'on' : 'off')
      if (method === 'terminate-agent') return 'terminate-agent' + (a.hold === true ? '（hold 停派）' : '')
      return String(method)
    }
    // 留痕钩子：命中写集且 ok!==false 才追加；sid 解析不出（unknown/短 id）跳过——不为留痕造幻影板。
    // 返回 promise 由路由 await（测试确定性：响应落定=留痕已落盘）；任何失败静默不反噬业务响应。
    function logOp(method, args) {
      try {
        var sid = rpcSessionId(args || {})
        if (!sid || sid === 'unknown' || !isFullSessionId(sid)) return null
        var taskId = String((args && args.taskId) || (args && Array.isArray(args.ids) ? args.ids.join(',') : '') || '')
        return mutateLocked(sid, function (d) {
          if (!Array.isArray(d.opsLog)) d.opsLog = []
          d.opsLog.push({ at: new Date().toISOString(), op: String(method), taskId: taskId, summary: opSummary(method, args), actor: sid })
          if (d.opsLog.length > 50) d.opsLog = d.opsLog.slice(-50) // 截尾 50 条：只留最新，防无限增长（仿 configLog）
          return { ok: true }
        }).catch(function () {})
      } catch (_) { return null }
    }
    function readBody(req, limit) {
      return new Promise(function (resolve, reject) {
        var chunks = [], size = 0
        req.on('data', function (c) { size += c.length; if (size > limit) { reject(new Error('payload too large')); try { req.destroy() } catch (_) {} return }; chunks.push(c) })
        req.on('end', function () { resolve(Buffer.concat(chunks).toString('utf8')) })
        req.on('error', reject)
      })
    }
    // ctx.webServer.register 只返回释放器、不绑定调用方 fiber（tools.register 才会），
    // 必须自己 ctx.effect 包住——否则插件禁用/重载后路由残留，handler 闭包指向已销毁的
    // fiber 内状态（500），且再次启用时撞 "duplicate exact route" 永远起不来。
    ctx.effect(function () {
      return ctx.webServer.register({
      kind: 'exact',
      path: '/dsh-agent-board',
      handler: async function (req, res) {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'POST') { res.writeHead(405); res.end(JSON.stringify({ ok: false, message: 'method not allowed' })); return }
        var payload = null
        try { payload = JSON.parse(await readBody(req, 4 * 1024 * 1024)) } catch (e) { res.writeHead(400); res.end(JSON.stringify({ ok: false, message: 'bad request' })); return }
        var fn = payload && handlers[payload.method]
        if (!fn) { res.writeHead(404); res.end(JSON.stringify({ ok: false, message: 'unknown method: ' + payload.method })); return }
        try { var out = await fn(payload.args); if (out && out.ok !== false && OPS_WRITE_SET[payload.method]) await logOp(payload.method, payload.args); res.writeHead(200); res.end(JSON.stringify(out === undefined ? null : out)) } catch (e) { res.writeHead(500); res.end(JSON.stringify({ ok: false, message: String(e) })) }
      },
      })
    })
}
