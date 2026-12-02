// dsh-agent-board — 派发引擎（lib/dispatch.mjs）
// createDispatch(ctx, state, deps)：一次性子代理 spawn/结算（软+硬两级超时）/ run 历史留档 /
// token 消耗累加 / poolCycle 派发周期（孤儿回收+占位 claim+池快照）/ 15s 心跳 / 插件卸载清理 /
// Team 模式 systemPrompt 引导段 / 预研上下文瘦身清单（调研笔记全文 + 文件清单，随首条 prompt 一次性注入）/
// 可续跑 Worker（continuable：硬超时 interrupt 留存 + 重派 sendMessage 冷复活续跑 + 失败回退 fresh spawn）。
// 直接子代理生命周期（task-mwogdzfd + task-mx0divu4）：停泊子会话额度回收（sweepParkedQuota——
// 旧宿主 drainChildren 整批兼容；rc.5 改用本进程留存 Activation.dispose 逐个精确释放，堵「inactive
// 残影占满 active child limit」；spawn 撞额度满时同款 eager 释放）+ 复用/首派 rec 的 label + messageId。
// 拆分第 7 刀 task-mvt8c1yx-7：usage 水位（localDayKey/effectiveOf/seekSeqOf/num0/hasUsageRecorded）/
// accumulateRunUsage / 重启 reconcile（reconcileRoot）/ 僵尸留档清扫（sweepZombieRuns）/ 幽灵占位回收
// （recIsLive/reapGhostRecs）搬至 lib/settle.mjs——poolCycleBody 三挂点与 return API 的 accumulateRunUsage
// 重指 settle 实例（reconcile 域闭包 deps withTimeout/armTimeouts/logSizeOf 随工厂入参注入 settle）。
import { statSync } from 'node:fs'
import * as core from './core.mjs'
import { findRunLog } from './usage.mjs'
import { splitRuleOf, DECOMPOSE_SCHEMA, buildDecomposerPrompt, TEAM_DECOMPOSE_FLOW, TEAM_SIZE_PIPELINE_GUIDE } from './policy.mjs'
import { createHung } from './hung.mjs'
import { createSettle } from './settle.mjs'
import { hasChildDirectory, childSessionsOf } from './session.mjs' // 子会话目录统一源（rc.5 迁移 task-mwzzub2w：死会话哨兵的目录源）
// 生命周期转移表（task-mwk47az1）：死胡同检测器（task-mwk481xj）的自动推进全部走表上既有边
// （①decompose ②parentKick ③reclaim）——推进前 assertTransition 查表，与六既有推进点同款纪律。
import { assertTransition } from './lifecycle.mjs'
// 模型健康域（拆分第 2 刀 task-mvt8c1yx-2 + 第 3 刀 task-mvt8c1yx-3 + 第 4 刀 task-mvt8c1yx-4）：冷却嗅探纯函数
// （parseModelCooldown/hhmmOf/modelKey）、健康表/冷却登记/模型目录/备用链健康判定/熔断连击工厂（createModelHealth）、
// 主动探测域（probeOnce/probeModel/probeConfiguredModels/maybeProbeModels/探测态/disposeProbe）全量已拆至
// lib/model-health.mjs（叶子模块，与健康同域；health→hung 单向 import 无环，cfg 由 core 直接 import）。
// hhmmOf/modelKey 在本文件不搬区段（降档留痕/熔断键）仍有调用点——单源 import 同源使用；CONNECTIVITY_RE 随第 4 刀迁出（唯一代码消费点 classifyEmptyResponse 同域随迁），本文件不再 import。
// applyDecomposeProposal/pushRejectLesson 与 isHungKillFailure/HUNG_CIRCUIT_WHY 随第 6 刀（task-mvt8c1yx-6）
// 搬至 lib/settle.mjs 消费（角色结算搬移），本文件不再 import。
import { parseModelCooldown, createModelHealth, hhmmOf, modelKey } from './model-health.mjs'
const { ah, cfg, claimApply, pickDispatch, isOrphan, buildWorkerPrompt, buildVerifierPrompt, buildContextPackSection, parseContextFileEntry, parentKickOnDispatch, LESSON_RECALL_HINT, buildHookPrompt, hookOn, hookSetState, gsb, depsSatisfied, VERIFIER_PERSONA, VERIFIER_TOOL_FILTER, opsLogLine } = core

// ===== 派发后静默等回执（task-mx4m4sez，用户 2026-12-01 明确定稿）=====
// 用户原话：「不用主动等啊，派发卡片不要主动挂起，静默等回执就行」。
// 病灶：主窗口建卡/发布后主动 wait_agent 或挂起，或轮询 task_context/task_list 等回执——把主会话钉死在
// 等待上，用户的新指令与下一张卡规划全被堵住；而回执本来就由看板异步主动送达，不需要谁去守。
// 边界（本卡红线）：只补提示契约，调度/通知/回执投递链路**零改动**（常量只在 Team 注入点被消费一次）。
// 同款文案在 lib/rpc.mjs 的 task_create 工具描述里逐句落地——test/core.test.mjs 把两处同一句话焊死，
// 任一侧单独改动都会当场变红（防单边漂移）。
// 「交还当前会话」不等于「结束整个会话」：前者是继续服务用户/处理其他独立工作，后者等于用收尾逃逸等待。
export var TEAM_HANDOFF_RULE = '\n派发后静默等回执：建卡/发布后立即交还当前会话——不主动 wait_agent、不挂起等待回执，也不为等进度轮询 task_context/task_list；完成/阻塞/歧义由看板回执主动送达，收到再处理。「交还当前会话」不是结束整个会话——是继续服务用户、处理其他独立工作或规划下一张卡；禁止用 wait_agent / 轮询等回执。'

// ===== 模型冷却嗅探：限流（task-mvneq4kk）+ 连接/网关故障短窗（task-mvnx8hnm）=====
// 纯函数域（常量/parseModelCooldown/hhmmOf/modelKey）与健康表/冷却登记（createModelHealth）已拆至
// lib/model-health.mjs（拆分第 2 刀 task-mvt8c1yx-2，叶子模块——上方 import 同源使用）。
// 此处保留兼容层（task-mvnx8hnm）：旧导出名保留，既有调用点（测试/潜在宿主消费方）零改动——
// parseRateLimit 与 parseModelCooldown 同一绑定（test/rate-limit-cooldown.test.mjs L68 断言引用相等）。
export { parseModelCooldown }
export var parseRateLimit = parseModelCooldown

// ===== 死胡同检测器 sweepStuckCards（task-mwk481xj）：六类「当前数据应推进但没推进」形态 =====
// （⑥ 由 task-mwkb7djc 补：② 排除 direct 造成的盲区）
// 挂 poolCycle 每轮扫一遍非归档卡（挂点见 poolCycleBody 内 stuckSweep 段），行为分级：
//   ① 父卡 draft 但已有拆解物化子卡（proposalOf 命中）——applyDecomposeProposal 物化推进（task-mwk2lf8m）
//      的回归锁：物化本应原子推父卡 draft→pending，残留此形态即回归/存量脏数据 → 自动推进
//      （assertTransition 走表上既有 decompose 边，与 policy.mjs 物化推进同款）。手动 parentId 建的
//      draft 子卡（Team 草稿组装流程，无 proposalOf）刻意不触发——那是主窗口的合法人工态。
//   ② 父卡 pending 但子卡已全发布（非 draft）且非 direct——parentKickOnDispatch 只在「首个子卡派发」
//      时触发，manual 指派子卡/frozen 子卡等永不派发的形状会把父卡永钉 pending → 首见宽限 120s 后
//      自动调既有推进点 parentKickOnDispatch（与派发时刻同一转移）；子卡恰好全落定时顺手
//      maybeAutoCloseParent 收口（kick 自身就会造出「in-progress 且无未来 settle 事件」的收口死角）。
//      宽限与 isOrphan/spawn-pending/hook-pre 回收同款 2min 口径：吞掉「发布→下轮派发 kick」的
//      正常瞬态；pre hook 闸门未开（idle/running）时不判——那是串行闸门的合法等待。
//   ③ 叶卡 in-progress 但无 claimedBy 且无活跃 run——认领不变量破损（崩溃/手改残留），isOrphan 只盖
//      「有 claimedBy 的孤儿」，这一半无人管 → 复刻 isOrphan 同款回收语义回 pending（表上 reclaim 边）。
//      容器卡（有子卡）不判：父卡 in-progress 无认领是 parentKick 的正常形态，收口归 maybeAutoCloseParent。
//   ④ 父卡 verifying 但 post hook state='running' 超 hardMin 且无活跃 run——post hook 卡死（结算通道
//      丢失/人工恢复现场残留）。不自动推进：收口方向（重跑/跳过/放弃）需人裁决 → pushSysNote 上报。
//   ⑤ 卡 verifying 无 verifierRun 且无活跃 run——验收僵尸态（task-mwogc5nu 僵尸 Verifying 自动恢复，
//      实证 task-mwnoabjg-5 僵尸验收 7h）：可派形态（非 manual/frozen/escalation、full 管线、验证位有空）
//      过 2min 宽限即立即判僵尸（不等 2h 超时阈值）→ 锁内置 spawn-pending 占位（与主派发路径同款幂等位）
//      并收集进 out.reverify，由 stuckSweep 锁外自动重派 Verifier（产生新 verifierRun）；重派 spawn 也
//      失败 → 转 blocked 挂明确原因（不再无限等待）。不可自动恢复形态（manual 指派/非 full 管线/
//      maxVerifiers=0/验证位全忙——派发侧过滤器刻意全挡）→ 2h 超时上报，人工裁决。
//   ⑥ 父卡 pending 且 pipeline='direct' 且子卡全落定（resolved/cancelled/archived，与 isChildSettled
//      同口径）→ 直接收口（task-mwkb7djc，② 类排除 direct 留下的盲区）。②类特意排除 direct（注释口径
//      「direct 由 maybeAutoCloseParent 收口」），但 maybeAutoCloseParent 首道闸门要求父卡 in-progress：
//      二者叠加，使「子卡全了结的 pending direct 父卡」谁都够不到（实证 task-mwk0daqx 停死：pending +
//      direct + 子卡 2/2 resolved，stuckNotedAt 从未落卡）。⑥ 为独立收口分支：先以表上既有 parentKick 边
//      推 in-progress（复用既有推进点 parentKickOnDispatch，不新写状态语义），同一轮内再由既有收口点
//      maybeAutoCloseParent 的 direct 分支直接 resolved——语义即 core.mjs 既有口径「direct 父卡本就是
//      主窗口亲办容器，子任务全了结即形式收口」，不需要等自然 parentKick（direct 卡不进派发池，那个
//      「首个子卡派发」时机永不发生）。与②类并列不重叠：② 只管非 direct。
//   ④⑤b 节流：每卡 stuckNotedAt 24h 一次（心跳 15s 一轮，不节流会对同一张卡刷屏；⑤a 立即重派走
//   spawn-pending 占位幂等，不经此节流）；检测窗口内静默
//   且零写盘。② 首见标记 pendingKickSince 同为一次性写。正常板全条件不命中 → 零写零报。
// 边界纪律：①②③⑥只调既有推进点/既有转移语义，不新写状态变更；④与⑤b只上报；⑤a 重派复用主派发
// 路径的 spawn-pending 占位语义（真 spawn 在 createDispatch 内 stuckSweep 锁外做，本函数仍锁内纯函数
// 零 IO）；不动 poolCycle 既有
// 派发/回收逻辑（本函数是独立扫描段，锁内纯函数零 IO，通知由 createDispatch 内 stuckSweep 投递）。
export var STUCK_GRACE_MS = 120000 // ②③ 宽限（对齐 isOrphan/spawn-pending/hook-pre 的 2min 回收口径）
export var STUCK_VERIFY_MS = 7200000 // ⑤b 验收卡住超时上报判定：verifying 超 2h 无 verifierRun（task-mwogc5nu 24h→2h；可派形态已由⑤a立即检测+自动重派接管，本阈值只兜不可自动恢复形态）
export var STUCK_NOTE_EVERY_MS = 86400000 // ④⑤ 上报节流：每卡 24h 最多一条
// ③ 的时间锚：最近一条 to='in-progress' 的 history 留痕（ah 在状态写入同笔原子落盘，崩溃残留也带账）
function lastInProgressAt(t) {
  if (!Array.isArray(t.history)) return 0
  for (var i = t.history.length - 1; i >= 0; i--) {
    var h = t.history[i]
    if (h && h.to === 'in-progress') { var ts = new Date(h.timestamp || 0).getTime(); if (ts > 0) return ts }
  }
  return 0
}
// ===== spawn 重试治理（task-mwogcv7r）：错误详情落卡 + 指数退避 + 最大次数转 blocked =====
// 实证 task-mwnoabjg-6 spawn 重试风暴：spawn 失败只打印 console（错误详情丢失，卡面只见泛化「spawn 失败」），
// poolCycle 每 15s 心跳无条件重派 → 卡面 pending↔in-progress 翻转风暴。治理三件套（均在 createDispatch 内接线）：
//   ① 错误详情落卡——spawnOneShot 失败点把真实错误文本（provider/模型/权限/额度/运行时异常的 String(e)）
//      写进卡面 messages（kind='spawn-fail'）+ t.lastError，console 保留但不再只打 console（错误可诊断）；
//   ② 指数退避——同一卡同一角色连续失败按 15s→30s→60s→120s 递增间隔重试（封顶 300s）：退避点写
//      t.spawnFails[role].retryAt，poolCycle 派发闸（pendings/verifs 消费段）在窗口内跳过该卡；
//   ③ 最大次数——连续 SPAWN_MAX_FAILS 次失败后转 blocked 并给原因 + 三个显式恢复动作（重试 spawn /
//      更换路由 / 转主窗口亲办，落卡面 messages），不再无限循环。刻意不挂 t.escalation：pickDispatch
//      候选过滤含 !t.escalation，而 update-task resetToPending 不清 escalation——挂上会让「重试 spawn」
//      恢复动作把卡永久钉在池外；blocked 态本身已不进派发候选，原因由 lastError/卡消息承载。
// 计数分账：与 settle.mjs 的 t.retryCount（run 级失败×3 → blocked）刻意分立——spawn 级失败记在
// t.spawnFails[role] = { count, lastAt, lastError, retryAt }，spawn 成功一次即整段清除（「连续」语义，
// 同 settle 成功臂清 retryCount 的口径）；人工 resetToPending 后首次 spawn 失败继续计数，再达上限即回
// blocked（人工重试恰得一次机会，不无限烧）。
export var SPAWN_BACKOFF_MS = [15000, 30000, 60000, 120000, 300000] // 指数退避表：15s→30s→60s→120s→（封顶）300s
export var SPAWN_MAX_FAILS = 5 // 连续 spawn 失败最大次数：达到即转 blocked 停止自动重试
// 第 failCount 次连续失败后的退避毫秒（1-based）：超出表长一律封顶 300s（防配置性滥用时退避无限膨胀）。
export function spawnBackoffMs(failCount) {
  var n = Math.max(1, Math.floor(Number(failCount) || 1))
  return SPAWN_BACKOFF_MS[Math.min(n, SPAWN_BACKOFF_MS.length) - 1]
}
// 锁外候选预筛（hungZeroOutputSweep 同款纪律）：无候选的板（空板/全落定板）零锁调用——心跳每 15s
// 一轮，不进锁就既不占文件锁也不碰写盘路径。预筛是超集判定（只用快照字段粗筛），锁内在新鲜 d 上
// 重判全部精确条件（busy/frozen/escalation/pre 闸门/宽限/阈值），漏筛方向只会少动不会误动。
// 注：maybeAutoCloseParent/hookState/preHookGate/isChildSettled 走 core. 限定引用——上方解构行
// 被 test/core.test.mjs 源码级锁死（L4943），扩列会误伤既有断言。
function stuckHasCandidates(tasks) {
  if (!Array.isArray(tasks)) return false
  var kidsOf = {}
  for (var i = 0; i < tasks.length; i++) { var x = tasks[i]; if (x && x.parentId != null) { (kidsOf[x.parentId] = kidsOf[x.parentId] || []).push(x) } }
  for (var j = 0; j < tasks.length; j++) {
    var t = tasks[j]
    if (!t) continue
    var kids = kidsOf[t.id] || []
    if (t.status === 'draft') { if (kids.some(function (k) { return k && k.proposalOf === t.id })) return true }
    else if (t.status === 'pending') {
      if (kids.length && (t.pendingKickSince || (t.pipeline !== 'direct' && kids.some(function (k) { return k && k.status !== 'draft' }))
        // ⑥ 超集粗筛（task-mwkb7djc）：direct 父卡 + 子卡全落定 → 锁内直接收口。没有这一支，
        // 只有「pending direct 父卡」的（死）板会被预筛整体过滤掉，⑥ 永远扫不到（本轮修法的一半）。
        || (t.pipeline === 'direct' && kids.every(function (k) { return core.isChildSettled(k) })))) return true
    }
    else if (t.status === 'in-progress') { if (!t.claimedBy && kids.length === 0) return true }
    else if (t.status === 'verifying') { if (!t.verifierRun || (t.hooks && t.hooks.post && t.hooks.post.enabled && t.hooks.post.state === 'running')) return true }
  }
  return false
}
// ④⑤ 上报（带节流）：命中且未在节流窗内 → 写 stuckNotedAt + findings 收集（通知在锁外汇总投递）
function stuckNote(t, out, now, text) {
  var last = t.stuckNotedAt ? new Date(t.stuckNotedAt).getTime() : 0
  if (last > 0 && now - last < STUCK_NOTE_EVERY_MS) return
  t.stuckNotedAt = new Date(now).toISOString()
  out.changed = true
  out.findings.push({ taskId: t.id, text: text })
}
// ⑤a 验证位占用计数（与 poolCycleBody 活跃计数同口径：worker 之外全算——verifier/hook/decomposer
// 都占验证位）。⑤a 重派必须尊重 maxVerifiers 并发上限：位满时重派=超出配置并发，不判僵尸只等
// 正常派发轮转（2h 后归⑤b 超时上报「并发上限」口径）。
function stuckActiveV(runs) {
  var n = 0
  if (!runs) return 0
  Object.keys(runs).forEach(function (k) { var rc = runs[k]; if (rc && rc.role !== 'worker') n++ })
  return n
}
// 纯函数：锁内对 d 原位扫描/推进；runs=活跃 run 表（busy 判定）；now=当前墙钟；c=cfg 快照（hardMin/maxVerifiers）。
// 返回 { advanced:自动推进条数, changed:是否写盘（推进/标记/节流时间戳/⑤a 占位）, findings:④⑤b 上报清单,
//        reverify:⑤a 僵尸验收重派清单（锁外由 stuckSweep 真 spawn） }。
export function sweepStuckCards(d, runs, now, c) {
  var out = { advanced: 0, changed: false, findings: [], reverify: [] }
  if (!d || !Array.isArray(d.tasks)) return out
  var hardMs = Math.max(1, Number(c && c.hardTimeoutMin) || 120) * 60000
  var maxV = Math.max(0, Number(c && c.maxVerifiers) || 0)
  var activeV = stuckActiveV(runs)
  var kidsOf = {} // parentId → 子卡数组（一次遍历建索引，免每卡全表扫）
  d.tasks.forEach(function (x) { if (x && x.parentId != null) { (kidsOf[x.parentId] = kidsOf[x.parentId] || []).push(x) } })
  d.tasks.forEach(function (t) {
    if (!t || t.status === 'archived' || t.status === 'cancelled' || t.status === 'resolved' || t.status === 'blocked') return
    try {
      var kids = kidsOf[t.id] || []
      var busy = !!(runs && runs[t.id])
      // ① draft 父卡 + 拆解物化子卡（回归锁）：物化推进在 applyDecomposeProposal 内与子卡创建同笔
      // 原子完成，此形态不存在合法瞬态——即时推进，不设宽限。手动 parentId 草稿子卡不命中（proposalOf）。
      if (t.status === 'draft') {
        if (kids.some(function (k) { return k && k.proposalOf === t.id })) {
          var ps0 = t.status
          assertTransition(ps0, 'pending', 'decompose')
          t.status = 'pending'
          ah(t, ps0, 'pending', 'system', '死胡同回收：draft 父卡已有拆解物化子卡（物化推进回归锁），推进 pending')
          out.advanced++; out.changed = true
        }
        return
      }
      // ② pending 父卡 + 子卡全发布 + 非 direct + pre 闸门已开：首见记 pendingKickSince，宽限满 120s
      // 才 kick（吞掉「发布→下轮派发 kick」瞬态）；条件失配或已离开 pending 态时清残留标记（标记是
      // 持久字段，不清会在下次合法进 pending 时带旧龄秒判）。
      if (t.status === 'pending') {
        // ⑥ pending + direct 父卡 + 子卡全落定 → 独立收口（task-mwkb7djc）。判在②之前：direct 不参与
        // ②类 kick 链（下方 kickable 的 non-direct 守卫），二者条件互斥。三条守卫与②同款：活跃 run 在途
        // （busy）/ 人裁决挂起（frozen/escalation）时不自动动卡——那是有事在途或有人通道的合法态。
        if (t.pipeline === 'direct' && kids.length > 0
          && kids.every(function (k) { return core.isChildSettled(k) })
          && !busy && !t.frozen && !t.escalation) {
          var dchild = kids[0]
          if (parentKickOnDispatch(d, dchild)) { out.advanced++; out.changed = true } // 既有 parentKick 边（pending→in-progress）
          if (core.maybeAutoCloseParent(d, dchild)) out.changed = true // 既有收口点：direct 分支直接 resolved
          if (t.pendingKickSince) { delete t.pendingKickSince; out.changed = true } // 残留首见标记随收口消费
          return
        }
        var kickable = kids.length > 0
          && t.pipeline !== 'direct'
          && !kids.some(function (k) { return !k || k.status === 'draft' })
          && core.preHookGate(t).pass
          && !busy && !t.frozen && !t.escalation
        if (kickable) {
          var seen = t.pendingKickSince ? new Date(t.pendingKickSince).getTime() : 0
          if (!(seen > 0)) { t.pendingKickSince = new Date(now).toISOString(); out.changed = true } // 首见只记时
          else if (now - seen >= STUCK_GRACE_MS) {
            var child = kids[0]
            if (parentKickOnDispatch(d, child)) { out.advanced++; out.changed = true; delete t.pendingKickSince } // 标记随 kick 消费
            // kick 后子卡恰好全落定：没有未来 settle 事件会再触发收口——就地补 maybeAutoCloseParent
            //（post hook 未完时它内部只挂闸门，spawn 归 poolCycle 既有段，语义零变化）。
            if (kids.every(function (k) { return core.isChildSettled(k) })) { core.maybeAutoCloseParent(d, child); out.changed = true }
          }
        } else if (t.pendingKickSince) { delete t.pendingKickSince; out.changed = true }
      } else if (t.pendingKickSince) { delete t.pendingKickSince; out.changed = true } // 已离开 pending 的残留标记一并清
      // ③ 叶卡 in-progress 无认领无活跃 run（认领不变量破损）：2min 宽限后复刻 isOrphan 回收语义。
      // 容器卡不判（父卡 in-progress 无认领=parentKick 正常形态）；escalation/frozen 卡有人裁决通道，不动。
      if (t.status === 'in-progress' && !t.claimedBy && kids.length === 0 && !busy && !t.escalation && !t.frozen) {
        var zAt = lastInProgressAt(t)
        if (zAt > 0 && now - zAt >= STUCK_GRACE_MS) {
          var ps1 = t.status
          assertTransition(ps1, 'pending', 'reclaim')
          t.status = 'pending'; t.claimedBy = null; t.claimedAt = null
          ah(t, ps1, 'pending', 'system', '死胡同回收：in-progress 无认领无活跃 run（僵尸卡），回收重新排队')
          out.advanced++; out.changed = true
        }
      }
      // ④ verifying + post hook 卡 running 超 hardMin 且无活跃 run：只上报（收口方向需人裁决，不自动收口）
      if (t.status === 'verifying' && hookOn(t, 'post') && core.hookState(t, 'post') === 'running' && !busy) {
        var pAt = new Date(t.verifierRunAt || (t.hooks.post && t.hooks.post.runAt) || 0).getTime()
        if (pAt > 0 && now - pAt >= hardMs) {
          stuckNote(t, out, now, t.id + '「' + t.title + '」（verifying）收口 hook 卡在 running 超 ' + Math.round(hardMs / 60000) + ' 分钟且无活跃 run——需人工裁决：重跑（hooks.post.state 置回 idle）/ 跳过（置 done 放行收口）/ 放弃（终止该史诗）')
        }
      }
      // ⑤（task-mwogc5nu 僵尸 Verifying 自动恢复）verifying 无 verifierRun 且无活跃 run——两段分流：
      //   ⑤a 立即检测+自动重派：卡可派（assignMode≠manual、full 管线、maxVerifiers>0 且验证位有空）且过
      //       STUCK_GRACE_MS 宽限（与②③同款 2min 口径：吞「resolve→下一轮派发」正常瞬态——正常路径
      //       15s 内就会派上 Verifier，2min 还空着才是僵尸；不等 2h 阈值，实证 task-mwnoabjg-5 僵尸 7h）
      //       → 置主派发路径同款 spawn-pending 占位（pickDispatch 见占位即跳过，防并发双派；spawn 中途
      //       崩溃归既有 2min 占位回收，下轮重判）+ 收集进 out.reverify，由 stuckSweep 锁外真 spawn。
      //       ④辖区（post hook 卡 running=收口卡死需人裁决）不抢，归④上报。
      //   ⑤b 超时上报（既有行为，阈值 24h→2h）：不可自动恢复形态（manual 指派/非 full 管线/maxVerifiers=0/
      //       验证位全忙）——自动重派会与人意图或并发上限打架，归人工裁决。
      //       frozen/escalation 卡有各自的人裁决通道，不重复报；verifierRun='spawn-pending' 归占位回收（2min）。
      if (t.status === 'verifying' && !t.verifierRun && !busy && !t.frozen && !t.escalation) {
        var vAt = new Date(t.resolvedAt || 0).getTime()
        if (vAt > 0 && now - vAt >= STUCK_GRACE_MS
          && t.assignMode !== 'manual' && (!t.pipeline || t.pipeline === 'full')
          && maxV > 0 && activeV < maxV
          && !(hookOn(t, 'post') && core.hookState(t, 'post') === 'running')) {
          t.verifierRun = 'spawn-pending' // 复用主派发路径的幂等占位（成功换真实 run id，失败由重派臂转 blocked）
          t.verifierRunAt = new Date(now).toISOString()
          ah(t, 'verifying', 'verifying', 'system', '死胡同⑤僵尸验收立即检测：verifying 无 Verifier run 且无活跃 run，自动重派 Verifier')
          out.reverify.push(t)
          out.advanced++; out.changed = true
        } else if (vAt > 0 && now - vAt >= STUCK_VERIFY_MS) {
          stuckNote(t, out, now, t.id + '「' + t.title + '」（verifying）超 2h 无 Verifier run——需人工处理：验收（board_verdict）或排查派发阻塞（手动指派/管线档/并发上限）')
        }
      }
    } catch (e) { console.error('[task-board] 死胡同判定失败 (task ' + (t && t.id) + '):', String(e)) }
  })
  return out
}

export function createDispatch(ctx, state, deps) {
    // 宿主 fs 句柄与「会话工作区解析根」随预研注入瘦身退役（task-muvjs392）：派发侧不再读盘——
    // 清单只给「路径:L行号 — 一句用途」，文件内容由 Worker 自己用 read 工具按行号范围自取。
    var rt = deps.rt, mutateLocked = deps.mutateLocked, kickCycle = deps.kickCycle
    var rootForSession = deps.rootForSession, withTimeout = deps.withTimeout, runsFor = deps.runsFor, feedbackOn = deps.feedbackOn
    // 挂死检测实例（拆分第 1 刀 task-mvt8c1yx）：常量/帧活性/零产出清扫已拆至 lib/hung.mjs（叶子模块）。
    // logSizeOf 仍在 createDispatch 内；settleRun 已拆至 settle.mjs，此处以懒闭包重指 settle 实例；
    // createHung 本身不立即调用 settleRun，下方 health 初始化后即完成 settle 实例接线。
    var hung = createHung({ state: state, mutateLocked: mutateLocked, runsFor: runsFor, logSizeOf: logSizeOf, settleRun: function () { return settle.settleRun.apply(null, arguments) } })
    // 会话日志根（可选注入）：usage 增量结算（卡3）必须「真读真日志」才测得出重复计账——
    // 生产不注入（usage.mjs 回退 os.homedir()），单测注入临时目录（否则只能开子进程改 HOME，
    // 而同进程改 os.homedir 会污染整个测试进程）。老宿主/老测试桩无此依赖 → undefined，行为不变。
    var sessionsRoot = (typeof deps.sessionsRoot === 'string' && deps.sessionsRoot) ? deps.sessionsRoot : undefined
    // 史诗拆分总开关读取器（epicSplit，缺省 true）：与 feedbackOn 同源（session 缓存，rt() 同步）——
    // Team 提示词组装是同步函数，只能读缓存，不能读盘。
    var epicSplitOn = deps.epicSplitOn
    var pushSysNote = deps.pushSysNote, maybeNotify = deps.maybeNotify, notifyTaskDone = deps.notifyTaskDone
    var notifyLateReject = (typeof deps.notifyLateReject === 'function') ? deps.notifyLateReject : null // 迟到驳回 err 级通知（未接线 → 静默跳过）
    var notifyLateApprove = (typeof deps.notifyLateApprove === 'function') ? deps.notifyLateApprove : null // 迟到复核 notice 级通知（三连根修②，未接线 → 静默跳过）
    // 派发即回执：spawn 成功后入 45s 聚合队列的「🚀 已派发」区（老 host 未注入 → 静默跳过）
    var notifyDispatched = deps.notifyDispatched
    // 拆解官回执（task-mvrqiu6x）：拆解官落定 split/keep → 「🧩 已拆解」聚合分区（老 host 未注入 → 静默跳过）
    var notifyDecomposed = deps.notifyDecomposed
    // 共享状态别名（本体由 index.mjs apply 统一构建并逐模块注入）
    var dispatchedEver = state.dispatchedEver
    var badModels = state.badModels
    // 冷却表/健康表/熔断连击表（modelCooldown/modelHealth/modelFailStreak 惰性初始化，原「缺字段就地补」
    // 同款）已拆至 lib/model-health.mjs（拆分第 2 刀 task-mvt8c1yx-2 + 第 3 刀 task-mvt8c1yx-3）：工厂内
    // 就地补缺字段（state 共享同一引用，语义逐字不变），见下方 health 实例。
    // 探测态（probeInFlight/probeAbort/probeNextAt/probeDisposed）已随第 4 刀（task-mvt8c1yx-4）迁入
    // lib/model-health.mjs 工厂内部——卸载入口收敛为 health.disposeProbe()（下方卸载 effect 回调只调它）。
    // 健康域实例（拆分第 2 刀 task-mvt8c1yx-2 + 第 3 刀 task-mvt8c1yx-3 + 第 4 刀 task-mvt8c1yx-4）：健康表/
    // 冷却登记/冷却期判定/模型目录/备用链健康判定/熔断连击/主动探测（probeOnce/probeModel/probeConfiguredModels/
    // maybeProbeModels/disposeProbe）函数集已拆至 lib/model-health.mjs（state 共享同一引用——
    // modelHealth/modelCooldown/badModels/modelFailStreak 语义逐字不变；各表惰性初始化在工厂内就地补）。
    // 卸载闸随第 4 刀收敛进工厂（probeDisposed 成为其内部状态，disposeProbe() 为唯一卸载入口）——本侧不再
    // 注入 disposed 读取器；ctx/pushSysNote 随第 3 刀注入（modelDirectory 的 llm 目录获取 / feedModelFailure
    // 的系统通知 / 探测域的 llm.stream 直调与 timer）。
    var health = createModelHealth({ state: state, mutateLocked: mutateLocked, ctx: ctx, pushSysNote: pushSysNote })
    // 整列别名（拆分第 2/3/4 刀）：既有调用点文本不动（降低 diff 风险），函数集统一来自 health 工厂实例。
    // markModelCircuit/isModelKillFailure/feedModelFailure 随第 6 刀由 settle.mjs 经 opts.health 实例解构
    // （角色结算搬移，本文件仅 spawnOneShot 的 sniffModelCooldown 回退臂仍消费）；sniffModelCooldown 保留。
    const { healthBucket, healthEntry, syncModelHealth, cooldownLive, sniffModelCooldown, modelDirectory, outOfDir, traceStaleModel, healthyModel, pickHealthyFallback, probeConfiguredModels, maybeProbeModels, disposeProbe } = health
    // 结算主干实例（拆分第 5 刀；拆分第 6 刀 task-mvt8c1yx-6）：四个角色结算已搬入 settle.mjs
    // （settleRun 分路模块内直调，roles 懒注入撤掉），工厂入参补通知类 deps（未接线 → 静默跳过的
    // 守卫写法随行）——spawnOneShot 的 activation 拆除臂两调用点改重指 settle.settleWorker（下方）。
    var settle = createSettle({
      state: state, ctx: ctx, runsFor: runsFor, mutateLocked: mutateLocked,
      rootForSession: rootForSession, health: health, rt: rt, sessionsRoot: sessionsRoot,
      closeRunHistory: closeRunHistory, resumeTarget: resumeTarget,
      poolHealthFor: poolHealthFor, withTimeout: withTimeout, armTimeouts: armTimeouts, logSizeOf: logSizeOf,
      pushSysNote: pushSysNote, maybeNotify: maybeNotify, notifyTaskDone: notifyTaskDone,
      notifyLateReject: notifyLateReject, notifyLateApprove: notifyLateApprove,
      notifyDecomposed: notifyDecomposed, kickCycle: kickCycle
    })
    // 主动探测域（拆分第 4 刀 task-mvt8c1yx-4 全量迁入 lib/model-health.mjs）：PROBE_MAX_TOKENS/
    // PROBE_MAX_TOKENS_RETRY/PROBE_ATTEMPT_TIMEOUT_MS/QUOTA_SIGNAL_RE/CREDENTIAL_SIGNAL_RE 常量与
    // task-mvrfp1rj/task-mvrqdw4k/task-mvsv8zym 校准注释、isEmptyResponse/classifyEmptyResponse 分治
    // 纯函数、probeOnce/probeModel/probeConfiguredModels/maybeProbeModels 探测编排、探测态
    // （probeInFlight/probeAbort/probeNextAt/probeDisposed）与统一卸载入口 disposeProbe 均已随迁
    // （cfg 由 core 直接 import、ctx 经工厂注入）——本文件保留两个接线点：poolCycle 的 maybeProbeModels
    // 间隔闸调用（下方）与插件卸载 effect 的 disposeProbe 回调（文件尾）。
    // 「上下文注入」区块通道的按子代理会话缓存表 + 首轮竞速认领队列随该通道一起退役（task-muvjs392）：
    // 瘦身清单直接进首条 prompt，不再需要注入段命中与父子归属认领（并行 spawn 认领错包的潜伏 bug 一并消灭）。
    var knownSessions = state.knownSessions
    var teamModeCache = state.teamModeCache
    // 人工/外部操作留痕缓存（task-mvnf3gly）：rt() 同步 d.opsLog 尾部 5 条，Team 注入段「最近人工/外部操作」
    // 小节读取——section text() 是同步函数不能读文件，与 teamModeCache 同源同生命周期。测试桩无此字段时就地补。
    var opsCache = state.opsCache || (state.opsCache = {})

    // ===== 运行时健康自检（task-muxhrkbg）心跳打点 =====
    // 本模块是三处心跳的唯一写入方：poolCycle 成功轮 / settleRunRecord 成功结算 / 幽灵回收 >0 / spawn 成功。
    // 读侧在 rpc get-tasks（health.computeRuntimeHealthHints 现算 hint）；纯内存不落盘。
    // state 缺字段时就地补（测试桩/老宿主兼容，与 rpc.mjs mainWindowUsageCache 同例）。
    function poolHealthFor(sid) {
      if (!state.poolHealth) state.poolHealth = {}
      var ph = state.poolHealth[sid]
      if (!ph) { ph = state.poolHealth[sid] = { bornAt: Date.now() } }
      return ph
    }

    function makeSignal() { try { return new AbortController().signal } catch (_) { return { aborted: false, addEventListener: function () {}, removeEventListener: function () {} } } }

    // ===== 状态流转（已抽取到 lib/core.mjs）=====
    // ===== 一次性派发引擎（v74 去池化重写）=====
    // 每个任务 spawn 一个独立一次性子代理：上下文由看板通过 prompt 全量注入（任务描述/指引/验收脚本/过程记录），
    // 优先选择不继承父会话历史的 provider（inheritsParentContext === false），工作结束 run.result 结算后即 dispose 销毁。
    // 无常驻池、无队列、无名册——彻底消除幽灵指派/身份错乱/spawn 死亡循环整族问题。
    // activeRuns / dispatchedEver 容器本体在 state（index.mjs 统一构建）；runsFor/isDispatched 在 session 层

    // 模型熔断：带覆盖模型的 run 若立即失败（如 UNKNOWN_MODEL——模型在当前网关没配置），记入坏名单回退父级
    // modelKey（sid|model 复合键）已拆至 lib/model-health.mjs（拆分第 2 刀 task-mvt8c1yx-2，单源导出——
    // 熔断名单与健康表熔断判定共用同一键式，上方 import 同源使用）。

    var _cachedProvider = null
    // provider 名枚举（rc.5 契约迁移，task-mwqu2mmq）：宿主 0.2.2-rc.5 移除了 subagents.list()，
    // 服务改为公开 `providers` Map + getProvider/expectProvider。双兼容：
    //   老宿主（有 list 函数）→ 逐字走旧面；rc.5 → 读 providers Map 的键（Map 形态判定防脏值）。
    // 两条都拿不到返回 null——调用方（spawnOneShot）据此落 spawn-fail 诊断，不再抛异常。
    function providerNamesOf(subagents) {
      try { if (typeof subagents.list === 'function') { var l = subagents.list(); if (Array.isArray(l)) return l.slice() } } catch (_) {}
      try { var p = subagents.providers; if (p && typeof p.keys === 'function') return Array.from(p.keys()) } catch (_) {}
      return null
    }
    function pickProvider() {
      if (_cachedProvider) return _cachedProvider
      var subagents = ctx.subagents; if (!subagents) return null
      var names = providerNamesOf(subagents); if (!names || !names.length) return null
      for (var i = 0; i < names.length; i++) { try { var p = subagents.getProvider(names[i]); if (p && p.inheritsParentContext === false) { _cachedProvider = names[i]; return _cachedProvider } } catch (_) {} }
      _cachedProvider = names[0]; return _cachedProvider
    }

    // 主窗口预研上下文（瘦身分离形态，task-muvjs392）：只组装**瘦身清单**——调研笔记全文（≤8000 字符）
    // + 文件清单（每行「路径:L行号 — 一句用途」，用途取自 contextFiles 条目的可选注释位）。
    // 文件内容本体不进 prompt、host 也不再读盘（IO 清零）：由 Worker 用 read 工具按行号范围自取——执行时
    // 盘面更新鲜，且免了大文件正文（旧形态单文件 8KB/总包 40KB 截断注入）既撑 prompt 又随快照每轮重发
    // （实证 6×48.8K 字符≈白烧 75–100K token；整包塞 prompt 同样有害，故取「分离 + 按需自取」）。
    function readContextPack(t) {
      var paths = (t && t.context && Array.isArray(t.context.files)) ? t.context.files : []
      var notes = (t && t.context && typeof t.context.notes === 'string') ? t.context.notes : ''
      if (!paths.length && !notes.trim()) return ''
      var files = []
      for (var i = 0; i < paths.length; i++) {
        // 锚点行段语法 'path:L2350-L2420' / 'path:L2350' 与可选「 — 一句用途」由 core 纯函数归一，
        // 清单里原样带上行号供 Worker 直接 read(file, offset, limit) 自取。
        var e = parseContextFileEntry(paths[i])
        if (e.path) files.push(e)
      }
      return buildContextPackSection(files, notes.slice(0, 8000))
    }

    // 历史会话留档：t.runs = [{ role, id, at, model, outcome, endedAt, continuable?, resume?, noResume? }]，上限 20 条
    // 目的：任务流转到 resolved/archived 后，详情页仍能选择跳转到任一历史阶段的会话
    // （Worker 首次/重试、Verifier 各次），而不是只剩最后一次 run id。
    // 卡2 追加三个标记位（都是**续跑判定的唯一依据**，不再另建内存表——重启后从卡上原样恢复）：
    //   continuable：该 run 是持久子会话，超时/失败后可被 sendMessage 冷复活（一次性 run 无此标记 → 不可续跑）；
    //   resume：本条本身就是一次续跑记录（详情页可区分「首派 / 续跑」）；
    //   noResume：该子会话不可信（interrupt 失败/无 root 可授权）→ 重派直接 fresh spawn，不做空唤醒。
    //   usage / usageSeq / usageRecorded：usage 落账（卡3 seq 水位线增量）与「已落账」幂等旗
    //   （task-muwkhqf8：continuable 的 run 记录现在有两条结算入口——事件通道（agent/status）与
    //   上报通道（board_report 工具完成即收尾），重复关账必须不二次记账）。
    // 两函数都对「同一条 run 记录」幂等：closeRunHistory 只认 outcome==='running' 的条目——重复 settle
    // （idle 事件重入/上报与事件双通道）不覆盖结局、不刷新 endedAt（否则重入会把「已结算」伪装成本次
    // 结算的产物）。recordRunHistory 的幂等**只在续跑轮（resume）启用**：续跑轮与首轮共用同一个子会话 id，
    // 若 sendMessage 的登记被重试一次，就会出现两条同 id 且都停在 running 的记录（续跑资格与 usage 水位线
    // 双双错乱）——故「同 id 已有未落定的条目」时不再追加；而**首派/续跑回退 fresh spawn 一律追加新条目**
    // （同一 childId 的多次派发各占一条，这是 usage 水位线分段的前提，见 seekSeqOf）。
    async function recordRunHistory(sid, taskId, role, runId, model, hardMin, continuable, resume, modelSource, laneSize) {
      try {
        await mutateLocked(sid, function (d) {
          var t = d.tasks.find(function (x) { return x.id === taskId })
          if (!t) return null // 找不到任务：返回 null 不写盘
          if (!Array.isArray(t.runs)) t.runs = []
          if (resume) {
            for (var ri = t.runs.length - 1; ri >= 0; ri--) {
              var r0 = t.runs[ri]
              if (r0 && String(r0.id) === String(runId) && (!r0.outcome || r0.outcome === 'running')) return null
            }
          }
          var e = { role: role, id: runId, at: new Date().toISOString(), model: model || '', outcome: 'running', hardMin: hardMin || 120 }
          // 力度路由（task-mvnemvf5）：本次实际取模来源 card/lane/board/parent 随 run 留档，便于审计
          if (modelSource) e.modelSource = modelSource
          // 力度档位留档（task-mvneq4mw）：记分卡 bySize 聚合的数据源；hook 不传（恒父模型，不进档位统计）
          if (laneSize) e.size = laneSize
          if (continuable) e.continuable = true
          if (resume) e.resume = true
          t.runs.push(e)
          if (t.runs.length > 20) t.runs = t.runs.slice(-20)
          return { ok: true } // mutateLocked 契约：回调返回 null/undefined 则跳过写盘——必须显式返回非空值，否则 runs 永不落盘
        })
      } catch (e) { console.error('[task-board] recordRunHistory failed:', String(e)) }
    }
    async function closeRunHistory(sid, taskId, runId, outcome, flags) {
      try {
        await mutateLocked(sid, function (d) {
          var t = d.tasks.find(function (x) { return x.id === taskId })
          if (!t || !Array.isArray(t.runs)) return null // 找不到任务/无 runs：返回 null 不写盘
          for (var i = t.runs.length - 1; i >= 0; i--) {
            if (t.runs[i].id === runId) {
              if (t.runs[i].outcome === 'running') { // 幂等②：只关「还开着」的那条，重入不覆盖结局/endedAt
                t.runs[i].outcome = outcome; t.runs[i].endedAt = new Date().toISOString()
                // flags.noResume：子会话不可信（interrupt 抛错 / 拿不到可授权的活父 Agent）→
                // 这条 run 永久失去续跑资格（resumeTarget 据此回退 fresh spawn，绝不去空唤醒）。
                if (flags && flags.noResume) t.runs[i].noResume = true
              }
              break
            }
          }
          return { ok: true } // 同上：显式返回非空值触发写盘
        })
      } catch (e) { console.error('[task-board] closeRunHistory failed:', String(e)) }
    }

    // ===== 续跑资格判定（卡2）：纯读 t.runs，零 IO =====
    // 从最后一条 Worker run 倒着看，只有「该 run 是 continuable（持久子会话，可冷复活）＋ 结局是超时/失败
    // ＋ 未被标记 noResume」才够格——返回可唤醒的 childId，否则返回 ''（不够格）。
    // 一次性 run 没有 continuable 标记（没有可唤醒的会话），故天然零命中：回退开关下整条续跑路径逐字不生效。
    // 只看**最后一条 Worker run**：更早的 run 即使失败，其会话也已被后续 run 取代（续跑要接着最新断点）。
    function resumeTarget(t) {
      if (!t || !Array.isArray(t.runs)) return ''
      for (var i = t.runs.length - 1; i >= 0; i--) {
        var r = t.runs[i]
        if (!r || r.role !== 'worker') continue
        if (r.continuable !== true || r.noResume === true) return ''
        if (r.outcome !== 'timeout/error' && r.outcome !== 'incomplete') return ''
        return String(r.id || '')
      }
      return ''
    }
    // 「第 N 次尝试」的 N：该任务已有的 Worker run 条数 + 本次。t.runs 被 20 条上限裁剪或老卡没有 runs[]
    // 时退化用 retryCount + 1（口径略粗但方向一致）。只用于续跑文案，不参与任何状态机判断。
    function workerAttemptNo(t) {
      var n = 0
      if (t && Array.isArray(t.runs)) for (var i = 0; i < t.runs.length; i++) { if (t.runs[i] && t.runs[i].role === 'worker') n++ }
      if (!n) n = (t && t.retryCount) || 0
      return n + 1
    }
    // 续跑目标的原模型（task-mvowb2hc 洞②）：runs 留档最新 worker 行的 model——续跑健康闸的输入 +
    // 续跑 rec 的归因补齐源（原形：续跑 rec.model 恒空，秒拆/冷却失败无法归因到模型）。只在
    // resumeTarget 命中（childId 非空）后调用：最新 worker 行就是续跑目标行（同一会话同一模型）。
    function resumeModelOf(t) {
      if (!t || !Array.isArray(t.runs)) return ''
      for (var i = t.runs.length - 1; i >= 0; i--) {
        var r = t.runs[i]
        if (!r || r.role !== 'worker') continue
        return String(r.model || '')
      }
      return ''
    }
    // continuable 子会话日志的当前字节数（续跑基线）：续跑轮结算时只读这之后的字节，从而只认
    // 「本轮新写的助手文本」。护栏理由：子会话是同一个会话，上一轮（被中断那次）的助手文本仍在日志里——
    // 若续跑轮一个字都没产出，绝不能把上一轮的残留文本当成「本轮交付物」推进 verifying（那是假完成）。
    // 读不到日志返回 0 → 退化为「按整段日志读」（与卡1 同口径），不因日志缺失改变结算语义。
    function logSizeOf(childId) {
      try { var log = findRunLog(childId, sessionsRoot); if (!log) return 0; return statSync(log).size || 0 } catch (_) { return 0 }
    }

    // ===== spawn 落闸锁内重验（task-mv6c7cdm：terminate→重派双 run 竞态根治，实证 n-mv65bhk0mg5w）=====
    // 竞态原形：claim 占位在锁内、spawn 执行在锁外，中间隔着 sendMessage 冷复活 / startContinuable 的
    // 慢 await——terminate 落进这个窗口时在活跃表里找不到在途 spawn（rec 尚未注册），interrupt 打不到
    // 它；卡面已被翻回 pending，spawn 返回后照旧落闸 → 同卡同秒双 run（旧子复活 + 新子 fresh spawn
    // 各自烧上下文后报丢）。红线：落闸必须以**锁内新鲜快照**重验本轮 claim 仍有效（与 claim CAS 同
    // 一把锁、同一份文档），不能只信锁外快照：
    //   · worker 一律验：卡仍 in-progress 且认领位仍是本轮占位 'spawn-pending'（terminate 会清占位并
    //     翻 pending，两个条件任一失守都说明本轮 claim 已作废）；
    //   · 依赖补验（task-mv9yupm4，dependsOn 后补不阻断根修）：publish→claim→spawn 在途窗口内
    //     update-task 后补的 dependsOn 必须一并重验——与 status/claimedBy 读同一份锁内快照；依赖刚被
    //     补上且未满足（depsSatisfied=false）即否决本轮 spawn（publish 时空依赖抢出的在途 spawn 不
    //     再漏网；正常路径 pickDispatch 的 depsSatisfied 门控只闸「挑候选」一刻，闸不到在途窗口）；
    //   · 续跑追加验：锁内重算的 resumeTarget 仍指向同一个 childId（terminate 命中活跃 rec 时会把
    //     留档关成 'terminated'，续跑资格随之失效——锁内重算天然覆盖这条）。
    // 用法契约：spawn 返回后**零 await 先登记 rec**（保住事件可见性既有纪律），再过本闸门；
    // 闸门否决时由调用方逆向摘干净（settled 旗 + 摘 rec + 停子会话）。这样 terminate 只剩两类落点：
    // 落在 spawn 在途期（当时无 rec，闸门读锁内快照发现卡面已翻走 → 否决）/ 落在登记之后（命中
    // 活跃 rec，走 terminate 自己的正常 interrupt+关账路径）——不再存在「在途 spawn 看不见」的
    // 第三类窗口。纯验证：回调恒返回 null → 不写盘不 kick（mutateLocked 契约）；
    // 闸门自身异常按弃权处理（宁停勿双——占位遗留由 2min 占位超时回收兜底，下轮重派）。
    async function spawnGateOk(sid, taskId, resumeId) {
      var ok = false
      try {
        await mutateLocked(sid, function (d) {
          var t = d.tasks.find(function (x) { return x.id === taskId })
          ok = !!(t && t.status === 'in-progress' && t.claimedBy === 'spawn-pending' && depsSatisfied(d, t) && (!resumeId || resumeTarget(t) === resumeId))
          return null
        }, true)
      } catch (e) { console.error('[task-board] spawn 闸门重验异常（按弃权处理，宁停勿双）task ' + taskId + ':', String(e)); ok = false }
      return ok
    }

    // ===== 依赖否决的占位回退（task-mv9yupm4：dependsOn 后补撞在途 spawn 的收口半步）=====
    // 闸门因「锁内快照 depsSatisfied=false」否决时，卡面仍停在 in-progress + spawn-pending
    // （update-task 写依赖不动状态机）——不像 terminate 竞态那样有翻卡方顺手清占位，不回退就
    // 只能干等 2min 占位超时回收。条件化回退：仅当卡面仍停在本轮占位且依赖仍未满足时才翻回
    // pending（terminate 竞态已翻走 / 非依赖原因的否决 / 依赖恰在闸门后落定——一律不动，零改动
    // 不写盘，与占位 swap 同纪律）。skipKick：依赖未满足时本也派不出（pickDispatch 的
    // depsSatisfied 门控），依赖落定那笔写（resolve/archive 走 mutateLocked 默认 kick）自己 kick。
    async function revertDepsVeto(sid, taskId) {
      try {
        await mutateLocked(sid, function (d) {
          var t2 = d.tasks.find(function (x) { return x.id === taskId })
          if (!t2) return null
          if (t2.status !== 'in-progress' || t2.claimedBy !== 'spawn-pending') return null
          if (depsSatisfied(d, t2)) return null
          t2.status = 'pending'; t2.claimedBy = null; t2.claimedAt = null
          ah(t2, 'in-progress', 'pending', 'system', 'spawn 落闸重验：dependsOn 后补且未满足，本轮派发弃权回待办，依赖落定后自动重派')
          return { ok: true }
        }, true)
      } catch (_) {}
    }

    // ===== 新旧宿主 spawn 双兼容（DSH v0.2.1 宿主 API 重构实证 2026-10-24）=====
    // v0.2.1 把 subagents.start(provider,req) 与 subagents.startContinuable(spec) 统一替换为
    // subagents.startActivation(spec)：
    //   spec = { provider, label, childId?, request: Omit<SubagentStartRequest,'label'|'signal'>, signal,
    //            delivery: 'parent'|'caller' } → 返回 SubagentActivation { childId, messageId?, result, dispose() }
    // delivery 语义：'parent'=子会话结算时向父会话投递结果消息（continuable 的「完成留言」旧行为）；
    //               'caller'=只回 result promise、不惊动父会话（一次性 run 的旧行为）。
    // 能力探测一次性缓存：同一 host 生命周期内契约不变；老宿主无 startActivation → 走旧路径。
    var _hasActivationApi = null
    function hasActivationApi(subagents) {
      if (_hasActivationApi === null) _hasActivationApi = !!(subagents && typeof subagents.startActivation === 'function')
      return _hasActivationApi
    }
    // Activation → 旧 SubagentRun 同形适配 {id,result,dispose}：一次性路径下游消费面（settleRun/
    // armTimeouts/资源清理）零改动。
    // messageId 透传（task-mwogdzfd ③）：宿主 startActivation 的回执字段（首条 prompt 的收件箱 id）——
    // 只作投递回执读取（spawnMsgId），一次性 run 的结算/超时/清理消费面不读它，多一键零影响。
    function activationAsRun(act) {
      return { id: act.childId, messageId: act.messageId, result: act.result, dispose: function () { return act.dispose() } }
    }
    // 新契约 request 组装（Omit<label|signal>）：只带 prompt/parent/agentOptions/cwd。
    // persona/toolFilter 不在新契约面（v0.2.1 将其收进 agentPreset 体系——spawn-in-process 源码实证
    // 「The selected preset owns persona and tool composition」），新路径不携带；
    // 老路径仍挂在 req 上由旧 provider 消费，两条路径各自完整。
    function activationRequestOf(req) {
      var r = { prompt: req.prompt, parent: req.parent }
      if (req.agentOptions) r.agentOptions = req.agentOptions
      if (req.cwd) r.cwd = req.cwd
      if (req.outputSchema) r.outputSchema = req.outputSchema // outputSchema 透传（task-mvnenrwk 拆解官结构化提案）
      return r
    }
    // ===== Activation 规格双形态（rc.5 契约迁移，task-mwqu2mmq / Issue 2026-11-24 故障 B 二次根修）=====
    // v0.2.1 规格：{ provider, label, request: Omit<SubagentStartRequest,'label'|'signal'>, signal, delivery }
    //   —— 业务字段（parent/prompt/agentOptions/cwd/outputSchema）嵌在 request 里；
    // rc.5 规格：SubagentActivationSpec **extends** Omit<SubagentStartRequest,...> —— 业务字段是**扁平顶层**
    //   （宿主 startActivation 直接读 spec.parent.id；只给嵌套 request 时抛
    //    「Cannot read properties of undefined (reading 'id')」——2026-11-24 实证）。
    // 两形态并存：扁平展开 + 保留 request 键。旧宿主只读 request、新宿主只读扁平，互不干扰。
    function activationSpecOf(providerName, req, delivery) {
      var ar = activationRequestOf(req)
      var spec = Object.assign({}, ar, { provider: providerName, label: req.label, signal: req.signal, delivery: delivery })
      spec.request = ar
      return spec
    }
    // ===== 槽位值 → 取模链候选（task-mwkbnjk8）：string | {id,effort?} → {id, effort?} | null =====
    // 配置面（task-mwkbmu9k 子卡2）起 laneModels 槽/workerModel/verifierModel/fallbackModels 支持
    // {id, effort?} 复合槽位值；取模链候选统一升到该复合形态：id 供既有健康闸/熔断/冷却判定照旧消费
    // （判定点一律送 id 字符串——纯字符串槽位行为逐字不变），effort 随候选带到 agentOptions 构造点。
    // 脏形态（非字符串/数组/缺 id/空 id）→ null（与旧「非字符串=清除」口径同款防御）。
    function slotCandOf(v) {
      if (typeof v === 'string') { var s = v.trim(); return s ? { id: s } : null }
      return core.normalizeSlotObj(v) // {id, effort?} | null（归一出口只含 id/effort 两键）
    }

    // ===== spawn 失败错误详情落卡（task-mwogcv7r ①，spawnOneShot 各失败点调用）=====
    // 真实错误文本（String(e) 的 message）写进卡面 messages（kind='spawn-fail'）+ t.lastError：
    // provider/模型/权限/额度/运行时错误的原始文本不再只打印 console。spawnOneShot 的全部五个失败点
    // （无通道/无 root/无 provider/首败无可剥/剥光重试仍败）都先经此落卡再 return null——返回值形状
    // 刻意保持 null 不变（rpc.mjs decompose-task/dispatch-task 按 falsy 判败，改形状会击穿它们）。
    // 截断口径 400 字符（同 activation 拆除诊断臂；429 重置时间结构化文本常超 120）。
    // 工厂层定义：spawnOneShot（工厂层）与 poolCycleBody 内的 toSpawn 派发循环都要调它。
    async function pushSpawnFailDetail(sid, t, role, err, providerName, modelOverride) {
      var errText = String(err && err.message ? err.message : err).slice(0, 400)
      var roleName = role === 'worker' ? 'Worker' : role === 'verifier' ? 'Verifier' : role === 'hook-pre' ? '前置 hook' : role === 'hook-post' ? '收口 hook' : role === 'decomposer' ? '拆解官' : String(role)
      var text = '🚫 ' + roleName + ' spawn 失败' + (providerName ? '（provider ' + providerName + (modelOverride ? '，model ' + modelOverride : '') + '）' : '') + '：' + errText
      try {
        await mutateLocked(sid, function (d) {
          var t2 = d.tasks.find(function (x) { return x.id === t.id })
          if (!t2) return null
          if (!Array.isArray(t2.messages)) t2.messages = []
          t2.messages.push({ kind: 'spawn-fail', text: text, at: new Date().toISOString(), by: 'system' })
          t2.lastError = String(text).slice(0, 300) // 与 settle 失败臂同口径：最近失败原因落卡
          return t2
        }, true)
      } catch (e2) { console.error('[task-board] spawn 失败详情落卡异常 (task ' + t.id + '):', String(e2)) }
    }
    // ===== spawn 失败重试治理（task-mwogcv7r ②③，toSpawn 失败分支调用；主刀点）=====
    // 前置：占位已由 releaseSpawnPlaceholder 释放（worker 回 pending / verifier 清 verifierRun）。
    // 只治理 worker/verifier 两个任务角色：hook-pre/hook-post 的失败治理沿用既有状态机
    // （applyHookSettle 的 failed→epic blocked 裁决通道）+ 2min 死占位回收，spawn-fail 诊断消息照落。
    // 每次失败一笔原子写：count++ + 消息留痕 + 退避点（或 blocked 转移）。
    //   · count < SPAWN_MAX_FAILS → retryAt = now + spawnBackoffMs(count)（15s→30s→60s→120s 递增），
    //     退避窗口内 poolCycle 派发闸（见 pendings/verifs 消费段）跳过该卡 → 不再无限循环；
    //   · count ≥ SPAWN_MAX_FAILS → 转 blocked + 原因 + 三个恢复动作（重试 spawn/更换路由/转主窗口
    //     亲办）。worker 走 pending→blocked（表上既有边）；verifier 复刻 redispatchStuckVerifier
    //     两跳链 verifying→in-progress→blocked（表上既有边，零新转移语义）。
    // 状态守卫：卡面已被并发写翻走（人工领取/终止/验收）→ 本次失败不计数不治理，交翻卡那笔写主导。
    // 错误文本从 t.lastError 取（pushSpawnFailDetail 刚落）——锁内新鲜 d 上现读，不信任过期快照 sp.t。
    async function governSpawnRetry(sid, sp) {
      if (sp.role !== 'worker' && sp.role !== 'verifier') return null
      try {
        return await mutateLocked(sid, function (d) {
          var t = d.tasks.find(function (x) { return x.id === sp.t.id })
          if (!t) return null
          if (sp.role === 'worker' && t.status !== 'pending') return null
          if (sp.role === 'verifier' && t.status !== 'verifying') return null
          if (!t.spawnFails || typeof t.spawnFails !== 'object') t.spawnFails = {}
          var f = t.spawnFails[sp.role] || (t.spawnFails[sp.role] = { count: 0 })
          f.count = (f.count || 0) + 1
          f.lastAt = new Date().toISOString()
          f.lastError = String(t.lastError || 'spawn 失败').slice(0, 400)
          var errShort = String(t.lastError || 'spawn 失败').replace(/^🚫[^：]*：/, '').slice(0, 160)
          if (f.count >= SPAWN_MAX_FAILS) {
            // ③ 最大次数 → blocked：原因 + 三个显式恢复动作落卡面 messages（主窗口/详情页直接可读）。
            var why = (sp.role === 'worker' ? 'Worker' : 'Verifier') + ' spawn 连续 ' + f.count + ' 次失败（最近：' + errShort + '）——已停止自动重试，转 blocked 待人工。恢复动作：① 重试 spawn：task_update resetToPending 重置入池（修复后 spawn 成功会自动清计数）；② 更换路由：task_update model 换模型，或调整板级 laneModels/fallbackModels；③ 转主窗口亲办：task_update pipeline=direct 或 assignMode=manual'
            var psB = t.status
            if (sp.role === 'verifier') {
              // 两跳链（复刻 redispatchStuckVerifier）：verifying --verify-rejected--> in-progress --blocked--> blocked
              assertTransition(psB, 'in-progress', 'verify-rejected')
              t.status = 'in-progress'
              ah(t, psB, 'in-progress', 'system', 'Verifier spawn 连续失败，验收通道暂不可用')
              psB = t.status
              t.verifierRun = null; delete t.verifierRunAt
            }
            assertTransition(psB, 'blocked', 'blocked')
            t.status = 'blocked'
            t.lastError = String(why).slice(0, 300)
            delete f.retryAt // blocked 态无「下次重试」语义
            if (!Array.isArray(t.messages)) t.messages = []
            t.messages.push({ kind: 'spawn-blocked', text: '⛔ ' + why, at: new Date().toISOString(), by: 'system' })
            ah(t, psB, 'blocked', 'system', 'spawn 连续失败 x' + f.count + '/' + SPAWN_MAX_FAILS + '，转 blocked 待人工（原因与恢复动作见卡消息/lastError）')
            return { blocked: true, why: why }
          }
          var backoff = spawnBackoffMs(f.count)
          f.retryAt = new Date(Date.now() + backoff).toISOString()
          ah(t, t.status, t.status, 'system', 'spawn 失败 x' + f.count + '/' + SPAWN_MAX_FAILS + '（' + errShort + '），' + Math.round(backoff / 1000) + 's 后自动重试')
          return { blocked: false, retryInMs: backoff, count: f.count }
        }, true)
      } catch (e) { console.error('[task-board] spawn 失败治理异常（占位已释放，本轮放弃治理）(task ' + sp.t.id + ' ' + sp.role + '):', String(e)); return null }
    }

    // ===== 停泊子会话额度释放（task-mwogdzfd ①）：宿主 drainChildren 接线 =====
    // 宿主契约实证（dsh-subagent ActivationPool）：active child limit 的槽位在 materialize（创建/冷复活）
    // 时占用、finishDisposal 才释放。interrupt 对本地 activation 只是 cancel({keepInbox:true})——停 turn
    // 不释放槽位：被中断/被取代的 continuable 子会话保持 resident 即持续占额度（主窗口实证：8 个
    // inactive 旧子代理逐个 interrupt 后新建仍报 subagent limit reached (active child limit: 8)）。
    // 宿主服务面提供 drainChildren(parent, childIds)——释放指定 resident 直接子代（absent 目标为
    // no-op、manager-less 组合为 no-op）。本插件对「永不续跑」的停泊子会话调用它归还额度；老宿主无
    // 此方法 → 返回 false，由调用方回退 interrupt 留存（既有行为逐字不变）。
    // 成功即写 state.parkedDrained[sid] 幂等标记（续跑清场与额度回收两条路径共用同一账——
    // 清场释放过的子会话，下一轮心跳的回收扫描不再重复调宿主）。
    // rc.5 已移除 drainChildren：本进程留存的 Activation 是唯一可精确释放单个 activation 的句柄。
    // drainDescendants 是整树 teardown，绝不能在这里作为替代。注册表仅内存保存；重启后无句柄即安全跳过。
    function forgetParkedActivation(sid, cid, act) {
      var bySid = state.parkedActivations
      var map = bySid && bySid[sid]
      if (!map || (act && map[cid] !== act)) return
      delete map[cid]
      if (!Object.keys(map).length) delete bySid[sid]
    }
    function markParkedDrained(sid, cid) {
      if (!state.parkedDrained) state.parkedDrained = {}
      var dmap = state.parkedDrained[sid] || (state.parkedDrained[sid] = {})
      dmap[cid] = true
    }
    function noteColdParkedSkip(sid, ids) {
      if (!ids.length) return
      if (!state.parkedColdNoted) state.parkedColdNoted = {}
      var noted = state.parkedColdNoted[sid] || (state.parkedColdNoted[sid] = {})
      var fresh = ids.filter(function (cid) { if (noted[cid]) return false; noted[cid] = true; return true })
      // 能力边界要留痕，但冷子会话可能长期存在：每个本进程 childId 只报一次，避免 15s 心跳刷屏。
      if (fresh.length) console.error('[task-board] 停泊子会话无本进程 Activation 句柄（重启/冷子会话或续跑新纪元），安全跳过：' + fresh.join(','))
    }
    function trackParkedActivation(sid, cid, act) {
      if (!act || typeof act.dispose !== 'function' || !cid) return act
      if (!state.parkedActivations) state.parkedActivations = {}
      var map = state.parkedActivations[sid] || (state.parkedActivations[sid] = {})
      // 同一 childId 的新 activation 是新驻留纪元，不能继承上一轮已释放标记。
      if (state.parkedDrained && state.parkedDrained[sid]) delete state.parkedDrained[sid][cid]
      if (state.parkedColdNoted && state.parkedColdNoted[sid]) delete state.parkedColdNoted[sid][cid]
      var tracked = Object.assign({}, act)
      var inFlight = null
      tracked.dispose = function () {
        if (inFlight) return inFlight // hold 终止、清扫与重复调用共享同一次精确释放
        inFlight = Promise.resolve().then(function () { return act.dispose() }).then(function () {
          var current = state.parkedActivations && state.parkedActivations[sid]
          // 只清理自己这一轮；若注册表已换成新 activation，旧句柄的迟到完成不得清掉新句柄。
          if (!current || current[cid] === tracked) {
            markParkedDrained(sid, cid)
            forgetParkedActivation(sid, cid, tracked)
          }
        }, function (e) { inFlight = null; throw e }) // 失败保留注册表与重试机会，不写 parkedDrained
        return inFlight
      }
      map[cid] = tracked
      return tracked
    }
    async function drainParkedChildren(sid, parent, childIds, why) {
      var subagents = ctx.subagents
      if (!subagents || typeof subagents.drainChildren !== 'function') return false
      if (!Array.isArray(childIds) || !childIds.length) return false
      try {
        var q = subagents.drainChildren(parent, childIds)
        if (q && typeof q.then === 'function') await withTimeout(q, 8000, 'drainChildren 停泊释放')
        childIds.forEach(function (cid) {
          markParkedDrained(sid, cid)
          forgetParkedActivation(sid, cid) // 旧宿主整批释放成功后，留存句柄也不再需要
        })
        return true
      } catch (e) {
        console.error('[task-board] 停泊子会话额度释放失败（' + why + ', child ' + childIds.join(',') + '）:', String(e))
        return false
      }
    }
    // spawn 失败文本是否为宿主额度满（ACTIVATION_LIMIT_REACHED）：eager 停泊释放的触发判据。
    function isChildLimitError(e) { return /limit reached|ACTIVATION_LIMIT_REACHED/i.test(String(e && e.message ? e.message : e)) }
    // rc.5 选择性释放：只处理调用方已判定「永不续跑且无活跃 rec」的 ids。成功才记 parkedDrained；
    // 失败回滚占位并保留下轮重试；无句柄的冷子会话不写已释放账，也绝不退化成 drainDescendants 整树清理。
    async function disposeParkedActivations(sid, ids, why) {
      var map = state.parkedActivations && state.parkedActivations[sid]
      if (!state.parkedDrained) state.parkedDrained = {}
      var drained = state.parkedDrained[sid] || (state.parkedDrained[sid] = {})
      var out = { done: [], skipped: [], failed: [] }
      var seen = {}
      for (var i = 0; i < ids.length; i++) {
        var cid = String(ids[i] || '')
        if (!cid || seen[cid]) continue
        seen[cid] = true
        if (drained[cid]) continue // 与并发 sweep/hold 终止共享幂等账
        var act = map && map[cid]
        if (!act || typeof act.dispose !== 'function') { out.skipped.push(cid); continue }
        drained[cid] = true // 先占位，挡住慢 dispose 窗口内的下一轮心跳重放
        try {
          var q = act.dispose()
          if (q && typeof q.then === 'function') await withTimeout(q, 8000, 'Activation.dispose 停泊释放')
          var currentAfter = state.parkedActivations && state.parkedActivations[sid]
          if (currentAfter && currentAfter[cid] !== act) {
            delete drained[cid] // 等待期间已换成新 activation：本次旧纪元完成不得替新纪元记已释放
            continue
          }
          markParkedDrained(sid, cid) // 原始句柄也走同一成功记账；tracked 句柄内部已成功记账时此处幂等
          forgetParkedActivation(sid, cid, act)
          out.done.push(cid)
        } catch (e) {
          delete drained[cid] // 失败保留重试；tracked.dispose 自身也保留注册表
          out.failed.push(cid)
          console.error('[task-board] 停泊子会话 Activation.dispose 失败（' + why + ', child ' + cid + '）:', String(e))
        }
      }
      return out
    }
    // ===== 停泊子会话额度回收（task-mwogdzfd ①主刀）：扫描「永不续跑」的 continuable 子会话并释放 =====
    // 每轮 poolCycle 心跳扫一遍卡面 runs 留档（纯读 snap 零锁零 IO；无候选即静默返回），对判定为
    // 「永不续跑」的 continuable childId 走 drainParkedChildren（旧宿主）或 disposeParkedActivations（rc.5）释放。
    // 判定口径（与 resumeTarget 同源取反，绝不误伤可续跑目标）：
    //   · 未落定卡上 resumeTarget(t) 命中的 childId —— 续跑目标（interrupt 留存的本意），保留；
    //     已落定卡（resolved/cancelled/archived）的 protect 一律失效——落定即永不续跑，续跑形态留档
    //     照释（驳回修复：protect 分支曾先于 settled 判定执行，落定卡的停泊残影被永久跳过释放——
    //     可达链：worker 硬超时/失败留档 outcome='timeout/error'（continuable 保持）→ 卡落定 → 残影
    //     占额度到永远，正是本卡要治的「inactive 残影占满 active child limit」形态之一）；
    //   · 活跃 rec 在跑的子会话（runs 表 live 集合，含 rec.id/rec.childId 两键）—— 在途执行，保留；
    //   · 未落定卡上 outcome 仍 'running' 的留档 —— 在途/野跑形态归 sweepWildRuns/sweepZombieRuns
    //     看门狗，本清扫不抢（它们落定成续跑形态/终局后下一轮自然重判）；
    //   · 其余 continuable 留档（任务已落定 resolved/cancelled/archived / run 标 noResume 永久失格 /
    //     被更新的 worker run 取代（resumeTarget 只看最后一条）/ 终局结局 completed/terminated/
    //     stale-closed 等非续跑形态）—— 永不续跑 → 释放额度（正是主窗口实证的「inactive 旧子代理
    //     占满额度」淤积形态）。
    // 幂等：state.parkedDrained[sid] 内存表标记已释放的 childId（宿主对 absent 目标本就是 no-op，
    // 表只为免重复调用）；纯内存零落盘，重启后重判无害。返回本轮释放的 childId 条数。
    async function sweepParkedQuota(sid, snap, runs) {
      var subagents = ctx.subagents
      var canDrain = !!(subagents && typeof subagents.drainChildren === 'function')
      var activations = state.parkedActivations && state.parkedActivations[sid]
      if (!canDrain && !activations) return 0 // 老宿主且无本进程句柄：维持安全跳过
      if (!snap || snap.__noPersist || !Array.isArray(snap.tasks)) return 0
      var parent = rootForSession(sid)
      if (canDrain && !parent) return 0 // 旧 drainChildren 仍需活父授权；Activation.dispose 自身不需要 parent
      if (!state.parkedDrained) state.parkedDrained = {}
      var drained = state.parkedDrained[sid] || (state.parkedDrained[sid] = {})
      var live = {}
      Object.keys(runs).forEach(function (k) {
        var rc = runs[k]; if (!rc) return
        if (rc.id) live[String(rc.id)] = true
        if (rc.childId) live[String(rc.childId)] = true
      })
      var ids = []
      snap.tasks.forEach(function (t) {
        if (!t || !Array.isArray(t.runs)) return
        var settled = t.status === 'resolved' || t.status === 'cancelled' || t.status === 'archived'
        var protect = String(resumeTarget(t) || '')
        t.runs.forEach(function (r) {
          if (!r || r.continuable !== true) return
          var cid = String(r.id || '')
          if (!cid || live[cid] || drained[cid]) return
          if (!settled && cid === protect) return           // 未落定卡的续跑目标：保留；落定卡 protect 失效（落定即永不续跑，见头注释驳回修复）
          if (!settled && r.outcome === 'running') return   // 在途/野跑形态：归看门狗，不抢
          ids.push(cid)
        })
      })
      if (!ids.length) return 0
      if (canDrain) {
        ids.forEach(function (cid) { drained[cid] = true }) // 先占位：防与下一轮心跳的慢 drain 窗口重叠重放
        var ok = await drainParkedChildren(sid, parent, ids, '停泊子会话额度回收')
        if (!ok) ids.forEach(function (cid) { delete drained[cid] }) // 释放失败回滚标记：下轮照常重试
        console.error('[task-board] 停泊子会话额度回收（task-mwogdzfd）：释放 ' + ids.length + ' 个永不续跑的子会话（' + (ok ? 'drainChildren 成功' : 'drain 失败，降级见上条') + '）—— ' + ids.join(','))
        return ids.length
      }
      var released = await disposeParkedActivations(sid, ids, '停泊子会话额度回收')
      if (released.done.length) console.error('[task-board] 停泊子会话额度回收（task-mx0divu4）：Activation.dispose 精确释放 ' + released.done.length + ' 个—— ' + released.done.join(','))
      noteColdParkedSkip(sid, released.skipped)
      return released.done.length
    }

    async function spawnOneShot(sid, t, role) {
      // 早闸失败也走错误详情落卡①（task-mwogcv7r）：这三类是 spawn 失败的常见风暴根因（老宿主缺通道/
      // 死会话无 root/无 provider），只打 console 同样不可诊断。console 原文逐字保留（源码级断言锁定）。
      var subagents = ctx.subagents; if (!subagents) { await pushSpawnFailDetail(sid, t, role, '宿主未提供 subagents 通道（老宿主/能力缺失）', '', ''); return null }
      // 兜底保留（真异常时有用）：poolCycle 入口已有 root 存活早闸门，正常派发路径不会到达这里；
      // 只有闸门外的直接调用（如 dispatch-task RPC 指定了无 root 的 sid）才会触发此报错。
      var parent = rootForSession(sid); if (!parent) { await pushSpawnFailDetail(sid, t, role, '会话无存活 root agent（spawn 通道无父会话）', '', ''); console.error('[task-board] no root agent for session ' + sid + ', skip spawn'); return null }
      var providerName = pickProvider(); if (!providerName) { await pushSpawnFailDetail(sid, t, role, '无可用 subagent provider（subagents.list 为空）', '', ''); console.error('[task-board] no subagent provider'); return null }
      // ===== 力度路由四级取模链（task-mvnemvf5 地基）：card → lane → board → parent =====
      // 优先级：t.model（卡级特例，最高）→ t.size 查 cfg(dsnap).laneModels[size][roleKey]（非空才用）→
      //   dsnap.workerModel/verifierModel（板级，现状兜底）→ 父模型（modelOverride='' = 不挂 agentOptions，现状）。
      // 每个候选照常过 badModels 熔断：命中即跳过该候选降下一跳（原「熔断即回父模型」改为「熔断即降一级」）。
      // modelSource 记实际命中跳（card/lane/board/parent），随 run 留档落卡便于审计。
      // hook run（hook-pre/hook-post）不进链：维持现状恒用父模型（板级 worker/verifier 模型对 hook 无语义）。
      // ===== 候选思考等级（task-mwkbnjk8）：四级链候选升级 {id, effort?} 复合（slotCandOf）=====
      // 命中候选带 effort 时 agentOptions 补 reasoningEffort（宿主 AgentOptions 契约字段，camelCase）；
      // 不带时 agentOptions 与现状逐字一致（零回归，模型默认档）。健康闸/熔断/冷却照旧按 id 判（判定点
      // 送 id 字符串，语义与纯字符串槽位同款）；modelOverride 恒为纯 id 字符串——rec.model 留档/冷却嗅探/
      // 降档留痕/熔断键全链零迁移，effort 走并行的 modelEffort 变量（切备用/降档命中即换成新候选的档）。
      var modelOverride = ''
      var modelEffort = ''
      var modelSource = 'parent'
      // 力度档位留档（task-mvneq4mw）：worker/verifier 归一到三档（缺省/脏值=标档语义），
      // 随 rec 与 run 留档（recordRunHistory），记分卡 bySize 聚合按它归桶；hook 不进链不留档。
      var laneSize = ''
      var dsnap = await rt(sid)
      if (role === 'worker' || role === 'verifier') {
        var roleKey = role === 'verifier' ? 'verifier' : 'worker'
        // 目录失效闸数据源（task-mvd3li6）：取一次当前模型目录（llm.listProviders+listModels，与 rpc enumModels
        // 同源）；null=目录不可得（llm 缺失老宿主/枚举异常/空目录）→ 目录闸整体跳过不误伤（保守语义③，
        // 既有熔断/冷却/连败软闸照常生效，行为不因宿主能力缺失而变）。
        var dir = await modelDirectory()
        var cands = []
        var tm = typeof t.model === 'string' ? t.model.trim() : ''
        if (tm) cands.push([{ id: tm }, 'card']) // 卡级特例=纯字符串（配置面无卡级 effort 字段）
        var sz = typeof t.size === 'string' ? t.size : ''
        laneSize = core.TASK_SIZES.indexOf(sz) >= 0 ? sz : 'standard'
        var laneCfg = cfg(dsnap).laneModels
        if (sz && laneCfg[sz]) {
          // 档位槽=有序数组（task-mvnxckhq 同档优先序，第一位=首选）：槽内按序取第一个**健康**模型
          // （healthyModel 四闸：不过 badModels 熔断、不在 modelCooldown 冷却期、目录可得时不在目录外
          // 【目录失效闸 task-mvd3li6】、近期连败未达软闸线【连败软闸 task-mvd3li6】；偏好序非故障序——
          // 首选病即次选赢，不降级不绕链）。槽内全病 → 以首项为代表照常入链，由既有熔断/冷却分支
          // 照旧消费 fallbackModels → 降档 → parent（既有链逐字不动）；空数组槽位=不命中，降下一级。
          // 复合候选（task-mwkbnjk8）：健康判定按 id（slotCandOf 提取），effort 随候选入链。
          var lvList = Array.isArray(laneCfg[sz][roleKey]) ? laneCfg[sz][roleKey] : []
          var lv = null
          for (var li = 0; li < lvList.length; li++) {
            var lc = slotCandOf(lvList[li])
            if (lc && healthyModel(sid, lc.id, dir)) { lv = lc; break }
          }
          if (!lv && lvList.length) lv = slotCandOf(lvList[0]) // 槽内全病：首项代表入链（既有熔断/冷却分支照旧兜底）
          if (lv) cands.push([lv, 'lane'])
        }
        // 板级单模型槽（task-mwkbnjk8）：复合形态 {id,effort?} 照常入链（原形 typeof string 判丢弃对象形态）；
        // 纯字符串 trim 语义逐字不变，脏形态（数字/布尔/无效对象）=清除同旧。
        var bm = role === 'verifier' ? dsnap.verifierModel : dsnap.workerModel
        var bc = slotCandOf(bm)
        if (bc) cands.push([bc, 'board'])
        // ===== 备用模型链（task-mvnqxlpn）：板级 fallbackModels 有序链 =====
        // 取模候选被判「熔断中/冷却中」时的跳过顺序：先按链找首个健康模型（同档替代、跨供应商，
        // 保住能力水位）→ 链尽才走原降级路径（熔断=降下一跳 / 冷却=C5 降档链）→ 最后 parent 兜底。
        // 缺省 []：两个判定点均不触发（零回归——无配置时行为与现状逐字一致）。
        // 留痕：命中即 run.modelSource='fallback' + 卡 messages 记「原模型 X 冷却/熔断，切备用 Y」。
        // 复合形态（task-mwkbnjk8）：备用链项 string | {id,effort?}——判定按 id 送入既有
        // pickHealthyFallback（纯 id 数组，返回值与字符串链时代同形）；命中 id 映射回首项 effort
        // （同 id 健康判定同键，首个健康即首个同 id 项——归因不漂）。纯字符串链 fbIds 原样、effort 全空。
        var fbList = cfg(dsnap).fallbackModels
        var fbIds = []
        var fbEffOf = {}
        for (var fbi = 0; fbi < fbList.length; fbi++) {
          var fbc = slotCandOf(fbList[fbi])
          if (!fbc) continue
          fbIds.push(fbc.id)
          if (!(fbc.id in fbEffOf)) fbEffOf[fbc.id] = fbc.effort || ''
        }
        for (var mi = 0; mi < cands.length; mi++) {
          // ===== 目录失效闸（task-mvd3li6）：候选不在当前模型目录（已从宿主配置删除/改名）→ 跳过该候选 =====
          // 覆盖卡级特例/档位/板级全路径——卡级特例只豁免健康闸（连败软闸/熔断/冷却），**不豁免存在闸**
          // （原形：本体板已删除的失效模型钉在卡级特例上还在被派）。目录不可得（dir=null）→ 整体跳过不误伤。
          if (outOfDir(cands[mi][0].id, dir)) { await traceStaleModel(sid, t.id, cands[mi][0].id); continue }
          if (badModels[modelKey(sid, cands[mi][0].id)]) {
            // 熔断候选：先扫备用链找首个健康者（链本身逐项过健康检查），命中即切备用（不再降下一跳）
            var fbHit = await pickHealthyFallback(sid, fbIds, dir, t.id)
            if (fbHit) {
              console.error('[task-board] model ' + cands[mi][0].id + ' (' + cands[mi][1] + ' 级) circuited, switch to fallback ' + fbHit)
              try {
                await mutateLocked(sid, function (d) {
                  var t2 = d.tasks.find(function (x) { return x.id === t.id })
                  if (!t2) return null
                  if (!Array.isArray(t2.messages)) t2.messages = []
                  t2.messages.push({ kind: 'fallback', text: '🔀 原模型 ' + cands[mi][0].id + ' 熔断中，切备用 ' + fbHit, at: new Date().toISOString(), by: 'system' })
                  return { ok: true }
                }, true) // skipKick：只是留痕，不踢 poolCycle
              } catch (_) {}
              modelOverride = fbHit; modelEffort = fbEffOf[fbHit] || ''; modelSource = 'fallback'; break
            }
            console.error('[task-board] model ' + cands[mi][0].id + ' (' + cands[mi][1] + ' 级) circuited, trying next level'); continue
          }
          modelOverride = cands[mi][0].id; modelEffort = cands[mi][0].effort || ''; modelSource = cands[mi][1]; break
        }
        // ===== 额度冷却降档（task-mvneq4kk）：解析出的候选在冷却期 → 沿 heavy→standard→light 降档再试 =====
        // 降档候选同样过熔断+冷却双闸（冷却项顺带惰性清除过期）；到底（light 也不可用）→ 父模型兜底
        // （不挂 agentOptions；刻意不再回试板级 workerModel——它与原档同属高位额度面，且四级链常态本就
        // 由它兜底过一遍）。当前档取 t.size（缺省=标档语义 standard）；严格只降不升。
        // 实际降档留痕：run 落档 modelSource='cooldown-downgrade' + 卡 messages 记
        // 「原档模型 X 冷却中（至 HH:mm），本 run 降档为 Y」。modelOverride=''（parent 命中）无模型可归因，不参与。
        // task-mvnqxlpn 起冷却候选先扫备用链（同档替代保住水位），链尽才进本降档链。
        // fallback 命中的模型已过健康双闸（必不在冷却期），下方的冷却检查对它恒不触发。
        if (modelOverride) {
          var cdUntil = cooldownLive(modelOverride)
          if (cdUntil) {
            var cdFrom = modelOverride
            // 冷却候选：同样先扫备用链找首个健康者，链尽才走 C5 降档链
            var fbCd = await pickHealthyFallback(sid, fbIds, dir, t.id)
            if (fbCd) {
              modelOverride = fbCd
              modelEffort = fbEffOf[fbCd] || ''
              modelSource = 'fallback'
              console.error('[task-board] 模型 ' + cdFrom + ' 冷却中（至 ' + hhmmOf(cdUntil) + '），切备用 ' + fbCd)
              try {
                await mutateLocked(sid, function (d) {
                  var t2 = d.tasks.find(function (x) { return x.id === t.id })
                  if (!t2) return null
                  if (!Array.isArray(t2.messages)) t2.messages = []
                  t2.messages.push({ kind: 'fallback', text: '🔀 原模型 ' + cdFrom + ' 冷却中（至 ' + hhmmOf(cdUntil) + '），切备用 ' + fbCd, at: new Date().toISOString(), by: 'system' })
                  return { ok: true }
                }, true) // skipKick：只是留痕，不踢 poolCycle
              } catch (_) {}
            } else {
            var laneOrder = ['heavy', 'standard', 'light']
            var curLane = laneOrder.indexOf(sz) >= 0 ? sz : 'standard'
            var cdPicked = ''
            var cdEffort = ''
            for (var di = laneOrder.indexOf(curLane) + 1; di < laneOrder.length; di++) {
              var dl = laneCfg[laneOrder[di]]
              // 降档目标槽同为有序数组（task-mvnxckhq）：槽内按序取首个健康候选；空槽/槽内全病 → 继续降下一档
              // 复合候选（task-mwkbnjk8）：判定按 id（slotCandOf 提取），命中项的 effort 随降档带走。
              var dmList = dl && Array.isArray(dl[roleKey]) ? dl[roleKey] : []
              for (var dmi = 0; dmi < dmList.length; dmi++) {
                var dmc = slotCandOf(dmList[dmi])
                if (!dmc) continue
                if (outOfDir(dmc.id, dir)) { console.error('[task-board] cooldown 降档候选 ' + dmc.id + ' 不在当前模型目录（配置已失效），继续降档'); await traceStaleModel(sid, t.id, dmc.id); continue }
                if (badModels[modelKey(sid, dmc.id)]) { console.error('[task-board] cooldown 降档候选 ' + dmc.id + ' 熔断中，继续降档'); continue }
                if (cooldownLive(dmc.id)) { console.error('[task-board] cooldown 降档候选 ' + dmc.id + ' 同在冷却期，继续降档'); continue }
                cdPicked = dmc.id; cdEffort = dmc.effort || ''; break
              }
              if (cdPicked) break
            }
            modelOverride = cdPicked // 空串 = 到底，父模型兜底
            modelEffort = cdEffort
            modelSource = 'cooldown-downgrade'
            var cdTo = cdPicked || '父模型'
            console.error('[task-board] 模型 ' + cdFrom + ' 冷却中（至 ' + hhmmOf(cdUntil) + '），本 run 降档为 ' + cdTo)
            try {
              await mutateLocked(sid, function (d) {
                var t2 = d.tasks.find(function (x) { return x.id === t.id })
                if (!t2) return null
                if (!Array.isArray(t2.messages)) t2.messages = []
                t2.messages.push({ kind: 'cooldown', text: '⏳ 原档模型 ' + cdFrom + ' 冷却中（至 ' + hhmmOf(cdUntil) + '），本 run 降档为 ' + cdTo, at: new Date().toISOString(), by: 'system' })
                return { ok: true }
              }, true) // skipKick：只是留痕，不踢 poolCycle
            } catch (_) {}
            }
          }
        }
      }
      var pack = ''
      try { pack = readContextPack(t) } catch (e) {
        console.error('[task-board] context pack read failed:', String(e))
        // 调研门禁④：组装清单失败落卡（t.lastError，复用详情页「最近失败」行展示机制），不再只沉在
        // host 控制台——主窗口排查「Worker 为什么没拿到预研材料」不用翻日志。
        // mutateLocked 契约：回调返回 null/undefined 跳过写盘——找到任务才返回非空值；skipKick 免一次无谓 poolCycle。
        try { await mutateLocked(sid, function (d) { var t2 = d.tasks.find(function (x) { return x.id === t.id }); if (!t2) return null; t2.lastError = ('contextPack 读取失败: ' + String(e)).slice(0, 300); return t2 }, true) } catch (_) {}
      }
      // prompt 三态：worker / verifier / hook（hooks=agent run：pre 与 post 共用 buildHookPrompt，
      // 由 phase 决定契约文案——二者都是挂在 epic 上的一次性真实 agent 运行）。
      // pack = 瘦身清单本体（调研笔记全文 + 文件清单），由 buildWorkerPrompt/buildVerifierPrompt 直接拼进
      // 首条 prompt 一次性注入——不再是「一行指引 + 随快照每轮重发的上下文注入区块」。
      // hook 分支现读一次看板只为拿子任务清单；读失败退化为空清单（prompt 仍成立，绝不因此不 spawn）。
      // decomposer（task-mvnenrwk 拆解官）：buildDecomposerPrompt 契约 + 源卡上下文包（pack 同源注入）。
      var promptText
      if (role === 'hook-pre' || role === 'hook-post') {
        var kids = []
        try { var hsnap = await rt(sid); kids = gsb(t.id, (hsnap && hsnap.tasks) || []) } catch (_) {}
        promptText = buildHookPrompt(t, role === 'hook-pre' ? 'pre' : 'post', kids)
      } else if (role === 'decomposer') promptText = buildDecomposerPrompt(t, pack, t.decomposePlan)
      else promptText = role === 'worker' ? buildWorkerPrompt(t, pack, cfg(dsnap).feedbackEnabled) : buildVerifierPrompt(t, pack, cfg(dsnap).verifyUserGuide)
      var req = { label: role + ':' + t.id, prompt: [{ type: 'text', text: promptText }], parent: parent, signal: makeSignal() }
      // 任务级 cwd/worktree（task-mx3p7r74）：只给 Worker/Verifier 显式落子代理目录；
      // 未指定时绝不补键，旧 spawn 请求与父目录继承语义逐字不变。activationRequestOf 已双路透传。
      if ((role === 'worker' || role === 'verifier') && typeof t.cwd === 'string' && t.cwd) req.cwd = t.cwd
      // ===== Verifier 验收员加餐（task-muy3gm03）：persona + toolFilter 只挂 verifier =====
      // ① persona = 固定验收员人设（scoped deployment:persona-prefix 影子段，只覆盖该子代理）；
      // ② toolFilter = 保守收窄（deny web_fetch/web_search：验收以本地实证为准不需联网，其余工具
      //    一律保留——评估口径见 core.mjs VERIFIER_TOOL_FILTER 头注释）。
      // 两条 spawn 路径覆盖口径：continuable 面（ContinuableCreateRequest 仅 sessionId/parent/signal）
      // 不支持 persona/toolFilter——但 verifier 恒走一次性 start()（useContinuable 只对 worker 开），
      // 故挂在这里即覆盖全部 verifier spawn（含手动「派发验收」与自动派发两条入口，共用 spawnOneShot）。
      // worker 请求不挂任何加餐（spawn 参数逐字 parity，单测锁定）。
      if (role === 'verifier') { req.persona = VERIFIER_PERSONA; req.toolFilter = VERIFIER_TOOL_FILTER }
      // ===== 拆解官加餐（task-mvnenrwk）：outputSchema 强箍结构化提案 =====
      // 拆解官=一次性 run（useContinuable 只对 worker 开 → 这里恒走一次性面，delivery caller），
      // 唯一交付物是 result.structured 里的提案（verdict/children/rationale）——不拿任何建卡工具，
      // 物化由 host 做（权限口子彻底绕开）。模型不进四级取模链（同 hook：拆解语义无 lane 设定，
      // 恒用父模型）。老宿主/provider 不支持 outputSchema 时由下方「剥外挂参数重试」兜底——剥掉后
      // 拆解官退化为自由文本输出，structured 缺失走 settleDecompose 失败臂落源卡消息，不炸主流程。
      if (role === 'decomposer') req.outputSchema = DECOMPOSE_SCHEMA
      if (modelOverride) {
        // list-models 返回的 id 是 "provider/model" 复合格式（如 "cmss/zhanlu/glm-5.2"），
        // 但 AgentOptions 的 provider 和 model 是分开的——整串塞进 model 会报 UNKNOWN_MODEL
        var slash = modelOverride.indexOf('/')
        if (slash > 0) req.agentOptions = { provider: modelOverride.slice(0, slash), model: modelOverride.slice(slash + 1) }
        else req.agentOptions = { model: modelOverride }
        // ===== 思考等级透传（task-mwkbnjk8）：命中候选带 effort 时补 reasoningEffort =====
        // 字段名实证（宿主 dsh-subagent AgentOptions 契约，camelCase）：agentOptions = { provider?,
        // model?, reasoningEffort?, maxTokens?, subagentDepth? }——resolveChildAgentOptions 把
        // request.agentOptions 展开合并进子代理路由（显式 reasoningEffort 随路由生效；省略且路由变更时
        // 自动清父档走模型默认档）。注意区分：OpenAI 线参/llm 层（GenerateOptions.reasoningEffort →
        // 线参 reasoning_effort）是另一层契约，spawn 面就是 camelCase。不带 effort 的候选不挂该键——
        // agentOptions 与升级前逐字一致（零回归，模型默认档）。
        if (modelEffort) req.agentOptions.reasoningEffort = modelEffort
      }
      // ===== spawn 两条路径（task-muw5gnhv 卡1：可续跑 Worker + 回退开关）=====
      // 开关开（缺省）→ Worker 走 continuable：subagents.startContinuable 建**持久子会话**
      //   （返回 {childId, messageId}，无 run.result 承诺），turn 结算改由 host 事件
      //   agent/status 的 running→idle 触发 settleWorker（卡2 才在此基础上做续跑/超时 interrupt）。
      // 开关关 / verifier / hook run → 逐字回退旧的 subagents.start()（一次性 run，run.result 结算）。
      // 模型覆盖的回退语义两条路径共用：带 agentOptions 首次失败 → 去掉覆盖用父级模型再试一次
      //   （provider 的 prepareContinuable/start 都在第一步就校验模型，失败时都不会留下半建子会话）。
      var c = cfg(dsnap)
      var useContinuable = role === 'worker' && c.workerContinuable !== false
      var run
      var childId = ''
      var actForSettle = null // 新契约 activation 留存（continuable 结算兜底臂用，见 rec 创建后）
      // ③（task-mwogdzfd）：首条 prompt 的投递回执 messageId——宿主契约 startActivation/
      // startContinuable 落定即「收件箱已接受」，≠ 已启动（later execution is independent of this
      // call）。老宿主一次性 SubagentRun 无此字段 → 空串。随 rec 留存，poolStatus 透出
      // 「已投递 delivered / 已启动 running」二态（rec.ran 观测到 running 事件才算已启动）。
      var spawnMsgId = ''
      try {
        if (useContinuable) {
          if (hasActivationApi(subagents)) {
            // 新契约：continuable 走 startActivation delivery='parent'（结算留言父会话，旧 startContinuable 行为）
            var act0 = await subagents.startActivation(activationSpecOf(providerName, req, 'parent'))
            actForSettle = act0
            childId = String(act0 && act0.childId || '')
            spawnMsgId = String(act0 && act0.messageId || '')
            if (!childId) throw new Error('startActivation 未返回 childId')
          } else {
            var cs = await subagents.startContinuable({ provider: providerName, label: req.label, request: req, signal: req.signal })
            childId = String(cs && cs.childId || '')
            spawnMsgId = String(cs && cs.messageId || '')
            if (!childId) throw new Error('startContinuable 未返回 childId')
          }
        } else {
          if (hasActivationApi(subagents)) {
            // 新契约：一次性走 startActivation delivery='caller'（只回 result，不惊动父会话），适配成旧 run 形状
            run = activationAsRun(await subagents.startActivation(activationSpecOf(providerName, req, 'caller')))
            spawnMsgId = String(run && run.messageId || '')
          } else {
            run = await subagents.start(providerName, req)
          }
        }
      } catch (e) {
        // 冷却嗅探①（spawn 秒死路径）：带覆盖模型的首次失败文本命中限流/连接故障 → 登记冷却表，
        // 本轮回退裸请求（父模型）照走，下一轮起取模链自动切备用/降档。modelOverride 空 = 父模型无法归因，跳过。
        if (modelOverride) await sniffModelCooldown(sid, t.id, modelOverride, e && e.message ? e.message : String(e))
        // 外挂参数回退（既有模型覆盖通道，task-muy3gm03 起并入 verifier 加餐 persona/toolFilter，
        // task-mvnenrwk 起再并入 decomposer 加餐 outputSchema）：
        // provider 不支持某能力 / toolFilter 命中未知名时服务面 fail-loud 拒收（绝不静默忽略）——
        // 剥光外挂参数用裸请求再试一次（文件纪律条款在 prompt 里，加餐剥掉纪律不丢），仍失败才放弃本轮。
        if (modelOverride || req.persona !== undefined || req.toolFilter !== undefined || req.outputSchema !== undefined) {
          console.error('[task-board] spawn extras failed (model/persona/toolFilter/outputSchema), fallback to bare request:', String(e))
          delete req.agentOptions; delete req.persona; delete req.toolFilter; delete req.outputSchema
          try {
            if (useContinuable) {
              if (hasActivationApi(subagents)) {
                var act1 = await subagents.startActivation(activationSpecOf(providerName, req, 'parent'))
                actForSettle = act1
                childId = String(act1 && act1.childId || '')
                spawnMsgId = String(act1 && act1.messageId || '')
                if (!childId) throw new Error('startActivation 未返回 childId')
              } else {
                var cs2 = await subagents.startContinuable({ provider: providerName, label: req.label, request: req, signal: req.signal })
                childId = String(cs2 && cs2.childId || '')
                spawnMsgId = String(cs2 && cs2.messageId || '')
                if (!childId) throw new Error('startContinuable 未返回 childId')
              }
            } else if (hasActivationApi(subagents)) {
              run = activationAsRun(await subagents.startActivation(activationSpecOf(providerName, req, 'caller')))
              spawnMsgId = String(run && run.messageId || '')
            } else run = await subagents.start(providerName, req)
          } catch (e2) {
            // 冷却嗅探①b：剥光外挂参数后的二次失败同样嗅探（e2 文本）
            if (modelOverride) await sniffModelCooldown(sid, t.id, modelOverride, e2 && e2.message ? e2.message : String(e2))
            // 错误详情落卡①（task-mwogcv7r 主刀点）：剥光重试仍失败——真实错误文本写进卡面
            // messages/lastError，不再只打印 console（task-mwnoabjg-6 风暴根因：错误详情只进 console 即丢）。
            await pushSpawnFailDetail(sid, t, role, e2, providerName, modelOverride)
            // 额度满（task-mwogdzfd ①）：eager 释放停泊子会话再回 null——退避重试（15s 起）时额度已
            // 归还，避免「停泊残影占满 active child limit → spawn 永远失败→卡死在退避循环」的死锁形态。
            if (isChildLimitError(e2)) { try { await sweepParkedQuota(sid, dsnap, runsFor(sid)) } catch (_) {} }
            console.error('[task-board] spawn ' + role + ' failed:', String(e2)); return null
          }
        } else {
          // 错误详情落卡①（task-mwogcv7r 主刀点）：无外挂参数可剥的直败同样落卡
          await pushSpawnFailDetail(sid, t, role, e, providerName, modelOverride)
          // 额度满（task-mwogdzfd ①）：同上——直败路径同样 eager 释放停泊额度。
          if (isChildLimitError(e)) { try { await sweepParkedQuota(sid, dsnap, runsFor(sid)) } catch (_) {} }
          console.error('[task-board] spawn ' + role + ' failed:', String(e)); return null }
      }
      // rec 统一形态：id = 该次 run 的子会话 id（continuable 是 childId，一次性是 run.id——
      // 会话 id 语义不变，t.runs[].id / claimedBy / verifierRun / poolStatus.runId / 详情页跳转全部照旧）。
      // rec.run 只在一次性路径存在（dispose/result 的来源）；continuable 路径 rec.continuable=true，
      // 用 rec.childId 定位 host 事件、dispose 走 drain（卡1 先不 interrupt，见 settleContinuable）。
      // rec.act（task-mvnyk55n）：新契约 activation 随 rec 留存——落闸弃权臂与 doTerminate 的
      // hold 终止据此 dispose 销毁子会话（老契约路径无 activation，act=null，保持 interrupt 留存）。
      // rec 增补三字段（task-mwogdzfd ②③）：label（显示标签与当前任务关联，即 spawn 契约 req.label
      // = 'role:taskId'，续跑路径同式现算）+ messageId（首条 prompt 投递回执）+ deliveredAt（投递时刻
      // ——与 rec.ran（running 事件观测）合成「已投递/已启动」二态）。纯增量字段，结算/超时/回收面零消费。
      // rec.act 与 state.parkedActivations 共享同一幂等包装：正常结算后 rec 离场，sweepParkedQuota 仍可用
      // 该精确 activation 句柄；hold 终止/落闸弃权走 rec.act 时也会同步写幂等账并清注册表。
      if (useContinuable && actForSettle) actForSettle = trackParkedActivation(sid, childId, actForSettle)
      var rec = useContinuable
        ? { id: childId, childId: childId, continuable: true, ran: false, run: null, act: actForSettle, role: role, taskId: t.id, startedAt: Date.now(), model: modelOverride, modelSource: modelSource, size: laneSize || undefined, label: req.label, messageId: spawnMsgId, deliveredAt: Date.now(), settled: false }
        // activation 的 run.id=act.childId，可接 assistant-stream；老 start 的 run.id=provider run id，留空走日志闸。
        : { id: String(run.id), frameSessionId: hasActivationApi(subagents) ? String(run.id) : '', run: run, role: role, taskId: t.id, startedAt: Date.now(), model: modelOverride, modelSource: modelSource, size: laneSize || undefined, label: req.label, messageId: spawnMsgId, deliveredAt: Date.now(), settled: false }
      // ===== 新宿主 continuable 结算兜底臂（v0.2.1 实证 2026-10-24：activation.result 只认拆除落定）=====
      // 原形：rate-limit 子会话 turn/end error → 管理器拆除 activation → result 落定——
      // 但 agent/status 事件面在 v0.2.1 的 Scoped 事件体系下对插件全局订阅不再可达（子会话死亡 8 分钟零结算实证），
      // rec 挂 running 直到 120 分钟硬超时。activation.result 恰好在「子会话被拆除」这一刻落定
      // （正常完成 parked-idle 不落定、不误伤续跑）——把它接上就是失败/拆除场景的零事件依赖结算通道。
      // rec.settled 首胜旗与事件/超时/上报三通道共用：先到先结，后到被挡。
      // 归属不变式（task-mvnyk55n 驳回根修）：「rec 被摘出 runsFor 活跃表 ⇒ 摘除点已同步立
      // rec.settled」对全部摘除路径成立（落闸弃权臂 / 续跑弃权臂 / settleRun 的 finish 臂与事件臂
      // （lib/settle.mjs）/ settleReportedRun（lib/settle.mjs）/ 幽灵清扫 / doTerminate 摘表即立——
      // 后者正是本次补上的缺口：hold 终止的 dispose 落定 result 时本臂若抢结，会把手动终止
      // 误记成 Worker 失败）。因此本臂的 settled 判即归属守卫，无需再判表项在否。
      // （各臂按函数名定位；本文件历次拆分后行号持续漂移，此注释不再钉行号。）
      if (useContinuable && actForSettle && actForSettle.result && typeof actForSettle.result.then === 'function') {
        actForSettle.result.then(function (res) {
          forgetParkedActivation(sid, childId, actForSettle) // 宿主已拆除该 activation，句柄无需再保留
          if (rec.settled) return
          rec.settled = true // 先立旗：与事件/超时臂同一纪律
          var stopReason = (res && res.stopReason) || 'error'
          // diagnostic 截断放宽 120→400（task-mvneq4kk）：glm 等供应商的 429 报错「限额将在 YYYY-MM-DD HH:mm:ss
          // 重置」结构化文本常超 120 字符，截太短会把重置时间切掉 → RATE_LIMIT 嗅探只能退 30min 缺省。
          var errText = '子会话被宿主拆除（stopReason: ' + stopReason + (res && res.diagnostic ? '，' + String(res.diagnostic).slice(0, 400) : '') + '）'
          // settleWorker 调用点重指 settle.settleWorker（拆分第 6 刀：函数已搬入 settle.mjs，从工厂返回集导出）
          settle.settleWorker(sid, rec, '', true, errText).catch(function (e) { console.error('[task-board] activation 拆除结算失败 (task ' + rec.taskId + '):', String(e)) })
        }, function (err) {
          forgetParkedActivation(sid, childId, actForSettle)
          if (rec.settled) return
          rec.settled = true
          settle.settleWorker(sid, rec, '', true, '子会话 activation 异常：' + String(err && err.message || err).slice(0, 200)).catch(function (e) { console.error('[task-board] activation 异常结算失败 (task ' + rec.taskId + '):', String(e)) })
        })
      }
      // ⚠️ spawn 返回 → 登记 rec 必须**零 await**（既有纪律）：continuable 子会话的 running→idle 事件
      // 随时可能到达，事件通道必须马上能在活跃表里看到它——否则 idle 被 rec.ran 守卫挡下，结算干等硬超时。
      runsFor(sid)[t.id] = rec
      if (!dispatchedEver[sid]) dispatchedEver[sid] = {}
      dispatchedEver[sid][String(rec.id)] = true
      // ===== 落闸锁内重验（task-mv6c7cdm，仅 worker 角色；与续跑路径同一闸门 spawnGateOk）=====
      // spawn 在途窗口内卡面可能已被 terminate 等路径翻走（占位清、回 pending）——此时本次派发基于
      // 过期快照，必须弃权：settled 旗堵迟到结算 + 摘 rec + 停掉刚建的子会话（continuable：新契约
      // activation 在手=先 interrupt 再 dispose 销毁（task-mvnyk55n——弃权会话续跑位已失，interrupt
      // 留存只会随「编辑→重派」循环淤积成停泊残影）；老契约无 activation=interrupt 留存不变；
      // 一次性=dispose），不落 run 留档——它在卡面从未存在过，卡面由
      // terminate 那笔写重排（pending），下一轮 cycle 按现状重新决策。
      // 为什么登记在闸门之前：闸门是持锁慢操作（锁内重读新鲜快照），若夹在「spawn 返回」与「登记」
      // 之间会重新撕开事件可见性窗口——登记先行保住既有纪律，闸门否决时再逆向摘干净即可。
      // verifier/hook 不验：verifier 的手动派发通道（dispatch-task）不设占位，验了会误杀正常手动派发；
      // hook 的占位语义不同（state 机幂等）——二者都不在本次竞态实证范围内。
      if (role === 'worker') {
        var gateOk = await spawnGateOk(sid, t.id, '')
        if (!gateOk) {
          rec.settled = true // 先立旗：迟到的 idle 结算与超时臂一并放行空转
          if (runsFor(sid)[t.id] === rec) delete runsFor(sid)[t.id]
          try {
            if (useContinuable) {
              if (typeof subagents.interrupt === 'function') subagents.interrupt(childId, { kind: 'ancestor', agent: parent })
              // 落闸弃权损毁（task-mvnyk55n）：新契约 activation 在手 → dispose 销毁子会话。
              // dispose 失败一律降级 interrupt 留存（上一步已发信号），记 console.error 不阻断弃权主流程。
              if (actForSettle && typeof actForSettle.dispose === 'function') {
                try { await actForSettle.dispose() }
                catch (e2) { console.error('[task-board] 落闸弃权 dispose 失败，降级 interrupt 留存（task ' + t.id + ' child ' + childId + '）:', String(e2)) }
              }
              // 弃权 run 不落卡面历史，之后 sweep 无法找到该句柄；成功/失败都清注册表，避免不可达句柄泄漏。
              forgetParkedActivation(sid, childId, actForSettle)
            }
            else if (run && typeof run.dispose === 'function') await run.dispose()
          } catch (_) {}
          // 依赖否决收口（task-mv9yupm4）：dependsOn 后补导致的否决无人翻卡（update-task 不动状态机），
          // 条件化把仍停在本轮占位的卡翻回 pending；terminate 竞态的翻卡已由 terminate 完成，此调用零改动。
          await revertDepsVeto(sid, t.id)
          console.error('[task-board] spawn 落闸被锁内重验拒绝（卡面已变更，本次派发弃权）task ' + t.id + ' role ' + role)
          return { vetoed: true }
        }
      }
      // 历史会话留档：每次派发都追加一条 {role,id,at,model}，任务完成后仍可回看
      // 各阶段（含重试的第 1/2/3 次 Worker）会话——否则 claimedBy/verifierRun 只留最后一次。
      // **必须 await**（task-muwkhqf8）：上报通道的收尾（settleReportedRun → closeRunHistory）要求在
      // 「记录已落卡」之后才能关账——fire-and-forget 下极短任务（worker 秒级 board_report）会撞上竞态：
      // 关账先落地 → 找不到条目 → closeRunHistory 空转，run 记录依旧停在 running。
      await recordRunHistory(sid, t.id, role, String(rec.id), modelOverride, c.hardTimeoutMin, !!rec.continuable, false, modelSource, laneSize)
      // ===== 两级超时臂（软提醒 + 硬超时结算）：本体在 armTimeouts，fresh spawn 与续跑共用 =====
      armTimeouts(sid, rec, t, c)
      return rec
    }

    // ===== 两级超时：软超时只提醒主窗口（由人决定继续等待或终止），硬超时兜底结算 =====
    // 一次性 run 没有看门狗：完全依赖人工决策时，人不在线挂死的 run 会永久占用并发位，
    // 所以保留硬上限作为最后防线（默认 120min，可配置）。
    // 两条 spawn 路共用这条臂（卡2 从 spawnOneShot 抽出）：续跑轮也必须挂——否则冷复活的子会话挂死
    // 会永久占用 Worker 并发位，且再没有下一次重派。
    // 硬超时到期本身只是「失败结算」的触发器（语义与一次性路径一致），收尾动作按 rec 分流
    // （见 settleRun）：continuable → interrupt 留存（重派时 sendMessage 冷复活续跑）；一次性 → run.dispose()。
    // ===== 超时臂的「摘除」（task-muwkhqf8 回归修复）=====
    // 病根：两条臂此前**只能靠自己到期落定或 rec.settled 旗空转**——结算完成后软臂那条递归链仍在
    // 每 30min 醒一次刷「worker 已运行 N 分钟仍未完成」的假告警（实测对已 board_report 完成的 run 误报），
    // 硬臂也只是被（未取消的）setTimeout 兜住、到期才对一条早已结算的闲置会话补一枪 interrupt。
    // 修法：软臂改回调式 ctx.timer.timeout(cb, ms)（返回 dispose 闭包，可真清）；硬臂旁挂一个可 reject 的
    // 闸门，摘除时 reject 掉 → withTimeout 的 race 立刻落定，结算链收口，到期不再有补枪。
    // 幂等：disarm 可能被多条入口重复调用（事件通道 / 上报通道 / 硬超时路径自身），一律 no-op 安全。
    // 兼容：老宿主/测试桩的 ctx.timer 可能只实现 promise 形态（返回 thenable 而非 dispose 函数）——
    // 此时没有可清的 handle，退化为「靠 rec.settled 旗空转」，行为与本次改造前逐字一致。
    function armTimeouts(sid, rec, t, c) {
      var startedAt = rec.startedAt
      var softMs = c.softTimeoutMin * 60000
      var hardMs = c.hardTimeoutMin * 60000
      function finish(res, err) { if (rec.settled) return; rec.settled = true; settle.settleRun(sid, rec, res, err) }
      function disarmTimeouts() {
        if (rec.timersDisarmed) return
        rec.timersDisarmed = true
        // 软臂：清掉待到期的那次递归 timeout（链上的下一次由 rec.timersDisarmed 早退拦住，不再续挂）
        try { if (typeof rec.softDispose === 'function') rec.softDispose() } catch (_) {}
        // 硬臂：reject 掉旁挂闸门 → withTimeout 的 race 立即落定为失败；rec.settled 已立时 finish 直接放行
        try { if (typeof rec.abort === 'function') rec.abort() } catch (_) {}
        // 死会话哨兵臂（task-mvowb2hc 洞③）：结算即撤哨兵，不再查活跃目录（fresh spawn 无哨兵，零改动）
        try { if (typeof rec.deathDispose === 'function') rec.deathDispose() } catch (_) {}
      }
      rec.disarm = disarmTimeouts // 暴露给上报通道（board_report 完成即收尾）与事件通道结算路径
      // 软臂：回调式 ctx.timer.timeout(cb, ms)（真实 ctx.timer 返回 dispose 闭包）→ 可被 disarm 真清掉；
      // 老桩的 promise 形态（返回 thenable）退化为 .then 语义——与本次改造前的行为逐字一致。
      function softSchedule() {
        var tm = ctx.timer; if (!tm) return
        var h = tm.timeout(function () {
          if (rec.timersDisarmed || rec.settled) return
          var mins = Math.round((Date.now() - startedAt) / 60000)
          // 带 taskId：投递前会按任务现状复查，任务已完成/落定的过期告警直接丢弃（避免误报）
          pushSysNote(sid, '⏱ 任务「' + t.title + '」的 ' + rec.role + '（' + t.id + '）已运行 ' + mins + ' 分钟仍未完成——如属正常长任务可忽略；需要干预可在看板详情页「立即终止」（硬超时 ' + c.hardTimeoutMin + ' 分钟后将自动终止并重试）', t.id)
          if (rec.timersDisarmed || rec.settled) return
          softSchedule() // 持续提醒直到结算或硬超时（下一环同样可被 disarm 清掉）
        }, softMs)
        if (typeof h === 'function') rec.softDispose = h
        else if (h && typeof h.then === 'function') { h.then(function () { if (!rec.timersDisarmed && !rec.settled) softSchedule() }).catch(function () {}) }
      }
      ;(function softArm() { softSchedule() })()
      // continuable 没有 run.result：用永不落定的 Promise 占位——结算唯一入口是 agent/status 的 idle
      // （硬超时那条臂由 withTimeout 提供，语义与一次性路径一致：到期走失败结算）。
      // 测试钩子 deps.continuableResult：单测要验证「continuable 路径的失败/超时结算」时替换这个占位
      // （生产不注入 → 保持永不落定）。
      var resultP = rec.continuable ? (typeof deps.continuableResult === 'function' ? deps.continuableResult(rec) : new Promise(function () {})) : rec.run.result
      // 可摘除硬臂：abort 闸门先落定 → withTimeout 的 race 立刻结束，结算后不再对闲置会话补枪。
      // 兜底两处（均为老环境/老桩）：AbortController 缺席 → 退化为裸 withTimeout（逐字不变）；
      // AbortSignal.reason 缺席（Node <17.2）→ abort 落定为无 reason 的 AbortError（老 Node 的既有形状）。
      var abortableP = resultP
      try {
        if (typeof AbortController === 'function') {
          var ac = new AbortController()
          // ⚠️ 刻意**不带 reason**（无参 abort）：Node 会把 abort reason 变成 signal 内部的未处理拒绝
          // （AbortSignal 的 thenable），带 reason 时整个进程会因 unhandled rejection 崩掉——本实现踩过的坑。
          // 落定值由旁挂 promise 自己给（见下），不依赖 signal.reason。
          rec.abort = function () { ac.abort() } // finish 已由 rec.settled 挡住，这条不触发结算
          abortableP = new Promise(function (res, rej) {
            // 摘除（abort）与「abort 之后再挂」都落成同一个失败值：finish 读 rec.settled 后直接 return，不结算。
            function onAbort() { rej(new Error('settled')) }
            if (ac.signal.aborted) { onAbort(); return }
            ac.signal.addEventListener('abort', onAbort, { once: true })
            Promise.resolve(resultP).then(res, rej)
          })
          // ⚠️ 必须就地挂一个空 catch：某些宿主/测试桩的 withTimeout 在**另一路先行落定**（例如硬超时本身
          // 立即 reject）时不会把本 promise 接进 race 的处理器——那样 abort 落定就成了「无处理者的拒绝」，
          // 整个进程会被 unhandled rejection 干掉（本实现踩过的坑）。空 catch 只标记「有人处理」，
          // 不改变 race 的结算值。
          abortableP.catch(function () {})
        } else rec.abort = null
      } catch (_) { rec.abort = null; abortableP = resultP }
      withTimeout(abortableP, hardMs, rec.role + ':' + t.id).then(function (res) { finish(res, null) }).catch(function (e) { finish(null, e) })
    }

    // ===== 重派续跑（卡2）：命中「上次 continuable Worker run 结局=超时/失败」的 pending 任务 =====
    // 不 spawn 新 Worker，改 subagents.sendMessage(活父 Agent, childId, 断点续跑指令)：子会话从持久化
    // **冷复活**，带着自己上一轮的全部上下文（读过什么、改到哪、哪些命令跑通了）接着干——
    // 超时重派不再从零开始。指令是薄框架文案：只要求「盘点工作树 + 从断点继续」，具体怎么做由它判断。
    // 三态返回：{ rec } 续跑成功 / { fallback } 续跑不可用（调用方落回 fresh spawn，并把原因写进任务消息）/
    //           null 压根不适用（无可续跑 run / 宿主没有 sendMessage 能力）——此时调用方走原 fresh spawn，
    //           一次性回退开关（workerContinuable=false）下的行为因此逐字不变。
    // 授权形状取 dsh-subagent 的 SubagentSendMessageOptions：{ signal }（sender 必须是**活的直接父 Agent**，
    // 服务端按邻接关系校验；子会话不在线则从持久化冷复活，不可复活时 reject → 这里转成 fallback）。
    async function tryResumeWorker(sid, t) {
      var subagents = ctx.subagents
      if (!subagents || typeof subagents.sendMessage !== 'function') return null
      var childId = resumeTarget(t)
      if (!childId) return null
      // ===== 续跑前健康闸（task-mvowb2hc 洞②）：原模型已被熔断/冷却 → 放弃续跑改 fresh spawn =====
      // 原形（task-mvoutja4）：continuable 续跑直接 sendMessage 旧会话，不重新过取模链——会话模型
      // 已被熔断/冷却时照样续跑（实证：病模型续跑 38 分钟零产出）。修：续跑前查目标会话模型健康
      // （badModels 熔断 + modelCooldown 冷却，healthyModel 双闸同款），病模型 → 放弃续跑返回 fallback，
      // 调用方落回 fresh spawn 走健康取模链（链自动跳过病模型），原因随 resume-fallback 消息留档。
      // task-mvd3li6 起健康面拓宽同款适用：近期连败软闸（recentRuns ≥2 全败）+ 目录失效闸（原模型
      // 已从模型目录移除，续跑也救不回已删模型）一并拦下；目录不可得（dir=null）时目录闸跳过不误伤。
      var origModel = resumeModelOf(t)
      if (origModel) {
        var dir = await modelDirectory()
        if (!healthyModel(sid, origModel, dir)) {
          return { fallback: '续跑放弃：原模型 ' + origModel + ' 熔断/冷却/近期连败或配置已失效（续跑健康闸）——改走健康取模链重跑' }
        }
      }
      var parent = rootForSession(sid)
      if (!parent) return { fallback: 'root 会话不在线，无法授权续跑' }
      // cfg 提前取好：sendMessage 返回后要**零 await** 地登记 rec（事件通道必须马上能看到它，
      // 否则冷复活子会话的 running→idle 可能在注册前跑完，结算就只能干等硬超时）。
      var c = cfg(await rt(sid))
      var attempt = workerAttemptNo(t)
      var text = '【断点续跑】你之前执行此任务被中断（第 ' + attempt + ' 次尝试）。先盘点当前工作树状态（git status/diff）与你已完成的步骤，从断点继续；任务契约与验收标准见上文历史。吃不准就 board_report escalate。'
      // ===== 续跑的权威锚点（task-muwox2ii，反馈 n-muwn5s28xcfd 活体三次实证）=====
      // 病根：冷复活子会话带回来的是**它自己上一轮**的全部上下文——原始任务契约（如「上报歧义后不要做
      // 其他事」）在它眼里就是最高指令；而主窗口的裁决答案只落在卡的 t.messages 里，子会话历史里根本没有。
      // 旧文案只说「任务契约与验收标准见上文历史」，等于把权威**锚死在历史契约**上 → 续跑的 Worker 忠实
      // 盘点断点后继续按旧契约空转，收不了口、耗到硬超时（同一任务 fresh spawn 时反而正常：新 Worker 的
      // 首条 prompt 由 buildWorkerPrompt 带上了 t.messages，可见「messages 注入生效」就是二者的唯一差异）。
      // 修法①：把卡上消息**原文**随续跑指令一起投过去——与 fresh spawn 同心同源（同用 core.buildMessages，
      //   截断口径一致），子会话不必猜、也不需要回看板就能拿到最新裁决/干预；
      // 修法②：末尾立优先级声明——最新指示优先于历史契约，冲突以最新为准（措辞显式给出反例，防止模型
      //   把「契约说不要做其他事」读成仍然生效）。
      var msgs = ''
      try { msgs = core.buildMessages(t) } catch (_) {}
      if (msgs) text += '\n\n该任务的最新消息（主窗口裁决/高优干预/驳回理由等，请务必遵循）：\n' + msgs
      text += '\n\n【优先级声明】本次消息与上面 messages 里的最新裁决/干预，优先于上文历史中的原始任务契约；两者冲突时以最新指示为准（例如原始契约写「上报歧义后不要做其他事」，而最新裁决要求「直接上报完成」，就以「上报完成」为准）。'
      // ===== 续跑前清场（task-mvnyk55n 停泊残影防唤醒 + task-mwogdzfd① 额度归还）=====
      // 原形：ontology EW-B 卡一卡 6 个存活 worker 子会话，被终止者 8 小时后被意外唤醒与现任并行。
      // 冷复活目标子会话前，对同卡 runs 留档里**其他** continuable childId（非本次续跑目标）清场，
      // 保住「同卡任一时刻最多一个活 Worker 会话」——目标 childId 不收（它就是本轮要复活的）。
      // task-mwogdzfd 起清场动作升级：这些停泊残影本就「永不续跑」（被弃权/被取代/旧失败），逐个
      // interrupt 只停 turn、宿主 slot 随 resident activation 继续占额度（主窗口实证：8 个 inactive
      // 旧子代理 interrupt 后新建仍报 active child limit）——改为整批 drainChildren 释放（停泊残影
      // 连同额度一并归还）；老宿主无 drainChildren 面 → 回退逐个 interrupt 留存（task-mvnyk55n 原
      // 行为逐字保留）。drain 失败同样回退 interrupt；单个 interrupt 失败不阻断其余清场与续跑本体。
      try {
        var parkedIds = []
        var seenParked = {}
        var pruns = Array.isArray(t.runs) ? t.runs : []
        for (var pri = pruns.length - 1; pri >= 0; pri--) {
          var pr = pruns[pri]
          if (!pr || pr.continuable !== true) continue
          var pid = String(pr.id || '')
          if (!pid || pid === String(childId) || seenParked[pid]) continue
          seenParked[pid] = true
          parkedIds.push(pid)
        }
        if (parkedIds.length) {
          // 幂等账统一（task-mwogdzfd）：本轮心跳的额度回收扫描可能已把同一批停泊 id 释放过
          // （sweepParkedQuota 在派发之前跑）——已释放过的过滤掉，免对宿主重复调 drainChildren。
          var __pdrain = state.parkedDrained && state.parkedDrained[sid]
          if (__pdrain) parkedIds = parkedIds.filter(function (cid) { return !__pdrain[cid] })
        }
        if (parkedIds.length) {
          var parkedDrained = await drainParkedChildren(sid, parent, parkedIds, '续跑前清场')
          if (!parkedDrained && typeof subagents.interrupt === 'function') {
            for (var pin = 0; pin < parkedIds.length; pin++) {
              try { subagents.interrupt(parkedIds[pin], { kind: 'ancestor', agent: parent }) } catch (_) {}
            }
          }
        }
      } catch (_) {}
      var resumeMsgId = ''
      try {
        // ③（task-mwogdzfd）：捕获 sendMessage 的投递回执（宿主返回收件箱接受的 message id）——
        // 落定 ≠ 已启动（宿主契约 Success identifies the message the child's inbox accepted; later
        // execution is independent of this call）。老宿主/mock 可能返回非字符串（{ok:true} 等）→ 归一空串。
        var smr = await subagents.sendMessage(parent, childId, [{ type: 'text', text: text }], { signal: makeSignal() })
        if (typeof smr === 'string' || typeof smr === 'number') resumeMsgId = String(smr)
        // Activation.dispose 只作用于原驻留纪元、绝不作用于后续 resume。续跑已接管后淘汰旧句柄；
        // 若本轮是冷复活产生的新 activation，后续清扫只能按无句柄安全跳过，不能误用旧句柄记账。
        forgetParkedActivation(sid, childId)
      } catch (e) {
        // NOT_RESUMABLE / 邻接校验失败 / 任何错：一律回退 fresh spawn（本函数不抛，调用方按 rec 为 null 处理）。
        return { fallback: String(e) }
      }
      // ⚠️ sendMessage 返回 → 登记 rec 必须**零 await**（既有纪律）：冷复活子会话的 running→idle
      // 随时可能到达，事件通道必须马上能在活跃表里看到它——否则 idle 被 rec.ran 守卫挡下，结算干等硬超时。
      // rec 增补三字段（task-mwogdzfd ②③）：label（复用会话的显示标签与当前任务关联——与首派
      // spawn 契约同式 'worker:<taskId>'；宿主侧创建期 label 冻结、续跑是同一任务同一子会话，天然
      // 一致）+ messageId（sendMessage 投递回执）+ deliveredAt（投递时刻）。「已启动」由 rec.ran
      // （agent/status 观测到 running）承载，与 rec.settled 结算旗分立。
      var rec = { id: childId, childId: childId, continuable: true, resumed: true, ran: false, run: null, role: 'worker', taskId: t.id, startedAt: Date.now(), model: origModel, size: (core.TASK_SIZES.indexOf(t && t.size) >= 0 ? t.size : 'standard'), label: 'worker:' + t.id, messageId: resumeMsgId, deliveredAt: Date.now(), settled: false, baselineBytes: logSizeOf(childId) }
      runsFor(sid)[t.id] = rec
      if (!dispatchedEver[sid]) dispatchedEver[sid] = {}
      dispatchedEver[sid][childId] = true
      // ===== 落闸锁内重验（task-mv6c7cdm）：sendMessage 冷复活是慢操作，在途期间卡面可能已被
      // terminate 翻走（它看不到本次在途续跑——当时活跃表无 rec，interrupt 打不到、关账轮不到）。
      // 闸门以锁内新鲜快照重验：本轮占位仍在 + 锁内重算 resumeTarget 仍指向同一 childId。
      // 拒绝即弃权三件套：
      //   ① settled 旗 + 摘 rec——迟到的 idle 结算与本轮派发痕迹一并失效；
      //   ② interrupt 刚复活的子会话——否则它脱离观测空跑烧上下文（实证 f3f9a66f 空烧 64k tok）；
      //   ③ 旧 run 留档立 noResume 旗——terminate 命中活跃 rec 时 closeRunHistory('terminated') 会让
      //      续跑资格失效；这里留档早已落定关不动，补 noResume 达同一语义（用户 terminate 就是要换掉它），
      //      下一轮 cycle 走 fresh spawn 新 Worker 而不是再次复活它。
      // 不落的只有续跑留档——本次派发在卡面从未存在过。
      // 为什么登记在闸门之前：闸门是持锁慢操作，夹在「sendMessage 返回」与「登记」之间会重新撕开
      // 事件可见性窗口——登记先行保住既有纪律，闸门否决时再逆向摘干净（与 spawnOneShot 同款）。
      var gateOk = await spawnGateOk(sid, t.id, childId)
      if (!gateOk) {
        rec.settled = true // 先立旗：迟到的 idle 结算与超时臂一并放行空转
        if (runsFor(sid)[t.id] === rec) delete runsFor(sid)[t.id]
        try { if (typeof subagents.interrupt === 'function') subagents.interrupt(childId, { kind: 'ancestor', agent: parent }) } catch (_) {}
        try {
          await mutateLocked(sid, function (d) {
            var t2 = d.tasks.find(function (x) { return x.id === t.id })
            if (!t2 || !Array.isArray(t2.runs)) return null
            for (var ri = t2.runs.length - 1; ri >= 0; ri--) {
              var r2 = t2.runs[ri]
              if (!r2 || r2.role !== 'worker') continue
              if (String(r2.id) !== String(childId)) break // 最新 worker 留档不是它 → 续跑资格早已易主，不动
              if (r2.noResume === true) return null
              if (r2.outcome !== 'timeout/error' && r2.outcome !== 'incomplete') return null // 仍 running 等形态归结算/终止路径管
              r2.noResume = true
              ah(t2, t2.status, t2.status, 'system', '派发落闸重验未通过（terminate 竞态/依赖后补）：续跑弃权，旧子会话不再续跑')
              return { ok: true }
            }
            return null
          }, true)
        } catch (_) {}
        // 依赖否决收口（task-mv9yupm4）：dependsOn 后补导致的否决无人翻卡（update-task 不动状态机），
        // 条件化把仍停在本轮占位的卡翻回 pending；terminate 竞态的翻卡已由 terminate 完成，此调用零改动。
        await revertDepsVeto(sid, t.id)
        console.error('[task-board] 续跑落闸被锁内重验拒绝（terminate 竞态/依赖后补，已弃权并 interrupt 复活子会话）task ' + t.id + ' child ' + childId)
        return { vetoed: true }
      }
      armTimeouts(sid, rec, t, c)
      // runs[] 追加一条**续跑记录**（role:'worker', id:childId 与原 run 同 id=同一会话, resume:true）：
      // 详情页可区分首派/续跑，且它成为续跑资格判定的最新依据。
      // 这条**必须 await**：竞速下（冷复活子会话立刻 idle）closeRunHistory 可能先落地，
      // 那会找不到条目、结局留在 running → 该 run 永久失去续跑资格。
      await recordRunHistory(sid, t.id, 'worker', childId, origModel, c.hardTimeoutMin, true, true, '', (core.TASK_SIZES.indexOf(t && t.size) >= 0 ? t.size : 'standard'))
      // ===== 死会话哨兵（task-mvowb2hc 洞③）：sendMessage 返回 ≠ 会话真活 =====
      // 原形（task-mvoutja4）：会话 14:07:07 已被宿主拆除，sendMessage 后续跑留档照挂 running——
      // 冷复活承诺落空且无任何结算通道可达（v0.2.1 scoped 事件面对插件订阅不可达 + 续跑 rec 无
      // activation 句柄），running 假相一路挂到硬超时/人工终止（实证 38 分钟零产出）。短延时后查
      // 活跃目录（childSessionsOf 统一目录源，task-mwzzub2w：旧 listChildren / listDescendants 持久 catalog /
      // agents.list 活体回退，与 reconcileRoot 同一存活源）：会话不在 + 本轮从未观测到 running
      // 事件 → 立即按失败结算重派（不留 running 假相）；会话在/已观测到 running → 哨兵退位，
      // 结算归事件/超时通道既有语义（健康模型续跑行为零变化）。老宿主/桩无 timer 或目录
      // 能力 → 不挂哨兵，行为逐字不变。
      armResumeDeathWatch(sid, rec, t)
      return { rec: rec }
    }

    // 死会话哨兵（task-mvowb2hc 洞③）：续跑 sendMessage 返回后短延时查活跃目录，会话不在且从未
    // 观测到 running 事件 → 立即失败结算重派。RESUME_DEATH_WATCH_MS=5000：给冷复活留出落定窗口
    // （sendMessage 返回 ≠ 目录立即可见），相对硬超时 120min 仍是「立即」。结算走 settleRun 失败臂
    // （与事件/超时通道同一套口径：retryCount/重排/kickCycle 全复用，不留第二套失败结算）。
    // 目录源统一走 childSessionsOf（session.mjs，task-mwzzub2w rc.5 迁移）：旧 listChildren 兼容，
    // listDescendants 持久 catalog 主源，agents.list 仅作最后活体回退——「会话在目录」判定面不变。
    // 查询失败/无目录能力：不判定，交给既有结算通道（老宿主/桩无 timer 或无目录能力 → 不挂哨兵，
    // 行为逐字不变）。
    var RESUME_DEATH_WATCH_MS = 5000
    function armResumeDeathWatch(sid, rec, t) {
      var tm = ctx.timer
      if (!tm || typeof tm.timeout !== 'function') return
      if (!hasChildDirectory(ctx)) return
      var h = tm.timeout(function () {
        if (rec.settled || rec.ran) return // 已结算 / 已观测到 running（会话真活）→ 哨兵退位
        var check = function (kids) {
          if (rec.settled || rec.ran) return
          var kidList = Array.isArray(kids) ? kids : []
          for (var i = 0; i < kidList.length; i++) {
            var kc = kidList[i]; if (!kc) continue
            var cid = String(kc.sessionId || kc.id || '')
            if (cid && cid === String(rec.childId)) return // 会话在活跃目录：真活，结算归事件/超时通道
          }
          rec.settled = true // 先立旗：堵迟到的 idle/超时臂重入（与事件臂同一纪律）
          console.error('[task-board] 续跑会话已不存在（sendMessage 后活跃目录未命中，死会话哨兵），立即失败重派 task ' + rec.taskId + ' child ' + rec.childId)
          settle.settleRun(sid, rec, null, new Error('续跑会话已不存在（sendMessage 后未在活跃目录命中，死会话哨兵）'))
        }
        var q = null
        try { q = childSessionsOf(ctx, sid) } catch (e) { return }
        if (!q) return // 门禁后仍无目录源（防御式）：不判定，交给既有结算通道
        var guarded = (typeof withTimeout === 'function') ? withTimeout(q, 5000, '死会话哨兵 listChildren') : q
        Promise.resolve(guarded).then(check, function () {}) // 查询失败：不判定，交给既有结算通道
      }, RESUME_DEATH_WATCH_MS)
      rec.deathDispose = function () { try { if (typeof h === 'function') h() } catch (_) {} }
    }

    // 拆解官结算（settleDecompose）已拆至 lib/settle.mjs（拆分第 6 刀 task-mvt8c1yx-6）：
    // settleRun 分路模块内直调，本文件不再持有角色结算函数（settleWorker/settleVerifier/settleHook 同批搬出）。

    // usage 水位与落账（localDayKey/effectiveOf/seekSeqOf/num0/hasUsageRecorded/accumulateRunUsage）已拆至
    // lib/settle.mjs（拆分第 7 刀 task-mvt8c1yx-7）：settleRunRecord 改模块内直调，return API 的
    // accumulateRunUsage 懒绑定重指 settle 实例（index.mjs 消费面零变化）。

    // 帧活性追踪（frameSessionIdOf/frameStreamSeen/onAssistantFrame）已拆至 lib/hung.mjs（拆分第 1 刀 task-mvt8c1yx），
    // 事件订阅改挂 hung.onAssistantFrame 实例方法（下方）。
    // 注册（cordis 标准事件订阅）：返回的 disposer 交给 ctx.effect 回收。
    // 老宿主/测试桩上没有 ctx.on 时静默跳过——派发照常，只是没有事件结算通道（一次性路径本就不需要）。
    if (typeof ctx.on === 'function') {
      try {
        ctx.effect(function () { return ctx.on('agent/status', settle.onAgentStatus) })
      } catch (e) { console.error('[task-board] agent/status 订阅失败:', String(e)) }
      try {
        ctx.effect(function () { return ctx.on('agent/assistant-stream', hung.onAssistantFrame) })
      } catch (e) { console.error('[task-board] agent/assistant-stream 订阅失败:', String(e)) }
      // teamModeCache 主动预填充（task-mwltzr8y）：rt 此前只在「工具/RPC/UI 三通道」被调时触发（被动填充），
      // 新会话没走过任一通道 → rt 从未被调用 → teamModeCache 空 → Team 提示段不出现 → 主窗口直接用
      // subagent 绕过看板（实证 session-74d69769：Team 已开启但提示段缺席；调一次 get-tasks 即恢复）。
      // agent/created 是 serial 模式（宿主契约：listener 依序 await，全部落定前 creation 不 resolve、
      // 排队输入不放行）——这里 await rt 能保证第一次 prompt 组装前 teamModeCache 已填充。payload.agent.id
      // 即会话 id（宿主 enter() 强校验 agent.id === session.id；身份读取与 settle.onAgentStatus 同款防御式
      // 双字段）。worker/verifier 子代理创建也会路过本事件：rt 对其板文件 ENOENT → 纯内存 seed 返回、
      // teamModeCache 不落键（fill 只在「读盘成功且 ownerSession===sid」路径）、sessionCwd 对非 root 恒空
      // → 继承闸天然关死——无误注入、无幻影板、无写盘。错误纪律：serial 监听器 throw/reject 会让宿主
      // 创建失败并跳过后续 listener（README 明示）——必须吞错，绝不外抛（预填失败留待 section 兜底）。
      async function onAgentCreated(payload) {
        var agent = payload && payload.agent
        var sid = agent ? String((agent.session && agent.session.id) || agent.id || '') : ''
        if (!sid) return
        try { await rt(sid) } catch (e) { console.error('[task-board] agent/created 预填充 rt 失败（忽略，留待 section 兜底）:', String(e)) }
      }
      try {
        ctx.effect(function () { return ctx.on('agent/created', onAgentCreated) })
      } catch (e) { console.error('[task-board] agent/created 订阅失败:', String(e)) }
    }

    // Worker run 结算（settleWorker）已拆至 lib/settle.mjs（拆分第 6 刀 task-mvt8c1yx-6）：spawnOneShot
    // 的 activation 拆除兜底臂/异常臂两调用点已改重指 settle.settleWorker（工厂返回集导出）。
    // Verifier run 结算（settleVerifier）已拆至 lib/settle.mjs（拆分第 6 刀 task-mvt8c1yx-6）：
    // 验收三连熔断（verifyRetries>=3 转人工）/ 迟到落账 lateVerdictApply / 驳回 pushRejection+pushRejectLesson
    // 链路随源码搬移，语义零变化。
    // hook run 结算（settleHook）已拆至 lib/settle.mjs（拆分第 6 刀 task-mvt8c1yx-6）：
    // 状态机纯函数仍在 core.applyHookSettle（单测直接打它），锁外通知 + kickCycle 补派随源码搬移。

    // 重启 reconcile（reconcileRoot）/ 僵尸留档清扫（sweepZombieRuns）/ 幽灵占位回收（recIsLive/reapGhostRecs）
    // 已拆至 lib/settle.mjs（拆分第 7 刀 task-mvt8c1yx-7）：poolCycleBody 三个挂点改经 settle 实例调用
    // （reconcile 域闭包 deps withTimeout/armTimeouts/logSizeOf 随工厂入参注入，dispatchedEver 由 state 别名同源）。
    // 挂死零产出检测（hungZeroOutputSweep）已拆至 lib/hung.mjs（拆分第 1 刀 task-mvt8c1yx），poolCycleBody 改经 hung.hungZeroOutputSweep 调用。

    // ===== 派发周期（15s 心跳 + 写入后 kickCycle 触发）=====
    // 结构（池冻结防御，task-muwlepg6）：入口 root 闸门 → 读盘 → 本轮主体（poolCycleBody）整段包 try。
    // 为什么必须拆这一层：主体里任一环（reconcile / 幽灵回收 / 派发决策 / spawn / 回执）抛异常，
    // 冒泡出去就是「本轮整池零动作」；再叠上任何 latch 型守卫就是永久冻结（本次事故的形状）。
    // 这里把「整轮异常」隔离成「本轮作废、下一轮照常」。
    // 刻意**不设**再入守卫：latch 一旦漏复位就是全停且难观测；重复 cycle 由 mutateLocked 的
    // 占位 claim 原子性兜住，无需互斥。全仓唯一的 latch 是 store.kickCycle 的 cyclePending 去抖，
    // 那边用「时间戳 + 兜底复位」保证不可能恒真（见 store.mjs）。
    async function poolCycle(sid) {
      // root 存活早闸门（根治 no-root 刷屏，task-muuf0o7a）：无活 root 的会话板根本不进派发循环——
      // 不读盘、不 claim、不回收、不写盘、零日志。幻影板（裸短 id 建的 tasks-<短id>.json，真实会话
      // id 带 session- 前缀与后缀，rootForSession 永远匹配不到）或已关闭会话的残留板若进循环，
      // 每 15s 心跳都会 pickDispatch→占位 claim→spawnOneShot 才发现无 root→console.error→占位
      // 超时回收→下轮再来，永久 spam。死会话的 pending 卡等会话重开后自然恢复派发
      // （这正是孤儿板接管语义），此处无需任何动作。
      // 返回值说明：调用方（store.kickCycle / 15s 心跳）均忽略返回值，返回 undefined 签名兼容。
      if (!rootForSession(sid)) return undefined
      var info = []
      var runs = runsFor(sid)
      var snap = await rt(sid)
      // 主动健康嗅探只借用 15s 心跳的间隔闸，后台执行不阻塞本轮派发；配置/冷却/run 被动面不依赖本开关。
      try { maybeProbeModels(sid, snap) } catch (e) { console.error('[task-board] 模型健康探测调度失败:', String(e)) }
      // 本轮主体整段进 try：任一环节抛异常都只作废本轮（console 留痕），下一轮心跳 / kickCycle 照常进来。
      // ① 派发循环心跳（运行时健康自检）：主体正常返回（含空闲快进早退）才算「成功跑完一轮」刷新时间戳；
      // 异常被隔离时不刷新——连续 >5min 不刷新 + 有可派卡 + 有空位 = rpc 侧亮「派发循环疑似冻结」红条。
      try {
        var cycleRet = await poolCycleBody(sid, info, runs, snap)
        poolHealthFor(sid).poolLastOkAt = Date.now()
        return cycleRet
      }
      catch (e) { console.error('[task-board] poolCycle 本轮异常（已隔离，下一轮照常）([' + sid + ']):', String(e)); return undefined }
    }
    // ===== 死胡同检测器接线（task-mwk481xj）：纯函数锁内跑，④⑤ 汇总通知锁外投递 =====
    // 持锁纪律与 hungZeroOutputSweep 同款：检测/推进/标记在锁内一笔原子写（无改动返回 null 不写盘，
    // 安静板零 IO）；pushSysNote 是纯内存缓冲（与既有孤儿回收 L1084 锁内直调同通道，此处锁外汇总
    // 一条更省）；skipKick——本轮已是 poolCycle，无需再踢。返回自动推进条数（调用方据此重读快照）。
    // ⑤a 僵尸验收自动恢复（task-mwogc5nu）：锁内已置 spawn-pending 占位，这里锁外逐张真 spawn——
    // 与主派发循环同款纪律（spawn 是慢操作绝不进锁）；成功换真实 run id（产生新 verifierRun），
    // 失败转 blocked 挂明确原因（不再无限等待）。单项隔离：一张失败不拖累其余卡与④⑤b 上报。
    async function redispatchStuckVerifier(sid, t) {
      var rec = null
      try { rec = await spawnOneShot(sid, t, 'verifier') } catch (e) { console.error('[task-board] 僵尸验收重派 spawn 异常 (task ' + t.id + '):', String(e)); rec = null }
      if (rec && rec.vetoed) return // 落闸弃权（verifier 无此臂，防御性保留）：占位由翻卡那笔写清掉，下轮 cycle 按现状重判
      if (rec) {
        // 占位换真实 run id（守卫同主派发循环：只认仍是占位的那格，卡面已被并发写翻走就不抢）
        await mutateLocked(sid, function (d) {
          var t2 = d.tasks.find(function (x) { return x.id === t.id })
          if (t2 && t2.verifierRun === 'spawn-pending') { t2.verifierRun = String(rec.id); t2.verifierRunAt = new Date().toISOString(); return t2 }
          return null
        }, true)
        try { pushSysNote(sid, '任务「' + t.title + '」僵尸验收自动恢复：已重新派发 Verifier（run ' + String(rec.id) + '）') } catch (_) {}
        return
      }
      // 自动恢复失败（Verifier spawn 也失败）→ 转 blocked + 明确原因（task-mwogc5nu 断言③：不再无限等待）。
      // 复刻 settle.mjs「verifier 驳回×3」同款两跳链，全部走表上既有边（不动转移表）：
      // verifying --verify-rejected--> in-progress --blocked--> blocked。
      var why = '僵尸验收自动恢复失败：Verifier 重派 spawn 未成功（详细错误见 host 控制台 spawn 日志）。请人工处理：修复派发通道后 update-task resetToPending 重排队，或领取本卡后重新提交验收'
      await mutateLocked(sid, function (d) {
        var t2 = d.tasks.find(function (x) { return x.id === t.id })
        if (!t2 || t2.status !== 'verifying' || t2.verifierRun !== 'spawn-pending') return null // 已被人工验收/终止等并发写翻走：不抢
        var psV = t2.status
        assertTransition(psV, 'in-progress', 'verify-rejected')
        t2.status = 'in-progress'
        ah(t2, psV, 'in-progress', 'system', '僵尸验收自动恢复：Verifier 重派失败，验收通道暂不可用')
        var psB = t2.status
        assertTransition(psB, 'blocked', 'blocked')
        t2.status = 'blocked'
        t2.lastError = String(why).slice(0, 300)
        t2.escalation = { question: why, at: new Date().toISOString(), by: 'system' }
        t2.verifierRun = null; delete t2.verifierRunAt
        ah(t2, psB, 'blocked', 'system', '僵尸验收自动恢复失败，转人工（失败原因见最近失败行）')
        return t2
      }, true)
      try { pushSysNote(sid, '任务「' + t.title + '」僵尸验收自动恢复失败：Verifier spawn 未成功，已转 blocked 待人工处理') } catch (_) {}
    }
    async function stuckSweep(sid, runs, snap) {
      if (!snap || snap.__noPersist || !Array.isArray(snap.tasks)) return 0
      if (!stuckHasCandidates(snap.tasks)) return 0 // 锁外预筛（hung 同款纪律）：无候选零锁调用，空板心跳不进锁
      var res = null
      await mutateLocked(sid, function (d) {
        res = sweepStuckCards(d, runs, Date.now(), cfg(d))
        return res.changed ? d : null
      }, true)
      // ⑤a 重派（锁外真 spawn）：占位已在锁内置好，pickDispatch 本轮见占位即跳过——不会双派
      if (res && Array.isArray(res.reverify) && res.reverify.length) {
        for (var rvi = 0; rvi < res.reverify.length; rvi++) {
          try { await redispatchStuckVerifier(sid, res.reverify[rvi]) } catch (e) { console.error('[task-board] 僵尸验收重派失败 (task ' + (res.reverify[rvi] && res.reverify[rvi].id) + '):', String(e)) }
        }
      }
      if (res && res.findings.length && typeof pushSysNote === 'function') {
        try {
          pushSysNote(sid, '🧭 [任务看板] 死胡同检测：' + res.findings.length + ' 张卡需人工裁决\n' + res.findings.map(function (f) { return '· ' + f.text }).join('\n'), res.findings.length === 1 ? res.findings[0].taskId : undefined)
        } catch (_) {}
      }
      return res ? res.advanced : 0
    }

    // 本轮主体：reconcile → 幽灵占位回收 → 活跃度/上限闸门 → 持锁（回收+claim+池快照）→ 锁外 spawn。
    async function poolCycleBody(sid, info, runs, snap) {
      // 重启 reconcile（卡3 Step2）：只在本 host 生命周期的首轮 cycle 做一次（内部有 reconcileDone 标记）。
      // 位置取舍：root 闸门必须是第一件事（无活 root 的板零 IO），所以本段只能排在早退闸门与 rt 读盘之后；
      // 而重建出来的 rec 仍在本轮被读到（活跃计数 / 池状态快照都在下面才求值），语义不受影响。
      try { await settle.reconcileRoot(sid) } catch (e) { console.error('[task-board] reconcile 失败:', String(e)) }
      // 僵尸 run 留档清扫（task-mv22z61v）：位置在 reconcile 之后、幽灵回收与空闲快进之前。
      // 落定卡的僵尸留档无活跃 rec，reconcile（只在飞卡）/reapGhostRecs（只清内存表项）都管不到它，
      // 而它若留在 running 会卡死 archive；安静板（只有已落定卡）会走空闲快进早退，清扫必须排在其前才能兜到。
      try { await settle.sweepZombieRuns(sid, snap) } catch (e) { console.error('[task-board] 僵尸留档清扫失败:', String(e)) }
      // 野跑看门狗（task-mvyzshi7）：非落定卡 running 留档超 hardMin 墙钟即结算——重启把 armTimeouts 两级
      // 超时臂（内存 setTimeout）清零后，一次性 run（verifier 等）的超时臂永不恢复，run 无上限可无限野跑
      // （本体板实证 8h）。位置在 sweepZombieRuns（落定卡辖区）之后、幽灵回收之前：结算会把超龄卡翻回
      // pending/重排审查，本轮持锁段的 pickDispatch 读的是锁内新鲜 d，当轮即可重派；重读快照同回收纪律
      //（结算写盘后 stalePool/staleInfo 判定不能再拿旧 snap 误判）。
      var wildN = 0
      try { wildN = await settle.sweepWildRuns(sid, snap) } catch (e) { console.error('[task-board] 野跑看门狗失败（本轮跳过，派发照常）:', String(e)) }
      if (wildN > 0) { try { snap = await rt(sid) } catch (_) {} }
      // 幽灵占位回收（池冻结根修）：必须排在活跃度计数与 pickDispatch 之前——残留表项正是把 capW 拉到 0、
      // 并把卡挡在 Verifier 派发之外的元凶（见 reapGhostRecs 头注释）。收尾会写盘（结局/usage），
      // 故有回收时重读一次快照——否则下面空闲快进的 stalePool/staleInfo 判定会拿旧快照误判（写盘已归一进锁）。
      var reapedN = 0
      try { reapedN = await settle.reapGhostRecs(sid, snap) } catch (e) { console.error('[task-board] 幽灵占位回收失败（本轮跳过，派发照常）:', String(e)) }
      if (reapedN > 0) {
        try { snap = await rt(sid) } catch (_) {}
        // ③ 幽灵回收可视化（运行时健康自检）：本轮回收 >0 留一条一次性记录（90s 保鲜），
        // rpc get-tasks 读到即在「架构健康」区亮一条 info 并消费——幽灵回收从此在 GUI 可见。
        poolHealthFor(sid).reapNote = { n: reapedN, at: Date.now() }
      }
      // 挂死零产出检测（task-mvqcoz9l）：位置在幽灵回收之后、活跃度计数与派发决策之前——
      // 判死结算把 rec 摘出活跃表（activeW 当轮即干净、空出的并发位本轮即可被 pickDispatch 复用），
      // 卡面由失败臂翻回 pending，同一轮即可重派；判死结算会写盘（关账/落卡），有判死时重读快照——
      // 否则下方空闲快进的 stalePool/staleInfo 判定会拿旧快照误判（与幽灵回收同款纪律）。
      var hungN = 0
      try { hungN = await hung.hungZeroOutputSweep(sid, runs, snap) } catch (e) { console.error('[task-board] 挂死零产出检测失败（本轮跳过）:', String(e)) }
      if (hungN > 0) { try { snap = await rt(sid) } catch (_) {} }
      // 死胡同检测器（task-mwk481xj + ⑥ task-mwkb7djc）：六类「应推进但没推进」形态的独立扫描段。位置在
      // 挂死检测之后、活跃度计数与空闲快进之前——①类死胡同长在全草稿板上（无 pending/verifying/in-progress
      // 卡），挂在快进早退之后会永远扫不到；①②③⑥ 推进会改卡面状态，推进后重读快照（与幽灵回收/挂死判死
      // 同款纪律，防下方空闲快进的 stalePool/staleInfo 拿旧快照误判）；④⑤ 只通知不改状态，零重读。
      var stuckN = 0
      try { stuckN = await stuckSweep(sid, runs, snap) } catch (e) { console.error('[task-board] 死胡同检测失败（本轮跳过，派发照常）:', String(e)) }
      if (stuckN > 0) { try { snap = await rt(sid) } catch (_) {} }
      // 停泊子会话额度回收（task-mwogdzfd + task-mx0divu4）：每轮心跳扫「永不续跑」的 continuable
      // 子会话；旧宿主 drainChildren 整批释放，rc.5 用留存 Activation.dispose 精确释放（interrupt 不释放额度）。
      // 位置在死胡同检测之后、活跃度计数之前：纯读 snap 零锁零落盘（内存幂等表 state.parkedDrained），
      // 无候选即零 IO 静默返回；无 drainChildren 且无本进程 Activation 句柄才直接短路。不写盘 → 无需重读快照。
      try { await sweepParkedQuota(sid, snap, runs) } catch (e) { console.error('[task-board] 停泊额度回收失败（本轮跳过，派发照常）:', String(e)) }
      var activeW = 0, activeV = 0
      // 角色口径：worker 计入 activeW（占 Worker 并发位）；verifier 与 hook run（hook-pre/hook-post）
      // 统一计入 activeV——hook run 不是 Worker，不该挤占 maxWorkers 并发位，但它确实是一条在跑的 run，
      // 必须参与「空闲快进」判定，否则 hook 跑着时重复派发的闸门会失守。
      Object.keys(runs).forEach(function (k) { var rc0 = runs[k]; if (!rc0) return; if (rc0.role === 'worker') activeW++; else activeV++ })
      // 空闲快进：无活跃任务且无活跃 run → 不写盘直接返回（心跳每 15s 跑一次，不能每次都写文件）
      var hasActive = snap.tasks.some(function (t) { return t.status === 'pending' || t.status === 'verifying' || t.status === 'in-progress' })
      if (!hasActive && activeW + activeV === 0) {
        var emptyPool = { workers: [], verifiers: [] }
        // 快进不写盘的前提是磁盘上的 poolStatus 已经是空的——否则（典型：DSH 重启清空了
        // 内存 runs 表，文件里残留重启前的忙碌快照）幽灵 Worker 会永远显示执行中
        var stalePool = snap.poolStatus && (((snap.poolStatus.workers || []).length + (snap.poolStatus.verifiers || []).length) > 0)
        // dispatchInfo 是瞬时通知（90s TTL）：空闲周期也要负责过期清理，否则永久残留
        var staleInfo = snap.dispatchInfo && (!snap.dispatchInfoAt || Date.now() - new Date(snap.dispatchInfoAt).getTime() > 90000)
        if (stalePool || staleInfo) {
          // 锁归一（P1 根修 task-mv1e17x9）：空闲清理写盘必须走 mutateLocked，且过期判定在锁内重读重判——
          // 锁外读到的 stalePool/staleInfo 此刻可能已被并发写清掉，拿旧快照直写会把它覆盖回去（丢更新）。
          try {
            await mutateLocked(sid, function (d) {
              var sp2 = d.poolStatus && (((d.poolStatus.workers || []).length + (d.poolStatus.verifiers || []).length) > 0)
              var si2 = d.dispatchInfo && (!d.dispatchInfoAt || Date.now() - new Date(d.dispatchInfoAt).getTime() > 90000)
              if (!sp2 && !si2) return null                         // 锁内重判已无过期项 → 不写（避免覆盖并发写）
              if (sp2) d.poolStatus = emptyPool
              if (si2) { delete d.dispatchInfo; delete d.dispatchInfoAt }
              return true                                           // 返回非空触发写盘
            }, true)                                                 // skipKick：本轮已是 poolCycle，无需再踢
          } catch (_) {}
        }
        return snap
      }
      var c = cfg(snap)
      var isAuto = (snap.boardMode || 'auto') === 'auto'

      // 持锁：孤儿回收 + 占位 claim（防并发 cycle 重复派发）+ 池状态快照，一次原子写
      // 孤儿回收 + verifier 派发在两种模式都跑；worker 派发仅 auto 模式（manual 模式主窗口自己做）
      // ===== 单点异常隔离（池冻结防御，task-muwlepg6）=====
      // 持锁段内按阶段各自 try/catch：回收/派发决策/hooks/touches 展示/池快照五段互不牵连，
      // 任一阶段或任一卡抛异常都只损失那一小段（console 留痕），回调**照样返回 d** ——
      // 保证本轮该写的池状态一定写下去（旧形状下一处异常＝整轮回调抛穿＝本轮什么都不写、
      // 连孤儿回收与池快照都白跑，且这个形状每轮重复时看起来就是「池被冻住」）。
      var toSpawn = []
      var result = await mutateLocked(sid, function (d) {
        var now = Date.now()
        // ① 孤儿回收 + 占位超时回收（逐卡兜底：单卡脏数据不中断整轮）
        try {
          d.tasks.forEach(function (t) {
            try {
              if (isOrphan(d, t, runs, now)) { t.status = 'pending'; t.claimedBy = null; t.claimedAt = null; ah(t, 'in-progress', 'pending', 'system', '执行 run 已结束/丢失，回收重新排队'); pushSysNote(sid, '任务「' + t.title + '」执行 run 丢失，已回收重新排队'); info.push('reclaim ' + t.id) }
              // 派发占位超时回收（防死占位，task-muwlepg6 扩面）：占位后强杀 / spawn 中断 / 插件热重载
              // 会留下 'spawn-pending' 死占位；超 2min 一律清掉恢复可派发。覆盖面从「verifying 卡的
              // Verifier」扩到**任何卡上残留的 spawn-pending**——in-progress 史诗复用这一位做
              // hook-post 的幂等占用（原实现漏了这一半，hook-post 死占位会让史诗永久不 spawn 收口）。
              if (t.verifierRun === 'spawn-pending' && (now - new Date(t.verifierRunAt || 0).getTime()) > 120000) {
                t.verifierRun = null; delete t.verifierRunAt
                if (t.status === 'verifying') ah(t, 'verifying', 'verifying', 'system', 'Verifier 派发占位超时，回收重新排队')
                // hook-post 的幂等占用位同款清理：待跑标记置回，下一轮重新 spawn 收口
                if (t.status === 'in-progress' && t.hooks && t.hooks.post && t.hooks.post.state !== 'done') t.hooks.post.pending = true
                info.push('reclaim-verifier ' + t.id)
              }
              // hook-pre 死占位回收：state='running' 但活跃表里没有它的 rec（spawn 途中进程被杀/热重载
              // 留下的半成品）→ 超 2min 退回 idle + 待跑标记，串行闸门保持关闭待重试。判据用「无 rec」：
              // 真在跑的 hook-pre 一定在 runs 表里有 rec；首次见到这种残留（老数据无时间戳）只记时，
              // 下轮之后再判定——绝不在第一眼就把可能真在跑的 hook 拉回 idle（那会放子任务越过闸门）。
              if (t.hooks && t.hooks.pre && t.hooks.pre.state === 'running' && !runs[t.id]) {
                var preAt = new Date(t.hooks.pre.runAt || 0).getTime()
                if (!preAt) t.hooks.pre.runAt = new Date().toISOString()
                else if (now - preAt > 120000) { t.hooks.pre.state = 'idle'; t.hooks.pre.runId = null; t.hooks.pre.pending = true; info.push('reclaim-hook-pre ' + t.id) }
              }
            } catch (e) { console.error('[task-board] 回收判定失败 (task ' + (t && t.id) + '):', String(e)) }
          })
        } catch (e) { console.error('[task-board] 回收段异常（本轮跳过回收，派发照常）:', String(e)) }
        // ①.5 等锁自动复工（task-mvonytz3⑤，回应用户戳深②「挂起等锁全手动、靠人脑盯梢」）：
        // task_arbitrate action=hold 且 expandTouches 撞锁的卡落 waitingLock:{files,heldBy,at}（与 frozen 共存）。
        // 每轮重查等锁文件的他卡持锁（口径=core.planLockConflicts：有效锁集 touches∪extraTouches，
        // 持锁卡 resolved/cancelled/archived 即放）——全部释放 → 自动解冻回派发池：解冻发生在
        // ② pickDispatch 之前，本卡当轮即可被选中重派（裁决答案在 messages 里，随 prompt 注入）。
        // 兜底：heldBy 卡永不再持（如已 resolved 而冻结卡一直没被扫到）由每轮扫描兜住；
        // 手动 unfreeze 会清 waitingLock（rpc doUnfreezeTask），人工放行永远优先。
        try {
          for (var wi = 0; wi < d.tasks.length; wi++) {
            var wt0 = d.tasks[wi]
            try {
              if (!wt0 || !wt0.frozen || !wt0.waitingLock || !Array.isArray(wt0.waitingLock.files) || !wt0.waitingLock.files.length) continue
              if (core.planLockConflicts(d, wt0.id, wt0.waitingLock.files).length) continue // 仍有他卡持锁 → 继续等
              var wl0 = wt0.waitingLock
              delete wt0.waitingLock
              delete wt0.frozen; delete wt0.frozenAt; delete wt0.frozenBy
              ah(wt0, wt0.status, wt0.status, 'system', '锁已释放自动复工（等锁文件 ' + wl0.files.join('、') + ' 已无他卡持锁），重新进入派发池')
              info.push('lock-resume ' + wt0.id)
            } catch (e) { console.error('[task-board] 等锁复工判定失败 (task ' + (wt0 && wt0.id) + '):', String(e)) }
          }
        } catch (e) { console.error('[task-board] 等锁复工扫描异常（本轮跳过）:', String(e)) }
        // ② 派发决策 + 占位 claim（worker 仅 auto；verifier 两种模式都跑）
        try {
          var capW = isAuto ? Math.max(0, c.maxWorkers - activeW) : 0
          var picked = pickDispatch(d, capW, Math.max(0, c.maxVerifiers - activeV), runs)
          picked.pendings.forEach(function (t) {
            // 拆解官在跑期间源卡不派 Worker（task-mvnenrwk）：pending 源卡 claimedBy 为空会被当作可派候选，
            // 拆解结论未落地就派 Worker 整坨执行与「先拆再干」的意图直接冲突——活跃 decomposer rec 在跑即跳过本轮。
            var __drec = runs[t.id]
            if (__drec && __drec.role === 'decomposer' && !__drec.settled) { info.push('skip-decomposing ' + t.id); return }
            // spawn 重试退避闸（task-mwogcv7r ②）：连续 spawn 失败的卡在退避窗口内不派——15s 心跳每轮
            // 都会打到 pickDispatch，无此闸就是「失败→回 pending→立即重派」无限循环（task-mwnoabjg-6
            // spawn 重试风暴实证）。退避点由失败治理写入（governSpawnRetry），窗口过后照常入池，
            // spawn 成功一次即清计数（见 toSpawn 成功臂）。
            var __sfb = t.spawnFails && t.spawnFails.worker
            if (__sfb && __sfb.retryAt && new Date(__sfb.retryAt).getTime() > now) { info.push('spawn-backoff ' + t.id); return }
            claimApply(d, t, 'spawn-pending', 'dispatch'); if (parentKickOnDispatch(d, t)) info.push('epic-kick ' + t.parentId); toSpawn.push({ role: 'worker', t: t }); info.push('dispatch ' + t.id)
          })
          picked.verifs.forEach(function (t) {
            // Verifier 同款退避闸（task-mwogcv7r ②）：占位超时回收/失败治理都会把卡留在 verifying，
            // 无此闸同样是每 15s 无限重派；计数达上限由治理转 blocked（两跳链），不再重试。
            var __sfv = t.spawnFails && t.spawnFails.verifier
            if (__sfv && __sfv.retryAt && new Date(__sfv.retryAt).getTime() > now) { info.push('spawn-backoff-verify ' + t.id); return }
            t.verifierRun = 'spawn-pending'; t.verifierRunAt = new Date().toISOString(); toSpawn.push({ role: 'verifier', t: t }); info.push('verify ' + t.id)
          })
        } catch (e) { console.error('[task-board] 派发决策异常（本轮跳过派发，池状态照常写）:', String(e)) }
        // ③ hooks=agent run：pre 闸门占用 + post 收口补 spawn（接线①③）
        // pre：候选被 pickDispatch 的 preHookGate 拦下时，本轮不派子任务——这里改 spawn hook-pre run。
        // 触发条件用状态机本身（state='idle' 即「已声明且从未跑过」，重启后从卡上原样恢复，不靠内存标记）；
        // state='running' 说明已有 hook run 在跑（幂等，同一 epic 同时最多一条），'done'/'failed' 都轮不到这里。
        // 状态门禁（task-mx6k9iua，反馈 n-mx6ey0wmh1y1）：只允许 pending/in-progress 宿主调度——draft Epic
        // 上声明「未来才用」的 pre hook 旧形状会照常 spawn，起跑后 recIsLive 只认 in-progress 又把 rec 按卡面
        // 证据判死回收（hook agent 的结论整体被 settled 旗丢弃），state 卡 running 等下方①的 2min 死占位
        // 回收退回 idle 后再重 spawn = 每两分钟一次空转烧钱（活体实证 task-mx6cvul9）。resolved/archived/
        // cancelled/blocked 同理不在可调度面，一律不启动。draft 不启动，发布（→pending）后才真正开跑。
        // post：子任务全部了结时 core.maybeAutoCloseParent 不直接转 verifying，只置 hooks.post.pending
        // 标记；本轮在这里看到标记就 spawn hook-post run（无活跃子任务时也能被下一次心跳收走）。
        try {
          d.tasks.forEach(function (t) {
            try {
              if ((t.status === 'pending' || t.status === 'in-progress') && hookOn(t, 'pre') && t.hooks.pre.state === 'idle' && !runs[t.id]) {
                hookSetState(t, 'pre', 'running', 'system', '派发前置 hook run')
                t.hooks.pre.runAt = new Date().toISOString() // 死占位回收的时间基准（见①）
                toSpawn.push({ role: 'hook-pre', t: t })
                info.push('hook-pre ' + t.id)
              }
              if (t.status === 'in-progress' && hookOn(t, 'post') && t.hooks.post.pending && !t.verifierRun && !runs[t.id]) {
                t.hooks.post.pending = false
                t.hooks.post.state = 'running'
                t.verifierRun = 'spawn-pending' // 复用 Verifier 幂等占用位：只在 spawn 成功后换成真实 run id
                t.verifierRunAt = new Date().toISOString()
                toSpawn.push({ role: 'hook-post', t: t })
                info.push('hook-post ' + t.id)
              }
            } catch (e) { console.error('[task-board] hook 闸门判定失败 (task ' + (t && t.id) + '):', String(e)) }
          })
        } catch (e) { console.error('[task-board] hook 段异常（本轮跳过 hook spawn）:', String(e)) }
        // ④ touches 文件级排他展示态：被拦候选写 t.waitingForTouches = [持有者任务id...]，
        // 未被拦/已派发/已落定的任务清除该字段（每心跳刷新的 UI 展示态，不参与任何派发逻辑，
        // 但必须显式清——只在写入时报字段会留下"锁已释放仍显示 🔒 等待"的永久误导）。
        // 持锁口径的唯一出处是 core.holdsFiles（in-progress + claimedBy / verifying 持锁；
        // resolved/cancelled/archived 即放——锁只护「正在写」的阶段，用户 2026-10-06 裁决，
        // 回调 task-muv7c8ja 的「锁持到归档」口径）。这里不做任何显式放锁动作，也不需要：
        // 锁是随任务状态现算的派生量（不存在遗留的放锁调用点），resolveApply / verifyApply
        // 把卡落到 resolved 后，下一轮 tickInProgress 15s 轮自然把等待卡放行，并顺手清掉
        // waitingForTouches（下面这段每轮显式清，不会留下"锁已释放仍显示 🔒 等待"）。
        // 「验收后-提交前」窗口期由主窗口提交纪律 + 史诗 post-hook 承接（见 core.holdsFiles 注释）。
        try {
          var waitMap = {}
          if (picked) picked.blockedTouches.forEach(function (b) { waitMap[b.id] = b.conflicts })
          d.tasks.forEach(function (t) {
            if (waitMap[t.id]) { t.waitingForTouches = waitMap[t.id]; info.push('wait-touches ' + t.id + '<-' + waitMap[t.id].join(',')) }
            else if (t.waitingForTouches) delete t.waitingForTouches
          })
        } catch (e) { console.error('[task-board] touches 展示态计算异常（本轮跳过）:', String(e)) }
        // ⑤ UI 池状态：来自活跃 run（一次性模型：没有成员名册，只有在跑的任务）。
        // hook run 也归「verifiers」区展示（同一格里都是非 Worker 的一次性 run）。
        // 条目带 role（task-mvomad6c 拆解官可见性①数据面）：decomposer 与 hook 同归 verifiers 桶，
        // 客户端靠 role 把拆解官择出单亮「🧩 拆解中」——此前不带角色，池条上拆解官混在 Verifier 堆里隐形。
        // label/messageId/state（task-mwogdzfd ②③数据面）：label = 显示标签与当前任务关联（首派
        // spawn 契约 'role:taskId'，续跑复用同式现算，缺省回落 role:taskId 同形）；messageId = 投递
        // 回执（sendMessage/start 返回的收件箱 id）；state 区分「已投递 delivered（派发/续跑调用落定
        // ≠ 已启动——宿主契约 later execution is independent of this call）」与「已启动 running
        // （agent/status 观测到 running，rec.ran）」，一次性 run 无事件二态恒 running。busy 语义不变
        // （占用并发位即 true）——「已启动」与否由 state 单独承载，避免主窗口过早宣称开始执行。
        // 纯透出字段，不改桶归属/并发位/结算任何语义；老消费方多读字段零影响。
        try {
          d.poolStatus = { workers: [], verifiers: [] }
          Object.keys(runs).forEach(function (k) { var rc = runs[k]; if (!rc) return; d.poolStatus[rc.role === 'worker' ? 'workers' : 'verifiers'].push({ id: k, num: '-', busy: true, taskId: rc.taskId, runId: String(rc.id), done: 0, queueLen: 0, suspect: false, role: rc.role || '', model: rc.model || '', modelSource: rc.modelSource || '', label: rc.label || ((rc.role || 'worker') + ':' + (rc.taskId || k)), messageId: rc.messageId || '', state: rc.continuable ? (rc.ran ? 'running' : 'delivered') : 'running' }) })
        } catch (e) { console.error('[task-board] 池状态快照异常（本轮跳过）:', String(e)) }
        if (info.length > 0) { d.dispatchInfo = info.join('; '); d.dispatchInfoAt = new Date().toISOString() }
        else if (d.dispatchInfo && (!d.dispatchInfoAt || Date.now() - new Date(d.dispatchInfoAt).getTime() > 90000)) { delete d.dispatchInfo; delete d.dispatchInfoAt } // 瞬时通知：90s TTL 过期即清，不再永久残留
        return d
      }, true) // skipKick：poolCycle 自写不触发 kickCycle（防无限循环）

      // 锁外 spawn（慢操作）；占位 claim 已保证不会被别的 cycle 重复派发
      // ===== 占位回收统一出口（task-muwlepg6）=====
      // 四种占位各有归宿，且都是**幂等**的（只清「还是占位态」的那一格，已被真实 run id 覆写的绝不碰——
      // 那说明这一项其实派发成功了，回收动作会误杀一个真在跑的 run）。抽成一个出口是为了让
      // 「spawn 返回 null（失败）」与「spawn 之后任一环抛异常」走同一条清理路径：
      //   worker    → 回 pending（不占 Worker 并发位，等下一轮重派）；
      //   verifier  → 清 verifierRun（下轮 cycle 重试；占位不清会永远卡住 Verifier 派发）；
      //   hook-pre  → 退回 idle + 重新置待跑标记（串行闸门保持关闭，下轮自动重试）；
      //   hook-post → 清幂等占用位 + 保留待跑标记（下轮自动重试收口）。
      async function releaseSpawnPlaceholder(sid, sp, note) {
        try {
          if (sp.role === 'worker') {
            await mutateLocked(sid, function (d) { var t = d.tasks.find(function (x) { return x.id === sp.t.id }); if (t && t.status === 'in-progress' && t.claimedBy === 'spawn-pending') { t.status = 'pending'; t.claimedBy = null; t.claimedAt = null; ah(t, 'in-progress', 'pending', 'system', note) }; return t }, true)
          } else if (sp.role === 'verifier') {
            await mutateLocked(sid, function (d) { var t = d.tasks.find(function (x) { return x.id === sp.t.id }); if (t && t.verifierRun === 'spawn-pending') { t.verifierRun = null; delete t.verifierRunAt }; return t }, true)
          } else if (sp.role === 'hook-pre') {
            await mutateLocked(sid, function (d) { var t = d.tasks.find(function (x) { return x.id === sp.t.id }); if (t && t.hooks && t.hooks.pre && t.hooks.pre.state === 'running') { t.hooks.pre.state = 'idle'; t.hooks.pre.runId = null; t.hooks.pre.pending = true; delete t.hooks.pre.runAt }; return t }, true)
          } else if (sp.role === 'hook-post') {
            await mutateLocked(sid, function (d) { var t = d.tasks.find(function (x) { return x.id === sp.t.id }); if (t) { if (t.verifierRun === 'spawn-pending') { t.verifierRun = null; delete t.verifierRunAt } if (t.hooks && t.hooks.post && t.hooks.post.state !== 'done') t.hooks.post.pending = true }; return t }, true)
          }
        } catch (e) { console.error('[task-board] 占位回收失败 (task ' + sp.t.id + ' ' + sp.role + '):', String(e)) }
      }
      // pushSpawnFailDetail / governSpawnRetry（spawn 失败治理，task-mwogcv7r）定义在工厂层
      // spawnOneShot 之前——spawnOneShot（工厂层）与 toSpawn 派发循环（poolCycleBody 内层）都要调它们，
      // 放进 poolCycleBody 会让外层的 spawnOneShot 看不见（作用域单向：内层见外层，外层见不到内层）。
      for (var k = 0; k < toSpawn.length; k++) {
        var sp = toSpawn[k]
        // 单项隔离（池冻结防御）：派发一项牵动 spawn / 落卡 / 回执多个 await，任一环抛异常都只算这一项
        // 失败——先清掉它的占位（占位不清 = 这张卡永久卡住，verifier/hook 位尤其没有任何自愈路径），
        // 然后继续 toSpawn 的其余项。旧形状下一项异常会抛穿整个循环：后面的卡全部留在 'spawn-pending'，
        // 且这一轮的 toSpawn 全废（worker 位还能靠 isOrphan 2min 回收，verifier/hook 位就真的死了）。
        try {
          var rec = null
          var resumeFallback = ''
          // 落闸弃权旗（task-mv6c7cdm）：闸门拒绝 ≠ spawn 失败——卡面已被 terminate 等路径在 spawn 在途
          // 期间重排（占位已清、回 pending），本次派发基于过期快照被锁内重验拦下。弃权时绝不做失败回收
          // 与「启动失败」误报，卡面留给下一轮 cycle 按现状重新决策。
          var spawnVetoed = false
          // ===== 重派优先走「冷复活续跑」（卡2）=====
          // 只在 Worker 角色 + workerContinuable 开（缺省）时尝试：命中「上次 continuable run 结局=超时/失败」
          // 的任务时 sendMessage 唤醒原 child（不 spawn 新会话）。不适用（null）或失败（fallback）都落到下面的
          // fresh spawn——开关关掉时这段整段短路，一次性回退路径因此逐字不变（断言⑤）。
          if (sp.role === 'worker' && c.workerContinuable !== false) {
            var rr = await tryResumeWorker(sid, sp.t)
            if (rr && rr.rec) rec = rr.rec
            else if (rr && rr.fallback) resumeFallback = rr.fallback
            else if (rr && rr.vetoed) spawnVetoed = true
          }
          // 续跑失败才回退 fresh spawn：**先把说明写进任务消息再 spawn**——新 Worker 的首条 prompt 由
          // buildWorkerPrompt 从任务对象组装（含 messages），这样它自己就能看到「上一轮续跑为何没接上」，
          // 而不是只留在详情页给人事后翻账。返回的 t 是写盘后那份，直接用它 spawn。
          if (!rec && resumeFallback && !spawnVetoed) {
            try {
              var noted = await mutateLocked(sid, function (d) {
                var t2 = d.tasks.find(function (x) { return x.id === sp.t.id })
                if (!t2) return null
                if (!Array.isArray(t2.messages)) t2.messages = []
                t2.messages.push({ kind: 'resume-fallback', text: '断点续跑不可用（' + String(resumeFallback).slice(0, 300) + '），已回退全新 Worker 重跑。', at: new Date().toISOString(), by: 'system' })
                return { t: t2 }
              }, true)
              if (noted && noted.t) sp.t = noted.t
            } catch (e) { console.error('[task-board] 续跑回退说明落卡失败 (task ' + sp.t.id + '):', String(e)) }
          }
          if (!rec && !spawnVetoed) {
            var sr = await spawnOneShot(sid, sp.t, sp.role)
            if (sr && sr.vetoed) spawnVetoed = true // 落闸弃权（fresh spawn 在途被翻卡）
            else rec = sr
          }
          if (rec) {
            // 成功派发计数（运行时健康自检）：续跑命中与 fresh spawn 都算一次成功派发
            var __ph = poolHealthFor(sid); __ph.dispatchOk = (__ph.dispatchOk || 0) + 1; __ph.lastDispatchAt = Date.now()
            // claim 占位换成真实 run id；verifier/hook-post run 单独记（claimedBy 保留 worker 的，供详情页跳转会话）
            // 零改动不写盘（task-mv6c7cdm）：落闸重验把 rec 登记提前到闸门之前后，续跑轮若撞上快速 idle
            // 结算（settle 已在闸门窗口内把卡翻走），本 swap 的占位守卫必然失败——此时写盘纯属在飞噪音
            // （实测：测试 cleanup 拆除临时目录后这笔迟到的 wt 以 ENOENT 刷屏），不变就返回 null。
            await mutateLocked(sid, function (d) { var t = d.tasks.find(function (x) { return x.id === sp.t.id }); if (!t) return null; var swapped = false; if (sp.role === 'worker' && t.claimedBy === 'spawn-pending') { t.claimedBy = String(rec.id); swapped = true }; if ((sp.role === 'verifier' || sp.role === 'hook-post') && t.verifierRun === 'spawn-pending') { t.verifierRun = String(rec.id); t.verifierRunAt = new Date().toISOString(); swapped = true }; if (sp.role === 'hook-pre' && t.hooks && t.hooks.pre && t.hooks.pre.runId !== String(rec.id)) { t.hooks.pre.runId = String(rec.id); swapped = true }; return swapped ? t : null }, true)
            // spawn 成功清连续失败计数（task-mwogcv7r）：退避/最大次数都是「连续失败」语义，成功一次即
            // 复位（同 settle 成功臂清 retryCount 的口径）。hook 角色无计数条目（治理只记 worker/verifier），
            // 守卫返回 null 零写盘；人工 resetToPending 后的首次 spawn 成功同样清账——恢复闭环。
            await mutateLocked(sid, function (d) {
              var t2 = d.tasks.find(function (x) { return x.id === sp.t.id })
              if (!t2 || !t2.spawnFails || !t2.spawnFails[sp.role]) return null
              delete t2.spawnFails[sp.role]
              if (!Object.keys(t2.spawnFails).length) delete t2.spawnFails
              return t2
            }, true)
            // 派发即回执：spawn 真成功后才入队（占位阶段失败不通知）；经 deps 注入，未注入静默跳过（老 host 兼容）
            // 回执开关（设置区「通知」）：notifyDispatch=false → 派发回执整条跳过（spawn 照常，只闭嘴）；
            // 闸门读本轮 poolCycle 已取的 cfg 快照 c（无额外读盘），老看板缺字段 → cfg 归一为 true。
            if (c.notifyDispatch !== false && typeof notifyDispatched === 'function') notifyDispatched(sid, sp.t, sp.role)
          } else if (spawnVetoed) {
            // 落闸弃权（task-mv6c7cdm）：卡面已被 terminate 等路径重排，本轮 claim 作废——
            // 占位由翻卡那笔写清掉、被弃的子会话已由闸门 interrupt/dispose 停掉，这里刻意不再动卡面、
            // 不发「启动失败」误报（闸门函数内已各留一行 console 痕迹），等下一轮 cycle 重新决策。
            // dependsOn 后补导致的否决（task-mv9yupm4）：占位由闸门调用方的 revertDepsVeto 条件化
            // 翻回 pending（依赖未满足 → pickDispatch 门控不派；依赖落定那笔写 kick 后自动重派）。
          } else if (sp.role === 'worker') {
            // spawn 失败 → 回 pending（重试治理 task-mwogcv7r：错误详情已由 spawnOneShot 落卡，
            // 这里在占位释放后做计数/退避/最大次数转 blocked——不再每 15s 无限重派）
            await releaseSpawnPlaceholder(sid, sp, 'spawn 失败，回收重新排队')
            var govW = await governSpawnRetry(sid, sp)
            if (govW && govW.blocked) pushSysNote(sid, '⛔ 任务「' + sp.t.title + '」Worker 连续 ' + SPAWN_MAX_FAILS + ' 次 spawn 失败，已转 blocked：' + String(govW.why || '').slice(0, 200), sp.t.id)
            else pushSysNote(sid, '任务「' + sp.t.title + '」Worker 启动失败，已重新排队' + (govW && govW.retryInMs ? '（' + Math.round(govW.retryInMs / 1000) + 's 后自动重试，连续失败 ' + govW.count + '/' + SPAWN_MAX_FAILS + '）' : '（失败详情见卡面 spawn-fail 消息）'))
          } else if (sp.role === 'verifier') {
            // verifier spawn 失败 → 清占位（占位不清会永远卡住派发），同款退避/最大次数治理
            await releaseSpawnPlaceholder(sid, sp, 'spawn 失败')
            var govV = await governSpawnRetry(sid, sp)
            if (govV && govV.blocked) pushSysNote(sid, '⛔ 任务「' + sp.t.title + '」Verifier 连续 ' + SPAWN_MAX_FAILS + ' 次 spawn 失败，已转 blocked：' + String(govV.why || '').slice(0, 200), sp.t.id)
            else pushSysNote(sid, '任务「' + sp.t.title + '」Verifier 启动失败，下轮自动重试' + (govV && govV.retryInMs ? '（' + Math.round(govV.retryInMs / 1000) + 's 后）' : ''))
          } else if (sp.role === 'hook-pre') {
            // hook-pre spawn 失败 → 退回 idle + 重新置待跑标记，下轮自动重试（串行闸门保持关闭）
            await releaseSpawnPlaceholder(sid, sp, 'spawn 失败')
            pushSysNote(sid, '史诗「' + sp.t.title + '」前置 hook 启动失败，下轮自动重试')
          } else if (sp.role === 'hook-post') {
            // hook-post spawn 失败 → 清幂等占用 + 保留待跑标记，下轮自动重试
            await releaseSpawnPlaceholder(sid, sp, 'spawn 失败')
            pushSysNote(sid, '史诗「' + sp.t.title + '」收口 hook 启动失败，下轮自动重试')
          }
        } catch (e) {
          var errText = String(e && e.message ? e.message : e).slice(0, 400)
          console.error('[task-board] 派发单项异常（已回收占位，继续本轮其余项）(task ' + sp.t.id + ' ' + sp.role + '):', String(e))
          // 异常详情落卡（task-mwqu2mmq，故障 B 实证）：外层异常此前只进 console，卡面只剩「spawn 异常」，
          // 用户侧无法诊断（Issue 2026-11-24 明确要求「失败可诊断」）。与 spawn-fail 同口径落 messages +
          // lastError；随后同样走 retry 治理（指数退避/最大次数转 blocked），异常风暴也不会无限循环。
          try {
            await mutateLocked(sid, function (d) {
              var t2 = d.tasks.find(function (x) { return x.id === sp.t.id })
              if (!t2) return null
              var roleName = sp.role === 'worker' ? 'Worker' : sp.role === 'verifier' ? 'Verifier' : String(sp.role)
              var text = '💥 ' + roleName + ' 派发异常（非 spawn 返回失败）：' + errText
              if (!Array.isArray(t2.messages)) t2.messages = []
              t2.messages.push({ kind: 'spawn-throw', text: text, at: new Date().toISOString(), by: 'system' })
              t2.lastError = text.slice(0, 300)
              return t2
            }, true)
          } catch (e2) { console.error('[task-board] 派发异常详情落卡失败 (task ' + sp.t.id + '):', String(e2)) }
          await releaseSpawnPlaceholder(sid, sp, 'spawn 异常，回收重新排队')
          try {
            var govE = await governSpawnRetry(sid, sp)
            if (govE && govE.blocked) pushSysNote(sid, '⛔ 任务「' + sp.t.title + '」' + sp.role + ' 连续派发异常 ' + SPAWN_MAX_FAILS + ' 次，已转 blocked：' + String(govE.why || '').slice(0, 200), sp.t.id)
            else pushSysNote(sid, '任务「' + sp.t.title + '」' + sp.role + ' 派发异常，已回收占位待重派（原因见卡面 💥 消息）', sp.t.id)
          } catch (e3) { console.error('[task-board] 派发异常治理失败 (task ' + sp.t.id + '):', String(e3)) }
        }
      }
      return result
    }

    // 插件停止时清理所有活跃 run。
    // continuable rec 没有 run（持久子会话，本卡不 interrupt）——两件事必须做：
    //   ① 判空（否则 rr[k].run.dispose() 抛 TypeError，虽被 catch 但整条清理链断在这里）；
    //   ② 立 settled 旗（让软/硬超时臂与事件结算一起放行，卸载后不该再有状态推进）。
    // 表的处置保持既有语义：逐会话原位清空（旧引用不会看到残留 rec）+ 顶层容器换新（与原实现的
    // state.activeRuns = {} 等价）。原位清空是必要的——runsFor(sid) 返回的是每会话子对象，
    // 只换顶层容器会把这些子对象连同里面的 rec 一起漏掉。
    ctx.effect(function () { return function () { Object.keys(state.activeRuns).forEach(function (psid) { var rr = state.activeRuns[psid]; Object.keys(rr).forEach(function (k) { try { var r0 = rr[k]; if (r0 && r0.run) r0.run.dispose(); if (r0) r0.settled = true } catch (_) {} ; delete rr[k] }) }); state.activeRuns = {}; state.parkedActivations = {}; state.parkedColdNoted = {}; state.reconcileDone = {} } })
    // 卸载同时停主动嗅探（拆分第 4 刀重指）：注册仍在本侧执行，回调只调 health 工厂暴露的 disposeProbe()
    // （AbortSignal 取消在飞请求 + 清 probeNextAt 间隔闸表 + 落 probeDisposed 卸载闸，三步操作逐字一致；
    // 迟到结果不再写健康表，已有被动表随 host 状态一并废弃）。
    ctx.effect(function () { return function () { disposeProbe() } })
    // Host 侧调度心跳：每 15s 对所有已知会话跑 poolCycle（客户端轮询只是触发器之一，面板关闭/后台节流时照常运转）
    ;(function () { var tm = ctx.timer; if (!tm) return; var disposeTick = tm.interval(function () { var cutoff = Date.now() - 1800000; Object.keys(knownSessions).forEach(function (sid) { if (knownSessions[sid] < cutoff) delete knownSessions[sid]; else poolCycle(sid).catch(function () {}) }) }, 15000); ctx.effect(function () { return disposeTick }) })()

    // ===== Team 模式提示词引导（v65）：teamMode 开启时往主窗口 agent 的 system prompt 注入看板派发引导 =====
    // 用动态 section（text 函数每次组装求值）：开启时注入，关闭时返回空串不落盘。
    // 只对 root agent 注入（池中 worker/verifier 有自己的 prompt 契约，不需要这段）。
    // 预填节流表（task-mwltzr8y）：sid → 上次 section 兜底预填发出时刻（ms）。键缺席且距上次发出 ≥60s
    // 才再发——worker 子代理的键永不落（rt 对其 ENOENT → 纯内存 seed），不节流会让每次 prompt 组装都
    // 白发一次盘读 + roots() 全表扫（正是下方注释警告过的组装期卡顿形态）。
    var teamModePrefetchAt = {}
    var TEAM_PREFETCH_RETRY_MS = 60000
    var sysPrompt = ctx.get('systemPrompt')
    if (sysPrompt) {
      var disposeSection = sysPrompt.section({
        name: 'task-board:team-mode',
        order: 250,
        text: function (assembleCtx) {
          var agent = assembleCtx && assembleCtx.agent
          if (!agent) return ''
          // O(1) 快路径：root agent 的 id 就是其会话 id（Agent.id === SessionId），
          // teamModeCache 按会话 id 键——Worker/Verifier 自己的会话 id 不在缓存里，天然不会误注入。
          // 不能走 resolveRoot：该函数在每个 agent 每次 prompt 组装时同步执行，
          // resolveRoot 全表扫 agent 注册表会把宿主事件循环卡死（曾导致全局界面卡顿、用户消息延迟渲染）。
          // 未命中兜底（task-mwltzr8y）：键缺席（agent/created 没跑到的边界，如插件热重载后老 agent 已创建
          // 完毕）→ fire-and-forget 预填 rt——text() 是同步函数不能 await，本轮返回空串、下一轮 prompt 组装
          // 就有了；rt 异步不阻塞本轮返回，.catch 吞错（预填失败交后续轮次/三通道重试）。判定口径是
          // 「键缺席」而非 falsy：rt 落键 false（teamMode 关）后键在场 → 命中快路径，不再重发（零重复）。
          var __sid = String(agent.id)
          if (teamModeCache[__sid] === undefined) {
            var __pf = teamModePrefetchAt[__sid] || 0
            if (Date.now() - __pf >= TEAM_PREFETCH_RETRY_MS) {
              teamModePrefetchAt[__sid] = Date.now()
              rt(__sid).then(function () {}, function () {})
            }
            return ''
          }
          if (!teamModeCache[__sid]) return ''
          // 第 6~8 条（拆分 doctrine）统一走 epicSplit 门禁：关掉只是不再主动劝拆，
          // 显式 parentId 建子卡 / 史诗自动收口 / hooks 状态机全部照常（机制不禁）。
          // 第 9 条（需求卡→拆解官→确认发布工作流，task-mvneoy1u）**不受 epicSplit 门禁**——
          // 它是流程引导不是劝拆，恒拼接在 splitRuleOf(...) 之后（teamMode 总闸仍由上面 teamModeCache 把守）。
          // 第 10/11 条（判档指引 + pipeline 场景，task-mvxpzcr9）同族纪律：**同样不受 epicSplit 门禁**——
          // 档位怎么判 / pipeline 怎么选与「要不要拆」正交，关掉拆分引导不能让主窗口重新失去选档标准
          //（「全落标档」「全落 full」两个提示词盲区的根修点就在这里）。
          // ===== 「最近人工/外部操作」小节（task-mvnf3gly）：opsCache 尾部 5 条单行，LESSON_RECALL_HINT 之前 =====
          // 无操作时不出现该节（零噪音）；section text() 同步纪律——只读 opsCache 缓存（rt() 同步点与 teamModeCache 同点），
          // 每轮 prompt 组装现算现拼，不扫注册表、不读文件。
          var __ops = opsCache[String(agent.id)]
          var __opsLines = (Array.isArray(__ops) ? __ops : []).map(opsLogLine).filter(function (s) { return s.length > 0 })
          var __opsSec = __opsLines.length ? '\n【最近人工/外部操作】HTTP 通道写集留痕（GUI/脚本等「非 agent 工具通道」的盘面改动）——人动了什么，规划下一步前先对齐：\n' + __opsLines.join('\n') : ''
          return '【任务看板 Team 模式已开启】\n本会话的任务看板处于 Team 模式。请遵循以下工作方式：\n1. 涉及代码改动、文件创建、命令执行等实质性工作时，优先用 task_create 提交为看板任务（由一次性 Worker/Verifier 子代理执行与验收），不要自己直接动手实现。\n2. 你仍保有全部工具能力——调研、读代码、讨论方案、回答问题时直接进行，无需提交任务。\n3. 创建任务时，务必在 description 里写清任务目标和约束；调研结论/原始需求/思路用 contextNotes 带上，调研时读过的关键文件用 contextFiles 把路径带上（可写「路径:L1-L2 — 一句用途」，只给行号不给正文）——两者都会随子代理的首条 prompt 一次性注入（调研笔记全文 + 文件清单），文件内容由子代理按需用 read 工具按行号范围自取。子代理是全新会话、无你的会话记忆，上下文不够它需要从零自行调研，效率大打折扣甚至跑偏方向——开发类任务（代码改动/修复/特性）务必带文件调研，实测可省 Worker 10~15 分钟自行 grep 定位；未带调研上下文的开发类任务返回会附 warning。\n4. Worker 上报歧义时会通过 task_arbitrate 等待你裁决，请及时响应。驳回重派时同样：新 Worker 没有上一轮的记忆，驳回原因会在 prompt 里，但额外上下文需你在 description 里补上。\n5. Team 模式下 task_create 默认建为草稿（草稿不会被派发领取）。把所有任务的 dependsOn 依赖关系、contextNotes/contextFiles 都补完后，再逐个 task_update publish=true 统一发布。确实需要立即派发的单个任务才显式传 draft:false。' + TEAM_HANDOFF_RULE + splitRuleOf(epicSplitOn(String(agent.id))) + '\n' + TEAM_DECOMPOSE_FLOW + '\n' + TEAM_SIZE_PIPELINE_GUIDE + __opsSec + (feedbackOn(String(agent.id)) ? '\n' + LESSON_RECALL_HINT + '把检索到的相关历史教训写进任务的 contextNotes，让子代理少踩重复的坑。' : '')
        },
      })
      ctx.effect(function () { return disposeSection })
      // 预研「上下文注入」区块通道已整体退役（task-muvjs392）：瘦身清单直接拼进首条 prompt，
      // 这里不再注册任何 systemPrompt.context 动态注入段——旧形态随 runtime 快照每轮刷新重发
      // （实证 6×48.8K 字符≈白烧 75–100K token），且「按父子归属认领预研包」的首轮竞速机制
      // 在并行 spawn 下存在认领错包的潜伏 bug，一并消灭。
    }

    // resumeTarget 一并透出（task-mv6c7cbo）：rpc 侧 doIntervene 在无活跃 rec 时靠它细分
    // 「续跑窗口 / 真无 run」两态（纯读 t.runs 零 IO，同一函数两处复用，不另写第二套口径）。
    // return API（拆分第 7 刀）：accumulateRunUsage 随源码搬至 settle.mjs（工厂内直调），key 名不变、
    // 懒绑定重指 settle 实例（上方已接线；rpc 侧手动终止关账消费面零变化）。
    return { poolCycle: poolCycle, spawnOneShot: spawnOneShot, accumulateRunUsage: function () { return settle.accumulateRunUsage.apply(null, arguments) }, settleReportedRun: settle.settleReportedRun, readContextPack: readContextPack, closeRunHistory: closeRunHistory, resumeTarget: resumeTarget, probeConfiguredModels: probeConfiguredModels, maybeProbeModels: maybeProbeModels }
}
