// dsh-agent-board 纯逻辑单元测试 — node --test packages/dsh-agent-board/test/
// 覆盖：状态机流转 / 依赖校验与环检测 / 管线分类 / 输出解析 / prompt 构建 / 派发决策 / 孤儿回收
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import * as core from '../lib/core.mjs'
// 粒度治理（软闸门）住在 lib/policy.mjs（策略层，纯函数）、usage 聚合住在 lib/usage.mjs，
// 均由 index.mjs 薄壳 re-export（对外契约不变），这里仍从 index.mjs 导入直接断言
import { suggestSplitOf, withSplitHint, SUGGEST_SPLIT_TEXT, TASK_SIZE_CONTRACT, TEAM_SPLIT_RULE, TEAM_DECISION_TREE, TEAM_CONTEXT_PACKING, TEAM_DECOMPOSE_FLOW, splitRuleOf } from '../index.mjs'
import { aggregateUsageSummary, readRunUsage, findRunLog, effectiveTokens, taskEffectiveTokens } from '../index.mjs'
import { createRpc } from '../lib/rpc.mjs'
// 板级 artifacts 声明（task-mw00g0sl）：health 纯函数直引 + 聚类从 index 薄壳 re-export（对外契约面）
import { computeHealthHints } from '../lib/health.mjs'
import { clusterRejections, REJECTION_CLUSTER_RULES } from '../index.mjs'
// 拆解官 prompt 契约 + 判档/pipeline 文案常量（task-mvxpzcr9）：直接读 policy 层（契约同源头；本卡 touches
// 不含 index.mjs 薄壳，故新常量不新增 re-export，测试按 policy 层直引——与 decompose.test 同款导入面）
import { buildDecomposerPrompt, TEAM_SIZE_GUIDE, TEAM_PIPELINE_GUIDE, TEAM_SIZE_PIPELINE_GUIDE, SIZE_TIER_SAMPLES, SIZE_PICK_QUESTIONS, PIPELINE_SCENE_CONTRACT } from '../lib/policy.mjs'
// no-root 刷屏根治（task-muuf0o7a）专项：会话层幻影板防线 + 派发层 root 闸门直调断言
import { createSession, isFullSessionId } from '../lib/session.mjs'
import { createDispatch } from '../lib/dispatch.mjs'
// spawn 重试治理常量（task-mwogcv7r）：按层直引（与 policy 层同款导入面——本卡 touches 不含 index.mjs
// 薄壳，新导出不新增 re-export），SPAWN_BACKOFF_MS/SPAWN_MAX_FAILS/spawnBackoffMs 纯函数断言用。
import * as dispatchMod from '../lib/dispatch.mjs'
import { createNotify } from '../lib/notify.mjs'
// host 端源码拼接（Phase 2 模块化后：薄壳 index.mjs + lib/*.mjs 领域模块），供源码级接线断言
// 拆分第 6 刀（task-mvt8c1yx-6）：角色结算搬入 lib/settle.mjs——拼接清单补入 settle.mjs（接线断言随源码重指）
const HOST_SOURCES = ['../index.mjs', '../lib/policy.mjs', '../lib/usage.mjs', '../lib/session.mjs', '../lib/store.mjs', '../lib/notify.mjs', '../lib/dispatch.mjs', '../lib/settle.mjs', '../lib/rpc.mjs']
function hostSrc() { return HOST_SOURCES.map(function (f) { return readFileSync(new URL(f, import.meta.url), 'utf8') }).join('\n') }

function mkTask(over) { return Object.assign({ id: 't1', title: 'T', description: '', status: 'pending', priority: 'medium', tags: [], parentId: null, assignMode: 'auto', assignee: null, context: { instructions: '' }, acceptance: '', dependsOn: [], pipeline: 'full', claimedBy: null, claimedAt: null, createdAt: '2026-01-01T00:00:00Z', resolvedAt: null, history: [], messages: [] }, over || {}) }
function mkBoard(tasks) { return { version: 11, ownerSession: 's1', boardMode: 'auto', tasks: tasks || [] } }

// ===== 状态机 =====
test('claimApply: pending → in-progress，记 history', () => {
  const t = mkTask(); const d = mkBoard([t])
  core.claimApply(d, t, 'actor1', 'test')
  assert.equal(t.status, 'in-progress'); assert.equal(t.claimedBy, 'actor1')
  assert.equal(t.history.length, 1); assert.equal(t.history[0].to, 'in-progress')
})

test('claimCheck: 非可认领状态拒绝', () => {
  const t = mkTask({ status: 'verifying' }); const d = mkBoard([t])
  assert.match(core.claimCheck(d, t, 'a'), /cannot claim/)
})

test('claimCheck: 已被他人认领拒绝（in-progress 首先被 CLAIMABLE 拦住）', () => {
  const t = mkTask({ status: 'in-progress', claimedBy: 'other' }); const d = mkBoard([t])
  assert.match(core.claimCheck(d, t, 'a'), /cannot claim/) // CLAIMABLE 只含 pending/blocked，in-progress 先被拦
  // claimedBy 分支的实际生效场景：blocked 状态被他人认领后重派
  const t2 = mkTask({ status: 'blocked', claimedBy: 'other' }); const d2 = mkBoard([t2])
  assert.equal(core.claimCheck(d2, t2, 'a'), null) // blocked 可重派（claimedBy 分支只在 in-progress 才有意义）
})

test('claimCheck: 手动模式+指定 assignee 拒绝他人', () => {
  const t = mkTask({ assignMode: 'manual', assignee: 'bob' }); const d = mkBoard([t])
  assert.match(core.claimCheck(d, t, 'alice'), /assigned to bob/)
  assert.equal(core.claimCheck(d, t, 'bob'), null)
})

test('claimCheck: 超过 MAX_CLAIMED 拒绝', () => {
  const mine = [1, 2, 3].map(i => mkTask({ id: 'm' + i, status: 'in-progress', claimedBy: 'me' }))
  const t = mkTask({ id: 'new' }); const d = mkBoard(mine.concat([t]))
  assert.match(core.claimCheck(d, t, 'me'), /max 3 active/)
})

test('resolveApply: full 档 → verifying；work/direct 档 → 直接 resolved', () => {
  const tf = mkTask({ pipeline: 'full' }); core.resolveApply(mkBoard([tf]), tf, 'w', 'verifying', 'done')
  assert.equal(tf.status, 'verifying')
  const tw = mkTask({ pipeline: 'work' }); core.resolveApply(mkBoard([tw]), tw, 'w', 'verifying', 'done')
  assert.equal(tw.status, 'resolved')
})

test('verifyApply: approved → resolved；rejected → 回 in-progress', () => {
  const t = mkTask({ status: 'verifying' }); core.verifyApply(mkBoard([t]), t, 'v', 'approved', 'ok')
  assert.equal(t.status, 'resolved'); assert.ok(t.verifiedAt)
  const t2 = mkTask({ status: 'verifying' }); core.verifyApply(mkBoard([t2]), t2, 'v', 'rejected', 'bad')
  assert.equal(t2.status, 'in-progress'); assert.equal(t2.resolution, null)
})

test('子任务全 resolved → 父任务自动 verifying', () => {
  const p = mkTask({ id: 'p', status: 'in-progress' })
  const c1 = mkTask({ id: 'c1', parentId: 'p', status: 'verifying' })
  const c2 = mkTask({ id: 'c2', parentId: 'p', status: 'resolved' })
  const d = mkBoard([p, c1, c2])
  const r = core.verifyApply(d, c1, 'v', 'approved')
  assert.equal(r.parentUpdated, true); assert.equal(p.status, 'verifying')
})

// ===== 史诗自动收口补漏（task-muuoduri）：work 管线子任务也要收口 =====
// 实证 bug：resolveApply 先把非 full 管线的 status 由 verifying 改写成 resolved，
// 旧的父卡检查绑在 `status === 'verifying'` 分支上 → work 档子任务（无 Verifier）永不触发父卡收口，
// epic 永久卡 in-progress。修法：判定抽成共享 helper maybeAutoCloseParent，resolveApply 落定后无条件调用。
test('史诗收口①：work 管线子任务 resolve → 父卡自动转 verifying（核心回归）', () => {
  const p = mkTask({ id: 'epic', status: 'in-progress' }) // epic 父卡（pipeline=direct，不下池）
  const c = mkTask({ id: 'c1', parentId: 'epic', status: 'in-progress', pipeline: 'work' })
  const d = mkBoard([p, c])
  const r = core.resolveApply(d, c, 'w', 'verifying', 'done')
  assert.equal(c.status, 'resolved')       // work 档：resolve 即落 resolved（无 Verifier）
  assert.equal(r.parentUpdated, true)      // 父卡收口被触发（旧实现此处为 undefined → 永久卡死）
  assert.equal(p.status, 'verifying')
  assert.equal(p.resolution, 'all subtasks resolved')
  assert.equal(p.history[p.history.length - 1].actor, 'system')
})

test('史诗收口②：full 档子任务 verify approved 收口仍然成立（既有防回归）', () => {
  const p = mkTask({ id: 'epic', status: 'in-progress' })
  const c = mkTask({ id: 'c1', parentId: 'epic', status: 'verifying', pipeline: 'full' })
  const d = mkBoard([p, c])
  const r = core.verifyApply(d, c, 'v', 'approved', 'ok')
  assert.equal(r.parentUpdated, true)
  assert.equal(p.status, 'verifying')
})

test('史诗收口③：cancelled 子任务计入终态完成集 → 父卡也能收口', () => {
  const p = mkTask({ id: 'epic', status: 'in-progress' })
  const c1 = mkTask({ id: 'c1', parentId: 'epic', status: 'resolved' })
  const c2 = mkTask({ id: 'c2', parentId: 'epic', status: 'cancelled' })
  const c3 = mkTask({ id: 'c3', parentId: 'epic', status: 'in-progress', pipeline: 'work' })
  const d = mkBoard([p, c1, c2, c3])
  assert.equal(core.isChildSettled(c1), true)
  assert.equal(core.isChildSettled(c2), true)  // 人主动取消 = 该子任务范围已了结
  assert.equal(core.isChildSettled(c3), false)
  assert.equal(core.isChildSettled(mkTask({ status: 'archived' })), true) // 归档=人的显式了结，计入终态集（反馈 n-muw706h1uymy 根修：交错归档不再卡死父卡）
  const r = core.resolveApply(d, c3, 'w', 'verifying', 'done')
  assert.equal(r.parentUpdated, true)
  assert.equal(p.status, 'verifying')
})

test('史诗收口④：仍有 pending/in-progress 子任务 → 不收口', () => {
  const p = mkTask({ id: 'epic', status: 'in-progress' })
  const c1 = mkTask({ id: 'c1', parentId: 'epic', status: 'in-progress', pipeline: 'work' })
  const c2 = mkTask({ id: 'c2', parentId: 'epic', status: 'pending' })
  const d = mkBoard([p, c1, c2])
  const r = core.resolveApply(d, c1, 'w', 'verifying', 'done')
  assert.equal(c1.status, 'resolved')
  assert.equal('parentUpdated' in r, false)
  assert.equal(p.status, 'in-progress') // 未被误收口
})

test('史诗收口⑤：父卡已 verifying/resolved → 幂等不重复触发（无副作用）', () => {
  const c = mkTask({ id: 'c1', parentId: 'epic', status: 'in-progress', pipeline: 'work' })
  const pv = mkTask({ id: 'epic', status: 'verifying' })
  const dv = mkBoard([pv, c])
  assert.equal(core.maybeAutoCloseParent(dv, c), null)
  assert.equal(pv.history.length, 0) // 无 history 追加 = 零副作用
  const pr = mkTask({ id: 'epic', status: 'resolved' })
  const dr = mkBoard([pr, c])
  assert.equal(core.maybeAutoCloseParent(dr, c), null)
  assert.equal(pr.history.length, 0)
  // 无 parentId（顶层任务）与父卡不存在 → 一律 null
  assert.equal(core.maybeAutoCloseParent(mkBoard([mkTask({ id: 'lonely' })]), mkTask({ id: 'lonely' })), null)
  assert.equal(core.maybeAutoCloseParent(mkBoard([c]), c), null) // 父卡不在板上（悬空引用）
})

test('史诗收口⑥：checkParentAuto 兼容名委托共享 helper（单一判定口径）', () => {
  const p = mkTask({ id: 'epic', status: 'in-progress' })
  const c = mkTask({ id: 'c1', parentId: 'epic', status: 'resolved' })
  const d = mkBoard([p, c])
  const got = core.checkParentAuto(d, c)
  assert.equal(got, p)
  assert.equal(p.status, 'verifying')
  assert.equal(p.resolution, 'all subtasks resolved') // 口径文案统一（旧 resolveApply 分支的 'all subtasks done' 已退役）
})

// ===== direct 父卡收口分态（task-mvxmxl00，反馈 n-mvxmue8zggw0，2026-11-01 本体板实证）=====
// 设计矛盾：旧 checkParentAuto 一律把收口的父卡推进 verifying，而 pickDispatch 的 verifier 候选过滤是
// `(!t.pipeline || t.pipeline === 'full')`——direct 父卡被推进 verifying 后永远不进 verifs，
// verifier 永不 spawn，卡尸停在「验证中」（实证：task-mvwk48c2/48rr/49fw 三张 direct 史诗，只能人工收口）。
// 修法（方案乙）：按父卡 pipeline 分态收口——direct 直接 resolved（direct「不进派发池」对 verifier
// 同样成立），full/work 维持推进 verifying；派发侧过滤闸一字不动（单一口径留在派发侧）。
test('史诗收口⑪：direct 父卡子任务全了结 → 直接 resolved，不进 verifying（无 verifier 记录）', () => {
  const p = mkTask({ id: 'epic', status: 'in-progress', pipeline: 'direct' })
  const c = mkTask({ id: 'c1', parentId: 'epic', status: 'in-progress', pipeline: 'work' })
  const d = mkBoard([p, c])
  const r = core.resolveApply(d, c, 'w', 'verifying', 'done')
  assert.equal(c.status, 'resolved')
  assert.equal(r.parentUpdated, true)
  assert.equal(p.status, 'resolved')          // 旧实现此处为 verifying → verifier 永不 spawn 的卡死态
  assert.equal(p.resolution, 'all subtasks resolved')
  assert.ok(p.resolvedAt)
  assert.equal((p.runs || []).some((x) => x && x.role === 'verifier'), false) // 父卡不走 verifier run
  assert.equal(p.verifiedBy, undefined)       // 无验收戳：形式收口（子任务各自已验收）
  assert.deepEqual(core.pickDispatch(d, 1, 4, {}).verifs, []) // 派发侧过滤闸未动：direct 恒不进 verifier 候选
  // verifyApply 路径同样分态（子任务 full 档走完验收 → direct 父卡直接收口）
  const p2 = mkTask({ id: 'epic2', status: 'in-progress', pipeline: 'direct' })
  const c2 = mkTask({ id: 'c2', parentId: 'epic2', status: 'verifying', pipeline: 'full' })
  const d2 = mkBoard([p2, c2])
  assert.equal(core.verifyApply(d2, c2, 'v', 'approved', 'ok').parentUpdated, true)
  assert.equal(p2.status, 'resolved')
})

test('史诗收口⑫：full 父卡 → 仍推进 verifying 并进 verifier 候选（回归锁：照派 verifier）', () => {
  const p = mkTask({ id: 'epic', status: 'in-progress', pipeline: 'full' })
  const c = mkTask({ id: 'c1', parentId: 'epic', status: 'verifying', pipeline: 'full' })
  const d = mkBoard([p, c])
  const r = core.verifyApply(d, c, 'v', 'approved', 'ok')
  assert.equal(r.parentUpdated, true)
  assert.equal(p.status, 'verifying')                              // 与修改前逐字一致
  assert.deepEqual(core.pickDispatch(d, 1, 4, {}).verifs.map((t) => t.id), ['epic']) // 照派 Verifier
})

test('史诗收口⑬：work 父卡与 full 同态 → 推进 verifying（分态只切 direct，work 零变化）', () => {
  const p = mkTask({ id: 'epic', status: 'in-progress', pipeline: 'work' })
  const c = mkTask({ id: 'c1', parentId: 'epic', status: 'in-progress', pipeline: 'work' })
  const d = mkBoard([p, c])
  core.resolveApply(d, c, 'w', 'verifying', 'done')
  assert.equal(p.status, 'verifying')                              // 不被 direct 直收口分支吃掉
  assert.equal(p.resolution, 'all subtasks resolved')
  assert.equal(core.pickDispatch(d, 1, 4, {}).verifs.length, 0)    // verifier 过滤闸保持现状（work 不含在内，本卡不改）
})

test('史诗收口⑭：流转文案分态——direct 带「direct 父卡直接收口」标注 / full·work 原文案逐字不变', () => {
  const pd = mkTask({ id: 'epic', status: 'in-progress', pipeline: 'direct' })
  const cd = mkTask({ id: 'c1', parentId: 'epic', status: 'resolved' })
  core.checkParentAuto(mkBoard([pd, cd]), cd)
  const hd = pd.history[pd.history.length - 1]
  assert.equal(hd.from, 'in-progress')
  assert.equal(hd.to, 'resolved')
  assert.equal(hd.actor, 'system')
  assert.equal(hd.note, 'auto: all subtasks resolved（direct 父卡直接收口）')
  const pf = mkTask({ id: 'epic', status: 'in-progress', pipeline: 'full' })
  const cf = mkTask({ id: 'c1', parentId: 'epic', status: 'resolved' })
  core.checkParentAuto(mkBoard([pf, cf]), cf)
  const hf = pf.history[pf.history.length - 1]
  assert.equal(hf.to, 'verifying')
  assert.equal(hf.note, 'auto: all subtasks resolved')             // full 文案不变
})

test('README 双份同步记录 epic 收口分态契约（direct 直接 resolved / full·work 转 verifying）', () => {
  const pkg = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const root = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8')
  assert.equal(pkg, root) // 两份 README 必须字节一致（npm run sync-readme 的约束）
  for (const s of [
    '按父卡 `pipeline` 分态收口',
    '`full`/`work` 父卡转 verifying 派 Verifier 验收',
    '`direct` 父卡直接 resolved',
    '`direct` 不进派发池对 verifier 同成立',
  ]) assert.ok(pkg.includes(s), 'README 应记录 epic 收口分态口径：' + s)
  assert.ok(!pkg.includes('子任务全了结转 verifying 后派 Verifier 验收不受影响'), 'README 不应再保留「一律转 verifying」旧口径')
})

// ===== 史诗自动收口漏触发根修（task-mux3uvx3，反馈 n-muw706h1uymy，2026-10-06 实证）=====
// 实证根因（repro 脚本逐条复现，嫌疑点逐个排除）：
//   ① isChildSettled 旧口径不含 archived——「resolve 一张归档一张」的交错序列下，末子卡 resolve
//      时兄卡已归档，`s.every(isChildSettled)` 永远凑不齐（resolveApply/verifyApply 的父卡钩子
//      其实都跑了，是口径让它哑火）；
//   ② archive 路径（task_archive 工具 / archive-task RPC）旧实现为内联代码，从不调用父卡检查——
//      末子卡归档这一下补不上收口（僵尸子卡直接出清链路更是一直缺这钩子）。
// 嫌疑排除：settleVerifier→verifyApply 路径的父卡钩子（checkParentAuto）一直在，非挂点。
// 修法：isChildSettled 计入 archived（与 childStats 进度口径同源）+ archiveApply 共享 helper
// （归档落定唯一入口）尾部挂 maybeAutoCloseParent。
test('史诗收口⑦：交错 resolve+archive 序列——末子卡 resolve 时兄卡已归档也能收口（根因复现①）', () => {
  const p = mkTask({ id: 'epic', status: 'in-progress' })
  const c1 = mkTask({ id: 'c1', parentId: 'epic', status: 'in-progress', pipeline: 'work' })
  const c2 = mkTask({ id: 'c2', parentId: 'epic', status: 'in-progress', pipeline: 'work' })
  const c3 = mkTask({ id: 'c3', parentId: 'epic', status: 'in-progress', pipeline: 'work' })
  const d = mkBoard([p, c1, c2, c3])
  core.resolveApply(d, c1, 'w', 'verifying', 'done'); core.archiveApply(d, c1, 'tester')
  assert.equal(c1.status, 'archived')
  assert.equal(p.status, 'in-progress') // 未凑齐不收口（c2/c3 仍在跑）
  core.resolveApply(d, c2, 'w', 'verifying', 'done'); core.archiveApply(d, c2, 'tester')
  assert.equal(p.status, 'in-progress')
  const r = core.resolveApply(d, c3, 'w', 'verifying', 'done') // 此刻 c1/c2 已 archived
  assert.equal(r.parentUpdated, true)  // 旧口径此处为 undefined → epic 永久卡死
  assert.equal(p.status, 'verifying')
  assert.equal(p.resolution, 'all subtasks resolved')
})

test('史诗收口⑧：archiveApply 归档路径本身触发父卡检查——末子卡归档即收口（根因复现②，僵尸出清链路）', () => {
  const p = mkTask({ id: 'epic', status: 'in-progress' })
  const c1 = mkTask({ id: 'c1', parentId: 'epic', status: 'resolved' })
  const c2 = mkTask({ id: 'c2', parentId: 'epic', status: 'in-progress', claimedBy: null })
  const d = mkBoard([p, c1, c2])
  const r = core.archiveApply(d, c2, 'tester') // c2 从僵尸 in-progress 直接归档（v1.7.1 archiveErr 放行面）
  assert.equal(c2.status, 'archived'); assert.ok(c2.archivedAt)
  assert.equal(r.parentUpdated, true)  // 归档这一下补齐收口（旧实现无父卡钩子）
  assert.equal(p.status, 'verifying')
  assert.equal(p.resolution, 'all subtasks resolved')
  // 顶层卡归档（无 parentId）不触父卡检查、返回体无 parentUpdated
  const solo = mkTask({ id: 'solo', status: 'resolved' })
  const r2 = core.archiveApply(mkBoard([solo]), solo, 'tester')
  assert.equal(solo.status, 'archived'); assert.equal('parentUpdated' in r2, false)
})

test('史诗收口⑨：archiveApply 级联归档父卡不误触收口 + history/note 口径保持', () => {
  // 父卡归档 → 级联子卡；父卡自身无 parentId（maybeAutoCloseParent 第一闸门拦），
  // 级联子卡也不做父卡检查（父卡已 archived 非 in-progress，检查也必返回 null）——零意外流转
  const p = mkTask({ id: 'epic', status: 'in-progress' })
  const c1 = mkTask({ id: 'c1', parentId: 'epic', status: 'resolved' })
  const c2 = mkTask({ id: 'c2', parentId: 'epic', status: 'in-progress', claimedBy: null })
  const d = mkBoard([p, c1, c2])
  const r = core.archiveApply(d, p, 'tester', 'manual archive')
  assert.equal(p.status, 'archived')
  assert.equal(r.childrenArchived, 2)
  assert.equal(c1.status, 'archived'); assert.equal(c2.status, 'archived')
  assert.equal('parentUpdated' in r, false)
  assert.equal(p.history[0].note, 'manual archive') // note 参数透传（RPC 'manual archive' / 工具 'archived'）
  assert.equal(c2.history[c2.history.length - 1].note, 'cascade')
})

test('史诗收口⑩：post hook 未收口的 epic 走归档路径同样只挂闸门不转 verifying（hooks 语义不变）', () => {
  const epi = mkTask({ id: 'epic', status: 'in-progress', hooks: { post: { enabled: true, prompt: '收口', state: 'idle' } } })
  const c1 = mkTask({ id: 'c1', parentId: 'epic', status: 'resolved' })
  const c2 = mkTask({ id: 'c2', parentId: 'epic', status: 'resolved' })
  const d = mkBoard([epi, c1, c2])
  const r = core.archiveApply(d, c2, 'tester') // 末子卡归档触发父卡检查
  assert.equal(r.parentUpdated, true)          // 检查跑了（返回父卡）
  assert.equal(epi.status, 'in-progress')      // 但不直接转 verifying——post 闸门照旧
  assert.equal(epi.hooks.post.pending, true)
  assert.equal(epi.hooks.post.state, 'running')
  assert.equal(epi.resolution, undefined)
  // post 已 done 的 epic：归档路径正常收口（与 resolve/verify 路径同口径）
  const e2 = mkTask({ id: 'e2', status: 'in-progress', hooks: { post: { enabled: true, prompt: '收口', state: 'done' } } })
  const k1 = mkTask({ id: 'k1', parentId: 'e2', status: 'archived' })
  const k2 = mkTask({ id: 'k2', parentId: 'e2', status: 'resolved' })
  const d2 = mkBoard([e2, k1, k2])
  const r2 = core.archiveApply(d2, k2, 'tester')
  assert.equal(r2.parentUpdated, true)
  assert.equal(e2.status, 'verifying')
})

// ===== 依赖 =====
test('validateDeps: 自引用/不存在/成环 全拒绝', () => {
  const a = mkTask({ id: 'a' }); const b = mkTask({ id: 'b', dependsOn: ['a'] })
  const d = mkBoard([a, b])
  assert.match(core.validateDeps(d, 'a', ['a']), /self-dependency/)
  assert.match(core.validateDeps(d, 'a', ['ghost']), /not found/)
  // a 依赖 b，b 已依赖 a → 成环
  const d2 = mkBoard([mkTask({ id: 'a', dependsOn: ['b'] }), mkTask({ id: 'b', dependsOn: ['a'] })])
  assert.match(core.validateDeps(d2, 'a', ['b']), /circular/)
})

test('depsSatisfied: resolved/archived 算满足，其余不算', () => {
  const dep = mkTask({ id: 'dep', status: 'resolved' })
  const t = mkTask({ dependsOn: ['dep'] }); const d = mkBoard([dep, t])
  assert.equal(core.depsSatisfied(d, t), true)
  dep.status = 'in-progress'
  assert.equal(core.depsSatisfied(d, t), false)
  dep.status = 'archived'
  assert.equal(core.depsSatisfied(d, t), true)
})

test('depsCancelled: 依赖被取消 → true', () => {
  const dep = mkTask({ id: 'dep', status: 'cancelled' })
  const t = mkTask({ dependsOn: ['dep'] })
  assert.equal(core.depsCancelled(mkBoard([dep, t]), t), true)
})

// ===== 管线分类 =====
// 引力井修复（task-mwk2enp8）：任务性质优先于验收脚本——旧序「有 acceptance 就 full」把「E2E 全链回归」
// 「README 补指南」这类最该带验收命令的活吸进 full（实证 full 占 82%）。新序：direct → work(性质) → full(acceptance) → full。
test('classifyPipeline: 任务性质优先于验收脚本（回归/文档带 acceptance 仍 work；修 bug 不被误判 work）', () => {
  // ① 任务性质优先：带验收脚本的回归/文档卡仍归 work（旧序会误判 full）
  assert.equal(core.classifyPipeline(mkTask({ title: 'E2E：v1.8.3 全链回归', acceptance: 'npm test' })), 'work')
  assert.equal(core.classifyPipeline(mkTask({ title: 'README 补拆解官工作流指南', acceptance: 'npm test' })), 'work')
  // ② 词族扩充后的三类高频词（回归/巡检/盘点，不看 acceptance）
  assert.equal(core.classifyPipeline(mkTask({ title: '全库巡检', acceptance: 'npm test' })), 'work')
  assert.equal(core.classifyPipeline(mkTask({ title: '存量卡盘点', acceptance: 'npm test' })), 'work')
  // ③ 既有保持
  assert.equal(core.classifyPipeline(mkTask({ title: '解释一下这个函数' })), 'direct')
  assert.equal(core.classifyPipeline(mkTask({ title: '整理 API 文档' })), 'work')
  assert.equal(core.classifyPipeline(mkTask({ title: '实现登录功能' })), 'full')
  // ④ 有验收脚本、标题非性质词 → full（兜底不变）
  assert.equal(core.classifyPipeline(mkTask({ acceptance: 'npm test' })), 'full')
  // ⑤ 修 bug 是本体：title 无 work 词 + acceptance → full
  assert.equal(core.classifyPipeline(mkTask({ title: '修 planGate 圈号污染', acceptance: 'npm test' })), 'full')
  // ⑥ 边界：title 既含 work 词（巡检）又含「修」→ 修 bug 优先 full
  assert.equal(core.classifyPipeline(mkTask({ title: '巡检三连修：草稿发布预警', acceptance: 'npm test' })), 'full')
  assert.equal(core.classifyPipeline(mkTask({ title: '修复巡检报告里的误报' })), 'full')
  // ⑦ 边界：词族只读 title，不读 description——描述里提「回归」的修 bug 卡不得判 work
  assert.equal(core.classifyPipeline(mkTask({ title: '修 planGate 圈号污染', description: '改完跑全链回归验证', acceptance: 'npm test' })), 'full')
  // ⑧ 边界：direct 词族优先级最高（问答与 work 词混装时仍是 direct）
  assert.equal(core.classifyPipeline(mkTask({ title: '解释一下这份回归报告', acceptance: 'npm test' })), 'direct')
})

// ===== 输出解析 =====
test('parseSections: 分段解析', () => {
  const out = core.parseSections('前言\n## 开发描述\n做了 A\n## 改动清单\n改了 x.js\n## 自测情况\nnpm test pass')
  assert.equal(out.summary, '做了 A'); assert.equal(out.changes, '改了 x.js'); assert.equal(out.selfTest, 'npm test pass')
  assert.deepEqual(core.parseSections(''), {})
  assert.deepEqual(core.parseSections('没有分段的纯文本'), {})
})

test('cfg: 两级超时默认值/夹取/hard≥soft（软超时只提醒，硬超时兜底）', () => {
  assert.equal(core.cfg({}).softTimeoutMin, 30)
  assert.equal(core.cfg({}).hardTimeoutMin, 120)
  assert.equal(core.cfg({ softTimeoutMin: 45, hardTimeoutMin: 240 }).softTimeoutMin, 45)
  assert.equal(core.cfg({ softTimeoutMin: 0 }).softTimeoutMin, 30) // 0 → 默认
  assert.equal(core.cfg({ softTimeoutMin: 9999 }).softTimeoutMin, 480) // 上限夹取
  assert.equal(core.cfg({ hardTimeoutMin: 99999 }).hardTimeoutMin, 1440)
  // hard 不得低于 soft，避免硬超时早于软提醒触发
  assert.equal(core.cfg({ softTimeoutMin: 300, hardTimeoutMin: 60 }).hardTimeoutMin, 300)
})

test('seed: 新看板自带两级超时默认值', () => {
  const s = core.seed('session-x')
  assert.equal(s.softTimeoutMin, 30)
  assert.equal(s.hardTimeoutMin, 120)
})

test('parseSections: diff 概要分段解析（Worker 变更概要 → deliverable.diff）', () => {
  const s = core.parseSections('## 开发描述\n做了\n## diff 概要\n gen.py | 3 + ++')
  assert.equal(s.diff, 'gen.py | 3 + ++')
  assert.equal(s.summary, '做了')
})

// ===== Verifier 自测指南（verifyUserGuide，task-muxyyvg0）：契约解析 / 开关门禁 / 落账 =====
test('自测指南①：parseSections 收「## 自测指南」段 → userTest 四字段 + tier 三档', () => {
  // ui 档：四字段齐全（编号列表 steps）
  const s1 = core.parseSections('## 验证概要\n通过\n\n## 自测指南\ngist: 看板卡片加了徽章\ntier: ui\nsteps:\n1. 打开看板面板\n2. 看卡片标题右侧\nexpect: 应看到绿色徽章')
  assert.ok(s1.userTest, '自测指南段必须解析出 userTest')
  assert.equal(s1.userTest.gist, '看板卡片加了徽章')
  assert.equal(s1.userTest.tier, 'ui')
  assert.deepEqual(s1.userTest.steps, ['打开看板面板', '看卡片标题右侧'])
  assert.equal(s1.userTest.expect, '应看到绿色徽章')
  // metric 档 + 横杠列表 + 全角冒号
  const s2 = core.parseSections('## 自测指南\ngist： Token 区多了主窗口行\ntier：metric\nsteps:\n- 打开仪表盘\n- 看 Token 区\nexpect: 出现「主窗口（本会话）」行')
  assert.equal(s2.userTest.tier, 'metric')
  assert.deepEqual(s2.userTest.steps, ['打开仪表盘', '看 Token 区'])
  // internal 档：steps 可空，expect 写「验证靠测试套件」
  const s3 = core.parseSections('## 自测指南\ngist: host 聚合口径修正\ntier: internal\nexpect: 验证靠测试套件')
  assert.equal(s3.userTest.tier, 'internal')
  assert.deepEqual(s3.userTest.steps, [])
  // tier 非法/脏值 → 归 internal（最保守档，不伪造用户可感知面）
  const s4 = core.parseSections('## 自测指南\ngist: x\ntier: 界面级\nexpect: y')
  assert.equal(s4.userTest.tier, 'internal')
  // 「## 自测情况」（Worker 段）不串进 userTest；「## 自测指南」不串进 selfTest（标题口径隔离）
  const s5 = core.parseSections('## 自测情况\nnpm test pass')
  assert.equal(s5.selfTest, 'npm test pass'); assert.equal(s5.userTest, undefined)
  const s6 = core.parseSections('## 自测指南\ngist: g\ntier: ui\nexpect: e')
  assert.equal(s6.selfTest, undefined); assert.ok(s6.userTest)
  // 缺段 → 字段不挂
  assert.equal(core.parseSections('## 验证概要\n通过').userTest, undefined)
  // 段体四字段全空 → 不挂字段（视为没交指南）
  assert.equal(core.parseSections('## 自测指南\n（无）').userTest, undefined)
})

test('自测指南②：normalizeUserTest 归一（非对象/空指南→null；tier 归档；长度封顶）', () => {
  assert.equal(core.normalizeUserTest(null), null)
  assert.equal(core.normalizeUserTest('ui'), null)
  assert.equal(core.normalizeUserTest({}), null) // 空指南不落
  assert.equal(core.normalizeUserTest({ gist: '   ', steps: [], expect: '' }), null)
  const ut = core.normalizeUserTest({ gist: ' 改了 x ', steps: [' 第一步 ', '', null, '第二步'], expect: ' 看到 y ', tier: 'UI' })
  assert.deepEqual(ut, { gist: '改了 x', steps: ['第一步', '第二步'], expect: '看到 y', tier: 'ui' })
  assert.equal(core.normalizeUserTest({ gist: 'g', tier: 'ui（界面可操作）' }).tier, 'ui') // tier 取首词
  assert.equal(core.normalizeUserTest({ gist: 'g', tier: 'bogus' }).tier, 'internal') // 非法归 internal
  assert.equal(core.normalizeUserTest({ gist: 'g' }).tier, 'internal') // 缺省归 internal
  // 封顶：gist ≤300 / expect ≤600 / steps ≤12 条每条 ≤300
  const big = core.normalizeUserTest({ gist: 'g'.repeat(400), expect: 'e'.repeat(700), steps: Array(20).fill('s'.repeat(400)) })
  assert.equal(big.gist.length, 300); assert.equal(big.expect.length, 600)
  assert.equal(big.steps.length, 12); assert.equal(big.steps[0].length, 300)
})

test('自测指南③：buildVerifierPrompt 开关门禁——默认含指南段+诚实护栏；显式 false 整段消失', () => {
  const t = mkTask({ id: 'tx', status: 'verifying' })
  const on = core.buildVerifierPrompt(t, '')
  assert.match(on, /## 自测指南/)                    // 指南段在 prompt 里
  assert.match(on, /gist: <一句人话/)                // 四字段格式
  assert.match(on, /tier: ui \| metric \| internal/) // 三档分级
  assert.match(on, /诚实护栏/)                       // 诚实护栏写进 prompt
  assert.match(on, /不许编造没验过的操作/)
  assert.match(on, /验证靠测试套件/)                 // internal 档口径
  assert.match(on, /userTest 参数/)                  // 工具通道说明
  assert.ok(on.indexOf('结论契约') < on.indexOf('自测指南（给用户看的验收指引'), '指南段追加在 prompt 末尾（结论契约之后）')
  const off = core.buildVerifierPrompt(t, '', false) // 开关关 → 整段不进 prompt（省 token）
  assert.doesNotMatch(off, /自测指南/)
  assert.doesNotMatch(off, /userTest/)
  assert.match(off, /结论契约/) // 其余契约逐字不变
  assert.equal(core.buildVerifierPrompt(t, ''), on) // 缺省第三参 = 开
})

test('自测指南④：文本结算落账——开关开 userTest 落 t.verification；开关关不挂字段（端到端真 settle）', async () => {
  const GUIDE = '\n\n## 自测指南\ngist: 卡片加了徽章\ntier: ui\nsteps:\n1. 打开看板\n2. 看徽章\nexpect: 看到绿徽章'
  async function waitVerification(t) { // 与 waitRej 同口径：轮询等 settle 链尾，防固定 sleep 抖动
    var t0 = Date.now()
    while (Date.now() - t0 < 2000) { if (t.verification && t.status === 'resolved') return true; await new Promise(function (r) { setTimeout(r, 5) }) }
    return !!(t.verification && t.status === 'resolved')
  }
  // 开关开（缺省）：APPROVED + 指南段 → userTest 落 t.verification
  const t1 = mkTask({ id: 'ug1', status: 'verifying' })
  const h1 = mkVerifierSettleDispatch(mkBoard([t1]))
  await h1.dispatch.poolCycle(FULL_SID)
  h1.settle('APPROVED\n\n## 验证概要\n复跑通过' + GUIDE)
  assert.equal(await waitVerification(t1), true)
  assert.deepEqual(t1.verification.userTest, { gist: '卡片加了徽章', steps: ['打开看板', '看徽章'], expect: '看到绿徽章', tier: 'ui' })
  // 开关关：输出即使带指南段也不挂字段（省 token 口径的落账侧门禁）
  const t2 = mkTask({ id: 'ug2', status: 'verifying' })
  const board2 = mkBoard([t2]); board2.verifyUserGuide = false
  const h2 = mkVerifierSettleDispatch(board2)
  await h2.dispatch.poolCycle(FULL_SID)
  h2.settle('APPROVED\n\n## 验证概要\n复跑通过' + GUIDE)
  assert.equal(await waitVerification(t2), true)
  assert.equal(t2.verification.userTest, undefined, '开关关 → 落账不挂 userTest')
  // 开关开但缺段 → 不挂字段
  const t3 = mkTask({ id: 'ug3', status: 'verifying' })
  const h3 = mkVerifierSettleDispatch(mkBoard([t3]))
  await h3.dispatch.poolCycle(FULL_SID)
  h3.settle('APPROVED\n\n## 验证概要\n复跑通过')
  assert.equal(await waitVerification(t3), true)
  assert.equal(t3.verification.userTest, undefined, '缺段 → 不挂 userTest')
})

test('自测指南⑤：board_verdict 工具通道——userTest 参数落账 + 开关门禁 + 非法 tier 归 internal', async () => {
  const UT = { gist: '报告多了自测清单', steps: ['打开仪表盘', '点生成报告'], expect: '报告含「本版自测清单」段', tier: 'ui' }
  const b1 = mkBoard([mkTask({ id: 'g1', status: 'verifying' })])
  const r1 = await mkRpcHandlers(b1).__tools['board_verdict'].execute({ taskId: 'g1', verdict: 'approved', summary: '通过', userTest: UT }, {})
  assert.equal(r1.ok, true)
  assert.deepEqual(b1.tasks[0].verification.userTest, UT, '工具通道 userTest 原样落账（归一后）')
  // 开关关：参数带了也不挂字段
  const b2 = mkBoard([mkTask({ id: 'g2', status: 'verifying' })]); b2.verifyUserGuide = false
  await mkRpcHandlers(b2).__tools['board_verdict'].execute({ taskId: 'g2', verdict: 'approved', summary: '通过', userTest: UT }, {})
  assert.equal(b2.tasks[0].verification.userTest, undefined, '开关关 → 工具通道也不挂 userTest')
  // 非法 tier 归 internal；空指南（全空字段）不落
  const b3 = mkBoard([mkTask({ id: 'g3', status: 'verifying' })])
  await mkRpcHandlers(b3).__tools['board_verdict'].execute({ taskId: 'g3', verdict: 'approved', summary: '通过', userTest: { gist: '内部重构', tier: ' bogus ', expect: '验证靠测试套件' } }, {})
  assert.equal(b3.tasks[0].verification.userTest.tier, 'internal')
  const b4 = mkBoard([mkTask({ id: 'g4', status: 'verifying' })])
  await mkRpcHandlers(b4).__tools['board_verdict'].execute({ taskId: 'g4', verdict: 'approved', summary: '通过', userTest: { gist: '  ', steps: [] } }, {})
  assert.equal(b4.tasks[0].verification.userTest, undefined, '空指南不落字段')
})

test('自测指南⑥：cfg/seed/normalizeBoard 三处默认开——老看板缺字段补 true，显式 false 才关', () => {
  assert.equal(core.cfg({}).verifyUserGuide, true)            // 缺省开
  assert.equal(core.cfg({ verifyUserGuide: false }).verifyUserGuide, false)
  assert.equal(core.cfg({ verifyUserGuide: 0 }).verifyUserGuide, true) // 脏值非 false → 开（!== false 口径）
  assert.equal(core.seed('s-x').verifyUserGuide, true)        // 新板种子自带
  const old = { poolStatus: { workers: [], verifiers: [] }, tasks: [] } // 老看板无字段
  core.normalizeBoard(old)
  assert.equal(old.verifyUserGuide, true)                     // 读路径补 true
  const off = { verifyUserGuide: false, tasks: [] }
  core.normalizeBoard(off)
  assert.equal(off.verifyUserGuide, false)                    // 显式 false 不被覆盖
})


test('parseVerdict: 行首锚定，历史提及不误判', () => {
  assert.equal(core.parseVerdict('APPROVED: 通过'), 'APPROVED')
  assert.equal(core.parseVerdict('REJECTED: 不达标'), 'REJECTED')
  assert.equal(core.parseVerdict('> APPROVED\n引用块里的也算'), 'APPROVED') // 引用块前缀允许
  assert.equal(core.parseVerdict('上次被 REJECTED 了，这次我觉得行'), null) // 非行首锚定 → 不误判
  assert.equal(core.parseVerdict(''), null)
})

test('isEscalation: [ESCALATE] 标记', () => {
  assert.equal(core.isEscalation('[ESCALATE] 缺少需求'), true)
  assert.equal(core.isEscalation('正常完成'), false)
})

test('outputText: ContentBlock[] 提取文本', () => {
  assert.equal(core.outputText({ output: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }] }), 'a\nb')
  assert.equal(core.outputText(null), '')
  assert.equal(core.outputText({}), '')
})

// ===== prompt 构建 =====
test('buildWorkerPrompt: 注入 taskId/描述/验收脚本/过程记录', () => {
  const t = mkTask({ id: 'tx', description: '做个功能', acceptance: 'npm test', history: [{ note: '驳回: 缺测试', timestamp: '2026-01-01' }] })
  const p = core.buildWorkerPrompt(t)
  assert.match(p, /taskId: tx/); assert.match(p, /做个功能/); assert.match(p, /npm test/); assert.match(p, /驳回: 缺测试/); assert.match(p, /board_report/)
})

test('buildWorkerPrompt: 不自动注入 context.files/docs（由主窗口写入 description）', () => {
  const t = mkTask({ id: 'ctx', context: { instructions: '看 README', files: ['src/x.js'], docs: ['设计文档'], relatedTasks: ['task-a'], prerequisites: 'Node 22+' } })
  const p = core.buildWorkerPrompt(t)
  assert.match(p, /看 README/)          // instructions 注入（主窗口写的指引）
  assert.doesNotMatch(p, /src\/x\.js/)  // files 不自动注入
  assert.doesNotMatch(p, /设计文档/)    // docs 不自动注入
  assert.doesNotMatch(p, /task-a/)      // relatedTasks 不自动注入
  assert.doesNotMatch(p, /Node 22/)     // prerequisites 不自动注入
})

test('buildWorkerPrompt: 注入 messages（裁决答案/干预指令/歧义原文——系统管理的生命周期记录）', () => {
  const t = mkTask({ id: 'msg', messages: [{ kind: 'arbitration', text: '用方案B', at: '2026-01-01', by: 'main' }, { kind: 'intervention', text: '注意边界', at: '2026-01-02', by: 'main' }] })
  const p = core.buildWorkerPrompt(t)
  assert.match(p, /用方案B/); assert.match(p, /注意边界/); assert.match(p, /arbitration/); assert.match(p, /intervention/)
})

test('buildVerifierPrompt: 注入交付物 + 验收脚本 + messages', () => {
  const t = mkTask({ id: 'tx', acceptance: 'npm test', deliverable: { summary: '做完了', changes: 'x.js', selfTest: 'pass' }, messages: [{ kind: 'arbitration', text: '方案B', at: '2026-01-01', by: 'main' }] })
  const p = core.buildVerifierPrompt(t)
  assert.match(p, /做完了/); assert.match(p, /npm test/); assert.match(p, /board_verdict/); assert.match(p, /方案B/)
})

test('buildWorkerPrompt: git 纪律红线（禁还原命令 + 提交禁令无例外）注入，verifier prompt 不注入（源码断言）', () => {
  const t = mkTask({ id: 'g1' })
  const p = core.buildWorkerPrompt(t)
  assert.match(p, /git 纪律红线/)
  assert.match(p, /禁止 git checkout \/ git restore \/ git reset --hard \/ git clean 等还原命令/)
  assert.match(p, /会冲掉并行 Worker 与你自己的未提交在途编辑/)
  assert.match(p, /确实需要干净基线时用 board_report（kind=escalate）上报/)
  // 提交禁令无例外（task-mvoocc68；task-mvomad6c Worker 验收前自行 commit ad8afd2 实证——逃生口焊死，
  // 提交权归主窗口验收后承接；原「提交时只允许精确路径 add」隐含许可条款随之退役，add 也禁——暂存区共享）
  assert.match(p, /禁止 git commit \/ git push：提交一律由主窗口在验收通过后承接，无一例外/)
  assert.match(p, /你的工作区改动保持未提交状态交付/)
  assert.match(p, /也不要 git add（含 git add -A \/ git add \. \/ git add 目录）/)
  assert.match(p, /暂存区与并行 Worker 共享，你的任何暂存都会混进主窗口的提交口径/)
  assert.doesNotMatch(p, /提交时只允许精确路径 git add/) // 旧隐含许可条款已退役
  // verifier prompt 不动
  const pv = core.buildVerifierPrompt(t)
  assert.doesNotMatch(pv, /git 纪律红线/)
  assert.doesNotMatch(pv, /reset --hard/)
  assert.doesNotMatch(pv, /禁止 git commit \/ git push/)
  assert.doesNotMatch(pv, /git add -A/)
  // 源码级：条款只在 buildWorkerPrompt 体内（切片边界到 buildVerifierPrompt 之前），不在 buildVerifierPrompt 体内
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  const wBody = coreSrc.slice(coreSrc.indexOf('export function buildWorkerPrompt'), coreSrc.indexOf('export function buildVerifierPrompt'))
  assert.ok(wBody.length > 500, 'buildWorkerPrompt 切片成功')
  assert.match(wBody, /git 纪律红线/)
  assert.match(wBody, /git reset --hard/)
  assert.match(wBody, /禁止 git commit \/ git push：提交一律由主窗口在验收通过后承接，无一例外/)
  assert.match(wBody, /保持未提交状态交付/)
  assert.doesNotMatch(wBody, /提交时只允许精确路径 git add/) // 旧隐含许可条款源码级清零
  const vBody = coreSrc.slice(coreSrc.indexOf('export function buildVerifierPrompt'), coreSrc.indexOf('export function buildHookPrompt'))
  assert.doesNotMatch(vBody, /git 纪律红线/)
  assert.doesNotMatch(vBody, /禁止 git commit \/ git push/)
})

test('buildWorkerPrompt: 开工计划闸口条款注入（动笔前+『计划改动：』前缀+越界纠正三语义），verifier prompt 不注入（源码断言）', () => {
  const t = mkTask({ id: 'pg1' })
  const p = core.buildWorkerPrompt(t)
  assert.match(p, /开工计划闸口/)
  assert.match(p, /动笔写代码前/)                                    // 时机：动笔前
  assert.match(p, /kind=progress/)                                   // 通道：progress 上报
  assert.match(p, /『计划改动：』开头/)                                // 格式：计划改动：前缀
  assert.match(p, /主窗口会比对你的计划与本卡 touches 边界，越界会被立即纠正/) // 后果：越界会被纠正
  // verifier prompt 不动（闸口只约束干活的 Worker）
  const pv = core.buildVerifierPrompt(t)
  assert.doesNotMatch(pv, /开工计划闸口/)
  assert.doesNotMatch(pv, /计划改动：/)
  // 源码级：条款只在 buildWorkerPrompt 体内（切片边界到 buildVerifierPrompt 之前），不在 buildVerifierPrompt 体内
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  const wBody = coreSrc.slice(coreSrc.indexOf('export function buildWorkerPrompt'), coreSrc.indexOf('export function buildVerifierPrompt'))
  assert.ok(wBody.length > 500, 'buildWorkerPrompt 切片成功')
  assert.match(wBody, /开工计划闸口/)
  assert.match(wBody, /计划改动：/)
  const vBody = coreSrc.slice(coreSrc.indexOf('export function buildVerifierPrompt'), coreSrc.indexOf('export function buildHookPrompt'))
  assert.doesNotMatch(vBody, /开工计划闸口/)
})

// ===== touches 边界清单注入（task-mwkc8jhi）=====
// 根因实证（用户 2026-11-17）：task-mw368ovj / task-mwkbm37s 两次 Worker 上报「本卡 touches 只含第一个
// 文件」，实际卡面均为多条——prompt 从未注入边界清单，Worker 只能凭描述猜/凭已改文件反推。
// 断言面：①多条逐条列出且顺序=声明顺序 ②空 touches（无声明）不注入 ③extraTouches 并入有效锁集并标注
// ④清单位于开工计划闸口段之前（先给边界，再要求报计划）⑤verifier 侧同补同一份边界 ⑥源码级单一事实源
// （清单口径=effectiveTouches，非裸 t.touches；与闸口 rpc.planGateApply 同源）。
test('buildWorkerPrompt: touches 边界清单注入（多条逐条列出 + 在开工计划闸口之前）；空 touches 不注入', () => {
  const t = mkTask({ id: 'tb1', touches: ['lib/core.mjs', 'test/core.test.mjs', 'lib/rpc.mjs'] })
  const p = core.buildWorkerPrompt(t)
  assert.match(p, /本卡 touches（允许改动的文件边界，越界会被闸口拦截）：/)
  // 完整清单逐条列出（声明顺序，一个路径一行）
  assert.match(p, /\n {2}- lib\/core\.mjs\n {2}- test\/core\.test\.mjs\n {2}- lib\/rpc\.mjs\n/)
  assert.ok(p.indexOf('本卡 touches（') < p.indexOf('开工计划闸口'), '边界清单在开工计划闸口段之前（先给边界，再要求报计划）')
  // 空 touches（无声明卡）→ 该段整段不注入（现状逐字不变）
  assert.doesNotMatch(core.buildWorkerPrompt(mkTask({ id: 'tb2' })), /本卡 touches（/)
  assert.doesNotMatch(core.buildWorkerPrompt(mkTask({ id: 'tb2b', touches: [] })), /本卡 touches（/)
  assert.doesNotMatch(core.buildWorkerPrompt(mkTask({ id: 'tb2c', touches: null })), /本卡 touches（/)
  // 单条同样列出（不是「只列第一条」也不是「不列」）
  assert.match(core.buildWorkerPrompt(mkTask({ id: 'tb2d', touches: ['a.mjs'] })), /\n {2}- a\.mjs\n/)
})

test('buildWorkerPrompt: 有效锁集含仲裁扩权 extraTouches（并入去重 + 标注）；不并 extraTouches 的裸 touches 口径已被反证', () => {
  const t = mkTask({ id: 'tb3', touches: ['lib/core.mjs', 'lib/rpc.mjs'], extraTouches: ['lib/rpc.mjs', 'lib/dispatch.mjs'] })
  const p = core.buildWorkerPrompt(t)
  assert.match(p, /\n {2}- lib\/core\.mjs\n {2}- lib\/rpc\.mjs\n {2}- lib\/dispatch\.mjs\n/) // touches 原序 + 新扩权，去重
  assert.match(p, /含仲裁扩权 extraTouches，已并入上述清单/)
  assert.equal((p.match(/- lib\/rpc\.mjs/g) || []).length, 1, '重复路径去重（effectiveTouches 语义）')
  // 反证：只有 extraTouches（touches 空）也算有边界——有效锁集非空即注入
  const p2 = core.buildWorkerPrompt(mkTask({ id: 'tb3b', touches: [], extraTouches: ['lib/z.mjs'] }))
  assert.match(p2, /\n {2}- lib\/z\.mjs\n/)
  assert.match(p2, /含仲裁扩权 extraTouches/)
})

test('buildVerifierPrompt: touches 边界清单同补（与 Worker 同一份有效锁集 + 改动范围基线句）；空 touches 不注入', () => {
  const t = mkTask({ id: 'tb4', status: 'verifying', touches: ['a.mjs', 'b.mjs'], extraTouches: ['c.mjs'] })
  const pv = core.buildVerifierPrompt(t)
  assert.match(pv, /本卡 touches（允许改动的文件边界，越界会被闸口拦截）：/)
  assert.match(pv, /\n {2}- a\.mjs\n {2}- b\.mjs\n {2}- c\.mjs\n/)
  assert.match(pv, /上述清单即改动范围基线：Worker 交付的 diff 概要应落在这些文件内，越界一律驳回。/)
  assert.doesNotMatch(core.buildVerifierPrompt(mkTask({ id: 'tb5', status: 'verifying' })), /本卡 touches（/)
  assert.doesNotMatch(core.buildVerifierPrompt(mkTask({ id: 'tb5b', status: 'verifying', touches: [] })), /本卡 touches（/)
})

test('touches 边界清单：两侧 prompt 同读 effectiveTouches 单一事实源（源码级；无声明卡零新增行）', () => {
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  const wBody = coreSrc.slice(coreSrc.indexOf('export function buildWorkerPrompt'), coreSrc.indexOf('export function buildVerifierPrompt'))
  const vBody = coreSrc.slice(coreSrc.indexOf('export function buildVerifierPrompt'), coreSrc.indexOf('export function buildHookPrompt'))
  assert.match(wBody, /touchesBoundaryText\(t\)/)
  assert.match(vBody, /touchesBoundaryText\(t\)/)
  // 单一事实源：清单口径=effectiveTouches（含 extraTouches；闸口 rpc.planGateApply 同读它），不读裸 t.touches
  const fnStart = coreSrc.indexOf('function touchesBoundaryText(t) {')
  assert.ok(fnStart > 0, 'helper 存在')
  const fnBody = coreSrc.slice(fnStart, coreSrc.indexOf('\n}', fnStart))
  assert.match(fnBody, /var eff = effectiveTouches\(t\)/)
  assert.match(fnBody, /if \(!eff\.length\) return ''/)          // 空 → 零注入（不注入空标题）
  assert.doesNotMatch(fnBody, /t\.touches/)                      // 不读裸 touches（口径唯一）
  // 规划闸口判定逻辑零改动（本卡边界：只改 prompt 注入）：planGateApply 仍只读 effectiveTouches
  const rpcSrc = readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8')
  const gate = rpcSrc.slice(rpcSrc.indexOf('function planGateApply'), rpcSrc.indexOf('// ===== 卡级 model / laneModels'))
  assert.match(gate, /var boundary = core\.effectiveTouches\(t\)/)
  assert.doesNotMatch(gate, /touchesBoundaryText/)
})

test('buildWorkerPrompt: 大文件交付纪律（write 主体+edit 续块）注入，verifier prompt 不注入（源码断言）', () => {
  const t = mkTask({ id: 'lf1' })
  const p = core.buildWorkerPrompt(t)
  assert.match(p, /大文件交付纪律/)
  assert.match(p, /单文件交付预估 >8KB（或 spec 含全量文案\/长代码）时，禁止单次 write 写入全量/)
  assert.match(p, /先 write 落主体骨架，再用 edit 追加续块（每块 ≤4KB）逐块落地/)
  // verifier prompt 不动（纪律只约束干活的 Worker）
  const pv = core.buildVerifierPrompt(t)
  assert.doesNotMatch(pv, /大文件交付纪律/)
  assert.doesNotMatch(pv, /每块 ≤4KB/)
  // 源码级：指引段写死在 buildWorkerPrompt 体内（切片边界到 buildVerifierPrompt 之前），不在 buildVerifierPrompt 体内
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  const wBody = coreSrc.slice(coreSrc.indexOf('export function buildWorkerPrompt'), coreSrc.indexOf('export function buildVerifierPrompt'))
  assert.ok(wBody.length > 500, 'buildWorkerPrompt 切片成功')
  assert.match(wBody, /大文件交付纪律/)
  assert.match(wBody, /每块 ≤4KB/)
  const vBody = coreSrc.slice(coreSrc.indexOf('export function buildVerifierPrompt'), coreSrc.indexOf('export function buildHookPrompt'))
  assert.doesNotMatch(vBody, /大文件交付纪律/)
})

test('buildWorkerPrompt: 前轮半成品提示——runs[] 有已落定 worker run 才出现（task-mvbeallq 残影治理②）', () => {
  // 有前轮已落定 worker run → 提示先 git status 盘点续作（残影被补停/池故障重派后工作区可能有半成品）
  const t1 = mkTask({ id: 'pr1', runs: [{ role: 'worker', id: 'c1', at: '2026-01-01T00:00:00Z', outcome: 'timeout/error', continuable: true }] })
  const p1 = core.buildWorkerPrompt(t1)
  assert.match(p1, /本卡有前轮 run 的痕迹——先 git status 看工作区有无未提交的半成品改动/)
  assert.match(p1, /能续作就在其基础上续作，别盲目从零推倒重来/)
  // 无前轮 run（runs 缺省/空数组）→ 不出现
  assert.doesNotMatch(core.buildWorkerPrompt(mkTask({ id: 'pr2' })), /前轮 run 的痕迹/)
  assert.doesNotMatch(core.buildWorkerPrompt(mkTask({ id: 'pr2b', runs: [] })), /前轮 run 的痕迹/)
  // 只有 verifier run → 不出现（只看 worker 痕迹）
  assert.doesNotMatch(core.buildWorkerPrompt(mkTask({ id: 'pr3', runs: [{ role: 'verifier', id: 'v1', outcome: 'completed' }] })), /前轮 run 的痕迹/)
  // 前轮 worker 仍 running（僵尸/在跑留档）→ 不出现（已落定才算痕迹）
  assert.doesNotMatch(core.buildWorkerPrompt(mkTask({ id: 'pr4', runs: [{ role: 'worker', id: 'c2', outcome: 'running' }] })), /前轮 run 的痕迹/)
  // 各种已落定结局都算痕迹（completed / incomplete / stale-closed / terminated）
  assert.match(core.buildWorkerPrompt(mkTask({ id: 'pr5', runs: [{ role: 'worker', id: 'c3', outcome: 'completed' }] })), /前轮 run 的痕迹/)
  assert.match(core.buildWorkerPrompt(mkTask({ id: 'pr6', runs: [{ role: 'worker', id: 'c4', outcome: 'incomplete' }] })), /前轮 run 的痕迹/)
  assert.match(core.buildWorkerPrompt(mkTask({ id: 'pr7', runs: [{ role: 'worker', id: 'c5', outcome: 'stale-closed' }] })), /前轮 run 的痕迹/)
  // verifier prompt 不含此提示（提示只进 Worker）
  assert.doesNotMatch(core.buildVerifierPrompt(t1), /前轮 run 的痕迹/)
})

// ===== 预研上下文段（瘦身分离形态，task-muvjs392）：笔记全文 + 文件清单，不含文件内容本体 =====
// 形态：### 主窗口调研笔记（全文 ≤8000 字符）\n…\n\n### 调研文件清单（- 路径:L起-L止 — 一句用途）
test('buildContextPackSection: 空清单返回空串', () => {
  assert.equal(core.buildContextPackSection([]), '')
  assert.equal(core.buildContextPackSection(null), '')
  assert.equal(core.buildContextPackSection(undefined), '')
})

test('parseContextFileEntry: 路径/锚点归一 + 可选「 — 一句用途」', () => {
  assert.deepEqual(core.parseContextFileEntry('src/a.js'), { path: 'src/a.js', file: 'src/a.js', usage: '' })
  assert.deepEqual(core.parseContextFileEntry('src/a.js:L2350-L2420'), { path: 'src/a.js:L2350-L2420', file: 'src/a.js', usage: '' })
  // 第二段 L 可省略 → 归一成 :L10-L20（清单里给 Worker 的行号形态统一）
  assert.deepEqual(core.parseContextFileEntry('src/a.js:L10-20'), { path: 'src/a.js:L10-L20', file: 'src/a.js', usage: '' })
  // 「 — 一句用途」（em dash 两侧空格）：用途与路径/锚点一起剥出来
  assert.deepEqual(core.parseContextFileEntry('lib/x.mjs:L112-L116 — 派发引擎锚点行段'), { path: 'lib/x.mjs:L112-L116', file: 'lib/x.mjs', usage: '派发引擎锚点行段' })
  assert.deepEqual(core.parseContextFileEntry('docs/a.md — 设计文档'), { path: 'docs/a.md', file: 'docs/a.md', usage: '设计文档' })
  // Windows 盘符 + 锚点 + 用途共存
  assert.deepEqual(core.parseContextFileEntry('C:\\w\\a.js:L100-L200 — 入口'), { path: 'C:\\w\\a.js:L100-L200', file: 'C:\\w\\a.js', usage: '入口' })
  // 非法锚点剥掉（不误导子代理去读空段）；空串安全
  assert.deepEqual(core.parseContextFileEntry('a.js:L0'), { path: 'a.js', file: 'a.js', usage: '' })
  assert.deepEqual(core.parseContextFileEntry(''), { path: '', file: '', usage: '' })
})

// ===== task-mwcjr8g5：无 L 锚点 + 逗号多段（epic 预检「路径全部不存在」全量误报根治的回归锁）=====
// 病例：真实批量写卡用不带 L 的 '路径:1-191'，旧 ANCHOR_TAIL 强制 ':L' 前缀 → 锚点剥不掉 → .file 含锚点原串
// → epicPrecheck L1645 拿含锚点串去 existsSync 必然 false → 全部条目误报不存在（反馈 n-mwc91ld6qayt，
// epic task-mwc8un2h 发布时 7 子卡全中）。
test('parseContextFileEntry: 无 L 锚点剥净（task-mwcjr8g5 病例原串回归锁）', () => {
  // 病例原串（one_ledger epic 实发条目）：锚点剥离 + 用途解析双正确
  assert.deepEqual(core.parseContextFileEntry('docs/政策原文目录.md:1-191 — 语料、规则映射与版本边界'), { path: 'docs/政策原文目录.md:L1-L191', file: 'docs/政策原文目录.md', usage: '语料、规则映射与版本边界' })
  assert.deepEqual(core.parseContextFileEntry('backend/app/core/law_coverage.py:1-170 — 法源反向索引与缺口'), { path: 'backend/app/core/law_coverage.py:L1-L170', file: 'backend/app/core/law_coverage.py', usage: '法源反向索引与缺口' })
  // 归一口径：不带 L 的 ':10-20' 归一成 ':L10-L20'（与带 L 形态一致——清单里给 Worker 的行号形态统一）
  assert.deepEqual(core.parseContextFileEntry('src/a.js:10-20'), { path: 'src/a.js:L10-L20', file: 'src/a.js', usage: '' })
  assert.deepEqual(core.parseContextFileEntry('src/a.js:2350'), { path: 'src/a.js:L2350', file: 'src/a.js', usage: '' })
  // 多段：from/to 取首段起点/末段终点，path 归一成单段区间 '首-末'（超集，中段不保留——见 parseAnchorPath 注释）
  assert.deepEqual(core.parseContextFileEntry('backend/app/core/rule_engine.py:90-180,2240-2674 — 判定链'), { path: 'backend/app/core/rule_engine.py:L90-L2674', file: 'backend/app/core/rule_engine.py', usage: '判定链' })
  // Windows 盘符 + 无 L 锚点共存（盘符冒号在最前不误匹配，尾部锚点照剥）
  assert.deepEqual(core.parseContextFileEntry('C:\\w\\a.js:100 — 入口'), { path: 'C:\\w\\a.js:L100', file: 'C:\\w\\a.js', usage: '入口' })
  // 边界语义（接受并写明）：真以「冒号+行号」收尾的文件名（极罕见，如 docs/2024:100）也会被当锚点剥掉
  assert.deepEqual(core.parseContextFileEntry('docs/2024:100'), { path: 'docs/2024:L100', file: 'docs/2024', usage: '' })
})

test('buildContextPackSection: 文件清单行（路径+行号+用途），不含内容本体', () => {
  const s = core.buildContextPackSection([
    { path: 'src/a.ts:L1-L40', usage: '状态机主循环' },
    { path: 'docs/b.md' },
  ])
  assert.match(s, /调研文件清单/); assert.match(s, /不要全量盲读/)
  assert.match(s, /- src\/a\.ts:L1-L40 — 状态机主循环/)
  assert.match(s, /- docs\/b\.md/)              // 无用途 → 只给路径行号
  // 条目上的老字段（content/truncated/meta/outline）一律不再被消费：正文绝不进清单
  const s2 = core.buildContextPackSection([
    { path: 'src/big.js:L2350-L2420', usage: '目标段', content: 'const LEGACY_BODY = 1', truncated: true, meta: '锚点行段：共 3800 行，已注入 L2350–L2420', outline: ['L12: export function foo()'] },
  ])
  assert.match(s2, /- src\/big\.js:L2350-L2420 — 目标段/)
  assert.doesNotMatch(s2, /LEGACY_BODY/)        // 文件内容本体不进 prompt
  assert.doesNotMatch(s2, /结构索引/)           // 不再附结构索引块
  assert.doesNotMatch(s2, /锚点行段：共 3800 行/) // 不再有读盘产出的 meta
})

test('buildContextPackSection: 裸字符串条目兼容（老调用方零改）+ 清单与笔记同现', () => {
  const s = core.buildContextPackSection(['src/x.js'], '结论：先改 A 再改 B')
  assert.match(s, /- src\/x\.js/)
  assert.match(s, /主窗口调研笔记/); assert.match(s, /结论：先改 A 再改 B/)
})

test('buildWorkerPrompt/buildVerifierPrompt: 预研清单进 prompt（笔记全文 + 清单行，不含文件内容本体）', () => {
  const pack = core.buildContextPackSection(
    [{ path: 'lib/core.mjs:L100-L140', usage: '清单组装与锚点归一', content: 'export function buildContextPackSection(files, notes) {' }],
    '根因：调研包随快照每轮重发 6×48.8K 字符'
  )
  const t = mkTask({ id: 'pk' })
  const pw = core.buildWorkerPrompt(t, pack)
  assert.match(pw, /### 主窗口调研笔记/); assert.match(pw, /根因：调研包随快照每轮重发 6×48\.8K 字符/)  // 笔记全文
  assert.match(pw, /- lib\/core\.mjs:L100-L140 — 清单组装与锚点归一/)                                 // 清单行（含行号+用途）
  assert.match(pw, /按需用 read 工具自行读取/)                                                       // 自取指引
  assert.doesNotMatch(pw, /export function buildContextPackSection/)                                 // 文件内容本体不在 prompt
  const pv = core.buildVerifierPrompt(t, pack)
  assert.match(pv, /- lib\/core\.mjs:L100-L140 — 清单组装与锚点归一/)
  assert.doesNotMatch(pv, /export function buildContextPackSection/)
  // 不传 pack 时不出现该段（无清单 parity：与注入迁移前逐字同形）
  assert.doesNotMatch(core.buildWorkerPrompt(t), /调研文件清单/)
  assert.doesNotMatch(core.buildVerifierPrompt(t), /调研文件清单/)
  assert.doesNotMatch(core.buildWorkerPrompt(t), /主窗口调研笔记/)
})

test('buildContextPackSection: {{ }} 插值净化（严格插值时代遗留口径，封闭变换）', () => {
  const s = core.buildContextPackSection([{ path: 'src/tpl.vue' }], '<div>{{ msg }}</div>')
  assert.doesNotMatch(s, /\{\{/)          // 不允许残留插值触发器
  assert.match(s, /\{ \{ msg \}\}/)        // 内容可读性保留
})

test('buildContextPackSection: 三连花括号（Python f-string）封闭净化', () => {
  // 真实事故：f"{{{lo}}}" 经 replace(/\{\{/g,'{ {') 变成 "{ {{lo}}}"——替换结果自己又造出 {{
  const s = core.buildContextPackSection([], 'quant = f"{{{lo}}}" + f"{{{lo},{hi}}}"')
  assert.doesNotMatch(s, /\{\{/)           // 净化必须是封闭变换
  assert.match(s, /\{ \{ \{lo\}\}\}/)      // 可读性保留
  // 五连括号 + 单括号混合
  const s2 = core.buildContextPackSection([], 'a{{{{{b}}}}}{c}{{d}}')
  assert.doesNotMatch(s2, /\{\{/)
})

test('buildContextPackSection: 笔记（思路/原始需求）注入 + 净化 + 清单同现', () => {
  const s = core.buildContextPackSection([{ path: 'a.js:L1-L9', usage: '入口' }], '用户原话：要做成{{可配置}}的')
  assert.match(s, /主窗口调研笔记/)
  assert.match(s, /用户原话：要做成\{ \{可配置\}\}的/)  // 笔记里的 {{}} 也被净化
  assert.match(s, /- a\.js:L1-L9 — 入口/)              // 清单行同时存在
})

test('buildContextPackSection: 仅笔记无文件也可注入（不出现清单段）', () => {
  const s = core.buildContextPackSection([], '思路：先改 A 再改 B')
  assert.match(s, /主窗口调研笔记/); assert.match(s, /先改 A 再改 B/)
  assert.doesNotMatch(s, /调研文件清单/)
  assert.equal(core.buildContextPackSection([], ''), '')
  assert.equal(core.buildContextPackSection(null, '  '), '')
})

test('注入迁移（task-muvjs392）：清单进首条 prompt，注入区块通道与认领机制全清零（源码级断言）', () => {
  const src = hostSrc()
  // ① 通道退役：不再注册 systemPrompt.context 动态注入段（Team 引导段 section 照旧在位）
  assert.doesNotMatch(src, /task-board:context-pack/)
  assert.doesNotMatch(src, /packByChild|pendingPacks/)
  assert.doesNotMatch(src, /sysPrompt\.context\(/)
  assert.match(src, /name: 'task-board:team-mode'/)
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  const idx = readFileSync(new URL('../index.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(idx, /packByChild|pendingPacks/)   // state 容器本体清零
  // ② 派发侧零读盘：不再读文件、不再切段/附索引、不再按会话工作区解析
  assert.doesNotMatch(dsp, /packByChild|pendingPacks|packNote/)
  assert.doesNotMatch(dsp, /ctx\.fs|fs\.readText|sliceLines|buildFileOutline/)
  // ③ 瘦身清单本体直接拼进 worker/verifier 两态 prompt（三态其余不变：hook 仍走 buildHookPrompt）
  assert.match(dsp, /buildWorkerPrompt\(t, pack, cfg\(dsnap\)\.feedbackEnabled\)/)
  assert.match(dsp, /buildVerifierPrompt\(t, pack, cfg\(dsnap\)\.verifyUserGuide\)/)
  assert.match(dsp, /buildHookPrompt\(t, role === 'hook-pre' \? 'pre' : 'post', kids\)/)
  // ④ readContextPack = 组装清单（不再 await 读盘）——派发点与 rpc 预览点都直接调用
  assert.match(dsp, /function readContextPack\(t\) \{/)
  assert.match(dsp, /return buildContextPackSection\(files, notes\.slice\(0, 8000\)\)/)
})

test('task_preview_context / preview-context：返回瘦身清单形态（笔记全文 + 清单行；无文件正文）', async () => {
  // 真实 readContextPack 出自 dispatch（组装清单，零 IO）：用最小 ctx/deps 造一份
  const dispatch = createDispatch(
    { effect: function () {}, get: function () { return null } },
    { knownSessions: {}, dispatchedEver: {}, badModels: {}, teamModeCache: {}, activeRuns: {} },
    {
      rt: async () => mkBoard([]), wt: async () => {}, mutateLocked: async (sid, fn) => fn(mkBoard([])), kickCycle: () => {},
      rootForSession: () => null, withTimeout: (p) => p, runsFor: () => ({}), feedbackOn: () => true,
      pushSysNote: () => {}, maybeNotify: () => {}, notifyTaskDone: () => {},
    })
  const h = mkRpcHandlers(mkBoard([]), { readContextPack: dispatch.readContextPack })
  const files = ['lib/core.mjs:L1-L60 — 清单组装与锚点归一', 'lib/dispatch.mjs']
  const r1 = await h.__tools['task_preview_context'].execute({ contextFiles: files, contextNotes: '结论：先改 A' })
  assert.equal(r1.ok, true); assert.equal(r1.empty, false)
  assert.match(r1.pack, /### 主窗口调研笔记/); assert.match(r1.pack, /结论：先改 A/)
  assert.match(r1.pack, /- lib\/core\.mjs:L1-L60 — 清单组装与锚点归一/)
  assert.match(r1.pack, /- lib\/dispatch\.mjs/)
  assert.doesNotMatch(r1.pack, /export function buildContextPackSection/)  // 正文不进预览（0.1.7 起不再读盘）
  const r2 = await h['preview-context']({ contextFiles: files })
  assert.equal(r2.ok, true); assert.equal(r2.filesCount, 2)
  assert.match(r2.pack, /- lib\/core\.mjs:L1-L60 — 清单组装与锚点归一/)
  assert.equal((await h['preview-context']({})).ok, false)  // 两样都不给 → 明确报错（既有口径）
})

test('派发接线：Worker 首条 prompt 带瘦身清单（笔记全文 + 清单行），不含文件内容本体', async () => {
  // 真跑一次 spawn（poolCycle → spawnOneShot → buildWorkerPrompt），捕获子代理实收 prompt。
  // ctx.fs 只给空对象：清单组装若还试图读盘会立刻炸——顺带锁定「IO 清零」。
  const t = mkTask({ id: 'c1', status: 'pending', touches: ['lib/core.mjs', 'lib/dispatch.mjs'], context: { files: ['lib/core.mjs:L100-L140 — 清单组装与锚点归一'], notes: '调研结论：走瘦身分离，文件正文由我自己 read' } })
  const h = mkHookDispatch(mkBoard([t]))
  await h.dispatch.poolCycle(FULL_SID)
  // Worker 默认走 continuable 路径（workerContinuable 缺省 true）：从 spawnedContinuable 取实收 prompt
  const w = h.spawnedContinuable.find((s) => s.label === 'worker:c1')
  assert.ok(w, 'Worker 已按真实派发路径 spawn（continuable）')
  assert.match(w.text, /### 主窗口调研笔记/); assert.match(w.text, /调研结论：走瘦身分离，文件正文由我自己 read/)  // 笔记全文
  assert.match(w.text, /### 调研文件清单/); assert.match(w.text, /- lib\/core\.mjs:L100-L140 — 清单组装与锚点归一/)        // 清单行
  assert.match(w.text, /按需用 read 工具自行读取，不要全量盲读/)                                                            // 自取指引
  assert.doesNotMatch(w.text, /export function buildContextPackSection/)                                                    // 文件内容本体不在 prompt
  assert.doesNotMatch(w.text, /通过「上下文注入」区提供/)                                                                    // 旧指引句已退役
  // touches 边界清单走真派发路径到达 Worker（task-mwkc8jhi 端到端：池 → spawnOneShot → 子代理实收 prompt）
  assert.match(w.text, /本卡 touches（允许改动的文件边界，越界会被闸口拦截）：/)
  assert.match(w.text, /\n {2}- lib\/core\.mjs\n {2}- lib\/dispatch\.mjs\n/)
})

// ===== 锚点行段解析（②，零依赖纯正则，Windows 盘符冒号不得误判）=====
test('parseAnchorPath: 无锚点原样返回', () => {
  assert.deepEqual(core.parseAnchorPath('src/a.js'), { file: 'src/a.js', from: null, to: null })
  assert.deepEqual(core.parseAnchorPath(''), { file: '', from: null, to: null })
  // 盘符无锚点：冒号在最前，不触发
  assert.deepEqual(core.parseAnchorPath('C:\\Users\\x\\a.js'), { file: 'C:\\Users\\x\\a.js', from: null, to: null })
})

test('parseAnchorPath: 单行与行段锚点', () => {
  assert.deepEqual(core.parseAnchorPath('src/a.js:L2350'), { file: 'src/a.js', from: 2350, to: null })
  assert.deepEqual(core.parseAnchorPath('src/a.js:L2350-L2420'), { file: 'src/a.js', from: 2350, to: 2420 })
  // 第二段 L 可省略
  assert.deepEqual(core.parseAnchorPath('src/a.js:L10-20'), { file: 'src/a.js', from: 10, to: 20 })
})

test('parseAnchorPath: Windows 盘符 + 锚点共存', () => {
  assert.deepEqual(core.parseAnchorPath('C:\\Users\\x\\a.js:L100-L200'), { file: 'C:\\Users\\x\\a.js', from: 100, to: 200 })
  assert.deepEqual(core.parseAnchorPath('D:/deepseek-work/b.mjs:L5'), { file: 'D:/deepseek-work/b.mjs', from: 5, to: null })
})

// task-mwcjr8g5：L 可省——':10-20' 与 ':L10-L20' 同权（旧正则强制 ':L'，无 L 形态整条不匹配 → 误报根源）
test('parseAnchorPath: L 可省（:10-20 / :10 与 :L 形态同权）', () => {
  assert.deepEqual(core.parseAnchorPath('src/a.js:2350-2420'), { file: 'src/a.js', from: 2350, to: 2420 })
  assert.deepEqual(core.parseAnchorPath('src/a.js:10'), { file: 'src/a.js', from: 10, to: null })
  // 第二段 L 可省（历史形态，零回归）
  assert.deepEqual(core.parseAnchorPath('src/a.js:L10-20'), { file: 'src/a.js', from: 10, to: 20 })
  // 中文路径剥净无乱码
  assert.deepEqual(core.parseAnchorPath('docs/政策原文目录.md:1-191'), { file: 'docs/政策原文目录.md', from: 1, to: 191 })
  // Windows 盘符 + 无 L 锚点：盘符冒号在最前，尾部锚点照剥
  assert.deepEqual(core.parseAnchorPath('C:\\x\\a.js:10'), { file: 'C:\\x\\a.js', from: 10, to: null })
})

// task-mwcjr8g5：逗号多段锚点（'backend/app/core/rule_engine.py:90-180,2240-2674' 实发形态）
test('parseAnchorPath: 逗号多段（from=首段起点、to=末段终点）', () => {
  assert.deepEqual(core.parseAnchorPath('backend/app/core/rule_engine.py:90-180,2240-2674'), { file: 'backend/app/core/rule_engine.py', from: 90, to: 2674 })
  // 段间 L 形态混写；三段；末段单行 → to=该行
  assert.deepEqual(core.parseAnchorPath('a.py:L90-L180,2240-2674'), { file: 'a.py', from: 90, to: 2674 })
  assert.deepEqual(core.parseAnchorPath('a.py:10-20,30-40,50'), { file: 'a.py', from: 10, to: 50 })
  assert.deepEqual(core.parseAnchorPath('a.py:90,2240'), { file: 'a.py', from: 90, to: 2240 })
  // 末段终点 < 首段起点（倒序多段）→ 沿用非法锚点口径剥掉（file 仍剥净，存在性预检不受影响）
  var r = core.parseAnchorPath('a.py:2240-2674,90-180')
  assert.equal(r.file, 'a.py'); assert.equal(r.from, null); assert.equal(r.invalidAnchor, true)
})

test('parseAnchorPath: 非法锚点剥掉并标记 invalidAnchor（调用方回退头部）', () => {
  var r1 = core.parseAnchorPath('a.js:L0')
  assert.equal(r1.file, 'a.js'); assert.equal(r1.from, null); assert.equal(r1.invalidAnchor, true)
  var r2 = core.parseAnchorPath('a.js:L5-L2')  // to < from
  assert.equal(r2.from, null); assert.equal(r2.invalidAnchor, true)
  // 完全不成形的尾巴（:Lab）不匹配锚点正则 → 按无锚点处理，路径原样保留
  var r3 = core.parseAnchorPath('a.js:Lab')
  assert.equal(r3.file, 'a.js:Lab'); assert.equal(r3.from, null); assert.equal(r3.invalidAnchor, undefined)
})

// ===== 按行切段（②，行号 1 起、from/to 皆含）=====
test('sliceLines: 正常切段', () => {
  var c = ['l1', 'l2', 'l3', 'l4', 'l5'].join('\n')
  var s = core.sliceLines(c, 2, 4)
  assert.equal(s.text, 'l2\nl3\nl4')
  assert.equal(s.totalLines, 5); assert.equal(s.injectedFrom, 2); assert.equal(s.injectedTo, 4)
  assert.equal(s.capped, false); assert.equal(s.invalid, false)
  // to 省略 → 到文末
  var s2 = core.sliceLines(c, 4, null)
  assert.equal(s2.text, 'l4\nl5'); assert.equal(s2.injectedTo, 5)
  // from 为 null → 全量（头部注入口径）
  var s3 = core.sliceLines(c, null)
  assert.equal(s3.text, c); assert.equal(s3.injectedFrom, 1); assert.equal(s3.injectedTo, 5)
})

test('sliceLines: 超界无效 / to 超尾收敛', () => {
  var c = ['l1', 'l2', 'l3'].join('\n')
  var bad = core.sliceLines(c, 99, null)
  assert.equal(bad.invalid, true); assert.equal(bad.text, ''); assert.equal(bad.totalLines, 3)
  assert.equal(core.sliceLines(c, 0, 2).invalid, true)   // from < 1
  assert.equal(core.sliceLines(c, 3, 2).invalid, true)   // to < from
  // to 写超了 → 收敛到文末，不算无效
  var ok = core.sliceLines(c, 2, 9999)
  assert.equal(ok.invalid, false); assert.equal(ok.injectedTo, 3); assert.equal(ok.text, 'l2\nl3')
})

test('sliceLines: 400 行段长上限', () => {
  var lines = []
  for (var i = 1; i <= 1000; i++) lines.push('row' + i)
  var s = core.sliceLines(lines.join('\n'), 1, null)
  assert.equal(s.capped, true); assert.equal(s.injectedFrom, 1); assert.equal(s.injectedTo, 400)
  assert.equal(s.text.split('\n').length, 400); assert.equal(s.totalLines, 1000)
  // 段内不超上限不标记
  var s2 = core.sliceLines(lines.join('\n'), 500, 600)
  assert.equal(s2.capped, false); assert.equal(s2.injectedTo, 600)
})

// ===== 结构索引（①④，逐行正则，宁可漏检不可误切）=====
test('buildFileOutline: JS 函数/类/箭头赋值', () => {
  var c = [
    'import os from "node:os"',
    'export function foo(a, b) {',
    '  return a + b',
    '}',
    'class Bar {',
    '}',
    'baz = async function () {}',
    'qux = async (x) => x',
    'const plain = 42',
    // 规格正则不含 var/let/const 前缀赋值形态——宁可漏检不可误切（var baz = ... 不入索引）
    'var prefixed = function () {}',
  ].join('\n')
  var o = core.buildFileOutline(c)
  assert.deepEqual(o, ['L2: export function foo(a, b) {', 'L5: class Bar {', 'L7: baz = async function () {}', 'L8: qux = async (x) => x'])
})

test('buildFileOutline: Markdown 标题 + 签名超 80 字符截断', () => {
  var longSig = 'function ' + 'a'.repeat(100) + '() {'
  var c = ['# 标题', '正文', '## 小节', '####### 七级不算标题', longSig].join('\n')
  var o = core.buildFileOutline(c)
  assert.equal(o[0], 'L1: # 标题'); assert.equal(o[1], 'L3: ## 小节')
  assert.equal(o.length, 3)  // 七级 # 不匹配；长签名收进来但截断
  assert.ok(o[2].startsWith('L5: function ')); assert.equal(o[2].length, 'L5: '.length + 81); assert.ok(o[2].endsWith('…'))
})

test('buildFileOutline: 40 条上限 + 省略标注', () => {
  var lines = []
  for (var i = 1; i <= 50; i++) lines.push('function f' + i + '() {}')
  var o = core.buildFileOutline(lines.join('\n'))
  assert.equal(o.length, 41)  // 40 条 + 1 条省略标注
  assert.equal(o[0], 'L1: function f1() {}')
  assert.equal(o[39], 'L40: function f40() {}')
  assert.match(o[40], /另有 10 条结构省略/)
  // 不超上限无省略标注
  var o2 = core.buildFileOutline(['function only() {}'].join('\n'))
  assert.deepEqual(o2, ['L1: function only() {}'])
})

// ===== 派发决策 =====
test('pickDispatch: 优先级排序 + 并发上限 + 排除项', () => {
  const tasks = [
    mkTask({ id: 'lo', priority: 'low', createdAt: '2026-01-02' }),
    mkTask({ id: 'hi', priority: 'critical', createdAt: '2026-01-03' }),
    mkTask({ id: 'claimed', claimedBy: 'someone' }),
    mkTask({ id: 'manual', assignMode: 'manual' }),
    mkTask({ id: 'direct', pipeline: 'direct' }),
    mkTask({ id: 'esc', escalation: { question: 'q' } }),
  ]
  const d = mkBoard(tasks)
  const r = core.pickDispatch(d, 3, 0, null)
  assert.deepEqual(r.pendings.map(t => t.id), ['hi', 'lo']) // critical 优先，claimed/manual/direct/escalation 全排除
  assert.equal(r.verifs.length, 0) // capV=0
  const r2 = core.pickDispatch(d, 1, 0, null)
  assert.equal(r2.pendings.length, 1) // cap 生效
})

test('pickDispatch: 依赖未满足不派发', () => {
  const dep = mkTask({ id: 'dep', status: 'in-progress' })
  const t = mkTask({ id: 'w8', dependsOn: ['dep'] })
  const r = core.pickDispatch(mkBoard([dep, t]), 5, 0, null)
  assert.equal(r.pendings.length, 0)
  dep.status = 'resolved'
  const r2 = core.pickDispatch(mkBoard([dep, t]), 5, 0, null)
  assert.equal(r2.pendings.length, 1)
})

test('pickDispatch: verifying 只派 full 档，排除 escalation 和忙中', () => {
  const tasks = [
    mkTask({ id: 'vf', status: 'verifying', pipeline: 'full' }),
    mkTask({ id: 'vw', status: 'verifying', pipeline: 'work' }),
    mkTask({ id: 've', status: 'verifying', pipeline: 'full', escalation: { question: 'q' } }),
    mkTask({ id: 'vb', status: 'verifying', pipeline: 'full' }),
  ]
  const r = core.pickDispatch(mkBoard(tasks), 0, 5, { vb: true })
  assert.deepEqual(r.verifs.map(t => t.id), ['vf']) // work 档不派审、escalation 不派、忙中不派
})

test('pickDispatch: verifying spawn-pending 占位不重复派发（防双 Verifier）', () => {
  const tasks = [
    mkTask({ id: 'vp', status: 'verifying', pipeline: 'full', verifierRun: 'spawn-pending' }),
    mkTask({ id: 'vd', status: 'verifying', pipeline: 'full', verifierRun: '12345' }), // 有真实 run id 但 run 已死（崩溃恢复场景）→ 应重派
    mkTask({ id: 'vn', status: 'verifying', pipeline: 'full' }), // 从未派发 → 应派
  ]
  const r = core.pickDispatch(mkBoard(tasks), 0, 5, null)
  assert.deepEqual(r.verifs.map(t => t.id), ['vd', 'vn'])
  // 占位 + 忙中双重排除
  const r2 = core.pickDispatch(mkBoard(tasks), 0, 5, { vd: true })
  assert.deepEqual(r2.verifs.map(t => t.id), ['vn'])
})

test('pickDispatch: verifying 卡 assignMode=manual（hold 停派）不进 Verifier 候选，auto/缺省照常', () => {
  // task-mw0dken8：hold 停派之前只闸 worker 候选（pendings），verifier 候选漏闸 →
  // terminate verifier + hold 后 poolCycle 2 秒自动补派新 verifier（本体板 task-mw0awvvt-1 实证）。
  const implicit = mkTask({ id: 'vn', status: 'verifying', pipeline: 'full' })
  delete implicit.assignMode // 缺省（老卡无该字段）必须照常可派
  const tasks = [
    mkTask({ id: 'vm', status: 'verifying', pipeline: 'full', assignMode: 'manual' }),
    mkTask({ id: 'va', status: 'verifying', pipeline: 'full', assignMode: 'auto' }),
    implicit,
  ]
  const r = core.pickDispatch(mkBoard(tasks), 0, 5, null)
  assert.deepEqual(r.verifs.map(t => t.id), ['va', 'vn']) // manual 排除；auto/缺省照常（无 hold 语义回归锁）
})

test('pickDispatch: frozen（裁决挂起冻结）不参与任何自动派发', () => {
  const tasks = [
    mkTask({ id: 'fz', frozen: true }), // pending 冻结 → 不派 Worker
    mkTask({ id: 'nz' }), // 普通 pending → 应派
    mkTask({ id: 'fv', status: 'verifying', pipeline: 'full', frozen: true }), // verifying 冻结 → 不派 Verifier
    mkTask({ id: 'nv', status: 'verifying', pipeline: 'full' }), // 普通 verifying → 应派
  ]
  const r = core.pickDispatch(mkBoard(tasks), 5, 5, null)
  assert.deepEqual(r.pendings.map(t => t.id), ['nz'])
  assert.deepEqual(r.verifs.map(t => t.id), ['nv'])
  // 解冻（unfreeze-task 清 frozen）后立即恢复可派发
  delete tasks[0].frozen; delete tasks[2].frozen
  const r2 = core.pickDispatch(mkBoard(tasks), 5, 5, null)
  assert.deepEqual(r2.pendings.map(t => t.id).sort(), ['fz', 'nz'])
  assert.deepEqual(r2.verifs.map(t => t.id).sort(), ['fv', 'nv'])
})

// ===== 容器卡结构性排除（epic 占 worker 槽根修，用户实证：maxWorkers=3 时一张 =====
// pipeline=full 的 epic 被派出占槽、已就绪任务空等——此前只靠 pipeline=direct 口头约定）=====
test('pickDispatch: 有子任务的容器卡（epic）结构性不进派发候选，与 pipeline 无关', () => {
  const epi = mkTask({ id: 'epic', pipeline: 'full' })        // 手滑建 full 档 epic（缺省管线，未传 direct）
  const c1 = mkTask({ id: 'c1', parentId: 'epic' })
  const solo = mkTask({ id: 'solo' })                          // 无子任务普通卡照常派发（防回归）
  const r = core.pickDispatch(mkBoard([epi, c1, solo]), 5, 0, null)
  assert.deepEqual(r.pendings.map(t => t.id).sort(), ['c1', 'solo']) // epic 被排除，子任务与普卡照派
  // 子任务口径含已归档（与 childStats 同源：parentId 仍指向即算容器）——全归档的 epic 也不复活进池
  const e2 = mkTask({ id: 'e2', pipeline: 'full' })
  const k1 = mkTask({ id: 'k1', parentId: 'e2', status: 'archived' })
  assert.deepEqual(core.pickDispatch(mkBoard([e2, k1]), 5, 0, null).pendings.map(t => t.id), [])
})

test('pickDispatch: 容器卡排除只挡 Worker 派发——epic 收口转 verifying 后 Verifier 派发不受影响', () => {
  // 既有正确行为：子任务全了结后 epic 转 verifying，派 Verifier 验收是真跑（verifs 分支不动）
  const epi = mkTask({ id: 'epic', status: 'verifying', pipeline: 'full' })
  const c1 = mkTask({ id: 'c1', parentId: 'epic', status: 'resolved' })
  const c2 = mkTask({ id: 'c2', parentId: 'epic', status: 'archived' })
  const r = core.pickDispatch(mkBoard([epi, c1, c2]), 0, 5, null)
  assert.deepEqual(r.verifs.map(t => t.id), ['epic'])
})

// ===== touches 文件级排他：glob 最小匹配器 =====
test('patOverlap: 完全相同路径冲突 + 归一化（\\ → /、去 ./ 前缀与尾 /）', () => {
  assert.equal(core.patOverlap('src/a.js', 'src/a.js'), true)
  assert.equal(core.patOverlap('src\\a.js', 'src/a.js'), true)   // 反斜杠归一化
  assert.equal(core.patOverlap('./src/a.js', 'src/a.js'), true) // ./ 前缀
  assert.equal(core.patOverlap('src/', 'src'), true)            // 尾 / 归一化
  assert.equal(core.patOverlap('src/a.js', 'src/b.js'), false)
  // 空/非字符串不冲突（脏声明不该误拦一切）
  assert.equal(core.patOverlap('', 'src/a.js'), false)
  assert.equal(core.patOverlap(null, 'src/a.js'), false)
  assert.equal(core.patOverlap(undefined, 'a.js'), false)
})

test('patOverlap: dir/** 目录覆盖（含两侧都 /** 时前缀互相包含）', () => {
  assert.equal(core.patOverlap('src/**', 'src/a.js'), true)
  assert.equal(core.patOverlap('src/a.js', 'src/**'), true)          // 对称
  assert.equal(core.patOverlap('src/**', 'src/deep/nested/b.js'), true)
  assert.equal(core.patOverlap('src/**', 'src2/a.js'), false)        // 前缀必须带 /
  assert.equal(core.patOverlap('src/**', 'lib/a.js'), false)
  assert.equal(core.patOverlap('src/**', 'src2/**'), false)
  assert.equal(core.patOverlap('src/**', 'src/**'), true)
  assert.equal(core.patOverlap('src/sub/**', 'src/**'), true)        // 前缀互相包含
  assert.equal(core.patOverlap('**/*.js', 'src/a.js'), false)        // '*.js' 只按扩展名后缀匹配，不展开目录通配
  assert.equal(core.patOverlap('**/*.js', 'src/a.ts'), false)
  assert.equal(core.patOverlap('**/lib/**', '**/lib/core.mjs'), true) // 复合 glob 的 dir 段（一侧是另一侧前缀）
})

test('patOverlap: *.ext 后缀（两侧 *.ext 比扩展名；*.ext vs 具体文件看 endsWith）', () => {
  assert.equal(core.patOverlap('*.js', 'src/a.js'), true)
  assert.equal(core.patOverlap('src/a.js', '*.js'), true)
  assert.equal(core.patOverlap('*.js', 'a.js'), true)
  assert.equal(core.patOverlap('*.js', '*.js'), true)
  assert.equal(core.patOverlap('*.js', '*.ts'), false)
  assert.equal(core.patOverlap('*.js', 'src/a.ts'), false)  // 扩展名不同 → 不冲突
  assert.equal(core.patOverlap('*.jsx', 'src/a.js'), false) // 后缀比对是整段（'a.js' 不以 '.jsx' 结尾）
})

test('patOverlap: 裸文件名（无 /）只与另一侧 basename 相等才算冲突', () => {
  assert.equal(core.patOverlap('index.mjs', 'index.mjs'), true)
  assert.equal(core.patOverlap('a/core.mjs', 'core.mjs'), false) // 具体路径不参与裸名规则
  assert.equal(core.patOverlap('core.mjs', 'a/core.mjs'), false)
  assert.equal(core.patOverlap('src/a.js', 'lib/a.js'), false)   // 同 basename 不同目录
  assert.equal(core.patOverlap('src/a.js', 'src/lib'), false)    // 含 / 时只比目录包含（'src/a.js' 不在 'src/lib/' 下）
})

test('touchesConflict: 与锁持有者逐条比对，返回冲突持有者 id', () => {
  const holds = [
    { id: 'h1', touches: ['src/**'] },
    { id: 'h2', touches: ['docs/x.md'] },
  ]
  assert.deepEqual(core.touchesConflict({ id: 'w1', touches: ['src/a.js'] }, holds), ['h1'])
  assert.deepEqual(core.touchesConflict({ id: 'w2', touches: ['lib/a.js'] }, holds), [])
  assert.deepEqual(core.touchesConflict({ id: 'w3', touches: ['docs/x.md', 'src/b.js'] }, holds), ['h1', 'h2'])
  assert.deepEqual(core.touchesConflict({ id: 'w4' }, holds), [])          // 没声明 touches = 不参与排他
  assert.deepEqual(core.touchesConflict({ id: 'h1', touches: ['src/a.js'] }, holds), []) // 不和自己冲突
})

// ===== 开工计划闸口（task-mvneoyba）：计划清单解析 / 单向覆盖判定 / 越界比对 =====
test('parsePlanFiles: 前缀识别（全角/半角冒号），非前缀返回 null', () => {
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs'), ['lib/core.mjs'])
  assert.deepEqual(core.parsePlanFiles('计划改动:lib/core.mjs'), ['lib/core.mjs'])   // 半角冒号
  assert.equal(core.parsePlanFiles('里程碑一：骨架已落地'), null)                       // 普通进展
  assert.equal(core.parsePlanFiles(''), null)
  assert.equal(core.parsePlanFiles(null), null)
  assert.equal(core.parsePlanFiles(undefined), null)
  assert.equal(core.parsePlanFiles('x计划改动：lib/core.mjs'), null)                   // 前缀必须行首
})

test('parsePlanFiles: 换行/逗号/分号分隔 + normTouch 归一（反斜杠、./ 前缀、尾 /）+ 去重', () => {
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs\ntest/core.test.mjs'), ['lib/core.mjs', 'test/core.test.mjs'])
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs，test/core.test.mjs'), ['lib/core.mjs', 'test/core.test.mjs']) // 中文逗号
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs, test/core.test.mjs; lib/rpc.mjs'), ['lib/core.mjs', 'test/core.test.mjs', 'lib/rpc.mjs'])
  assert.deepEqual(core.parsePlanFiles('计划改动：./lib/core.mjs\nlib\\rpc.mjs\nlib/'), ['lib/core.mjs', 'lib/rpc.mjs', 'lib']) // 归一
  assert.deepEqual(core.parsePlanFiles('计划改动：./lib/core.mjs\nlib\\core.mjs'), ['lib/core.mjs']) // 归一后去重
  assert.deepEqual(core.parsePlanFiles('计划改动：\n- lib/core.mjs\n* test/x.mjs'), ['lib/core.mjs', 'test/x.mjs']) // markdown 列表符
  assert.deepEqual(core.parsePlanFiles('计划改动：`lib/core.mjs`、`test/x.mjs`'), ['lib/core.mjs', 'test/x.mjs'])   // 行内代码反引号
  assert.deepEqual(core.parsePlanFiles('计划改动：'), [])                               // 有前缀无路径
  assert.deepEqual(core.parsePlanFiles('计划改动：\n\n'), [])
})

// 行尾注释剥离（task-mvnrtpxo，task-mvnnkv7x-2 误报实证：「path（L663 语义注释）」整行被当路径 → 假越界）
test('parsePlanFiles: 剥行尾注释——全角/半角括号尾巴 + 「 — 」说明尾巴；裸路径不受影响；剥光空串丢弃', () => {
  // 全角括号注释（task-mvnnkv7x-2 实证形态）：剥尾后正确归一，与 touches 逐字相同不再误报
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs（L75-L91 计划闸口解析器）'), ['lib/core.mjs'])
  // 半角括号注释
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs (L663 语义注释)'), ['lib/core.mjs'])
  // 括号前无空白也剥
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs（注释）\ntest/core.test.mjs(断言)'), ['lib/core.mjs', 'test/core.test.mjs'])
  // 行内「 — 」说明尾巴（与 contextFiles 条目写法同款的用途后缀）
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs — 解析器现状'), ['lib/core.mjs'])
  // 注释剥离发生在归一之前：带注释的 ./ 前缀与反斜杠形态同样归一去重
  assert.deepEqual(core.parsePlanFiles('计划改动：./lib/core.mjs（注释）\nlib\\core.mjs'), ['lib/core.mjs'])
  // 裸路径行不受影响（无括号无破折号时行为与旧版完全一致）
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs\ntest/core.test.mjs'), ['lib/core.mjs', 'test/core.test.mjs'])
  // 剥光后空串条目被丢弃（整行都是注释），其余条目保留
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs\n（整行都是注释）\ntest/core.test.mjs'), ['lib/core.mjs', 'test/core.test.mjs'])
  assert.deepEqual(core.parsePlanFiles('计划改动：（只有注释）'), [])
  // 混合：markdown 列表符 + 行内代码 + 注释 叠加
  assert.deepEqual(core.parsePlanFiles('计划改动：\n- `lib/core.mjs`（闸口）\n* test/x.mjs — 断言'), ['lib/core.mjs', 'test/x.mjs'])
  // 下游联动：剥离后的计划与 touches 逐字比对不再假越界（planOutsideTouches 口径）
  assert.deepEqual(core.planOutsideTouches(['lib/core.mjs'], core.parsePlanFiles('计划改动：lib/core.mjs（L75-L91 语义注释）')), [])
})

// 像路径判定（task-mvqfl7in，n-mvqfiofr0kt9 误报实证：注释剥离只救带括号/破折号的说明行，
// 无路径特征的纯散文行仍整行被当文件参与 touches 比对 → 假越界警示，Worker 被迫改纯路径清单才过）
test('parsePlanFiles: 像路径判定——纯散文行直接丢弃；路径行/裸扩展名行/反斜杠行/尾斜杠行不受影响；混合清单只留路径；全散文=空清单重报语义', () => {
  // 纯散文行（无 / 无 \ 无扩展名）不进清单——昨天的实证误报形态：说明文字整行被当文件比对
  assert.deepEqual(core.parsePlanFiles('计划改动：这是一段纯说明文字'), [])
  assert.deepEqual(core.parsePlanFiles('计划改动：\n- 调研文件清单\n- 只动解析不动闸口比对'), [])
  // 裸扩展名行（无 / 但以代码扩展名结尾）不受影响——像路径判定或一条件的扩展名分支（宽正则）
  assert.deepEqual(core.parsePlanFiles('计划改动：README.md'), ['README.md'])
  assert.deepEqual(core.parsePlanFiles('计划改动：plan.mjs、CHANGELOG.md'), ['plan.mjs', 'CHANGELOG.md'])
  // Windows 反斜杠目录行（无扩展名，归一前含分隔符证据）不受影响——判定在归一前做
  assert.deepEqual(core.parsePlanFiles('计划改动：D:\\deepseek-work\\lib'), ['D:/deepseek-work/lib'])
  // 尾部斜杠目录行（`lib/` 归一为裸目录名）不受影响——分隔符证据在归一前，与既有归一断言同口径
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/'), ['lib'])
  // 混合清单：散文行丢弃、路径行保留，保序去重
  assert.deepEqual(core.parsePlanFiles('计划改动：\n- 调研文件清单\n- lib/core.mjs\n- 闸口解析补刀\n- lib/core.mjs'), ['lib/core.mjs'])
  // 误报直接复现：路径行+散文行同报，散文行不再触发假越界
  assert.deepEqual(core.planOutsideTouches(['lib/core.mjs'], core.parsePlanFiles('计划改动：lib/core.mjs（语义注释）\n这是一段纯说明文字')), [])
  // 全散文条目全被丢光 = 空数组 → 调用方既有「有前缀但零路径」重报提示语义（rpc.mjs planGateApply 空清单分支）
  assert.deepEqual(core.planOutsideTouches(['lib/**'], core.parsePlanFiles('计划改动：\n- 纯说明行一\n- 纯说明行二')), [])
})

// 像路径判定收紧（task-mvr44s0y，n-mvqfiofr0kt9 追加样本）：全角标点拆段 + 含路径碎片散文段两类残留根治
test('parsePlanFiles: 收紧——全角分隔长说明段不进清单；含路径碎片的散文段整条丢弃（选定语义：取前缀或丢弃二选一取丢弃）；路径优先混合行截到路径前缀；引号包裹路径含空格不受影响', () => {
  // ① 全角标点拆段（n-mvqfiofr0kt9 追加样本）：中文逗号分隔的长说明段（散文在前、路径碎片在后）整段不进清单
  assert.deepEqual(core.parsePlanFiles('计划改动：本次重构 lib/core.mjs 的 parsePlanFiles，补全测试断言，顺带更新 README'), [])
  assert.deepEqual(core.parsePlanFiles('计划改动：修复 lib/core.mjs 的解析，更新 test/x.mjs 的断言'), [])
  // 全散文 = 空数组 → rpc.mjs 既有「未解析到路径 → 重报提示」自纠正语义
  assert.deepEqual(core.planOutsideTouches(['lib/**'], core.parsePlanFiles('计划改动：已完成调研，计划只动解析器，比对逻辑不动')), [])
  // 混合清单：全角分隔散文段丢弃、正常路径行保留
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs\n修 parsePlanFiles 的解析，补全测试断言，更新 README'), ['lib/core.mjs'])
  // ② 含路径碎片的散文段（n-mvqfiofr0kt9 追加样本）：说明在前、路径碎片在中 → 整条丢弃（选定语义锁死）
  assert.deepEqual(core.parsePlanFiles('计划改动：故障层复用 test/helpers/fault-provider.mjs 可变目录'), [])
  // 全角标点粘连散文（无空格）同理丢弃——截断类含全角冒号
  assert.deepEqual(core.parsePlanFiles('计划改动：故障层：复用test/helpers/fault-provider.mjs'), [])
  // 路径优先混合行：「路径+空格+说明」「路径+全角标点+说明」截到首个空白/全角标点前的路径前缀
  assert.deepEqual(core.parsePlanFiles('计划改动：test/helpers/fault-provider.mjs 故障层可变目录复用点'), ['test/helpers/fault-provider.mjs'])
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs—解析器'), ['lib/core.mjs'])
  // 截出的路径前缀参与 touches 比对：散文段不触发假越界，路径前缀正常判定
  assert.deepEqual(core.planOutsideTouches(['test/helpers/**'], core.parsePlanFiles('计划改动：test/helpers/fault-provider.mjs 故障层可变目录')), [])
  assert.deepEqual(core.planOutsideTouches(['lib/**'], core.parsePlanFiles('计划改动：lib/core.mjs 修复点，test/x.mjs 另行处理')), ['test/x.mjs'])
  // 引号包裹路径含空格不受影响（「除非引号包裹」例外分支：取首对反引号内容）
  assert.deepEqual(core.parsePlanFiles('计划改动：`my docs/a b.md`（注释）'), ['my docs/a b.md'])
})

// 解析伪影收紧 + 扩权边界正向锁（task-mvtz2jjq，n-mvtejrusnhi6 生产双病案）：「仲裁 expandTouches
// 放行后重派仍被拦」的真凶不是闸口不认 extraTouches（rpc.mjs 早已读 effectiveTouches），而是
// parsePlanFiles 的两类解析伪影被误判路径、残片永远不在边界内 → 二次拦截。
test('parsePlanFiles: 伪影判非路径（正则残片 + 含半角斜杠的中文散文片）；既有真路径零回归；effectiveTouches 正向锁', () => {
  // ① 正则/代码残片（生产实证片段）：以 '/' 开头且其后含 '(' 或 '\' 转义 → 非路径
  assert.deepEqual(core.parsePlanFiles('计划改动：/if \\(isHungKillFailure(x)\\)/ 判定点'), [])
  // 哨兵证据必须在「首空白截断」前采：截断后只剩 '/if'（旧判定含 '/' 即入选 → 假越界），同行真路径仍保留
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs\n/if \\(isHungKillFailure(x)\\)/ 判定点'), ['lib/core.mjs'])
  assert.deepEqual(core.planOutsideTouches(['lib/**'], core.parsePlanFiles('计划改动：/if \\(isHungKillFailure(x)\\)/ 判定点')), [])
  // ② 含半角斜杠的中文散文片（生产实证片段）：含 CJK 但无 ASCII 扩展名结尾的 token 判非路径
  //（task-mw147o79 起是 CJK 分级判定——带扩展名的中文真路径入选，见下方「CJK 分级」test）
  assert.deepEqual(core.parsePlanFiles('计划改动：调用点/接线断言仍锁'), [])
  assert.deepEqual(core.parsePlanFiles('计划改动：调用点/接线断言仍锁 —— 说明'), [])
  assert.deepEqual(core.planOutsideTouches(['lib/**'], core.parsePlanFiles('计划改动：调用点/接线断言仍锁')), [])
  // 混合清单：残片丢弃、真路径保序去重（与既有收紧断言同口径）
  assert.deepEqual(core.parsePlanFiles('计划改动：\n- 调用点/接线断言仍锁\n- lib/core.mjs\n- /if \\(x\\)/ 残片'), ['lib/core.mjs'])
  // ③ 既有真路径零回归：相对/裸扩展名/绝对/反斜杠/尾斜杠 全不受影响
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs'), ['lib/core.mjs'])
  assert.deepEqual(core.parsePlanFiles('计划改动：README.md、plan.mjs'), ['README.md', 'plan.mjs'])
  assert.deepEqual(core.parsePlanFiles('计划改动：/usr/local/lib/x.mjs'), ['/usr/local/lib/x.mjs'])
  assert.deepEqual(core.parsePlanFiles('计划改动：D:\\deepseek-work\\lib'), ['D:/deepseek-work/lib'])
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/'), ['lib'])
  // ④ 正向锁：有效边界 = touches ∪ extraTouches → 扩权文件过闸（闸口全链就是这条组合：
  // rpc.planGateApply = core.effectiveTouches → core.parsePlanFiles → core.planOutsideTouches）
  var tArb = { id: 'task-arb', touches: ['src/a.mjs'], extraTouches: ['src/extra.mjs'] }
  var planArb = core.parsePlanFiles('计划改动：src/a.mjs\nsrc/extra.mjs')
  assert.deepEqual(planArb, ['src/a.mjs', 'src/extra.mjs'])
  assert.deepEqual(core.effectiveTouches(tArb), ['src/a.mjs', 'src/extra.mjs'])
  assert.deepEqual(core.planOutsideTouches(core.effectiveTouches(tArb), planArb), [], '扩权文件在有效边界内 → 零越界（扩权即边界）')
  // 反证：不并 extraTouches 时报越界——证明这条锁真在钉 effectiveTouches（否则断言恒真无意义）
  assert.deepEqual(core.planOutsideTouches(tArb.touches, planArb), ['src/extra.mjs'])
})

// CJK 判定分级（task-mw147o79，n-mw0m55m6v5bg ontology 板实证：纯中文路径「原型/规则管理/规则管理
// 控制台-v1.html」planGate.files 恒 0，同号 question 换 5 种格式全灭）：v1.9.2 的 CJK 一刀切改成
// 「含 CJK 的 token 必须带 ASCII 扩展名结尾才算路径」——中文文件名真路径（必带 .html/.py/.mjs 等）
// 恢复入选，无扩展名的中文散文片继续拒；ASCII 路径判定与 frag 残片哨兵逐字不变。
test('parsePlanFiles: CJK 分级——含中文但带 ASCII 扩展名的真路径入选（5 格式 + 反斜杠 + 裸文件名）；无扩展名的中文散文片/全角括号散文/正则残片继续拒；闸口机器比对恢复', () => {
  var zh = '原型/规则管理/规则管理控制台-v1.html'
  // ① ontology 板实证的 5 种上报格式全部入选：同行冒号后缀 / 换行纯路径 / 反斜杠 / 破折号 bullet / 带说明后缀
  assert.deepEqual(core.parsePlanFiles('计划改动：原型/规则管理/规则管理控制台-v1.html（R3 控制台）'), [zh])
  assert.deepEqual(core.parsePlanFiles('计划改动：\n原型/规则管理/规则管理控制台-v1.html'), [zh])
  assert.deepEqual(core.parsePlanFiles('计划改动：原型\\规则管理\\规则管理控制台-v1.html'), [zh])   // Windows 形态 → 归一
  assert.deepEqual(core.parsePlanFiles('计划改动：\n- 原型/规则管理/规则管理控制台-v1.html'), [zh])  // markdown bullet
  assert.deepEqual(core.parsePlanFiles('计划改动：原型/规则管理/规则管理控制台-v1.html — R3 净化'), [zh])
  assert.deepEqual(core.parsePlanFiles('计划改动：原型/规则管理/规则管理控制台-v1.html 说明文字'), [zh])
  // ② 中文裸文件名（无分隔符、带 ASCII 扩展名）同样入选
  assert.deepEqual(core.parsePlanFiles('计划改动：规则管理控制台-v1.html'), ['规则管理控制台-v1.html'])
  assert.deepEqual(core.parsePlanFiles('计划改动：规则管理.py、控制台.md'), ['规则管理.py', '控制台.md'])
  // ③ 回归锁：无扩展名的中文散文片（有斜杠无扩展名）继续拒——v1.9.2 病例语义不退化
  assert.deepEqual(core.parsePlanFiles('计划改动：调用点/接线断言仍锁'), [])
  assert.deepEqual(core.parsePlanFiles('计划改动：调用点/接线断言仍锁 —— 说明'), [])
  assert.deepEqual(core.parsePlanFiles('计划改动：合规重报/闸口放行'), [])
  // ④ 全角括号散文（截断后只剩中文首词，无分隔符无扩展名）继续拒
  assert.deepEqual(core.parsePlanFiles('计划改动：调用点（含断言）'), [])
  assert.deepEqual(core.parsePlanFiles('计划改动：（含断言）'), [])
  // ⑤ 正则/代码残片继续拒（frag 残片哨兵不动）
  assert.deepEqual(core.parsePlanFiles('计划改动：/if \\(isHungKillFailure(x)\\)/ 判定点'), [])
  // 混合清单：中文真路径与 ASCII 路径都留，散文片/残片丢弃，保序
  assert.deepEqual(core.parsePlanFiles('计划改动：\n- 调用点/接线断言仍锁\n- 原型/规则管理/规则管理控制台-v1.html\n- lib/core.mjs\n- /if \\(x\\)/ 残片'),
    [zh, 'lib/core.mjs'])
  // ⑥ ASCII 路径既有语义零回归（分隔符或扩展名任一即可；无扩展名的 ASCII 目录仍入选）
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs'), ['lib/core.mjs'])
  assert.deepEqual(core.parsePlanFiles('计划改动：README.md、plan.mjs'), ['README.md', 'plan.mjs'])
  assert.deepEqual(core.parsePlanFiles('计划改动：/usr/local/lib/x.mjs'), ['/usr/local/lib/x.mjs'])
  assert.deepEqual(core.parsePlanFiles('计划改动：D:\\deepseek-work\\lib'), ['D:/deepseek-work/lib'])
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/'), ['lib'])
  assert.deepEqual(core.parsePlanFiles('计划改动：这是一段纯说明文字'), [])
  // ⑦ 闸口集成（rpc.planGateApply = effectiveTouches → parsePlanFiles → planOutsideTouches）：
  // 中文路径在 touches 内 → outside 空；不在 → outside 正确点名（机器比对对中文路径恢复工作）
  var tZh = { id: 'task-zh', touches: ['原型/规则管理/规则管理控制台-v1.html'] }
  var planZh = core.parsePlanFiles('计划改动：原型/规则管理/规则管理控制台-v1.html（R3 控制台）')
  assert.deepEqual(planZh, [zh])
  assert.deepEqual(core.planOutsideTouches(core.effectiveTouches(tZh), planZh), [])
  assert.deepEqual(core.planOutsideTouches(['原型/规则管理/规则管理控制台-v2.html'], planZh), [zh])
  // 中文目录锁同口径覆盖（touchCovers 覆盖规则不动，'原型/规则管理/**' 盖具体文件）
  assert.deepEqual(core.planOutsideTouches(['原型/规则管理/**'], planZh), [])
  // 反证：越界判定确实在跑（否则上行恒真无意义）
  assert.deepEqual(core.planOutsideTouches(['其他目录/**'], planZh), [zh])
})

// 行首圈号/序号装饰剥离（task-mw5ejg4r，反馈 n-mw506xo40hma 实证）：Worker 用 ①②③ 或 1./1)/- 编号
// 列清单，圈号混入路径首位 → 目录锁前缀比对 f.indexOf(pfx)===0 恒 false → 9 文件全量越界（实际
// 病例：'①原型/…/rule_engine.py、②…proxy.py、…'）。剥离层插在 fragSrc 记录之后、引号包裹分支之前
//——装饰不是路径本体；fragSrc 同步更新（哨兵证据基于剥离后内容）。likePath 判定语义不动。
test('parsePlanFiles: 行首圈号/序号剥离——①②③/1./1)/1、/•/（1）装饰不进路径；散文仍拒；frag 哨兵基于剥离后内容；闸口集成零越界', () => {
  // ① 实际病例本体：圈号前缀剥离后得到真路径（修复前 ① 在首位 → 全量误报）
  assert.deepEqual(core.parsePlanFiles('计划改动：①原型/a/b.py'), ['原型/a/b.py'])
  assert.deepEqual(core.parsePlanFiles('计划改动：①原型/规则管理/app/backend/app/core/rule_engine.py、②原型/规则管理/app/backend/app/core/proxy.py'),
    ['原型/规则管理/app/backend/app/core/rule_engine.py', '原型/规则管理/app/backend/app/core/proxy.py'])
  assert.deepEqual(core.parsePlanFiles('计划改动：\n①原型/a.py\n②lib/core.mjs\n③test/x.mjs'), ['原型/a.py', 'lib/core.mjs', 'test/x.mjs'])
  assert.deepEqual(core.parsePlanFiles('计划改动：①原型/a.py 说明尾巴'), ['原型/a.py'])   // 圈号 + 尾注组合
  // ② 多种序号形态均剥到路径本体
  assert.deepEqual(core.parsePlanFiles('计划改动：1. 原型/a.py'), ['原型/a.py'])
  assert.deepEqual(core.parsePlanFiles('计划改动：1) 原型/a.py'), ['原型/a.py'])
  assert.deepEqual(core.parsePlanFiles('计划改动：- 原型/a.py'), ['原型/a.py'])
  assert.deepEqual(core.parsePlanFiles('计划改动：1、原型/a.py'), ['原型/a.py'])   // 、分隔拆段：数字段自然丢、路径段照常入选
  assert.deepEqual(core.parsePlanFiles('计划改动：• 原型/a.py'), ['原型/a.py'])
  assert.deepEqual(core.parsePlanFiles('计划改动：（1）原型/a.py'), ['原型/a.py'])
  assert.deepEqual(core.parsePlanFiles('计划改动：⑩原型/a.py'), ['原型/a.py'])   // ⑳ 以内圈号（U+2469）
  assert.deepEqual(core.parsePlanFiles('计划改动：㉑原型/a.py'), ['原型/a.py'])   // ㉑-㉟（U+3251）
  // ③ 回归锁：圈号散文说明仍拒（剥离装饰 ≠ 放宽像路径判定——无扩展名/无斜杠照旧不入选）
  assert.deepEqual(core.parsePlanFiles('计划改动：① 这是散文说明'), [])
  // ④ frag 残片哨兵基于剥离后内容：圈号剥掉后 '/if \(' 仍判残片拒
  assert.deepEqual(core.parsePlanFiles('计划改动：①/if \\(x\\)'), [])
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs\n①/if \\(x\\)'), ['lib/core.mjs'])
  // ⑤ 闸口集成：中文目录锁 + 圈号清单 → 剥离后比对零越界；反证不剥离时确实全量越界（剥离层在起作用）
  var planC = core.parsePlanFiles('计划改动：①原型/x/a.py')
  assert.deepEqual(planC, ['原型/x/a.py'])
  assert.deepEqual(core.planOutsideTouches(['原型/x/**'], planC), [], '剥离后与目录锁正常比对')
  assert.deepEqual(core.planOutsideTouches(['原型/x/**'], ['①原型/x/a.py']), ['①原型/x/a.py'], '反证：圈号在首位时确实越界（修复前的行为）')
  // 路径本体数字不受序号剥离影响（数字+分隔符整体判：'3rd/' 无分隔符不剥）
  assert.deepEqual(core.parsePlanFiles('计划改动：3rd/lib/x.py'), ['3rd/lib/x.py'])
})

// ===== 解析 golden 等价基线（task-mw7j45lk：parsePlanFiles 壳+流水线重构）=====
// 硬约束：本卡只做结构拆分、行为逐字等价——期望表由重构前实现实跑产出、静态固化在此
//（不依赖实现自证，防「实现改了期望跟着改」）。重构后逐字比对必须全等。
// 覆盖面：前缀识别（全/半角冒号、null/空串/undefined、非行首）/ 换行·逗号·分号·顿号分隔 +
// 归一（反斜杠、./ 前缀、尾 /）+ 去重保序 / 列表符 / 引号包裹含空格 / 尾注截断（全半角括号、
// 破折号）/ 中文路径带扩展名（正斜杠 + 反斜杠 + 裸文件名）/ 中文散文片无扩展名 / 正则残片 /
// 圈号①⑩㉑ / 数字序号 1./1)/（1）/ 纯散文 / 空清单 / Windows 反斜杠。上方四条历史病例断言族
// 原样保留；叠加装饰（'- 1. ①path'）属本卡修复面（见下方幂等剥离测试），不在等价表内。
const GOLDEN_PLAN_CASES = [
  ['计划改动：lib/core.mjs', ['lib/core.mjs']],
  ['计划改动：lib/core.mjs\ntest/core.test.mjs', ['lib/core.mjs', 'test/core.test.mjs']],
  ['计划改动：lib/core.mjs，test/core.test.mjs', ['lib/core.mjs', 'test/core.test.mjs']],
  ['计划改动：lib/core.mjs, test/core.test.mjs; lib/rpc.mjs', ['lib/core.mjs', 'test/core.test.mjs', 'lib/rpc.mjs']],
  ['计划改动：./lib/core.mjs\nlib\\rpc.mjs\nlib/', ['lib/core.mjs', 'lib/rpc.mjs', 'lib']],
  ['计划改动：./lib/core.mjs\nlib\\core.mjs', ['lib/core.mjs']],
  ['计划改动：\n- lib/core.mjs\n* test/x.mjs', ['lib/core.mjs', 'test/x.mjs']],
  ['计划改动：`lib/core.mjs`、`test/x.mjs`', ['lib/core.mjs', 'test/x.mjs']],
  ['计划改动：', []],
  ['计划改动：\n\n', []],
  ['计划改动：lib/core.mjs（L75-L91 计划闸口解析器）', ['lib/core.mjs']],
  ['计划改动：lib/core.mjs (L663 语义注释)', ['lib/core.mjs']],
  ['计划改动：lib/core.mjs — 解析器现状', ['lib/core.mjs']],
  ['计划改动：lib/core.mjs（注释）\ntest/core.test.mjs(断言)', ['lib/core.mjs', 'test/core.test.mjs']],
  ['计划改动：（只有注释）', []],
  ['计划改动：\n- `lib/core.mjs`（闸口）\n* test/x.mjs — 断言', ['lib/core.mjs', 'test/x.mjs']],
  ['计划改动：README.md', ['README.md']],
  ['计划改动：plan.mjs、CHANGELOG.md', ['plan.mjs', 'CHANGELOG.md']],
  ['计划改动：D:\\deepseek-work\\lib', ['D:/deepseek-work/lib']],
  ['计划改动：lib/', ['lib']],
  ['计划改动：\n- 调研文件清单\n- lib/core.mjs\n- 闸口解析补刀\n- lib/core.mjs', ['lib/core.mjs']],
  ['计划改动：本次重构 lib/core.mjs 的 parsePlanFiles，补全测试断言，顺带更新 README', []],
  ['计划改动：故障层复用 test/helpers/fault-provider.mjs 可变目录', []],
  ['计划改动：故障层：复用test/helpers/fault-provider.mjs', []],
  ['计划改动：test/helpers/fault-provider.mjs 故障层可变目录复用点', ['test/helpers/fault-provider.mjs']],
  ['计划改动：lib/core.mjs—解析器', ['lib/core.mjs']],
  ['计划改动：`my docs/a b.md`（注释）', ['my docs/a b.md']],
  ['计划改动：/if \\(isHungKillFailure(x)\\)/ 判定点', []],
  ['计划改动：lib/core.mjs\n/if \\(isHungKillFailure(x)\\)/ 判定点', ['lib/core.mjs']],
  ['计划改动：调用点/接线断言仍锁', []],
  ['计划改动：调用点/接线断言仍锁 —— 说明', []],
  ['计划改动：\n- 调用点/接线断言仍锁\n- lib/core.mjs\n- /if \\(x\\)/ 残片', ['lib/core.mjs']],
  ['计划改动：/usr/local/lib/x.mjs', ['/usr/local/lib/x.mjs']],
  ['计划改动：原型/规则管理/规则管理控制台-v1.html（R3 控制台）', ['原型/规则管理/规则管理控制台-v1.html']],
  ['计划改动：原型\\规则管理\\规则管理控制台-v1.html', ['原型/规则管理/规则管理控制台-v1.html']],
  ['计划改动：规则管理控制台-v1.html', ['规则管理控制台-v1.html']],
  ['计划改动：规则管理.py、控制台.md', ['规则管理.py', '控制台.md']],
  ['计划改动：合规重报/闸口放行', []],
  ['计划改动：调用点（含断言）', []],
  ['计划改动：（含断言）', []],
  ['计划改动：这是一段纯说明文字', []],
  ['计划改动：\n- 调研文件清单\n- 只动解析不动闸口比对', []],
  ['计划改动：①原型/a/b.py', ['原型/a/b.py']],
  ['计划改动：①原型/a.py 说明尾巴', ['原型/a.py']],
  ['计划改动：1. 原型/a.py', ['原型/a.py']],
  ['计划改动：1) 原型/a.py', ['原型/a.py']],
  ['计划改动：- 原型/a.py', ['原型/a.py']],
  ['计划改动：1、原型/a.py', ['原型/a.py']],
  ['计划改动：• 原型/a.py', ['原型/a.py']],
  ['计划改动：（1）原型/a.py', ['原型/a.py']],
  ['计划改动：⑩原型/a.py', ['原型/a.py']],
  ['计划改动：㉑原型/a.py', ['原型/a.py']],
  ['计划改动：① 这是散文说明', []],
  ['计划改动：①/if \\(x\\)', []],
  ['计划改动：lib/core.mjs\n①/if \\(x\\)', ['lib/core.mjs']],
  ['计划改动：3rd/lib/x.py', ['3rd/lib/x.py']],
  ['计划改动:lib/core.mjs', ['lib/core.mjs']],
  ['里程碑一：骨架已落地', null],
  ['', null],
  [null, null],
  [undefined, null],
  ['x计划改动：lib/core.mjs', null]
]
test('parsePlanFiles: 解析 golden 等价基线——重构前后逐字全等（静态期望表，task-mw7j45lk）', () => {
  for (const [q, expected] of GOLDEN_PLAN_CASES) {
    assert.deepEqual(core.parsePlanFiles(q), expected)
  }
})

// 叠加装饰（task-mw7j45lk 隐患二，本卡修复面）：'- 1. ①path' 旧实现三条剥离正则按固定顺序各跑一次、
// 从不回头——列表符步剥 '- ' 后序号步剥 '1. '，再露出的 ① 无人处理，圈号残留路径首位（目录锁比对
// 恒 false → 全量误报）。stripDecor 幂等循环到不动点后逐层剥净；单层装饰行为不变（上方 golden 表已锁）。
test('parsePlanFiles: 叠加装饰幂等剥离到不动点——"- 1. ①path" 族剥净；frag 哨兵基于剥净后内容；单层零回归', () => {
  // ① 断言清单③：列表符+数字序号+圈号三层叠加 → 剥到路径本体（旧实现产出 ['①原型/a/b.py']——① 残留）
  assert.deepEqual(core.parsePlanFiles('计划改动：- 1. ①原型/a/b.py'), ['原型/a/b.py'])
  // ② 数字序号叠圈号（不同叠加顺序同样剥净）
  assert.deepEqual(core.parsePlanFiles('计划改动：1. ②原型/a.py'), ['原型/a.py'])
  // ③ 叠加装饰清单形态（贴近 Worker 实际上报写法）
  assert.deepEqual(core.parsePlanFiles('计划改动：\n- 1. ①原型/a.py\n- 2. ②lib/core.mjs'), ['原型/a.py', 'lib/core.mjs'])
  // ④ 叠加装饰+正则残片：剥净后 frag 哨兵照常拒（旧实现 ① 残留首位、fragSrc 不以 '/' 开头 → 哨兵
  //    漏判，截断后 '①/if' 被误判路径入选）
  assert.deepEqual(core.parsePlanFiles('计划改动：- 1. ①/if \\(x\\)'), [])
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs\n- 1. ①/if \\(x\\)'), ['lib/core.mjs'])
  // ⑤ 叠加装饰+行尾说明 → 剥净后照常截断
  assert.deepEqual(core.parsePlanFiles('计划改动：- 1. ①原型/a.py 说明尾巴'), ['原型/a.py'])
  // ⑥ 单层装饰回归锁（幂等循环第二轮为无操作——与旧实现逐字等价）
  assert.deepEqual(core.parsePlanFiles('计划改动：- 原型/a.py'), ['原型/a.py'])
  assert.deepEqual(core.parsePlanFiles('计划改动：1. 原型/a.py'), ['原型/a.py'])
  assert.deepEqual(core.parsePlanFiles('计划改动：①原型/a.py'), ['原型/a.py'])
  // ⑦ 路径本体数字不受影响（幂等循环不过度剥离 '3rd/lib'）
  assert.deepEqual(core.parsePlanFiles('计划改动：3rd/lib/x.py'), ['3rd/lib/x.py'])
})

// ===== 装饰形态矩阵（task-mw7j4ihe：DECOR_PATTERNS 表驱动化）=====
// 表驱动后每条规则独立可追加，本块按「形态矩阵」逐格锁死：13 种单装饰、5 种叠加组合（'- 1. ①path'
// 族，只有幂等循环才剥得净）、不误伤反证（'3rd/'、'v1.9.5/'）、边界（纯装饰行剥空、散文仍拒、frag 仍拒）。
// 期望值一律是「剥净后的路径本体」；结构断言锁住「模块级表 + stripDecor 消费表」的形态，防回退成写死正则。
test('parsePlanFiles: 装饰形态矩阵——13 单装饰 × 5 叠加 × 不误伤/边界；DECOR_PATTERNS 模块级表驱动', () => {
  // ① 单装饰 13 种：圈号四段区间各取一端（① U+2460 / ⑩ U+2469 / ㉑ U+3251 / ㊱ U+32B1）
  // + 数字序号 4 形态 + '、' 分隔形态 + 4 种列表符
  const SINGLE_DECOR = [
    ['①lib/core.mjs', 'lib/core.mjs'],
    ['⑩lib/core.mjs', 'lib/core.mjs'],
    ['㉑lib/core.mjs', 'lib/core.mjs'],
    ['㊱lib/core.mjs', 'lib/core.mjs'],
    ['1. lib/core.mjs', 'lib/core.mjs'],
    ['1)lib/core.mjs', 'lib/core.mjs'],
    ['(1)lib/core.mjs', 'lib/core.mjs'],
    ['（1）lib/core.mjs', 'lib/core.mjs'],
    ['1、lib/core.mjs', 'lib/core.mjs'],   // '、' 同时是清单分隔符：先拆段、段首数字丢弃，净结果一致
    ['- lib/core.mjs', 'lib/core.mjs'],
    ['* lib/core.mjs', 'lib/core.mjs'],
    ['• lib/core.mjs', 'lib/core.mjs'],
    ['· lib/core.mjs', 'lib/core.mjs'],
  ]
  for (const [q, expected] of SINGLE_DECOR) assert.deepEqual(core.parsePlanFiles('计划改动：' + q), [expected], q)

  // ② 叠加组合 5 种（本卡主价值）：旧实现固定顺序各跑一次时，逐层新露出的装饰无人处理、圈号残留首位
  // → 目录锁比对恒 false。幂等循环逐轮剥到不动点后全部只剩路径本体。
  const STACKED_DECOR = [
    ['- 1. ①lib/core.mjs', 'lib/core.mjs'],
    ['1. ①lib/core.mjs', 'lib/core.mjs'],
    ['①1. lib/core.mjs', 'lib/core.mjs'],
    ['- ①lib/core.mjs', 'lib/core.mjs'],
    ['* ⑩ lib/core.mjs', 'lib/core.mjs'],
  ]
  for (const [q, expected] of STACKED_DECOR) assert.deepEqual(core.parsePlanFiles('计划改动：' + q), [expected], q)

  // ③ 不误伤反证：首段数字不是序号（无分隔符 / 非数字开头）时原样保留
  assert.deepEqual(core.parsePlanFiles('计划改动：3rd/lib/x.py'), ['3rd/lib/x.py'])
  assert.deepEqual(core.parsePlanFiles('计划改动：v1.9.5/notes.md'), ['v1.9.5/notes.md'])
  // '3. rd/lib' 首段满足「数字+分隔符」→ 剥成 'rd/lib'：可接受语义（断言写明，不视为误伤）
  assert.deepEqual(core.parsePlanFiles('计划改动：3. rd/lib'), ['rd/lib'])

  // ④ 边界：纯装饰行剥空 → 不入选；剥后仍无扩展名无斜杠的散文 → 仍拒
  assert.deepEqual(core.parsePlanFiles('计划改动：①②③'), [])
  assert.deepEqual(core.parsePlanFiles('计划改动：① 这是散文说明'), [])
  // ⑤ frag 残片哨兵证据取自「剥装饰后、截断前」：圈号剥净后 '/if \(' 仍判残片拒（单层 + 叠加）
  assert.deepEqual(core.parsePlanFiles('计划改动：①/if \\(x\\)'), [])
  assert.deepEqual(core.parsePlanFiles('计划改动：- 1. ①/if \\(x\\)'), [])

  // ⑥ 结构锁：DECOR_PATTERNS 是模块级表、stripDecor 循环消费它（新增形态只追加一行，不回退写死正则）
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  assert.match(coreSrc, /^var DECOR_PATTERNS = \[/m)
  assert.match(coreSrc, /for \(var i = 0; i < DECOR_PATTERNS\.length; i\+\+\)/)
  assert.match(coreSrc, /v\.replace\(DECOR_PATTERNS\[i\], ''\)/)
})

// ===== 解析诊断 explainPlanFiles（task-mw7j4oy4：只加可观测性，零行为变更）=====
// 硬约束：与 parsePlanFiles 共用同一条流水线（壳 planItemsOf 中间态）——files 逐字等于 parse 返回值，
// 一致性由构造保证而非事后比对；items 台账带 kept/rule（rule 字面量唯一出处=core REJECT_RULES 台账）。
// rpc 闸口两分支文案接线断言见下方「planGate 解析诊断接入」。
test('explainPlanFiles: 与 parsePlanFiles 结果一致——files 逐字全等（golden 全表复用）+ 非闸口 null；items 保序不去重、decorated 为截断前快照', () => {
  // ① golden 全表复用：闸口形态 files 逐字等于静态期望表（=parsePlanFiles 返回值）；非闸口形态返回 null
  for (const [q, expected] of GOLDEN_PLAN_CASES) {
    const ex = core.explainPlanFiles(q)
    if (expected === null) { assert.equal(ex, null, '非闸口上报返回 null：' + JSON.stringify(q)); continue }
    assert.notEqual(ex, null, '闸口上报不返回 null：' + JSON.stringify(q))
    assert.deepEqual(ex.files, expected, 'files 逐字等于 golden 期望：' + JSON.stringify(q))
    assert.deepEqual(ex.files, core.parsePlanFiles(q), '同输入 files 逐字等于 parsePlanFiles 返回值：' + JSON.stringify(q))
    for (const it of ex.items) assert.ok(it.kept === (it.rule === 'ok'), 'kept 与 rule===ok 一一对应：' + JSON.stringify(it))
  }
  // ② 台账形态：items 保序不去重（每段一条），去重只发生在 files 侧
  const eD = core.explainPlanFiles('计划改动：./lib/core.mjs\nlib\\core.mjs')
  assert.deepEqual(eD.files, ['lib/core.mjs'], 'files 侧归一后去重（与 parsePlanFiles 同语义）')
  assert.equal(eD.items.length, 2, 'items 不去重——两段都可见')
  assert.ok(eD.items[0].kept && eD.items[1].kept, '两段都入选（kept 各自记录）')
  assert.equal(eD.items[1].candidate, 'lib/core.mjs', 'candidate 为归一后形态')
  // ③ decorated 语义：截断前快照（尾注原样保留）；引号包裹命中时=引号内内容（残片哨兵同源）
  const eT = core.explainPlanFiles('计划改动：lib/core.mjs（L75 语义注释）')
  assert.equal(eT.items[0].raw, 'lib/core.mjs（L75 语义注释）', 'raw 为分隔切分出的原始段')
  assert.equal(eT.items[0].decorated, 'lib/core.mjs（L75 语义注释）', 'decorated 为截断前快照（尾注可见）')
  assert.equal(eT.items[0].candidate, 'lib/core.mjs', 'candidate 为归一路径本体')
  const eQ = core.explainPlanFiles('计划改动：`my docs/a b.md`（注释）')
  assert.equal(eQ.items[0].decorated, 'my docs/a b.md', '引号命中时 decorated=引号内内容')
  assert.equal(eQ.items[0].candidate, 'my docs/a b.md')
  // ⑤ 非闸口（普通进展）显式直断：与 parsePlanFiles 同判返回 null
  assert.equal(core.explainPlanFiles('里程碑一：骨架已落地'), null)
  assert.equal(core.explainPlanFiles(''), null)
  assert.equal(core.explainPlanFiles(null), null)
})

test('explainPlanFiles: rule 台账——散文片 no-path-shape / 中文无扩展名 cjk-no-ext / 正则残片 regex-fragment / 正常路径 ok / 纯装饰行 empty', () => {
  const e = core.explainPlanFiles('计划改动：\n调研文件清单\n调用点/接线断言仍锁\n/if \\(x\\)/ 残片\nlib/core.mjs\n①②③')
  assert.deepEqual(e.items, [
    { raw: '', decorated: '', candidate: '', kept: false, rule: 'empty' },
    { raw: '调研文件清单', decorated: '调研文件清单', candidate: '', kept: false, rule: 'no-path-shape' },
    { raw: '调用点/接线断言仍锁', decorated: '调用点/接线断言仍锁', candidate: '', kept: false, rule: 'cjk-no-ext' },
    { raw: '/if \\(x\\)/ 残片', decorated: '/if \\(x\\)/ 残片', candidate: '', kept: false, rule: 'regex-fragment' },
    { raw: 'lib/core.mjs', decorated: 'lib/core.mjs', candidate: 'lib/core.mjs', kept: true, rule: 'ok' },
    { raw: '①②③', decorated: '', candidate: '', kept: false, rule: 'empty' },
  ], '五类理由各就位：空段/纯散文词/中文无扩展名有斜杠/正则残片/正常路径/纯装饰行')
  assert.deepEqual(e.files, ['lib/core.mjs'], '只取 kept 项（与 parsePlanFiles 同结果）')
  // CJK 无扩展名细分：无分隔符（「调研文件清单」）= no-path-shape；有分隔符（「调用点/…」）= cjk-no-ext
  // ——两者是旧 looksLikePath 同一布尔拒选分支的台账细分，判定结果一致（都拒），零行为变更
  const e2 = core.explainPlanFiles('计划改动：故障层复用 test/helpers/fault-provider.mjs 可变目录')
  assert.equal(e2.items[0].rule, 'no-path-shape', '散文在前截断后是散文首词（无路径特征）')
  const e3 = core.explainPlanFiles('计划改动：（只有注释）')
  assert.equal(e3.items[0].rule, 'empty', '全角括号注释行截断到 0 → empty')
  const e4 = core.explainPlanFiles('计划改动：①/if \\(x\\)')
  assert.equal(e4.items[0].rule, 'regex-fragment', 'frag 哨兵基于剥装饰后内容（圈号剥净仍判残片）')
})

// ===== planGate 复发误报修复（task-mwqu6hx2，n-mvqfiofr0kt9 2026-11-21 复发样本①②③）=====
// 复发形态（既往四轮修复后仍残留两类「像路径」误入选 + 一类裸词正判回归锁）：
// ①下划线开头的 Python 方法名清单——斜杠是方法并列分隔符，旧判定「含分隔符即入选」当路径 → 假越界；
// ②src 例外登记说明语境——`src/routes.tsx` 有分隔符有扩展名、截断后完整过路径判定，但整行是
// 「legacy 例外登记」的说明文本不是路径声明；③裸词 hosting 旧判定已正确拒（no-path-shape，回归锁）。
// 合法尾注行（『path 说明』『path 说明文字』——task-mvr44s0y 选定语义）不受说明语境识别影响。
test('parsePlanFiles: 复发误报修复——下划线标识符（含 /）拒 + 例外登记说明语境拒 + 裸词照旧拒；合法尾注行零回归', () => {
  // ① 复发样本一：三个下划线方法名（含 / 被旧判定当路径分隔符）不入选——'_' 开头即拒（即使含 /）
  assert.deepEqual(core.parsePlanFiles('计划改动：_drift_counts/_drift_summary_zh/_drift_family_of_path'), [])
  assert.deepEqual(core.parsePlanFiles('计划改动：_drift_counts'), [])                     // 单方法名（无 /）同拒
  assert.deepEqual(core.parsePlanFiles('计划改动：__merge_two_defs/_private_helper'), []) // 双下划线私有族同拒
  // 含下划线的真实路径不受影响（只有「开头」下划线才拒——中段下划线是合法路径字符）
  assert.deepEqual(core.parsePlanFiles('计划改动：tests/test_x.py'), ['tests/test_x.py'])
  // ② 复发样本二：src 例外登记说明语境——路径后紧跟复合说明词（例外登记/登记/备注）判说明文本
  assert.deepEqual(core.parsePlanFiles('计划改动：src/routes.tsx 例外登记说明（legacy 例外登记）'), [])
  assert.deepEqual(core.parsePlanFiles('计划改动：src/routes.tsx 例外登记'), [])
  assert.deepEqual(core.parsePlanFiles('计划改动：src/routes.tsx 登记说明'), [])
  assert.deepEqual(core.parsePlanFiles('计划改动：src/routes.tsx 备注遗留接口'), [])
  assert.deepEqual(core.parsePlanFiles('计划改动：src/routes.tsx——例外登记说明'), [])    // 破折号连接的语境尾巴
  // 中文真路径 + 说明语境同样拒（语境判定对 CJK 路径形态同样生效）
  assert.deepEqual(core.parsePlanFiles('计划改动：原型/规则管理/控制台.html 例外登记说明'), [])
  // ③ 合法尾注行不受影响（裸「说明」不是语境标志——『path+空格+说明』截到路径前缀入选）
  assert.deepEqual(core.parsePlanFiles('计划改动：src/routes.tsx 说明'), ['src/routes.tsx'])
  assert.deepEqual(core.parsePlanFiles('计划改动：src/routes.tsx 说明文字'), ['src/routes.tsx'])
  assert.deepEqual(core.parsePlanFiles('计划改动：原型/a.py 说明尾巴'), ['原型/a.py'])
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs — 解析器现状'), ['lib/core.mjs'])
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/core.mjs（注释）'), ['lib/core.mjs'])
  // ④ 复发样本三：裸词 hosting 照旧拒（无下划线/无语境尾巴/无路径特征）
  assert.deepEqual(core.parsePlanFiles('计划改动：hosting'), [])
  // ⑤ 混合清单：复发三样本丢弃、真路径保序入选（修复前：三样本误入选 → 越界误报）
  assert.deepEqual(core.parsePlanFiles('计划改动：\n- lib/core.mjs\n- _drift_counts/_drift_summary_zh/_drift_family_of_path\n- src/routes.tsx 例外登记说明（legacy 例外登记）\n- hosting'),
    ['lib/core.mjs'])
  // ⑥ 闸口集成：真路径在边界内 → 零越界（修复前同样输入会报 3 条假越界 outside）
  assert.deepEqual(core.planOutsideTouches(['lib/**'], core.parsePlanFiles('计划改动：lib/core.mjs\n_drift_counts/_drift_summary_zh/_drift_family_of_path\nsrc/routes.tsx 例外登记说明（legacy 例外登记）\nhosting')), [])
})

test('explainPlanFiles: 复发样本 rule 台账——underscore-ident / explain-context / no-path-shape 各就位；合法尾注行照旧 ok', () => {
  // ① 方法名族 → underscore-ident（含 / 也拒的台账理由名）
  var r1 = core.explainPlanFiles('计划改动：_drift_counts/_drift_summary_zh/_drift_family_of_path')
  assert.equal(r1.items[0].rule, 'underscore-ident', '下划线开头标识符带 underscore-ident 理由名')
  assert.equal(r1.items[0].kept, false, '被拒不入选')
  assert.equal(r1.files.length, 0, 'files 恒空')
  // ② 例外登记说明 → explain-context（candidate 恒空串）
  var r2 = core.explainPlanFiles('计划改动：src/routes.tsx 例外登记说明（legacy 例外登记）')
  assert.equal(r2.items[0].rule, 'explain-context', '说明语境带 explain-context 理由名')
  assert.equal(r2.items[0].candidate, '', '被拒 candidate 恒空')
  // ③ 裸词照旧 no-path-shape；④ 合法尾注行照旧 ok（新分支不动既有归因）
  var r3 = core.explainPlanFiles('计划改动：hosting')
  assert.equal(r3.items[0].rule, 'no-path-shape', '裸词照旧 no-path-shape（复发样本③正判回归锁）')
  var r4 = core.explainPlanFiles('计划改动：src/routes.tsx 说明')
  assert.equal(r4.items[0].rule, 'ok', '合法尾注行照旧 ok')
  assert.equal(r4.items[0].candidate, 'src/routes.tsx', '照常归一入选')
})

test('planGate 复发误报修复（task-mwqu6hx2）端到端：复发三样本不进 touches 比对零越界；零路径分支被拒明细带新理由名', async () => {
  // ① 复发场景端到端（n-mvqfiofr0kt9：真路径在边界内 + 三类误报样本不再入选 → 零越界零 warning；
  // 修复前：方法名/例外登记说明误入选 → outside 非空 → 假「计划改动越界」警示）
  var t1 = mkTask({ id: 'task-rec1', status: 'in-progress', claimedBy: 'w1', touches: ['lib/**'] })
  var g1 = await mkRpcHandlers(mkBoard([t1])).__tools['board_report'].execute({ taskId: 'task-rec1', kind: 'progress', question: '计划改动：\n- lib/core.mjs\n- _drift_counts/_drift_summary_zh/_drift_family_of_path\n- src/routes.tsx 例外登记说明（legacy 例外登记）\n- hosting' })
  assert.equal(g1.ok, true)
  assert.deepEqual(g1.planGate, { files: 1, outside: [] }, '复发三样本不再误报越界（只解析出真路径）')
  assert.equal('warning' in g1, false, '全合规零 warning（修复前为假越界警示）')
  // ② 零路径分支：三类拒段在被拒明细里带新理由名（Worker 看 reason 自纠不必 escalate）
  var t2 = mkTask({ id: 'task-rec2', status: 'in-progress', claimedBy: 'w1', touches: ['lib/**'] })
  var g2 = await mkRpcHandlers(mkBoard([t2])).__tools['board_report'].execute({ taskId: 'task-rec2', kind: 'progress', question: '计划改动：_drift_counts/_drift_summary_zh/_drift_family_of_path\nsrc/routes.tsx 例外登记说明（legacy 例外登记）\nhosting' })
  assert.match(g2.warning, /被拒明细：3 条/, '三段全拒（复发样本①②③各一段）')
  assert.ok(g2.warning.indexOf("'_drift_counts/_drift_summary_zh/_drift_family_of_path'(underscore-ident)") >= 0, '方法名带 underscore-ident 理由名')
  assert.ok(g2.warning.indexOf("'src/routes.tsx 例外登记说明（legacy 例外登记）'(explain-context)") >= 0, '例外登记说明带 explain-context 理由名')
  assert.ok(g2.warning.indexOf("'hosting'(no-path-shape)") >= 0, '裸词照旧 no-path-shape 理由名')
})

// ===== planGate 括号内方法名清单误报修复（task-mxwnywrk，n-mvqfiofr0kt9 2026-12-20 复发样本）=====
// 复发形态：Worker 计划行写「path（新建：…；commit/read/readRevision/…；…）」——分号切段后括号内容
// 失去语境，括号内斜杠分隔的方法名清单（全 ASCII、含 /、无扩展名——与真实无扩展名目录同构）逐字通过
// 像路径判定 → 误入选 → 永远不在 touches 边界内 → 假「计划改动越界」。修法：planItemsOf 跨段累计
// 括号深度（parenDepthDelta），「起点在前段未闭合说明括号内且本会入选」的段判 explain-context；
// 真实无扩展名目录（无括号语境的同形态 token）、中文路径、反引号例外、glob/中段单星零回归。
const METHOD_LIST = 'commit/read/readRevision/history/list/removeDocument/inspect/recover/listWorkspaces'
const REPRO_LINE1 = 'src/workspace/store.js（新建：工作区存储与 CAS 原语；' + METHOD_LIST + '；数据只存 plugin store，不迁移旧 Dataset）'
const REPRO_LINE2 = 'test/workspace/store.test.js（新建：隔离/提交/CAS/重复提交/并发/写入失败/损坏恢复/不迁移旧 Dataset 数据）'

test('parsePlanFiles: 说明括号内斜杠分隔方法名清单不入选（task-mxwnywrk）——精确复刻复发样本只解析出真路径；同清单无括号语境照常入选（真实无扩展名目录保留）', () => {
  // ① 精确复刻（n-mvqfiofr0kt9）：修复前 files 计 3——方法名清单被当 touches 外文件 → 假越界
  assert.deepEqual(core.parsePlanFiles('计划改动：\n- ' + REPRO_LINE1 + '\n- ' + REPRO_LINE2),
    ['src/workspace/store.js', 'test/workspace/store.test.js'])
  // ② 同一方法名清单无括号语境（独立行）照常入选——不能「含斜杠+无扩展名」一刀切
  assert.deepEqual(core.parsePlanFiles('计划改动：\n' + METHOD_LIST), [METHOD_LIST])
  // ③ 真实无扩展名目录三形态照常入选（多段无扩展名 / 尾斜杠 / 中段单星）
  assert.deepEqual(core.parsePlanFiles('计划改动：web/src/lib'), ['web/src/lib'])
  assert.deepEqual(core.parsePlanFiles('计划改动：src/'), ['src'])
  assert.deepEqual(core.parsePlanFiles('计划改动：web/src/features/*/api'), ['web/src/features/*/api'])
  // ④ 括号闭全后续行恢复常规解析（语境只跨「未闭合」传递，段内自平衡零影响）
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/a.mjs（新建：x；p/q；y）\ntest/b.mjs'), ['lib/a.mjs', 'test/b.mjs'])
  // ⑤ 半角形态同判：半角括号 + 半角分号切出的方法名清单段同样拒
  assert.deepEqual(core.parsePlanFiles('计划改动：src/a.mjs (new: storage; ' + METHOD_LIST + '; notes)'), ['src/a.mjs'])
  // ⑥ 全角开半角闭的混搭同样闭全（parenDepthDelta 全/半角同计）
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/a.mjs（新建：x；p/q；y)\ntest/b.mjs'), ['lib/a.mjs', 'test/b.mjs'])
  // ⑦ 多余尾闭括号不毒化后续段（深度下限 0）
  assert.deepEqual(core.parsePlanFiles('计划改动：a.mjs））\nlib/core.mjs'), ['a.mjs', 'lib/core.mjs'])
  // ⑧ 中文真路径 + 括号分号切段：路径截前缀照常入选，括号内 ASCII 清单段拒
  assert.deepEqual(core.parsePlanFiles('计划改动：原型/规则管理/控制台.html（新建：x；y/z；w）'), ['原型/规则管理/控制台.html'])
  // ⑨ glob 计划行在括号闭全后照常入选（目录 glob 形态零回归）
  assert.deepEqual(core.parsePlanFiles('计划改动：lib/a.mjs（新建：x；p/q；y）\nsrc/**/*.mjs'), ['lib/a.mjs', 'src/**/*.mjs'])
})

test('explainPlanFiles: 括号内方法名清单 rule 台账——explain-context 就位（raw 逐字保段、candidate 恒空）；非路径括号段照旧原拒选理由；反引号显式包裹豁免', () => {
  // ① 复发样本段级台账：方法名清单段 raw 逐字、rule=explain-context、kept=false、decorated 为截断前快照
  const e = core.explainPlanFiles('计划改动：\n- ' + REPRO_LINE1 + '\n- ' + REPRO_LINE2)
  assert.deepEqual(e.files, ['src/workspace/store.js', 'test/workspace/store.test.js'])
  const hit = e.items.find(function (it) { return it.raw === METHOD_LIST })
  assert.ok(hit, '方法名清单段在台账中（raw 逐字保段）')
  assert.equal(hit.rule, 'explain-context', '括号内切段带 explain-context 理由名')
  assert.equal(hit.kept, false, '被拒不入选')
  assert.equal(hit.candidate, '', '被拒 candidate 恒空')
  assert.equal(hit.decorated, METHOD_LIST, 'decorated 为截断前快照（该段无截断点）')
  // ② 非路径括号段照旧记原拒选理由（inParen 只对「本会入选」的形态生效——台账归因不漂移）
  const e2 = core.explainPlanFiles('计划改动：lib/a.mjs（新建：x；y；z）')
  assert.deepEqual(e2.items.map(function (it) { return it.rule }), ['ok', 'no-path-shape', 'no-path-shape'])
  // ③ 反引号显式包裹豁免：括号续段里的反引号路径照常入选（显式路径背书，与 explainTailHit 同款豁免）
  assert.deepEqual(core.parsePlanFiles('计划改动：\n`my docs/a b.md`（新建：说明开头\n`other dir/c d.md`）'),
    ['my docs/a b.md', 'other dir/c d.md'])
  // ④ 全合规路径段照旧 ok（零回归）
  const e3 = core.explainPlanFiles('计划改动：' + REPRO_LINE1 + '\n' + REPRO_LINE2)
  assert.equal(e3.items[0].rule, 'ok')
  assert.equal(e3.items[0].candidate, 'src/workspace/store.js')
})

test('planGate 括号内方法名清单修复（task-mxwnywrk）端到端：精确复刻复发样本零越界零 warning；真路径越界照报；零路径分支被拒明细带 explain-context 理由名', async () => {
  // ① 精确复刻（n-mvqfiofr0kt9：task-mxvz6bf1 计划形态）：touches 即两行真路径 → 零越界
  //（修复前 files 计 3、方法名清单进 outside → 假「计划改动越界」警示）
  const q = '计划改动：\n- ' + REPRO_LINE1 + '\n- ' + REPRO_LINE2
  const touches = ['src/workspace/store.js', 'test/workspace/store.test.js']
  assert.deepEqual(core.planOutsideTouches(touches, core.parsePlanFiles(q)), [])
  const t1 = mkTask({ id: 'task-mxwnywrk1', status: 'in-progress', claimedBy: 'w1', touches: touches })
  const g1 = await mkRpcHandlers(mkBoard([t1])).__tools['board_report'].execute({ taskId: 'task-mxwnywrk1', kind: 'progress', question: q })
  assert.equal(g1.ok, true)
  assert.deepEqual(g1.planGate, { files: 2, outside: [] }, '方法名清单不再误报越界（只解析出两行真路径）')
  assert.equal('warning' in g1, false, '全合规零 warning（修复前为假「计划改动越界」）')
  // ② 真路径越界照报：第二行不在 touches 内（修复不误放真越界）
  const t2 = mkTask({ id: 'task-mxwnywrk2', status: 'in-progress', claimedBy: 'w1', touches: ['src/workspace/store.js'] })
  const g2 = await mkRpcHandlers(mkBoard([t2])).__tools['board_report'].execute({ taskId: 'task-mxwnywrk2', kind: 'progress', question: q })
  assert.deepEqual(g2.planGate, { files: 2, outside: ['test/workspace/store.test.js'] }, '真路径越界照报')
  assert.match(g2.warning, /计划改动越界：test\/workspace\/store\.test\.js 不在本卡 touches 内/)
  // ③ 零路径分支：唯一「会入选」的段是括号内方法名清单 → 空清单重报提示 + 被拒明细带 explain-context
  //（Worker 看 reason 自纠，不必 escalate）
  const t3 = mkTask({ id: 'task-mxwnywrk3', status: 'in-progress', claimedBy: 'w1', touches: ['src/**'] })
  const g3 = await mkRpcHandlers(mkBoard([t3])).__tools['board_report'].execute({ taskId: 'task-mxwnywrk3', kind: 'progress', question: '计划改动：说明段（新建：方法；' + METHOD_LIST + '；备注）' })
  assert.deepEqual(g3.planGate, { files: 0, outside: [] }, '零路径分支 planGate 形态不变')
  assert.match(g3.warning, /计划改动清单为空——请以『计划改动：』开头、每行一个路径列出将要修改\/新建的文件后重报/, '原文案保留')
  assert.match(g3.warning, /被拒明细：3 条/, '三段全拒（散文段/方法名清单段/尾段）')
  assert.ok(g3.warning.indexOf("'" + METHOD_LIST + "'(explain-context)") >= 0, '方法名清单段带 explain-context 理由名')
  // ④ 反证（红线）：同一方法名清单无括号语境时照常入选并参与边界比对——不误杀真实无扩展名目录
  const t4 = mkTask({ id: 'task-mxwnywrk4', status: 'in-progress', claimedBy: 'w1', touches: ['src/**'] })
  const g4 = await mkRpcHandlers(mkBoard([t4])).__tools['board_report'].execute({ taskId: 'task-mxwnywrk4', kind: 'progress', question: '计划改动：\n' + METHOD_LIST })
  assert.deepEqual(g4.planGate, { files: 1, outside: [METHOD_LIST] }, '无括号语境同形态 token 照常入选并如实越界（不搞一刀切）')
})

test('planGate 解析诊断接入（task-mw7j4oy4）：零路径 warning 追加被拒明细；全量越界追加解析结果行；部分越界/全合规零附加', async () => {
  // ① 零路径：全部段被拒 → warning 追加被拒明细（含每段理由名）；原文案与卡消息形态不变
  const tA = mkTask({ id: 'ta', status: 'in-progress', claimedBy: 'w1', touches: ['lib/**'] })
  const gA = await mkRpcHandlers(mkBoard([tA])).__tools['board_report'].execute({ taskId: 'ta', kind: 'progress', question: '计划改动：调研文件清单\n/if \\(x\\)/ 判定点\n调用点/接线断言仍锁' })
  assert.equal(gA.ok, true)
  assert.deepEqual(gA.planGate, { files: 0, outside: [] }, '零路径分支 planGate 形态不变')
  assert.match(gA.warning, /计划改动清单为空——请以『计划改动：』开头、每行一个路径列出将要修改\/新建的文件后重报/, '原文案保留')
  assert.match(gA.warning, /被拒明细：3 条 —— /, '追加被拒明细（条数=被拒段数）')
  assert.ok(gA.warning.indexOf("'调研文件清单'(no-path-shape)") >= 0, '散文片带 no-path-shape 理由名')
  assert.ok(gA.warning.indexOf("'调用点/接线断言仍锁'(cjk-no-ext)") >= 0, '中文无扩展名带 cjk-no-ext 理由名')
  assert.ok(gA.warning.indexOf("'/if \\(x\\)/ 判定点'(regex-fragment)") >= 0, '正则残片带 regex-fragment 理由名')
  assert.equal(gA.warning.split('\n').length, 2, 'warning = 原文案 + 被拒明细各一行')
  var gatesA = (tA.messages || []).filter(function (m) { return m.kind === 'plan-gate' })
  assert.equal(gatesA.length, 1, '卡 messages 只记既有零路径警示行')
  assert.equal(gatesA[0].text, '计划闸口：未解析到文件路径——以『计划改动：』开头、每行一个路径重报', '被拒明细只进返回体 warning，不进卡 messages')
  // ①b 空段台账：两行全角括号注释都截断到 0 → 明细计数 2、各自以 '…'(empty) 可见
  //（注：'计划改动：\n\n' 的连续分隔符被 split 折叠为单段，不构成两段）
  const gA2 = await mkRpcHandlers(mkBoard([mkTask({ id: 'ta2', status: 'in-progress', claimedBy: 'w1', touches: ['lib/**'] })])).__tools['board_report'].execute({ taskId: 'ta2', kind: 'progress', question: '计划改动：（只有注释）\n（另一行注释）' })
  assert.match(gA2.warning, /被拒明细：2 条 —— '（只有注释）'\(empty\)、'（另一行注释）'\(empty\)/, '注释行截断到 0 按 empty 计入明细')
  // ①c 每类最多列 2 例：4 条同类散文只列前 2 例、计数仍 4
  const gA3 = await mkRpcHandlers(mkBoard([mkTask({ id: 'ta3', status: 'in-progress', claimedBy: 'w1', touches: ['lib/**'] })])).__tools['board_report'].execute({ taskId: 'ta3', kind: 'progress', question: '计划改动：散文甲\n散文乙\n散文丙\n散文丁' })
  assert.match(gA3.warning, /被拒明细：4 条/, '计数=全部被拒段')
  assert.ok(gA3.warning.indexOf("'散文甲'(no-path-shape)") >= 0 && gA3.warning.indexOf("'散文乙'(no-path-shape)") >= 0, '同类前 2 例在列')
  assert.equal(gA3.warning.indexOf('散文丙'), -1, '每类最多列 2 例——第 3 例不占文案')
  // ①d 总长截断 200 字符：4 类理由 × 2 例长段 → 明细行恰 200
  const long40 = '一二三四五六七八九十'.repeat(4)
  const qTrunc = '计划改动：' + ['散文甲' + long40, '散文乙' + long40, '断言甲/' + long40, '断言乙/' + long40, '/if \\(x' + long40 + '\\)/ 判', '/if \\(y' + long40 + '\\)/ 判', '（' + long40 + '注释甲）', '（' + long40 + '注释乙）'].join('\n')
  const gA4 = await mkRpcHandlers(mkBoard([mkTask({ id: 'ta4', status: 'in-progress', claimedBy: 'w1', touches: ['lib/**'] })])).__tools['board_report'].execute({ taskId: 'ta4', kind: 'progress', question: qTrunc })
  const rejLine = gA4.warning.split('\n')[1]
  assert.ok(rejLine && rejLine.indexOf('被拒明细：8 条') === 0, '明细行存在且计数 8（四类各 2 段全被拒）')
  assert.equal(rejLine.length, 200, '总长截断 200 字符')
  // ② 全量越界（真越界，M=0）：解析面干净 → 「N 条入选 / 0 条被拒」不挂空括号
  const tB = mkTask({ id: 'tb', status: 'in-progress', claimedBy: 'w1', touches: ['lib/core.mjs'] })
  const gB = await mkRpcHandlers(mkBoard([tB])).__tools['board_report'].execute({ taskId: 'tb', kind: 'progress', question: '计划改动：docs/x.md' })
  assert.deepEqual(gB.planGate, { files: 1, outside: ['docs/x.md'] }, 'outside 判定不动')
  assert.match(gB.warning, /计划改动越界：docs\/x\.md 不在本卡 touches 内/, '越界原文案保留')
  assert.match(gB.warning, /解析结果：1 条入选 \/ 0 条被拒/, '全量越界追加解析结果行（M=0=真越界，解析面干净）')
  assert.equal(gB.warning.indexOf('理由分布'), -1, 'M=0 不挂空理由分布括号')
  assert.equal(gB.warning.split('\n').length, 2, '越界行 + 解析结果行')
  // ③ 全量越界（解析歧义，M>0）：入选 2 + 被拒 1 → 理由分布定位散文段；glob 短路径引导保留
  const tC = mkTask({ id: 'tc', status: 'in-progress', claimedBy: 'w1', touches: ['原型/规则管理/**'] })
  const gC = await mkRpcHandlers(mkBoard([tC])).__tools['board_report'].execute({ taskId: 'tc', kind: 'progress', question: '计划改动：app/core/rule_engine.py、①app/core/proxy.py、调研补刀' })
  assert.deepEqual(gC.planGate.outside, ['app/core/rule_engine.py', 'app/core/proxy.py'], '2/2 全量越界（outside 语义不动）')
  assert.match(gC.warning, /解析结果：2 条入选 \/ 1 条被拒（理由分布：no-path-shape×1）/, '解析歧义与真越界一眼可分')
  assert.match(gC.warning, /另注意：本卡 touches 含目录通配（原型\/规则管理\/\*\*）/, 'glob 短路径引导保留')
  assert.equal(gC.warning.split('\n').length, 3, '越界行 + 解析结果 + 另注意')
  // ④ 部分越界/全合规：解析结果行只在全量越界分支出现（命中条件严格，正常场景零附加）
  const gD = await mkRpcHandlers(mkBoard([mkTask({ id: 'td', status: 'in-progress', claimedBy: 'w1', touches: ['lib/**'] })])).__tools['board_report'].execute({ taskId: 'td', kind: 'progress', question: '计划改动：lib/core.mjs\ndocs/x.md' })
  assert.deepEqual(gD.planGate.outside, ['docs/x.md'], '1/2 部分越界')
  assert.equal(gD.warning.indexOf('解析结果'), -1, '部分越界不追加解析结果行')
  const gE = await mkRpcHandlers(mkBoard([mkTask({ id: 'te', status: 'in-progress', claimedBy: 'w1', touches: ['lib/**'] })])).__tools['board_report'].execute({ taskId: 'te', kind: 'progress', question: '计划改动：lib/core.mjs' })
  assert.equal('warning' in gE, false, '全合规零 warning')
})

test('touchCovers: 单向覆盖——touch 模式 ⊇ 计划文件（与 matchOne 对称语义方向相反）', () => {
  assert.equal(core.touchCovers('lib/core.mjs', 'lib/core.mjs'), true)   // 精确
  assert.equal(core.touchCovers('lib/core.mjs', 'lib/rpc.mjs'), false)
  assert.equal(core.touchCovers('lib/**', 'lib/core.mjs'), true)         // 目录锁覆盖具体文件
  assert.equal(core.touchCovers('lib/**', 'lib/deep/x.mjs'), true)
  assert.equal(core.touchCovers('lib/**', 'lib2/core.mjs'), false)       // 前缀必须带 /
  assert.equal(core.touchCovers('lib/**', 'lib/sub/**'), true)           // 目录锁覆盖更窄子目录锁
  assert.equal(core.touchCovers('lib', 'lib/core.mjs'), true)            // 父目录链覆盖
  assert.equal(core.touchCovers('*.mjs', 'lib/core.mjs'), true)          // *.ext 覆盖具体文件
  assert.equal(core.touchCovers('*.mjs', 'lib/core.ts'), false)          // 扩展名不同不覆盖
  assert.equal(core.touchCovers('core.mjs', 'core.mjs'), true)           // 裸名同名
  assert.equal(core.touchCovers('core.mjs', 'lib/core.mjs'), false)      // 裸名纪律：具体路径不参与
  // 方向敏感反例（matchOne 会判冲突、touchCovers 必须判不覆盖）
  assert.equal(core.touchCovers('lib/core.mjs', 'lib/**'), false)        // 具体文件不覆盖整棵树
  assert.equal(core.touchCovers('lib/core.mjs', 'lib'), false)           // 反向父目录不算
  assert.equal(core.touchCovers('lib/core.mjs', '*.mjs'), false)         // 具体文件不覆盖通配
  assert.equal(core.touchCovers('', 'lib/core.mjs'), false)
  assert.equal(core.touchCovers('lib/core.mjs', ''), false)
})

test('touchCovers: 边界对齐后缀归一——同一文件的工作区前缀形态 vs 仓库相对形态（task-mw0f2zoc）', () => {
  // 实证根因（task-mw0dz3ki 三条真路径全误报）：主窗口建卡 touches 带工作区前缀
  // 'task-board-plugin/...'，Worker 计划上报用仓库相对形态 'packages/...'——逐字比对与目录锁/
  // 通配/目录链/裸名五分支全不中，同一条文件被判越界。双向都要认（两个书写方向等价）。
  assert.equal(core.touchCovers('task-board-plugin/packages/x/a.js', 'packages/x/a.js'), true, '声明带前缀 → 计划相对')
  assert.equal(core.touchCovers('packages/x/a.js', 'task-board-plugin/packages/x/a.js'), true, '声明相对 → 计划带前缀（对称）')
  // 深层前缀同样对齐（不限于一层工作区前缀）
  assert.equal(core.touchCovers('ws/sub/lib/core.mjs', 'lib/core.mjs'), true)
  // 边界对齐硬约束：截断侧必须落在 '/' 之后——'ages/a.js' 不是 'packages/a.js' 的后缀边界
  assert.equal(core.touchCovers('ages/a.js', 'packages/a.js'), false, '非边界对齐不算同一条文件')
  assert.equal(core.touchCovers('packages/a.js', 'ages/a.js'), false)
  assert.equal(core.touchCovers('xpackages/a.js', 'packages/a.js'), false)
  // 裸名/单段不进本规则（防 'README.md' 退化成全树同名匹配）：保持既有裸名纪律现状
  assert.equal(core.touchCovers('README.md', 'x/README.md'), false)
  assert.equal(core.touchCovers('x/README.md', 'README.md'), false)
  assert.equal(core.touchCovers('src', 'a/src'), false, '单段顶层目录不进后缀规则')
  // 同文件同形态仍走精确分支，且形态归一不扩大覆盖范围（不同文件名依旧不覆盖）
  assert.equal(core.touchCovers('packages/x/a.js', 'packages/x/a.js'), true)
  assert.equal(core.touchCovers('task-board-plugin/packages/x/a.js', 'packages/x/b.js'), false)
  // 形态归一只认「边界对齐后缀」：中间段不同不覆盖（'task-board-plugin' 不是 'other-plugin' 的后缀）
  assert.equal(core.touchCovers('task-board-plugin/packages/x/a.js', 'other-plugin/packages/x/a.js'), false)
  // 锁语义 matchOne 逐字不动：同一对形态在锁侧仍判不冲突（强制层不容错配误放）。
  // matchOne 未导出，用其唯一导出口径 patOverlap（双向调用 matchOne）验证锁侧零变化。
  assert.equal(core.patOverlap('task-board-plugin/packages/x/a.js', 'packages/x/a.js'), false, '锁语义零变化（红线）')
})

test('touchCovers: 目录锁中段单星通配——* 段匹配一层目录（task-mws9lmos，n-mwrdm0ktomce 实证）', () => {
  // 实证根因：卡 touches 声明 'web/src/features/*/api/**' 等中段单星目录锁，实际路径
  // 'web/src/features/modeling/api/ontology.ts' 被 f.indexOf(pfx)===0 字面量匹配误判越界
  // （'*' 被当字面符而非通配符）。现语义：纯 '*' 段匹配恰好一层任意非空目录。
  assert.equal(core.touchCovers('web/src/features/*/api/**', 'web/src/features/modeling/api/ontology.ts'), true, '中段单星匹配一层域名')
  assert.equal(core.touchCovers('web/src/features/*/api/**', 'web/src/features/data-query/api/ontology.ts'), true, '换一层域名同样命中')
  // 单星只吃一层：两层不匹配、缺域名段不匹配（尾部 '**' 仍锁任意深度后代，单星不跨段）
  assert.equal(core.touchCovers('web/src/features/*/api/**', 'web/src/features/a/b/api/ontology.ts'), false, '单星只匹配一段')
  assert.equal(core.touchCovers('web/src/features/*/api/**', 'web/src/features/api/ontology.ts'), false, '缺域名段不匹配')
  // 兄弟目录不误报：api 锁盖不到 lib 段（段比对失败）；lib 锁照常盖 lib 实路径
  assert.equal(core.touchCovers('web/src/features/*/lib/**', 'web/src/features/modeling/lib/ontology.ts'), true, 'lib 锁盖 lib 实路径')
  assert.equal(core.touchCovers('web/src/features/*/api/**', 'web/src/features/modeling/lib/ontology.ts'), false, 'api 锁盖不到兄弟 lib')
  // 目录锁只盖后代：锁定目录本体（'.../modeling/api'）不算后代——与无 '*' 字面量语义逐字对齐
  assert.equal(core.touchCovers('web/src/features/*/api/**', 'web/src/features/modeling/api'), false, '目录本体不盖')
  // 窄锁被宽锁覆盖：无星宽锁照旧字面量盖中段单星窄锁；中段单星锁也盖同域窄锁（段通配+** 深度）
  assert.equal(core.touchCovers('web/src/features/**', 'web/src/features/*/api/**'), true, '无星宽锁盖中段单星窄锁')
  assert.equal(core.touchCovers('web/src/features/*/api/**', 'web/src/features/modeling/api/**'), true, '中段单星锁盖同域窄锁')
  // 既有 dir/** 目录锁零行为变化（硬约束③）
  assert.equal(core.touchCovers('web/src/**', 'web/src/modeling/api/ontology.ts'), true, '无星目录锁原语义')
  assert.equal(core.touchCovers('web/src/**', 'web/src'), false, '无星目录锁原语义：目录本体仍不盖')
  // 锁语义 matchOne 逐字不动（红线）：中段单星在锁侧仍按字面量判不冲突——matchOne 未导出，
  // 用其唯一导出口径 patOverlap（双向调用 matchOne）验证锁侧零变化（同 task-mw0f2zoc 先例）。
  assert.equal(core.patOverlap('web/src/features/*/api/**', 'web/src/features/modeling/api/ontology.ts'), false, '锁语义零变化（红线）')
})

test('planOutsideTouches: 中段单星目录锁声明——实路径零越界（task-mws9lmos 复刻 n-mwrdm0ktomce）', () => {
  // 实证复刻：全量重构卡 touches 三条中段单星目录锁，features 下各域 api/lib/types 实路径
  // 原全被误报越界（Worker 被迫改写计划），现零越界；真越界（未声明子目录/域外路径）照报。
  const touches = ['web/src/features/*/api/**', 'web/src/features/*/lib/**', 'web/src/features/*/types/**']
  assert.deepEqual(core.planOutsideTouches(touches, [
    'web/src/features/modeling/api/ontology.ts',
    'web/src/features/data-query/api/ontology.ts',
    'web/src/features/modeling/lib/ontology.ts',
    'web/src/features/modeling/types/x.ts'
  ]), [], '中段单星全合规零越界')
  assert.deepEqual(core.planOutsideTouches(touches, ['web/src/features/modeling/components/Btn.tsx']), ['web/src/features/modeling/components/Btn.tsx'], '未声明子目录真越界照报')
  assert.deepEqual(core.planOutsideTouches(touches, ['web/src/lib/x.ts']), ['web/src/lib/x.ts'], 'features 外真越界照报')
})

// ===== 目录 glob 共享匹配（task-mx3p5zum，n-mx37jvre3sqy 实证）=====
// 病根：touches 声明 'a/**/*.py' 这类「目录 glob+扩展名」形态——dirLockPrefix 只认 '/**' 结尾
// 目录锁、isStarDot 只认无 '/' 的 '*.ext'，五分支全漏：27 个目录内 .py 计划文件全量误判越界，
// 逼 Worker 走 escalate。现共享 globCovers（glob→RegExp）兜底放行明确 glob 形态。
test('touchCovers: 目录 glob a/**/*.py——直接子文件与嵌套/多级后代全合规（task-mx3p5zum）', () => {
  // 实证复刻（原始卡声明形）：直接子文件 a/x.py + 嵌套 a/b/x.py + 多级深层后代
  const g = 'packages/dbgpt-serve/src/dbgpt_serve/ontology/**/*.py'
  assert.equal(core.touchCovers(g, 'packages/dbgpt-serve/src/dbgpt_serve/ontology/x.py'), true, '直接子文件')
  assert.equal(core.touchCovers(g, 'packages/dbgpt-serve/src/dbgpt_serve/ontology/sub/y.py'), true, '嵌套子目录')
  assert.equal(core.touchCovers(g, 'packages/dbgpt-serve/src/dbgpt_serve/ontology/a/b/c/d.py'), true, '多级深层后代')
  // 简式同款
  assert.equal(core.touchCovers('a/**/*.py', 'a/x.py'), true, '简式：直接子文件 a/x.py')
  assert.equal(core.touchCovers('a/**/*.py', 'a/b/x.py'), true, '简式：嵌套 a/b/x.py')
  assert.equal(core.touchCovers('a/**/*.py', 'a/b/c/x.py'), true, '简式：多级 a/b/c/x.py')
  // 负例：不同后缀 / 近后缀 / 别目录 / 前缀撞名目录——仍 outside
  assert.equal(core.touchCovers('a/**/*.py', 'a/x.mjs'), false, '不同后缀不误盖')
  assert.equal(core.touchCovers('a/**/*.py', 'a/x.pyi'), false, '近后缀不误盖（.pyi ≠ .py）')
  assert.equal(core.touchCovers('a/**/*.py', 'b/x.py'), false, '别目录仍 outside')
  assert.equal(core.touchCovers('a/**/*.py', 'ab/x.py'), false, '前缀撞名目录不误盖（ab ≠ a）')
  // 单向语义（红线，与 L1783-1785 方向敏感反例同款）：具体文件不覆盖宽 glob、
  // 计划侧含 '*' 也只当字面串不反向展开
  assert.equal(core.touchCovers('a/x.py', 'a/**/*.py'), false, '方向敏感：具体文件不盖宽 glob')
  assert.equal(core.touchCovers('a/x.py', 'a/x.py'), true, 'glob 声明下精确同名文件仍逐字命中')
  // planOutsideTouches 复刻 27 文件场景：全合规零越界；真越界照报
  const files = ['packages/dbgpt-serve/src/dbgpt_serve/ontology/x.py']
  for (let i = 1; i <= 26; i++) files.push('packages/dbgpt-serve/src/dbgpt_serve/ontology/mod' + i + '/m' + i + '.py')
  assert.equal(files.length, 27)
  assert.deepEqual(core.planOutsideTouches([g], files), [], '27 个目录内 .py 全合规零越界（旧版全误报）')
  assert.deepEqual(
    core.planOutsideTouches([g], files.concat(['packages/dbgpt-serve/src/dbgpt_serve/ontology/x.ts', 'docs/x.py'])),
    ['packages/dbgpt-serve/src/dbgpt_serve/ontology/x.ts', 'docs/x.py'],
    '后缀/目录外真越界照报（不因 glob 放开闪成全放行）')
})

test('globCovers: 共享 glob 匹配器形态矩阵 + 锁语义保守不回退红线（task-mx3p5zum）', () => {
  // '**' 段语义：尾段=任意深度后代且不盖目录本体（与 dirLockCovers 字面量语义对齐）；独段=整树
  //（isTreeGlob 同口径）；中段=零或多段完整目录段
  assert.equal(core.globCovers('a/**', 'a/x/y'), true)
  assert.equal(core.globCovers('a/**', 'a'), false, '目录本体不盖')
  assert.equal(core.globCovers('**', 'any/deep/path.js'), true, '独段 ** = 整树')
  assert.equal(core.globCovers('**/*.py', 'x.py'), true, '** 前缀可零段')
  assert.equal(core.globCovers('**/*.py', 'a/b/x.py'), true, '** 前缀跨多段')
  assert.equal(core.globCovers('**/*.py', 'a/b/x.js'), false, '后缀不符不匹配')
  // 单星整段=恰好一段非空目录；段内 '*' =零或多个非 '/' 字符（皆不跨段）
  assert.equal(core.globCovers('a/*/b.py', 'a/x/b.py'), true)
  assert.equal(core.globCovers('a/*/b.py', 'a/x/y/b.py'), false, '单星不跨段')
  assert.equal(core.globCovers('a/*.py', 'a/x.py'), true)
  assert.equal(core.globCovers('a/*.py', 'a/x/y.py'), false, '段内星不跨段')
  // 无 '*' 纯路径不进 glob 匹配（调用方既有分支负责）；'.' 逐字转义当字面量
  assert.equal(core.globCovers('a/x.py', 'a/x.py'), false, '无 glob 路径恒 false（零影响红线）')
  assert.equal(core.globCovers('a/**/*.py', 'a/x.pyy'), false, '点号字面量：不前缀匹配')
  // 锁语义保守不回退（红线，task-mws9lmos 锁侧字面量比对现状逐字不动）：matchOne/patOverlap
  // 不接入 glob 助手——目录 glob 在锁侧仍判不冲突（放宽锁判定属另行决策，本卡零越权）。
  assert.equal(core.patOverlap('a/**/*.py', 'a/x.py'), false, '锁侧不展开目录 glob（保守不回退）')
  assert.equal(core.patOverlap('**/*.js', 'src/a.js'), false, '既有 L1193 契约原样（锁侧不展开）')
  assert.equal(core.patOverlap('web/src/features/*/api/**', 'web/src/features/modeling/api/ontology.ts'), false, '既有 L1838 红线原样')
})

test('planOutsideTouches: 反向判定——计划文件不被任何 touches 模式覆盖 = 越界', () => {
  const touches = ['lib/core.mjs', 'test/**', '*.test.mjs']
  assert.deepEqual(core.planOutsideTouches(touches, ['lib/core.mjs', 'test/x.mjs', 'lib/a.test.mjs']), []) // 全合规
  assert.deepEqual(core.planOutsideTouches(touches, ['lib/core.mjs', 'lib/rpc.mjs']), ['lib/rpc.mjs'])     // 部分越界
  assert.deepEqual(core.planOutsideTouches(touches, ['docs/x.md', 'lib/rpc.mjs']), ['docs/x.md', 'lib/rpc.mjs']) // 全越界保序
  assert.deepEqual(core.planOutsideTouches(touches, []), [])                                             // 空计划
  assert.deepEqual(core.planOutsideTouches(['./lib/core.mjs'], ['lib\\core.mjs']), [])                   // 两侧都归一
  assert.deepEqual(core.planOutsideTouches(null, ['a.js']), ['a.js'])                                    // touches 空 = 全越界（跳过比对是调用方分支）
  assert.deepEqual(core.planOutsideTouches(['src/**'], ['src/**']), [])                                  // 整树计划被同宽整树覆盖
  assert.deepEqual(core.planOutsideTouches(['src/lib/**'], ['src/**']), ['src/**'])                      // 计划比声明宽 = 越界
  // 形态错配零误报（task-mw0f2zoc 的 z3ki 场景复刻）：声明带工作区前缀、计划仓库相对 → 零越界；
  // 反向同样零越界；真越界仍照报（不因形态归一闪成「全放行」）
  assert.deepEqual(core.planOutsideTouches(
    ['task-board-plugin/packages/dsh-agent-board/lib/client/task-detail.js'],
    ['packages/dsh-agent-board/lib/client/task-detail.js']), [], '前缀声明 vs 相对计划 = 同一条文件')
  assert.deepEqual(core.planOutsideTouches(
    ['packages/dsh-agent-board/lib/client/task-detail.js'],
    ['task-board-plugin/packages/dsh-agent-board/lib/client/task-detail.js']), [], '反向形态同样认')
  assert.deepEqual(core.planOutsideTouches(
    ['task-board-plugin/lib/core.mjs', 'task-board-plugin/lib/rpc.mjs'],
    ['lib/core.mjs', 'lib/other.mjs']), ['lib/other.mjs'], '形态归一不放宽真越界')
})


test('holdsFiles: in-progress(claimedBy) / verifying 两态持有文件锁，resolved/cancelled/归档即放', () => {
  const tasks = [
    mkTask({ id: 'live', status: 'in-progress', claimedBy: 'run-1', touches: ['src/**'] }),
    mkTask({ id: 'notouch', status: 'in-progress', claimedBy: 'run-2' }),
    mkTask({ id: 'noclaim', status: 'in-progress' }),
    mkTask({ id: 'pending', status: 'pending', touches: ['src/a.js'] }),
    // 锁只护「正在写」的阶段：in-progress→verifying 不断锁（驳回会回 in-progress 继续改同一批文件）
    mkTask({ id: 'verifying', status: 'verifying', touches: ['src/b.js'] }),
    // task-muwbtee1 / 用户 2026-10-06 裁决：状态流转到已完成（resolved）即放锁，未归档也放；
    // cancelled（放弃语义）与 archived（归档=纯收纳动作）同样不持锁。
    mkTask({ id: 'resolved', status: 'resolved', touches: ['src/c.js'] }),
    mkTask({ id: 'cancelled', status: 'cancelled', touches: ['src/d.js'] }),
    mkTask({ id: 'archived', status: 'archived', touches: ['src/e.js'] }),
    mkTask({ id: 'empty', status: 'in-progress', claimedBy: 'run-3', touches: [] }),
  ]
  const holds = core.holdsFiles(mkBoard(tasks))
  assert.deepEqual(holds.map(h => h.id), ['live', 'verifying'])
  assert.deepEqual(holds[0].touches, ['src/**'])
  assert.deepEqual(core.holdsFiles(null), [])
})

// ===== touches 锁随工作态：resolved 即放（task-muwbtee1；用户 2026-10-06 裁决，回调 task-muv7c8ja）四类断言 =====
test('touches 持锁①：resolved（未归档）即放锁 → 同 touches 候选下一轮自动放行', () => {
  const holder = mkTask({ id: 'holder', status: 'resolved', touches: ['src/**'] })
  const cand = mkTask({ id: 'cand', touches: ['src/a.js'], createdAt: '2026-01-02' })
  const r = core.pickDispatch(mkBoard([holder, cand]), 5, 0, null)
  assert.deepEqual(r.pendings.map(t => t.id), ['cand'])   // 完成即放：候选不再被 resolved 卡滞留
  assert.deepEqual(r.blockedTouches, [])                  // 不产生「等 resolved 卡」的等待展示态
  // 不依赖候选自身状态：resolved 不持锁只与状态口径有关（归档与否无关）
  assert.deepEqual(core.holdsFiles(mkBoard([holder])), [])
})

test('touches 持锁②：归档回归纯收纳动作——archived 与 resolved 一样不持锁（不再是唯一真释放点）', () => {
  const holder = mkTask({ id: 'holder', status: 'resolved', touches: ['src/**'] })
  const cand = mkTask({ id: 'cand', touches: ['src/a.js'], createdAt: '2026-01-02' })
  assert.deepEqual(core.pickDispatch(mkBoard([holder, cand]), 5, 0, null).pendings.map(t => t.id), ['cand'])
  holder.status = 'archived'                                                              // 归档只是收纳
  const r = core.pickDispatch(mkBoard([holder, cand]), 5, 0, null)
  assert.deepEqual(r.pendings.map(t => t.id), ['cand'])   // 放行结果与 resolved 态逐字相同（幂等无影响）
  assert.deepEqual(r.blockedTouches, [])
  assert.deepEqual(core.holdsFiles(mkBoard([holder])), [])
})

test('touches 持锁③：cancelled 立即放锁（放弃语义=不再产出，不堵同批文件）', () => {
  const holder = mkTask({ id: 'holder', status: 'in-progress', claimedBy: 'run-1', touches: ['src/**'] })
  const cand = mkTask({ id: 'cand', touches: ['src/a.js'], createdAt: '2026-01-02' })
  assert.deepEqual(core.pickDispatch(mkBoard([holder, cand]), 5, 0, null).blockedTouches, [{ id: 'cand', conflicts: ['holder'] }])
  holder.status = 'cancelled'
  assert.deepEqual(core.holdsFiles(mkBoard([holder])), [])                 // 取消即放锁（不等归档）
  const r = core.pickDispatch(mkBoard([holder, cand]), 5, 0, null)
  assert.deepEqual(r.pendings.map(t => t.id), ['cand'])
  assert.deepEqual(r.blockedTouches, [])
})

test('touches 持锁④：verifying 持锁拦候选，但 Verifier 派发（verifs）照常不受影响', () => {
  const vt = mkTask({ id: 'vt', status: 'verifying', pipeline: 'full', touches: ['src/**'] })
  const cand = mkTask({ id: 'cand', touches: ['src/a.js'], createdAt: '2026-01-02' })
  const r = core.pickDispatch(mkBoard([vt, cand]), 5, 5, null)
  assert.deepEqual(r.blockedTouches, [{ id: 'cand', conflicts: ['vt'] }])  // verifying 仍持锁
  assert.deepEqual(r.verifs.map(t => t.id), ['vt'])                       // 只读的 Verifier 不被 touches 拦
  // 驳回会回 in-progress 继续改同一批文件 → 锁在 verifying 期间不能断（放锁点是 resolved，不是 verifying）
  assert.deepEqual(core.holdsFiles(mkBoard([vt])).map(h => h.id), ['vt'])
})

// ===== touches 锁生命周期·派发级集成（真跑 poolCycle，不是纯函数级断言）=====
// e2e 场景 T 的本机等价物：场景 T 需要在宿主进程里跑（宿主须先加载新代码，见 task-muwbtee1 上报），
// 这里用真 poolCycle + 真 resolveApply 把同一条语义链在本机钉死——
// A（in-progress + claimedBy）持锁 → B（touches 重叠）本轮不派 + waitingForTouches 标注；
// A 落到 resolved（**不归档**）→ 下一轮 poolCycle 直接派 B，并清掉等待展示态。
test('poolCycle 集成：A resolved 即放锁 → B 下一轮被派发且 waitingForTouches 被清（e2e 场景 T 等价断言）', async () => {
  const SID = 'session-test-0000-0000-000000000000'
  const board = Object.assign(mkBoard([
    mkTask({ id: 'A', status: 'in-progress', claimedBy: 'run-1', claimedAt: new Date().toISOString(), touches: ['e2e-lock/x.txt'] }),
    mkTask({ id: 'B', touches: ['e2e-lock/**'], createdAt: '2026-01-02' }),
  ]), { maxWorkers: 3 })
  // 真 spawnOneShot：provider 可用 + startContinuable 返回不结算的 run（本用例只看「能不能拿到锁」）
  const ctxOver = { subagents: { list: () => ['p1'], getProvider: () => ({ inheritsParentContext: false }), start: async () => ({ id: 'run-2', dispose() {}, result: new Promise(function () {}) }), startContinuable: async () => ({ childId: 'child-1', messageId: 'msg-1' }) } }
  const { dispatch } = mkDispatch(board, { rootForSession: () => ({ id: SID }) }, ctxOver)
  // 第 1 轮：A 持锁（in-progress + claimedBy）→ B 被拦下并在卡上标注在等谁
  await dispatch.poolCycle(SID)
  const A = board.tasks.find(t => t.id === 'A'), B = board.tasks.find(t => t.id === 'B')
  assert.equal(A.status, 'in-progress')
  assert.equal(B.status, 'pending')
  assert.deepEqual(B.waitingForTouches, ['A'])
  // A 完成：resolveApply 落 resolved，**不归档**（新口径的释放点就在这一步的状态流转）
  core.resolveApply(board, A, 'run-1', 'resolved', 'done', 'worker 文本上报完成')
  assert.equal(A.status, 'resolved')
  // 第 2 轮：状态已流转到完成 → 锁即放 → B 被派发、等待展示态被清（归档与否无关）
  await dispatch.poolCycle(SID)
  assert.notEqual(B.status, 'pending')
  assert.equal(B.waitingForTouches, undefined)
})

test('touches 锁生命周期接线（源码级）：holdsFiles 两态口径 + 承接关系注释 + 无 resolved/归档放锁残留', () => {
  const src = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  // ① 两态持锁口径写在 holdsFiles 里（verifying 与 in-progress+claimedBy；resolved 已移出持锁集合）
  assert.match(src, /var holds = t\.status === 'verifying' \|\| \(t\.status === 'in-progress' && !!t\.claimedBy\)/)
  // ② 旧「锁持到归档」三态口径已退役（verifying||resolved 的耦合判定与「持锁三态」标题都不再存在）
  assert.doesNotMatch(src, /t\.status === 'verifying' \|\| t\.status === 'resolved'/)
  assert.doesNotMatch(src, /持锁三态/)
  // ③ 新口径 + 决策来源日期（用户指令）落款在注释里，防口径漂移
  assert.match(src, /状态流转到已完成（resolved）即放锁/)
  assert.match(src, /用户 2026-10-06 裁决/)
  // ④ 承接关系（主窗口即时门禁纪律 + 史诗 post-hook）写进注释——窗口期不再靠长持锁兜底
  assert.match(src, /主窗口即时门禁纪律/)
  assert.match(src, /史诗 post-hook/)
  // ⑤ 派发层不再有「resolved 时放锁」的动作调用（旧实现 releaseTouchesOnly 不存在）；
  //    并写明锁是随状态现算的派生量、没有显式放锁点（resolved 由下一轮 tick 自然放行）
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(dsp, /releaseTouchesOnly/)
  assert.match(dsp, /resolved\/cancelled\/archived 即放/)
})

// ===== 冲突三时刻补齐（task-mvonytz3）：仲裁扩权入锁 + 撞他卡锁判定 =====
// 背景：用户 2026-10-26 实证缝隙——touches 锁在 Worker 运行中被仲裁扩权时，扩出的文件不进锁注册表，
// 并行卡在同一文件上可互踩（policy.mjs/rpc.mjs/board-list.js 三起扩权未撞车纯靠运气）。
// 修法①②：卡新增 extraTouches 运行时字段（独立于 touches 审计原值，仅 task_arbitrate 可写）+
// 读侧三处（holdsFiles/touchesConflict/pickDispatch）统一按有效锁集 touches ∪ extraTouches 取——
// 扩权登记即刻参与锁语义；释放零接线（随 resolved/cancelled/archived 状态放锁）。

test('effectiveTouches: 无扩权原样返回 touches 引用（行为逐字不变）；有扩权并入去重（touches 原值不动）', () => {
  // 无扩权：同一引用返回（零新对象——读侧行为与特性引入前逐字一致）
  const t0 = mkTask({ touches: ['src/a.js'] })
  assert.equal(core.effectiveTouches(t0), t0.touches)
  assert.deepEqual(core.effectiveTouches(mkTask({})), [])     // 无 touches 无扩权 → 空
  assert.deepEqual(core.effectiveTouches(null), [])
  // 有扩权：并集新数组（touches 在前），touches 审计原值不被污染
  const t1 = mkTask({ touches: ['src/a.js'], extraTouches: ['lib/b.js'] })
  const eff = core.effectiveTouches(t1)
  assert.deepEqual(eff, ['src/a.js', 'lib/b.js'])
  assert.notEqual(eff, t1.touches)                            // 并集是新数组
  assert.deepEqual(t1.touches, ['src/a.js'])                  // 审计原值不动
  // 去重 + 非字符串/空串过滤
  const t2 = mkTask({ touches: ['src/a.js'], extraTouches: ['src/a.js', '', 42, 'lib/b.js'] })
  assert.deepEqual(core.effectiveTouches(t2), ['src/a.js', 'lib/b.js'])
  // 仅扩权无 touches：扩权文件即有效锁集
  const t3 = mkTask({ extraTouches: ['lib/x.mjs'] })
  assert.deepEqual(core.effectiveTouches(t3), ['lib/x.mjs'])
})

test('扩权入锁②：holdsFiles 持锁集合并入 extraTouches（仅扩权也持锁；resolved 即放；status 透出）', () => {
  const now = new Date().toISOString()
  const holder = mkTask({ id: 'A', status: 'in-progress', claimedBy: 'w1', claimedAt: now, touches: ['src/a.mjs'], extraTouches: ['src/b.mjs'] })
  const holds = core.holdsFiles(mkBoard([holder]))
  assert.deepEqual(holds[0].touches, ['src/a.mjs', 'src/b.mjs'], '有效锁集 = touches ∪ extraTouches')
  assert.equal(holds[0].status, 'in-progress', 'status 透出（供撞锁警示文案分态）')
  // 仅扩权无 touches：在跑也持锁（仲裁扩权核心场景——原卡 touches 为空，扩出的文件必须入锁）
  const onlyExt = mkTask({ id: 'B', status: 'in-progress', claimedBy: 'w2', claimedAt: now, extraTouches: ['lib/x.mjs'] })
  assert.deepEqual(core.holdsFiles(mkBoard([onlyExt])).map(h => [h.id, h.touches]), [['B', ['lib/x.mjs']]])
  // resolved 即放锁：extraTouches 随状态释放（字段本体留卡作审计轨，锁不再持）
  const done = mkTask({ id: 'C', status: 'resolved', touches: ['src/c.mjs'], extraTouches: ['src/d.mjs'] })
  assert.deepEqual(core.holdsFiles(mkBoard([done])), [])
  // 无扩权卡行为逐字不变：touches 原引用透出（零新对象）
  const plain = mkTask({ id: 'D', status: 'in-progress', claimedBy: 'w3', claimedAt: now, touches: ['src/e.mjs'] })
  assert.equal(core.holdsFiles(mkBoard([plain]))[0].touches, plain.touches)
})

test('扩权入锁②：touchesConflict 候选侧 extraTouches 参与判定 + pickDispatch 双向扩权拦派', () => {
  const now = new Date().toISOString()
  // 候选侧：pending 卡带 extraTouches（上轮仲裁扩权过）撞持有卡 → 被拦
  const holds = [{ id: 'h1', touches: ['src/**'], status: 'in-progress' }]
  assert.deepEqual(core.touchesConflict(mkTask({ id: 'w1', touches: ['lib/a.js'], extraTouches: ['src/b.js'] }), holds), ['h1'])
  assert.deepEqual(core.touchesConflict(mkTask({ id: 'w2', touches: ['lib/a.js'] }), holds), []) // 无扩权不撞
  // pickDispatch 双向：持有卡经 extraTouches 拦候选；候选带 extraTouches 撞持有卡 touches 也被拦
  const d = mkBoard([
    mkTask({ id: 'holder', status: 'in-progress', claimedBy: 'run-1', claimedAt: now, touches: ['src/a.mjs'], extraTouches: ['lib/x.mjs'] }),
    mkTask({ id: 'cand1', touches: ['lib/x.mjs'], createdAt: '2026-01-01' }),                          // 撞 holder 的扩权锁 → 拦
    mkTask({ id: 'cand2', touches: ['lib/y.mjs'], extraTouches: ['src/a.mjs'], createdAt: '2026-01-02' }), // 自身扩权撞 holder touches → 拦
    mkTask({ id: 'cand3', touches: ['lib/z.mjs'], createdAt: '2026-01-03' }),                          // 无撞 → 派
  ])
  const r = core.pickDispatch(d, 5, 0, null)
  assert.deepEqual(r.pendings.map(t => t.id), ['cand3'])
  assert.deepEqual(r.blockedTouches, [{ id: 'cand1', conflicts: ['holder'] }, { id: 'cand2', conflicts: ['holder'] }])
})

test('planLockConflicts: 撞他卡有效锁点名（自卡排除 / 状态分态 / extraTouches 参与 / resolved 放锁 / 零命中）', () => {
  const now = new Date().toISOString()
  const d = mkBoard([
    mkTask({ id: 'A', status: 'in-progress', claimedBy: 'w1', claimedAt: now, touches: ['src/a.mjs'], extraTouches: ['src/shared.mjs'] }),
    mkTask({ id: 'B', status: 'verifying', touches: ['src/v.mjs'] }),
    mkTask({ id: 'C', status: 'resolved', touches: ['src/done.mjs'] }),   // 已放锁 → 不命中
    mkTask({ id: 'me', status: 'in-progress', claimedBy: 'w2', claimedAt: now, touches: ['src/mine.mjs'] }),
  ])
  // 撞 A 的 touches 与 extraTouches + 撞 B（verifying 分态透出）；自卡 src/mine.mjs 排除；resolved 的 C 不命中
  const hits = core.planLockConflicts(d, 'me', ['src/a.mjs', 'src/shared.mjs', 'src/v.mjs', 'src/mine.mjs', 'src/done.mjs', 'src/free.mjs'])
  assert.deepEqual(hits, [
    { file: 'src/a.mjs', holders: [{ id: 'A', status: 'in-progress' }] },
    { file: 'src/shared.mjs', holders: [{ id: 'A', status: 'in-progress' }] },  // A 的扩权锁也拦
    { file: 'src/v.mjs', holders: [{ id: 'B', status: 'verifying' }] },
  ])
  // 零命中：无持锁卡 / 空清单 / 脏板
  assert.deepEqual(core.planLockConflicts(mkBoard([]), 'me', ['src/a.mjs']), [])
  assert.deepEqual(core.planLockConflicts(d, 'me', []), [])
  assert.deepEqual(core.planLockConflicts(null, 'me', ['src/a.mjs']), [])
  // 多卡同文件：holders 按 tasks 顺序全列出
  const d2 = mkBoard([
    mkTask({ id: 'A', status: 'in-progress', claimedBy: 'w1', claimedAt: now, touches: ['src/s.mjs'] }),
    mkTask({ id: 'B', status: 'verifying', extraTouches: ['src/s.mjs'] }),
  ])
  assert.deepEqual(core.planLockConflicts(d2, 'x', ['src/s.mjs'])[0].holders.map(h => h.id), ['A', 'B'])
})

test('扩权入锁接线（源码级）：core 三处读侧 + 仲裁登记点 + 等锁扫描点 + 工具纪律文案 + 闸口双查', () => {
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  assert.match(coreSrc, /export function effectiveTouches\(t\)/)
  assert.match(coreSrc, /export function planLockConflicts\(d, taskId, planFiles\)/)
  // holdsFiles/touchesConflict/pickDispatch 三处统一按有效锁集取
  assert.match(coreSrc, /var eff = effectiveTouches\(t\)/)
  assert.match(coreSrc, /var mine = effectiveTouches\(t\)/)
  assert.match(coreSrc, /var effT = effectiveTouches\(cands\[i\]\)/)
  const rpcSrc = readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8')
  assert.match(rpcSrc, /async function doResolveEscalation\(sid, actor, taskId, answer, action, expandTouches\)/)
  assert.match(rpcSrc, /hooksDenied\(actor\)\) return \{ ok: false, error: 'expandTouches 仅主窗口可登记/) // 角色门禁同 hooks
  assert.match(rpcSrc, /t\.waitingLock = \{ files:/)           // hold 撞锁落结构化字段（等锁链起点）
  assert.match(rpcSrc, /lockHitText\(lockHits\)/)              // 扩权冲突预检点名持锁卡
  assert.match(rpcSrc, /core\.planLockConflicts\(d, t\.id, planFiles\)/)  // 计划闸口双查第二查
  assert.match(rpcSrc, /禁止只在 answer 文字里放行/)            // 主窗口纪律同步（工具描述⑦）
  assert.match(rpcSrc, /if \(expandIn\) out\.extraTouches/)    // 无扩权时返回体形态逐字不变（字段不挂）
  // 扩权原子登记（task-mx3p5zum）：旧 `t.extraTouches.length < 20` 静默截断必须绝迹；新配额闸
  // MAX_EXTRA_TOUCHES=200（正常 touches 20 上限不动）+ 超限整批拒绝（部分成功禁止）。
  assert.doesNotMatch(rpcSrc, /extraTouches\.length < 20/, '静默截断已根除')
  assert.match(rpcSrc, /var MAX_EXTRA_TOUCHES = 200/, '扩权安全配额常量在位（正常 touches 上限 20 不受影响）')
  assert.match(rpcSrc, /本批整体拒绝且卡保持 escalated/, '超限整体拒绝 + escalation 零改动（禁止部分成功）')
  assert.match(rpcSrc, /out\.expandAdded = expandAdded/, '可观测字段 expandAdded')
  assert.match(rpcSrc, /out\.expandSkipped = expandSkipped/, '可观测字段 expandSkipped')
  assert.match(rpcSrc, /out\.expandRemaining = /, '可观测字段 expandRemaining')
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  assert.match(dsp, /等锁自动复工/)                              // poolCycle ①.5 扫描段
  assert.match(dsp, /core\.planLockConflicts\(d, wt0\.id, wt0\.waitingLock\.files\)/)
  assert.match(dsp, /锁已释放自动复工/)
})

// ===== 仲裁扩权原子登记（task-mx3p5zum，n-mx37jvre3sqy 实证）=====
// 病根：expandTouches 27 项清单只登记前 20 项（`length < 20` 静默截断），余 7 项无任何回显地丢失；
// 卡已回 pending 后第二次仲裁报 not escalated，扩权链卡死。现：配额内原子全量登记 + 超限整批拒绝
//（禁止部分成功）+ expandAdded/expandSkipped/expandDropped/expandRemaining 可观测回显。
test('仲裁扩权：27 项原子全量登记（无静默截断）+ 可观测字段 + 冲突预检覆盖末项 + 幂等补登语义', async () => {
  // 27 个目录内 .py（实证形态复刻）+ 触发 escalate → task_arbitrate 一次全落
  const py27 = []
  py27.push('packages/dbgpt-serve/src/dbgpt_serve/ontology/x.py')
  for (let i = 1; i <= 26; i++) py27.push('packages/dbgpt-serve/src/dbgpt_serve/ontology/mod' + i + '/m' + i + '.py')
  const board = mkBoard([
    mkTask({ id: 'task-mx3p', status: 'in-progress', claimedBy: 'tester', claimedAt: '2026-01-01T00:00:00Z', touches: ['lib/a.mjs'], escalation: { question: '27 个文件放行?', at: '2026-01-01T00:00:01Z' } }),
    mkTask({ id: 'task-hold', status: 'in-progress', claimedBy: 'w1', claimedAt: '2026-01-01T00:00:00Z', touches: [py27[26]] }), // 持有末项（冲突预检覆盖验证）
  ])
  const h = mkRpcHandlers(board)
  var arb = await h['resolve-escalation']({ taskId: 'task-mx3p', answer: '27 项全放行', expandTouches: py27 })
  assert.equal(arb.ok, true)
  assert.equal(arb.action, 'resume')
  // 原子全量：27 项一项不少（旧版只落 20）；返回体回显与卡上字段一致
  assert.equal(arb.extraTouches.length, 27, '27 项原子全落（无截断）')
  assert.deepEqual(arb.extraTouches, py27)
  assert.deepEqual(board.tasks.find(function (x) { return x.id === 'task-mx3p' }).extraTouches, py27, '卡上 extraTouches 27 项')
  // 可观测字段：added 全量 / skipped 空 / dropped=0 / remaining=配额-27
  assert.deepEqual(arb.expandAdded, py27)
  assert.deepEqual(arb.expandSkipped, [])
  assert.equal(arb.expandDropped, 0)
  assert.equal(arb.expandRemaining, 200 - 27)
  // 冲突预检覆盖末项（第 27 项正被 task-hold 持锁）：点名不阻断——证明预检跑的是全量清单
  //（旧版截断后末项既不落账也不进预检，静默丢冲突警示）
  assert.match(arb.conflictWarning, new RegExp('扩权冲突预检：⚔️ ' + py27[26].replace(/\./g, '\\.') + ' 正被 task-hold 持锁'), '预检点名末项持锁卡')
  // 触发端（board_report）侧锁也认：第 27 项改写会被锁（幂等补登后不重复入账）
  var arb2 = await h['resolve-escalation']({ taskId: 'task-mx3p', answer: '补登同批', expandTouches: py27.slice(0, 25) })
  assert.equal(arb2.ok, false)
  assert.equal(arb2.error, 'not escalated', '首次仲裁后卡已回 pending——幂等补登仍按原门禁拒（卡保持 escalated 才可续）')
})

test('仲裁扩权：去重跳过进 expandSkipped、无效/入参重复计 expandDropped；重复条目不双落', async () => {
  const board = mkBoard([
    mkTask({ id: 'task-d', status: 'in-progress', claimedBy: 'tester', claimedAt: '2026-01-01T00:00:00Z', touches: ['src/a.mjs'], extraTouches: ['src/b.mjs'], escalation: { question: 'q', at: '2026-01-01T00:00:01Z' } }),
  ])
  const h = mkRpcHandlers(board)
  var arb = await h['resolve-escalation']({ taskId: 'task-d', answer: '放行', expandTouches: ['src/b.mjs', './src/c.mjs', 'src/c.mjs', 'src\\c.mjs', '', 'x.mjs', 42, 'src/c.mjs'] })
  assert.equal(arb.ok, true)
  // 归一去重后有效清单 = [src/b.mjs(已在卡), src/c.mjs, x.mjs]：b 跳过、c/x 新落
  assert.deepEqual(arb.extraTouches, ['src/b.mjs', 'src/c.mjs', 'x.mjs'])
  assert.deepEqual(arb.expandAdded, ['src/c.mjs', 'x.mjs'], '新增只有 c/x')
  assert.deepEqual(arb.expandSkipped, ['src/b.mjs'], '已在卡上 → 跳过且回显（不算新增配额）')
  assert.equal(arb.expandDropped, 5, '无效/入参重复过滤计数：3×src/c.mjs 重复 + 空串 + 非字符串 = 8-3=5 条')
  assert.equal(arb.expandRemaining, 200 - 3)
  // 无 he 卡持锁 → 无 conflictWarning（返回体形态不变）
  assert.ok(!('conflictWarning' in arb))
})

test('仲裁扩权：超安全配额 200 条整批拒绝——零部分成功、卡保持 escalated、无任何落账副作用', async () => {
  const many = []
  for (let i = 1; i <= 201; i++) many.push('src/x' + i + '.py')
  const t = mkTask({ id: 'task-q', status: 'in-progress', claimedBy: 'tester', claimedAt: '2026-01-01T00:00:00Z', touches: ['lib/a.mjs'], escalation: { question: 'q', at: '2026-01-01T00:00:01Z' } })
  const board = mkBoard([t])
  const h = mkRpcHandlers(board)
  var arb = await h['resolve-escalation']({ taskId: 'task-q', answer: '放行 201 项', expandTouches: many })
  assert.equal(arb.ok, false, '超限整批拒绝')
  assert.match(arb.error, /超出 extraTouches 安全上限 200 条/)
  assert.match(arb.error, /整体拒绝且卡保持 escalated/)
  // 零副作用红线：escalation 原样在（可缩清单重仲）、extraTouches 未创建、history/messages 零追加、状态未动
  assert.ok(t.escalation, '卡保持 escalated')
  assert.equal(t.extraTouches, undefined, '无任何部分落账')
  assert.equal(t.status, 'in-progress', '状态零改动')
  const hist = (t.history || []).length, msg = (t.messages || []).length
  var arb2 = await h['resolve-escalation']({ taskId: 'task-q', answer: '重试同批', expandTouches: many })
  assert.equal(arb2.ok, false)
  assert.equal((t.history || []).length, hist, '拒绝路径零 history 追加')
  assert.equal((t.messages || []).length, msg, '拒绝路径零 messages 追加')
  // 边界合法量仍整批可落：恰好 200 新增项 → ok（配额闸不误伤合法大清单）
  const exact = []
  for (let i = 1; i <= 200; i++) exact.push('src/y' + i + '.py')
  var arb3 = await h['resolve-escalation']({ taskId: 'task-q', answer: '恰好 200 项', expandTouches: exact })
  assert.equal(arb3.ok, true, '恰好 200 项整批全落（边界量合法）')
  assert.equal(arb3.extraTouches.length, 200)
  assert.equal(arb3.expandRemaining, 0)
})

test('README 双份同步记录 touches 锁随工作态口径（状态流转到 resolved 即释放）', () => {
  const pkg = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const root = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8')
  assert.equal(pkg, root) // 两份 README 必须字节一致（npm run sync-readme 的约束）
  for (const s of ['锁随工作态', 'in-progress', 'verifying', 'resolved', 'cancelled', '归档']) {
    assert.ok(pkg.includes(s), 'README 应记录 touches 锁口径：' + s)
  }
  assert.ok(!pkg.includes('锁持到归档'), 'README 不应再记录「锁持到归档」旧口径')
})

test('README 定位段：agent 团队持久台账与治理层关键词存在（台账/治理层/审计台/流水线归机器）+ 双份逐字一致', () => {
  const pkg = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const root = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8')
  assert.equal(pkg, root) // 两份 README 必须字节一致（npm run sync-readme 的约束）
  for (const s of ['agent 团队的持久台账与治理层', '台账', '治理层', '审计台', '流水线归机器，审计台归人', '验收独立复跑', '适合谁']) {
    assert.ok(root.includes(s), 'README 定位段应含关键词：' + s)
  }
})

// ===== 派发决策（touches 拦截）=====
test('pickDispatch: touches 与活动任务冲突 → 不进 pendings，记入 blockedTouches', () => {
  const tasks = [
    mkTask({ id: 'holder', status: 'in-progress', claimedBy: 'run-1', touches: ['src/**'] }),
    mkTask({ id: 'clash', touches: ['src/a.js'], createdAt: '2026-01-01' }),
    mkTask({ id: 'free', touches: ['lib/a.js'], createdAt: '2026-01-02' }),
    mkTask({ id: 'untouched', createdAt: '2026-01-03' }), // 没声明 touches → 不被拦
  ]
  const r = core.pickDispatch(mkBoard(tasks), 5, 0, null)
  assert.deepEqual(r.pendings.map(t => t.id).sort(), ['free', 'untouched'])
  assert.deepEqual(r.blockedTouches, [{ id: 'clash', conflicts: ['holder'] }])
})

test('pickDispatch: verifying 持有文件锁（锁未断），但 verifier 派发（verifs）不受 touches 影响', () => {
  const tasks = [
    // verifying 仍持锁（驳回会回 in-progress 继续改同一批文件；放锁点是状态流转到 resolved，
    // 不是 in-progress→verifying——用户 2026-10-06 裁决）
    mkTask({ id: 'vt', status: 'verifying', pipeline: 'full', claimedBy: 'run-1', touches: ['src/**'] }),
    mkTask({ id: 'w1', touches: ['src/a.js'] }),
  ]
  const r = core.pickDispatch(mkBoard(tasks), 5, 5, null)
  assert.deepEqual(r.pendings, [])                             // 被 verifying 任务拦住，本轮不派
  assert.deepEqual(r.blockedTouches, [{ id: 'w1', conflicts: ['vt'] }])
  assert.deepEqual(r.verifs.map(t => t.id), ['vt'])            // Verifier 照常派（只读，不参与排他）
  // 反向：pending 任务声明 touches 也不影响 verifs 派发
  const tasks2 = [mkTask({ id: 'w2', touches: ['src/**'] }), mkTask({ id: 'v2', status: 'verifying', pipeline: 'full' })]
  const r2 = core.pickDispatch(mkBoard(tasks2), 5, 5, null)
  assert.deepEqual(r2.verifs.map(t => t.id), ['v2'])
})

test('pickDispatch: 未声明 touches 的任务不做任何拦截；同一轮内已派发任务立即成为锁持有者', () => {
  // 无锁持有者时，声明了 touches 的任务照常派发（锁只在 in-progress 时持有）
  const solo = mkBoard([mkTask({ id: 'solo', touches: ['src/**'] })])
  const r1 = core.pickDispatch(solo, 5, 0, null)
  assert.deepEqual(r1.pendings.map(t => t.id), ['solo'])
  assert.deepEqual(r1.blockedTouches, [])
  // 同一轮拿两个候选：第一个把 src/ 纳入锁，第二个声明重叠 → 本轮只派第一个
  const d = mkBoard([
    mkTask({ id: 'one', touches: ['src/a.js'], priority: 'critical', createdAt: '2026-01-01' }),
    mkTask({ id: 'two', touches: ['src/**'], createdAt: '2026-01-02' }),
  ])
  const r2 = core.pickDispatch(d, 5, 0, null)
  assert.deepEqual(r2.pendings.map(t => t.id), ['one'])
  assert.deepEqual(r2.blockedTouches, [{ id: 'two', conflicts: ['one'] }])
})

test('pickDispatch: frozen/dependsOn/escalation 优先级不变（touches 拦截附加在原有过滤之后）', () => {
  const tasks = [
    mkTask({ id: 'holder', status: 'in-progress', claimedBy: 'run-1', touches: ['src/**'] }),
    mkTask({ id: 'fz', frozen: true, touches: ['src/a.js'] }),                 // 冻结 → 既有语义直接排除，不记 blockedTouches
    // dep 的 touches 走 lib/：只验「依赖未满足被既有语义排除」，不与 clash 抢同一把锁
    // （holder 落到 resolved 后 dep 的依赖即满足、会被派发并拿下 src/a.js，抢锁会掩盖本条想验的语义）
    mkTask({ id: 'dep', dependsOn: ['holder'], touches: ['lib/a.js'] }),
    mkTask({ id: 'esc', escalation: { question: 'q' }, touches: ['src/a.js'] }),// 待裁决 → 排除
    mkTask({ id: 'clash', touches: ['src/a.js'] }),                            // 唯一被 touches 拦下的
  ]
  const r = core.pickDispatch(mkBoard(tasks), 5, 0, null)
  assert.deepEqual(r.pendings, [])
  assert.deepEqual(r.blockedTouches, [{ id: 'clash', conflicts: ['holder'] }])
  // 锁释放点（用户 2026-10-06 裁决）：verifying 仍持锁（驳回会回 in-progress 继续改同一批文件）；
  // 状态流转到 resolved 才真释放（resolved/归档都不再持锁），被拦任务下一轮自动恢复可派发
  const b2 = mkBoard(tasks)
  b2.tasks[0].status = 'verifying'
  const r2 = core.pickDispatch(b2, 5, 0, null)
  assert.deepEqual(r2.blockedTouches, [{ id: 'clash', conflicts: ['holder'] }])  // verifying 仍持锁
  b2.tasks[0].status = 'resolved'
  const r3 = core.pickDispatch(b2, 5, 0, null)
  assert.ok(r3.pendings.map(t => t.id).indexOf('clash') >= 0)
  assert.deepEqual(r3.blockedTouches, [])
  b2.tasks[0].status = 'archived'   // 归档幂等：已放锁态下结果逐字不变（归档回归纯收纳动作）
  const r4 = core.pickDispatch(b2, 5, 0, null)
  assert.ok(r4.pendings.map(t => t.id).indexOf('clash') >= 0)
  assert.deepEqual(r4.blockedTouches, [])
})
test('normalizeBoard: touches 脏值（非数组）收敛为空数组，缺字段任务照常', () => {
  const legacy = { tasks: [{ id: 'a', touches: 'src/a.js' }, { id: 'b' }, { id: 'c', touches: ['src/c.js'] }] }
  const d = core.normalizeBoard(legacy)
  assert.deepEqual(d.tasks[0].touches, [])
  assert.equal(d.tasks[1].touches, undefined) // 缺字段不动（老看板文件兼容）
  assert.deepEqual(d.tasks[2].touches, ['src/c.js'])
})

// ===== 孤儿回收 =====
test('isOrphan: 认领者非主会话 + 无活跃 run + 超 2 分钟', () => {
  const old = new Date(Date.now() - 200000).toISOString()
  const t = mkTask({ status: 'in-progress', claimedBy: 'run-123', claimedAt: old })
  const d = mkBoard([t])
  assert.equal(core.isOrphan(d, t, {}, Date.now()), true)
  assert.equal(core.isOrphan(d, t, { t1: {} }, Date.now()), false) // 有活跃 run
  t.claimedBy = 's1' // 主会话自己认领的
  assert.equal(core.isOrphan(d, t, {}, Date.now()), false)
  t.claimedBy = 'run-123'; t.escalation = { question: 'q' }
  assert.equal(core.isOrphan(d, t, {}, Date.now()), false) // 待裁决的不回收
  delete t.escalation; t.claimedAt = new Date().toISOString()
  assert.equal(core.isOrphan(d, t, {}, Date.now()), false) // 刚认领不超 2 分钟
})

// ===== 种子与配置 =====
test('seed: 初始看板结构', () => {
  const d = core.seed('s1')
  assert.equal(d.ownerSession, 's1'); assert.equal(d.boardMode, 'auto'); assert.deepEqual(d.tasks, [])
  assert.ok(core.vt(d))
  // poolStatus 必须存在——task_list 工具输出它，undefined 会被 lossless-JSON 校验拒
  assert.deepEqual(d.poolStatus, { workers: [], verifiers: [] })
})

test('normalizeBoard: 旧文件补 poolStatus', () => {
  const legacy = { tasks: [] }
  const d = core.normalizeBoard(legacy)
  assert.deepEqual(d.poolStatus, { workers: [], verifiers: [] })
  // 已有合法 poolStatus 不动
  const ok = { tasks: [], poolStatus: { workers: [{ id: 'w1' }], verifiers: [] } }
  assert.equal(core.normalizeBoard(ok).poolStatus.workers[0].id, 'w1')
  // 残缺的 poolStatus（缺 verifiers 数组）也修复
  const broken = { tasks: [], poolStatus: { workers: [] } }
  assert.deepEqual(core.normalizeBoard(broken).poolStatus, { workers: [], verifiers: [] })
})

test('cfg: 边界夹紧', () => {
  const c = core.cfg({ minWorkers: -1, maxWorkers: 99, minVerifiers: 99, maxVerifiers: -1 })
  assert.equal(c.minWorkers, 0); assert.equal(c.maxWorkers, 10); assert.equal(c.minVerifiers, 5); assert.equal(c.maxVerifiers, 0)
})

// ===== 回归：PRIO_RANK 使用一致性 =====
test('PRIO_RANK: 与 pickDispatch 排序一致', () => {
  // PRIO_RANK 必须有 4 档，且值与 pickDispatch 的 sort 逻辑一致
  assert.equal(core.PRIO_RANK.critical, 4); assert.equal(core.PRIO_RANK.high, 3)
  assert.equal(core.PRIO_RANK.medium, 2); assert.equal(core.PRIO_RANK.low, 1)
  // pickDispatch 优先级排序验证（已在前面测过，这里确认 PRIO_RANK 可用）
  const d = mkBoard([mkTask({ id: 'lo', priority: 'low' }), mkTask({ id: 'hi', priority: 'critical' })])
  const r = core.pickDispatch(d, 5, 0, null)
  assert.equal(r.pendings[0].id, 'hi') // critical 排前面
})

// ===== 回归：outputText 对各种 SubagentResult 形态 =====
test('outputText: 各种 ContentBlock 形态', () => {
  assert.equal(core.outputText({ output: [{ type: 'text', text: 'hello' }] }), 'hello')
  assert.equal(core.outputText({ output: [] }), '')
  assert.equal(core.outputText({ output: [{ type: 'tool_use' }] }), '') // 无 text block
  assert.equal(core.outputText({ stopReason: 'completed' }), '') // 无 output 字段
  assert.equal(core.outputText(undefined), '')
  assert.equal(core.outputText(null), '')
})

// ===== 回归：isOrphan 边界 =====
test('isOrphan: cancelled 状态不回收（不在 in-progress）', () => {
  const t = mkTask({ status: 'cancelled', claimedBy: 'run-x', claimedAt: new Date(Date.now() - 999999).toISOString() })
  assert.equal(core.isOrphan(mkBoard([t]), t, {}, Date.now()), false)
})
test('isOrphan: 刚 claim 的（<2min）不回收', () => {
  const t = mkTask({ status: 'in-progress', claimedBy: 'run-x', claimedAt: new Date().toISOString() })
  assert.equal(core.isOrphan(mkBoard([t]), t, {}, Date.now()), false)
})

// ===== 任务粒度治理（软闸门：只提示，绝不阻断）=====
test('suggestSplitOf: 常规粒度任务不提示（返回空串）', () => {
  assert.equal(suggestSplitOf(mkTask({ title: '改按钮文案', description: '把按钮文案从 A 改成 B，肉眼确认' })), '')
  assert.equal(suggestSplitOf(mkTask()), '')
  assert.equal(suggestSplitOf(undefined), '')
})

test('suggestSplitOf: description 超过 500 字符触发建议（恰好 500 不触发）', () => {
  assert.equal(suggestSplitOf(mkTask({ description: 'x'.repeat(500) })), '')
  assert.equal(suggestSplitOf(mkTask({ description: 'x'.repeat(501) })), SUGGEST_SPLIT_TEXT)
})

test('suggestSplitOf: 命中史诗特征词触发建议（title / description 任一命中）', () => {
  assert.equal(suggestSplitOf(mkTask({ title: '全量重构派发引擎' })), SUGGEST_SPLIT_TEXT)
  assert.equal(suggestSplitOf(mkTask({ title: 'T', description: '把整个看板 UI 做一遍' })), SUGGEST_SPLIT_TEXT)
  assert.equal(suggestSplitOf(mkTask({ title: 'T', description: '系统级改造' })), SUGGEST_SPLIT_TEXT)
})

test('suggestSplitOf: 建议文案含 10~30 分钟粒度与拆分出口', () => {
  assert.match(SUGGEST_SPLIT_TEXT, /10~30 分钟/)
  assert.match(SUGGEST_SPLIT_TEXT, /parentId/)
  assert.match(SUGGEST_SPLIT_TEXT, /收窄边界/)
})

test('withSplitHint: 命中时才附加 suggestSplit，未命中返回体形态不变（老调用方无感）', () => {
  const big = withSplitHint({ ok: true, task: {} }, mkTask({ title: '全量重写' }))
  assert.equal(big.suggestSplit, SUGGEST_SPLIT_TEXT)
  const small = withSplitHint({ ok: true, task: {} }, mkTask({ title: '改个错别字' }))
  assert.deepEqual(Object.keys(small), ['ok', 'task']) // 不附加 suggestSplit
  assert.equal(small.suggestSplit, undefined)
})

test('粒度治理接线：工具描述/Team 提示词/双出口返回体均已落地（源码级轻量断言）', () => {
  const src = hostSrc()
  assert.match(TASK_SIZE_CONTRACT, /建议粒度：单任务 10~30 分钟/)
  assert.match(TASK_SIZE_CONTRACT, /epic 卡/)
  assert.match(TEAM_SPLIT_RULE, /大任务必须拆分/)
  assert.match(TEAM_SPLIT_RULE, /pipeline 传 direct/)
  assert.match(TEAM_SPLIT_RULE, /parentId=父卡 id/)
  assert.match(TEAM_SPLIT_RULE, /checkParentAuto/)
  assert.match(TEAM_DECISION_TREE, /拆解决策树/)
  assert.match(TEAM_DECISION_TREE, /3\+ 个文件/)
  assert.match(TEAM_DECISION_TREE, /可独立验收/)
  assert.match(TEAM_CONTEXT_PACKING, /零记忆/)
  assert.match(TEAM_CONTEXT_PACKING, /不会自动传给子卡/)
  assert.match(TEAM_CONTEXT_PACKING, /escalate/)
  assert.ok(src.includes("' + TASK_SIZE_CONTRACT")) // task_create 工具描述已拼接契约
  // Team 提示词第 6~8 条统一经 epicSplit 门禁出口注入，dispatch 仍只调用 splitRuleOf
  assert.ok(src.includes('splitRuleOf(epicSplitOn(String(agent.id)))'))
  assert.equal((src.match(/withSplitHint\(\{ ok: true, task: t \}, t, cfg\(d\)\.epicSplit\)/g) || []).length, 2) // task_create 工具 + create-task RPC
  assert.match(src, /全量\|整体\|系统级\|全面\|重构\|所有模块\|整个/) // 史诗特征词表在位
  assert.match(src, /SPLIT_DESC_LIMIT = 500/)                        // 500 字符阈值在位
})

// ===== Team 提示词第 9 条：需求卡 → 拆解官 → 确认发布工作流引导（task-mvneoy1u）=====
test('Team 提示词第 9 条（TEAM_DECOMPOSE_FLOW）：文案要点 + dispatch 注入位置（splitRuleOf 之后恒拼接）', () => {
  const src = hostSrc()
  // 文案要点：draft 需求卡（留原文）→ task_decompose 拆解官提案 → 呈现一览 → 确认/调档 → 统一 publish
  assert.match(TEAM_DECOMPOSE_FLOW, /^9\. 需求卡工作流/)
  assert.match(TEAM_DECOMPOSE_FLOW, /draft 需求卡（保留需求原文）/)
  assert.match(TEAM_DECOMPOSE_FLOW, /task_decompose/)
  assert.match(TEAM_DECOMPOSE_FLOW, /标题\/档位\/模型\/touches/)
  assert.match(TEAM_DECOMPOSE_FLOW, /task_update 改 size\/model/)
  assert.match(TEAM_DECOMPOSE_FLOW, /统一 publish/)
  assert.match(TEAM_DECOMPOSE_FLOW, /最后防线/)
  // 注入位置（源码级）：dispatch 在 splitRuleOf(...) 之后恒拼接第 9 条——
  // 不经 splitRuleOf 出口（那是 epicSplit 门禁管的 6~8 条），第 9 条是流程引导不受其门禁
  assert.ok(src.includes("splitRuleOf(epicSplitOn(String(agent.id))) + '\\n' + TEAM_DECOMPOSE_FLOW"))
  // 第 9 条不进 splitRuleOf 出口（出口仍只拼 6~8 条，epicSplit=false 时整条不出现）
  assert.ok(!splitRuleOf(true).includes(TEAM_DECOMPOSE_FLOW))
  assert.ok(!splitRuleOf(false).includes(TEAM_DECOMPOSE_FLOW))
})

// ===== create-task 空 description 软警告（E 卡）=====
// 轻量 RPC 直调 harness：mock ctx（tools/effect/webServer）+ deps 最小面，直接调 handlers['create-task']
// extra 可覆盖默认 deps（如 epic 预检用例注入 pushSysNote 捕获 / sessionCwd 解析根）
// 幻影板防线（task-muuf0o7a）落地后，create-task 对不完整短 id 直接报错——mock 默认 sid
// 必须是完整形态（session-xxxx-xxxx-...），否则全量 create-task 用例会被防线拦住。
const FULL_SID = 'session-test-0000-0000-000000000000'
function mkRpcHandlers(board, extra, ctxExtra) {
  const state = { handlers: {}, teamModeCache: {}, feedbackCache: {}, epicSplitCache: {} }
  const tools = {} // 工具通道捕获：双通道接线测试经 __tools['task_create'].execute(...) 直调
  const ctx = Object.assign({ tools: { register(t) { tools[t.name] = t } }, effect() {}, webServer: { register() { return () => {} } } }, ctxExtra || {})
  const deps = Object.assign({
    getActorId: () => 'tester', resolveRoot: (x) => x,
    toolSessionId: () => FULL_SID, rpcSessionId: () => FULL_SID,
    rootForSession: () => null, deriveWorkMode: () => 'solo', runsFor: () => [],
    rt: async () => board, mutateLocked: (sid, fn) => fn(board),
    maybeNotify: () => {}, notifyTaskDone: () => {},
    spawnOneShot: () => {}, accumulateRunUsage: () => {}, readContextPack: async () => null,
    pushSysNote: () => {}, sessionCwd: () => '',
  }, extra || {})
  createRpc(ctx, state, deps)
  state.handlers.__tools = tools
  return state.handlers
}
const EMPTY_DESC_WARNING = '任务描述为空——Worker 只能凭标题猜需求，建议补一句目标/约束'

test('create-task RPC: description 空白（空串 / 纯空格）→ 创建成功且响应附 warning 软警告', async () => {
  let board = mkBoard([])
  let r = await mkRpcHandlers(board)['create-task']({ title: 'T', description: '' })
  assert.equal(r.ok, true); assert.equal(r.warning, EMPTY_DESC_WARNING)
  assert.equal(board.tasks.length, 1) // 软警告不拦截创建
  board = mkBoard([])
  r = await mkRpcHandlers(board)['create-task']({ title: 'T', description: '   ' }) // 纯空格同样视为空白（trim 判定）
  assert.equal(r.ok, true); assert.equal(r.warning, EMPTY_DESC_WARNING)
  assert.equal(board.tasks.length, 1)
})

test('create-task RPC: description 非空 → 响应无 warning 字段（返回体形态不变，老调用方无感）', async () => {
  const board = mkBoard([])
  const r = await mkRpcHandlers(board)['create-task']({ title: 'T', description: '把按钮文案从 A 改成 B，肉眼确认' })
  assert.equal(r.ok, true)
  assert.equal('warning' in r, false)
  assert.equal(board.tasks.length, 1)
})

// ===== 调研门禁（task-mute6zpw）：warning 族扩展 + epic 发布预检 + 读包失败落卡 =====
// 纯函数口径在 core.mjs（isTreeGlob/createTaskWarnings/epicPrecheck/epicPrecheckNote）；
// 这里既测纯函数矩阵，也经 mkRpcHandlers 直调验证双通道接线（warning 合并、publish 预检投递）。

test('isTreeGlob: 仅「以 /** 结尾或恰为 **」算整树 glob', () => {
  for (const p of ['**', 'src/**', './src/**', 'src\\**', 'a/b/**']) assert.equal(core.isTreeGlob(p), true, p)
  for (const p of ['src/*', 'src/**/*.mjs', '*.mjs', 'src/x.mjs', '', '**x']) assert.equal(core.isTreeGlob(p), false, p)
})

test('createTaskWarnings: 触发/不触发矩阵（pipeline × touches × 调研上下文）', () => {
  // ① description 空白（沿用 E 卡既有文案，逐字一致）
  assert.deepEqual(core.createTaskWarnings(mkTask({ description: ' ' })), [EMPTY_DESC_WARNING])
  // ② full/work + touches 非空 + contextFiles/contextNotes 皆空 → 无调研上下文警告
  const noCtx = core.createTaskWarnings(mkTask({ description: 'd', pipeline: 'full', touches: ['lib/a.mjs'] }))
  assert.equal(noCtx.length, 1); assert.match(noCtx[0], /未附调研上下文/)
  const work = core.createTaskWarnings(mkTask({ description: 'd', pipeline: 'work', touches: ['lib/a.mjs'] }))
  assert.equal(work.length, 1); assert.match(work[0], /未附调研上下文/)
  // 有 contextFiles 或 contextNotes 任一 → ②不触发
  assert.deepEqual(core.createTaskWarnings(mkTask({ description: 'd', touches: ['lib/a.mjs'], context: { files: ['lib/a.mjs'], notes: '' } })), [])
  assert.deepEqual(core.createTaskWarnings(mkTask({ description: 'd', touches: ['lib/a.mjs'], context: { files: [], notes: '结论' } })), [])
  // pipeline=direct 或 touches 为空 → ②③都不触发
  assert.deepEqual(core.createTaskWarnings(mkTask({ description: 'd', pipeline: 'direct', touches: ['src/**'] })), [])
  assert.deepEqual(core.createTaskWarnings(mkTask({ description: 'd', touches: [] })), [])
  // ③ 整树 glob（与 ② 同现时的数组序：② 在前 ③ 在后）
  const both = core.createTaskWarnings(mkTask({ description: 'd', touches: ['src/**'] }))
  assert.equal(both.length, 2); assert.match(both[0], /未附调研上下文/); assert.match(both[1], /整树 glob/)
  // 有调研上下文时只剩 ③
  const globOnly = core.createTaskWarnings(mkTask({ description: 'd', touches: ['src/**'], context: { files: [], notes: 'n' } }))
  assert.equal(globOnly.length, 1); assert.match(globOnly[0], /整树 glob/)
})

test('create-task RPC: touches 非空且无调研上下文 → warning 附「未附调研上下文」（软提示不拦截）', async () => {
  const board = mkBoard([])
  const r = await mkRpcHandlers(board)['create-task']({ title: '改 lib/x.mjs 的返回值', description: '明确描述', touches: ['lib/x.mjs'] })
  assert.equal(r.ok, true); assert.match(r.warning, /未附调研上下文/); assert.equal(board.tasks.length, 1)
})

test('create-task RPC: 整树 glob → warning 附「整树 glob」；pipeline=direct 不触发 a/b', async () => {
  let board = mkBoard([])
  let r = await mkRpcHandlers(board)['create-task']({ title: '调整 src 目录的一批样式', description: 'd', touches: ['src/**'], contextNotes: '已调研' })
  assert.equal(r.ok, true); assert.match(r.warning, /整树 glob/); assert.ok(!/未附调研上下文/.test(r.warning))
  board = mkBoard([])
  r = await mkRpcHandlers(board)['create-task']({ title: '改 src 下某个开关', description: 'd', pipeline: 'direct', touches: ['src/**'] })
  assert.equal(r.ok, true); assert.equal('warning' in r, false)
})

test('create-task RPC: 空描述 + 无调研上下文 + 整树 glob → 三条合并为一条 warning（；分隔）', async () => {
  const board = mkBoard([])
  const r = await mkRpcHandlers(board)['create-task']({ title: '改 src 一批文件', description: '', touches: ['src/**'] })
  assert.equal(r.ok, true)
  assert.match(r.warning, /任务描述为空/); assert.match(r.warning, /未附调研上下文/); assert.match(r.warning, /整树 glob/)
  assert.equal(r.warning.split('；').length, 3)
})

// ===== 任务起草 lint（proposal n-muwlpbspl3w2）：四规则 lintWarnings[]，不阻塞 =====
// 与「调研门禁」（createTaskWarnings，瞬态 warning）正交：这是起草质量持久诊断（存 task.lintWarnings[]，
// get-tasks 透出、详情页 ⚠️ 行）。纯函数 draftLint 在 core.mjs，双仓库歧义读盘经 io 注入。

test('touchDirPrefix: 剥 glob 尾段得目录前缀（裸文件名/纯 ** 无锚点 → 空）', () => {
  assert.equal(core.touchDirPrefix('packages/dsh-agent-board/**'), 'packages/dsh-agent-board')
  assert.equal(core.touchDirPrefix('src/**'), 'src')
  assert.equal(core.touchDirPrefix('src/x.mjs'), 'src')
  assert.equal(core.touchDirPrefix('a/b/c.mjs'), 'a/b')
  assert.equal(core.touchDirPrefix('core.mjs'), '')   // 裸文件名无目录锚点，不参与判重
  assert.equal(core.touchDirPrefix('**'), '')
})

test('ambiguousTouch: ≥2 子目录同名命中 → 返回相对路径原文；绝对路径/盘符/裸名/缺 io → null', () => {
  const two = { root: 'ws', subdirs: ['task-board-plugin', 'task-board-federation', 'other'], dirExists: (p) => p === path.join('ws', 'task-board-plugin', 'packages/dsh-agent-board') || p === path.join('ws', 'task-board-federation', 'packages/dsh-agent-board') }
  assert.equal(core.ambiguousTouch(['packages/dsh-agent-board/core.mjs'], two), 'packages/dsh-agent-board/core.mjs')
  const one = { root: 'ws', subdirs: ['task-board-plugin', 'other'], dirExists: (p) => p === path.join('ws', 'task-board-plugin', 'packages/dsh-agent-board') }
  assert.equal(core.ambiguousTouch(['packages/dsh-agent-board/core.mjs'], one), null)
  assert.equal(core.ambiguousTouch(['/abs/pkg/core.mjs'], two), null)          // 绝对路径不判
  assert.equal(core.ambiguousTouch(['C:\\abs\\pkg\\core.mjs'], two), null)     // 盘符不判
  assert.equal(core.ambiguousTouch(['core.mjs'], two), null)                  // 裸文件名不判
  assert.equal(core.ambiguousTouch(['src/**'], null), null)                   // 缺 io → 零 IO 安全
  assert.equal(core.ambiguousTouch(['src/**'], { subdirs: ['a', 'b'] }), null) // 缺 dirExists → 退化为不触发
})

test('draftLint: 四规则各一触发 + 各一不触发（纯函数矩阵）', () => {
  const io2 = { root: 'ws', subdirs: ['a', 'b'], dirExists: (p) => p === path.join('ws', 'a', 'pkg') || p === path.join('ws', 'b', 'pkg') }
  // ① 整树 glob：触发 / 不触发（精确到文件级不触发）
  const t1 = mkTask({ title: '修复样式', description: 'd', acceptance: 'node --test', touches: ['src/**'] })
  assert.ok(core.draftLint(t1).includes(core.TREE_GLOB_LINT))
  assert.ok(!core.draftLint(mkTask({ title: '修复样式', description: 'd', acceptance: 'node --test', touches: ['src/x.mjs'] })).includes(core.TREE_GLOB_LINT))
  // ② 双仓库歧义：触发 / 不触发（目录前缀在两个子目录下都存在才算歧义）
  const t2 = mkTask({ title: '修复 x', description: 'd', acceptance: 'node --test', touches: ['pkg/core.mjs'] })
  assert.match(core.draftLint(t2, io2).find((w) => w.indexOf(core.AMBIGUOUS_PATH_LINT) === 0), /pkg\/core\.mjs/)
  const io1 = { root: 'ws', subdirs: ['a', 'b'], dirExists: (p) => p === path.join('ws', 'a', 'pkg') }
  assert.equal(core.draftLint(t2, io1).find((w) => w.indexOf(core.AMBIGUOUS_PATH_LINT) === 0), undefined)
  // ③ full 无验收：触发 / 不触发（work 档或有验收不触发）
  assert.ok(core.draftLint(mkTask({ title: '修复 x', description: 'd', pipeline: 'full', acceptance: '' })).includes(core.FULL_NO_ACCEPTANCE_LINT))
  assert.ok(!core.draftLint(mkTask({ title: '修复 x', description: 'd', pipeline: 'work', acceptance: '' })).includes(core.FULL_NO_ACCEPTANCE_LINT))
  assert.ok(!core.draftLint(mkTask({ title: '修复 x', description: 'd', pipeline: 'full', acceptance: 'node --test' })).includes(core.FULL_NO_ACCEPTANCE_LINT))
  // ④ 标题缺动词 / 描述空：触发 / 不触发
  const t4 = mkTask({ title: '看板规则', description: 'd', acceptance: 'node --test' })
  assert.ok(core.draftLint(t4).includes(core.TITLE_NO_VERB_LINT))
  const t4n = mkTask({ title: '修复 lint 规则', description: '明确描述', acceptance: 'node --test' })
  assert.ok(!core.draftLint(t4n).includes(core.TITLE_NO_VERB_LINT))
  assert.ok(!core.draftLint(t4n).includes(core.EMPTY_DESC_WARNING))
  assert.ok(core.draftLint(mkTask({ title: '修复 x', description: '', acceptance: 'node --test' })).includes(core.EMPTY_DESC_WARNING))
})

test('create-task RPC: 起草 lint 落卡 lintWarnings[]，get-tasks 透出（不阻断创建）', async () => {
  const board = mkBoard([])
  const h = mkRpcHandlers(board)
  const r = await h['create-task']({ title: '修复 lint 规则', description: '明确描述', touches: ['src/**'], acceptance: 'node --test' })
  assert.equal(r.ok, true)
  // task-mvbealtf：自动派发形态的建卡返回体 lintWarnings 尾部带派发预警（瞬态）——
  // 落卡/get-tasks 透出的持久 lintWarnings 不含该行（详情页不残留过期文案）
  assert.deepEqual(r.task.lintWarnings, [core.TREE_GLOB_LINT, core.DISPATCH_NOW_LINT])
  const got = await h['get-tasks']({})
  assert.deepEqual(got.tasks[0].lintWarnings, [core.TREE_GLOB_LINT])
})

test('update-task RPC: 改标题后重算 lintWarnings（无动词标题触发，改回动词清空）', async () => {
  const board = mkBoard([mkTask({ id: 't1', title: '修复 x', description: 'd', acceptance: 'node --test' })])
  const h = mkRpcHandlers(board)
  assert.equal(board.tasks[0].lintWarnings, undefined) // 直接建卡无字段（老卡零字段）
  const r = await h['update-task']({ taskId: 't1', title: '看板规则' })
  assert.deepEqual(r.task.lintWarnings, [core.TITLE_NO_VERB_LINT])
  const r2 = await h['update-task']({ taskId: 't1', title: '修复 lint 规则' })
  assert.deepEqual(r2.task.lintWarnings, [])
})

test('起草 lint：老卡无 lintWarnings 字段 → get-tasks 照常返回不炸（零字段兼容）', async () => {
  const board = mkBoard([mkTask({ id: 'old', title: '老卡', description: 'd', acceptance: 'node --test' })])
  const h = mkRpcHandlers(board)
  const got = await h['get-tasks']({})
  assert.equal(got.tasks.length, 1)
  assert.equal(got.tasks[0].lintWarnings, undefined) // 不补造字段，undefined 不炸
})

test('起草 lint 接线：四入口 draftLint 落卡 + 详情 ⚠️ 行 + README 双份（源码级断言）', () => {
  const host = hostSrc()
  assert.equal((host.match(/t\.lintWarnings = draftLint\(t, draftLintIo\(sid, d\.ownerCwd\)/g) || []).length, 4) // task_create/create-task/task_update/update-task 四入口
  assert.equal((host.match(/function draftLintIo\(/g) || []).length, 1) // IO 注入 helper 单一出处
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  assert.match(coreSrc, /export function draftLint\(t, io\)/)
  assert.match(coreSrc, /export function ambiguousTouch\(touches, io\)/)
  assert.match(coreSrc, /export function touchDirPrefix\(p\)/)
  assert.match(coreSrc, /TREE_GLOB_LINT = 'touches 粒度过粗，几乎锁整仓'/)
  assert.match(coreSrc, /AMBIGUOUS_PATH_LINT = '路径双仓库歧义，建议加仓库前缀'/)
  assert.match(coreSrc, /FULL_NO_ACCEPTANCE_LINT = 'full 管线建议带验收命令'/)
  assert.match(coreSrc, /TITLE_NO_VERB_LINT = '标题缺动作动词/)
  const detail = readFileSync(new URL('../lib/client/task-detail.js', import.meta.url), 'utf8')
  assert.match(detail, /task\.lintWarnings\.map\(function \(w, i\)/) // 详情 ⚠️ 行小块
  const pkgReadme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const rootReadme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8')
  assert.equal((pkgReadme.match(/lintWarnings\[\]/g) || []).length, 2)  // 包 README 双处（调研门禁 + 三档通用）
  assert.equal((rootReadme.match(/lintWarnings\[\]/g) || []).length, 2) // 根 README 同步双处
})

// ===== 建卡派发预警（task-mvbealtf / 巡检反馈 n-mvba2neatqoa）=====
// 自动派发形态的建卡返回体 lintWarnings 尾部追加 DISPATCH_NOW_LINT（瞬态不落卡）；
// draft/manual/direct/依赖未满足形态不带。纯函数在 core.mjs，双通道经 rpc.mjs 接线。

test('willAutoDispatch: 自动派发形态矩阵（pending+auto+非direct+依赖满足才 true）', () => {
  const depDone = mkTask({ id: 'dep', status: 'resolved' })
  const depOpen = mkTask({ id: 'dep', status: 'pending' })
  // 命中：pending + auto + full/work + 无依赖（或依赖已 resolved）
  assert.equal(core.willAutoDispatch(mkBoard([]), mkTask({})), true)
  assert.equal(core.willAutoDispatch(mkBoard([]), mkTask({ pipeline: 'work' })), true)
  assert.equal(core.willAutoDispatch(mkBoard([depDone]), mkTask({ dependsOn: ['dep'] })), true)
  // 不命中：draft / manual / direct / 依赖未满足
  assert.equal(core.willAutoDispatch(mkBoard([]), mkTask({ status: 'draft' })), false)
  assert.equal(core.willAutoDispatch(mkBoard([]), mkTask({ assignMode: 'manual' })), false)
  assert.equal(core.willAutoDispatch(mkBoard([]), mkTask({ pipeline: 'direct' })), false)
  assert.equal(core.willAutoDispatch(mkBoard([depOpen]), mkTask({ dependsOn: ['dep'] })), false)
  // 异常入参零炸
  assert.equal(core.willAutoDispatch(null, null), false)
  assert.equal(core.willAutoDispatch(mkBoard([]), null), false)
})

test('appendDispatchWarning: 命中换浅拷贝追加预警（持久本体不动），未命中原样返回', () => {
  const t = mkTask({})
  t.lintWarnings = [core.TITLE_NO_VERB_LINT]
  const out = { ok: true, task: t }
  const r = core.appendDispatchWarning(out, mkBoard([]), t)
  assert.deepEqual(r.task.lintWarnings, [core.TITLE_NO_VERB_LINT, core.DISPATCH_NOW_LINT])
  assert.deepEqual(t.lintWarnings, [core.TITLE_NO_VERB_LINT]) // 持久数组不被污染
  assert.notEqual(r.task, t)                                  // 响应是浅拷贝，本体不换
  // 未命中：draft 形态原样返回（同一 task 引用，零字段漂移）
  const td = mkTask({ status: 'draft' })
  const outd = { ok: true, task: td }
  assert.equal(core.appendDispatchWarning(outd, mkBoard([]), td).task, td)
  // 异常入参原样返回
  assert.equal(core.appendDispatchWarning(null, mkBoard([]), t), null)
  assert.equal(core.appendDispatchWarning({ ok: false }, mkBoard([]), t).task, undefined)
})

test('create-task RPC: 自动派发形态返回体带派发预警；draft/direct 形态不带（双形态断言）', async () => {
  // ① 自动派发形态（缺省 draft=false + auto + 非 direct + 无依赖）→ 返回体带预警，落卡不带
  let board = mkBoard([])
  let h = mkRpcHandlers(board)
  let r = await h['create-task']({ title: '修复预警', description: '明确描述', acceptance: 'node --test' })
  assert.equal(r.ok, true)
  assert.ok(r.task.lintWarnings.includes(core.DISPATCH_NOW_LINT))
  assert.ok(!board.tasks[0].lintWarnings.includes(core.DISPATCH_NOW_LINT)) // 瞬态不落卡
  // ② draft:true 占位形态 → 不带
  board = mkBoard([])
  h = mkRpcHandlers(board)
  r = await h['create-task']({ title: '修复预警', description: '明确描述', acceptance: 'node --test', draft: true })
  assert.equal(r.ok, true)
  assert.ok(!r.task.lintWarnings.includes(core.DISPATCH_NOW_LINT))
  // ③ direct 管线形态（不进池）→ 不带
  board = mkBoard([])
  h = mkRpcHandlers(board)
  r = await h['create-task']({ title: '解释一下 lint 是什么', description: '说明一下', pipeline: 'direct' })
  assert.equal(r.ok, true)
  assert.ok(!(r.task.lintWarnings || []).includes(core.DISPATCH_NOW_LINT))
  // ④ 依赖未满足形态（不会立即派发）→ 不带
  board = mkBoard([mkTask({ id: 'dep', title: '修复前置', status: 'pending' })])
  h = mkRpcHandlers(board)
  r = await h['create-task']({ title: '修复预警', description: '明确描述', acceptance: 'node --test', dependsOn: ['dep'] })
  assert.equal(r.ok, true)
  assert.ok(!r.task.lintWarnings.includes(core.DISPATCH_NOW_LINT))
})

test('task_create 工具: 自动派发形态返回体带派发预警；draft:true 不带（工具通道接线）', async () => {
  // ① 自动派发形态 → 带
  let board = mkBoard([])
  let h = mkRpcHandlers(board)
  let r = await h.__tools['task_create'].execute({ title: '修复预警', description: '明确描述', acceptance: 'node --test' })
  assert.equal(r.ok, true)
  assert.ok(r.task.lintWarnings.includes(core.DISPATCH_NOW_LINT))
  assert.ok(!board.tasks[0].lintWarnings.includes(core.DISPATCH_NOW_LINT)) // 落卡不含
  // ② draft:true → 不带
  board = mkBoard([])
  h = mkRpcHandlers(board)
  r = await h.__tools['task_create'].execute({ title: '修复预警', description: '明确描述', acceptance: 'node --test', draft: true })
  assert.equal(r.ok, true)
  assert.ok(!r.task.lintWarnings.includes(core.DISPATCH_NOW_LINT))
})

test('建卡派发预警接线：双通道调用 + draft 参数说明加重 + core 三件套（源码级断言）', () => {
  const host = hostSrc()
  // 双通道同口径：task_create 工具 + create-task RPC 各一次调用
  assert.equal((host.match(/appendDispatchWarning\(__out, d, t\)/g) || []).length, 1) // task_create 工具
  assert.equal((host.match(/appendDispatchWarning\(out, d, t\)/g) || []).length, 1)  // create-task RPC
  // 工具 draft 参数说明加重：点名占位/测试卡请显式 draft:true
  assert.match(host, /不派发的占位\/测试卡请显式 draft:true/)
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  assert.match(coreSrc, /export function willAutoDispatch\(d, t\)/)
  assert.match(coreSrc, /export function appendDispatchWarning\(out, d, t\)/)
  assert.match(coreSrc, /DISPATCH_NOW_LINT = '此卡将立即进入派发池（约 1s 内被 Worker 领取）；想先占位请 draft:true 建草稿'/)
})

test('epicPrecheck: 字段有无 + 路径存在性（exists 注入），direct/归档子任务不参与', () => {
  const kids = [
    mkTask({ id: 'k1', title: '无材料', parentId: 'ep', context: { files: [], notes: '' } }),
    mkTask({ id: 'k2', title: '有笔记', parentId: 'ep', context: { files: [], notes: '结论' } }),
    mkTask({ id: 'k3', title: '路径全不存在', parentId: 'ep', context: { files: ['a.mjs', 'b.mjs:L3-L9'], notes: '' } }),
    mkTask({ id: 'k4', title: '路径存在', parentId: 'ep', context: { files: ['c.mjs'], notes: '' } }),
    mkTask({ id: 'k5', title: 'direct 跳过', parentId: 'ep', pipeline: 'direct', context: { files: [], notes: '' } }),
    mkTask({ id: 'k6', title: '归档跳过', parentId: 'ep', status: 'archived', context: { files: [], notes: '' } }),
  ]
  const pre = core.epicPrecheck(kids, 'ep', (p) => p === 'c.mjs')
  assert.equal(pre.total, 4) // direct/归档不计入 N
  assert.deepEqual(pre.missing.map((m) => m.id), ['k1', 'k3'])
  assert.match(pre.missing[0].reason, /无 contextFiles/)
  assert.match(pre.missing[1].reason, /全部不存在/)
  // 锚点 :L 段先剥掉再查存在性（'b.mjs:L3-L9' 以 'b.mjs' 查 exists）；
  // 可选「 — 一句用途」后缀同样剥掉（瘦身清单条目写法，task-muvjs392）——存在性是对文件而言的。
  // some 短路：第一条 false 才会继续查第二条，正好把两种剥法都走一遍。
  const seen = []
  const pre2 = core.epicPrecheck([mkTask({ id: 'x', parentId: 'ep', context: { files: ['b.mjs:L3-L9', 'd.mjs:L1-L5 — 状态机主循环'], notes: '' } })], 'ep', (p) => { seen.push(p); return p === 'd.mjs' })
  assert.deepEqual(seen, ['b.mjs', 'd.mjs'])   // 锚点与用途都剥掉，落到纯路径
  assert.deepEqual(pre2.missing, [])           // d.mjs 存在 → 不判缺材料
})

// task-mwcjr8g5 端到端回归锁：真实病例条目（无 L 锚点/逗号多段/中文路径/Windows 盘符）喂 epicPrecheck。
// 修复前：ANCHOR_TAIL 不匹配 → .file 含锚点原串 → exists 拿 'docs/政策原文目录.md:1-191' 这种串去查 →
// 全部 false → 整卡误报「预研文件路径全部不存在」（one_ledger epic task-mwc8un2h 发布时 7 子卡全中）。
test('epicPrecheck: 无 L 锚点/多段/中文路径条目端到端不误报（task-mwcjr8g5 回归锁）', () => {
  const REAL = [
    'docs/政策原文目录.md:1-191 — 语料、规则映射与版本边界',
    'backend/app/core/law_coverage.py:1-170 — 法源反向索引与缺口',
    'backend/app/core/rule_engine.py:90-180,2240-2674 — 判定链',
    'C:\\x\\a.js:10 — 入口',
  ]
  const kid = mkTask({ id: 'r1', title: '真实条目', parentId: 'ep', context: { files: REAL, notes: '' } })
  // exists 桩只认**剥净后的纯路径**（文件真实存在的语义）；some 首条命中即短路
  const seen = []
  const pre = core.epicPrecheck([kid], 'ep', (p) => { seen.push(p); return p === 'docs/政策原文目录.md' })
  assert.deepEqual(seen, ['docs/政策原文目录.md'])  // exists 收到的是剥净路径，而非 ':1-191' 原串（误报根源的正面证据）
  assert.deepEqual(pre.missing, [])                 // 修复后不误报
  // 多文件迭代口径：首条（剥净后）不存在 → some 继续查第二条，第二条存在 → 不判缺材料
  const seen2 = []
  const pre2 = core.epicPrecheck([mkTask({ id: 'r2', title: '部分缺', parentId: 'ep', context: { files: ['docs/missing.md:5-10 — 缺', 'backend/app/core/law_coverage.py:1-170 — 法源反向索引与缺口'], notes: '' } })], 'ep', (p) => { seen2.push(p); return p === 'backend/app/core/law_coverage.py' })
  assert.deepEqual(seen2, ['docs/missing.md', 'backend/app/core/law_coverage.py'])
  assert.deepEqual(pre2.missing, [])
})

test('epicPrecheckNote: 全部有材料 → 空串（不打扰）；有缺失 → N/M 汇总文案（超 5 条折叠）', () => {
  assert.equal(core.epicPrecheckNote({ total: 3, missing: [] }), '')
  assert.equal(core.epicPrecheckNote(null), '')
  const note = core.epicPrecheckNote({ total: 3, missing: [{ id: 'k1', title: '无材料', reason: '无 contextFiles/contextNotes' }] })
  assert.match(note, /epic 发布预检：3 个子任务中 1 个无调研注入/)
  assert.match(note, /k1「无材料」/)
  const many = { total: 7, missing: [1, 2, 3, 4, 5, 6].map((i) => ({ id: 'k' + i, title: 't' + i, reason: 'r' })) }
  const note2 = core.epicPrecheckNote(many)
  assert.match(note2, /7 个子任务中 6 个无调研注入/); assert.match(note2, /等/)
})

test('update-task RPC: 发布 epic（有子任务缺调研注入）→ pushSysNote 汇总 + 响应挂 epicPrecheck；全有材料不打扰', async () => {
  const notes = []
  const board = mkBoard([
    mkTask({ id: 'ep', title: '史诗', status: 'draft' }),
    mkTask({ id: 'c1', title: '子任务1', parentId: 'ep', status: 'draft', context: { files: [], notes: '' } }),
    mkTask({ id: 'c2', title: '子任务2', parentId: 'ep', status: 'draft', context: { files: [], notes: 'n' } }),
  ])
  const handlers = mkRpcHandlers(board, { pushSysNote: (sid, text, taskId) => notes.push({ text, taskId }) })
  const r = await handlers['update-task']({ taskId: 'ep', publish: true })
  assert.equal(r.ok, true)
  assert.equal(board.tasks[0].status, 'pending') // 照常发布，预检不阻断
  assert.equal(notes.length, 1)
  assert.match(notes[0].text, /epic 发布预检：2 个子任务中 1 个无调研注入/)
  assert.match(notes[0].text, /c1「子任务1」/)
  assert.equal(notes[0].taskId, 'ep')
  assert.ok(r.epicPrecheck && r.epicPrecheck.missing.length === 1)
  // 全部有材料 → 不投递、响应不挂字段（「不打扰」口径）
  const notes2 = []
  const board2 = mkBoard([
    mkTask({ id: 'ep2', title: '史诗2', status: 'draft' }),
    mkTask({ id: 'c3', title: '子任务3', parentId: 'ep2', status: 'draft', context: { files: [], notes: 'n' } }),
  ])
  const h2 = mkRpcHandlers(board2, { pushSysNote: (sid, text) => notes2.push(text) })
  const r2 = await h2['update-task']({ taskId: 'ep2', publish: true })
  assert.equal(r2.ok, true); assert.equal(notes2.length, 0); assert.equal('epicPrecheck' in r2, false)
  // 非 draft 发布被拒（not a draft）→ 不预检不投递：ep2 已是 pending，重复 publish 应被拒
  const r3 = await h2['update-task']({ taskId: 'ep2', publish: true })
  assert.equal(r3.ok, false); assert.match(r3.error, /not a draft/); assert.equal(notes2.length, 0)
})

// ===== 调研遵循·host 三件套（task-mutnj3a4）：touches→suggestedContextFiles 桥接 + Verifier 归因 + 驳回 hint =====

test('suggestContextFiles: glob 跳过 / 锚点剥离 / 存在性过滤 / 去重 / 上限 20 全矩阵', () => {
  // 非数组 / 空条目 / 非字符串 → 空
  assert.deepEqual(core.suggestContextFiles(null, () => true), [])
  assert.deepEqual(core.suggestContextFiles(['', '  ', 42], () => true), [])
  // glob 条目（* ? [ ] { } 任一）跳过；具体文件保留
  assert.deepEqual(core.suggestContextFiles(['src/**', '*.mjs', 'a?.js', 'x/[ab].js', 'x/{a,b}.js', 'lib/a.mjs'], () => true), ['lib/a.mjs'])
  // 锚点 :L 段剥掉后再查存在性，返回剥锚后的相对原样
  const seen = []
  const r = core.suggestContextFiles(['lib/a.mjs:L10-L20'], (p) => { seen.push(p); return true })
  assert.deepEqual(r, ['lib/a.mjs']); assert.deepEqual(seen, ['lib/a.mjs'])
  // task-mwcjr8g5：不带 L 的锚点 / 逗号多段同样剥净（touches 写卡两种形态并存，同口径受益）
  const seenNoL = []
  const rNoL = core.suggestContextFiles(['lib/a.mjs:10-20', 'lib/b.mjs:90-180,2240-2674'], (p) => { seenNoL.push(p); return true })
  assert.deepEqual(rNoL, ['lib/a.mjs', 'lib/b.mjs'])
  assert.deepEqual(seenNoL, ['lib/a.mjs', 'lib/b.mjs'])
  // 存在性过滤：不存在的剔除
  assert.deepEqual(core.suggestContextFiles(['a.mjs', 'b.mjs'], (p) => p === 'b.mjs'), ['b.mjs'])
  // exists 抛异常视为不存在（宁缺勿滥）
  assert.deepEqual(core.suggestContextFiles(['a.mjs'], () => { throw new Error('x') }), [])
  // exists 缺省 → 退化为只做 glob/锚点过滤（与 epicPrecheck 同口径）
  assert.deepEqual(core.suggestContextFiles(['a.mjs', 'src/**']), ['a.mjs'])
  // 去重（按剥锚后原串）+ 顺序保持
  assert.deepEqual(core.suggestContextFiles(['a.mjs', 'a.mjs:L5', 'b.mjs', 'a.mjs'], () => true), ['a.mjs', 'b.mjs'])
  // 上限 20（与 contextFiles 上限一致）
  const many = []
  for (let i = 0; i < 25; i++) many.push('f' + i + '.mjs')
  assert.equal(core.suggestContextFiles(many, () => true).length, 20)
})

test('attachContextSuggestions: 触发②且有建议 → warning 补尾 + 挂字段；否则形态不变', () => {
  // 触发：warnings 含无调研警告且 touches 有可建议文件
  const out = { ok: true }
  const warns = core.createTaskWarnings(mkTask({ description: 'd', touches: ['lib/a.mjs'] }))
  const suggested = core.attachContextSuggestions(out, warns, ['lib/a.mjs'], () => true)
  assert.deepEqual(suggested, ['lib/a.mjs'])
  assert.deepEqual(out.suggestedContextFiles, ['lib/a.mjs'])
  assert.match(warns[0], /可直接 task_update contextFiles 补上/)
  // 不触发①：无「未附调研上下文」警告（已有调研上下文）→ null，out 不挂字段
  const out2 = { ok: true }
  const warns2 = core.createTaskWarnings(mkTask({ description: 'd', touches: ['lib/a.mjs'], context: { files: [], notes: 'n' } }))
  assert.equal(core.attachContextSuggestions(out2, warns2, ['lib/a.mjs'], () => true), null)
  assert.equal('suggestedContextFiles' in out2, false)
  // 不触发②：touches 全 glob → null，warning 原文不变（不补尾巴）
  const out3 = { ok: true }
  const warns3 = core.createTaskWarnings(mkTask({ description: 'd', touches: ['src/**'] }))
  const before = warns3.join('；')
  assert.equal(core.attachContextSuggestions(out3, warns3, ['src/**'], () => true), null)
  assert.equal('suggestedContextFiles' in out3, false)
  assert.equal(warns3.join('；'), before)
})

test('create-task 双通道：touches 指向真实文件且无调研上下文 → 挂 suggestedContextFiles + warning 补尾', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'board-suggest-'))
  fs.writeFileSync(path.join(tmp, 'real.mjs'), '// x')
  const extra = { sessionCwd: () => tmp }
  // RPC 通道：ghost.mjs 不存在、src/** 是 glob → 均剔除，只剩 real.mjs
  const board = mkBoard([])
  const r = await mkRpcHandlers(board, extra)['create-task']({ title: 'T', description: 'd', touches: ['real.mjs', 'ghost.mjs', 'src/**'] })
  assert.equal(r.ok, true)
  assert.deepEqual(r.suggestedContextFiles, ['real.mjs'])
  assert.match(r.warning, /未附调研上下文/); assert.match(r.warning, /可直接 task_update contextFiles 补上/)
  // 工具通道（同口径）
  const board2 = mkBoard([])
  const tools = mkRpcHandlers(board2, extra).__tools
  const r2 = await tools['task_create'].execute({ title: 'T', description: 'd', touches: ['real.mjs'] }, {})
  assert.equal(r2.ok, true)
  assert.deepEqual(r2.suggestedContextFiles, ['real.mjs'])
  assert.match(r2.warning, /可直接 task_update contextFiles 补上/)
})

test('create-task：touches 全 glob 或已有调研上下文 → 不挂 suggestedContextFiles（返回体形态不变）', async () => {
  const board = mkBoard([])
  const r = await mkRpcHandlers(board)['create-task']({ title: 'T', description: 'd', touches: ['src/**'] })
  assert.equal(r.ok, true); assert.match(r.warning, /未附调研上下文/)
  assert.equal('suggestedContextFiles' in r, false)
  assert.ok(!/可直接 task_update/.test(r.warning)) // 无建议时尾巴也不补
  const board2 = mkBoard([])
  const r2 = await mkRpcHandlers(board2)['create-task']({ title: 'T', description: 'd', touches: ['lib/a.mjs'], contextNotes: '已调研' })
  assert.equal(r2.ok, true); assert.equal('warning' in r2, false); assert.equal('suggestedContextFiles' in r2, false)
})

test('verify 驳回 hint：verify-task RPC + task_verify 工具 rejected 附重派提示，approved 不附', async () => {
  // RPC 通道 rejected → 附 hint，驳回语义不变（回 in-progress）
  const board = mkBoard([mkTask({ id: 'v1', status: 'verifying' })])
  const r = await mkRpcHandlers(board)['verify-task']({ taskId: 'v1', verdict: 'rejected', comment: '跑偏了' })
  assert.equal(r.ok, true); assert.match(r.hint, /驳回原因写进 description/); assert.match(r.hint, /新 Worker 没有上一轮记忆/)
  assert.equal(board.tasks[0].status, 'in-progress')
  // RPC 通道 approved → 无 hint 字段
  const board2 = mkBoard([mkTask({ id: 'v2', status: 'verifying' })])
  const r2 = await mkRpcHandlers(board2)['verify-task']({ taskId: 'v2', verdict: 'approved' })
  assert.equal(r2.ok, true); assert.equal('hint' in r2, false)
  // 工具通道 rejected → 同口径附 hint
  const board3 = mkBoard([mkTask({ id: 'v3', status: 'verifying' })])
  const r3 = await mkRpcHandlers(board3).__tools['task_verify'].execute({ taskId: 'v3', verdict: 'rejected', comment: '缺测试' }, {})
  assert.equal(r3.ok, true); assert.match(r3.hint, /驳回原因写进 description/)
  // 工具通道 approved → 无 hint
  const board4 = mkBoard([mkTask({ id: 'v4', status: 'verifying' })])
  const r4 = await mkRpcHandlers(board4).__tools['task_verify'].execute({ taskId: 'v4', verdict: 'approved' }, {})
  assert.equal(r4.ok, true); assert.equal('hint' in r4, false)
})

// ===== 驳回信息全量带回（task-muvg15p5）：三条驳回路径统一落 kind='rejection' 完整包 =====
// 事故链：驳回信息此前只走 history（histNotes 每条截 300 字）——board_verdict 工具通道的 checks
// （逐条核对证据）整段丢弃、手动驳回 comment 常空且不写 t.verification → 重派 Worker 只看到一句
// 被截断的「rejected」，拿不到可执行的返工细节。修法：驳回包落 t.messages，经 buildMessages 全量
// 注入 Worker prompt（每条 2000 字），history 保持不动（审计轨）。
const REJ_CHECKS = '## 核对项\n- 断言①未落地（lib/core.mjs:100 无 pushRejection 调用）\n- 断言②端到端未锁（test/core.test.mjs 缺 prompt 含 checks 断言）'
// 文本通道端到端 harness：真跑 poolCycle 派 Verifier run，run.result 由用例手工 resolve → 真走 settleVerifier
function mkVerifierSettleDispatch(board) {
  var runs = {}
  var resolveRun = null
  var boardRef = { b: board }
  var ctx = {
    fs: {}, effect: function () {}, get: function () { return null }, timer: null,
    subagents: {
      list: function () { return ['mock'] },
      getProvider: function () { return { inheritsParentContext: false } },
      start: async function () { return { id: 'run-v1', result: new Promise(function (res) { resolveRun = res }), dispose: async function () {} } },
    },
  }
  var state = { knownSessions: {}, dispatchedEver: {}, badModels: {}, teamModeCache: {}, activeRuns: {} }
  var dispatch = createDispatch(ctx, state, {
    rt: async function () { return boardRef.b }, wt: async function () {}, mutateLocked: async function (sid, fn) { return fn(boardRef.b) },
    kickCycle: function () {}, rootForSession: function () { return { id: FULL_SID } }, sessionCwd: function () { return '' },
    withTimeout: function (p) { return p }, runsFor: function () { return runs }, feedbackOn: function () { return true }, epicSplitOn: function () { return true },
    pushSysNote: function () {}, maybeNotify: function () {}, notifyTaskDone: function () {},
  })
  return { dispatch: dispatch, settle: function (text) { resolveRun({ output: [{ type: 'text', text: text }], stopReason: 'completed' }) } }
}
async function waitRej(t, ms) {
  var t0 = Date.now()
  while (Date.now() - t0 < (ms || 2000)) {
    if (t.messages.some(function (m) { return m && m.kind === 'rejection' })) return true
    await new Promise(function (r) { setTimeout(r, 5) })
  }
  return t.messages.some(function (m) { return m && m.kind === 'rejection' })
}

test('驳回信息全量带回①：board_verdict 工具通道 → messages 落完整驳回包（checks 全文不再丢）', async () => {
  const board = mkBoard([mkTask({ id: 'r1', status: 'verifying' })])
  const r = await mkRpcHandlers(board).__tools['board_verdict'].execute({ taskId: 'r1', verdict: 'rejected', summary: '单测未过', checks: REJ_CHECKS }, {})
  assert.equal(r.ok, true)
  const t = board.tasks[0]
  const rej = t.messages.filter(m => m.kind === 'rejection')
  assert.equal(rej.length, 1)
  assert.match(rej[0].text, /单测未过/)
  assert.ok(rej[0].text.includes('断言①未落地（lib/core.mjs:100 无 pushRejection 调用）')) // checks 全文在位（工具通道此前整段丢弃）
  assert.equal(rej[0].by, 'tester')
  assert.equal(rej[0].at, t.verification.at) // 与验收结论同一时间戳（判重口径）
  // 端到端：重派 Worker prompt 真的带上了 checks（「带回」的最终判据）
  const p = core.buildWorkerPrompt(t, '', false)
  assert.match(p, /\[rejection\]/)
  assert.ok(p.includes('断言②端到端未锁（test/core.test.mjs 缺 prompt 含 checks 断言）'))
})

test('驳回信息全量带回②：Verifier 文本结算路径 → 同构驳回包，prompt 含 checks（端到端真 settle）', async () => {
  const t = mkTask({ id: 'v1', status: 'verifying' })
  const h = mkVerifierSettleDispatch(mkBoard([t]))
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(t.status, 'verifying'); assert.ok(t.verifierRun) // 已派 Verifier（占位已换真实 run id）
  h.settle('REJECTED: 交付物与验收脚本不符\n\n## 测试概要\nnpm test 未跑通\n\n' + REJ_CHECKS)
  assert.equal(await waitRej(t), true)
  const rej = t.messages.filter(m => m.kind === 'rejection')
  assert.equal(rej.length, 1)
  assert.match(rej[0].text, /npm test 未跑通/)
  assert.ok(rej[0].text.includes('断言①未落地'))
  assert.equal(rej[0].by, 'run-v1')
  assert.equal(t.verification.verdict, 'rejected')
  assert.equal(t.status, 'pending') // 驳回重派（rejectCount=1 < 3）
  const p = core.buildWorkerPrompt(t, '', false)
  assert.ok(p.includes('断言②端到端未锁（test/core.test.mjs 缺 prompt 含 checks 断言）'))
})

test('驳回信息全量带回③：手动驳回双通道 → messages 落包 + t.verification 补写（空 comment 有兜底）', async () => {
  // RPC 通道 + comment 缺省（人工/GUI 常留空）：兜底文案也要是「可执行的下一步」，不能是空消息
  const board = mkBoard([mkTask({ id: 'm1', status: 'verifying' })])
  await mkRpcHandlers(board)['verify-task']({ taskId: 'm1', verdict: 'rejected' })
  const t = board.tasks[0]
  assert.equal(t.verification.verdict, 'rejected'); assert.equal(t.verification.checks, '')
  assert.equal(t.verification.by, 'tester'); assert.ok(t.verification.at)
  const rej = t.messages.filter(m => m.kind === 'rejection')
  assert.equal(rej.length, 1)
  assert.match(rej[0].text, /驳回方未填写原因，请先自查交付物与验收脚本差距/)
  assert.match(core.buildWorkerPrompt(t, '', false), /驳回方未填写原因/) // 端到端：空原因也带回一句可执行兜底
  // 工具通道带 comment → 同构落包 + 结论字段口径与自动路径一致
  const board2 = mkBoard([mkTask({ id: 'm2', status: 'verifying' })])
  await mkRpcHandlers(board2).__tools['task_verify'].execute({ taskId: 'm2', verdict: 'rejected', comment: '缺边界断言' }, {})
  const t2 = board2.tasks[0]
  assert.equal(t2.verification.summary, '缺边界断言'); assert.equal(t2.verification.checks, '')
  const rej2 = t2.messages.filter(m => m.kind === 'rejection')
  assert.equal(rej2.length, 1)
  assert.match(rej2[0].text, /验收驳回 · 缺边界断言/)
})

test('驳回信息全量带回④：approved 路径零 rejection 消息（双通道 + 文本结算，防误落）', async () => {
  const board = mkBoard([mkTask({ id: 'a1', status: 'verifying' })])
  await mkRpcHandlers(board).__tools['board_verdict'].execute({ taskId: 'a1', verdict: 'approved', summary: 'OK', checks: '## 核对项\n- 全过' }, {})
  assert.equal(board.tasks[0].status, 'resolved')
  assert.equal(board.tasks[0].messages.filter(m => m.kind === 'rejection').length, 0)
  const board2 = mkBoard([mkTask({ id: 'a2', status: 'verifying' })])
  await mkRpcHandlers(board2)['verify-task']({ taskId: 'a2', verdict: 'approved', comment: 'OK' })
  assert.equal(board2.tasks[0].messages.filter(m => m.kind === 'rejection').length, 0)
  const t = mkTask({ id: 'a3', status: 'verifying' })
  const h = mkVerifierSettleDispatch(mkBoard([t]))
  await h.dispatch.poolCycle(FULL_SID)
  h.settle('APPROVED: 全部通过\n\n## 测试概要\n真跑通过')
  await new Promise(function (r) { setTimeout(r, 20) })
  assert.equal(t.status, 'resolved')
  assert.equal(t.messages.filter(m => m.kind === 'rejection').length, 0)
})

// ===== 驳回包注入截断显性化（task-mxwnyf8r，反馈 n-mxw3492sd027）=====
// 事故实证：>2000 字的 rejection 驳回包被 buildMessages 统一 slice(0,2000) 静默截断——驳回点 2/3 的
// 文件:行号、实际 vs 预期与复现步骤整段丢失，重派 Worker 只能重做探针。新口径：rejection 优先全量；
// 仅超 REJECTION_PROMPT_CAP 才按行边界截断并显式标注省略字数 + task_context 入口；普通消息维持
// 2000 字静默口径。
test('驳回注入截断①：>2000 字的 rejection 全量进 prompt（驳回点/文件:行号/实际 vs 预期/复现步骤不丢）', () => {
  // 事故形态复刻：关键驳回点排在 2000 字线之后（前面是复现探针输出的长垫行）
  const checks = [
    '- 驳回点1（lib/core.mjs:1271）：buildMessages 统一 slice(0,2000) 静默截断，无标记',
    '- 复现探针输出垫行：' + '占'.repeat(2000),
    '- 驳回点2（test/core.test.mjs:3014）：断言未锁「2000 字后的内容进 prompt」',
    '- 驳回点3（lib/dispatch.mjs:1407）：续跑指令与 fresh spawn 同源截断，复现步骤一并丢',
    '- 实际 vs 预期：实际=核对项在 2000 字处断头，预期=完整注入或显式截断标记',
    '- 复现步骤：board_verdict rejected 带 >2000 字 checks → 看重派 Worker prompt 是否含驳回点2/3'
  ].join('\n')
  const t = mkTask({ id: 'rj1', status: 'pending', messages: [] })
  assert.equal(core.pushRejection(t, '三点摘要驳回', checks, '2026-01-01T00:00:00Z', 'tester'), true)
  const stored = t.messages.find(m => m.kind === 'rejection')
  assert.ok(stored.text.length > 2000, '存储语义不变：t.messages 落全文（pushRejection 不截断）')
  const p = core.buildWorkerPrompt(t, '', false)
  assert.match(p, /\[rejection\]/)
  for (const s of ['驳回点2（test/core.test.mjs:3014）', '驳回点3（lib/dispatch.mjs:1407）', '实际 vs 预期', '复现步骤']) {
    assert.ok(p.includes(s), '2000 字后的驳回细节完整注入：' + s)
  }
  assert.ok(p.includes(stored.text), '未超安全上限 → 驳回包全文逐字进 prompt')
  assert.ok(!p.includes('已截断'), '未超上限不出现截断标记')
})

test('驳回注入截断②：promptMessageText 判定矩阵 + 普通消息维持 2000 字静默口径', () => {
  // 非 rejection（progress/escalation/arbitration/lesson…）：原 2000 字口径逐字保留
  assert.equal(core.promptMessageText({ kind: 'arbitration', text: '裁'.repeat(2500) }, 't'), '裁'.repeat(2000))
  assert.equal(core.promptMessageText({ kind: 'progress', text: '进'.repeat(1999) }, 't'), '进'.repeat(1999))
  assert.equal(core.promptMessageText(null, 't'), '')
  // rejection：上限内（含恰好等于上限）逐字原样
  assert.equal(core.promptMessageText({ kind: 'rejection', text: '验收驳回 · 小包' }, 't'), '验收驳回 · 小包')
  assert.equal(core.promptMessageText({ kind: 'rejection', text: '驳'.repeat(core.REJECTION_PROMPT_CAP) }, 't'), '驳'.repeat(core.REJECTION_PROMPT_CAP))
  // 超上限且前半无行边界（超长单行）→ 硬切兜底 + 标记（真实省略字数 + task_context 入口）
  const fb = core.promptMessageText({ kind: 'rejection', text: '乙'.repeat(core.REJECTION_PROMPT_CAP + 500) }, 'tfb')
  assert.ok(fb.startsWith('乙'.repeat(core.REJECTION_PROMPT_CAP)), '无行边界时按上限硬切')
  assert.match(fb, /…（已截断 500 字，完整核对项请用 task_context\(tfb\) 读取）$/)
  // 端到端：buildMessages 里普通消息仍 2000 字截断
  const t = mkTask({ id: 'rj2', messages: [{ kind: 'escalation', text: '疑'.repeat(2500), at: 'x', by: 'w1' }] })
  const msgs = core.buildMessages(t)
  assert.ok(msgs.includes('### [escalation]'))
  assert.ok(msgs.includes('疑'.repeat(2000)))
  assert.ok(!msgs.includes('疑'.repeat(2001)), '普通消息 2000 字静默截断口径不变')
})

test('驳回注入截断③：rejection 超安全上限 → 行边界截断 + 显式标记（真实省略字数 + task_context(taskId) 入口）', () => {
  // 逐条目（行）拼超上限的驳回包：每行一条驳回点，行内无换行
  const lines = []
  for (let i = 1; i <= 120; i++) lines.push('- 驳回条目' + i + '（lib/core.mjs:' + (1200 + i) + '）实际 vs 预期：' + '甲'.repeat(90))
  const t = mkTask({ id: 'rj3', status: 'pending', messages: [] })
  core.pushRejection(t, '超长驳回', lines.join('\n'), '2026-01-01T00:00:00Z', 'tester')
  const full = t.messages.find(m => m.kind === 'rejection').text
  assert.ok(full.length > core.REJECTION_PROMPT_CAP, '测试样本超上限')
  const pt = core.promptMessageText({ kind: 'rejection', text: full }, 'rj3')
  const keptLen = pt.indexOf('\n…（已截断')
  assert.ok(keptLen > 0, '保留段非空')
  assert.equal(pt.slice(0, keptLen), full.slice(0, keptLen), '保留段是全文前缀')
  assert.equal(full[keptLen], '\n', '截断点落在行（条目）边界，不切半行')
  assert.equal(Number(pt.match(/已截断 (\d+) 字/)[1]), full.length - keptLen, '标记写的是真实省略字数')
  // 端到端：重派 Worker prompt 带保留段 + 标记；超上限的后段条目不注入（标记不撒谎）
  const p = core.buildWorkerPrompt(t, '', false)
  assert.match(p, /已截断 \d+ 字，完整核对项请用 task_context\(rj3\) 读取/, '标记含 task_context(taskId) 全文入口')
  assert.ok(p.includes('驳回条目1（lib/core.mjs:1201）'), '前段条目在位')
  assert.ok(!p.includes('驳回条目120（lib/core.mjs:1320）'), '超上限后段不注入')
})

// ===== 空理由驳回硬门禁（task-mx4lc7ob，反馈 n-mx4c1wt8rbs0）=====
// 事故实证：Verifier 空理由驳回（board_verdict 只带 {taskId, verdict:'rejected'}）直接落占位文案
// 「驳回方未填写原因」并整卡重派（task-mx49p0j7 ×2、task-mx4d9lh3 复发），下一任 Worker 拿不到
// 任何可定位返工信息。硬闸门四路全锁：工具通道拒收零副作用 / 占位语判定矩阵 / approved 与人工通道
// 不受影响 / 文本通道无有效理由 REJECTED 归入 verifyRetries-人工通道而非落账驳回。
test('空理由硬门禁①：board_verdict rejected 空 summary/checks → 拒收带指引，零落账零重派；补写后正常落账', async () => {
  const board = mkBoard([mkTask({ id: 'e1', status: 'verifying', rejectCount: 1, history: [{ from: 'pending', to: 'verifying', note: '前置' }] })])
  const h = mkRpcHandlers(board)
  const r = await h.__tools['board_verdict'].execute({ taskId: 'e1', verdict: 'rejected' }, {})
  assert.equal(r.ok, false)
  assert.match(r.error, /rejected 必须附带可定位的驳回原因/)
  assert.match(r.error, /失败命令与真实输出、未过的断言、相关文件:行号、或实际 vs 预期差距/)
  assert.match(r.error, /请在同一 run 补写完整理由后重新提交/)
  const t = board.tasks[0]
  assert.equal(t.status, 'verifying', '状态不动：不落账、不回 pending 重派')
  assert.equal(t.verification, undefined, '零落账：不写 verification')
  assert.equal(t.rejectCount, 1, '驳回计数不动')
  assert.equal(t.messages.length, 0, '零落账：messages 无驳回包')
  assert.equal(t.history.length, 1, '零落账：history 不新增')
  // 占位语同拒收（实证形态：只填一个「无」/none/n/a；板级通知零触发——本 harness 未接通知为 no-op）
  const r2 = await h.__tools['board_verdict'].execute({ taskId: 'e1', verdict: 'rejected', summary: '无', checks: 'n/a' }, {})
  assert.equal(r2.ok, false); assert.match(r2.error, /可定位的驳回原因/)
  assert.equal(t.verification, undefined, '占位语同样零落账')
  // 同一 run 补写可定位理由后重调 → 正常落账驳回并重派（拒收不锁死后续提交）
  const r3 = await h.__tools['board_verdict'].execute({ taskId: 'e1', verdict: 'rejected', summary: 'npm test 失败：断言 3 !== 4（lib/core.mjs:100）' }, {})
  assert.equal(r3.ok, true, '补写后放行')
  assert.equal(t.status, 'pending', '有效理由驳回照常重派（in-progress → pending）')
  assert.equal(t.rejectCount, 2, '驳回计数此时才 +1')
  assert.equal(t.messages.filter(m => m.kind === 'rejection').length, 1, '驳回包正常落账')
  assert.match(t.messages.filter(m => m.kind === 'rejection')[0].text, /npm test 失败：断言 3 !== 4/)
  const p = core.buildWorkerPrompt(t, '', false)
  assert.match(p, /npm test 失败：断言 3 !== 4（lib\/core\.mjs:100）/, '重派 Worker prompt 带上完整驳回理由')
})

test('空理由硬门禁②：rejectionReasonErr / isPlaceholderReason 判定矩阵（空/纯标点/占位语 vs 任一字段有效）', () => {
  // 双字段全占位 → 拒
  assert.ok(core.rejectionReasonErr('', ''), '双空拒')
  assert.ok(core.rejectionReasonErr('  \n ', undefined), '纯空白拒')
  assert.ok(core.rejectionReasonErr('。？！- -', '……'), '纯标点拒')
  assert.ok(core.rejectionReasonErr('无', '暂无'), '中文占位语拒')
  assert.ok(core.rejectionReasonErr('无测试概要', '未填写'), '任务描述点名的占位形态拒')
  assert.ok(core.rejectionReasonErr('none', 'N/A'), '英文占位语拒（大小写与斜杠归一：N/A→na）')
  assert.ok(core.rejectionReasonErr('unknown', 'nothing'), 'unknown/nothing 拒')
  // 任一字段有效 → 放行（另一字段占位不拖累）
  assert.equal(core.rejectionReasonErr('npm test 失败：assert 3 !== 4（core.mjs:100）', ''), null, 'summary 有效 checks 空放行')
  assert.equal(core.rejectionReasonErr('', '断言未过（test/core.test.mjs:3014）'), null, 'checks 有效 summary 空放行')
  assert.equal(core.rejectionReasonErr('无', '失败命令 npm test，断言红在 lib/rpc.mjs:1395'), null, 'summary 占位 checks 有效放行')
  assert.equal(core.rejectionReasonErr('缺边界断言', '无'), null, 'summary 有效 checks 占位放行')
  // isPlaceholderReason 单字段口径
  assert.equal(core.isPlaceholderReason('无。'), true, '剥标点后命中占位语')
  assert.equal(core.isPlaceholderReason('na'), true, 'n/a 剥斜杠归 na')
  assert.equal(core.isPlaceholderReason(undefined), true, 'undefined 视为空')
  assert.equal(core.isPlaceholderReason('不合格'), false, '非枚举占位语视为有效文本（可定位深度交给 prompt 引导）')
})

test('空理由硬门禁③：approved 空概要照常通过；人工通道 task_verify/verify-task 空驳回照常落账（不经此闸）', async () => {
  // approved 空 summary/checks：闸门只限 rejected
  const board = mkBoard([mkTask({ id: 'ap1', status: 'verifying' })])
  const r = await mkRpcHandlers(board).__tools['board_verdict'].execute({ taskId: 'ap1', verdict: 'approved' }, {})
  assert.equal(r.ok, true); assert.equal(board.tasks[0].status, 'resolved', 'approved 不受空理由闸门影响')
  // 人工通道 task_verify 工具 rejected 空 comment：人工裁决自负其责，兜底文案仍在
  const board2 = mkBoard([mkTask({ id: 'mv1', status: 'verifying' })])
  const r2 = await mkRpcHandlers(board2).__tools['task_verify'].execute({ taskId: 'mv1', verdict: 'rejected' }, {})
  assert.equal(r2.ok, true, '人工通道不受空理由闸门影响')
  const t2 = board2.tasks[0]
  assert.equal(t2.verification.verdict, 'rejected', '人工驳回照常落账')
  assert.match(t2.messages.find(m => m.kind === 'rejection').text, /驳回方未填写原因/, '人工空驳回的兜底文案保留')
  // 人工通道 verify-task RPC 同口径（「驳回信息全量带回③」已锁主体行为，此处锁空 comment 不被新闸门误伤）
  const board3 = mkBoard([mkTask({ id: 'mv2', status: 'verifying' })])
  const r3 = await mkRpcHandlers(board3)['verify-task']({ taskId: 'mv2', verdict: 'rejected' })
  assert.equal(r3.ok, true)
  assert.equal(board3.tasks[0].verification.verdict, 'rejected')
})

test('空理由硬门禁④：Verifier 文本结算 REJECTED 无有效理由 → 不落账不重派，走 verifyRetries；3 次空理由转人工', async () => {
  const t = mkTask({ id: 've1', status: 'verifying' })
  const h = mkVerifierSettleDispatch(mkBoard([t]))
  await h.dispatch.poolCycle(FULL_SID)
  assert.ok(t.verifierRun, '已派 Verifier')
  // 只有结论词、无分段理由（实证形态：整段 REJECTED 文本冒充不了 summary——判定只认解析分段）
  h.settle('REJECTED: 不合格')
  await new Promise(function (r) { setTimeout(r, 30) })
  assert.equal(t.status, 'verifying', '不落账驳回、不回 pending 重派')
  assert.equal(t.verification, undefined, '零落账：不写 verification')
  assert.equal(t.messages.filter(m => m && m.kind === 'rejection').length, 0, '零落账：无驳回包')
  assert.equal(t.verifyRetries, 1, '归入 verifier 输出无效通道：计数 +1')
  assert.match(t.lastError, /未附可定位理由/, '拒绝原因留卡供排查')
  // 占位语分段形态（## 测试概要 只写「无」）同样拒——占位语清单对文本分段生效
  await h.dispatch.poolCycle(FULL_SID) // 上一轮结算已清 verifierRun → 重派
  assert.ok(t.verifierRun, 'verifyRetries 路径照常重派 Verifier')
  h.settle('REJECTED: 拒绝\n\n## 测试概要\n无')
  await new Promise(function (r) { setTimeout(r, 30) })
  assert.equal(t.verifyRetries, 2, '第 2 次空理由：计数 +1')
  assert.equal(t.status, 'verifying'); assert.equal(t.verification, undefined)
  // 第 3 次空理由 → 转人工 escalation（复用既有 verifyRetries>=3 转人工链路）
  await h.dispatch.poolCycle(FULL_SID)
  assert.ok(t.verifierRun)
  h.settle('REJECTED')
  await new Promise(function (r) { setTimeout(r, 30) })
  assert.equal(t.verifyRetries, 3, '第 3 次空理由：计数 +1')
  assert.ok(t.escalation, '转人工：escalation 落卡')
  assert.match(t.escalation.question, /Verifier 连续 3 次驳回未附可定位理由/)
  assert.match(t.escalation.question, /请人工验收/, '指向人工复核而非重派')
  assert.equal(t.status, 'verifying', '状态保持：交付物已完成，等人裁决')
  assert.equal(t.messages.filter(m => m && m.kind === 'rejection').length, 0, '全程零驳回包落账')
  // 对照：有效理由文本驳回不受闸门影响（既有「驳回信息全量带回②」已锁，此处锁 3 次重派链未被污染）
  const t2 = mkTask({ id: 've2', status: 'verifying' })
  const h2 = mkVerifierSettleDispatch(mkBoard([t2]))
  await h2.dispatch.poolCycle(FULL_SID)
  h2.settle('REJECTED: 交付物与验收脚本不符\n\n## 测试概要\nnpm test 未跑通\n\n## 核对项\n- 断言红')
  assert.equal(await waitRej(t2), true, '有效理由文本驳回照常落驳回包')
  assert.equal(t2.verifyRetries, undefined, '有效驳回不进重试计数')
})

test('空理由硬门禁⑤（源码级接线 + prompt 契约）：三通道均接 rejectionReasonErr；工具闸在落账前；Verifier prompt 写明硬门禁', () => {
  const rpcSrc = readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8')
  const settleSrc = readFileSync(new URL('../lib/settle.mjs', import.meta.url), 'utf8')
  // 工具通道：闸门调用在 verification 落账语句之前（mutate 前拒收 → 零副作用硬保证）
  assert.ok(rpcSrc.indexOf('rejectionReasonErr(args.summary, args.checks)') > 0, 'board_verdict 接入空理由闸门')
  assert.ok(rpcSrc.indexOf('rejectionReasonErr(args.summary, args.checks)') < rpcSrc.indexOf("t.verification = { verdict: args.verdict"), '工具闸在落账前（拒收即零副作用）')
  // 文本通道：正常路径与迟到路径双闸
  assert.match(settleSrc, /if \(!approved && rejectionReasonErr\(vsecs\.verifySummary, vsecs\.checks\)\)/, 'settleVerifier 正常路径接入')
  assert.match(settleSrc, /if \(!lapproved && rejectionReasonErr\(lsecs\.verifySummary, lsecs\.checks\)\)/, 'settleVerifier 迟到路径接入')
  // Verifier prompt 结论契约写明硬门禁（对 Verifier 的正面引导，与程序化闸门双保险）
  const p = core.buildVerifierPrompt(mkTask({ id: 'tx', status: 'verifying' }), '')
  assert.match(p, /空理由驳回硬门禁/)
  assert.match(p, /rejected 必须在 summary 或 checks 至少其一写清可定位原因/)
  assert.match(p, /approved 不受此限/)
  // worker prompt 不含 verifier 专属闸门条款（parity：Worker 不需要驳回理由契约）
  assert.doesNotMatch(core.buildWorkerPrompt(mkTask({ id: 'tx', status: 'pending' }), ''), /空理由驳回硬门禁/)
})

test('pushRejection: 同事件判重（同时间戳/同前缀不双推）+ 空原因兜底文案', () => {
  const t = { messages: [] }
  assert.equal(core.pushRejection(t, '概要', '核对项全文', 'T1', 'v'), true)
  assert.equal(core.pushRejection(t, '概要', '核对项全文', 'T1', 'v'), false) // 同时间戳
  assert.equal(core.pushRejection(t, '概要', '核对项全文', 'T2', 'v'), false) // 异时间戳但正文前缀相同（同一驳回）
  assert.equal(core.pushRejection(t, '另一件事', '', 'T3', 'v'), true)        // 不同事件照常落
  assert.equal(t.messages.length, 2)
  assert.equal(t.messages[0].kind, 'rejection'); assert.equal(t.messages[0].by, 'v')
  assert.equal(core.rejectionText('', ''), '（驳回方未填写原因，请先自查交付物与验收脚本差距）')
  assert.equal(core.rejectionText('概要', '核对'), '验收驳回 · 概要\n\n核对项：\n核对')
})

test('驳回全量带回接线（源码级）：三条驳回路径都调 pushRejection + messages 通道在位', () => {
  const rpc = readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8')
  const settleSrc = readFileSync(new URL('../lib/settle.mjs', import.meta.url), 'utf8')
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  assert.equal((rpc.match(/pushRejection\(t, /g) || []).length, 3) // board_verdict 工具 + verify-task RPC + task_verify 工具
  assert.match(settleSrc, /pushRejection\(t, vsecs\.verifySummary, vsecs\.checks, t\.verification\.at, String\(rec\.id\)\)/) // Verifier 文本结算随拆分第 6 刀重指 settle 源
  assert.equal((hostSrc().match(/pushRejection\(t, /g) || []).length, 4) // 三条路径 + Verifier 文本结算
  assert.match(coreSrc, /export function pushRejection/)
  assert.match(coreSrc, /kind: 'rejection'/)
  // buildMessages 现成通道在位（驳回包靠它进 prompt，不新开通道）
  assert.match(coreSrc, /export function buildMessages/)
  assert.match(coreSrc, /if \(msgs\) p \+= '\\n\\n该任务的详细消息/)
})

test('buildVerifierPrompt: 含「立单缺调研」驳回归因条款', () => {
  const p = core.buildVerifierPrompt(mkTask({ id: 'tx', status: 'verifying' }), '')
  assert.match(p, /立单缺调研/)
  assert.match(p, /驳回热点统计/)
})

// ===== Verifier 验收员加餐（task-muy3gm03）：固定 persona + 文件纪律 + toolFilter 收窄 =====
test('Verifier 加餐①：VERIFIER_PERSONA 常量——验收员四要点 + 无 {{ 连写括号（严格插值护栏）', () => {
  const ps = core.VERIFIER_PERSONA
  assert.equal(typeof ps, 'string')
  assert.match(ps, /独立验收员/)       // 人设定位
  assert.match(ps, /独立判断/)         // ① 独立判断
  assert.match(ps, /不轻信/)           // ① 不轻信 Worker 汇报
  assert.match(ps, /实证为准/)         // ② 以验收脚本实证为准
  assert.match(ps, /诚实分级/)         // ③ 诚实分级（自测指南三档）
  assert.match(ps, /双读者/)           // ④ 结论给主窗口与用户双读者
  // 宿主对 persona 做严格 {{…}} 插值（同 deployment persona 模板语义）——文本不得含连写 {
  assert.ok(!/\{\{/.test(ps), 'persona 文本不得含 {{（严格插值会抛异常）')
})

test('Verifier 加餐②：文件纪律条款在 verifier prompt；worker prompt 不含（parity）', () => {
  const t = mkTask({ id: 'tx', status: 'verifying' })
  const pv = core.buildVerifierPrompt(t, '')
  assert.match(pv, /文件纪律/)                       // 条款标题
  assert.match(pv, /可以写必要的临时\/测试文件/)      // 允许写临时/测试文件
  assert.match(pv, /_scratch/)                       // 临时文件落点
  assert.match(pv, /验收结束后自行清理/)              // 验收结束清理
  assert.match(pv, /禁止改动工程代码与文档/)          // 工程代码/文档只读
  assert.match(pv, /touches 审计兜底/)               // 事后兜底威慑写明
  // 条款在结论契约之前（纪律先行）
  assert.ok(pv.indexOf('文件纪律') < pv.indexOf('结论契约'), '文件纪律段先于结论契约')
  // worker prompt 逐字 parity：不含任何文件纪律/加餐条款
  const pw = core.buildWorkerPrompt(mkTask({ id: 'tx', status: 'pending' }), '')
  assert.doesNotMatch(pw, /文件纪律/)
  assert.doesNotMatch(pw, /touches 审计/)
})

test('Verifier 加餐③：toolFilter 保守收窄——只 deny 联网检索，无 allow 白名单（注释锁定保守理由）', () => {
  // 白名单断言：收窄为 deny 形态，只砍 web_fetch/web_search（验收不需联网）
  assert.deepEqual(core.VERIFIER_TOOL_FILTER, { deny: ['web_fetch', 'web_search'] })
  assert.equal(core.VERIFIER_TOOL_FILTER.allow, undefined, '不设 allow 白名单（拿不准的宁可不收窄）')
  // 注释存在性断言：core.mjs 写明保守理由（其余工具保留的逐类口径）
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  assert.match(coreSrc, /toolFilter 收窄评估结论（保守口径）/)
  assert.match(coreSrc, /拿不准的宁可不收窄/)
})

test('Verifier 加餐④：真派发接线——verifier spawn 挂 persona/toolFilter，worker spawn 逐字 parity', async () => {
  // 真跑 poolCycle：一张 verifying 卡（派 verifier）+ 一张 pending 卡（派 worker，continuable 路径）
  const tv = mkTask({ id: 'v1', status: 'verifying' })
  const tw = mkTask({ id: 'w1', status: 'pending' })
  const h = mkHookDispatch(mkBoard([tv, tw]))
  await h.dispatch.poolCycle(FULL_SID)
  const v = h.spawned.find((s) => s.label === 'verifier:v1')
  assert.ok(v, 'verifier 按真实派发路径 spawn（一次性 start）')
  assert.equal(v.persona, core.VERIFIER_PERSONA, 'verifier spawn 挂固定验收员 persona')
  assert.deepEqual(v.toolFilter, { deny: ['web_fetch', 'web_search'] }, 'verifier spawn 挂收窄 toolFilter')
  const w = h.spawnedContinuable.find((s) => s.label === 'worker:w1')
  assert.ok(w, 'worker 按真实派发路径 spawn（continuable）')
  assert.equal(w.persona, undefined, 'worker spawn 不挂 persona（逐字 parity）')
  assert.equal(w.toolFilter, undefined, 'worker spawn 不挂 toolFilter（逐字 parity）')
  // hook run 也不挂（hook 只吃 buildHookPrompt 薄框架，不加验收员人设）
  assert.ok(h.spawned.every((s) => s.label.indexOf('hook') !== 0 || s.persona === undefined), 'hook spawn 不挂加餐')
})

test('Verifier 加餐⑤：源码级锁定——加餐只挂 verifier 分支 + 失败回退剥外挂参数', () => {
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  // ① 挂载点只有一处，且被 role === 'verifier' 守门（worker/hook 不可能挂上）
  assert.match(dsp, /if \(role === 'verifier'\) \{ req\.persona = VERIFIER_PERSONA; req\.toolFilter = VERIFIER_TOOL_FILTER \}/)
  assert.equal((dsp.match(/req\.persona = VERIFIER_PERSONA/g) || []).length, 1)
  assert.equal((dsp.match(/req\.toolFilter = VERIFIER_TOOL_FILTER/g) || []).length, 1)
  // ② 常量从 core 解构导入（单一事实源）
  assert.match(dsp, /VERIFIER_PERSONA, VERIFIER_TOOL_FILTER/)
  // ③ 回退兜底：spawn 失败剥光外挂参数（persona/toolFilter/agentOptions）裸请求重试
  assert.match(dsp, /delete req\.agentOptions; delete req\.persona; delete req\.toolFilter/)
  // ④ 注释写明 continuable 面不支持 persona 的实证结论（只挂一次性面的理由）
  assert.match(dsp, /continuable 面（ContinuableCreateRequest 仅 sessionId\/parent\/signal）/)
})

test('调研遵循接线：双通道 attachContextSuggestions / 驳回 hint 双挂 / Verifier 归因条款（源码级断言）', () => {
  const src = hostSrc()
  assert.equal((src.match(/attachContextSuggestions\(/g) || []).length, 2) // task_create 工具 + create-task RPC
  assert.equal((src.match(/\.hint = REJECT_REDISPATCH_HINT/g) || []).length, 2) // task_verify 工具 + verify-task RPC
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  assert.match(coreSrc, /立单缺调研/) // Verifier prompt 归因条款在位
  assert.match(coreSrc, /export function suggestContextFiles/)
})

test('调研门禁接线：双通道 warning 调用 / epic 预检投递 / 读包失败落卡（源码级轻量断言）', () => {
  const src = hostSrc()
  assert.equal((src.match(/createTaskWarnings\(t\)/g) || []).length, 2) // task_create 工具 + create-task RPC
  assert.match(src, /pushSysNote: notify\.pushSysNote, sessionCwd: session\.sessionCwd/) // index.mjs 接线
  assert.match(src, /__pre = epicPrecheck\(d\.tasks, t\.id, existsFn\)/) // publish 预检调用
  assert.match(src, /afterPublishPrecheck\(sid, args\.taskId, __res\)/) // 锁外 pushSysNote 投递
  assert.match(src, /t2\.lastError = \('contextPack 读取失败: '/) // dispatch 读包失败落卡（mutateLocked 返回非空才写盘）
  assert.match(src, /调研门禁：pipeline=full\/work 且 touches 非空/) // task_create 工具描述事前引导
})

// ===== Token 消耗统计 =====
test('aggregateUsageSummary: 空任务/无 usage 任务 → 全零 + 空 Top', () => {
  const s = aggregateUsageSummary([mkTask({ id: 'a' }), mkTask({ id: 'b', usage: null })])
  assert.equal(s.total, 0); assert.equal(s.input, 0); assert.equal(s.output, 0); assert.equal(s.cacheRead, 0)
  assert.deepEqual(s.byModel, {}); assert.deepEqual(s.topTasks, [])
  assert.deepEqual(s.byDay, {}) // 日账缺省空对象（老看板/无 usage 不炸）
  assert.deepEqual(aggregateUsageSummary(undefined), { total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, effective: 0, byModel: {}, byModelEff: {}, byDay: {}, byDayFull: {}, topTasks: [] })
})

test('aggregateUsageSummary: 总量/输入输出缓存拆分累加 + 按模型小计合并', () => {
  const u1 = { input: 100, output: 20, cacheRead: 1000, cacheWrite: 0, total: 1120, runs: 2, models: { 'deepseek-flash': 1000, 'glm-5': 120 } }
  const u2 = { input: 5, output: 5, cacheRead: 0, cacheWrite: 3, total: 13, runs: 1, models: { 'deepseek-flash': 13 } }
  const s = aggregateUsageSummary([mkTask({ id: 'a', usage: u1 }), mkTask({ id: 'b', usage: u2 }), mkTask({ id: 'c' })])
  assert.equal(s.total, 1133); assert.equal(s.input, 105); assert.equal(s.output, 25)
  assert.equal(s.cacheRead, 1000); assert.equal(s.cacheWrite, 3)
  assert.deepEqual(s.byModel, { 'deepseek-flash': 1013, 'glm-5': 120 })
  assert.deepEqual(s.byDay, {}) // 无 byDay 且无 updatedAt → 不归任何日（宁可漏不错）
})

// 测试侧独立复刻本地日 key（与实现同口径但各自独立写，防「实现自证」）
const lk = (iso) => { const d = new Date(iso); const p2 = (n) => (n < 10 ? '0' : '') + n; return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) }
// 用本地时间构造再转 ISO：任意时区下本地日都是 2026-10-02，断言与宿主时区无关
const localIso = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).toISOString()

test('aggregateUsageSummary: byDay 日账逐日合并（同日累加 / 跨日分桶）', () => {
  const a = mkTask({ id: 'a', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 100, runs: 2, models: {}, updatedAt: localIso(2026, 10, 2, 10, 0), byDay: { '2026-10-01': { t: 60, e: 60 }, '2026-10-02': { t: 40, e: 40 } } } })
  const b = mkTask({ id: 'b', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 30, runs: 1, models: {}, updatedAt: localIso(2026, 10, 2, 11, 0), byDay: { '2026-10-02': { t: 30, e: 30 } } } })
  const s = aggregateUsageSummary([a, b])
  assert.deepEqual(s.byDay, { '2026-10-01': { t: 60, e: 60 }, '2026-10-02': { t: 70, e: 70 } }) // 同日 t/e 分别累加、跨日分桶
  assert.equal(s.total, 130) // 总量口径不变
  assert.deepEqual(a.usage.byDay, { '2026-10-01': { t: 60, e: 60 }, '2026-10-02': { t: 40, e: 40 } }) // 入参对象未被就地改写（纯函数）
})

test('aggregateUsageSummary: 存量任务无 byDay → 整笔归 updatedAt 的本地日（近似口径）', () => {
  const legacy = mkTask({ id: 'old', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 500, runs: 1, models: {}, updatedAt: localIso(2026, 10, 2, 10, 30) } })
  const fresh = mkTask({ id: 'new', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 20, runs: 1, models: {}, updatedAt: localIso(2026, 10, 3, 9, 0), byDay: { '2026-10-03': { t: 20, e: 20 } } } })
  const s = aggregateUsageSummary([legacy, fresh])
  assert.deepEqual(s.byDay, { '2026-10-02': { t: 500, e: null }, '2026-10-03': { t: 20, e: 20 } }) // 老任务兜底只有总量（e 不可知=null）+ 新任务日账双指标
  assert.equal(lk(localIso(2026, 10, 2, 10, 30)), '2026-10-02') // 本地日口径自检（防 toISOString 的 UTC 错位）
})

test('aggregateUsageSummary: 本地 00:30 的 updatedAt 落在本地日（用 UTC 位移可区分的时刻钉死口径）', () => {
  // 东八区：本地 2026-10-02 00:30 → UTC 2026-10-01T16:30Z；若实现用 toISOString().slice(0,10)
  // 就会记成 10-01（跨日错位）。本条在 UTC+8 宿主上必然抓得住这种写法。
  const iso = localIso(2026, 10, 2, 0, 30)
  const s = aggregateUsageSummary([mkTask({ id: 'midnight', usage: { total: 42, models: {}, updatedAt: iso } })])
  assert.deepEqual(Object.keys(s.byDay), ['2026-10-02'])
  assert.deepEqual(s.byDay['2026-10-02'], { t: 42, e: null }) // 兜底路径只有总量：e 不可知置 null，不冒充有效值
})

test('aggregateUsageSummary: 无 updatedAt / 坏 updatedAt → 不归任何日，byDay 空对象不炸', () => {
  const s = aggregateUsageSummary([
    mkTask({ id: 'x', usage: { total: 7, models: {} } }),
    mkTask({ id: 'y', usage: { total: 9, models: {}, updatedAt: 'not-a-date' } }),
    mkTask({ id: 'z', usage: { total: 11, models: {}, byDay: null } })
  ])
  assert.deepEqual(s.byDay, {})
  assert.equal(s.total, 27)
  assert.equal(s.topTasks.length, 3) // 总量/Top 不受日账缺失影响
})

test('aggregateUsageSummary: Top 任务按总量降序、最多 8 条、带 runs 计数', () => {
  const tasks = []
  for (let i = 0; i < 12; i++) tasks.push(mkTask({ id: 't' + i, title: 'T' + i, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: i * 10, runs: i } }))
  const s = aggregateUsageSummary(tasks)
  assert.equal(s.topTasks.length, 8)
  assert.deepEqual(s.topTasks.map(x => x.total), [110, 100, 90, 80, 70, 60, 50, 40]) // 降序取前 8
  assert.equal(s.topTasks[0].id, 't11'); assert.equal(s.topTasks[0].title, 'T11'); assert.equal(s.topTasks[0].runs, 11)
})

// ===== Token 口径对齐真实消耗：有效/缓存读分离 + run 级留账 =====
test('aggregateUsageSummary: 有效消耗合计 = 输入+输出+缓存写（缓存读不计入）', () => {
  // 实证场景：本板累计 10.3M 里缓存读 9.7M（94%），有效消耗仅 605K——大数字虚高 17 倍。
  const u1 = { input: 100, output: 20, cacheRead: 1000, cacheWrite: 5, total: 1125, runs: 2, models: {} }
  const u2 = { input: 5, output: 5, cacheRead: 0, cacheWrite: 3, total: 13, runs: 1, models: {} }
  const s = aggregateUsageSummary([mkTask({ id: 'a', usage: u1 }), mkTask({ id: 'b', usage: u2 })])
  assert.equal(s.effective, 138) // (100+20+5) + (5+5+3)
  assert.equal(s.cacheRead, 1000)
  assert.equal(s.total, 1138)
  assert.equal(s.effective + s.cacheRead, s.total) // 三分量自洽：有效 + 缓存读 = 合计
  // 脏字段/缺字段不把 NaN 带进看板（NaN 会让工具输出的 lossless-JSON 校验拒整条结果）
  const s2 = aggregateUsageSummary([mkTask({ id: 'z', usage: { total: 9, models: {} } })])
  assert.equal(s2.effective, 0)
  // Top8 条目带 有效 / 缓存读 拆分（仪表盘 title 直接用）
  const t0 = aggregateUsageSummary([mkTask({ id: 'a', usage: u1 })]).topTasks[0]
  assert.equal(t0.effective, 125); assert.equal(t0.cacheRead, 1000)
})

test('aggregateUsageSummary: byDay 双指标记账（{t,e} 逐日合并）+ 有效合计', () => {
  const a = mkTask({ id: 'a', usage: { input: 10, output: 5, cacheRead: 900, cacheWrite: 5, total: 920, runs: 2, models: {}, updatedAt: localIso(2026, 10, 2, 10, 0), byDay: { '2026-10-01': { t: 600, e: 60 }, '2026-10-02': { t: 320, e: 20 } } } })
  const b = mkTask({ id: 'b', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 1, total: 30, runs: 1, models: {}, updatedAt: localIso(2026, 10, 2, 11, 0), byDay: { '2026-10-02': { t: 30, e: 3 } } } })
  const s = aggregateUsageSummary([a, b])
  assert.deepEqual(s.byDay, { '2026-10-01': { t: 600, e: 60 }, '2026-10-02': { t: 350, e: 23 } }) // 同日 t/e 各自累加、跨日分桶
  assert.equal(s.effective, 23) // (10+5+5) + (1+1+1)
  assert.equal(s.total, 950)
  assert.deepEqual(a.usage.byDay, { '2026-10-01': { t: 600, e: 60 }, '2026-10-02': { t: 320, e: 20 } }) // 纯函数：入参不被就地改写
})

test('aggregateUsageSummary: 老 number 形态 byDay 兼容（总量保留、有效值置 null 不猜）', () => {
  // 本轮之前的日账是裸 number（只有总量、没有逐 run 拆分）→ e 不可知必须 null，
  // 既不能让「近 7 天」整段消失（t 保留），也不能伪造一个有效值冒充。
  const legacy = mkTask({ id: 'old', usage: { input: 10, output: 5, cacheRead: 900, cacheWrite: 5, total: 920, runs: 1, models: {}, byDay: { '2026-10-01': 600 } } })
  const fresh = mkTask({ id: 'new', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 1, total: 30, runs: 1, models: {}, byDay: { '2026-10-02': { t: 30, e: 3 } } } })
  const s = aggregateUsageSummary([legacy, fresh])
  assert.deepEqual(s.byDay, { '2026-10-01': { t: 600, e: null }, '2026-10-02': { t: 30, e: 3 } })
  assert.equal(s.byDay['2026-10-01'].e, null) // 不可知就是 null（不是 0、也不是 t）
  // 同一天既有老形态又有新形态 → 合并后 e 仍不可知（总量照常累加，不假装算得出）
  const mixOld = mkTask({ id: 'm1', usage: { total: 100, models: {}, byDay: { '2026-10-03': 40 } } })
  const mixNew = mkTask({ id: 'm2', usage: { input: 3, output: 2, cacheRead: 50, cacheWrite: 0, total: 55, models: {}, byDay: { '2026-10-03': { t: 55, e: 5 } } } })
  assert.deepEqual(aggregateUsageSummary([mixOld, mixNew]).byDay['2026-10-03'], { t: 95, e: null })
  // 逐项合计仍按各任务 usage 精确算（不受日账形态影响）
  assert.equal(aggregateUsageSummary([legacy, fresh]).effective, 23) // (10+5+5)+(1+1+1)
})

test('aggregateUsageSummary: effective 字段与 effectiveTokens 导出一致（口径单点定义）', () => {
  assert.equal(effectiveTokens({ input: 3, output: 4, cacheRead: 99, cacheWrite: 5 }), 12)
  assert.equal(effectiveTokens({ cacheRead: 99 }), 0)   // 只有缓存读 → 有效 0（缓存读不算真实消耗）
  assert.equal(effectiveTokens(null), 0)                 // 空值不炸
  assert.equal(effectiveTokens({ input: '3', output: 4 }), 7) // 字符串数字按数字算
  const s = aggregateUsageSummary([mkTask({ id: 'a', usage: { input: 3, output: 4, cacheRead: 99, cacheWrite: 5, total: 111, models: {} } })])
  assert.equal(s.effective, effectiveTokens({ input: 3, output: 4, cacheRead: 99, cacheWrite: 5 }))
})

// ===== 统计范围（range）过滤：范围过滤在 host 做（run 级数据 t.runs[i].usage + t.runs[i].at 只在 host）=====
// 测试侧独立构造 run 留账（含 at 时间戳 + 模型名），不复用实现内部函数——防「实现自证」。
// 数据源位置是硬口径（task-muwq9u04 的 bug 根因）：run 记录数组挂在**任务级 t.runs**，
// t.usage.runs 只是「结算次数」计数（number）——把计数当数组读会恒得空数组，范围过滤静默失效。
const mkRun = (at, model, u) => ({ role: 'worker', id: 'r-' + at + '-' + model, at, model, outcome: 'ok', usage: u })
const U = (input, output, cacheRead, cacheWrite) => ({ input, output, cacheRead, cacheWrite, total: input + output + cacheRead + cacheWrite })

test('aggregateUsageSummary 范围过滤：逐 run 裁切（任务级 t.runs[]）+ 两端边界日 + 无 at 兜底', () => {
  const t1 = mkTask({
    id: 'a', title: 'A',
    // 四条 run 合计与任务级 usage 五分量一致（总 700），便于核对「范围内只算入选 run」
    runs: [
      mkRun(localIso(2026, 9, 30, 23, 0), 'm-old', U(1, 1, 8, 0)),   // 范围外（09-30）
      mkRun(localIso(2026, 10, 1, 8, 0), 'm-mid', U(3, 4, 100, 5)),  // 范围内（10-01）
      mkRun(localIso(2026, 10, 5, 9, 0), 'm-new', U(6, 15, 152, 5)), // 范围外（10-05）
      mkRun('', 'm-noat', U(100, 100, 100, 100))                     // 无 at 的老 run：裁不了 → 只在无范围时计入
    ],
    usage: { total: 700, input: 110, output: 120, cacheRead: 360, cacheWrite: 110, runs: 4, models: { 'm-x': 700 }, updatedAt: localIso(2026, 10, 2, 10, 0) }
  })
  const s = aggregateUsageSummary([t1], { from: '2026-10-01', to: '2026-10-03' })
  assert.equal(s.total, 112)                                   // 只有 10-01 那条计入（3+4+100+5）
  assert.equal(s.input, 3); assert.equal(s.output, 4)
  assert.equal(s.cacheRead, 100); assert.equal(s.cacheWrite, 5)
  assert.equal(s.effective, 12)                                // 有效 = 输入+输出+缓存写，不含缓存读
  assert.deepEqual(s.byModel, { 'm-mid': 112 })                // 模型分布随范围收窄（run 级重算）
  assert.deepEqual(s.byModelEff, { 'm-mid': 12 })              // 模型有效分摊同源（3+4+5）
  assert.deepEqual(s.topTasks.map(x => x.id), ['a'])
  assert.equal(s.topTasks[0].total, 112); assert.equal(s.topTasks[0].effective, 12)
  assert.equal(s.topTasks[0].runs, 1)                          // 「N 次 run」在范围下报入选 run 数（旧版此处置 0）
  // 边界包含性：只选范围首日 / 只选范围末日，两端都必须命中（闭区间口径）
  assert.equal(aggregateUsageSummary([t1], { from: '2026-10-01', to: '2026-10-01' }).total, 112)
  assert.equal(aggregateUsageSummary([t1], { from: '2026-10-05', to: '2026-10-05' }).total, 178)
  assert.equal(aggregateUsageSummary([t1], { from: '2026-10-05', to: '2026-10-05' }).effective, 26) // 6+15+5
  // 只给一端：from 不设上限 / to 不设下限
  assert.equal(aggregateUsageSummary([t1], { from: '2026-10-05' }).total, 178)
  assert.equal(aggregateUsageSummary([t1], { to: '2026-09-30' }).total, 10)
  // 范围内一条 run 都不入选（含「无 at 的老 run」）→ 该任务零贡献，不进 total 也不进 Top8
  const s0 = aggregateUsageSummary([t1], { from: '2020-01-01', to: '2020-01-02' })
  assert.equal(s0.total, 0); assert.deepEqual(s0.topTasks, []); assert.deepEqual(s0.byModel, {}); assert.deepEqual(s0.byModelEff, {})
  assert.deepEqual(s0.byDay, {}) // byDay 同步裁到范围内（范围外日不入）
})

test('aggregateUsageSummary 范围过滤：run 未记模型名时按任务级占比摊（模型键不消失、Σ 与入选总量对齐）', () => {
  // 真实数据形状：r.model 常是空串（派发未覆盖模型时模型名只落在日志里），而 t.usage.models 用的是
  // 日志记录的名字。若范围路径只认 r.model，这部分用量会凭空丢掉模型键——本机实测某个模型的整键
  // （`deepseek-flash`）在切范围后消失，且「按模型分布」加起来 ≠ 累计。
  const t = mkTask({
    id: 'a', title: 'A',
    runs: [
      mkRun(localIso(2026, 10, 5, 9, 0), 'm-known', U(10, 10, 0, 0)),  // 合计 20：run 上有模型名
      mkRun(localIso(2026, 10, 5, 10, 0), '', U(30, 30, 40, 0))        // 合计 100：无模型名（派发未覆盖）
    ],
    usage: { total: 120, input: 40, output: 40, cacheRead: 40, cacheWrite: 0, runs: 2, models: { 'm-known': 60, 'm-log': 60 }, updatedAt: localIso(2026, 10, 5, 10, 30) }
  })
  const s = aggregateUsageSummary([t], { from: '2026-10-05', to: '2026-10-05' })
  assert.equal(s.total, 120); assert.equal(s.effective, 80)          // 有效 = 40+40+0（缓存读 40 不计）
  assert.equal(Object.keys(s.byModel).length, 2)                     // 两个模型键都在（无名的按占比摊，不消失）
  assert.equal(s.byModel['m-known'], 70)                             // 精确 20 + 摊派 60*(100/120)=50
  assert.equal(s.byModel['m-log'], 50)
  const sum = Object.keys(s.byModel).reduce((n, k) => n + s.byModel[k], 0)
  assert.equal(sum, s.total)                                         // Σ byModel 与本次入选 total 对齐
  assert.equal(s.byModelEff['m-known'], 20 + Math.round(60 * (60 / 120))) // 有效：精确 20 + 摊派 30
  assert.equal(s.byModelEff['m-log'], 30)
  const sumE = Object.keys(s.byModelEff).reduce((n, k) => n + s.byModelEff[k], 0)
  assert.equal(sumE, s.effective)                                    // Σ byModelEff 与入选有效对齐
})

test('aggregateUsageSummary 范围过滤：topTasks 随范围收窄（回归：数据源错位时 Top8 与无范围逐字相同）', () => {
  // 活体实证的回归形状（task-muwq9u04）：任务最后一次结算落在范围内（updatedAt=10-02），
  // 但大头花在范围外（09-30）。修复前（把 t.usage.runs 计数当数组读 → 恒空数组 → 整任务退化成
  // updatedAt 单日近似）该任务整笔 150 计入、「Top8 主数字与无范围逐字相同」——正是用户看到的现象。
  const t = mkTask({
    id: 'a', title: 'A',
    runs: [
      mkRun(localIso(2026, 9, 30, 9, 0), 'm-old', U(30, 20, 50, 0)),  // 合计 100（有效 50）：范围外
      mkRun(localIso(2026, 10, 2, 9, 0), 'm-new', U(10, 10, 30, 0))   // 合计 50（有效 20）：范围内
    ],
    usage: { total: 150, input: 40, output: 30, cacheRead: 80, cacheWrite: 0, runs: 2, models: { 'm-x': 150 }, updatedAt: localIso(2026, 10, 2, 9, 30) }
  })
  const all = aggregateUsageSummary([t])
  assert.equal(all.total, 150)                                     // 无范围：整笔
  assert.equal(all.topTasks[0].total, 150); assert.equal(all.topTasks[0].effective, 70)
  const r = aggregateUsageSummary([t], { from: '2026-10-02', to: '2026-10-02' })
  assert.equal(r.total, 50)                                        // 范围内只算 10-02 那条
  assert.deepEqual(r.topTasks.map(x => x.total), [50])
  assert.deepEqual(r.topTasks.map(x => x.effective), [20])
  assert.equal(r.topTasks[0].runs, 1)
  assert.notDeepEqual(r.topTasks.map(x => x.total), all.topTasks.map(x => x.total)) // 逐字相同即回归（数据源错位）
  assert.deepEqual(r.byModel, { 'm-new': 50 })                     // 模型分布同口径收窄（不是 {'m-x':150}）
  assert.deepEqual(r.byModelEff, { 'm-new': 20 })
})

test('aggregateUsageSummary 范围过滤：无 range = 现状逐字不变（parity，含无 at 的 run 照旧全量计入）', () => {
  const tasks = [
    mkTask({
      id: 'a', usage: {
        total: 300, input: 10, output: 20, cacheRead: 260, cacheWrite: 10, runs: 2, models: { 'm-x': 300 },
        updatedAt: localIso(2026, 10, 2, 10, 0)
      },
      runs: [mkRun(localIso(2026, 9, 30, 23, 0), 'm-old', U(1, 1, 8, 0)), mkRun('', 'm-noat', U(100, 100, 100, 100))]
    }),
    mkTask({ id: 'legacy', usage: { total: 500, input: 0, output: 0, cacheRead: 500, cacheWrite: 0, runs: 1, models: {}, updatedAt: localIso(2026, 10, 2, 11, 0) } }),
    mkTask({ id: 'nodate', usage: { total: 9, input: 9, output: 0, cacheRead: 0, cacheWrite: 0, models: { 'm-z': 9 } } })
  ]
  const base = aggregateUsageSummary(tasks)
  assert.deepEqual(aggregateUsageSummary(tasks, { from: '', to: '' }), base)  // 空范围与不传等价（客户端空范围即此形态）
  assert.deepEqual(aggregateUsageSummary(tasks, {}), base)
  assert.deepEqual(aggregateUsageSummary(tasks, null), base)                  // 老调用形态（只传 tasks）逐字不变
  assert.equal(base.total, 809)                                               // 300 + 500 + 9（run 留账不参与无范围口径）
  assert.deepEqual(base.byModel, { 'm-x': 300, 'm-z': 9 })
  assert.deepEqual(base.byModelEff, { 'm-x': 40, 'm-z': 9 })                  // 无范围：任务级按「有效/总量」摊派
  assert.equal(base.effective, 49)                                            // 40(a) + 0(legacy 无分量) + 9
  // 无 runs 留账的老任务：无范围时照旧全量计入（parity 的关键一条）
  assert.ok(base.topTasks.some(x => x.id === 'legacy'))
})

test('aggregateUsageSummary 范围过滤：无 run 级留账的老任务按 updatedAt 本地日判范围（近似口径，无日可判则不计入）', () => {
  const legacy = mkTask({ id: 'old', usage: { total: 500, input: 0, output: 0, cacheRead: 500, cacheWrite: 0, runs: 1, models: {}, updatedAt: localIso(2026, 10, 2, 10, 30) } })
  const keep = aggregateUsageSummary([legacy], { from: '2026-10-02', to: '2026-10-02' })
  assert.equal(keep.total, 500)                                 // updatedAt 落在范围内 → 计入（近似归日）
  assert.equal(keep.effective, 0)                               // 老任务只有总量：有效消耗仍按分量算（全 0）
  assert.equal(aggregateUsageSummary([legacy], { from: '2026-10-03', to: '2026-10-03' }).total, 0) // 范围外 → 剔除
  const noDate = mkTask({ id: 'nodate', usage: { total: 9, models: {} } })
  assert.equal(aggregateUsageSummary([noDate], { from: '2026-10-01', to: '2026-10-31' }).total, 0) // 无日可判 → 宁可漏不错
  assert.equal(aggregateUsageSummary([noDate]).total, 9)        // 无范围时照旧计入（parity）
  // runs 条目存在但**都没落 usage**（老 run / 未结算）＝同样没有 run 级留账可裁 → 照样走 updatedAt 近似，
  // 不能因为「有 runs 数组」就判该任务对范围零贡献（那会把老卡的真实消耗整块吞掉）
  const bare = mkTask({
    id: 'bare', runs: [{ role: 'worker', id: 'r1', at: localIso(2026, 10, 2, 9, 0), outcome: 'completed' }],
    usage: { total: 77, input: 7, output: 7, cacheRead: 63, cacheWrite: 0, runs: 1, models: { 'm-bare': 77 }, updatedAt: localIso(2026, 10, 2, 9, 0) }
  })
  const bareKept = aggregateUsageSummary([bare], { from: '2026-10-02', to: '2026-10-02' })
  assert.equal(bareKept.total, 77)
  assert.deepEqual(bareKept.topTasks.map(x => x.id), ['bare'])
  assert.deepEqual(bareKept.byModelEff, { 'm-bare': 14 })       // 有效 7+7+0=14，任务级按占比摊派（77/77）
  assert.equal(aggregateUsageSummary([bare], { from: '2026-10-03', to: '2026-10-03' }).total, 0)
})

test('aggregateUsageSummary 范围过滤：byDay 同步裁到范围内（范围外日不入 byDay）', () => {
  const t1 = mkTask({
    id: 'a', usage: {
      total: 100, input: 0, output: 0, cacheRead: 100, cacheWrite: 0, runs: 2, models: {},
      updatedAt: localIso(2026, 10, 3, 10, 0),
      byDay: { '2026-09-30': { t: 40, e: 40 }, '2026-10-03': { t: 60, e: 60 } }
    }
  })
  const s = aggregateUsageSummary([t1], { from: '2026-10-01', to: '2026-10-31' })
  assert.deepEqual(s.byDay, { '2026-10-03': { t: 60, e: 60 } }) // 域外的 09-30 不进 byDay
  assert.equal(s.total, 100)                                    // 但任务级 total 不被 byDay 裁剪影响（无 runs 留账 → 按 updatedAt 判在范围内）
})

// ===== 统计范围接线（源码级断言）：host get-tasks 透传 + client 轮询带范围 + setRange 触发重拉 + UI 文案 =====
test('Token 区统计范围接线：get-tasks 接 range 透传 + fetchTasks 带范围 + setRange 触发重拉（源码级断言）', () => {
  const host = hostSrc()
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  // host：get-tasks 把 args.range 透传给聚合（过滤在 host 做——run 级数据只在 host）
  assert.match(host, /aggregateUsageSummary\(d\.tasks, args && args\.range\)/)
  assert.match(host, /runs\[i\]\.usage/)                        // run 级留账（范围过滤的数据源，先于本次改动已在）
  // client：轮询带上当前统计范围；空范围传 {} 占位（rpc 助手 args||{} 归一，host 只读 range 字段，
  // 与老 host 调用形态等价；task-mv492for 起 {} 上再挂 ifHash 做条件请求）
  assert.match(cli, /var rgSend = activeRange\(\)/)
  assert.match(cli, /var rpcArgs = \(rgSend\.from \|\| rgSend\.to\) \? \{ range: rgSend \} : \{\}/)
  assert.match(cli, /rpc\('get-tasks', rpcArgs\)/)
  // 范围守卫：响应回来时范围已变则丢弃旧范围的聚合，不覆盖新范围的值
  assert.match(cli, /if \(rgKey === \(rgNow\.from \+ '~' \+ rgNow\.to\)\) state\.usageSummary = \(d && d\.usageSummary\) \|\| null/)
  // RangeFilter：setRange 触发重拉（报告/总览本地现算，Token 区必须回 host 重算）
  assert.match(cli, /state\.dateRange = \{ from: from, to: to \}/)
  assert.match(cli, /if \(typeof fetchTasks === 'function'\) fetchTasks\(\)/)
  // UI：范围激活时 Token 区标题带标记 + 范围作用域 caption（今日/近 7 天固定口径写明）
  assert.match(cli, /'范围内: ' \+ rangeLabel\(\)/)
  assert.match(cli, /统计范围作用于按模型分布 \/ 任务消耗 Top 8 \/ 累计三分量/)
  assert.match(cli, /今日与「近 7 天」为固定口径，不随范围变化/)
})

// ===== Token 区三连修（task-muwq9u04）：范围过滤数据源 / 选范围即渲染 / 主数字口径（task-muxnqunk 已翻转为总量主显）=====
test('Token 区①：范围过滤读**任务级 t.runs[]**（run 级留账真实位置），不再误读 usage.runs 计数（源码级断言）', () => {
  const usageSrc = readFileSync(new URL('../lib/usage.mjs', import.meta.url), 'utf8')
  // 数据源必须取自 t.runs（数组，条目带 at/model/usage）；t.usage.runs 只是「结算次数」计数（number）
  assert.match(usageSrc, /var trs = Array\.isArray\(t\.runs\) \? t\.runs : \[\]/)
  assert.equal(/Array\.isArray\(uRaw\.runs\)/.test(usageSrc), false) // 回归根因：把计数当数组读 → 恒空 → 过滤静默失效
  assert.match(usageSrc, /if \(!dayInRange\(dayKeyOf\(r && r\.at\), range\)\) continue/)
  // topTasks 与 total 同一份入选 run 数据（同一过滤口径，不再各算一遍）
  assert.match(usageSrc, /models\[rm\] = \(models\[rm\] \|\| 0\) \+ ru\.total/)
  assert.match(usageSrc, /modelsE\[rm\] = \(modelsE\[rm\] \|\| 0\) \+ effectiveTokens\(ru\)/)
  assert.match(usageSrc, /s\.topTasks\.push\(\{ id: t\.id, title: t\.title, total: uTot, effective: uEff/)
})

test('Token 区②：usageSummary 变化纳入 notify 触发（选范围即渲染，JSON 串比对而非引用比）', () => {
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(cli, /var usageJsonPrev = JSON\.stringify\(state\.usageSummary \|\| null\)/) // 赋值前快照
  assert.match(cli, /var usageDelta = !tasksChanged && JSON\.stringify\(state\.usageSummary \|\| null\) !== usageJsonPrev/)
  assert.match(cli, /if \(cfgDelta \|\| usageDelta\) notify\(\)/)
  // 顺序：快照 → 范围守卫下赋值 → 比对（先赋值后快照会把 delta 恒置 false）
  const iSnap = cli.indexOf('var usageJsonPrev =')
  const iAssign = cli.indexOf('state.usageSummary = (d && d.usageSummary) || null')
  const iDelta = cli.indexOf('var usageDelta =')
  const iNotify = cli.indexOf('if (cfgDelta || usageDelta) notify()')
  assert.ok(iSnap >= 0 && iAssign > iSnap && iDelta > iAssign && iNotify > iDelta, 'usageSummary 变化检测顺序应为 快照→赋值→比对→notify')
  // 反向断言：不得用引用比较（host 每轮都返回新对象 → 引用比恒真 → 3s 轮询每轮重渲染，tasksHash 节约作废）
  assert.equal(/state\.usageSummary !== prevUsage/.test(cli), false)
})

test('setUsage 订阅锁（task-mv10lvud 遗留，task-mv1pqy27 补锁）：TopPanel update() 内 setUsage(state.usageSummary) 订阅存在（kernel.js 源 + client.js 产物各一条）', () => {
  const kernel = readFileSync(new URL('../lib/client/kernel.js', import.meta.url), 'utf8')
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  // 订阅声明：usageSummary 换新对象即触发 Token 区重渲染
  assert.match(kernel, /var _usg = useState\(state\.usageSummary\), setUsage = _usg\[1\]/)
  assert.match(built, /var _usg = useState\(state\.usageSummary\), setUsage = _usg\[1\]/)
  // 锁定「订阅存在于 update() 监听器内」：setUsage(state.usageSummary) 落在 update() 函数体、
  // 且该 update 被 listeners.push 注册（而非游离在组件渲染路径上）
  assert.match(kernel, /function update\(\) \{[\s\S]*?setUsage\(state\.usageSummary\)[\s\S]*?\}; listeners\.push\(update\)/)
  assert.match(built, /function update\(\) \{[\s\S]*?setUsage\(state\.usageSummary\)[\s\S]*?\}; listeners\.push\(update\)/)
})

test('Token 区③：Top8 与模型分布主数字取总量（有效进 title），caption 写明口径翻转（源码级断言）', () => {
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  // 口径翻转（task-muxnqunk，用户 2026-10-07 裁决「算总的吧」，推翻 task-muwq9u04 有效主显）：
  // 主数字一律总量（含缓存读），有效消耗退悬浮 title
  // 模型分布：主数字取 host 的 byModel（总量），byModelEff（有效分摊）退 title（缺字段标「有效不可知」）
  assert.match(cli, /var tt = u\.byModel\[m\] \|\| 0/)
  assert.match(cli, /value: m\.total, max: maxM/)
  assert.match(cli, /：总量 ' \+ String\(m\.total\) \+ ' tokens（含缓存读）/)
  // Top8：主数字取 topTasks[].total，effective 退 title
  assert.match(cli, /var ee = \(typeof x\.effective === 'number'\) \? x\.effective : null/)
  assert.match(cli, /value: x\.total, max: maxT/)
  assert.match(cli, /（总量 ' \+ String\(x\.total\) \+ ' tokens（含缓存读）/)
  // 排序按显示口径（总量）降序：条形长度与行序一致
  assert.match(cli, /\}\)\.sort\(function \(a, b\) \{ return b\.total - a\.total \}\)/)
  // 标题与 caption 写明口径翻转（主数字均为总量，有效见悬浮）
  assert.match(cli, /'按模型分布（总量）'/)
  assert.match(cli, /'任务消耗 Top 8（总量）'/)
  assert.match(cli, /主数字（今日 \/ 近 7 天 \/ 模型分布 \/ Top 8 \/ 主窗口行）均为总量口径（含缓存读）/)
  assert.match(cli, /有效消耗（input\+output\+cacheWrite，不含缓存读）见悬浮 title/)
})

test('Token 区③：byModelEff 与累计有效自洽（模型有效分摊不出「模型合计 > 累计有效」的矛盾）', () => {
  const a = mkTask({ id: 'a', usage: { input: 10, output: 5, cacheRead: 900, cacheWrite: 5, total: 920, runs: 1, models: { 'm-1': 920 } } })
  const b = mkTask({ id: 'b', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 1, total: 30, runs: 1, models: { 'm-1': 10, 'm-2': 20 } } })
  const s = aggregateUsageSummary([a, b])
  assert.equal(s.effective, 23)                       // (10+5+5) + (1+1+1)
  const sum = Object.keys(s.byModelEff).reduce((n, k) => n + s.byModelEff[k], 0)
  assert.ok(Math.abs(sum - s.effective) <= Object.keys(s.byModelEff).length, 'Σ byModelEff 应与 effective 自洽（仅四舍五入误差）：' + sum)
  assert.deepEqual(s.byModelEff, { 'm-1': 21, 'm-2': 2 })  // a 的 20 全归 m-1；b 的 3 按 10:20 摊成 1:2 → m-1 合计 21
  assert.equal(s.byModel['m-1'], 930)
})

test('README 双份同步记录 Token 口径（总量主显 / 近 7 天 / 有效退悬浮 / 派发口径边界）', () => {
  const pkg = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const root = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8')
  assert.equal(pkg, root) // 两份 README 必须字节一致（npm run sync-readme 的约束）
  // 口径翻转（task-muxnqunk）：主数字均为总量口径（含缓存读），有效消耗退悬浮
  for (const s of ['今日总量', '近 7 天', '有效消耗 = 输入 + 输出 + 缓存写（不含缓存读）', '不含主窗口对话', 'run 级留账', '统计范围', '主数字均为总量口径', 't.runs[]']) {
    assert.ok(pkg.includes(s), 'README 应记录口径：' + s)
  }
})

test('Token run 级留账：accumulateRunUsage 把本次用量写回对应 t.runs 条目（源码级断言）', () => {
  // 拆分第 7 刀（task-mvt8c1yx-7，仲裁扩权放行）：accumulateRunUsage 随源码搬至 lib/settle.mjs——断言随源码重指 settle 源
  const settleSrc = readFileSync(new URL('../lib/settle.mjs', import.meta.url), 'utf8')
  // 五分量原样写回 runs 条目：任何维度（按天/按模型/按阶段）都能从 runs 精确重建，不必回头猜
  assert.match(settleSrc, /if \(Array\.isArray\(t\.runs\)\)/)
  assert.match(settleSrc, /if \(String\(t\.runs\[ri\] && t\.runs\[ri\]\.id\) === String\(rec\.id\)\)/)
  assert.match(settleSrc, /t\.runs\[ri\]\.usage = \{ input: u\.input \|\| 0, output: u\.output \|\| 0, cacheRead: u\.cacheRead \|\| 0, cacheWrite: u\.cacheWrite \|\| 0, total: u\.total \|\| 0 \}/)
  assert.match(settleSrc, /break/) // 命中即停（同一 runId 只记一次）
  // 倒序查找 + 找不到就跳过：runs 条目由 recordRunHistory 先行写入、closeRunHistory 更新结局，正常必存在
  assert.match(settleSrc, /for \(var ri = t\.runs\.length - 1; ri >= 0; ri--\)/)
  // 有效消耗口径单点定义（host 侧），byDay 双指标记账与它同源
  assert.match(settleSrc, /function effectiveOf\(u\) \{/)
  assert.match(settleSrc, /return \(u\.input \|\| 0\) \+ \(u\.output \|\| 0\) \+ \(u\.cacheWrite \|\| 0\)/)
  assert.match(settleSrc, /var eff = effectiveOf\(u\)/)
  // byDay 双指标：总 t / 有效 e 各自累加；老 number 形态脏值就地收敛成对象（不把老字段形态写坏）
  assert.match(settleSrc, /if \(!cell \|\| typeof cell !== 'object'\) cell = \{ t: Number\(cell\) \|\| 0, e: 0 \}/)
  assert.match(settleSrc, /t\.usage\.byDay\[dk\] = cell/)
})

test('readRunUsage: run 不存在 / 日志目录不可读 → null（优雅降级，不抛错）', () => {
  assert.equal(readRunUsage('no-such-run-' + Date.now()), null)
  assert.equal(readRunUsage(''), null)
  assert.equal(findRunLog('no-such-run-' + Date.now()), null)
})

test('readRunUsage: v4 多帧日志真实解析（临时目录造帧 → usage 逐帧累加 + 模型取自 request/context）', (t) => {
  // 只在宿主支持 zstd 压缩时构造样本（Node >= 22.15 / 23.8）；否则跳过，避免 CI 假红
  if (typeof zlib.zstdCompressSync !== 'function') { t.skip('zstdCompressSync unavailable'); return }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-usage-'))
  const runId = 'run-usage-test'
  const dir = path.join(root, 'bucket', runId)
  fs.mkdirSync(dir, { recursive: true })
  const frameOf = (events) => zlib.zstdCompressSync(Buffer.from(events.map(e => JSON.stringify(e)).join('\n') + '\n', 'utf8'))
  // 三帧：帧 1 只有模型与一次 usage；帧 2 是半截坏帧（截断，必须被跳过而不是抛错）；帧 3 又一次 usage + 无 usage 事件
  const f1 = frameOf([
    { type: 'request/context', data: { model: 'deepseek-flash' } },
    { type: 'assistant/message', data: { usage: { inputTokens: 100, outputTokens: 7, cacheReadTokens: 1000, cacheWriteTokens: 0, totalTokens: 1107 } } }
  ])
  const good = frameOf([{ type: 'assistant/message', data: { usage: { inputTokens: 3, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 5, totalTokens: 12 } } }, { type: 'step/end', data: {} }])
  const bad = good.subarray(0, Math.max(1, good.length - 6)) // 截断帧：解压必失败
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), Buffer.concat([f1, bad, good]))
  const u = readRunUsage(runId, root)
  assert.equal(u.input, 103); assert.equal(u.output, 11); assert.equal(u.cacheRead, 1000)
  assert.equal(u.cacheWrite, 5); assert.equal(u.total, 1119); assert.equal(u.model, 'deepseek-flash')
  // 只有坏帧 / 无 usage 事件 → null（不是 0 值对象，调用方按「暂无数据」降级）
  const dir2 = path.join(root, 'bucket', 'run-no-usage'); fs.mkdirSync(dir2, { recursive: true })
  fs.writeFileSync(path.join(dir2, 'session.v4.jsonl.zstd'), frameOf([{ type: 'step/end', data: {} }]))
  assert.equal(readRunUsage('run-no-usage', root), null)
  fs.rmSync(root, { recursive: true, force: true })
})

test('Token 消耗接线：settleRun 结算累加 + 按模型小计 + get-tasks 聚合 + 仪表盘区块（源码级断言）', () => {
  const host = hostSrc()
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(host, /await accumulateRunUsage\(sid, rec\)/)                    // settleRun（及手动终止）结算路径调用
  assert.match(host, /t\.usage\.models\[mk\] = \(t\.usage\.models\[mk\] \|\| 0\) \+ u\.total/) // 按模型小计累加
  assert.match(host, /rec\.model \|\| u\.model/)                                // 模型 key 来源：派发覆盖 > 日志记录
  assert.match(host, /inputTokens/)                                            // 字段名与真实 v4 日志一致
  assert.match(host, /d\.usageSummary = aggregateUsageSummary\(d\.tasks, args && args\.range\)/)     // get-tasks 现算聚合（带统计范围）
  assert.match(cli, /React\.createElement\(TokenUsage, \{ usage: state\.usageSummary \}\)/) // 仪表盘插入消耗区
  assert.match(cli, /state\.usageSummary = \(d && d\.usageSummary\) \|\| null/) // 客户端取数
  assert.match(cli, /'⛁ ' \+ fmtTokens\(t\.usage\.total\)/)                     // 进行中/已完成卡片显示本任务累计
})

test('Token 日账接线：dispatch 记 byDay 双指标（本地日）+ 仪表盘总量口径（源码级断言）', () => {
  const host = hostSrc()
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(host, /cell\.t = \(Number\(cell\.t\) \|\| 0\) \+ u\.total/) // 结算时记一笔日账总量
  assert.match(host, /cell\.e = \(Number\(cell\.e\) \|\| 0\) \+ eff/)       // 同一笔记一笔有效消耗
  assert.match(host, /var dk = localDayKey\(\)/)                           // 键取结算时刻本地日
  // 本地日口径：localDayKey 必须用本地 getters 拼（含 getFullYear/getMonth/getDate），不得用 toISOString
  // （拆分第 7 刀 task-mvt8c1yx-7：localDayKey 随 accumulateRunUsage 搬至 lib/settle.mjs，断言随源码重指）
  const settleSrc = readFileSync(new URL('../lib/settle.mjs', import.meta.url), 'utf8')
  const dkBody = settleSrc.match(/function localDayKey\(d\) \{[\s\S]{0,300}?\n    \}/)
  assert.ok(dkBody, 'settle.mjs 应定义 localDayKey')
  assert.match(dkBody[0], /getFullYear\(\)/)
  assert.match(dkBody[0], /getMonth\(\) \+ 1/)
  assert.match(dkBody[0], /getDate\(\)/)
  assert.equal(/toISOString/.test(dkBody[0]), false) // UTC 会让晚间消耗落到次日
  assert.match(host, /if \(!t\.usage\.byDay\) t\.usage\.byDay = \{\}/)            // 老任务就地补日账（不改老字段形态）
  assert.match(host, /lc\.t \+= u\.total; lc\.e = null; s\.byDay\[lk\] = lc/)     // 存量兜底归 updatedAt 本地日（只有总量，e 不可知）
  // 仪表盘：大数字=今日总量（含缓存读）+「其中有效 X」小字 + 累计三分量 + 近 7 天总量柱 + 口径 caption
  // （口径翻转 task-muxnqunk：主显总量，有效退悬浮/次要位；旧口径灰柱规则退役——见翻转测试负断言）
  assert.match(cli, /function lastNDays\(n\)/)
  assert.match(cli, /var todayCell = dayOf\(byDay\[todayKey\]\)/)                 // 今日缺省退化（无日账不误报）
  assert.match(cli, /'tokens（今日总量，含缓存读）'/)                               // 大数字口径 = 总量（含缓存读）
  assert.match(cli, /'其中有效 '/)                                                // 有效消耗退居次要小字（对照总量）
  assert.match(cli, /'累计（本看板） 有效 '/)                                      // 累计三分量：有效
  assert.match(cli, /' · 缓存读 '/)                                              // 累计三分量：缓存读
  assert.match(cli, /' · 合计 '/)                                                // 累计三分量：合计
  assert.match(cli, /'近 7 天（总量，含缓存读）'/)
  assert.match(cli, /k\.slice\(5\) \+ '：总量 ' \+ String\(v\)/)                  // 条形 title：MM-DD：总量 N tok
  assert.match(cli, /' \/ 有效 ' \+ String\(c\.e\) \+ ' tok'/)                     // 条形 title 补有效对照
  assert.match(cli, /口径：累计与 Top 8 仅看板派发的 Worker\/Verifier run（= 一次执行）消耗/)       // 口径边界明示（累计/Top8 仅 run 口径）
  assert.match(cli, /主窗口行=本会话对话消耗，与看板派发口径并列不混入/)                 // 主窗口行并列不混入（task-muwsol23 起单列展示）
  assert.match(cli, /主数字（今日 \/ 近 7 天 \/ 模型分布 \/ Top 8 \/ 主窗口行）均为总量口径（含缓存读）/) // 主数字口径翻转（task-muxnqunk）
  assert.match(cli, /其中缓存读 ' \+ String\(x\.cacheRead \|\| 0\)/)                  // Top8 title 补 缓存读 拆分（有效进 title）
  assert.match(cli, /background: isToday \? C\.brand : C\.nested/)                 // 今天高亮 brand、其余浅底（灰柱规则已退役）
  assert.match(cli, /hasDayData \? React\.createElement/)                         // 7 天全空不渲染该区
})

// ===== Token 口径三连修（task-muwsnyqv）：byDay 闭区间 / byDayFull 固定口径 / 旧口径不冒充 =====
test('Token 三连修①：byDay 范围 to 闭区间 + 入选 run 重建日账（from=to=今天 时 byDay 有今天）', () => {
  // 活体实证形状：range{from:'2026-10-05',to:'2026-10-06'} 时 total/effective 含今天而 byDay 整丢——
  // 病根是 picked 路径合成的 u 丢 byDay/updatedAt。修复后按入选 run 的 at 本地日逐日重建。
  const t1 = mkTask({
    id: 'a', title: 'A',
    runs: [
      mkRun(localIso(2026, 10, 5, 8, 0), 'm-x', U(3, 4, 100, 5)),   // 10-05：t=112 e=12
      mkRun(localIso(2026, 10, 6, 9, 0), 'm-x', U(6, 15, 152, 5))   // 10-06（今天）：t=178 e=26
    ],
    usage: { total: 290, input: 9, output: 19, cacheRead: 252, cacheWrite: 10, runs: 2, models: { 'm-x': 290 }, updatedAt: localIso(2026, 10, 6, 10, 0), byDay: { '2026-10-05': { t: 112, e: 12 }, '2026-10-06': { t: 178, e: 26 } } }
  })
  const s = aggregateUsageSummary([t1], { from: '2026-10-05', to: '2026-10-06' })
  assert.equal(s.total, 290)                                                        // run 级过滤：两天都计入
  assert.deepEqual(s.byDay, { '2026-10-05': { t: 112, e: 12 }, '2026-10-06': { t: 178, e: 26 } }) // to 端闭区间：10-06 不丢
  // 两端边界各一条：from=to=边界日 → 当日必在 byDay（run 级重建，日 key 与范围过滤同口径 r.at）
  assert.deepEqual(aggregateUsageSummary([t1], { from: '2026-10-06', to: '2026-10-06' }).byDay, { '2026-10-06': { t: 178, e: 26 } })
  assert.deepEqual(aggregateUsageSummary([t1], { from: '2026-10-05', to: '2026-10-05' }).byDay, { '2026-10-05': { t: 112, e: 12 } })
  // 范围内日账与入选 total 自洽（Σ byDay.t === s.total，run 级重建不丢账）
  const sum = Object.keys(s.byDay).reduce((n, k) => n + s.byDay[k].t, 0)
  assert.equal(sum, s.total)
  // run 级重建的 e 恒为已知有效值（五分量俱全），不出现 null
  assert.equal(s.byDay['2026-10-06'].e, 26)
})

test('Token 三连修②：byDayFull 未过滤全量与 byDay 并存（今日/近 7 天固定口径数据源）+ 客户端接线', () => {
  const t1 = mkTask({
    id: 'a', title: 'A',
    runs: [
      mkRun(localIso(2026, 10, 5, 8, 0), 'm-x', U(3, 4, 100, 5)),
      mkRun(localIso(2026, 10, 6, 9, 0), 'm-x', U(6, 15, 152, 5))
    ],
    usage: { total: 290, input: 9, output: 19, cacheRead: 252, cacheWrite: 10, runs: 2, models: { 'm-x': 290 }, updatedAt: localIso(2026, 10, 6, 10, 0), byDay: { '2026-10-05': { t: 112, e: 12 }, '2026-10-06': { t: 178, e: 26 } } }
  })
  const s = aggregateUsageSummary([t1], { from: '2026-10-06', to: '2026-10-06' })
  assert.deepEqual(s.byDay, { '2026-10-06': { t: 178, e: 26 } })                                  // byDay：范围内
  assert.deepEqual(s.byDayFull, { '2026-10-05': { t: 112, e: 12 }, '2026-10-06': { t: 178, e: 26 } }) // byDayFull：全量不受裁
  // 范围外任务也进 byDayFull（固定口径不随范围），但不进 total/byDay
  const tOut = mkTask({ id: 'out', usage: { total: 50, input: 1, output: 1, cacheRead: 48, cacheWrite: 0, runs: 1, models: {}, updatedAt: localIso(2026, 10, 1, 9, 0) } })
  const s2 = aggregateUsageSummary([t1, tOut], { from: '2026-10-06', to: '2026-10-06' })
  assert.equal(s2.total, 178)                                              // 范围外任务不进 total
  assert.deepEqual(s2.byDay, { '2026-10-06': { t: 178, e: 26 } })          // 也不进范围内 byDay
  assert.deepEqual(s2.byDayFull['2026-10-01'], { t: 50, e: null })         // 但进 byDayFull（存量兜底归 updatedAt，e 不可知=null）
  // 无范围：byDayFull 与 byDay 内容一致（parity，老 host 行为逐字不变）
  const s3 = aggregateUsageSummary([t1])
  assert.deepEqual(s3.byDayFull, s3.byDay)
  // 老 number 形态日账：byDayFull 同样 e=null 不猜（不冒充有效值）
  const legacy = mkTask({ id: 'old', usage: { total: 600, models: {}, byDay: { '2026-10-01': 600 } } })
  assert.deepEqual(aggregateUsageSummary([legacy]).byDayFull, { '2026-10-01': { t: 600, e: null } })
  // 纯函数：入参对象未被就地改写
  assert.deepEqual(t1.usage.byDay, { '2026-10-05': { t: 112, e: 12 }, '2026-10-06': { t: 178, e: 26 } })
  // 接线（源码级）：host 聚合骨架带 byDayFull；客户端今日/近 7 天读 byDayFull，老 host 缺字段退化 byDay
  const usageSrc = readFileSync(new URL('../lib/usage.mjs', import.meta.url), 'utf8')
  assert.match(usageSrc, /byDayFull: \{\}/)
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(cli, /var byDay = \(u\.byDayFull && typeof u\.byDayFull === 'object'\) \? u\.byDayFull : \(\(u\.byDay && typeof u\.byDay === 'object'\) \? u\.byDay : \{\}\)/)
})

// ===== Token 口径翻转（task-muxnqunk，用户 2026-10-07 裁决「算总的吧」）：总量主显 / 有效退悬浮 / 灰柱退役 =====
// 推翻 task-muwq9u04 的「有效消耗主显」：主数字一律总量 t（含缓存读），有效消耗 e 退居 title/次要位；
// task-muwsnyqv ③ 的旧口径灰柱规则顺势退役（t 恒有值，e===null 的日子现在就是正常柱）。
// 不动的：模型表现区与质量趋势区保持有效口径（效率指标语义），报告导出分列口径不动。
test('Token 口径翻转：总量主显（含缓存读）+ 有效退 title + 旧口径灰柱规则退役（源码级断言）', () => {
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  // 近 7 天柱形：按总量归一与画柱（t 恒有值，e===null 的旧口径日就是正常柱）
  assert.match(cli, /if \(dc\.t > maxDay\) maxDay = dc\.t/)                   // maxDay 按总量归一
  assert.match(cli, /var v = c\.t \|\| 0/)                                    // 柱高取总量
  assert.match(cli, /background: isToday \? C\.brand : C\.nested/)            // 今天高亮 brand，其余浅底（无灰柱分支）
  // 今日大数字：显总量 todayCell.t（byDayFull 口径不变），有效退 title / 次要小字
  assert.match(cli, /fmtTokens\(todayCell\.t\)/)
  assert.match(cli, /'tokens（今日总量，含缓存读）'/)
  // caption 新文案：主数字均为总量口径（含缓存读）；有效消耗见悬浮
  assert.match(cli, /主数字（今日 \/ 近 7 天 \/ 模型分布 \/ Top 8 \/ 主窗口行）均为总量口径（含缓存读）/)
  assert.match(cli, /有效消耗（input\+output\+cacheWrite，不含缓存读）见悬浮 title/)
  // 负断言：旧口径灰柱规则（task-muwsnyqv ③）顺势退役——legacy 分支 / 灰柱图例 / 今日「—」防护全删
  assert.equal(/var legacy = /.test(cli), false)
  assert.equal(/var todayLegacy/.test(cli), false)
  assert.equal(/hasLegacy/.test(cli), false)
  assert.equal(/灰柱 = 旧口径数据/.test(cli), false)
  assert.equal(/旧口径数据（仅总量/.test(cli), false)
  assert.equal(/今日有效消耗不可知/.test(cli), false)
  assert.equal(/（近似：老日账只有总量）/.test(cli), false)
  // README 双份记录口径翻转
  const pkg = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  assert.ok(pkg.includes('主数字均为总量口径'), 'README 应记录 Token 区口径翻转（总量主显）')
})

// ===== 调研 ROI 行 token 有效口径（task-muupnnq5）=====
// 客户端 bundle 无模块系统（只注入 React），故 ROI 判定在 dashboard.js 内联为 roiTokenOf；
// 这里把该函数原文切出来执行，直接断言真行为而不是断言注释。
function dashboardFnOf(name) {
  const src = readFileSync(new URL('../lib/client/dashboard.js', import.meta.url), 'utf8')
  const start = src.indexOf('function ' + name + '(')
  assert.ok(start >= 0, 'lib/client/dashboard.js 应定义 ' + name)
  const end = src.indexOf('\n    function ', start + 1)
  return src.slice(start, end > start ? end : undefined)
}
function evalDashboardFn(name, deps) {
  const body = dashboardFnOf(name) + '\n' + (deps || []).map(dashboardFnOf).join('\n')
  return new Function(body + '\nreturn ' + name)()
}
// 造一张「已领取→已完成」的 ROI 候选卡（usage 由调用方给）
function mkRoiTask(i, hasRes, usage) {
  const base = Date.parse('2026-01-01T00:00:00Z')
  return mkTask({
    id: 'roi' + i,
    status: 'resolved',
    createdAt: new Date(base + i * 60000).toISOString(),
    claimedAt: new Date(base + i * 60000 + 60000).toISOString(),
    resolvedAt: new Date(base + i * 60000 + 60000 + 3600000).toISOString(), // 执行恒为 1h
    context: hasRes ? { files: ['docs/a.md'] } : {},
    usage: usage || null,
  })
}

test('ROI token 口径：有分量字段取有效消耗（不含缓存读），与 total 明确不同（源码级实执）', () => {
  const roiTokenOf = evalDashboardFn('roiTokenOf')
  // 有效 = 输入 1000 + 输出 500 + 缓存写 200 = 1700；含缓存读的 total 竟是 91700（缓存读撑高 ~54 倍）
  assert.deepEqual(roiTokenOf({ input: 1000, output: 500, cacheWrite: 200, cacheRead: 90000, total: 91700 }), { tok: 1700, fallback: false })
  // 分量只有一项也算：缓存写单独存在时有效值就是它（不等于含缓存读的 total）
  assert.deepEqual(roiTokenOf({ cacheWrite: 300, cacheRead: 90000, total: 90300 }), { tok: 300, fallback: false })
  // 全 0 分量 + 有 total：退化为含缓存读的合计并标 fallback（老/存量结算卡的近似口径）
  assert.deepEqual(roiTokenOf({ input: 0, output: 0, cacheWrite: 0, cacheRead: 90000, total: 90000 }), { tok: 90000, fallback: true })
  assert.deepEqual(roiTokenOf({ total: 5000 }), { tok: 5000, fallback: true })
  // 无任何结算记录 → null（不参与均值，不拉低样本）；脏值/缺 usage 同样降级
  assert.deepEqual(roiTokenOf({ input: 0, total: 0 }), { tok: null, fallback: false })
  assert.deepEqual(roiTokenOf(null), { tok: null, fallback: false })
  assert.deepEqual(roiTokenOf({ input: 'x', total: -5 }), { tok: null, fallback: false })
})

test('ROI 分组均值：computeStats 用有效消耗取均值，token 口径与 Token 区一致（源码级实执）', () => {
  const computeStats = evalDashboardFn('computeStats', ['roiTokenOf'])
  // 有调研 2 张：(1000+0+200)=1200 与 (300+100+0)=400 → 均值 800（若退回旧口径 total，均值会是 45850）
  const tasks = [
    mkRoiTask(0, true, { input: 1000, output: 0, cacheWrite: 200, cacheRead: 90000, total: 91200 }),
    mkRoiTask(1, true, { input: 300, output: 100, cacheWrite: 0, cacheRead: 0, total: 400 }),
    // 无调研 2 张：一张只有 total（老卡 → 兜底 + fallback 计数），一张无 usage（不参与均值）
    mkRoiTask(2, false, { total: 5000 }),
    mkRoiTask(3, false, null),
  ]
  const st = computeStats(tasks)
  assert.ok(st.roi, '两组各 ≥1 且总样本 ≥4 时应产出 roi')
  assert.equal(st.roi.yes.n, 2)
  assert.equal(st.roi.yes.tok, 800)
  assert.equal(st.roi.yes.tokN, 2)
  assert.equal(st.roi.yes.tokFallbackN, 0)
  assert.equal(st.roi.no.n, 2)
  assert.equal(st.roi.no.tok, 5000)  // 无 usage 的卡被跳过：均值就是那张老卡的 total
  assert.equal(st.roi.no.tokN, 1)
  assert.equal(st.roi.no.tokFallbackN, 1) // 老卡兜底要能被 UI 标 ~（ResearchRoiRow 读该字段）
  assert.equal(st.roi.no.execMs, 3600000)
})

test('ROI 口径注释/接线：client.js 产物与 host 端判定同源（源码级断言）', () => {
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(cli, /var tk = roiTokenOf\(t\.usage\)/)                       // ROI 行不再直接读 t.usage.total
  assert.equal(/var tok = \(t\.usage && typeof t\.usage\.total === 'number'/.test(cli), false)
  assert.match(cli, /tokN: toks\.length, tokFallbackN: fb/)                  // 分组均值带样本数与兜底张数
  assert.match(cli, /口径 = 有效消耗（输入\+输出\+缓存写，不含缓存读）/)          // title 标注口径来源
  // host 侧同款判定（单卡口径的规范实现，client 内联以免引入模块系统）
  assert.deepEqual(taskEffectiveTokens({ input: 10, output: 5, cacheWrite: 2, cacheRead: 900, total: 917 }), { tok: 17, fallback: false, total: 917 })
  assert.deepEqual(taskEffectiveTokens({ total: 917 }), { tok: 917, fallback: true, total: 917 })
  assert.deepEqual(taskEffectiveTokens(null), { tok: null, fallback: false, total: null })
})

// ===== 学习飞轮 v1：候选教训信号 + feedbackEnabled 开关 + 软召回 =====
test('cfg: feedbackEnabled 默认开（缺字段/脏值都算开），只有显式 false 才关', () => {
  assert.equal(core.cfg({}).feedbackEnabled, true)
  assert.equal(core.cfg({ feedbackEnabled: true }).feedbackEnabled, true)
  assert.equal(core.cfg({ feedbackEnabled: false }).feedbackEnabled, false)
  assert.equal(core.cfg({ feedbackEnabled: 'no' }).feedbackEnabled, true) // 脏值不关（默认开）
})

test('seed/normalizeBoard: feedbackEnabled 新看板默认 true，老看板读路径补 true，显式 false 保留', () => {
  assert.equal(core.seed('s1').feedbackEnabled, true)
  assert.equal(core.normalizeBoard({ tasks: [] }).feedbackEnabled, true)                       // 老看板无字段 → 默认开
  assert.equal(core.normalizeBoard({ tasks: [], feedbackEnabled: false }).feedbackEnabled, false)
  assert.equal(core.normalizeBoard({ tasks: [], feedbackEnabled: 'x' }).feedbackEnabled, true) // 脏值收敛成默认开
})

test('lessonText: 三段式（场景/明细段/来源），明细段截 300 字', () => {
  const t = core.lessonText('任务「X」(t1) 被 Verifier 驳回', [['错误做法', '理'.repeat(400)]], '任务 t1 · 2026-01-01')
  const lines = t.split('\n')
  assert.equal(lines[0], '场景: 任务「X」(t1) 被 Verifier 驳回')
  assert.ok(lines[1].indexOf('错误做法: ') === 0)
  assert.equal(lines[1].slice('错误做法: '.length).length, 300) // 驳回理由截 300 字
  assert.equal(lines[2], '来源: 任务 t1 · 2026-01-01')
  // 仲裁形态：疑问 + 裁决结论两段
  const a = core.lessonText('任务「Y」(t2) 的歧义裁决', [['疑问', '该走 A 还是 B？'], ['裁决结论', '走 B']], '任务 t2')
  assert.match(a, /^场景: /)
  assert.match(a, /疑问: 该走 A 还是 B？/)
  assert.match(a, /裁决结论: 走 B/)
  assert.match(a, /来源: 任务 t2$/)
})

test('pushLesson: 落 kind=lesson-candidate（by 默认 system），同 at / 同内容前缀判重', () => {
  const t = { messages: [] }
  const txt = core.lessonText('场景', [['错误做法', '驳回理由']], 'src')
  assert.equal(core.pushLesson(t, txt, 'T1', 'system'), true)
  assert.equal(core.pushLesson(t, txt, 'T1', 'system'), false) // 同 at → 判重（同一事件多路径触发）
  assert.equal(core.pushLesson(t, txt, 'T2', 'system'), false) // 同内容前缀 → 判重
  assert.equal(t.messages.length, 1)
  assert.equal(t.messages[0].kind, 'lesson-candidate')
  assert.equal(t.messages[0].at, 'T1'); assert.equal(t.messages[0].by, 'system')
  const other = core.lessonText('另一个场景', [['错误做法', '别的理由']], 'src2')
  assert.equal(core.pushLesson(t, other), true)                 // 不同事件照常落
  assert.equal(t.messages[1].by, 'system')                      // by 缺省 system
  assert.equal(core.pushLesson({ messages: [] }, ''), false)    // 空文本不落
})

test('buildWorkerPrompt: 软召回引导随 feedbackEnabled 开关（关则整句消失）', () => {
  const t = mkTask({ id: 't1', title: 'X' })
  assert.match(core.buildWorkerPrompt(t), /先检索相关历史教训再动手/)                  // 缺省（未传）＝默认开
  assert.match(core.buildWorkerPrompt(t, '', true), /先检索相关历史教训再动手/)
  assert.doesNotMatch(core.buildWorkerPrompt(t, '', false), /历史教训/)               // 关 → 不出现
  assert.doesNotMatch(core.buildWorkerPrompt(t, '', false), /笔记\/记忆类工具/)
  assert.match(core.LESSON_RECALL_HINT, /note_search/) // 引导里点名可用的检索工具类型（只是举例）
})

test('学习飞轮接线：两处触发点 + push-lesson 开关拦截 + prompt/客户端软召回（源码级断言）', () => {
  const host = hostSrc()
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  // 候选教训两处触发：Verifier 驳回（文本通道 + 工具通道 + GUI RPC）与主窗口仲裁结论
  assert.match(host, /pushRejectLesson\(d, t, vsecs\.verifySummary \|\| trimmed, t\.verification\.at\)/)
  assert.match(host, /if \(!approved\) pushRejectLesson\(d, t, \(args\.summary \|\| ''\)/)
  assert.match(host, /if \(args\.verdict === 'rejected'\) \{ t\.verification = \{ verdict: 'rejected'[^}]*\}; pushRejection\(t, args\.comment, '', t\.verification\.at, actor\); pushRejectLesson\(d, t, args\.comment\); r\.hint = REJECT_REDISPATCH_HINT \}/) // verify-task RPC：驳回包落 messages + 候选教训 + 驳回重派 hint 同分支挂载（task-mutnj3a4 / task-muvg15p5）
  assert.match(host, /pushArbitrationLesson\(d, t, escQ, answer \|\| '', arbAt\)/)
  // 生成前一律过 feedbackEnabled 总开关（关掉 = 不生成、不推）
  assert.equal((host.match(/if \(!cfg\(d\)\.feedbackEnabled\) return false/g) || []).length, 2)
  // 沉淀推送通道：关 → 明确拒绝；开 → followup 给主窗口 agent 自行选择存储工具
  assert.match(host, /handle\('push-lesson'/)
  assert.match(host, /if \(!cfg\(d\)\.feedbackEnabled\) return \{ ok: false, error: 'feedback disabled' \}/)
  assert.match(host, /请用你可用的笔记\/记忆工具（如 note_manage）沉淀，或评估后忽略。/)
  assert.match(host, /root\.followup\(makeMsg\('📚 \[任务看板\] 候选教训沉淀请求/)
  // 开关透出：get-tasks 返回体 + set-board-config 写入 + 缓存同步（systemPrompt 同步读取）
  assert.match(host, /d\.feedbackEnabled = cfg\(d\)\.feedbackEnabled/)
  assert.match(host, /args\.key === 'feedbackEnabled'/)
  assert.match(host, /feedbackCache\[sid\] = d\.feedbackEnabled/)
  assert.match(host, /feedbackCache\[sid\] = nd\.feedbackEnabled !== false/)
  // 软召回：Worker prompt 与 Team 提示词都以开关为条件拼接（pack=瘦身清单本体，随首条 prompt 注入）
  assert.match(host, /buildWorkerPrompt\(t, pack, cfg\(dsnap\)\.feedbackEnabled\)/)
  assert.match(host, /feedbackOn\(String\(agent\.id\)\) \? '\\n' \+ LESSON_RECALL_HINT/)
  assert.match(coreSrc, /if \(feedbackEnabled !== false\) p \+= '\\n\\n' \+ LESSON_RECALL_HINT/)
  // 客户端：开关读取 + 设置区 checkbox + 候选卡片「沉淀」按钮 + 关闭即整块不渲染
  assert.match(cli, /state\.feedbackEnabled = cfgKnobOf\(d, 'feedbackEnabled'\)/)
  assert.match(cli, /setCfg\('feedbackEnabled', e\.target\.checked\)/) // 乐观路径（task-muw5uudk）
  assert.match(cli, /'lesson-candidate': \{ color: C\.brand, label: '候选教训', icon: 'book-open' \}/)
  assert.match(cli, /rpc\('push-lesson', \{ taskId: props\.taskId, text: String\(m\.text \|\| ''\) \}\)/)
  assert.match(cli, /if \(!state\.feedbackEnabled\) msgs = msgs\.filter\(function \(m\) \{ return m && m\.kind !== 'lesson-candidate' \}\)/)
  // 零耦合红线：不出现任何笔记插件的模块导入/服务获取/API 调用
  // （注释里的历史提及与 prompt 文案里「举例可用工具名」不算耦合）
  assert.doesNotMatch(host, /from 'dsh-notes|require\('dsh-notes|ctx\.get\('notes'\)|uiWorkspace\.openNote|note_manage\(|note_search\(/)
  assert.doesNotMatch(coreSrc, /from 'dsh-notes|ctx\.get\('notes'\)|uiWorkspace\.openNote|note_manage\(|note_search\(/)
  assert.doesNotMatch(cli, /from 'dsh-notes|ctx\.get\('notes'\)|uiWorkspace\.openNote|note_manage\(|note_search\(/)
})

// ===== 架构自省 L1·UI：仪表盘「架构健康」提示区接线（源码级断言；纯函数信号本身见 health.test.mjs）=====
test('架构健康接线：get-tasks 返回 healthHints + 仪表盘 HealthHints 区缺省兼容渲染', () => {
  const host = hostSrc()
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(host, /d\.healthHints = __rh\.hints\.concat\(computeHealthHints\(d\.tasks, cfg\(d\)\.artifacts\)\)/) // host 每次请求现算返回（零存储）；运行时 hint（task-muxhrkbg）拼在静态信号前面；板级 artifacts 声明入噪声过滤（task-mw00g0sl）
  assert.match(cli, /function HealthHints\(\)/)                          // 仪表盘提示区组件
  assert.match(cli, /React\.createElement\(HealthHints\)/)               // 挂进 Dashboard（统计卡行下方、Token 消耗区上方）
  assert.match(cli, /Array\.isArray\(d\.healthHints\)/)                  // 缺省兼容：老 host 无字段/非数组 → 按空处理
  assert.match(cli, /if \(!hints\.length\) return null/)                 // 空数组 → 整块不渲染（零残留）
  assert.match(cli, /'架构健康'/)                                        // 区标题
  assert.match(cli, /warn \? C\.warn : infoColor/)                       // warn=琥珀 / info=蓝灰 两级配色
  assert.match(cli, /dsw-alias-state-business-primary/)                  // info 蓝灰用 DSH 现有 business 信息色（色板无独立 info 档）
})

// ===== 史诗父卡语义层：父卡自动流转 + childStats 聚合 =====
test('parentKickOnDispatch: 子任务派发时 pending 父卡 → in-progress（记 ah），返回父卡', () => {
  const p = mkTask({ id: 'epic', status: 'pending' })
  const c = mkTask({ id: 'c1', parentId: 'epic' })
  const d = mkBoard([p, c])
  const r = core.parentKickOnDispatch(d, c)
  assert.equal(r, p)
  assert.equal(p.status, 'in-progress')
  const h = p.history[p.history.length - 1]
  assert.equal(h.from, 'pending'); assert.equal(h.to, 'in-progress')
  assert.match(h.note, /首个子任务派发，史诗进入推进态/)
})

test('parentKickOnDispatch: 已在 in-progress 不重放 / verifying 不动', () => {
  const p = mkTask({ id: 'epic', status: 'in-progress' })
  const c1 = mkTask({ id: 'c1', parentId: 'epic' }); const c2 = mkTask({ id: 'c2', parentId: 'epic' })
  const d = mkBoard([p, c1, c2])
  assert.equal(core.parentKickOnDispatch(d, c1), null) // 已推进态 → 不重放
  assert.equal(p.history.length, 0)
  assert.equal(p.status, 'in-progress')
  // verifying 父卡（全子任务 resolved 后的验收态）同样不动
  const pv = mkTask({ id: 'epic2', status: 'verifying' })
  const cv = mkTask({ id: 'c3', parentId: 'epic2' })
  const d2 = mkBoard([pv, cv])
  assert.equal(core.parentKickOnDispatch(d2, cv), null)
  assert.equal(pv.status, 'verifying'); assert.equal(pv.history.length, 0)
})

test('parentKickOnDispatch: draft 父卡不动（草稿是刻意的人工态）', () => {
  const p = mkTask({ id: 'epic', status: 'draft' })
  const c = mkTask({ id: 'c1', parentId: 'epic' })
  const d = mkBoard([p, c])
  assert.equal(core.parentKickOnDispatch(d, c), null)
  assert.equal(p.status, 'draft'); assert.equal(p.history.length, 0)
})

test('parentKickOnDispatch: 无 parentId / 父卡不存在 → null，无副作用', () => {
  const solo = mkTask({ id: 'solo' }); const d = mkBoard([solo])
  assert.equal(core.parentKickOnDispatch(d, solo), null)
  const orphan = mkTask({ id: 'c1', parentId: 'ghost' }); const d2 = mkBoard([orphan])
  assert.equal(core.parentKickOnDispatch(d2, orphan), null)
})

test('aggregateChildStats: 空板 / 无父子关系 → 空对象（不出键）', () => {
  assert.deepEqual(core.aggregateChildStats([]), {})
  assert.deepEqual(core.aggregateChildStats(null), {})
  assert.deepEqual(core.aggregateChildStats(undefined), {})
  const d = [mkTask({ id: 'a' }), mkTask({ id: 'b', status: 'in-progress' })]
  assert.deepEqual(core.aggregateChildStats(d), {})
})

test('aggregateChildStats: 聚合口径 total/settled/active/activeTitle', () => {
  const kids = [
    mkTask({ id: 'c1', parentId: 'epic', status: 'resolved' }),
    mkTask({ id: 'c2', parentId: 'epic', status: 'in-progress', title: '进行中甲' }),
    mkTask({ id: 'c3', parentId: 'epic', status: 'pending' }),
    mkTask({ id: 'c4', parentId: 'epic', status: 'in-progress', title: '进行中乙' }),
    mkTask({ id: 'c5', parentId: 'epic', status: 'verifying' }),
    mkTask({ id: 'c6', parentId: 'epic', status: 'blocked' }),
  ]
  const s = core.aggregateChildStats(kids).epic
  assert.equal(s.total, 6)      // 子任务全计（含归档，本例无归档）
  assert.equal(s.settled, 1)    // 仅 resolved（verifying 不算了结）
  assert.equal(s.resolved, 1)   // 兼容别名同值
  assert.equal(s.active, 2)     // in-progress 数
  assert.equal(s.activeTitle, '进行中甲') // 第一个 in-progress 子任务标题（看板顺序）
})

// 反馈 task-muupgfot（史诗进度归档消失）：归档子任务必须计入 total + settled，否则归档一张子卡
// 会让进度分母缩水（0/10 → 0/9）、分子永不前进，且全归档父卡整个从卡片上消失。
test('aggregateChildStats: 归档子任务计入 total+settled（10 卡归 2 → 2/10，不再退化 0/8）', () => {
  const ten = []
  for (let i = 1; i <= 10; i++) ten.push(mkTask({ id: 'k' + i, parentId: 'epic', status: i <= 2 ? 'archived' : 'pending' }))
  const s10 = core.aggregateChildStats(ten).epic
  assert.equal(s10.total, 10)   // 归档不减分母（旧口径被 continue 跳过 → 8）
  assert.equal(s10.settled, 2)  // 归档计入分子（旧口径 → 0）
  assert.equal(s10.resolved, 2) // 兼容别名与 settled 同值（老前端/老断言按 resolved 读仍成立）
  assert.equal(s10.active, 0)

  // 全归档父卡仍出键（史诗收尾后卡片徽章不凭空消失，留档可查）
  const allArch = [mkTask({ id: 'z1', parentId: 'e2', status: 'archived' }), mkTask({ id: 'z2', parentId: 'e2', status: 'archived' })]
  assert.deepEqual(core.aggregateChildStats(allArch).e2, { total: 2, settled: 2, resolved: 2, active: 0, activeTitle: '' })

  // 多父卡各自成键 + 混合状态（cancelled 也属了结集：人已显式放弃该子任务范围）
  const tasks = [
    mkTask({ id: 'a1', parentId: 'p1', status: 'resolved' }),
    mkTask({ id: 'a2', parentId: 'p1', status: 'archived' }),
    mkTask({ id: 'a3', parentId: 'p1', status: 'in-progress', title: 'p1活跃' }),
    mkTask({ id: 'b1', parentId: 'p2', status: 'archived' }),
    mkTask({ id: 'b2', parentId: 'p2', status: 'cancelled' }),
    mkTask({ id: 'd1', parentId: 'p3', status: 'pending' }),
    mkTask({ id: 'd2', parentId: 'p3', status: 'resolved' }),
  ]
  const stats = core.aggregateChildStats(tasks)
  assert.deepEqual(Object.keys(stats).sort(), ['p1', 'p2', 'p3']) // 全归档的父卡也出键（不再「键自然消失」）
  assert.deepEqual(stats.p1, { total: 3, settled: 2, resolved: 2, active: 1, activeTitle: 'p1活跃' })
  assert.deepEqual(stats.p2, { total: 2, settled: 2, resolved: 2, active: 0, activeTitle: '' })
  assert.deepEqual(stats.p3, { total: 2, settled: 1, resolved: 1, active: 0, activeTitle: '' })
})

test('aggregateChildStats: in-progress/verifying/pending 未了结不计 settled；archived 永不算 active', () => {
  const kids = [
    mkTask({ id: 'c1', parentId: 'epic', status: 'in-progress', title: '甲' }),
    mkTask({ id: 'c2', parentId: 'epic', status: 'verifying' }),
    mkTask({ id: 'c3', parentId: 'epic', status: 'blocked' }),
    mkTask({ id: 'c4', parentId: 'epic', status: 'pending' }),
    mkTask({ id: 'c5', parentId: 'epic', status: 'draft' }),
    mkTask({ id: 'c6', parentId: 'epic', status: 'archived' }),
  ]
  const s = core.aggregateChildStats(kids).epic
  assert.equal(s.total, 6)
  assert.equal(s.settled, 1)   // 只有归档那张算了结；进行中/验证中/阻塞/待办/草稿都不算
  assert.equal(s.active, 1)    // 归档不冒充在跑
  assert.equal(s.activeTitle, '甲')
})

test('aggregateChildStats: 归档口径注释写明僵尸卡近似 + 旧「归档跳过」已消灭（源码级断言）', () => {
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  // 近似口径必须写在注释里：v1.7.1 起 archive-task 放行「无活跃 run 的 in-progress 僵尸卡」，
  // 故 archived 不再严格等于「曾经完成」——但归档仍是人的显式了结，进度上计入是对的
  assert.match(coreSrc, /archive-task 放行「无活跃 run 的 in-progress 僵尸卡」/)
  assert.match(coreSrc, /进度只增不减/)
  // 分子口径单一出处（resolved | cancelled | archived）
  assert.match(coreSrc, /if \(t\.status === 'resolved' \|\| t\.status === 'cancelled' \|\| t\.status === 'archived'\) \{ s\.settled\+\+; s\.resolved\+\+ \}/)
  // 防回归：聚合循环里不得再按 archived 跳过
  assert.doesNotMatch(coreSrc, /aggregateChildStats[\s\S]{0,600}?status === 'archived'\) continue/)
  assert.match(coreSrc, /if \(!t \|\| !isb\(t\)\) continue/)
  // 与父卡自动收口口径（isChildSettled）现已同口径：archived 计入终态集，注释里写明（反馈 n-muw706h1uymy）
  assert.match(coreSrc, /与 isChildSettled（父卡自动收口口径）现已同口径/)
  // 僵尸放行本身的门禁注释仍在 rpc.mjs（口径来源不悬空）
  const rpcSrc = readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8')
  assert.match(rpcSrc, /in-progress 且无活跃 run\s+→ 放行（parentKick 僵尸态出清/)
})

test('FamilySection: 子任务清单含归档（灰化 + 「已归档」徽章 + 沉底，不排 archived）（源码级断言）', () => {
  const src = readFileSync(new URL('../lib/client/task-detail.js', import.meta.url), 'utf8')
  // 清单按 parentId 现算，**不再**附加 status !== 'archived' 过滤（反馈 task-muupgfot：归档后详情里子任务消失）
  assert.match(src, /var kids = state\.tasks\.filter\(function \(x\) \{ return x\.parentId === task\.id \}\)/)
  assert.doesNotMatch(src, /x\.parentId === task\.id && x\.status !== 'archived'/)
  // 沉底排序：已归档排后（稳定排序，未归档保持既有顺序）
  assert.match(src, /\.sort\(function \(a, b\) \{ return \(a\.status === 'archived' \? 1 : 0\) - \(b\.status === 'archived' \? 1 : 0\) \}\)/)
  // 行尾「已归档」徽章 + 灰化（降透明度 + 次要文字色），点击行为不变（仍可进详情看留档）
  assert.match(src, /'已归档'/)
  assert.match(src, /opacity: arch \? 0\.55 : 1/)
  assert.match(src, /color: arch \? C\.text2 : C\.brand/)
  assert.match(src, /onClick: function \(\) \{ jump\(x\.id\) \}/)
  // 标题行分子口径与卡片 📦 徽章同源（settled，含归档），不再用只数 resolved 的旧分子
  assert.match(src, /var settledN = kids\.filter\(function \(x\) \{ return x\.status === 'resolved' \|\| x\.status === 'cancelled' \|\| x\.status === 'archived' \}\)\.length/)
  assert.match(src, /'📦 子任务 · ' \+ settledN \+ '\/' \+ kids\.length \+ ' 已了结'/)
  // 卡片徽章/进度条读 settled（老宿主无该字段时回退 resolved，缺省兼容）
  const card = readFileSync(new URL('../lib/client/board-list.js', import.meta.url), 'utf8')
  assert.match(card, /var csDone = cs \? \(typeof cs\.settled === 'number' \? cs\.settled : cs\.resolved\) : 0/)
  assert.match(card, /'📦 史诗 · ' \+ csDone \+ '\/' \+ cs\.total/)
  assert.match(card, /Math\.round\(\(csDone \/ cs\.total\) \* 100\)/)
  assert.doesNotMatch(card, /cs\.resolved \+ '\/' \+ cs\.total/) // 旧读法已全部换成 csDone
  // 组装产物里也要有（require build-client 先跑；npm pretest 已保证）
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(built, /'已归档'/)
  assert.match(built, /csDone/)
})

test('详情「运行」区：渲染活跃 run 子会话 id（childId）+ 标注「对应子代理列表同名条目」（源码级断言）', () => {
  const src = readFileSync(new URL('../lib/client/task-detail.js', import.meta.url), 'utf8')
  // 运行区门禁：仅 in-progress + claimedBy（有活跃 run）才渲染，claimedBy 即该 run 的子会话 id（childId）
  assert.match(src, /task\.status === 'in-progress' && task\.claimedBy \?/)
  assert.match(src, /'子会话 id: ' \+ task\.claimedBy/)
  assert.match(src, /对应子代理列表同名条目/)
  // 组装产物里也要有（npm pretest 已保证 build-client 先跑）
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(built, /'子会话 id: ' \+ task\.claimedBy/)
  assert.match(built, /对应子代理列表同名条目/)
})

test('README 双份：运行区子会话 id 归属标注 + git 纪律红线各补一句且逐字一致', () => {
  const r1 = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8')
  const r2 = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  assert.equal(r1, r2, 'README 双份必须逐字一致（npm run sync-readme）')
  assert.ok(r1.indexOf('对应子代理列表同名条目') >= 0, 'README 缺运行区子会话 id 归属标注说明')
  assert.ok(r1.indexOf('git 纪律红线') >= 0, 'README 缺 git 纪律红线说明')
  assert.ok(r1.indexOf('git add -A') >= 0, 'README 缺精确路径 add 条款说明')
})

// ===== 归档 tab 数据源口径（反馈 n-muyg3e0m9z7i）：归档 tab 空 vs 仪表盘 68 根修 =====
// 旧 ArchiveView 数据源走独立 state.archived/fetchArchived：异步填库却未接入 TopPanel 的 notify 更新项，
// 归档 tab 打开后停在「暂无归档任务」空态；仪表盘「已归档」计数来自 state.tasks（get-tasks 全量含归档）。
// 修法：ArchiveView 直接读 state.tasks.filter(status==='archived')，与仪表盘同源全量 + 归档时间倒序 + 顶部注条数。
test('ArchiveView: 归档数据源读 state.tasks 全量（对齐仪表盘「已归档」），不依赖 state.archived/fetchArchived（源码级断言）', () => {
  const src = readFileSync(new URL('../lib/client/board-list.js', import.meta.url), 'utf8')
  // 数据源必须与仪表盘同源：state.tasks.filter(status==='archived' || status==='cancelled')（get-tasks 全量含归档；取消通道卡2：cancelled 归入本 tab 可见可恢复）
  assert.match(src, /var archived = state\.tasks\.filter\(function \(t\) \{ return t\.status === 'archived' \|\| t\.status === 'cancelled' \}\)/)
  // 反向断言：不得再读独立 state.archived.filter（异步填库不触发重渲染 → tab 恒空）
  assert.doesNotMatch(src, /state\.archived\.filter/)
  // 不得再挂「空则 fetchArchived」的 useEffect（独立数据源已移除）
  assert.doesNotMatch(src, /useEffect\(function \(\) \{ if \(!state\.archived\.length\) fetchArchived\(\) \}/)
  // 不得有任何 7 日窗口 cutoff（老归档 >7 天被整批滤掉是原根因候选形态之一）
  assert.doesNotMatch(src, /cutoff/)
  assert.doesNotMatch(src, /7 \* 24 \* 60|7 \* 86400000|604800000/)
  // 顶部注明条数：共 N 条；含已取消时补「（含已取消 X 条）」括号段，取消为 0 时省略（task-mv1pqy27 文案口径修正）
  assert.match(src, /var cancelledCount = archived\.filter\(function \(t\) \{ return t\.status === 'cancelled' \}\)\.length/)
  assert.match(src, /'共 ' \+ archived\.length \+ ' 条' \+ \(cancelledCount > 0 \? '（含已取消 ' \+ cancelledCount \+ ' 条）' : ''\)/)
  // 归档/取消时间倒序：archivedAt 优先，回退 cancelledAt/resolvedAt/createdAt
  assert.match(src, /function archTs\(t\) \{ return t\.archivedAt \|\| t\.cancelledAt \|\| t\.resolvedAt \|\| t\.createdAt \|\| '' \}/)
  // 取消卡可见标记：行内「已取消」chip + 时间戳回退 cancelledAt
  assert.match(src, /t\.status === 'cancelled' \? React\.createElement\('span', \{ title: '已取消（可恢复待办）'/)
  assert.match(src, /\(t\.archivedAt \|\| t\.cancelledAt\) \? ago\(t\.archivedAt \|\| t\.cancelledAt\)/)
  // 组装产物同步（pretest 已跑 build-client）
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(built, /var archived = state\.tasks\.filter\(function \(t\) \{ return t\.status === 'archived' \|\| t\.status === 'cancelled' \}\)/)
  assert.match(built, /'共 ' \+ archived\.length \+ ' 条' \+ \(cancelledCount > 0 \? '（含已取消 ' \+ cancelledCount \+ ' 条）' : ''\)/)
})

// ===== 史诗 hooks=agent run（task-muuw4ov7）：host 生命周期接线（pre 闸门 / post 收口 / 薄框架 prompt / 主窗口限定写入）=====
// 设计定稿：hook 点 = 一次**真实 agent 运行**（不是声明式命令）；点位可选（epic 未声明 hooks 则全链路零变化）；
// 薄框架 + agent 自行决策 + 歧义上报兜底；commit/push 不入任何默认形态；hooks 只许主窗口设置。
const HOOK_TASK = (over) => mkTask(Object.assign({ id: 'epic', title: '史诗甲', status: 'in-progress', hooks: { pre: { enabled: true, prompt: '准备环境', state: 'idle', runId: null } } }, over || {}))

test('normalizeHooks: 浅校验形状（enabled 缺省 true / prompt 必填 / state 枚举 / 未知键忽略 / null 清除）', () => {
  const ok = core.normalizeHooks({ pre: { prompt: '准备' } })
  assert.deepEqual(ok.hooks.pre, { enabled: true, prompt: '准备', state: 'idle', runId: null }) // enabled 缺省 true
  assert.equal(core.normalizeHooks({ pre: { prompt: 'p', enabled: false } }).hooks.pre.enabled, false)
  assert.equal(core.normalizeHooks(null).hooks, null)                       // null = 清除
  assert.equal(core.normalizeHooks({}).hooks.pre, undefined)                 // 空对象 = 什么都不声明
  assert.deepEqual(core.normalizeHooks({ pre: null }).hooks, { pre: null })  // 显式 null 原样穿出（撤点位的意图不能在归一化阶段被吃掉）
  // prompt 必填（薄框架契约本体由主窗口写，空 prompt 等于没契约 → 宁早报错）
  assert.match(core.normalizeHooks({ pre: { prompt: '   ' } }).error, /prompt 不能为空/)
  assert.match(core.normalizeHooks({ pre: { prompt: 123 } }).error, /prompt 必须是字符串/)
  // 形状与枚举
  assert.match(core.normalizeHooks('x').error, /必须是对象/)
  assert.match(core.normalizeHooks({ pre: 'x' }).error, /hooks\.pre 必须是对象/)
  assert.equal(core.normalizeHooks({ pre: { prompt: 'p', state: 'running' } }).hooks.pre.state, 'running') // 合法枚举放行
  assert.ok(core.normalizeHooks({ pre: { prompt: 'p', state: 'bogus' } }).error, 'state 必须是 ') // 非法枚举拒绝
  assert.match(String(core.normalizeHooks({ pre: { prompt: 'p', state: 'bogus' } }).error), /state 必须是/)
  assert.equal(core.normalizeHooks({ pre: { prompt: 'p', state: 'done', runId: 'r1' } }).hooks.pre.state, 'done') // 重启后人工恢复现场
  // 未知键忽略（前向兼容：老 host 存下的字段不炸）
  assert.deepEqual(Object.keys(core.normalizeHooks({ pre: { prompt: 'p', 未知: 1 } }).hooks.pre).sort(), ['enabled', 'prompt', 'runId', 'state'])
  // 超长 prompt 截断到 4000
  assert.equal(core.normalizeHooks({ pre: { prompt: 'x'.repeat(5000) } }).hooks.pre.prompt.length, 4000)
})

test('mergeHooks: 浅合并（未提交点位保留 / { pre: null } 只撤 pre / null 全清）', () => {
  const prev = { pre: { enabled: true, prompt: 'A', state: 'done', runId: null }, post: { enabled: true, prompt: 'B', state: 'idle', runId: null } }
  const onlyPre = core.mergeHooks(prev, core.normalizeHooks({ pre: { prompt: 'A2' } }).hooks)
  assert.equal(onlyPre.post.prompt, 'B')   // 未提交的点位保留原值（task_update 只想改 prompt 时不必重复整条）
  assert.equal(onlyPre.pre.prompt, 'A2')
  assert.equal(onlyPre.pre.state, 'idle')  // 重新提交 pre = 重置该点位状态机（人改了契约就当重跑）
  const dropPre = core.mergeHooks(prev, { pre: null }) // { pre: null } 撤点位
  assert.equal(dropPre.pre, undefined); assert.equal(dropPre.post.prompt, 'B')
  assert.deepEqual(core.mergeHooks(prev, null), prev)  // 语义同「不提交」
})

test('preHookGate: 未声明/未启用/done 放行；idle/running/failed 拦下（串行闸门）', () => {
  assert.deepEqual(core.preHookGate(null), { pass: true, reason: 'none' })                       // 老 epic 无 hooks → 放行
  assert.deepEqual(core.preHookGate(mkTask({})), { pass: true, reason: 'none' })
  assert.equal(core.preHookGate(mkTask({ hooks: { pre: { enabled: false, state: 'idle' } } })).pass, true) // 未启用 → 放行
  assert.deepEqual(core.preHookGate(HOOK_TASK({ hooks: { pre: { enabled: true, state: 'done' } } })), { pass: true, reason: 'done' })
  assert.deepEqual(core.preHookGate(HOOK_TASK()), { pass: false, reason: 'idle' })                // 待跑 → 本轮不派子任务
  assert.deepEqual(core.preHookGate(HOOK_TASK({ hooks: { pre: { enabled: true, state: 'running' } } })), { pass: false, reason: 'running' })
  assert.deepEqual(core.preHookGate(HOOK_TASK({ hooks: { pre: { enabled: true, state: 'failed' } } })), { pass: false, reason: 'failed' })
  assert.equal(core.hookOn(HOOK_TASK(), 'pre'), true)
  assert.equal(core.hookOn(HOOK_TASK(), 'post'), false)  // 只声明了 pre
})

test('pickDispatch: pre 闸门未 done → 该 epic 的子任务一张都不派；done 后放行（核心回归）', () => {
  const epi = HOOK_TASK() // pre=idle
  const c1 = mkTask({ id: 'c1', parentId: 'epic', status: 'pending' })
  const c2 = mkTask({ id: 'c2', parentId: 'epic', status: 'pending' })
  const other = mkTask({ id: 'solo', status: 'pending' }) // 无关卡片不受影响
  const d = mkBoard([epi, c1, c2, other])
  assert.deepEqual(core.pickDispatch(d, 5, 0, null).pendings.map(t => t.id), ['solo'])
  // idle → running（hook run 在跑）：仍然一张都不派
  epi.hooks.pre.state = 'running'
  assert.deepEqual(core.pickDispatch(d, 5, 0, null).pendings.map(t => t.id), ['solo'])
  // failed（已 blocked 待人裁决）：绝不自动放行
  epi.hooks.pre.state = 'failed'
  assert.deepEqual(core.pickDispatch(d, 5, 0, null).pendings.map(t => t.id), ['solo'])
  // done（前置准备完成）：下轮起子任务正常派发
  epi.hooks.pre.state = 'done'
  assert.deepEqual(core.pickDispatch(d, 5, 0, null).pendings.map(t => t.id).sort(), ['c1', 'c2', 'solo'])
})

test('pickDispatch: 老 epic（无 hooks）+ 只在 post 声明 → 与既有行为零变化', () => {
  const epi = mkTask({ id: 'epic', status: 'in-progress' })   // 无 hooks
  const c = mkTask({ id: 'c1', parentId: 'epic', status: 'pending' })
  assert.deepEqual(core.pickDispatch(mkBoard([epi, c]), 5, 0, null).pendings.map(t => t.id), ['c1'])
  const epi2 = mkTask({ id: 'e2', status: 'in-progress', hooks: { post: { enabled: true, prompt: '收口', state: 'idle' } } })
  const c2 = mkTask({ id: 'c2', parentId: 'e2', status: 'pending' })
  assert.deepEqual(core.pickDispatch(mkBoard([epi2, c2]), 5, 0, null).pendings.map(t => t.id), ['c2']) // post 不拦前置派发
})

test('maybeAutoCloseParent 接线③：post 未收口 → 不转 verifying，只置 running + 待跑标记', () => {
  const epi = mkTask({ id: 'epic', status: 'in-progress', hooks: { post: { enabled: true, prompt: '收口', state: 'idle' } } })
  const c = mkTask({ id: 'c1', parentId: 'epic', status: 'resolved' })
  const d = mkBoard([epi, c])
  const p = core.maybeAutoCloseParent(d, c)
  assert.equal(p, epi)
  assert.equal(epi.status, 'in-progress')          // 关键：延迟 verifying（不再直接收口）
  assert.equal(epi.hooks.post.pending, true)       // 等 poolCycle 见标记 spawn hook-post
  assert.equal(epi.hooks.post.state, 'running')
  assert.equal(epi.resolution, undefined)          // 未收口就绝不算已收口（旧实现此处会被写成 'all subtasks resolved'）
  assert.match(epi.history[epi.history.length - 1].note, /post hook 收口未完成，延迟 verifying/)
  // 幂等：已在 post 收口途中重复调用仍不转 verifying
  assert.equal(core.maybeAutoCloseParent(d, c), epi)
  assert.equal(epi.status, 'in-progress')
})

test('maybeAutoCloseParent 接线③：post 已 done → 正常转 verifying；failed → 回归安静态', () => {
  const mk = (state, pending) => {
    const e = mkTask({ id: 'epic', status: 'in-progress', hooks: { post: { enabled: true, prompt: '收口', state: state, pending: pending } } })
    const c = mkTask({ id: 'c1', parentId: 'epic', status: 'resolved' })
    return { e, d: mkBoard([e, c]), c }
  }
  const a = mk('done', undefined)
  assert.equal(core.maybeAutoCloseParent(a.d, a.c), a.e)
  assert.equal(a.e.status, 'verifying')            // 收口完成 → 交人验收
  assert.equal(a.e.resolution, 'all subtasks resolved')
  const b = mk('failed', undefined)
  assert.equal(core.maybeAutoCloseParent(b.d, b.c), null)  // 收口失败已 blocked 待人裁决，绝不自动收口
  assert.equal(b.e.status, 'in-progress')
})

test('maybeAutoCloseParent: 老 epic（无 hooks）全链路零变化（防回归）', () => {
  const e = mkTask({ id: 'epic', status: 'in-progress' })
  const c = mkTask({ id: 'c1', parentId: 'epic', status: 'resolved' })
  const d = mkBoard([e, c])
  assert.equal(core.maybeAutoCloseParent(d, c), e)
  assert.equal(e.status, 'verifying')              // 未声明 post → 维持现状直接收口
  assert.equal(e.hooks, undefined)
})

test('applyHookSettle 接线②：pre 完成 → done（串行闸门打开）', () => {
  const epi = HOOK_TASK({ hooks: { pre: { enabled: true, prompt: '准备', state: 'running', runId: 'run-p', pending: false } } })
  const d = mkBoard([epi])
  const r = core.applyHookSettle(d, 'epic', 'pre', true, '准备完成', 'run-p', '')
  assert.equal(r.preDone, true)
  assert.equal(epi.hooks.pre.state, 'done')
  assert.equal(epi.hooks.pre.runId, null)          // run 归零（结束即失效）
  assert.equal(epi.status, 'in-progress')          // pre 不影响 epic 自身状态
  assert.match(epi.history[epi.history.length - 1].note, /hooks\.pre: running → done/)
  assert.equal(core.applyHookSettle(d, 'epic', 'pre', true, 'x', 'run-p', '').already, true) // 幂等
})

test('applyHookSettle 接线②：pre 失败 → state=failed + epic blocked + 歧义上报（不自动重试）', () => {
  const epi = HOOK_TASK({ hooks: { pre: { enabled: true, prompt: '准备', state: 'running', runId: 'run-p' } } })
  const d = mkBoard([epi])
  const r = core.applyHookSettle(d, 'epic', 'pre', false, '', 'run-p', '模型不可用')
  assert.equal(r.blocked, true)
  assert.equal(epi.hooks.pre.state, 'failed')
  assert.equal(epi.status, 'blocked')
  assert.match(epi.escalation.question, /hooks\.pre（前置准备）失败：模型不可用/)
  assert.match(epi.escalation.question, /重试.*跳过.*放弃/s)
  assert.match(epi.lastError, /hooks\.pre run 失败/)
  assert.equal(epi.messages[epi.messages.length - 1].kind, 'escalation')
  // 已 blocked 后子任务仍被闸门拦住（failed 不放行）
  const c = mkTask({ id: 'c1', parentId: 'epic', status: 'pending' })
  d.tasks.push(c)
  assert.equal(core.pickDispatch(d, 5, 0, null).pendings.length, 0)
  // 幂等：已被裁决前重复结算不覆盖 escalation
  const esc0 = epi.escalation
  assert.equal(core.applyHookSettle(d, 'epic', 'pre', false, '', 'run-p', 'again').already, true)
  assert.equal(epi.escalation, esc0)
})

test('applyHookSettle 接线②：post 完成 → post=done + epic 转 verifying（收口完成）', () => {
  const epi = HOOK_TASK({ status: 'in-progress', hooks: { post: { enabled: true, prompt: '收口', state: 'running', runId: 'run-q', pending: false } } })
  const d = mkBoard([epi])
  const r = core.applyHookSettle(d, 'epic', 'post', true, '已总结', 'run-q', '')
  assert.equal(r.closed, true)
  assert.equal(epi.hooks.post.state, 'done')
  assert.equal(epi.status, 'verifying')            // 收口完成才交人验收
  assert.equal(epi.resolution, 'hooks.post settled')
  assert.match(epi.history[epi.history.length - 1].note, /post hook 收口完成/)
})

test('applyHookSettle 接线②：post 失败 → failed + blocked + 歧义；点位被删则只收口', () => {
  const epi = HOOK_TASK({ hooks: { post: { enabled: true, prompt: '收口', state: 'running', runId: 'run-q' } } })
  const d = mkBoard([epi])
  assert.equal(core.applyHookSettle(d, 'epic', 'post', false, '', 'run-q', '超时').blocked, true)
  assert.equal(epi.hooks.post.state, 'failed'); assert.equal(epi.status, 'blocked')
  assert.match(epi.escalation.question, /hooks\.post（收口）失败：超时/)
  // hooks 被人删除 → 只收口（already），不凭空造状态
  const epi2 = mkTask({ id: 'e2', status: 'in-progress' })
  assert.equal(core.applyHookSettle(mkBoard([epi2]), 'e2', 'post', true, '', 'r', '').already, true)
  assert.equal(epi2.status, 'in-progress')
  // epic 不存在 → null（调用方静默跳过）
  assert.equal(core.applyHookSettle(mkBoard([]), 'ghost', 'pre', true, '', 'r', ''), null)
})

// ===== task-mx6k9iua Step2：hook 结论持久化（反馈 n-mx6ey0wmh1y1 的「hook 白跑一趟无从考证」）=====
test('applyHookSettle 结论持久化（task-mx6k9iua）：成败都留点位 output/endedAt；成功落 messages（kind hook）；失败随 escalation 全文进卡', () => {
  // 成功 pre：点位留 output/endedAt + 卡面一条 hook 结论消息；epic 自身状态不动（不制造误导性完成态）
  const epi = HOOK_TASK({ hooks: { pre: { enabled: true, prompt: '准备', state: 'running', runId: 'run-p' } } })
  const d = mkBoard([epi])
  const r = core.applyHookSettle(d, 'epic', 'pre', true, '前置核验完成：C4 条件满足', 'run-p', '')
  assert.equal(r.preDone, true)
  assert.equal(epi.hooks.pre.state, 'done')
  assert.equal(epi.hooks.pre.output, '前置核验完成：C4 条件满足')
  assert.ok(epi.hooks.pre.endedAt)
  const hm = epi.messages.filter(m => m.kind === 'hook')
  assert.equal(hm.length, 1)
  assert.match(hm[0].text, /✅ hooks\.pre（前置准备）完成（run run-p）/)
  assert.match(hm[0].text, /前置核验完成：C4 条件满足/)
  assert.equal(epi.status, 'in-progress') // pre 成功只开串行闸门，不推进 epic 状态
  // 幂等：点位已 done 后重复结算早退（already），不再追加结论消息/不覆盖持久化
  assert.equal(core.applyHookSettle(d, 'epic', 'pre', true, 'x', 'run-p', '').already, true)
  assert.equal(epi.messages.filter(m => m.kind === 'hook').length, 1)
  assert.equal(epi.hooks.pre.output, '前置核验完成：C4 条件满足')
  // 超长输出截断到 1200（与 escalation 口径同界）：点位 output 被同界截断，不撑爆卡面
  const epi2 = HOOK_TASK({ id: 'epic2', hooks: { pre: { enabled: true, prompt: '准备', state: 'running', runId: 'run-x' } } })
  core.applyHookSettle(mkBoard([epi2]), 'epic2', 'pre', true, 'Z'.repeat(5000), 'run-x', '')
  assert.equal(epi2.hooks.pre.output, 'Z'.repeat(1200))
  // 失败：点位同样留 output/endedAt；输出随 escalation.question 全文进卡（不重复记第二条 hook 消息）
  const epi3 = HOOK_TASK({ id: 'epic3', hooks: { pre: { enabled: true, prompt: '准备', state: 'running', runId: 'run-f' } } })
  core.applyHookSettle(mkBoard([epi3]), 'epic3', 'pre', false, '拒绝：C4 条件不满足', 'run-f', 'hook agent 上报')
  assert.equal(epi3.hooks.pre.state, 'failed')
  assert.equal(epi3.hooks.pre.output, '拒绝：C4 条件不满足')
  assert.ok(epi3.hooks.pre.endedAt)
  assert.equal(epi3.messages.filter(m => m.kind === 'hook').length, 0, '失败结论走 escalation 消息，不重复记 hook 消息')
  assert.match(epi3.messages[epi3.messages.length - 1].text, /拒绝：C4 条件不满足/)
})

test('buildHookPrompt: 薄框架模板（契约 + epic 上下文 + 子任务清单 + 歧义兜底）', () => {
  const epi = mkTask({
    id: 'epic', title: '史诗甲', description: '把 X 做完',
    hooks: { pre: { enabled: true, prompt: '先把依赖装好', state: 'idle' } },
  })
  epi.context = { instructions: '别碰 client' }
  const kids = [mkTask({ id: 'c1', title: '子一', status: 'pending', pipeline: 'full' }), mkTask({ id: 'c2', title: '子二', status: 'resolved' })]
  const p = core.buildHookPrompt(epi, 'pre', kids)
  assert.match(p, /hooks=pre run/)                       // 角色标识
  assert.match(p, /pre（前置准备闸门）/)
  assert.match(p, /epic · 史诗甲/)
  assert.match(p, /把 X 做完/)                            // epic 描述注入
  assert.match(p, /别碰 client/)                          // epic 指引注入
  assert.match(p, /先把依赖装好/)                          // 主窗口写的运行契约
  assert.match(p, /- \[pending\] c1 · 子一（管线 full）/)  // 子任务标题/状态清单
  assert.match(p, /- \[resolved\] c2 · 子二/)
  assert.match(p, /让这批子任务具备开跑条件/)               // 薄框架：只定边界，不排具体动作
  assert.match(p, /由你根据上下文判断/)
  assert.match(p, /board_report（kind=escalate, taskId=epic/) // 歧义兜底通道
  assert.match(p, /不要猜测、不要硬闯/)
  assert.match(p, /红灯纪律：禁止提交（git commit）或推送（git push）——提交一律由主窗口在验收通过后承接，无一例外/) // 红线③收紧无例外（task-mvoocc68）
  assert.doesNotMatch(p, /除非/)                            // 旧逃生口已焊死（task-mvomad6c 实证）
  assert.match(p, /完成即代表 pre 闸门放行/)
  // post 契约：收口语义 + 明确「自行决策并自负其责」+ 提交不在其中，且不含 pre 的放行文案
  const q = core.buildHookPrompt(epi, 'post', kids)
  assert.match(q, /hooks=post run/)
  assert.match(q, /post（收口闸门）/)
  assert.match(q, /把这批已完成的工作收口/)
  assert.match(q, /自行决策并自负其责/)
  assert.match(q, /提交不在其中，提交一律由主窗口承接/)
  assert.doesNotMatch(q, /除非/)
  assert.match(q, /史诗将自动转入 verifying/)
  assert.doesNotMatch(q, /完成即代表 pre 闸门放行/)
  // 「除非…收口」旧逃生口与「不要默认提交」旧文案全源码清零（task-mvoocc68：根因原文曾在本 builder 的红灯纪律句）
  const hookSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(hookSrc, /除非[^\n]*收口/)
  assert.doesNotMatch(hookSrc, /不要默认提交/)
  // 无子任务时也有可读清单占位（不产生半截列表）
  assert.match(core.buildHookPrompt(epi, 'pre', []), /（暂无子任务）/)
})

test('hooks 只许主窗口设置：create-task/update-task RPC 与 task_create/task_update 双通道角色门禁', async () => {
  // ① RPC 通道：子代理（resolveRoot(actor) !== actor）带 hooks 一律拒绝
  const child = { resolveRoot: () => 'root-other' }
  const b1 = mkBoard([])
  const r1 = await mkRpcHandlers(b1, child)['create-task']({ title: 'T', description: 'd', hooks: { pre: { prompt: 'p' } } })
  assert.equal(r1.ok, false); assert.match(r1.error, /hooks 仅主窗口可设/); assert.equal(b1.tasks.length, 0)
  // 不带 hooks 时子代理路径行为不变（老契约：RPC 通道本就主窗口驱动）
  const r1b = await mkRpcHandlers(mkBoard([]), child)['create-task']({ title: 'T', description: 'd' })
  assert.equal(r1b.ok, true)
  // ② RPC 通道：主窗口（resolveRoot(actor) === actor）可设 + 形状校验错误原样返回
  const b2 = mkBoard([])
  const r2 = await mkRpcHandlers(b2)['create-task']({ title: 'T', description: 'd', hooks: { pre: { prompt: '准备' } } })
  assert.equal(r2.ok, true)
  assert.equal(b2.tasks[0].hooks.pre.prompt, '准备')
  assert.equal(b2.tasks[0].hooks.pre.enabled, true)
  const r2b = await mkRpcHandlers(mkBoard([]))['create-task']({ title: 'T', description: 'd', hooks: { pre: {} } })
  assert.equal(r2b.ok, false); assert.match(r2b.error, /prompt 不能为空/)
  // ③ RPC 通道：update-task 浅合并（只改 prompt 不动 post；{ pre: null } 撤点位）
  const b3 = mkBoard([mkTask({ id: 'e1', hooks: { pre: { enabled: true, prompt: 'A', state: 'idle' }, post: { enabled: true, prompt: 'B', state: 'idle' } } })])
  const r3 = await mkRpcHandlers(b3)['update-task']({ taskId: 'e1', hooks: { pre: { prompt: 'A2' } } })
  assert.equal(r3.ok, true)
  assert.equal(b3.tasks[0].hooks.pre.prompt, 'A2'); assert.equal(b3.tasks[0].hooks.post.prompt, 'B')
  const r3b = await mkRpcHandlers(b3)['update-task']({ taskId: 'e1', hooks: { pre: null } })
  assert.equal(r3b.ok, true); assert.equal(b3.tasks[0].hooks.pre, undefined); assert.equal(b3.tasks[0].hooks.post.prompt, 'B')
  // ④ 工具通道：schema 有 hooks 参数 + hooks 专属门禁（子代理报「hooks 仅主窗口可设」，非通用无权限文案）
  const h = mkRpcHandlers(mkBoard([]))
  const hChild = mkRpcHandlers(mkBoard([]), child) // 子代理身份（resolveRoot 指向别处）
  for (const name of ['task_create', 'task_update']) {
    const tool = h.__tools[name]
    assert.ok(tool, name + ' 工具已注册')
    assert.ok(tool.parameters.properties.hooks, name + ' schema 含 hooks 参数')
    // hooks 与 draft/publish 同级（顶层属性）——曾误插进 draft/publish 属性内部（`.properties.hooks` 为空即漏检）
    assert.equal(tool.parameters.properties.draft && tool.parameters.properties.draft.properties && tool.parameters.properties.draft.properties.hooks, undefined, name + ' hooks 未误插进 draft 属性内')
    // 子代理调用带 hooks → 专属文案拒绝（先于/独立于通用「仅主窗口可用」门禁，便于定位权限边界）
    const resChild = await hChild.__tools[name].execute({ taskId: 'x', title: 'T', hooks: { pre: { prompt: 'p' } } })
    assert.equal(resChild.ok, false)
    assert.match(resChild.error, /hooks 仅主窗口可设/)
  }
  // ⑤ 子代理（resolveRoot 指向别处）经 update-task 带 hooks → 同一文案拒绝，且不改卡
  const b4 = mkBoard([mkTask({ id: 'e2', hooks: { pre: { enabled: true, prompt: 'A', state: 'idle' } } })])
  const r4 = await mkRpcHandlers(b4, child)['update-task']({ taskId: 'e2', hooks: { pre: { prompt: 'X' } } })
  assert.equal(r4.ok, false); assert.match(r4.error, /hooks 仅主窗口可设/)
  assert.equal(b4.tasks[0].hooks.pre.prompt, 'A')
  assert.equal(b4.tasks[0].hooks.pre.state, 'idle') // 状态机不被越权写入扰动
})

// ===== touches 更新通道（task-mvxw7hn5）：主窗口/GUI 替换式更新锁声明，Worker 禁 + 生命周期门禁 =====
// 断言族（与卡上口径同步·主窗口 2026-11-01 生命周期修正版）：
// ① 工具 schema 含 touches 参数（顶层，与 hooks 同级）
// ② draft 卡主窗口可改：归一化（非字符串过滤+trim，与 create-task normTouches 同款）+ history 留痕含原值摘要
// ③ Worker actor 双通道拒（RPC update-task / task_update 工具，文案「touches 更新仅主窗口可用」）
// ④ 运行中（in-progress/verifying）拒写——主窗口也不可直改，边界由 Worker 以实际覆盖面申报
//   （board_report escalate → task_arbitrate expandTouches）；拒写不改卡
// ⑤ 落定后（resolved/cancelled）可写（锁已释放，修正权回主窗口）
// ⑥ 空数组=清除声明（t.touches=[] 且 effectiveTouches 回 []）
// ⑦ 上限 20 条（与 create-task 同款）⑧ 工具通道直改 pending 成功 ⑨ GUI TouchesEditor 走 update-task
test('task-mvxw7hn5 touches 更新通道：schema/角色门禁/生命周期门禁/归一化留痕/GUI 编辑', async () => {
  const child = { resolveRoot: () => 'root-other' } // 子代理身份（resolveRoot 指向别处）
  const h = mkRpcHandlers(mkBoard([]))
  // ① task_update 工具 schema 含 touches 参数（顶层属性）
  const tool = h.__tools['task_update']
  assert.ok(tool, 'task_update 工具已注册')
  assert.ok(tool.parameters.properties.touches, 'task_update schema 含 touches 参数')
  assert.equal(tool.parameters.properties.touches.type, 'array')
  assert.equal(tool.parameters.properties.touches.items.type, 'string')
  assert.match(tool.description, /touches 可替换式更新/)
  assert.match(tool.parameters.properties.touches.description, /仅主窗口/)
  assert.match(tool.parameters.properties.touches.description, /in-progress\/verifying（运行中持锁）拒写/)
  // ② draft 卡主窗口可改：非字符串过滤 + trim + history 留痕（原值进摘要）
  const b2 = mkBoard([mkTask({ id: 'd1', status: 'draft', touches: ['old/x.mjs'] })])
  const r2 = await mkRpcHandlers(b2)['update-task']({ taskId: 'd1', touches: ['lib/a.mjs ', 42, '', 'lib/b.mjs'] })
  assert.equal(r2.ok, true)
  assert.deepEqual(b2.tasks[0].touches, ['lib/a.mjs', 'lib/b.mjs'])
  const note2 = b2.tasks[0].history[b2.tasks[0].history.length - 1].note
  assert.match(note2, /touches 更新：1 项 → 2 项（原：old\/x\.mjs）/)
  // ③ Worker actor 双通道拒：角色门禁文案，且不改卡
  const b3 = mkBoard([mkTask({ id: 'd2', status: 'draft', touches: [] })])
  const r3 = await mkRpcHandlers(b3, child)['update-task']({ taskId: 'd2', touches: ['x.mjs'] })
  assert.equal(r3.ok, false); assert.match(r3.error, /touches 更新仅主窗口可用/)
  assert.deepEqual(b3.tasks[0].touches, [])
  const r3b = await mkRpcHandlers(b3, child).__tools['task_update'].execute({ taskId: 'd2', touches: ['x.mjs'] })
  assert.equal(r3b.ok, false); assert.match(r3b.error, /touches 更新仅主窗口可用/)
  assert.deepEqual(b3.tasks[0].touches, [])
  // ④ 运行中拒写（生命周期门禁）：in-progress（持锁）与 verifying——主窗口也不可直改；拒写不改卡
  const b4 = mkBoard([
    mkTask({ id: 'w1', status: 'in-progress', claimedBy: 'agent-1', claimedAt: '2026-01-01T00:00:00Z', touches: ['keep/x.mjs'] }),
    mkTask({ id: 'v1', status: 'verifying', touches: ['keep/y.mjs'] }),
  ])
  const r4 = await mkRpcHandlers(b4)['update-task']({ taskId: 'w1', touches: ['other/z.mjs'] })
  assert.equal(r4.ok, false)
  assert.match(r4.error, /运行中的任务 touches 由 Worker 以实际覆盖面申报——请 escalate 或由主窗口仲裁扩权；待任务落定后再修正/)
  const r4b = await mkRpcHandlers(b4)['update-task']({ taskId: 'v1', touches: [] })
  assert.equal(r4b.ok, false); assert.match(r4b.error, /待任务落定后再修正/)
  assert.deepEqual(b4.tasks[0].touches, ['keep/x.mjs'])
  assert.deepEqual(b4.tasks[1].touches, ['keep/y.mjs'])
  const r4c = await mkRpcHandlers(mkBoard([mkTask({ id: 'w2', status: 'in-progress', claimedBy: 'agent-2', touches: ['a.mjs'] })])).__tools['task_update'].execute({ taskId: 'w2', touches: ['b.mjs'] })
  assert.equal(r4c.ok, false); assert.match(r4c.error, /运行中的任务 touches/)
  // ⑤ 落定后可写：resolved / cancelled（锁已释放，修正权回主窗口）
  const b5 = mkBoard([
    mkTask({ id: 'rs', status: 'resolved', touches: ['old.mjs'] }),
    mkTask({ id: 'cc', status: 'cancelled', touches: [] }),
  ])
  const r5 = await mkRpcHandlers(b5)['update-task']({ taskId: 'rs', touches: ['new.mjs'] })
  assert.equal(r5.ok, true); assert.deepEqual(b5.tasks[0].touches, ['new.mjs'])
  const r5b = await mkRpcHandlers(b5)['update-task']({ taskId: 'cc', touches: ['c.mjs'] })
  assert.equal(r5b.ok, true); assert.deepEqual(b5.tasks[1].touches, ['c.mjs'])
  // ⑥ 空数组=清除声明：t.touches=[] 且 effectiveTouches 回 []（无锁态）
  const b6 = mkBoard([mkTask({ id: 'd3', status: 'draft', touches: ['x.mjs'] })])
  const r6 = await mkRpcHandlers(b6)['update-task']({ taskId: 'd3', touches: [] })
  assert.equal(r6.ok, true); assert.deepEqual(b6.tasks[0].touches, [])
  assert.deepEqual(core.effectiveTouches(b6.tasks[0]), [])
  assert.match(b6.tasks[0].history[b6.tasks[0].history.length - 1].note, /touches 更新：1 项 → 0 项（原：x\.mjs）/)
  // ⑦ 上限 20 条（与 create-task normTouches 同款：slice(0, 20)）
  const many = []; for (let i = 0; i < 25; i++) many.push('f' + i + '.mjs')
  const b7 = mkBoard([mkTask({ id: 'd4', status: 'draft' })])
  const r7 = await mkRpcHandlers(b7)['update-task']({ taskId: 'd4', touches: many })
  assert.equal(r7.ok, true); assert.equal(b7.tasks[0].touches.length, 20)
  // ⑧ 工具通道直改 pending 成功（主窗口 tester 身份；留痕「0 项 → 1 项（原：无）」）
  const b8 = mkBoard([mkTask({ id: 'd5', status: 'pending', touches: [] })])
  const r8 = await mkRpcHandlers(b8).__tools['task_update'].execute({ taskId: 'd5', touches: ['t.mjs'] })
  assert.equal(r8.ok, true); assert.deepEqual(b8.tasks[0].touches, ['t.mjs'])
  assert.match(b8.tasks[0].history[b8.tasks[0].history.length - 1].note, /touches 更新：0 项 → 1 项（原：无）/)
  // ⑨ GUI TouchesEditor：源码 + 组装产物都走 update-task touches 通道；运行态只读指引在
  const src = readFileSync(new URL('../lib/client/task-detail.js', import.meta.url), 'utf8')
  assert.match(src, /function TouchesEditor\(props\)/)
  assert.match(src, /rpc\('update-task', \{ taskId: task\.id, touches: touches \}\)/)
  assert.match(src, /running = task\.status === 'in-progress' \|\| task\.status === 'verifying'/)
  assert.match(src, /运行中任务的 touches 由 Worker 以实际覆盖面申报（escalate→仲裁扩权）；落定后可在此修正/)
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(built, /function TouchesEditor\(props\)/)
  assert.match(built, /rpc\('update-task', \{ taskId: task\.id, touches: touches \}\)/)
  assert.match(built, /运行中任务的 touches 由 Worker 以实际覆盖面申报/)
})

// ===== 运行态 task_update 校验失败零副作用（反馈 n-mx6jxuoqx1ku，task-mx6k8xtk）：锁内全量 preflight =====
// 事故复刻：in-progress 卡一次 task_update 误带 description=''+title=''+cwd=''+dependsOn=[]+
// contextFiles=[]+touches=[]，返回 ok:false（touches 运行态拒写）——旧实现 title/description/cwd
// 已先写入，而 mutateLocked 对非 null 返回（含 ok:false）一律 wt 整板落盘，description 被部分
// 清空持久化。新约：锁内一切可失败校验（touches 生命周期/dependsOn 环检测/publish 双闸/hooks 形状）
// 前移到任何字段写入之前（preflight），失败整单零副作用——不改 task 任何字段、不落 history/messages；
// 成功路径写入顺序/留痕/软提示语义逐字保持。
function snapCard(t) { return JSON.parse(JSON.stringify(t)) }

test('task-mx6k8xtk 零副作用①：in-progress 误带空字段全量 update 被拒后整卡深比较不变（事故复刻·双通道）', async () => {
  const b = mkBoard([mkTask({ id: 'w', status: 'in-progress', claimedBy: 'agent-9', claimedAt: '2026-01-01T00:00:00Z', title: '原题', description: '原描述正文', touches: ['keep/a.mjs'], context: { files: ['doc/x.md'], notes: '原笔记' } })])
  const before = snapCard(b.tasks[0])
  // RPC 通道复刻事故入参
  const r = await mkRpcHandlers(b)['update-task']({ taskId: 'w', description: '', title: '', cwd: '', dependsOn: [], contextFiles: [], touches: [] })
  assert.equal(r.ok, false)
  assert.match(r.error, /运行中的任务 touches 由 Worker 以实际覆盖面申报——请 escalate 或由主窗口仲裁扩权；待任务落定后再修正/)
  assert.deepEqual(b.tasks[0], before, '整卡零副作用：title/description/cwd/context/touches/history 全不变')
  // 工具通道同口径（事故实际发生面）：同一批入参同样拒绝且零写入
  const rTool = await mkRpcHandlers(b).__tools['task_update'].execute({ taskId: 'w', description: '', title: '', cwd: '', dependsOn: [], contextFiles: [], touches: [] })
  assert.equal(rTool.ok, false)
  assert.match(rTool.error, /待任务落定后再修正/)
  assert.deepEqual(b.tasks[0], before, '工具通道拒绝后整卡仍零副作用')
  // 后续合法 update 仍成功（preflight 不伤人工更新能力）
  const r2 = await mkRpcHandlers(b)['update-task']({ taskId: 'w', description: '主窗口修正后的描述', priority: 'high' })
  assert.equal(r2.ok, true)
  assert.equal(b.tasks[0].description, '主窗口修正后的描述')
  assert.equal(b.tasks[0].priority, 'high')
  assert.deepEqual(b.tasks[0].touches, ['keep/a.mjs'], '合法 update 顺带不改 touches')
})

test('task-mx6k8xtk 零副作用②：verifying 同口径零副作用（运行态第二形态）', async () => {
  const b = mkBoard([mkTask({ id: 'v', status: 'verifying', title: '验收中原题', description: '验收中描述', touches: ['keep/v.mjs'] })])
  const before = snapCard(b.tasks[0])
  const r = await mkRpcHandlers(b)['update-task']({ taskId: 'v', description: '', title: '', dependsOn: [], contextFiles: [], touches: ['hack/m.mjs'] })
  assert.equal(r.ok, false)
  assert.match(r.error, /待任务落定后再修正/)
  assert.deepEqual(b.tasks[0], before, 'verifying 整卡零副作用')
})

test('task-mx6k8xtk 零副作用③：其余锁内失败点全量前置（dependsOn 环/publish 双闸/hooks 形状），拒绝后零写入', async () => {
  // dependsOn 不存在依赖 + 顺带改 title → 拒绝且 title 不变
  const b1 = mkBoard([mkTask({ id: 'p1', title: '原题', status: 'pending' })])
  const r1 = await mkRpcHandlers(b1)['update-task']({ taskId: 'p1', title: '新题', dependsOn: ['ghost-task'] })
  assert.equal(r1.ok, false); assert.match(r1.error, /dependency not found: ghost-task/)
  assert.equal(b1.tasks[0].title, '原题', 'dependsOn 拒绝零副作用')
  // publish 非 draft + 顺带改 title → 拒绝且 title 不变
  const b2 = mkBoard([mkTask({ id: 'p2', title: '原题', status: 'pending' })])
  const r2 = await mkRpcHandlers(b2)['update-task']({ taskId: 'p2', publish: true, title: '新题' })
  assert.equal(r2.ok, false); assert.match(r2.error, /not a draft/)
  assert.equal(b2.tasks[0].title, '原题', 'publish 非 draft 拒绝零副作用')
  // Team 模式缺档草稿 publish + 顺带改 title → Team 硬闸拒绝且 title 不变
  const b3 = mkBoard([mkTask({ id: 'p3', title: '原题', status: 'draft' })]); b3.teamMode = true
  const r3 = await mkRpcHandlers(b3)['update-task']({ taskId: 'p3', publish: true, title: '新题' })
  assert.equal(r3.ok, false); assert.equal(r3.error, core.TEAM_SIZE_REQUIRED_ERR)
  assert.equal(b3.tasks[0].title, '原题', 'Team 硬闸拒绝零副作用')
  // 同调用 size+publish 一把过（原顺序语义保留）：preflight 取「本次 size 优先」有效值
  const b4 = mkBoard([mkTask({ id: 'p4', title: '带档发布', status: 'draft' })]); b4.teamMode = true
  const r4 = await mkRpcHandlers(b4)['update-task']({ taskId: 'p4', publish: true, size: 'light' })
  assert.equal(r4.ok, true); assert.equal(b4.tasks[0].status, 'pending'); assert.equal(b4.tasks[0].size, 'light')
  // hooks 形状非法 + 顺带改 title → 拒绝且 title 不变；随后合法 hooks 更新照常成功
  const b5 = mkBoard([mkTask({ id: 'p5', title: '原题', status: 'pending' })])
  const r5 = await mkRpcHandlers(b5)['update-task']({ taskId: 'p5', title: '新题', hooks: { pre: { prompt: '   ' } } })
  assert.equal(r5.ok, false); assert.match(r5.error, /prompt 不能为空/)
  assert.equal(b5.tasks[0].title, '原题', 'hooks 拒绝零副作用')
  const r5b = await mkRpcHandlers(b5)['update-task']({ taskId: 'p5', hooks: { pre: { prompt: '准备环境' } } })
  assert.equal(r5b.ok, true)
  assert.equal(b5.tasks[0].hooks.pre.prompt, '准备环境')
})

// ===== hooks 接线（host 侧）：pre 闸门 spawn / post 补 spawn / hook run 结算分派（直调 + 源码级）=====
// poolCycle 直调 harness（带 subagents）：spawnOneShot 走真实路径，捕获 provider/label/prompt；
// run.result 用永不落定的 Promise（本用例只验证「谁被 spawn 了、prompt 对不对」，不触发结算）。
// 分流口径（task-muw5gnhv）：Worker 默认走 startContinuable → 记入 spawnedContinuable；
// verifier/hook run 照旧走 start → 记入 spawned（两族 label 同名，故分开收集避免断言串味）。
function mkHookDispatch(board, over) {
  const spawned = []
  const spawnedContinuable = []
  const runs = {}
  const boardRef = { b: board }
  const ctx = {
    fs: {}, effect: function () {}, get: function () { return null },
    timer: null,
    subagents: {
      list: () => ['mock'],
      getProvider: () => ({ inheritsParentContext: false }),
      start: async (name, req) => {
        spawned.push({ name, label: req.label, text: req.prompt[0].text, parent: req.parent, persona: req.persona, toolFilter: req.toolFilter })
        return { id: 'run-' + spawned.length, result: new Promise(function () {}), dispose: async function () {} }
      },
      startContinuable: async (spec) => {
        spawnedContinuable.push({ name: spec.provider, label: spec.label, text: spec.request.prompt[0].text, parent: spec.request.parent, persona: spec.request.persona, toolFilter: spec.request.toolFilter })
        return { childId: 'child-' + spawnedContinuable.length, messageId: 'msg-' + spawnedContinuable.length }
      },
    },
  }
  const state = { knownSessions: {}, dispatchedEver: {}, badModels: {}, teamModeCache: {}, activeRuns: {} }
  const dispatch = createDispatch(ctx, state, Object.assign({
    rt: async () => boardRef.b,
    wt: async () => {},
    mutateLocked: async (sid, fn) => fn(boardRef.b),
    kickCycle: () => {},
    rootForSession: () => ({ id: FULL_SID }),
    sessionCwd: () => '', withTimeout: (p) => p, runsFor: () => runs, feedbackOn: () => true,
    pushSysNote: () => {}, maybeNotify: () => {}, notifyTaskDone: () => {},
  }, over || {}))
  return { dispatch, spawned, spawnedContinuable, runs, board: boardRef }
}

test('poolCycle 接线①：pre=idle → 不派子任务，改 spawn hook-pre run（prompt=薄框架+契约）', async () => {
  const epi = HOOK_TASK({ hooks: { pre: { enabled: true, prompt: '先把依赖装好', state: 'idle', runId: null } } })
  const child = mkTask({ id: 'c1', parentId: 'epic', status: 'pending' })
  // 第二个子任务挂在一张无 hooks 的 epic 上：它是「无关卡片」参照物，也顺带保证 epi 不被 claim
  // → epi 停在 in-progress（poolCycle 的空闲快进不会把整轮短路掉，hook 闸门分支真的被执行到）
  const epi2 = mkTask({ id: 'epic2', status: 'in-progress' })
  const child2 = mkTask({ id: 'z1', parentId: 'epic2', status: 'pending' })
  const board = mkBoard([epi, child, epi2, child2])
  const h = mkHookDispatch(board)
  await h.dispatch.poolCycle(FULL_SID)
  // 分流断言（task-muw5gnhv）：hook run 照旧一次性 start，Worker 走 startContinuable
  const labels = h.spawned.map(s => s.label).concat(h.spawnedContinuable.map(s => s.label)).sort()
  assert.deepEqual(labels, ['hook-pre:epic', 'worker:z1'])   // 只 spawn hook + 无关卡片照常派，无 c1 的 Worker
  assert.deepEqual(h.spawned.map(s => s.label), ['hook-pre:epic'])       // hook 不走 continuable
  assert.deepEqual(h.spawnedContinuable.map(s => s.label), ['worker:z1']) // Worker 走 continuable
  assert.equal(child.status, 'pending')                    // 串行闸门：子任务原地待命
  assert.equal(child2.status, 'in-progress')               // 无关卡片不受闸门影响
  assert.equal(epi.hooks.pre.state, 'running')             // 状态机推进（写在卡上，重启可恢复）
  assert.equal(epi.hooks.pre.pending, undefined)           // pre 不用内存占用标记：幂等靠 state='running' 本身
  const hp = h.spawned.find(s => s.label === 'hook-pre:epic')
  assert.match(hp.text, /hooks=pre run/)
  assert.match(hp.text, /先把依赖装好/)                     // 主窗口契约注入
  // 第二轮（hook 仍在跑）不重复 spawn
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(h.spawned.filter(s => s.label === 'hook-pre:epic').length, 1)
})

test('poolCycle 接线①：pre=done → 子任务正常派发（闸门放行，不再 spawn hook）', async () => {
  const epi = HOOK_TASK({ hooks: { pre: { enabled: true, prompt: '准备', state: 'done', runId: null } } })
  const child = mkTask({ id: 'c1', parentId: 'epic', status: 'pending' })
  const h = mkHookDispatch(mkBoard([epi, child]))
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(h.spawned.length, 0)                        // 无 hook run
  assert.equal(h.spawnedContinuable.length, 1)             // 派的是 Worker（默认 continuable 路径）
  assert.equal(h.spawnedContinuable[0].label, 'worker:c1')
  assert.equal(child.status, 'in-progress')
})

test('poolCycle 接线③：post 待跑标记 → 不转 verifying，spawn hook-post run 收口', async () => {
  const epi = mkTask({ id: 'epic', title: '史诗甲', status: 'in-progress', hooks: { post: { enabled: true, prompt: '做收口', state: 'idle', runId: null } } })
  const child = mkTask({ id: 'c1', parentId: 'epic', status: 'resolved' })
  const board = mkBoard([epi, child])
  // 先让 core 纯函数挂上待跑标记（真实触发路径：子任务了结时 maybeAutoCloseParent 被调用）
  core.maybeAutoCloseParent(board, child)
  assert.equal(epi.status, 'in-progress')                  // 延迟 verifying
  const h = mkHookDispatch(board)
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(h.spawned.length, 1)
  assert.equal(h.spawned[0].label, 'hook-post:epic')
  assert.equal(epi.status, 'in-progress')                  // spawn 后仍等 hook 结算才转 verifying
  assert.equal(epi.hooks.post.pending, false)
  assert.equal(epi.verifierRun, 'run-1')                   // 幂等占用位换成真实 run id
  await h.dispatch.poolCycle(FULL_SID)                     // 不重复 spawn
  assert.equal(h.spawned.length, 1)
})

test('poolCycle 接线③：老 epic（无 hooks）→ 子任务了结仍直接 verifying，零 hook spawn（防回归）', async () => {
  const epi = mkTask({ id: 'epic', status: 'in-progress' })
  const child = mkTask({ id: 'c1', parentId: 'epic', status: 'resolved' })
  // 再来一对有 hooks 的 epic（idle pre）：本轮真的会 spawn hook-pre，
  // 这样「hooked 场景 spawn ≥1、老场景 spawn 0」是对照组而非空跑（快进短路不会掩盖结论）
  const hooked = HOOK_TASK({ id: 'hooked', hooks: { pre: { enabled: true, prompt: '准备', state: 'idle' } } })
  const hchild = mkTask({ id: 'h1', parentId: 'hooked', status: 'pending' })
  const board = mkBoard([epi, child, hooked, hchild])
  core.maybeAutoCloseParent(board, child)
  const h = mkHookDispatch(board)
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(epi.status, 'verifying')                    // 老 epic 维持现状直接收口
  assert.equal(hooked.hooks.pre.state, 'running')          // 对照组确实跑了 hook
  // 老 epic 收口后进 verifying 会照常派 Verifier（既有行为未变）；对照组只有 hook-pre 一条 run
  assert.deepEqual(h.spawned.map(s => s.label).sort(), ['hook-pre:hooked', 'verifier:epic'])
  assert.equal(epi.hooks, undefined)
})

// ===== task-mx6k9iua：draft Epic pre-hook 空转根修（反馈 n-mx6ey0wmh1y1）=====
// 根因链：poolCycle③ 对任何状态 pre=idle 都 spawn hook-pre；起跑后 recIsLive 只认 in-progress →
// draft/pending 宿主上的 rec 被幽灵回收（hook agent 的真结论被 settled 旗整体丢弃），state 卡 running
// 等既有 2min 死占位回收退回 idle 后再重 spawn = 每两分钟一次空转烧钱（活体实证：draft Epic
// task-mx6cvul9 每 2min 起一次 hook-pre、run 1s incomplete 反复刷屏）。修复三面：
// ① 调度状态门禁（只认 pending/in-progress）；② 回收口径同步（合法宿主上的 rec 是活的）；
// ③ 结论持久化（成败都留痕，hook 不再白跑无从考证）。
const hkTick = () => new Promise(r => setImmediate(r))
test('task-mx6k9iua 状态门禁①：draft/resolved/cancelled/blocked Epic 的 pre=idle 多轮 poolCycle 零 spawn', async () => {
  const mkEpi = (id, status) => HOOK_TASK({ id, title: 'E-' + id, status, hooks: { pre: { enabled: true, prompt: '准备', state: 'idle', runId: null } } })
  const dr = mkEpi('dr', 'draft'), rs = mkEpi('rs', 'resolved'), cn = mkEpi('cn', 'cancelled'), bl = mkEpi('bl', 'blocked')
  // 防空闲快进锚（全不可调度的板会在活跃度计数前短路，永远走不到 hook 段——真实空转板必有其它活跃卡）
  const anchor = mkTask({ id: 'epic2', status: 'in-progress' })
  const z1 = mkTask({ id: 'z1', parentId: 'epic2', status: 'pending' })
  const h = mkHookDispatch(mkBoard([dr, rs, cn, bl, anchor, z1]))
  for (let i = 0; i < 3; i++) await h.dispatch.poolCycle(FULL_SID)
  assert.equal(h.spawned.filter(s => /^hook-pre:/.test(s.label)).length, 0, '四态一律零 hook-pre spawn（根修本体：draft 不再空转起跑）')
  assert.equal(dr.hooks.pre.state, 'idle', 'draft Epic 状态机原地不动（不制造 idle→running→回收→idle 抖动）')
  assert.equal(rs.hooks.pre.state, 'idle'); assert.equal(cn.hooks.pre.state, 'idle'); assert.equal(bl.hooks.pre.state, 'idle')
  // 对照组：无关卡不受门禁影响（证明每轮都真的执行到了 hook 段，而非快进短路遮蔽）
  assert.equal(h.spawnedContinuable.filter(s => s.label === 'worker:z1').length, 1)
})

test('task-mx6k9iua 状态门禁②：pending Epic 合法 spawn hook-pre，rec 不被幽灵回收，真结算落卡且串行闸门打开', async () => {
  const epi = HOOK_TASK({ id: 'epic', status: 'pending', hooks: { pre: { enabled: true, prompt: '准备', state: 'idle', runId: null } } })
  const child = mkTask({ id: 'c1', parentId: 'epic', status: 'pending' })
  let resolveRun = null
  const board = mkBoard([epi, child])
  const h = mkContinuableDispatch(board, {}, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      start: async (name, req) => { h.log.oneShot.push({ name: name, label: req.label }); return { id: 'run-hk', result: new Promise(function (res) { resolveRun = res }), dispose: async function () {} } },
      startContinuable: async (spec) => { h.log.continuable.push({ name: spec.provider, label: spec.label }); return { childId: 'child-w', messageId: 'msg-w' } },
    },
  })
  // 第一轮：只 spawn hook-pre（子任务被串行闸门拦住）——pending 是合法宿主
  await h.dispatch.poolCycle(FULL_SID)
  assert.deepEqual(h.log.oneShot.map(x => x.label), ['hook-pre:epic'])
  assert.equal(epi.hooks.pre.state, 'running')
  assert.ok(h.runs['epic'] && h.runs['epic'].role === 'hook-pre')
  assert.equal(child.status, 'pending')
  // 第二轮心跳（回收口径根修点）：pending 宿主上真在跑的 hook-pre rec 不被幽灵回收，也不重复 spawn
  await h.dispatch.poolCycle(FULL_SID)
  assert.ok(h.runs['epic'], 'pending 宿主的 hook-pre rec 是活的（旧口径只认 in-progress 会判死回收 → 结论丢失）')
  assert.equal(h.log.oneShot.filter(x => x.label === 'hook-pre:epic').length, 1)
  // 真 run 结算走 settleRun → settleHook → applyHookSettle：done + 结论持久化 + 闸门打开
  resolveRun({ output: [{ type: 'text', text: '前置准备完成：环境已就绪' }], stopReason: 'completed' })
  for (let i = 0; i < 4; i++) await hkTick()
  assert.equal(h.runs['epic'], undefined)
  assert.equal(epi.hooks.pre.state, 'done')
  assert.equal(epi.status, 'pending', 'pre 完成不推进 epic 自身状态')
  assert.equal(epi.hooks.pre.output, '前置准备完成：环境已就绪')
  assert.ok(epi.hooks.pre.endedAt)
  assert.equal(epi.messages[epi.messages.length - 1].kind, 'hook')
  assert.match(epi.messages[epi.messages.length - 1].text, /✅ hooks\.pre（前置准备）完成（run run-hk）/)
  assert.match(epi.messages[epi.messages.length - 1].text, /前置准备完成：环境已就绪/)
  assert.ok(epi.runs.some(r => r.role === 'hook-pre' && r.outcome === 'completed'), 'run 留档关账 completed')
  // 第三轮：串行闸门打开 → 子任务正常派发；epic 保持 pending 不再起 hook
  await h.dispatch.poolCycle(FULL_SID)
  assert.deepEqual(h.log.continuable.map(x => x.label), ['worker:c1'])
  assert.equal(child.status, 'in-progress')
  assert.equal(h.log.oneShot.filter(x => x.label === 'hook-pre:epic').length, 1)
})

test('task-mx6k9iua 状态门禁③：hook 失败 → blocked + escalation + 结论留痕，后续轮次零重 spawn（不自动循环）', async () => {
  const epi = HOOK_TASK({ id: 'epic', status: 'pending', hooks: { pre: { enabled: true, prompt: '准备', state: 'idle', runId: null } } })
  const child = mkTask({ id: 'c1', parentId: 'epic', status: 'pending' })
  let resolveRun = null
  const board = mkBoard([epi, child])
  const h = mkContinuableDispatch(board, {}, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      start: async (name, req) => { h.log.oneShot.push({ name: name, label: req.label }); return { id: 'run-hk', result: new Promise(function (res) { resolveRun = res }), dispose: async function () {} } },
      startContinuable: async (spec) => { h.log.continuable.push({ name: spec.provider, label: spec.label }); return { childId: 'child-w', messageId: 'msg-w' } },
    },
  })
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(h.log.oneShot.filter(x => x.label === 'hook-pre:epic').length, 1)
  // hook agent 拒绝并歧义上报（活体实证形态：只读核验后正确拒绝 C4）
  resolveRun({ output: [{ type: 'text', text: '[ESCALATE] 拒绝：C4 前置条件不满足，需要裁决' }], stopReason: 'completed' })
  for (let i = 0; i < 4; i++) await hkTick()
  assert.equal(epi.hooks.pre.state, 'failed')
  assert.equal(epi.status, 'blocked')
  assert.match(epi.escalation.question, /hooks\.pre（前置准备）失败/)
  assert.match(epi.escalation.question, /拒绝：C4 前置条件不满足/)
  assert.equal(epi.hooks.pre.output, '[ESCALATE] 拒绝：C4 前置条件不满足，需要裁决', '失败结论同样留点位（output/endedAt）')
  assert.ok(epi.hooks.pre.endedAt)
  // 后续多轮心跳：状态门禁（blocked）+ 状态机（failed）双闸 → 零重 spawn、子任务零派发，等主窗口裁决
  for (let i = 0; i < 2; i++) await h.dispatch.poolCycle(FULL_SID)
  assert.equal(h.log.oneShot.filter(x => x.label === 'hook-pre:epic').length, 1, '失败不自动循环重跑（绝不烧钱重试）')
  assert.deepEqual(h.log.continuable, [])
  assert.equal(child.status, 'pending', 'failed 闸门不放行子任务')
  assert.equal(epi.status, 'blocked')
})

test('task-mx6k9iua 状态门禁④（回收口径）：pending/in-progress 宿主的 hook-pre rec 存活；draft/resolved 宿主照旧幽灵回收', async () => {
  const mkRunEpi = (id, status) => HOOK_TASK({ id, title: 'E-' + id, status, hooks: { pre: { enabled: true, prompt: '准备', state: 'running', runId: 'hk-' + id } } })
  const pd = mkRunEpi('pd', 'pending'), ip = mkRunEpi('ip', 'in-progress'), dr = mkRunEpi('dr', 'draft'), rs = mkRunEpi('rs', 'resolved')
  // 各配一张子卡：容器卡不进 worker 候选（结构性排除），子卡全被 running/idle 闸门拦住——本用例只测回收口径
  const cp = mkTask({ id: 'cp', parentId: 'pd', status: 'pending' })
  const ci = mkTask({ id: 'ci', parentId: 'ip', status: 'pending' })
  const cd = mkTask({ id: 'cd', parentId: 'dr', status: 'draft' })
  const cr = mkTask({ id: 'cr', parentId: 'rs', status: 'resolved' })
  const h = mkContinuableDispatch(mkBoard([pd, ip, dr, rs, cp, ci, cd, cr]))
  var now = Date.now()
  h.runs['pd'] = { id: 'hk-pd', role: 'hook-pre', taskId: 'pd', startedAt: now, settled: false }
  h.runs['ip'] = { id: 'hk-ip', role: 'hook-pre', taskId: 'ip', startedAt: now, settled: false }
  h.runs['dr'] = { id: 'hk-dr', role: 'hook-pre', taskId: 'dr', startedAt: now, settled: false }
  h.runs['rs'] = { id: 'hk-rs', role: 'hook-pre', taskId: 'rs', startedAt: now, settled: false }
  await h.dispatch.poolCycle(FULL_SID)
  assert.ok(h.runs['pd'], 'pending 宿主上真在跑的 hook-pre 不被幽灵回收（根修点：结论不再丢、不再空转）')
  assert.ok(h.runs['ip'], 'in-progress 宿主行为不变（既有正确路径）')
  assert.equal(h.runs['dr'], undefined, 'draft 宿主照旧按幽灵回收（不在可调度面，旧口径正确的那一半）')
  assert.equal(h.runs['rs'], undefined, 'resolved 宿主照旧按幽灵回收')
})

test('task-mx6k9iua 死占位回收保留：state=running 无 rec 超 2min 退回 idle；pending 宿主当轮合法重试，draft 宿主被门禁挡住零 spawn', async () => {
  const staleRunAt = new Date(Date.now() - 130000).toISOString()
  const pd = HOOK_TASK({ id: 'pd', status: 'pending', hooks: { pre: { enabled: true, prompt: '准备', state: 'running', runId: 'hk-old', runAt: staleRunAt } } })
  const cp = mkTask({ id: 'cp', parentId: 'pd', status: 'pending' })
  const dr = HOOK_TASK({ id: 'dr', status: 'draft', hooks: { pre: { enabled: true, prompt: '准备', state: 'running', runId: 'hk-old2', runAt: staleRunAt } } })
  const cd = mkTask({ id: 'cd', parentId: 'dr', status: 'draft' })
  const h = mkHookDispatch(mkBoard([pd, dr, cp, cd]))
  // 第一轮：两个死占位都被既有 2min 回收退回 idle（自愈保留）——随后③里 pending 当轮即合法重试起跑，
  // draft 被状态门禁挡住（退回 idle 后静止，不再「回收→再 spawn」= 空转循环熄火）
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(pd.hooks.pre.state, 'running', 'pending 宿主回收退 idle 后当轮重新 spawn（记回 running）')
  assert.equal(h.spawned.filter(s => s.label === 'hook-pre:pd').length, 1)
  assert.equal(dr.hooks.pre.state, 'idle', 'draft 宿主死占位同样退回 idle（回收口径不分状态，保留既有行为）')
  assert.equal(dr.hooks.pre.pending, true)
  assert.equal(h.spawned.filter(s => s.label === 'hook-pre:dr').length, 0)
  // 第二轮：running 幂等不重复 spawn；draft 持续零 spawn
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(h.spawned.filter(s => s.label === 'hook-pre:pd').length, 1)
  assert.equal(h.spawned.filter(s => s.label === 'hook-pre:dr').length, 0)
  assert.equal(dr.hooks.pre.state, 'idle')
})

// ===== 可续跑 Worker（task-muw5gnhv 卡1）：continuable 分流 / turn 结算观测 / 回退开关 =====
// 观察口径：ctx.on('agent/status') 的注册回调 + runsFor 的 rec 形态 + 任务状态机推进。
// 分流②③的 spawn 双路 mock 内建「同一次派发只会命中一条路」的互斥断言（调用即记名）。
function mkContinuableDispatch(board, over, ctxOver) {
  const log = { continuable: [], oneShot: [] }
  const listeners = []
  // runs 表必须与 state.activeRuns[sid] **同一对象**：spawnOneShot 经 runsFor 写 rec，
  // agent/status 监听器经 state.activeRuns 读 rec——两处不同表就永远命中不到（真实 session.runsFor
  // 正是与 activeRuns 同源的访问器）。
  const runs = {}
  const activeRuns = { [FULL_SID]: runs }
  const base = {
    fs: {}, get: function () { return null },
    timer: null,
    // 真实 cordis 的 ctx.effect 会**立即执行**回调取其 disposer（订阅由此当场建立）——
    // 桩里必须照做，否则 ctx.on 永远不被触达，事件通道的接线就测不到。
    effect: function (f) { var d = f(); return function () { if (typeof d === 'function') d() } },
    on: function (name, fn) { listeners.push({ name: name, fn: fn }); return function () {} },
    subagents: {
      list: () => ['mock'],
      getProvider: () => ({ inheritsParentContext: false }),
      start: async (name, req) => {
        log.oneShot.push({ name: name, label: req.label })
        return { id: 'run-1', result: new Promise(function () {}), dispose: async function () {} }
      },
      startContinuable: async (spec) => {
        log.continuable.push({ name: spec.provider, label: spec.label, text: spec.request.prompt[0].text })
        return { childId: 'child-abc', messageId: 'msg-1' }
      },
    },
  }
  const state = { knownSessions: {}, dispatchedEver: {}, badModels: {}, teamModeCache: {}, activeRuns: activeRuns }
  const dispatch = createDispatch(
    Object.assign(base, ctxOver || {}),
    state,
    Object.assign({
      rt: async () => board, wt: async () => {}, mutateLocked: async (sid, fn) => fn(board), kickCycle: () => {},
      rootForSession: () => ({ id: FULL_SID }),
      withTimeout: (p) => p, runsFor: () => runs, feedbackOn: () => true,
      pushSysNote: () => {}, maybeNotify: () => {}, notifyTaskDone: () => {},
    }, over || {}))
  return { dispatch, log, listeners, runs, board, state }
}
const flush = () => new Promise(r => setImmediate(r))

// 子进程探针源码（可续跑 Worker⑤ 用）：只在子进程里执行「真跑一次 continuable 派发 + 真读会话日志 + 真结算」。
// 为什么必须子进程：findRunLog 走 os.homedir()（进程内首次调用即缓存），临时 HOME 只有在进程启动前
// 设好才生效——同进程改 env 既无效又会带偏其它用例与真实看板目录。
// CWD 解耦（task-mvr44r4m）：探针源码是字符串模板，其相对导入按子进程 CWD 解析——从仓库根跑会 ERR_MODULE_NOT_FOUND。
// 修法：在本测试文件用 import.meta.url 换算出包内 lib 的 file:// 绝对 URL（Windows 下 ESM import 拒收裸盘符路径），
// 注入探针源码头部的占位符，子进程 env/CWD 怎么变都不受影响。
const PROBE_LIB_DISPATCH = new URL('../lib/dispatch.mjs', import.meta.url).href
const PROBE_REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url)).replace(/[\\/]+$/, '') // git 仓库根（包外三层），钉 cwd 锁死回归
const PROBE_CONTINUABLE_SOURCE = `
const { createDispatch } = await import(${JSON.stringify(PROBE_LIB_DISPATCH)})
const SID = 'session-test-0000-0000-000000000000'
const listeners = []
const runs = {}
let failedFail = 0
const origErr = console.error
console.error = function () { var s = Array.prototype.join.call(arguments, ' '); if (/未读到 assistant 文本/.test(s)) failedFail++; origErr.apply(console, arguments) }
const ctx = {
  fs: {}, get: () => null, timer: null,
  effect: function (f) { var d = f(); return function () { if (typeof d === 'function') d() } },
  on: function (n, f) { listeners.push(f); return function () {} },
  subagents: {
    list: () => ['mock'],
    getProvider: () => ({ inheritsParentContext: false }),
    start: async () => ({ id: 'run-1', result: new Promise(() => {}), dispose: async () => {} }),
    startContinuable: async () => ({ childId: 'child-ok', messageId: 'm1' }),
  },
}
const t = { id: 'w6', title: '卡', description: '', status: 'pending', priority: 'medium', tags: [], parentId: null, assignMode: 'auto', assignee: null, context: { instructions: '' }, acceptance: '', dependsOn: [], pipeline: 'full', claimedBy: null, claimedAt: null, createdAt: '2026-01-01T00:00:00Z', resolvedAt: null, history: [], messages: [] }
const board = { version: 11, ownerSession: SID, boardMode: 'auto', maxWorkers: 3, tasks: [t] }
const d = createDispatch(ctx, { knownSessions: {}, dispatchedEver: {}, badModels: {}, teamModeCache: {}, activeRuns: { [SID]: runs } }, {
  rt: async () => board, wt: async () => {}, mutateLocked: async (s, f) => f(board), kickCycle: () => {}, rootForSession: () => ({ id: SID }),
  withTimeout: (p) => p, runsFor: () => runs, feedbackOn: () => true, pushSysNote: () => {}, maybeNotify: () => {}, notifyTaskDone: () => {},
})
await d.poolCycle(SID)
const rec = runs['w6']
listeners[0]({ agent: { session: { id: 'child-ok' } }, status: 'running' })
listeners[0]({ agent: { session: { id: 'child-ok' } }, status: 'idle' })
for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
console.log(JSON.stringify({ status: t.status, continual: !!(rec && rec.continuable), deliverable: t.deliverable || null, failedFail: failedFail }))
`

test('可续跑 Worker①：worker 走 startContinuable（rec 持 childId），verifier 照旧走 start（分流断言）', async () => {
  const w = mkTask({ id: 'w1', title: 'Worker 卡', status: 'pending' })
  const v = mkTask({ id: 'v1', title: '待验收卡', status: 'verifying' })
  const h = mkContinuableDispatch(mkBoard([w, v]))
  await h.dispatch.poolCycle(FULL_SID)
  // Worker → continuable（默认开关开）
  assert.deepEqual(h.log.continuable.map(x => x.label), ['worker:w1'])
  // Verifier → 一次性 start（不因开关改道）
  assert.deepEqual(h.log.oneShot.map(x => x.label), ['verifier:v1'])
  // rec 结构：id=childId（会话 id 语义不变，t.runs/claimedBy 都靠它）、持 childId、标记 continuable、无 run
  const rec = h.runs['w1']
  assert.equal(rec.id, 'child-abc'); assert.equal(rec.childId, 'child-abc')
  assert.equal(rec.continuable, true); assert.equal(rec.run, null); assert.equal(rec.settled, false); assert.equal(rec.ran, false)
  assert.equal(rec.role, 'worker'); assert.equal(rec.taskId, 'w1'); assert.equal(typeof rec.startedAt, 'number')
  // 任务侧接线照旧：claimedBy 落 childId（详情页/会话跳转语义不变）+ runs 历史留档同 id
  assert.equal(w.claimedBy, 'child-abc')
  assert.deepEqual(w.runs.map(r => r.id), ['child-abc'])
  // verifier 的 rec 仍是旧形态（有 run、无 continuable）
  assert.equal(h.runs['v1'].continuable, undefined)
  assert.equal(String(h.runs['v1'].id), 'run-1')
  // 订阅已注册且事件名正确（回退开关不影响的公共通道）；挂死检测 v2 起帧活性订阅一并建立——
  // 两种订阅都在位即可，顺序不断言死（防未来再加订阅又炸）
  const names = h.listeners.map(l => l.name)
  assert.ok(names.includes('agent/status'), 'agent/status 订阅在位')
  assert.ok(names.includes('agent/assistant-stream'), 'agent/assistant-stream 订阅在位（帧活性）')
})

test('可续跑 Worker②：agent/status running→idle → settle 推进任务（真跑事件回调，非源码断言）', async () => {
  const t = mkTask({ id: 'w2', title: '会失败的卡', status: 'pending' })
  const h = mkContinuableDispatch(mkBoard([t]))
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(t.status, 'in-progress')
  const fire = (status) => h.listeners[0].fn({ agent: { session: { id: 'child-abc' } }, status: status })
  // ① running：只标记「这一轮真跑起来了」，绝不结算（rec 仍在活跃表）
  fire('running')
  assert.equal(h.runs['w2'].ran, true)
  assert.equal(t.status, 'in-progress')
  assert.equal(h.runs['w2'].settled, false)
  // ② idle：turn 结束 → 走 settleWorker 的任务推进语义。本用例的环境里读不到子会话日志（无真实日志文件），
  //   故走「空文本按失败结算」的既有降级臂：in-progress → pending 重排（retryCount 首次 fail = 1），
  //   而不是被误判成「空完成」推进到 verifying。
  fire('idle')
  await flush()
  assert.equal(t.status, 'pending')
  assert.equal(t.retryCount, 1)
  assert.equal(t.claimedBy, null)
  assert.equal(h.runs['w2'], undefined) // 结算即摘除活跃表项
  const last = t.history[t.history.length - 1]
  assert.match(last.note, /worker 失败/)
  // 幂等：rec 已摘除后再来 idle 事件不炸、不重复计数
  fire('idle'); await flush()
  assert.equal(t.retryCount, 1)
  // 非本 rec 的会话 id 不误伤：另一个 child 的 idle 事件被忽略
  const t2 = mkTask({ id: 'w3', title: '另一张', status: 'pending' })
  const h2 = mkContinuableDispatch(mkBoard([t2]))
  await h2.dispatch.poolCycle(FULL_SID)
  h2.listeners[0].fn({ agent: { session: { id: '别人的会话' } }, status: 'running' })
  h2.listeners[0].fn({ agent: { session: { id: '别人的会话' } }, status: 'idle' })
  await flush()
  assert.equal(t2.status, 'in-progress'); assert.equal(h2.runs['w3'].settled, false)
  // 未观测到 running 的伪 idle 被 rec.ran 守卫挡住（不拿瞬时 idle 结算成「空文本失败」）
  h2.listeners[0].fn({ agent: { session: { id: 'child-abc' } }, status: 'idle' })
  await flush()
  assert.equal(t2.status, 'in-progress'); assert.equal(h2.runs['w3'].settled, false)
})

test('可续跑 Worker②b：事件 payload 身份契约——agent 无 id 字段，身份在 agent.session.id（2026-10-06 热修防再发）', async () => {
  // 事故根源：dsh-agent 的 Agent 接口（runtime-types.d.ts）没有 id 字段——身份在 agent.session.id。
  // 旧实现读 agent.id 恒 undefined → cid='' 静默早退 → 事件结算通道自卡1上线从未在生产触发。
  // 本条用「无 id 字段的真实形状」mock 锁住契约；agent.id 兜底分支也一并覆盖。
  const t = mkTask({ id: 'w2b', title: '身份契约卡', status: 'pending' })
  const h = mkContinuableDispatch(mkBoard([t]))
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(t.status, 'in-progress')
  // 真实形状：agent 只有 session.id，没有 id——必须命中 rec 并结算（harness mock 恒返回 childId 'child-abc'）
  h.listeners[0].fn({ agent: { session: { id: 'child-abc' } }, status: 'running' })
  assert.equal(h.runs['w2b'].ran, true)
  h.listeners[0].fn({ agent: { session: { id: 'child-abc' } }, status: 'idle' })
  await flush()
  assert.equal(t.status, 'pending') // 空文本降级臂回 pending（同②口径）
  assert.equal(h.runs['w2b'], undefined)
  // 防回归哨兵：若有人把身份读回 agent.id，上面两发事件将静默无效果——本断言会立刻红
  const t2 = mkTask({ id: 'w2c', title: 'payload 缺 agent', status: 'pending' })
  const h2 = mkContinuableDispatch(mkBoard([t2]))
  await h2.dispatch.poolCycle(FULL_SID)
  h2.listeners[0].fn({ status: 'idle' })            // 无 agent：静默跳过不炸
  h2.listeners[0].fn({ agent: null, status: 'idle' }) // agent=null：同上
  await flush()
  assert.equal(t2.status, 'in-progress'); assert.equal(h2.runs['w2c'].settled, false)
})

test('可续跑 Worker③：workerContinuable=false → 逐字回退一次性路径（零 startContinuable 调用）', async () => {
  const t = mkTask({ id: 'w4', title: '回退卡', status: 'pending' })
  const board = Object.assign(mkBoard([t]), { workerContinuable: false })
  const h = mkContinuableDispatch(board)
  await h.dispatch.poolCycle(FULL_SID)
  assert.deepEqual(h.log.continuable, [])                  // 回退：continuable 路径一次都不进
  assert.deepEqual(h.log.oneShot.map(x => x.label), ['worker:w4'])
  const rec = h.runs['w4']
  assert.equal(rec.continuable, undefined)                 // 旧 rec 形态逐字不变
  assert.equal(rec.childId, undefined)
  assert.equal(String(rec.id), 'run-1')                    // id 仍等于 run.id
  assert.ok(rec.run && typeof rec.run.dispose === 'function') // 旧结算通道（run.result + dispose）在位
  assert.equal(t.claimedBy, 'run-1')                       // 任务侧写回同旧口径
})

test('可续跑 Worker④：startContinuable 失败 → spawn 回 null，任务回 pending + 失败治理落卡（不卡 spawn-pending）', async () => {
  const t = mkTask({ id: 'w5', title: '起不来的卡', status: 'pending' })
  const h = mkContinuableDispatch(mkBoard([t]), {}, {
    subagents: {
      list: () => ['mock'],
      getProvider: () => ({ inheritsParentContext: false }),
      start: async () => { throw new Error('不该走一次性路径') },
      startContinuable: async () => { throw new Error('continuation unavailable') },
    },
  })
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(t.status, 'pending')          // 回收重新排队（不是卡在 in-progress/spawn-pending）
  assert.equal(t.claimedBy, null)
  assert.equal(t.claimedAt, null)
  assert.equal(h.runs['w5'], undefined)      // 无活跃 rec（失败不占并发位）
  // 占位回收留痕（releaseSpawnPlaceholder 原语义不变，task-mwogcv7r 只在其后追加治理留痕）
  assert.ok(t.history.some(hh => /spawn 失败，回收重新排队/.test(hh.note)), '占位回收历史留痕在位')
  // spawn 重试治理（task-mwogcv7r）：计数 + 退避点 + 最后一条历史为治理留痕
  const last = t.history[t.history.length - 1]
  assert.match(last.note, /spawn 失败 x1\/5（continuation unavailable），15s 后自动重试/)
  assert.ok(t.spawnFails && t.spawnFails.worker && t.spawnFails.worker.count === 1, '连续失败计数 1')
  assert.ok(new Date(t.spawnFails.worker.retryAt).getTime() > Date.now(), '退避点在未来')
  const gap0 = new Date(t.spawnFails.worker.retryAt).getTime() - new Date(t.spawnFails.worker.lastAt).getTime()
  assert.ok(gap0 > 13500 && gap0 < 16500, '首轮退避 ≈ 15s（指数退避起点）')
  assert.ok((t.messages || []).some(m => m.kind === 'spawn-fail' && /continuation unavailable/.test(m.text)), '真实错误文本落卡（不再只打印 console）')
  assert.match(t.lastError, /continuation unavailable/)
  // 退避窗口内不重派（不再无限循环）：再跑一轮 cycle，失败计数不增、卡面无新留痕
  const histBefore = t.history.length
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(t.spawnFails.worker.count, 1, '退避窗口内不重派（失败计数不增）')
  assert.equal(t.history.length, histBefore, '卡面无新留痕（spawn 未被重试）')
  assert.equal(t.status, 'pending', '退避中维持 pending（不卡 spawn-pending）')
})

// ===== spawn 诊断与重试治理（task-mwogcv7r）：错误详情落卡 + 指数退避 + 最大次数转 blocked =====
// 实证 task-mwnoabjg-6 spawn 重试风暴：spawn 失败只打印 console（错误详情丢失，卡面只见泛化「spawn 失败」）
// + poolCycle 每 15s 无限重派。断言组与修法一一对应：
//   ①① 连续失败：错误详情落卡（messages/lastError 含真实错误文本）+ 退避间隔递增（15/30/60/120s）
//   ③④ 第 5 次失败转 blocked + 原因/三个恢复动作；blocked 后不再派（无限循环终结）
//   ⑤ spawn 成功清计数（连续语义复位）；⑥ verifier 同款治理（两跳链 verifying→in-progress→blocked）
//   ⑦ 退避表纯函数（15s→30s→60s→120s→封顶 300s）
function mkSpawnFailCtx(errText) {
  return {
    subagents: {
      list: () => ['mock'],
      getProvider: () => ({ inheritsParentContext: false }),
      start: async () => { throw new Error('不该走一次性路径') },
      startContinuable: async () => { throw new Error(errText) },
    },
  }
}
test('spawn 治理①：连续失败——错误详情落卡 + 指数退避间隔递增 + 退避窗口内不重派', async () => {
  const t = mkTask({ id: 'sf1', title: '风暴卡', status: 'pending' })
  const h = mkContinuableDispatch(mkBoard([t]), {}, mkSpawnFailCtx('provider quota exceeded: HTTP 429'))
  const ladder = [15000, 30000, 60000, 120000] // 1~4 次失败的退避（第 5 次转 blocked，无需退避）
  for (var i = 1; i <= 4; i++) {
    await h.dispatch.poolCycle(FULL_SID)
    assert.equal(t.status, 'pending', '第 ' + i + ' 次失败后回 pending（未到上限不 blocked）')
    assert.equal(t.spawnFails.worker.count, i, '连续失败计数 = ' + i)
    const gap = new Date(t.spawnFails.worker.retryAt).getTime() - new Date(t.spawnFails.worker.lastAt).getTime()
    assert.ok(gap > ladder[i - 1] - 1500 && gap < ladder[i - 1] + 1500, '第 ' + i + ' 次退避 ≈ ' + (ladder[i - 1] / 1000) + 's（指数递增）')
    // 退避窗口内再跑一轮：不重派（无限循环根治），失败计数不增
    await h.dispatch.poolCycle(FULL_SID)
    assert.equal(t.spawnFails.worker.count, i, '第 ' + i + ' 轮退避窗口内不重派（计数不增）')
    t.spawnFails.worker.retryAt = new Date(Date.now() - 1000).toISOString() // 测试内时间快进：退避窗口已过
  }
  // 错误详情落卡：每次失败一条 spawn-fail 消息，真实错误文本（非泛化「spawn 失败」）
  const sfs = (t.messages || []).filter(m => m.kind === 'spawn-fail')
  assert.equal(sfs.length, 4, '4 次失败 4 条诊断消息')
  assert.ok(sfs.every(m => /provider quota exceeded: HTTP 429/.test(m.text)), '真实错误文本含 429 详情')
  assert.match(t.lastError, /provider quota exceeded/)
})
test('spawn 治理②：第 5 次连续失败 → 转 blocked + 原因 + 三个恢复动作（不再无限循环）', async () => {
  const t = mkTask({ id: 'sf2', title: '终局卡', status: 'pending' })
  const h = mkContinuableDispatch(mkBoard([t]), {}, mkSpawnFailCtx('permission denied: spawn rejected'))
  for (var i = 1; i <= 5; i++) {
    await h.dispatch.poolCycle(FULL_SID)
    if (t.spawnFails && t.spawnFails.worker && t.spawnFails.worker.retryAt) t.spawnFails.worker.retryAt = new Date(Date.now() - 1000).toISOString()
  }
  assert.equal(t.status, 'blocked', '第 5 次连续失败转 blocked（最大次数）')
  assert.equal(t.claimedBy, null)
  assert.equal(t.spawnFails.worker.count, 5)
  assert.equal(t.spawnFails.worker.retryAt, undefined, 'blocked 态无下次重试点')
  const blk = (t.messages || []).filter(m => m.kind === 'spawn-blocked').pop()
  assert.ok(blk, 'blocked 原因消息在位')
  assert.match(blk.text, /Worker spawn 连续 5 次失败/)
  assert.match(blk.text, /permission denied: spawn rejected/, '原因带最近真实错误文本')
  assert.match(blk.text, /① 重试 spawn：task_update resetToPending/)
  assert.match(blk.text, /② 更换路由：task_update model/)
  assert.match(blk.text, /③ 转主窗口亲办：task_update pipeline=direct/)
  assert.equal(t.escalation, undefined, '刻意不挂 escalation（resetToPending 不清 escalation，挂上会被 pickDispatch 永久跳过）')
  assert.match(t.lastError, /Worker spawn 连续 5 次失败/)
  const lastH = t.history[t.history.length - 1]
  assert.match(lastH.note, /spawn 连续失败 x5\/5，转 blocked 待人工/)
  // blocked 后再跑 cycle：不再派（治理终点，重试风暴终结）——失败计数不增、卡面零新留痕
  const histBefore = t.history.length
  await h.dispatch.poolCycle(FULL_SID)
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(t.spawnFails.worker.count, 5, 'blocked 后失败计数不增（不再 spawn）')
  assert.equal(t.history.length, histBefore, 'blocked 后卡面零新留痕（不再无限循环）')
})
test('spawn 治理③：退避期过后 spawn 成功 → 清连续失败计数（连续语义复位，恢复闭环）', async () => {
  const t = mkTask({ id: 'sf3', title: '恢复卡', status: 'pending' })
  let fail = true
  const h = mkContinuableDispatch(mkBoard([t]), {}, {
    subagents: {
      list: () => ['mock'],
      getProvider: () => ({ inheritsParentContext: false }),
      start: async () => { throw new Error('不该走一次性路径') },
      startContinuable: async () => { if (fail) throw new Error('ECONNREFUSED 127.0.0.1:443'); return { childId: 'child-ok', messageId: 'm1' } },
    },
  })
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(t.spawnFails.worker.count, 1, '先失败一次')
  fail = false
  t.spawnFails.worker.retryAt = new Date(Date.now() - 1000).toISOString() // 退避窗口已过
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(t.status, 'in-progress', '退避期过后重派成功')
  assert.equal(t.claimedBy, 'child-ok')
  assert.equal(t.spawnFails, undefined, 'spawn 成功清空连续失败计数（同 settle 成功臂清 retryCount 口径）')
  // 复位后再失败 → 从 1 重新数（不是接续 2）
  fail = true
  delete h.runs['sf3'] // 模拟 run 结束回收（活跃表清空，卡片可再派）
  t.status = 'pending'; t.claimedBy = null; t.claimedAt = null
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(t.spawnFails.worker.count, 1, '复位后失败从 1 重新计数（连续语义）')
})
test('spawn 治理④：verifier 连续 spawn 失败——退避 + 第 5 次两跳链转 blocked（verifying→in-progress→blocked）', async () => {
  const t = mkTask({ id: 'sf4', title: '验收风暴卡', status: 'verifying' })
  const h = mkContinuableDispatch(mkBoard([t]), {}, {
    subagents: {
      list: () => ['mock'],
      getProvider: () => ({ inheritsParentContext: false }),
      start: async () => { throw new Error('verifier spawn 拒绝：INVALID_API_KEY') },
      startContinuable: async () => { throw new Error('不该走 continuable') },
    },
  })
  for (var i = 1; i <= 4; i++) {
    await h.dispatch.poolCycle(FULL_SID)
    assert.equal(t.status, 'verifying', '第 ' + i + ' 次失败清占位仍在 verifying（未到上限）')
    assert.equal(t.spawnFails.verifier.count, i)
    assert.equal(t.verifierRun, null, 'verifier 占位已清（幂等回收语义不变）')
    assert.ok((t.messages || []).some(m => m.kind === 'spawn-fail' && /INVALID_API_KEY/.test(m.text)), 'verifier 失败详情落卡')
    t.spawnFails.verifier.retryAt = new Date(Date.now() - 1000).toISOString()
  }
  await h.dispatch.poolCycle(FULL_SID) // 第 5 次 → 两跳链 blocked
  assert.equal(t.status, 'blocked', '第 5 次 verifier spawn 失败转 blocked')
  assert.equal(t.verifierRun, null)
  assert.equal(t.spawnFails.verifier.count, 5)
  assert.match(t.lastError, /Verifier spawn 连续 5 次失败/)
  const hops = t.history.map(hh => hh.from + '→' + hh.to)
  assert.ok(hops.indexOf('verifying→in-progress') >= 0, '两跳链第一跳 verifying→in-progress（表上既有边）')
  assert.ok(hops.indexOf('in-progress→blocked') >= 0, '两跳链第二跳 in-progress→blocked（复刻 redispatchStuckVerifier 链）')
  const blk = (t.messages || []).filter(m => m.kind === 'spawn-blocked').pop()
  assert.ok(blk && /Verifier spawn 连续 5 次失败/.test(blk.text) && /① 重试 spawn/.test(blk.text), 'blocked 原因与恢复动作在位')
})
test('spawn 治理⑤（源码级+纯函数）：退避表 15s→30s→60s→120s→封顶 300s + 治理接线在位', async () => {
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  // 纯函数：退避表指数递增 + 封顶
  assert.deepEqual(dispatchMod.SPAWN_BACKOFF_MS, [15000, 30000, 60000, 120000, 300000], '退避表 15s→30s→60s→120s→300s')
  assert.equal(dispatchMod.SPAWN_MAX_FAILS, 5, '最大连续失败 5 次')
  assert.equal(dispatchMod.spawnBackoffMs(1), 15000)
  assert.equal(dispatchMod.spawnBackoffMs(2), 30000)
  assert.equal(dispatchMod.spawnBackoffMs(3), 60000)
  assert.equal(dispatchMod.spawnBackoffMs(4), 120000)
  assert.equal(dispatchMod.spawnBackoffMs(5), 300000, '表内末位 300s')
  assert.equal(dispatchMod.spawnBackoffMs(9), 300000, '超出表长封顶 300s')
  assert.equal(dispatchMod.spawnBackoffMs(0), 15000, '脏值兜底首档')
  // 接线（源码级）：错误详情落卡 + 治理 + 派发闸 + 成功清计数
  assert.match(dsp, /async function pushSpawnFailDetail\(sid, t, role, err, providerName, modelOverride\)/)
  assert.match(dsp, /async function governSpawnRetry\(sid, sp\)/)
  assert.match(dsp, /kind: 'spawn-fail'/)
  assert.match(dsp, /kind: 'spawn-blocked'/)
  assert.match(dsp, /info\.push\('spawn-backoff ' \+ t\.id\)/)
  assert.match(dsp, /info\.push\('spawn-backoff-verify ' \+ t\.id\)/)
  assert.match(dsp, /delete t2\.spawnFails\[sp\.role\]/)
  // 返回值形状纪律：spawn 失败仍 return null（rpc decompose-task/dispatch-task 按 falsy 判败）
  assert.match(dsp, /console\.error\('\[task-board\] spawn ' \+ role \+ ' failed:', String\(e\)\); return null/)
  assert.match(dsp, /console\.error\('\[task-board\] spawn ' \+ role \+ ' failed:', String\(e2\)\); return null/)
})

test('可续跑 Worker⑤：idle 后从子会话 v4 日志读到助手文本 → 走文本通道推进 verifying（真读真日志）', async () => {
  // 子会话日志定位走 os.homedir()（进程内首次调用即缓存），故用临时 HOME + child_process 隔离子进程跑，
  // 不能在主进程改 HOME——同进程的其它用例/真实看板目录都会被带偏。
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tbc-'))
  const frames = [{ type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '## 开发描述\n续跑 Worker 完工\n## 自测情况\nok' }] } } }]
  const chunks = [zlib.zstdCompressSync(Buffer.from(JSON.stringify(frames[0]) + '\n'))]
  fs.mkdirSync(path.join(tmp, '.dsh', 'sessions', 'b1', 'child-ok'), { recursive: true })
  fs.writeFileSync(path.join(tmp, '.dsh', 'sessions', 'b1', 'child-ok', 'session.v4.jsonl.zstd'), Buffer.concat(chunks))
  try {
    // cwd 显式钉到仓库根（PROBE_REPO_ROOT）：锁死「仓库根 CWD 跑探针」回归——import 已绝对锚定，CWD 不再影响解析。
    const child = spawnSync(process.execPath, ['-e', PROBE_CONTINUABLE_SOURCE], { cwd: PROBE_REPO_ROOT, env: Object.assign({}, process.env, { HOME: tmp, USERPROFILE: tmp }), encoding: 'utf8' })
    assert.equal(child.status, 0, 'probe 失败: ' + child.stderr)
    const out = JSON.parse(child.stdout.trim().split('\n').pop())
    assert.equal(out.status, 'verifying')                 // 文本通道：有助手文本 → 正常推进 verifying
    assert.equal(out.continual, true)                     // 走的确实是 continuable 路径
    assert.match(out.deliverable.summary, /续跑 Worker 完工/) // 交付物来自真日志读到的文本（非空完成）
    assert.equal(out.failedFail, 0)                       // 没有走「空文本按失败」的降级臂
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('可续跑 Worker 接线（源码级）：事件订阅走 ctx.effect 回收 + 硬超时 interrupt 留存 + 重派续跑接线', () => {
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  const settleSrc = readFileSync(new URL('../lib/settle.mjs', import.meta.url), 'utf8')
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  const rpcSrc = readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8')
  // ① 双路 spawn：Worker+开关开才走 startContinuable（verifier/hook 不受影响）
  assert.match(dsp, /var useContinuable = role === 'worker' && c\.workerContinuable !== false/)
  assert.match(dsp, /var cs = await subagents\.startContinuable\(\{ provider: providerName, label: req\.label, request: req, signal: req\.signal \}\)/)
  // ② 结算观测：agent/status 订阅 + running→idle + rec.ran 二次守卫 + effect 回收
  assert.match(dsp, /ctx\.effect\(function \(\) \{ return ctx\.on\('agent\/status', settle\.onAgentStatus\) \}\)/)
  assert.match(settleSrc, /if \(status !== 'idle' && status !== 'running'\) return/) // running 事件必须放行（rec.ran 的唯一来源）
  assert.match(settleSrc, /if \(status === 'running'\) \{ rec\.ran = true; return \}/)
  assert.match(settleSrc, /if \(!rec\.ran \|\| rec\.settled\) return/)
  assert.match(settleSrc, /await settleRun\(sid, rec, \{ output: \[\{ type: 'text', text: text \}\], stopReason: text\.trim\(\) \? 'completed' : 'error' \}, null\)/)
  // ③ 卡2 Step1：硬超时/失败结算对 continuable 子会话改 interrupt（留存不销毁），一次性仍 dispose；
  //    authority 形状取 dsh-subagent 的 SubagentInterruptAuthority，interrupt 异常被吞进 resumeBlocked 不阻断结算。
  assert.match(settleSrc, /async function endContinuable\(sid, rec\) \{/)
  assert.match(settleSrc, /subagents\.interrupt\(rec\.childId, \{ kind: 'ancestor', agent: parent \}\)/)
  assert.match(settleSrc, /if \(rec\.continuable\) await endContinuable\(sid, rec\)\s*\n\s*else await rec\.run\.dispose\(\)/)
  assert.match(settleSrc, /rec\.resumeBlocked = true/)
  assert.match(dsp, /withTimeout\(abortableP, hardMs, rec\.role \+ ':' \+ t\.id\)/)
  // ④ 文本兜底复用 usage.mjs 现成读取器（与 agent-activity 同一套日志定位/分帧）+ 续跑基线（只认本轮新写字节）
  assert.match(settleSrc, /var log = findRunLog\(childId, sessionsRoot\)/)
  assert.match(settleSrc, /var buf = readLogBytes\(log, tail\)/)
  assert.match(settleSrc, /childSessionOutput\(rec\.childId, rec\.baselineBytes\)/)
  assert.match(dsp, /baselineBytes: logSizeOf\(childId\)/)
  // ⑤ 卡2 Step2/Step3：重派续跑接线（sendMessage 冷复活 + 薄框架断点续跑指令 + runs[] 续跑记录 +
  //    失败回退 fresh spawn）+ 三连败计数不受续跑影响（续跑同样走 settleWorker 的 retryCount 口径）
  assert.match(dsp, /await subagents\.sendMessage\(parent, childId, \[\{ type: 'text', text: text \}\], \{ signal: makeSignal\(\) \}\)/)
  assert.match(dsp, /【断点续跑】你之前执行此任务被中断（第 ' \+ attempt \+ ' 次尝试）/)
  assert.match(dsp, /await recordRunHistory\(sid, t\.id, 'worker', childId, origModel, c\.hardTimeoutMin, true, true, '', \(core\.TASK_SIZES\.indexOf\(t && t\.size\) >= 0 \? t\.size : 'standard'\)\)/) // 续跑留档同带力度档位（task-mvneq4mw）+ 续跑行 model 补齐（task-mvowb2hc 洞②）
  assert.match(dsp, /if \(sp\.role === 'worker' && c\.workerContinuable !== false\) \{/)
  assert.match(dsp, /kind: 'resume-fallback'/)
  assert.match(dsp, /if \(r\.continuable !== true \|\| r\.noResume === true\) return ''/) // 续跑资格：一次性 run/已标 noResume 一律不够格
  assert.match(dsp, /if \(r\.outcome !== 'timeout\/error' && r\.outcome !== 'incomplete'\) return ''/) // 只续「超时/失败」的断点
  // ⑥ 板级开关三件套（cfg 兜底 / normalizeBoard 补缺省 / seed 初值 / set-board-config 白名单 / get-tasks 透出）
  assert.match(coreSrc, /workerContinuable: d\.workerContinuable !== false/)
  assert.match(coreSrc, /if \(typeof d\.workerContinuable !== 'boolean'\) d\.workerContinuable = true/)
  assert.match(coreSrc, /epicSplit: true, workerContinuable: true, verifyUserGuide: true(, probeEnabled: true, probeIntervalMin: \d+)?, minWorkers: 1/) // seed 缺省开；probe 字段随 task-mvoulhm7 插入 verifyUserGuide 与 minWorkers 之间（断言容忍新旧两种形态）
  assert.match(rpcSrc, /else if \(args\.key === 'workerContinuable'\) d\.workerContinuable = !!args\.value/)
  assert.match(rpcSrc, /d\.workerContinuable = cfg\(d\)\.workerContinuable/)
  // ⑦ 手动终止/活动查询对 continuable rec 不炸（id 统一取 rec.id，dispose 分路）
  assert.match(rpcSrc, /try \{ if \(rec\.run\) await rec\.run\.dispose\(\) \} catch \(_\) \{\}/)
  // ⑧ 卸载清理对 continuable rec 不炸（判空 + 立 settled 旗 + 原位清空）
  assert.match(dsp, /if \(r0 && r0\.run\) r0\.run\.dispose\(\); if \(r0\) r0\.settled = true/)
})

test('可续跑 Worker⑥：插件卸载清理对 continuable rec 不炸且清空表（真跑 disposer）', async () => {
  const t = mkTask({ id: 'w7', title: '卸载卡', status: 'pending' })
  const teardown = []
  const h = mkContinuableDispatch(mkBoard([t]), {}, { effect: function (f) { var d = f(); teardown.push(d); return function () { if (typeof d === 'function') d() } } })
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(typeof h.runs['w7'], 'object') // 派发后有活跃 rec
  for (const fn of teardown) if (typeof fn === 'function') fn() // 模拟插件停止：跑 ctx.effect 的 disposer
  assert.equal(h.runs['w7'], undefined)       // 原位清空（旧引用看不到残留 rec）
  assert.equal(t.status, 'in-progress')       // 清理只放行结算，不擅自推进任务状态
})

// ===== 可续跑 Worker（task-muw5h2ps 卡2）：硬超时 interrupt + 重派冷复活续跑 + 失败回退 fresh spawn =====
// 观察口径：真跑 poolCycle（真 spawnOneShot / 真 tryResumeWorker）+ 真事件通道（agent/status）+ 卡上留档
// （t.runs/结局）——不断言实现细节，断言「谁被调了、任务变成什么样」。
// 断言①～⑤ 对应卡2 三条 Step：①硬超时→interrupt 留存（不 dispose）；②重派 sendMessage 续跑（不 spawn 新 Worker）；
// ③续跑失败回退 fresh spawn + 任务消息留说明；④interrupt 失败不卡死且重派回退；⑤回退开关下一次性路径零变化。
test('可续跑 Worker⑦（卡2①）：硬超时 → interrupt 留存（不 dispose），任务回 pending 且 run 留「continuable+超时」结局', async () => {
  const parent = { id: FULL_SID }
  const calls = { interrupt: [] }
  let disposed = 0
  const t = mkTask({ id: 'r1', title: '超时卡', status: 'pending' })
  const h = mkContinuableDispatch(mkBoard([t]), {
    rootForSession: () => parent,
    // 硬超时臂：直接拒绝（等价 withTimeout 到期）——走的是与真实到期逐字相同的失败结算
    withTimeout: () => Promise.reject(new Error('timeout: worker:r1 after 120min')),
  }, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      start: async () => ({ id: 'run-1', result: new Promise(function () {}), dispose: async function () { disposed++ } }),
      startContinuable: async () => ({ childId: 'child-abc', messageId: 'msg-1' }),
      interrupt: (id, auth) => calls.interrupt.push({ id: id, auth: auth }),
    },
  })
  await h.dispatch.poolCycle(FULL_SID)
  await flush(); await flush(); await flush()
  // ① 硬超时收尾 = interrupt（子会话 idle 留存，等重派冷复活），不是销毁/丢弃
  assert.equal(calls.interrupt.length, 1)
  assert.equal(calls.interrupt[0].id, 'child-abc')
  // authority 形状 = dsh-subagent 的 SubagentInterruptAuthority：{kind:'ancestor', agent: 活的直接父 Agent}
  assert.deepEqual(calls.interrupt[0].auth, { kind: 'ancestor', agent: parent })
  assert.equal(disposed, 0)                    // continuable 路径绝不 dispose（rec 也没有 run）
  // 任务侧语义与现状一致：失败结算 → 回 pending 重排、count +1
  assert.equal(t.status, 'pending')
  assert.equal(t.retryCount, 1)
  assert.equal(t.claimedBy, null)
  assert.equal(h.runs['r1'], undefined)        // 结算即摘除活跃表项
  // runs 留档是续跑资格的唯一依据：continuable + timeout/error（首派不带 resume 标记）
  const last = t.runs[t.runs.length - 1]
  assert.equal(last.outcome, 'timeout/error')
  assert.equal(last.continuable, true)
  assert.equal(last.resume, undefined)
  assert.equal(last.noResume, undefined)
})

test('可续跑 Worker⑧（卡2②）：重派命中续跑 → sendMessage 冷复活（零新 spawn），指令含「断点续跑/第 2 次尝试」，runs[] 追加 resume 记录', async () => {
  const parent = { id: FULL_SID }
  const sent = []
  const spawned = []
  // 上次 continuable Worker run 结局=超时（形状即⑦那条路径产生的真实留档）
  const t = mkTask({ id: 'r2', title: '续跑卡', status: 'pending', runs: [{ role: 'worker', id: 'child-old', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'timeout/error', hardMin: 120, continuable: true }] })
  const h = mkContinuableDispatch(mkBoard([t]), { rootForSession: () => parent }, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      start: async () => { spawned.push('one-shot'); return { id: 'run-1', result: new Promise(function () {}), dispose: async function () {} } },
      startContinuable: async () => { spawned.push('continuable'); return { childId: 'child-new', messageId: 'msg-1' } },
      sendMessage: async (sender, targetId, content, options) => { sent.push({ sender: sender, targetId: targetId, content: content, options: options }); return 'msg-2' },
    },
  })
  await h.dispatch.poolCycle(FULL_SID)
  // ② 发的是续跑指令，目标是上次那个子会话
  assert.equal(sent.length, 1)
  assert.equal(sent[0].sender, parent)                       // sender = 活的直接父 Agent（服务端按邻接校验）
  assert.equal(sent[0].targetId, 'child-old')
  const txt = sent[0].content[0].text
  assert.match(txt, /【断点续跑】/)
  assert.match(txt, /第 2 次尝试/)                            // N = 已有 Worker run 数(1) + 本次
  assert.match(txt, /git status\/diff/)                       // 先盘点工作树
  assert.match(txt, /从断点继续/)
  assert.match(txt, /任务契约与验收标准见上文历史/)
  assert.match(txt, /board_report escalate/)                  // 吃不准就上报
  assert.ok(sent[0].options && sent[0].options.signal, 'sendMessage 选项形态必须是 SubagentSendMessageOptions { signal }')
  assert.deepEqual(spawned, [])                               // 零新 spawn（两条 spawn 路都没进）
  // 任务侧：占位 claim 换成真实 childId；活跃 rec 重新挂上（turn 结算仍靠 agent/status 事件）
  assert.equal(t.status, 'in-progress')
  assert.equal(t.claimedBy, 'child-old')
  const rec = h.runs['r2']
  assert.equal(rec.childId, 'child-old'); assert.equal(rec.continuable, true); assert.equal(rec.resumed, true)
  assert.equal(rec.ran, false); assert.equal(rec.settled, false)
  assert.equal(typeof rec.baselineBytes, 'number')             // 续跑基线（只认本轮新写字节）
  // runs[] 追加一条续跑记录：role=worker / id=childId（同一会话）/ resume 标记
  const last = t.runs[t.runs.length - 1]
  assert.equal(last.role, 'worker'); assert.equal(last.id, 'child-old')
  assert.equal(last.resume, true); assert.equal(last.continuable, true); assert.equal(last.outcome, 'running')
  // 续跑轮同样能被事件结算（与首派同一条通道）：running→idle（本环境读不到子会话日志 → 走「空文本按失败」）
  h.listeners[0].fn({ agent: { session: { id: 'child-old' } }, status: 'running' })
  assert.equal(h.runs['r2'].ran, true)
  h.listeners[0].fn({ agent: { session: { id: 'child-old' } }, status: 'idle' })
  await flush(); await flush()
  assert.equal(t.status, 'pending')                            // 续跑也算一次尝试：失败照常重排
  assert.equal(t.retryCount, 1)                                // 三连败计数口径不受续跑影响（Step3）
  assert.equal(h.runs['r2'], undefined)
  assert.equal(t.runs[t.runs.length - 1].outcome, 'incomplete') // 续跑轮结局落档（下一轮仍够格续跑）
})

test('可续跑 Worker⑨（卡2③）：续跑失败（NOT_RESUMABLE）→ 回退 fresh spawn，任务消息留一行说明并随首条 prompt 注入', async () => {
  const parent = { id: FULL_SID }
  const sent = []
  const prompts = []
  const t = mkTask({ id: 'r3', title: '回退卡', status: 'pending', runs: [{ role: 'worker', id: 'child-dead', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'incomplete', hardMin: 120, continuable: true }] })
  const h = mkContinuableDispatch(mkBoard([t]), { rootForSession: () => parent }, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      start: async () => { throw new Error('不该走一次性路径') },
      startContinuable: async (spec) => { prompts.push(spec.request.prompt[0].text); return { childId: 'child-new', messageId: 'msg-1' } },
      sendMessage: async (sender, targetId) => { sent.push(targetId); throw new Error('subagent/not-resumable') },
    },
  })
  await h.dispatch.poolCycle(FULL_SID)
  assert.deepEqual(sent, ['child-dead'])        // 确实先试了续跑（冷复活失败）
  assert.equal(prompts.length, 1)               // 失败 → 回退 fresh spawn（全新 Worker）
  assert.equal(t.claimedBy, 'child-new')
  // 任务消息里留一行说明（详情页可见）
  const note = (t.messages || []).find((m) => m.kind === 'resume-fallback')
  assert.ok(note, '续跑回退必须留说明')
  assert.match(note.text, /断点续跑不可用/)
  assert.match(note.text, /not-resumable/)      // 原因带出，可追溯
  // 说明写在 spawn **之前**：新 Worker 的首条 prompt 里就能看到（否则「留一行说明」只是给人事后翻账）
  assert.match(prompts[0], /### \[resume-fallback\]/)
  assert.match(prompts[0], /断点续跑不可用/)
})

test('可续跑 Worker⑩（卡2④）：interrupt 失败 → 结算不卡死（照常回 pending）且 run 标 noResume，重派直接 fresh spawn 不空唤醒', async () => {
  const parent = { id: FULL_SID }
  const sent = []
  const spawned = []
  let timeouts = 0
  const t = mkTask({ id: 'r4', title: '打断失败卡', status: 'pending' })
  const h = mkContinuableDispatch(mkBoard([t]), {
    rootForSession: () => parent,
    // 只有第一轮的硬超时臂到期（第二轮让它永不落定，便于断言「重派后停在 in-progress」）
    withTimeout: () => { timeouts++; return timeouts === 1 ? Promise.reject(new Error('timeout: worker:r4 after 120min')) : new Promise(function () {}) },
  }, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      start: async () => { throw new Error('不该走一次性路径') },
      startContinuable: async () => { spawned.push('spawn'); return { childId: 'child-' + spawned.length, messageId: 'm' } },
      interrupt: () => { throw new Error('UNAUTHORIZED: 会话已死') },
      sendMessage: async (sender, targetId) => { sent.push(targetId); return 'msg' },
    },
  })
  await h.dispatch.poolCycle(FULL_SID)
  await flush(); await flush(); await flush()
  // 第一轮：正常首派（continuable 路径）→ 硬超时结算 → interrupt 抛错被吞进结算（不抛穿 poolCycle、
  // 不阻断状态机）：任务照常回 pending 重排
  assert.deepEqual(spawned, ['spawn'])          // 首派确实走了 continuable 路径
  assert.equal(t.status, 'pending')
  assert.equal(t.retryCount, 1)
  const first = t.runs[t.runs.length - 1]
  assert.equal(first.outcome, 'timeout/error')
  assert.equal(first.noResume, true)            // 子会话不可信 → 该 run 失去续跑资格
  // 重派：noResume → 不回空唤醒，直接 fresh spawn（回退路径）
  await h.dispatch.poolCycle(FULL_SID)
  assert.deepEqual(sent, [])                    // 零 sendMessage（不空唤醒）
  assert.deepEqual(spawned, ['spawn', 'spawn']) // 本轮恰好一次 fresh spawn
  assert.equal(t.status, 'in-progress')
  assert.equal(t.claimedBy, 'child-2')
})

test('可续跑 Worker⑪（卡2⑤）：workerContinuable=false → 续跑机制整体短路（零 sendMessage/零冷复活），一次性 dispose 兜底不变（task-mv8wuznb 起结算补停 interrupt 一枪）', async () => {
  const parent = { id: FULL_SID }
  const sent = []
  const interrupted = []
  let disposed = 0
  // 即使卡上留着「continuable + 超时失败」的 run，开关关掉也必须零续跑（门禁在开关，不在 run 标记）
  const t = mkTask({ id: 'r5', title: '回退开关卡', status: 'pending', runs: [{ role: 'worker', id: 'child-old', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'timeout/error', hardMin: 120, continuable: true }] })
  const board = Object.assign(mkBoard([t]), { workerContinuable: false })
  const h = mkContinuableDispatch(board, { rootForSession: () => parent }, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      start: async () => ({ id: 'run-1', result: Promise.reject(new Error('boom')), dispose: async function () { disposed++ } }),
      startContinuable: async () => { throw new Error('开关关：不该走 continuable') },
      sendMessage: async (sender, targetId) => { sent.push(targetId); return 'msg' },
      interrupt: (id) => { interrupted.push(id) },
    },
  })
  await h.dispatch.poolCycle(FULL_SID)
  for (let i = 0; i < 4; i++) await flush()
  assert.deepEqual(sent, [])                    // 零冷复活
  // task-mv8wuznb 语义修订：一次性 run 结算落定后主动 interrupt 子会话（「结算即销毁」的补停，
  // 堵「结算≠停止」空转洞——实证 verifier 落账后空转 8h）。这枪是销毁收尾，与续跑机制的
  // 「interrupt 留存」（endContinuable，打断 turn 留会话）语义相反、互不干扰。
  assert.deepEqual(interrupted, ['run-1'])       // 一次性结算补停恰一枪（dispose 之外的增量）
  assert.ok(disposed >= 1)                      // 旧兜底照旧（run.dispose）
  assert.equal(t.status, 'pending')             // 失败结算语义不变
  assert.equal(t.retryCount, 1)
  assert.equal(h.runs['r5'], undefined)
  const last = t.runs[t.runs.length - 1]
  assert.equal(last.continuable, undefined)     // 一次性 run 不留 continuable 标记 → 天然不可续跑
  assert.equal(last.outcome, 'timeout/error')
})

// 子进程探针（卡2 续跑基线护栏）：真建 v4 日志 → 真续跑 → 区分「续跑轮没产出（旧文本不得冒充交付物）」
// 与「续跑轮真产出（正常推进 verifying）」。必须子进程：findRunLog 走 os.homedir() 且进程内首次调用即缓存。
// CWD 解耦（task-mvr44r4m）：相对导入改为头部注入的 PROBE_LIB_DISPATCH file:// 绝对 URL（import.meta.url 换算），与 CWD 无关。
const PROBE_RESUME_BASELINE_SOURCE = `
const fs = await import('node:fs')
const path = await import('node:path')
const zlib = await import('node:zlib')
const { createDispatch } = await import(${JSON.stringify(PROBE_LIB_DISPATCH)})
const SID = 'session-test-0000-0000-000000000000'
const childId = 'child-old'
const logDir = path.join(process.env.HOME, '.dsh', 'sessions', 'b1', childId)
fs.mkdirSync(logDir, { recursive: true })
const logPath = path.join(logDir, 'session.v4.jsonl.zstd')
function frame(text) { return zlib.zstdCompressSync(Buffer.from(JSON.stringify({ type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: text }] } } }) + '\\n')) }
fs.writeFileSync(logPath, frame('## 开发描述\\n上一轮（被中断那次）的残留文本，绝不能被当成续跑轮的交付物'))
const listeners = []
const runs = {}
const sent = []
const ctx = {
  fs: {}, get: () => null, timer: null,
  effect: function (f) { var d = f(); return function () { if (typeof d === 'function') d() } },
  on: function (n, f) { listeners.push(f); return function () {} },
  subagents: {
    list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
    start: async () => ({ id: 'run-1', result: new Promise(() => {}), dispose: async () => {} }),
    startContinuable: async () => ({ childId: 'child-x', messageId: 'm' }),
    sendMessage: async (sender, target) => { sent.push(target); return 'm2' },
    interrupt: () => {},
  },
}
const t = { id: 'w9', title: '续跑基线卡', description: '', status: 'pending', priority: 'medium', tags: [], parentId: null, assignMode: 'auto', assignee: null, context: { instructions: '' }, acceptance: '', dependsOn: [], pipeline: 'full', claimedBy: null, claimedAt: null, createdAt: '2026-01-01T00:00:00Z', resolvedAt: null, history: [], messages: [], runs: [{ role: 'worker', id: childId, at: '2026-01-01T00:00:00Z', model: '', outcome: 'timeout/error', hardMin: 120, continuable: true }] }
const board = { version: 11, ownerSession: SID, boardMode: 'auto', maxWorkers: 3, tasks: [t] }
const d = createDispatch(ctx, { knownSessions: {}, dispatchedEver: {}, badModels: {}, teamModeCache: {}, activeRuns: { [SID]: runs } }, {
  rt: async () => board, wt: async () => {}, mutateLocked: async (s, f) => f(board), kickCycle: () => {}, rootForSession: () => ({ id: SID }),
  withTimeout: () => new Promise(() => {}), runsFor: () => runs, feedbackOn: () => true, pushSysNote: () => {}, maybeNotify: () => {}, notifyTaskDone: () => {},
})
const idle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)) }
// 第一轮：冷复活后「一个字都没产出」（日志无新字节）→ 必须按失败重排，不许拿残留文本推进 verifying
await d.poolCycle(SID)
listeners[0]({ agent: { session: { id: childId } }, status: 'running' })
listeners[0]({ agent: { session: { id: childId } }, status: 'idle' })
await idle()
const stale = { status: t.status, retryCount: t.retryCount || 0, deliverable: t.deliverable || null }
// 第二轮：真追加一帧（续跑轮真产出）→ 正常推进 verifying，交付物取自**新**文本
await d.poolCycle(SID)
fs.appendFileSync(logPath, frame('## 开发描述\\n续跑轮的新交付物\\n## 自测情况\\nok'))
listeners[0]({ agent: { session: { id: childId } }, status: 'running' })
listeners[0]({ agent: { session: { id: childId } }, status: 'idle' })
await idle()
console.log(JSON.stringify({ stale: stale, ok: { status: t.status, deliverable: t.deliverable || null }, sent: sent }))
`

test('可续跑 Worker⑫（卡2 续跑基线）：续跑轮没产出 → 残留旧文本不得冒充交付物（按失败重排）；真产出 → 正常推进 verifying', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tbc2-'))
  try {
    // cwd 显式钉到仓库根（PROBE_REPO_ROOT）：锁死「仓库根 CWD 跑探针」回归——import 已绝对锚定，CWD 不再影响解析。
    const child = spawnSync(process.execPath, ['-e', PROBE_RESUME_BASELINE_SOURCE], { cwd: PROBE_REPO_ROOT, env: Object.assign({}, process.env, { HOME: tmp, USERPROFILE: tmp }), encoding: 'utf8' })
    assert.equal(child.status, 0, 'probe 失败: ' + child.stderr)
    const out = JSON.parse(child.stdout.trim().split('\n').pop())
    assert.deepEqual(out.sent, ['child-old', 'child-old'])   // 两轮都是真续跑（sendMessage 冷复活）
    // 第一轮：日志里明明有完整的分段格式文本，但那是上一轮的残留 → 只认基线之后的新字节 → 空文本按失败
    assert.equal(out.stale.status, 'pending')
    assert.equal(out.stale.retryCount, 1)
    assert.equal(out.stale.deliverable, null)
    // 第二轮：基线之后真追加了一帧 → 正常走文本通道推进 verifying，交付物取新文本
    assert.equal(out.ok.status, 'verifying')
    assert.match(out.ok.deliverable.summary, /续跑轮的新交付物/)
    assert.doesNotMatch(out.ok.deliverable.summary, /残留文本/)
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('可续跑 Worker⑬（卡2 手动终止臂）：终止 continuable run → interrupt 留存（零 dispose），任务回 pending 且关 run 结局 terminated（不留续跑资格）', async () => {
  const parent = { id: FULL_SID }
  const calls = { interrupt: [] }
  const closed = []
  const t = mkTask({ id: 'mt1', title: '手动终止卡', status: 'in-progress', claimedBy: 'child-live', runs: [{ role: 'worker', id: 'child-live', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'running', hardMin: 120, continuable: true }] })
  const board = mkBoard([t])
  // 活跃 rec：continuable 形态（无 run，只能 interrupt）
  const runs = { mt1: { id: 'child-live', childId: 'child-live', continuable: true, ran: true, run: null, role: 'worker', taskId: 'mt1', startedAt: Date.now(), model: '', settled: false } }
  const h = mkRpcHandlers(board, {
    rootForSession: () => parent, runsFor: () => runs,
    // 手动终止 run 关账（task-mv1pqy27）：与生产 dispatch.closeRunHistory 同口径，只关 outcome==='running' 的条目
    closeRunHistory: async (sid, taskId, runId, outcome) => { closed.push({ taskId: taskId, runId: runId, outcome: outcome }); var tt = board.tasks.find(function (x) { return x.id === taskId }); if (tt && Array.isArray(tt.runs)) { var rr = tt.runs[tt.runs.length - 1]; if (rr && rr.id === runId && rr.outcome === 'running') { rr.outcome = outcome; rr.endedAt = '2026-01-01T00:00:01Z' } } }
  }, { subagents: { interrupt: (id, auth) => calls.interrupt.push({ id: id, auth: auth }) } })
  const r = await h['terminate-agent']({ taskId: 'mt1' })
  assert.equal(r.ok, true); assert.equal(r.terminated, 'worker:mt1')
  // 终止 = interrupt 留存（不是 dispose）：authority 形状同硬超时臂
  assert.deepEqual(calls.interrupt, [{ id: 'child-live', auth: { kind: 'ancestor', agent: parent } }])
  assert.equal(runs.mt1, undefined)                 // 活跃表摘除（结算通道随之关闭，不会被 idle 事件误结算）
  assert.equal(t.status, 'pending'); assert.equal(t.claimedBy, null) // 既有语义：重新排队
  // 关 run 结局 terminated（与状态无关，task-mv1pqy27）：terminated 不满足 resumeTarget 续跑判据 → 仍不留续跑资格
  assert.deepEqual(closed, [{ taskId: 'mt1', runId: 'child-live', outcome: 'terminated' }])
  assert.equal(t.runs[t.runs.length - 1].outcome, 'terminated')
})

// ===== 直接子代理生命周期（task-mwogdzfd）：inactive 停泊额度释放 + 复用标签关联 + 已投递/已启动 =====
// 宿主契约锚（dsh-subagent ActivationPool，npm 安装面源码实证）：active child limit 的槽位在
// materialize（创建/冷复活）时占用、finishDisposal 才释放；interrupt 对本地 activation 只是
// cancel({keepInbox:true})——停 turn 不释放槽位。主窗口实证：8 个 inactive 旧子代理逐个
// interrupt_agent 后新建仍报 subagent limit reached (active child limit: 8)。宿主服务面提供
// drainChildren(parent, childIds)（释放指定 resident 直接子代，absent 目标 no-op）——插件侧修法：
// ① 永不续跑的 continuable 停泊子会话整批 drain 释放（poolCycle 心跳扫描 + spawn 撞额度满 eager
// 触发 + 续跑前清场升级）；② 复用（续跑）与首派 rec 同式 label 关联当前任务；③ sendMessage /
// start 返回的 messageId 是投递回执（≠已启动），poolStatus 透出 delivered/running 二态。
test('子代理生命周期①（额度回收）：poolCycle 心跳释放「永不续跑」的停泊子会话（续跑目标/在途不误伤），幂等不重放', async () => {
  const parent = { id: FULL_SID }
  const drains = []
  const interrupts = []
  // 四形态覆盖：已落定卡（child-a）/ 被更新 run 取代的停泊残影（child-b1）/ noResume 失格（child-c）
  // → 三者释放；续跑目标（child-b2，resumeTarget 命中）与在途活跃 rec（child-d）→ 保留。
  const tA = mkTask({ id: 'qa', title: '已落定卡', status: 'resolved', runs: [{ role: 'worker', id: 'child-a', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'completed', hardMin: 120, continuable: true }] })
  const tB = mkTask({ id: 'qb', title: '续跑目标卡', status: 'pending', runs: [
    { role: 'worker', id: 'child-b1', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'timeout/error', hardMin: 120, continuable: true },
    { role: 'worker', id: 'child-b2', at: '2026-01-01T00:00:01.000Z', model: '', outcome: 'timeout/error', hardMin: 120, continuable: true }] })
  const tC = mkTask({ id: 'qc', title: '失格卡', status: 'pending', runs: [{ role: 'worker', id: 'child-c', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'timeout/error', hardMin: 120, continuable: true, noResume: true }] })
  const tD = mkTask({ id: 'qd', title: '在途卡', status: 'in-progress', claimedBy: 'child-d', runs: [{ role: 'worker', id: 'child-d', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'running', hardMin: 120, continuable: true }] })
  const board = Object.assign(mkBoard([tA, tB, tC, tD]), { boardMode: 'manual' }) // manual：pending 卡不派发，隔离回收扫描本身
  const h = mkContinuableDispatch(board, { rootForSession: () => parent }, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      start: async () => ({ id: 'run-1', result: new Promise(function () {}), dispose: async function () {} }),
      startContinuable: async () => ({ childId: 'child-x', messageId: 'm' }),
      sendMessage: async () => 'm',
      interrupt: (id) => { interrupts.push(id) },
      drainChildren: async (p, ids) => { drains.push({ parent: p, ids: ids.slice() }); return undefined },
    },
  })
  // 在途活跃 rec（runs 表键=任务 id）：child-d 有 rec 在跑 → 清扫的 live 集合必须放它过
  h.runs['qd'] = { id: 'child-d', childId: 'child-d', continuable: true, ran: true, run: null, role: 'worker', taskId: 'qd', startedAt: Date.now(), model: '', settled: false }
  await h.dispatch.poolCycle(FULL_SID)
  await flush()
  // 恰好一批：child-a（已落定）+ child-b1（被取代）+ child-c（noResume 失格）；child-b2（续跑目标）/ child-d（在途）不在
  assert.equal(drains.length, 1, '心跳扫描恰一批 drainChildren')
  assert.deepEqual(drains[0].ids.slice().sort(), ['child-a', 'child-b1', 'child-c'])
  assert.equal(drains[0].parent, parent)                 // 授权形状：活的直接父 Agent（宿主邻接校验同款）
  assert.deepEqual(interrupts, [])                       // 新宿主面：释放走 drain，不打 interrupt
  // 幂等（内存账 state.parkedDrained）：第二轮心跳零重放
  await h.dispatch.poolCycle(FULL_SID)
  await flush()
  assert.equal(drains.length, 1)
  // 状态零扰动：四张卡的卡面字段原样（回收纯释放，不碰状态机）
  assert.equal(tA.status, 'resolved'); assert.equal(tB.status, 'pending')
  assert.equal(tC.status, 'pending'); assert.equal(tD.status, 'in-progress')
  assert.equal(tD.claimedBy, 'child-d')
})

// 驳回修复（task-mwogdzfd 二轮）：已落定卡若末条 worker run 是 continuable + timeout/error|incomplete
// （resumeTarget 命中形态——可达链：worker 硬超时/失败留档 outcome='timeout/error'（continuable 保持
// true）→ 卡随后落定 resolved/cancelled/archived），protect 分支曾先于 settled 判定执行 → 该停泊残影
// 被永久跳过释放。修法：只有未落定卡的续跑目标才受 protect；落定卡整批释放（与 702-705 行注释口径
// 对齐）。三形态取 Verifier 独立探针 B 原样：resolved+timeout/error / cancelled+timeout/error /
// archived+incomplete。
test('子代理生命周期①b（落定卡×续跑形态回收）：resolved/cancelled/archived 的 continuable 可续跑末条 run 也整批释放；未落定卡续跑目标保护不回归', async () => {
  const parent = { id: FULL_SID }
  const drains = []
  const interrupts = []
  const tR = mkTask({ id: 'pa', title: '落定resolved卡', status: 'resolved', runs: [{ role: 'worker', id: 'child-pr', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'timeout/error', hardMin: 120, continuable: true }] })
  const tC = mkTask({ id: 'pb', title: '落定cancelled卡', status: 'cancelled', runs: [{ role: 'worker', id: 'child-pc', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'timeout/error', hardMin: 120, continuable: true }] })
  const tA = mkTask({ id: 'pc', title: '落定archived卡', status: 'archived', runs: [{ role: 'worker', id: 'child-pa', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'incomplete', hardMin: 120, continuable: true }] })
  // 对照组：未落定 pending 卡的续跑目标（resumeTarget 命中自己）→ protect 仍生效，保留不释放
  const tU = mkTask({ id: 'pd', title: '未落定续跑目标卡', status: 'pending', runs: [{ role: 'worker', id: 'child-pu', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'timeout/error', hardMin: 120, continuable: true }] })
  const board = Object.assign(mkBoard([tR, tC, tA, tU]), { boardMode: 'manual' }) // manual：pending 卡不派发，隔离回收扫描本身
  const h = mkContinuableDispatch(board, { rootForSession: () => parent }, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      start: async () => ({ id: 'run-1', result: new Promise(function () {}), dispose: async function () {} }),
      startContinuable: async () => ({ childId: 'child-x', messageId: 'm' }),
      sendMessage: async () => 'm',
      interrupt: (id) => { interrupts.push(id) },
      drainChildren: async (p, ids) => { drains.push({ parent: p, ids: ids.slice() }); return undefined },
    },
  })
  await h.dispatch.poolCycle(FULL_SID)
  await flush()
  // 三张落定卡整批释放（含 resumeTarget 命中自己的续跑形态——落定即永不续跑）；child-pu（未落定续跑目标）不在
  assert.equal(drains.length, 1, '落定卡×续跑形态恰触发一批 drainChildren（修复前此形态零释放）')
  assert.deepEqual(drains[0].ids.slice().sort(), ['child-pa', 'child-pc', 'child-pr'])
  assert.equal(drains[0].parent, parent)
  assert.deepEqual(interrupts, [])
  // 对照不回归：未落定卡的续跑目标未被收进释放集（protect 分支对未落定卡照常生效）
  assert.equal(tU.status, 'pending')
  // 幂等：第二轮心跳零重放
  await h.dispatch.poolCycle(FULL_SID)
  await flush()
  assert.equal(drains.length, 1)
  // 状态零扰动：落定卡不被翻转（回收纯释放，不碰状态机）
  assert.equal(tR.status, 'resolved'); assert.equal(tC.status, 'cancelled'); assert.equal(tA.status, 'archived')
})

test('子代理生命周期②（老宿主零回归）：无 drainChildren 且无任何 Activation 句柄 → 清扫整体短路（零 drain 零 interrupt 零异常），既有行为逐字不变', async () => {
  const interrupts = []
  const tA = mkTask({ id: 'oa', title: '已落定卡', status: 'resolved', runs: [{ role: 'worker', id: 'child-oa', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'completed', hardMin: 120, continuable: true }] })
  const tB = mkTask({ id: 'ob', title: '停泊卡', status: 'pending', runs: [{ role: 'worker', id: 'child-ob', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'timeout/error', hardMin: 120, continuable: true }] })
  const board = Object.assign(mkBoard([tA, tB]), { boardMode: 'manual' })
  const h = mkContinuableDispatch(board, {}, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      start: async () => ({ id: 'run-1', result: new Promise(function () {}), dispose: async function () {} }),
      startContinuable: async () => ({ childId: 'child-x', messageId: 'm' }),
      sendMessage: async () => 'm',
      interrupt: (id) => { interrupts.push(id) },          // 老宿主面：只有 interrupt（无 drainChildren）
    },
  })
  await h.dispatch.poolCycle(FULL_SID)
  await flush()
  // 清扫对停泊子会话不打 interrupt（interrupt 不释放额度，打了也没用）——只静默跳过
  assert.deepEqual(interrupts, [])
  assert.equal(tA.status, 'resolved'); assert.equal(tB.status, 'pending')
})

test('子代理生命周期②c（rc.5 Activation 回收）：无 drainChildren 时，永不续跑 child 精确 dispose 恰一次；续跑目标/活跃 run 不误伤', async () => {
  const parent = { id: FULL_SID }
  const disposes = []
  const treeDrains = []
  const interrupts = []
  const t = mkTask({ id: 'rc5-act', title: 'Activation 回收卡', status: 'in-progress', claimedBy: 'spawn-pending' })
  const board = Object.assign(mkBoard([t]), { boardMode: 'manual' }) // 隔离回收扫描，不触发续跑/新派发
  const h = mkContinuableDispatch(board, { rootForSession: () => parent }, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      startActivation: async () => ({
        childId: 'child-rc5', messageId: 'm-rc5', result: new Promise(function () {}),
        dispose: async () => { disposes.push('child-rc5') },
      }),
      interrupt: (id) => { interrupts.push(id) },
      drainDescendants: async () => { treeDrains.push('root') },
    },
  })
  const rec = await h.dispatch.spawnOneShot(FULL_SID, t, 'worker')
  assert.ok(rec && rec.act, 'startActivation 句柄随 rec 留存')
  assert.equal(h.state.parkedActivations[FULL_SID]['child-rc5'], rec.act, '同一幂等句柄登记到本进程停泊表')
  await h.dispatch.poolCycle(FULL_SID)
  await flush()
  assert.deepEqual(disposes, [], '活跃 rec 在跑：不得 dispose')

  delete h.runs['rc5-act']
  t.status = 'pending'; t.claimedBy = null
  t.runs[t.runs.length - 1].outcome = 'timeout/error' // resumeTarget 命中本 child
  await h.dispatch.poolCycle(FULL_SID)
  await flush()
  assert.deepEqual(disposes, [], '未落定卡的续跑目标：仍不得 dispose')

  t.status = 'resolved' // 落定即永不续跑，protect 失效
  await h.dispatch.poolCycle(FULL_SID)
  await flush()
  assert.deepEqual(disposes, ['child-rc5'], '无 drainChildren：回退到留存 Activation.dispose 精确释放')
  assert.equal(h.state.parkedDrained[FULL_SID]['child-rc5'], true, '成功才写幂等账')
  assert.equal(h.state.parkedActivations[FULL_SID], undefined, '成功释放后句柄清理，避免内存泄漏')
  await h.dispatch.poolCycle(FULL_SID)
  await flush()
  assert.deepEqual(disposes, ['child-rc5'], '重复 sweep 不重复 dispose')
  assert.deepEqual(treeDrains, [], '绝不以 drainDescendants(root) 代替选择性释放')
  assert.deepEqual(interrupts, [], '回收本身不新增 interrupt（只精确 dispose）')
})

test('子代理生命周期②d（rc.5 冷会话与失败重试）：无句柄安全跳过；dispose 失败不写账且下轮重试，成功后幂等', async () => {
  const tCold = mkTask({ id: 'rc5-cold', title: '重启冷子会话', status: 'resolved', runs: [{ role: 'worker', id: 'child-cold', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'completed', hardMin: 120, continuable: true }] })
  const tRetry = mkTask({ id: 'rc5-retry', title: '释放重试', status: 'resolved', runs: [{ role: 'worker', id: 'child-retry', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'completed', hardMin: 120, continuable: true }] })
  const board = Object.assign(mkBoard([tCold, tRetry]), { boardMode: 'manual' })
  const treeDrains = []
  let calls = 0
  const h = mkContinuableDispatch(board, {}, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      drainDescendants: async () => { treeDrains.push('root') },
    },
  })
  h.state.parkedActivations = { [FULL_SID]: { 'child-retry': {
    dispose: async () => { calls++; if (calls === 1) throw new Error('dispose-retry-me') },
  } } }
  const origErr = console.error
  console.error = function () {} // 首轮预期失败与冷会话能力边界留痕，压掉测试噪音
  try {
    await h.dispatch.poolCycle(FULL_SID)
    await flush()
    assert.equal(calls, 1, '首轮 dispose 失败')
    assert.equal(h.state.parkedDrained[FULL_SID]['child-retry'], undefined, '失败不得写 parkedDrained')
    assert.ok(h.state.parkedActivations[FULL_SID]['child-retry'], '失败保留句柄供下轮重试')
    assert.equal(h.state.parkedDrained[FULL_SID]['child-cold'], undefined, '无句柄冷子会话不伪装成已释放')
    await h.dispatch.poolCycle(FULL_SID)
    await flush()
    assert.equal(calls, 2, '下轮重试成功')
    assert.equal(h.state.parkedDrained[FULL_SID]['child-retry'], true, '成功后才写幂等账')
    assert.equal(h.state.parkedActivations[FULL_SID], undefined, '成功后句柄清理')
    await h.dispatch.poolCycle(FULL_SID)
    await flush()
    assert.equal(calls, 2, '后续 sweep 不再重复 dispose')
    assert.deepEqual(treeDrains, [], '冷子会话也绝不触发 drainDescendants 整树清理')
  } finally { console.error = origErr }
})

test('子代理生命周期③（额度满 eager 释放）：spawn 撞 active child limit → 失败路径即时释放停泊额度再回 null（不等退避重试）', async () => {
  const drains = []
  const t1 = mkTask({ id: 'ea', title: '撞额度卡', status: 'in-progress', claimedBy: 'spawn-pending' })
  const t2 = mkTask({ id: 'eb', title: '旧落定卡', status: 'resolved', runs: [{ role: 'worker', id: 'child-eb', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'completed', hardMin: 120, continuable: true }] })
  const board = mkBoard([t1, t2])
  const h = mkContinuableDispatch(board, {}, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      start: async () => { throw new Error('不该走一次性路径') },
      startContinuable: async () => { throw new Error('subagent limit reached (active child limit: 8); wait for an existing child to finish') },
      sendMessage: async () => 'm',
      drainChildren: async (p, ids) => { drains.push({ parent: p, ids: ids.slice() }); return undefined },
    },
  })
  const sr = await h.dispatch.spawnOneShot(FULL_SID, t1, 'worker')
  assert.equal(sr, null)                                   // 失败语义保持 null（rpc 侧按 falsy 判败，形状零迁移）
  assert.equal(drains.length, 1)                           // 失败路径即时释放（eager）：退避 15s 后的重试额度已归还
  assert.deepEqual(drains[0].ids, ['child-eb'])
  // 失败详情照落卡（task-mwogcv7r ①既有语义不回归）
  const note = (t1.messages || []).find((m) => m.kind === 'spawn-fail')
  assert.ok(note, 'spawn 失败详情落卡')
  assert.match(note.text, /limit reached/)
})

test('子代理生命周期④（复用清场+关联+投递回执）：续跑前停泊残影走 drainChildren（不打 interrupt），rec 带 label/messageId/deliveredAt，poolStatus 透出 delivered → running', async () => {
  const parent = { id: FULL_SID }
  const drains = []
  const interrupts = []
  const sent = []
  // 停泊残影 child-park（旧 run）+ 续跑目标 child-tgt（最新 worker run，resumeTarget 命中）
  const t = mkTask({ id: 'ra', title: '复用卡', status: 'pending', runs: [
    { role: 'worker', id: 'child-park', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'timeout/error', hardMin: 120, continuable: true },
    { role: 'worker', id: 'child-tgt', at: '2026-01-01T00:00:01.000Z', model: '', outcome: 'timeout/error', hardMin: 120, continuable: true }] })
  const board = mkBoard([t])
  const h = mkContinuableDispatch(board, { rootForSession: () => parent }, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      start: async () => { throw new Error('不该走一次性路径') },
      startContinuable: async () => ({ childId: 'child-new', messageId: 'm' }),
      sendMessage: async (sender, targetId) => { sent.push(targetId); return 'm-resume' },
      interrupt: (id) => { interrupts.push(id) },
      drainChildren: async (p, ids) => { drains.push({ parent: p, ids: ids.slice() }); return undefined },
    },
  })
  await h.dispatch.poolCycle(FULL_SID)
  await flush()
  // ① 复用（续跑）：sendMessage 冷复活 child-tgt（零新 spawn）
  assert.deepEqual(sent, ['child-tgt'])
  // ② 清场：停泊残影 child-park 走 drainChildren 释放（额度一并归还，不打 interrupt——新宿主面）
  assert.equal(drains.length, 1)
  assert.deepEqual(drains[0].ids, ['child-park'])
  assert.equal(drains[0].parent, parent)
  assert.deepEqual(interrupts, [])
  // ③ 复用 rec：显示标签与当前任务关联 + messageId 投递回执 + deliveredAt + ran=false（已投递未启动）
  const rec = h.runs['ra']
  assert.equal(rec.resumed, true)
  assert.equal(rec.label, 'worker:ra')
  assert.equal(rec.messageId, 'm-resume')
  assert.equal(typeof rec.deliveredAt, 'number')
  assert.equal(rec.ran, false)
  assert.equal(t.claimedBy, 'child-tgt')
  // ④ poolStatus（下轮心跳重建）透出 label/messageId/state=delivered；停泊已释放不重放 drain
  await h.dispatch.poolCycle(FULL_SID)
  await flush()
  assert.equal(drains.length, 1)                           // 幂等账：清场释放过的子会话，扫描不重复调宿主
  const w = (board.poolStatus && board.poolStatus.workers) || []
  assert.equal(w.length, 1)
  assert.equal(w[0].taskId, 'ra')
  assert.equal(w[0].label, 'worker:ra')                    // ② 显示标签与当前任务关联
  assert.equal(w[0].messageId, 'm-resume')                 // ③ 投递回执透出
  assert.equal(w[0].state, 'delivered')                    // ③ 已投递 ≠ 已启动（sendMessage 返回≠开始执行）
  // ⑤ agent/status 观测到 running（rec.ran）→ 再下轮 poolStatus state=running（已启动）
  h.listeners[0].fn({ agent: { session: { id: 'child-tgt' } }, status: 'running' })
  assert.equal(h.runs['ra'].ran, true)
  await h.dispatch.poolCycle(FULL_SID)
  await flush()
  assert.equal(board.poolStatus.workers[0].state, 'running')
})

test('子代理生命周期⑤（老宿主清场回退）：无 drainChildren → 续跑前清场回退 interrupt 留存（task-mvnyk55n 原行为逐字保留）', async () => {
  const parent = { id: FULL_SID }
  const interrupts = []
  const sent = []
  const t = mkTask({ id: 'fa', title: '回退卡', status: 'pending', runs: [
    { role: 'worker', id: 'child-fpark', at: '2026-01-01T00:00:00.000Z', model: '', outcome: 'timeout/error', hardMin: 120, continuable: true },
    { role: 'worker', id: 'child-ftgt', at: '2026-01-01T00:00:01.000Z', model: '', outcome: 'timeout/error', hardMin: 120, continuable: true }] })
  const board = mkBoard([t])
  const h = mkContinuableDispatch(board, { rootForSession: () => parent }, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      start: async () => { throw new Error('不该走一次性路径') },
      startContinuable: async () => ({ childId: 'child-new', messageId: 'm' }),
      sendMessage: async (sender, targetId) => { sent.push(targetId); return 'm2' },
      interrupt: (id, auth) => { interrupts.push({ id: id, auth: auth }) },   // 老宿主：无 drainChildren
    },
  })
  await h.dispatch.poolCycle(FULL_SID)
  await flush()
  assert.deepEqual(sent, ['child-ftgt'])                      // 续跑本体照常
  assert.deepEqual(interrupts.map(function (x) { return x.id }), ['child-fpark']) // 清场回退 interrupt：只打残影
  assert.equal(interrupts[0].auth.kind, 'ancestor')           // authority 形状同款（SubagentInterruptAuthority）
  assert.equal(t.claimedBy, 'child-ftgt')
})

test('子代理生命周期⑥（首派标签/一次性回执）：fresh spawn rec 带 label（worker:taskId）与 messageId 投递回执；一次性 verifier run 同带 label、老宿主 messageId 空串', async () => {
  const t = mkTask({ id: 'sa', title: '首派卡', status: 'in-progress', claimedBy: 'spawn-pending' })
  const board = mkBoard([t])
  const h = mkContinuableDispatch(board, {}, {})
  const sr = await h.dispatch.spawnOneShot(FULL_SID, t, 'worker')
  assert.ok(sr && sr.continuable === true)
  assert.equal(sr.label, 'worker:sa')                      // 显示标签与当前任务关联（spawn 契约 req.label 同源）
  assert.equal(sr.messageId, 'msg-1')                      // 首条 prompt 投递回执（startContinuable 的 messageId）
  assert.equal(typeof sr.deliveredAt, 'number')
  // 一次性（verifier）：走 start() 旧路径，label 关联照带；老宿主 SubagentRun 无 messageId → 空串
  const tv = mkTask({ id: 'sv', title: '验收卡', status: 'verifying' })
  board.tasks.push(tv)
  const sv = await h.dispatch.spawnOneShot(FULL_SID, tv, 'verifier')
  assert.ok(sv && sv.continuable === undefined)
  assert.equal(sv.label, 'verifier:sv')
  assert.equal(sv.messageId, '')
})

test('子代理生命周期⑦（源码级）：drainChildren 接线 + sweepParkedQuota 扫描 + 额度满 eager 释放 + sendMessage 投递回执捕获 + poolStatus 二态透出', () => {
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  // ① 额度释放：drainChildren 守卫（老宿主短路）+ poolCycle 心跳扫描 + spawn 失败路径双臂 eager 触发
  assert.match(dsp, /typeof subagents\.drainChildren !== 'function'/)
  assert.match(dsp, /async function sweepParkedQuota\(sid, snap, runs\)/)
  // 驳回修复锁定：protect 分支必须带 !settled 前置——落定卡（resolved/cancelled/archived）的续跑形态
  // 留档不再被永久跳过释放（裸 `if (cid === protect) return` 是二轮驳回的漏放原形）
  assert.match(dsp, /if \(!settled && cid === protect\) return/)
  assert.match(dsp, /await sweepParkedQuota\(sid, snap, runs\)/)
  assert.match(dsp, /if \(isChildLimitError\(e2\)\) \{ try \{ await sweepParkedQuota\(sid, dsnap, runsFor\(sid\)\) \} catch \(_\) \{\} \}/)
  assert.match(dsp, /if \(isChildLimitError\(e\)\) \{ try \{ await sweepParkedQuota\(sid, dsnap, runsFor\(sid\)\) \} catch \(_\) \{\} \}/)
  // ② 续跑清场：drain 优先（drainParkedChildren），失败/老宿主回退 interrupt 循环
  assert.match(dsp, /var parkedDrained = await drainParkedChildren\(sid, parent, parkedIds, '续跑前清场'\)/)
  // ③ 投递回执：sendMessage 返回值捕获（调用形态不变）+ rec 三字段 + poolStatus delivered/running 二态
  assert.match(dsp, /var smr = await subagents\.sendMessage\(parent, childId, \[\{ type: 'text', text: text \}\], \{ signal: makeSignal\(\) \}\)/)
  assert.match(dsp, /label: 'worker:' \+ t\.id/)
  assert.match(dsp, /state: rc\.continuable \? \(rc\.ran \? 'running' : 'delivered'\) : 'running'/)
})

test('hooks 接线（源码级）：spawnOneShot 三态 prompt + settleRun 分派 + pre/post 占用与 spawn 失败回收', () => {
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  const settleSrc = readFileSync(new URL('../lib/settle.mjs', import.meta.url), 'utf8')
  // spawnOneShot：hook 角色走 buildHookPrompt（phase 由 role 决定）
  assert.match(dsp, /if \(role === 'hook-pre' \|\| role === 'hook-post'\) \{/)
  assert.match(dsp, /buildHookPrompt\(t, role === 'hook-pre' \? 'pre' : 'post', kids\)/)
  // settleRun：hook 分支模块内直调 settleHook（拆分第 6 刀撤 roles 懒注入；照 worker/verifier 结算模式）
  assert.match(settleSrc, /else if \(rec\.role === 'hook-pre' \|\| rec\.role === 'hook-post'\) await settleHook\(sid, rec, output, failed, errText\)/)
  assert.match(settleSrc, /applyHookSettle\(d, rec\.taskId, phase, !\(failed \|\| esc\), output, runId, errText\)/) // 持锁段随源码重指 settle 源
  // pre 闸门占用（state=running 即幂等占用）与 post 补 spawn（pending 标记驱动，复用 verifierRun 幂等位）
  // 状态门禁（task-mx6k9iua，反馈 n-mx6ey0wmh1y1）：pre spawn 只认 pending/in-progress 宿主——
  // draft/resolved/archived/cancelled/blocked 一律不启动（draft Epic 每 2min 空转的根修点）。
  assert.match(dsp, /if \(\(t\.status === 'pending' \|\| t\.status === 'in-progress'\) && hookOn\(t, 'pre'\) && t\.hooks\.pre\.state === 'idle' && !runs\[t\.id\]\) \{/)
  assert.match(dsp, /hookSetState\(t, 'pre', 'running', 'system', '派发前置 hook run'\)/)
  assert.match(dsp, /t\.hooks\.post\.pending && !t\.verifierRun && !runs\[t\.id\]/)
  // recIsLive 同口径（task-mx6k9iua）：pending 宿主上真在跑的 hook-pre 是活的——旧口径只认
  // in-progress 会把它当幽灵回收，hook agent 的真结论被 settled 旗整体丢弃 → 空转循环。
  assert.match(settleSrc, /if \(rec\.role === 'hook-pre'\) return \(t\.status === 'pending' \|\| t\.status === 'in-progress'\) && hookOn\(t, 'pre'\) && t\.hooks\.pre\.state === 'running'/)
  // spawn 失败回收：pre 退回 idle 重试 / post 保留待跑标记
  assert.match(dsp, /sp\.role === 'hook-pre'/)
  assert.match(dsp, /t\.hooks\.pre\.state === 'running'\) \{ t\.hooks\.pre\.state = 'idle'/)
  assert.match(dsp, /sp\.role === 'hook-post'/)
  // 角色口径注释：hook run 计入 activeV（不挤占 Worker 并发位但参与空闲快进判定）
  assert.match(dsp, /hook run 不是 Worker，不该挤占 maxWorkers 并发位/)
  // core：post 延迟 verifying 注释与串行闸门说明在位（设计意图可追溯）
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  assert.match(coreSrc, /post 延迟 verifying（hooks=agent run 接线③）/)
  assert.match(coreSrc, /串行闸门语义 = 「一个 epic 的子任务在 pre hook 完成之前一张都不派」/)
  assert.match(coreSrc, /commit\/push 不进任何默认形态/)
  // 结论持久化（task-mx6k9iua Step2）：成败都留 hooks.<phase>.output/endedAt，成功结论另落卡 messages
  assert.match(coreSrc, /h\.output = hookOut/)
  assert.match(coreSrc, /h\.endedAt = hookEndedAt/)
  assert.match(coreSrc, /kind: 'hook', text: '✅ hooks\.'/)
})

test('hooks 主窗口限定（源码级）：RPC 与工具双通道门禁 + 浅校验口径唯一在 core.normalizeHooks', () => {
  const rpc = readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8')
  assert.match(rpc, /var HOOKS_MAIN_ONLY = 'hooks 仅主窗口可设（子代理无 hooks 权限）'/)
  assert.match(rpc, /function hooksDenied\(actor\) \{ return resolveRoot\(actor\) !== actor \}/)
  // create-task RPC：锁外角色门禁 + 锁内形状校验（与建卡同处一次持锁段）
  assert.match(rpc, /if \(args\.hooks !== undefined && hooksDenied\(actor\)\) return \{ ok: false, error: HOOKS_MAIN_ONLY \}/)
  assert.match(rpc, /var nHooks = null; if \(args\.hooks !== undefined\) \{ var hn = normalizeHooks\(args\.hooks\)/)
  // update-task RPC：同一门禁 + 浅合并；touches 门禁（task-mvxw7hn5）随其后插在同一锁外位置，同族角色门禁
  assert.match(rpc, /if \(args\.hooks !== undefined && hooksDenied\(actor\)\) return \{ ok: false, error: HOOKS_MAIN_ONLY \}; if \(args\.touches !== undefined && hooksDenied\(actor\)\) return \{ ok: false, error: TOUCHES_MAIN_ONLY \}; var existsFn = existsInSession\(sid\)/)
  // update-task 双通道（RPC+工具）hooks 落库：形状校验已前移 preflight（task-mx6k8xtk），写阶段只合并落卡
  assert.equal((rpc.match(/if \(args\.hooks !== undefined\) applyHooks\(t, args\.hooks\)/g) || []).length, 2)
  assert.equal((rpc.match(/if \(args\.hooks !== undefined\) \{ var __pfHooks = normalizeHooks\(args\.hooks\); if \(__pfHooks\.error\) return \{ ok: false, error: __pfHooks\.error \} \}/g) || []).length, 2, 'hooks 形状校验在 preflight（双通道各一处）')
  // 工具通道：两个工具的 hooks 专属门禁（在通用门禁之后，子代理拿到更准确的错误文案）
  assert.equal((rpc.match(/if \(args\.hooks !== undefined && resolveRoot\(__ra\) !== __ra\) return \{ ok: false, error: 'hooks 仅主窗口可设（子代理无 hooks 权限）' \}/g) || []).length, 2)
  // 形状校验口径唯一（normalizeHooks/mergeHooks 只在 core 定义，rpc 只解构引用）
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  assert.match(coreSrc, /export function normalizeHooks\(input\)/)
  assert.match(coreSrc, /export function mergeHooks\(prev, next\)/)
})

test('史诗语义层接线：poolCycle 派发分支触发父卡流转 + get-tasks 返回 childStats（源码级断言）', () => {
  const host = hostSrc()
  // poolCycle 占位 claim 的 dispatch 分支：claimApply 后紧跟 parentKickOnDispatch
  assert.match(host, /claimApply\(d, t, 'spawn-pending', 'dispatch'\); if \(parentKickOnDispatch\(d, t\)\)/)
  // get-tasks 现算 childStats（零存储）
  assert.match(host, /d\.childStats = aggregateChildStats\(d\.tasks\)/)
  // 两模块都从 core 解构引入（接线不断）；rpc.mjs 解构表尾部随调研门禁（task-mute6zpw）、调研遵循三件套（task-mutnj3a4）、
  // tasksHash（task-mutrtwin）、hooks 浅校验（normalizeHooks/mergeHooks，本批 hooks=agent run）、
  // 自测指南归一（normalizeUserTest，task-muxyyvg0）扩展；
  // dispatch.mjs 解构表尾部追加 hook 族（buildHookPrompt/hookOn/hookSetState/gsb）、
  // depsSatisfied（task-mv9yupm4，spawn 落闸锁内补验依赖）、
  // Verifier 验收员加餐常量（VERIFIER_PERSONA/VERIFIER_TOOL_FILTER，task-muy3gm03）、
  // 人工/外部操作留痕单行摘要（opsLogLine，task-mvnf3gly，Team 注入段「最近人工/外部操作」小节）；
  // 拆分第 6 刀（task-mvt8c1yx-6）：applyHookSettle/pushRejection 随角色结算搬至 settle.mjs 解构（本表不再持有）
  assert.match(host, /parentKickOnDispatch, LESSON_RECALL_HINT, buildHookPrompt, hookOn, hookSetState, gsb, depsSatisfied, VERIFIER_PERSONA, VERIFIER_TOOL_FILTER, opsLogLine \} = core/)
  // rpc.mjs 解构表尾部再随建卡派发预警（appendDispatchWarning，task-mvbealtf）、力度路由档位表（TASK_SIZES，task-mvnemvf5）、
  // 人工/外部操作留痕单行摘要（opsLogLine，task-mvnf3gly，task_list recentOps 透出）扩展
  assert.match(host, /boardHome, aggregateChildStats, createTaskWarnings, epicPrecheck, epicPrecheckNote, attachContextSuggestions, REJECT_REDISPATCH_HINT, tasksHash, normalizeHooks, mergeHooks, pushRejection, normalizeUserTest, draftLint, appendDispatchWarning, TASK_SIZES, opsLogLine \} = core/)
  // 既有「全子任务 resolved → 父 verifying」逻辑不动（checkParentAuto 仍在 verifyApply 链路；
  // 但其内部已委托共享 helper maybeAutoCloseParent——单一判定口径，core.mjs 不在 hostSrc 清单，单独读）
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  assert.match(coreSrc, /if \(verdict === 'approved' && isb\(t\)\) \{ var p = checkParentAuto\(d, t\)/)
  assert.match(coreSrc, /export function checkParentAuto\(d, t\) \{ return maybeAutoCloseParent\(d, t\) \}/)
})

// ===== 防再发：notify 逻辑单一来源（lib/notify.mjs）=====
// dispatch.mjs 曾藏整套 notify 僵尸重复副本（本地 receiptBuf/escNotifyTimers + notifyTaskDone/flushReceipts 等：
// 函数声明提升后被头部 var x = deps.x 赋值覆盖，是永不执行的死代码——改错地方不产生效果，挪赋值顺序即引爆）。
// 此处断言六个函数的定义只存在于 notify.mjs，任何模块再长出副本即红。
test('notify 单一来源：notifyTaskDone/flushReceipts/deliverEscalation 等函数定义只存在于 lib/notify.mjs', () => {
  const names = ['deliverEscalation', 'notifyMainWindow', 'maybeNotify', 'notifyTaskDone', 'notifyDispatched', 'notifyDecomposed', 'pushSysNote', 'flushReceipts']
  const others = ['../index.mjs', '../lib/policy.mjs', '../lib/usage.mjs', '../lib/session.mjs', '../lib/store.mjs', '../lib/dispatch.mjs', '../lib/rpc.mjs']
  const notifySrc = readFileSync(new URL('../lib/notify.mjs', import.meta.url), 'utf8')
  for (const name of names) {
    const re = new RegExp('function ' + name + '\\s*\\(')
    assert.match(notifySrc, re, 'lib/notify.mjs 缺少 ' + name + ' 定义（权威实现应在此）')
    for (const f of others) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8')
      assert.ok(!re.test(src), f + ' 不得再定义 ' + name + '（notify 逻辑唯一权威在 lib/notify.mjs，副本是僵尸死代码）')
    }
  }
})

// ===== 派发即回执（task-muuoduri）：notifyDispatched 入 45s 聚合队列「🚀 已派发」区 =====
// createNotify 直调 harness：mock ctx.timer 捕获 45s 窗口回调（不自动触发 → 无 45s 真等待）；
// root.followup 捕获投递文本；rt 按 o.board 返回看板快照（投递前状态过滤读的就是它）。
function mkNotify(options) {
  const o = options || {}
  const captured = []
  let board = o.board || { tasks: [] }
  const state = { escNotifyTimers: {}, receiptBuf: {}, receiptedKeys: {}, sysNotesBuf: {} }
  const ctx = { timer: { timeout: () => new Promise(() => {}) } } // 窗口回调不自动触发，测试按「满 5 条」同步冲刷
  const root = { followup: (m) => { captured.push(m) }, whenIdle: () => Promise.resolve() }
  const deps = {
    rt: async () => board,
    rootForSession: () => (o.noRoot ? null : root),
    withTimeout: (p) => p,
    isDispatched: (sid, id) => !!id,
  }
  const notify = createNotify(ctx, state, deps)
  return { notify, state, captured, setBoard: (b) => { board = b } }
}
function textOf(m) { return m.content.map(c => c.text).join('\n') }
const DTASK = (over) => mkTask(Object.assign({ id: 'dt1', title: '派发中的卡', status: 'in-progress', claimedBy: 'run-1', claimedAt: '2026-01-02T00:00:00Z' }, over || {}))
// 顶开窗口：再入 4 条完成回执触发「满 5 条」同步冲刷（真实生产冲刷路径，无 45s 真等待）
function pushFour(h) { for (const i of [1, 2, 3, 4]) h.notify.notifyTaskDone('s1', mkTask({ id: 'k' + i, title: 'K' + i, status: 'resolved', claimedBy: 'r' + i, resolvedAt: 'T' + i }), 'resolved') }

test('派发回执①：notifyDispatched 入队（kind=dispatched + role）→ flush 出「🚀 已派发」区', async () => {
  const h = mkNotify({ board: { tasks: [DTASK()] } })
  h.notify.notifyDispatched('s1', DTASK(), 'worker')
  const buf = h.state.receiptBuf.s1
  assert.equal(buf.items.length, 1)
  assert.equal(buf.items[0].kind, 'dispatched')
  assert.equal(buf.items[0].role, 'worker')
  pushFour(h)
  await new Promise(r => setImmediate(r))
  assert.equal(h.captured.length, 1)
  const txt = textOf(h.captured[0])
  assert.match(txt, /🚀 已派发 1 个：/)
  assert.match(txt, /派发中的卡 \(dt1\) — Worker 执行中/)
  assert.equal(h.captured[0].source.kind, 'plugin:dsh-agent-board')

  // verifier 角色文案
  const vt = mkTask({ id: 'v1', title: '验收中的卡', status: 'in-progress', claimedBy: 'w0', verifierRun: 'v-1' })
  const h2 = mkNotify({ board: { tasks: [vt] } })
  h2.notify.notifyDispatched('s1', vt, 'verifier')
  pushFour(h2)
  await new Promise(r => setImmediate(r))
  assert.match(textOf(h2.captured[0]), /验收中的卡 \(v1\) — Verifier 验收中/)
})

test('派发回执②：flush 时任务已离场（非 in-progress）→ dispatched 项被丢弃', async () => {
  const h = mkNotify({ board: { tasks: [mkTask({ id: 'fast', title: '10 秒探针', status: 'resolved', claimedBy: 'run-1' })] } })
  h.notify.notifyDispatched('s1', mkTask({ id: 'fast', title: '10 秒探针', status: 'in-progress', claimedBy: 'run-1', claimedAt: 'T' }), 'worker')
  assert.equal(h.state.receiptBuf.s1.items.length, 1) // 入队照常（派发时刻确实派发了）
  pushFour(h)
  await new Promise(r => setImmediate(r))
  assert.equal(h.captured.length, 1)
  const txt = textOf(h.captured[0])
  assert.doesNotMatch(txt, /🚀 已派发/)   // 已离场的派发回执被丢弃
  assert.doesNotMatch(txt, /10 秒探针/)   // 不与完成回执重复刷屏
  assert.match(txt, /✅ 完成 4 个：/)      // 完成回执（主通道）照常投递
})

test('派发回执③：完成回执与派发回执同窗口 → 合并成一条消息', async () => {
  const t = mkTask({ id: 'm1', title: '合并卡', status: 'in-progress', claimedBy: 'run-9', claimedAt: 'T' })
  const h = mkNotify({ board: { tasks: [t] } })
  h.notify.notifyDispatched('s1', t, 'worker')                                                              // 派发时刻
  h.notify.notifyTaskDone('s1', Object.assign({}, t, { status: 'resolved', resolvedAt: 'T3' }), 'resolved')  // 完成时刻（同一窗口）
  pushFour(h)
  await new Promise(r => setImmediate(r))
  assert.equal(h.captured.length, 1) // 一条消息，不是两条
  const txt = textOf(h.captured[0])
  assert.match(txt, /回执摘要（5 条）/)
  assert.match(txt, /🚀 已派发 1 个：/)
  assert.match(txt, /✅ 完成 4 个：/)
})

test('派发回执④：deps 未注入 notifyDispatched（老 host）→ 静默跳过，不抛错', () => {
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  // 回执开关（task-muuwgcro）加在 deps 注入判断之前：关掉开关与老 host 未注入两种静默路径共用同一行
  assert.match(dsp, /if \(c\.notifyDispatch !== false && typeof notifyDispatched === 'function'\) notifyDispatched\(sid, sp\.t, sp\.role\)/)
  const idx = readFileSync(new URL('../index.mjs', import.meta.url), 'utf8')
  assert.match(idx, /notifyDispatched: notify\.notifyDispatched/) // index.mjs 接线在位
  // 行为面：deps 未提供 isDispatched 时 notifyDispatched 照常入队（老 host 兼容，零依赖完成回执判定）
  const h = mkNotify({ board: { tasks: [DTASK()] } })
  assert.doesNotThrow(() => h.notify.notifyDispatched('s1', DTASK(), 'worker'))
  assert.equal(h.state.receiptBuf.s1.items.length, 1)
})

// ===== 拆解官回执（task-mvrqiu6x）：notifyDecomposed 入 45s 聚合队列「🧩 已拆解」分区 =====
test('拆解回执①：notifyDecomposed 入队（kind=decomposed）→ flush 出「🧩 已拆解」分区（split/keep 文案）', async () => {
  const h = mkNotify({ board: { tasks: [mkTask({ id: 'src1', title: '需求卡', status: 'draft' })] } })
  h.notify.notifyDecomposed('s1', { sourceId: 'src1', sourceTitle: '需求卡', verdict: 'split', children: [{ id: 'src1-1', title: '子卡A' }, { id: 'src1-2', title: '子卡B' }], reason: '' })
  const buf = h.state.receiptBuf.s1
  assert.equal(buf.items.length, 1)
  assert.equal(buf.items[0].kind, 'decomposed')
  assert.equal(buf.items[0].id, 'src1')
  pushFour(h)
  await new Promise(r => setImmediate(r))
  assert.equal(h.captured.length, 1)
  const txt = textOf(h.captured[0])
  assert.match(txt, /🧩 已拆解 1 个（待确认发布）：/)
  assert.match(txt, /需求卡 \(src1\) — split：2 张子卡（子卡A、子卡B）/)
  assert.equal(h.captured[0].source.kind, 'plugin:dsh-agent-board')
  // keep 判定：同分区「无需拆分」文案（断言③）
  const h2 = mkNotify({ board: { tasks: [mkTask({ id: 'src2', title: '无需拆卡', status: 'draft' })] } })
  h2.notify.notifyDecomposed('s1', { sourceId: 'src2', sourceTitle: '无需拆卡', verdict: 'keep', children: [], reason: '结构单一' })
  pushFour(h2)
  await new Promise(r => setImmediate(r))
  const txt2 = textOf(h2.captured[0])
  assert.match(txt2, /🧩 已拆解 1 个（待确认发布）：/)
  assert.match(txt2, /无需拆卡 \(src2\) — keep：无需拆分/)
})

test('拆解回执②：源卡停 draft/pending（非 in-progress）→ decomposed 回执不被投递过滤器丢弃（关键回归）', async () => {
  // 源卡 draft/pending 是设计常态——正是原实现绕行系统通道借 pushSysNote 的原因；
  // 此处把 deliver 投递过滤器的「decomposed 豁免」钉死，防后人把「非 in-progress 丢弃」改成通用规则误伤
  for (const st of ['draft', 'pending']) {
    const h = mkNotify({ board: { tasks: [mkTask({ id: 'src9', title: '需求卡', status: st })] } })
    h.notify.notifyDecomposed('s1', { sourceId: 'src9', sourceTitle: '需求卡', verdict: 'split', children: [{ id: 'src9-1', title: '子卡X' }], reason: '' })
    pushFour(h)
    await new Promise(r => setImmediate(r))
    assert.equal(h.captured.length, 1, st + ' 状态消息应投递')
    const txt = textOf(h.captured[0])
    assert.match(txt, /🧩 已拆解 1 个（待确认发布）：/, st + ' 拆解回执不得被「任务非 in-progress」过滤器丢弃')
    assert.match(txt, /需求卡 \(src9\) — split：1 张子卡（子卡X）/)
  }
})

test('拆解回执⑥：源卡已 archived → decomposed 回执被丢弃（人已手动归档=已知悉）', async () => {
  const h = mkNotify({ board: { tasks: [mkTask({ id: 'srcA', title: '已归档卡', status: 'archived' })] } })
  h.notify.notifyDecomposed('s1', { sourceId: 'srcA', sourceTitle: '已归档卡', verdict: 'split', children: [{ id: 'srcA-1', title: '子卡Y' }], reason: '' })
  assert.equal(h.state.receiptBuf.s1.items.length, 1) // 入队照常，flush 时投递前过滤
  pushFour(h)
  await new Promise(r => setImmediate(r))
  assert.equal(h.captured.length, 1)
  const txt = textOf(h.captured[0])
  assert.doesNotMatch(txt, /🧩 已拆解/)   // 源卡已 archived → 拆解回执被吞（唯一离场规则）
  assert.match(txt, /✅ 完成 4 个：/)      // 完成回执（主通道）照常投递
})

test('拆解回执⑦：同一批重复上报 → 幂等零重复；换一批子卡/verdict → 指纹不同正常新回执', () => {
  const h = mkNotify({ board: { tasks: [] } })
  const payload = { sourceId: 'srcI', sourceTitle: '幂等卡', verdict: 'split', children: [{ id: 'srcI-1', title: 'A' }, { id: 'srcI-2', title: 'B' }] }
  h.notify.notifyDecomposed('s1', payload)
  h.notify.notifyDecomposed('s1', payload) // 同一批提案重复上报 → 幂等键（源卡id|verdict|子卡id集）一致 → 吞掉
  assert.equal(h.state.receiptBuf.s1.items.length, 1)
  h.notify.notifyDecomposed('s1', Object.assign({}, payload, { children: [{ id: 'srcI-3', title: 'C' }] })) // 换一批子卡
  assert.equal(h.state.receiptBuf.s1.items.length, 2)
  h.notify.notifyDecomposed('s1', { sourceId: 'srcI', sourceTitle: '幂等卡', verdict: 'keep', children: [] }) // verdict 变 → 新指纹
  assert.equal(h.state.receiptBuf.s1.items.length, 3)
})

// 拆解官结算分支 harness（task-mvrqiu6x）：decomposer 一次性 run 以给定结果落定 → settleDecompose 三分支。
// 与 runVerifierFuseCase 同构：createDispatch 直调 + mock subagents.start（run.result 由用例给定）+
// pushSysNote/notifyDecomposed 捕获；源卡 draft（设计常态），spawnOneShot 直调（拆解官由 task_decompose 派生）。
async function runDecomposeCase(opts) {
  const o = opts || {}
  const t = mkTask({ id: 'dec-src', title: '待拆解源卡', status: 'draft' })
  const board = mkBoard([t])
  if (o.notifyDone === false) board.notifyDone = false
  const notes = []
  const deco = []
  const runs = {}
  const listeners = []
  const ctx = {
    fs: {}, get: function () { return null }, timer: null,
    effect: function (f) { var d = f(); return function () { if (typeof d === 'function') d() } },
    on: function (name, fn) { listeners.push({ name: name, fn: fn }); return function () {} },
    subagents: {
      list: () => ['mock'],
      getProvider: () => ({ inheritsParentContext: false }),
      // spawn 本身成功；run.result 由用例给定（structured 分支 / 纯文本 / 失败）
      start: async () => ({ id: 'run-dec', result: o.result, dispose: async function () {} }),
      startContinuable: async () => ({ childId: 'child-x', messageId: 'm1' }),
    },
  }
  const dispatch = createDispatch(ctx, { knownSessions: {}, dispatchedEver: {}, badModels: {}, teamModeCache: {}, activeRuns: { [FULL_SID]: runs } }, {
    rt: async () => board, wt: async () => {}, mutateLocked: async (sid, fn) => fn(board), kickCycle: () => {},
    rootForSession: () => ({ id: FULL_SID }),
    withTimeout: (p) => p, runsFor: () => runs, feedbackOn: () => true,
    pushSysNote: (sid, text) => { notes.push(text) }, maybeNotify: () => {}, notifyTaskDone: () => {},
    notifyDecomposed: (sid, payload) => { deco.push(payload) },
  })
  const rec = await dispatch.spawnOneShot(FULL_SID, board.tasks[0], 'decomposer')
  assert.ok(rec, 'decomposer spawn 应成功（源卡 draft）')
  const flushN = () => new Promise(r => setImmediate(r))
  for (var i = 0; i < 8; i++) await flushN()
  return { notes: notes, deco: deco, board: board }
}

test('拆解回执④split：settleDecompose split 成功 → notifyDecomposed 正式回执（不再伪装 ⚠️ 系统异常）', async () => {
  const r = await runDecomposeCase({ result: Promise.resolve({ output: [{ type: 'text', text: '' }], stopReason: 'completed', structured: { verdict: 'split', children: [{ title: '子卡A', size: 'light', touches: [], acceptance: 'x' }] } }) })
  assert.equal(r.deco.length, 1, 'split 成功应发拆解回执')
  assert.equal(r.deco[0].sourceId, 'dec-src')
  assert.equal(r.deco[0].sourceTitle, '待拆解源卡')
  assert.equal(r.deco[0].verdict, 'split')
  assert.equal(r.deco[0].children.length, 1)
  assert.equal(r.deco[0].children[0].id, 'dec-src-1') // decomposeChildId：parentId-N
  assert.equal(r.notes.length, 0, '成功信号不得再借 pushSysNote 伪装成 ⚠️ 系统异常')
  const t = r.board.tasks.find(x => x.id === 'dec-src')
  assert.equal(t.status, 'pending', '物化出子卡后父卡只推一格 draft→pending（task-mwk2lf8m）')
  assert.ok(t.messages.some(m => /🧩 拆解提案已就位/.test(m.text)), '源卡 messages 留痕照旧')
})

test('拆解回执③keep：settleDecompose keep → 同分区「无需拆分」回执（不落系统异常）', async () => {
  const r = await runDecomposeCase({ result: Promise.resolve({ output: [{ type: 'text', text: '' }], stopReason: 'completed', structured: { verdict: 'keep', rationale: '结构单一' } }) })
  assert.equal(r.deco.length, 1, 'keep 应发拆解回执')
  assert.equal(r.deco[0].sourceId, 'dec-src')
  assert.equal(r.deco[0].verdict, 'keep')
  assert.equal(r.deco[0].reason, '结构单一')
  assert.equal(r.notes.length, 0, 'keep 成功也不落 ⚠️ 系统异常')
  const t2 = r.board.tasks.find(x => x.id === 'dec-src')
  assert.ok(t2.messages.some(m => /🧩 拆解官判定无需拆分/.test(m.text)), 'rationale 落源卡消息照旧')
})

test('拆解回执④失败：run 失败/structured 缺失 → 仍落「⚠️ 系统异常」区且不产生 decomposed 回执', async () => {
  const r1 = await runDecomposeCase({ result: Promise.reject(new Error('provider timeout')) })
  assert.equal(r1.deco.length, 0, 'run 失败不产生拆解回执')
  assert.equal(r1.notes.length, 1)
  assert.match(r1.notes[0], /🚨 拆解官 run 未产出可用提案（源卡 dec-src）/, '失败分支保持 🚨 系统通道逐字不变')
  const t1 = r1.board.tasks.find(x => x.id === 'dec-src')
  assert.ok(t1.messages.some(m => /🧩 拆解官 run 失败/.test(m.text)), '失败原因落源卡消息照旧')

  const r2 = await runDecomposeCase({ result: Promise.resolve({ output: [{ type: 'text', text: '自由文本' }], stopReason: 'completed' }) })
  assert.equal(r2.deco.length, 0, 'structured 缺失不产生拆解回执')
  assert.equal(r2.notes.length, 1)
  assert.match(r2.notes[0], /🚨 拆解官 run 未产出可用提案/, 'structured 缺失走同一 🚨 失败臂')
})

test('拆解回执⑤：notifyDone=false → 拆解回执不入队；源卡 messages 留痕照旧不丢', async () => {
  const r = await runDecomposeCase({ notifyDone: false, result: Promise.resolve({ output: [{ type: 'text', text: '' }], stopReason: 'completed', structured: { verdict: 'split', children: [{ title: '子卡A', size: 'light', touches: [], acceptance: 'x' }] } }) })
  assert.equal(r.deco.length, 0, '完成回执开关关 → 拆解回执不入队')
  assert.equal(r.notes.length, 0, '开关只闸回执，成功路径也不再落系统异常')
  const t3 = r.board.tasks.find(x => x.id === 'dec-src')
  assert.ok(t3.messages.some(m => /🧩 拆解提案已就位/.test(m.text)), '关开关时源卡 messages 留痕照旧不丢')
  const r2 = await runDecomposeCase({ notifyDone: false, result: Promise.reject(new Error('boom')) })
  assert.equal(r2.notes.length, 1, '失败分支不受 notifyDone 影响（异常就该是异常）')
})

test('拆解回执⑧：settleDecompose 三分支与 index 接线在位（源面断言，防接线回退）', () => {
  const settleSrc = readFileSync(new URL('../lib/settle.mjs', import.meta.url), 'utf8') // 拆分第 6 刀：settleDecompose 随源码重指 settle 源
  // split/keep 成功走 notifyDecomposed（notifyDone 闸门 + 老 host 未注入静默），失败分支保持 🚨 pushSysNote
  assert.match(settleSrc, /if \(doneOn && typeof notifyDecomposed === 'function'\) notifyDecomposed\(sid, \{ sourceId: rec\.taskId, sourceTitle: srcTitle, verdict: 'split'/)
  assert.match(settleSrc, /if \(doneOn && typeof notifyDecomposed === 'function'\) notifyDecomposed\(sid, \{ sourceId: rec\.taskId, sourceTitle: srcTitle, verdict: 'keep'/)
  assert.match(settleSrc, /else pushSysNote\(sid, '🚨 拆解官 run 未产出可用提案（源卡 ' \+ rec\.taskId \+ '）：'/)
  const idx = readFileSync(new URL('../index.mjs', import.meta.url), 'utf8')
  assert.match(idx, /notifyDecomposed: notify\.notifyDecomposed/) // index.mjs 接线在位
})

// ===== 回执开关进设置（task-muuwgcro）：板级 notifyDispatch/notifyDone 双布尔（缺省 true）+ 两处闸门 =====
// 用户指令：「回执可以做一个开关，放到设置里」。语义：设置区「通知」小节可分别关掉「派发回执」与
// 「完成回执」；歧义裁决通知（notifyMainWindow）是裁决通道不是回执，不接入开关。
test('回执开关①：cfg/normalizeBoard/seed 三处缺省均为 true（老板文件与新建板行为不变）', () => {
  // ① 空对象（最老形态）：cfg 归一为 true，不是 undefined/假值——闸门读的是 !== false
  const c = core.cfg({})
  assert.equal(c.notifyDispatch, true)
  assert.equal(c.notifyDone, true)
  // ② 老看板文件（无该字段）→ normalizeBoard 补 true（读路径兜底，UI 勾选态确定）
  const old = core.normalizeBoard({ version: 11, tasks: [] })
  assert.equal(old.notifyDispatch, true)
  assert.equal(old.notifyDone, true)
  // ③ 显式 false 原样保留；非布尔脏值收敛回 true（与 feedbackEnabled 同一归一化口径）
  const off = core.normalizeBoard({ notifyDispatch: false, notifyDone: false })
  assert.equal(off.notifyDispatch, false)
  assert.equal(off.notifyDone, false)
  assert.equal(core.cfg({ notifyDispatch: false, notifyDone: false }).notifyDispatch, false)
  assert.equal(core.cfg({ notifyDispatch: false, notifyDone: false }).notifyDone, false)
  const dirty = core.normalizeBoard({ notifyDispatch: 'no', notifyDone: 0 })
  assert.equal(dirty.notifyDispatch, true)
  assert.equal(dirty.notifyDone, true)
  // ④ 新建板种子显式带两个 true（seed 与 cfg 口径一致）
  const seeded = core.seed('s1')
  assert.equal(seeded.notifyDispatch, true)
  assert.equal(seeded.notifyDone, true)
})

test('回执开关②：notifyDispatch=false → spawn 成功也不入派发回执（真跑 poolCycle + 真 spawnOneShot）', async () => {
  const calls = []
  // 真 spawnOneShot 需要一个可用 provider：start/startContinuable 都返回永不结算的 run
  // （派发回执只看 spawn 成功，不看结局）；两条路都 mock，用例才对「Worker 默认 continuable」无感。
  const ctxOver = { subagents: { list: () => ['p1'], getProvider: () => ({ inheritsParentContext: false }), start: async () => ({ id: 'run-1', dispose() {}, result: new Promise(function () {}) }), startContinuable: async () => ({ childId: 'child-1', messageId: 'msg-1' }) } }
  function run(flag) {
    const board = Object.assign(mkBoard([mkTask({ id: 'dt1', title: '被派的卡' })]), { maxWorkers: 3, notifyDispatch: flag })
    return mkDispatch(board, {
      rootForSession: () => ({ id: FULL_SID }),
      notifyDispatched: (sid, t, role) => calls.push({ sid: sid, id: t.id, role: role }),
    }, ctxOver)
  }
  // 关：spawn 照常成功（占位 claim + 历史留档 + run id 回写，多次写盘），但派发回执一次都不入队
  const off = run(false)
  await off.dispatch.poolCycle(FULL_SID)
  assert.equal(calls.length, 0, 'notifyDispatch=false 时不得入派发回执')
  assert.ok(off.counters.writes > 1, '派发确实发生（不是因未派发才没回执）')
  // 开（缺字段 → cfg 默认 true）：同一路径照常回执，证明闸门没误伤正常路径
  calls.length = 0
  const on = run(true)
  await on.dispatch.poolCycle(FULL_SID)
  assert.deepEqual(calls, [{ sid: FULL_SID, id: 'dt1', role: 'worker' }])
})

test('回执开关③b：notifyDone=false → worker 三连败转 blocked 也不入完成回执（真跑结算路径）', async () => {
  const done = []
  // run 立即失败（Promise.reject）→ settleRun 走失败分支 → retryCount 2→3 → blocked（状态机不受开关影响）。
  // 两条 spawn 路都挂上立即失败的结局：Worker 默认走 continuable（spawnOneShot 里约定的
  // continuableResult 测试钩子），workerContinuable=false 时才落到一次性 run.result。
  const ctxOver = { subagents: { list: () => ['p1'], getProvider: () => ({ inheritsParentContext: false }), start: async () => ({ id: 'run-1', dispose() {}, result: Promise.reject(new Error('boom')) }), startContinuable: async () => ({ childId: 'child-1', messageId: 'msg-1' }) } }
  async function run(flag, continuable) {
    done.length = 0
    const runs = {} // 稳定 runs 表：settleRun 靠 runsFor(sid)[taskId] === rec 认领本次 run
    const board = Object.assign(mkBoard([mkTask({ id: 'dt2', title: '会失败的卡', retryCount: 2 })]), { maxWorkers: 3, notifyDone: flag, workerContinuable: continuable })
    const h = mkDispatch(board, {
      rootForSession: () => ({ id: FULL_SID }),
      runsFor: () => runs,
      // 测试钩子：continuable 没有 run.result，这里注入一个立即失败的结果
      // （生产不注入 → 永不落定，结算只走 agent/status 的 idle）
      continuableResult: () => Promise.reject(new Error('boom')),
      notifyTaskDone: (sid, t, kind) => done.push({ id: t.id, kind: kind, status: t.status }),
    }, ctxOver)
    await h.dispatch.poolCycle(FULL_SID)
    for (let i = 0; i < 3; i++) await new Promise(r => setImmediate(r)) // 结算链（含 closeRunHistory/usage）全在微任务里
    return { h, board }
  }
  // 关（continuable 默认路径）：照常 blocked（卡该阻塞就阻塞），只是一条完成回执都不发
  const off = await run(false, true)
  assert.equal(off.board.tasks[0].status, 'blocked')
  assert.deepEqual(done, [])
  // 开：同一路径照常回执（证明闸门没误伤完成回执主通道）
  const on = await run(true, true)
  assert.equal(on.board.tasks[0].status, 'blocked')
  assert.deepEqual(done, [{ id: 'dt2', kind: 'blocked', status: 'blocked' }])
  // 回退路径（workerContinuable=false）：一次性 run.result 结算语义逐字不变（同一断言恒成立）
  const legacy = await run(true, false)
  assert.equal(legacy.board.tasks[0].status, 'blocked')
  assert.deepEqual(done, [{ id: 'dt2', kind: 'blocked', status: 'blocked' }])
})

test('回执开关③/④：完成/阻塞回执闸门在结算调用方；歧义裁决通道零开关（源码级断言）', () => {
  const settleSrc = readFileSync(new URL('../lib/settle.mjs', import.meta.url), 'utf8') // 拆分第 6 刀：四个结算函数随源码重指 settle 源
  const noti = readFileSync(new URL('../lib/notify.mjs', import.meta.url), 'utf8')
  // 完成回执：四个结算函数（worker/verifier/hook + 拆解官 decompose，task-mvrqiu6x 起后者也受 notifyDone 约束）
  // 都在同一次持锁回调里取 notifyDone（零额外读盘）
  assert.equal((settleSrc.match(/doneOn = cfg\(d\)\.notifyDone !== false/g) || []).length, 4)
  assert.equal((settleSrc.match(/if \(doneOn && /g) || []).length, 7) // worker 2 + verifier 2 + hook-closed 1 + decompose split/keep 2
  assert.match(settleSrc, /if \(doneOn && result\.task && result\.task\.status === 'resolved'\) notifyTaskDone\(sid, result\.task, 'resolved'\)/)
  assert.match(settleSrc, /if \(doneOn && result\.task && result\.task\.status === 'blocked'\) notifyTaskDone\(sid, result\.task, 'blocked'\)/)
  assert.match(settleSrc, /if \(result\.blocked\) \{ maybeNotify\(sid, result\.task\); if \(doneOn\) notifyTaskDone\(sid, result\.task, 'blocked'\) \}/)
  // 闸门默认 true：回调未跑到也不漏报（宁可多报）
  assert.equal((settleSrc.match(/var doneOn = true/g) || []).length, 4) // worker/verifier/hook 各一 + settleDecompose 一
  // ④ 歧义通道零开关：通知层根本读不到板级配置（cfg 未引入），去注释后的上报代码段不含两个开关名
  assert.doesNotMatch(noti, /cfg\(/)
  const escBlock = noti.slice(noti.indexOf('// 歧义上报通知'), noti.indexOf('// ===== 任务回执通知'))
  assert.ok(escBlock.length > 200, '上报段切片成功（锚点注释在位）')
  const escCode = escBlock.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')
  assert.doesNotMatch(escCode, /notifyDispatch|notifyDone/)
  // 三个结算点的歧义通知调用（maybeNotify）都不带任何开关闸门
  assert.equal((settleSrc.match(/maybeNotify\(sid, result\.task\)/g) || []).length, 3)
})

test('回执开关⑤：设置弹层「通知」小节两行开关 + set-board-config 读写通道（源码 + RPC 行为）', async () => {
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  // UI：小节标题 + 两行开关文案 + 各自 RPC 键（勾选态缺字段=开，与 host 缺省一致）
  assert.match(cli, /'通知'/)
  assert.match(cli, /'⚡ 派发回执（任务被 Worker\/Verifier 领走时播报）'/)
  assert.match(cli, /'✅ 完成回执（任务完成或阻塞时聚合播报）'/)
  // 开关行走乐观路径（task-muw5uudk：点击瞬时翻面，rpc 与失败回滚在 setCfg 内；键名分别断言）
  assert.match(cli, /checked: props\.notifyDispatch !== false, onChange: function \(e\) \{ setCfg\('notifyDispatch', e\.target\.checked\) \}/)
  assert.match(cli, /checked: props\.notifyDone !== false, onChange: function \(e\) \{ setCfg\('notifyDone', e\.target\.checked\) \}/)
  assert.match(cli, /歧义裁决通知不受这两个开关影响/)
  // 透传链路：state 读取（老 host 缺字段=开）→ TopPanel useState → PoolCfgPopover props
  assert.match(cli, /state\.notifyDispatch = cfgKnobOf\(d, 'notifyDispatch'\)/) // 读取口径单点定义（task-muw5uudk）
  assert.match(cli, /state\.notifyDone = cfgKnobOf\(d, 'notifyDone'\)/) // 读取口径单点定义（task-muw5uudk）
  assert.match(cli, /useState\(state\.notifyDispatch\)/)
  assert.match(cli, /feedbackEnabled: fbEnabled, notifyDispatch: ndOn, notifyDone: nnOn/)
  // host 通道：set-board-config 白名单两键布尔原样存 + get-tasks 显式透出确定布尔值
  const board = mkBoard([])
  const h = mkRpcHandlers(board)
  await h['set-board-config']({ key: 'notifyDispatch', value: false })
  await h['set-board-config']({ key: 'notifyDone', value: false })
  assert.equal(board.notifyDispatch, false)
  assert.equal(board.notifyDone, false)
  await h['set-board-config']({ key: 'notifyDispatch', value: true })
  const got = await h['get-tasks']({})
  assert.equal(got.notifyDispatch, true)
  assert.equal(got.notifyDone, false)
})

// ===== 调研门禁·UI：无调研徽章 + 详情注入清单 + 创建表单 warning 展示（源码级断言）=====
test('调研门禁 UI 接线：卡片「⚠️ 无调研」徽章 + 详情「调研注入」清单 + 创建表单 warning 黄行（源码级断言）', () => {
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(cli, /function noResearch\(t\)/)                        // 徽章判定函数（纯 client 侧现算）
  assert.match(cli, /pl !== 'full' && pl !== 'work'/)                 // 口径：仅 full/work 管线参与（direct 主窗口自处理）
  assert.match(cli, /'⚠️ 无调研'/)                                     // 卡片标题行右侧徽章文案
  assert.match(cli, /本任务未附调研上下文，Worker 需自行定位/)          // 徽章悬停解释（title）
  assert.match(cli, /var cx = t\.context \|\| \{\}/)                  // context 缺省兼容：老任务无 context 按空处理（预期亮徽章）
  assert.match(cli, /'📎 调研注入: '/)                                 // 详情页「调研注入」区标题
  assert.match(cli, /无调研注入——Worker 需自行定位/)                    // 详情空态明示
  assert.match(cli, /个文件（' \+ files\.map\(function \(f\) \{ return actBase\(f\) \}\)/) // files 清单按 basename 展示
  assert.match(cli, /调研笔记 ' \+ notes\.length \+ ' 字/)              // notes 字数统计
  assert.match(cli, /if \(r && r\.warning\)/)                          // 创建表单消费 create-task 响应的 warning 字段
  assert.match(cli, /'⚠️ ' \+ warn/)                                   // warning 原文黄色行展示（C.warn）
})

// ===== 反馈修复（task-mutrtwin）：僵尸 epic 归档放行 + get-tasks tasksHash =====
// ① archive-task 对「无活跃 run 的 in-progress」放行（parentKick 僵尸态出清，反馈 n-mutma3mmwceq）；
// ② get-tasks 附 tasksHash（core 纯函数 djb2），kernel hash 相同跳渲染（反馈 n-mut9rzs2mkhg）。

test('tasksHash: 同输入同 hash（纯函数稳定；JSON 重解析的等价形态 hash 相同）', () => {
  const a = [mkTask({ id: 'a', title: '甲' }), mkTask({ id: 'b', status: 'in-progress' })]
  assert.equal(core.tasksHash(a), core.tasksHash(a))
  // 跨轮询 rt() 重新 JSON.parse 的同内容对象 → hash 相同（短路生效的前提）
  assert.equal(core.tasksHash(a), core.tasksHash(JSON.parse(JSON.stringify(a))))
  assert.equal(core.tasksHash([]), core.tasksHash([]))
  assert.equal(core.tasksHash(undefined), core.tasksHash(null)) // 非数组一律按空板兜底
})

test('tasksHash: 关键字段变 → hash 变；非关键字段（history/messages/usage）变 → hash 不变', () => {
  const h0 = core.tasksHash([mkTask({ id: 'a' })])
  // 关键字段逐一变化（驱动列表/详情渲染的字段）
  assert.notEqual(core.tasksHash([mkTask({ id: 'a', status: 'in-progress' })]), h0)
  assert.notEqual(core.tasksHash([mkTask({ id: 'a', title: '改名' })]), h0)
  assert.notEqual(core.tasksHash([mkTask({ id: 'a', priority: 'high' })]), h0)
  assert.notEqual(core.tasksHash([mkTask({ id: 'a', lastError: 'boom' })]), h0)
  assert.notEqual(core.tasksHash([mkTask({ id: 'a', lastProgress: { text: '过半', at: 'x' } })]), h0)
  assert.notEqual(core.tasksHash([mkTask({ id: 'a', resolvedAt: '2026-01-02T00:00:00Z' })]), h0)
  assert.notEqual(core.tasksHash([mkTask({ id: 'a', frozen: true })]), h0)
  // escalation 必须入 hash：board_report escalate 只写 escalation/messages/history、
  // 不动其他任何字段——漏掉它「新歧义自动弹开面板」会被 hash 短路吞掉
  assert.notEqual(core.tasksHash([mkTask({ id: 'a', escalation: { question: '歧义', at: 'x', by: 'w' } })]), h0)
  // size/model 必须入 hash（task-mvneoy1u）：详情页力度徽标/模型特例直读这两字段，
  // 对话式 task_update 调档后 hash 不变会被 3s 轮询短路吞掉，徽标长期显示旧值
  assert.notEqual(core.tasksHash([mkTask({ id: 'a', size: 'heavy' })]), h0)
  assert.notEqual(core.tasksHash([mkTask({ id: 'a', model: 'p/m-x' })]), h0)
  // 非关键字段不动 hash（不驱动列表渲染，参与会让结算写账/进展消息引发空渲染抖动）
  const t1 = mkTask({ id: 'a' }); t1.history.push({ from: 'pending', to: 'in-progress', timestamp: 'x', actor: 'y', note: '' })
  assert.equal(core.tasksHash([t1]), h0)
  const t2 = mkTask({ id: 'a' }); t2.messages.push({ kind: 'progress', text: 'p', at: 'x', by: 'w' })
  assert.equal(core.tasksHash([t2]), h0)
  const t3 = mkTask({ id: 'a' }); t3.usage = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, total: 10, runs: 1, models: {} }
  assert.equal(core.tasksHash([t3]), h0)
})

test('tasksHash: 顺序有关（数组序变化 → hash 变；看板按数组序渲染，口径写清）', () => {
  const a = mkTask({ id: 'a' }), b = mkTask({ id: 'b' })
  assert.notEqual(core.tasksHash([a, b]), core.tasksHash([b, a]))
})

test('archive-task RPC: resolved/cancelled 放行（既有行为不破）', async () => {
  const board = mkBoard([mkTask({ id: 'r1', status: 'resolved' }), mkTask({ id: 'c1', status: 'cancelled' })])
  const h = mkRpcHandlers(board)
  assert.equal((await h['archive-task']({ taskId: 'r1' })).ok, true)
  assert.equal((await h['archive-task']({ taskId: 'c1' })).ok, true)
  assert.equal(board.tasks[0].status, 'archived')
  assert.equal(board.tasks[1].status, 'archived')
})

test('archive-task RPC: in-progress 无活跃 run 放行（parentKick 僵尸 epic 出清）', async () => {
  // 僵尸态还原：direct epic 被 parentKickOnDispatch 推进到 in-progress，子任务已归档、无 run、claimedBy=null
  const zombie = mkTask({ id: 'z1', status: 'in-progress', claimedBy: null, pipeline: 'direct' })
  const board = mkBoard([zombie])
  const h = mkRpcHandlers(board, { hasActiveRun: () => false })
  const r = await h['archive-task']({ taskId: 'z1' })
  assert.equal(r.ok, true); assert.equal(zombie.status, 'archived'); assert.ok(zombie.archivedAt)
})

test('archive-task RPC: in-progress 有活跃 run 拒绝；已 settled run 放行；未注入 hasActiveRun 按活跃兜底', async () => {
  // 有活跃 run → 拒绝（不能归在跑的任务）
  let t = mkTask({ id: 'a1', status: 'in-progress' })
  let h = mkRpcHandlers(mkBoard([t]), { hasActiveRun: () => true })
  let r = await h['archive-task']({ taskId: 'a1' })
  assert.equal(r.ok, false); assert.match(r.error, /cannot archive/); assert.equal(t.status, 'in-progress')
  // 有 run 记录但已 settled（finish→settleRun 过渡窗口，Worker 已结束）→ 放行
  // （hasActiveRun 的 !settled 口径由 index.mjs 实现，此处 mock 其结论）
  t = mkTask({ id: 'a2', status: 'in-progress' })
  h = mkRpcHandlers(mkBoard([t]), { hasActiveRun: () => false })
  r = await h['archive-task']({ taskId: 'a2' })
  assert.equal(r.ok, true); assert.equal(t.status, 'archived')
  // deps 未注入 hasActiveRun → 保守兜底视为有活跃 run → 拒绝（保持旧门禁行为，不误放在跑任务）
  t = mkTask({ id: 'a3', status: 'in-progress' })
  h = mkRpcHandlers(mkBoard([t]))
  r = await h['archive-task']({ taskId: 'a3' })
  assert.equal(r.ok, false); assert.match(r.error, /cannot archive/)
  // 其余状态（verifying 等）仍拒绝——放行面只扩到「无活跃 run 的 in-progress」
  t = mkTask({ id: 'a4', status: 'verifying' })
  h = mkRpcHandlers(mkBoard([t]), { hasActiveRun: () => false })
  r = await h['archive-task']({ taskId: 'a4' })
  assert.equal(r.ok, false); assert.match(r.error, /cannot archive/)
})

test('task_archive 工具：与 archive-task RPC 同一门禁口径（僵尸放行/活跃拒绝）', async () => {
  let t = mkTask({ id: 'z2', status: 'in-progress', claimedBy: null })
  let h = mkRpcHandlers(mkBoard([t]), { hasActiveRun: () => false })
  let r = await h.__tools['task_archive'].execute({ taskId: 'z2' }, {})
  assert.equal(r.ok, true); assert.equal(t.status, 'archived')
  t = mkTask({ id: 'z3', status: 'in-progress' })
  h = mkRpcHandlers(mkBoard([t]), { hasActiveRun: () => true })
  r = await h.__tools['task_archive'].execute({ taskId: 'z3' }, {})
  assert.equal(r.ok, false); assert.match(r.error, /cannot archive/)
})

// ===== 取消通道（task_cancel 工具 + cancel-task RPC，反馈 n-mv0zbqk...）=====
test('cancel-task RPC: draft/pending/blocked 三态可取消，reason 落历史', async () => {
  const d1 = mkTask({ id: 'd1', status: 'draft' })
  const p1 = mkTask({ id: 'p1', status: 'pending' })
  const b1 = mkTask({ id: 'b1', status: 'blocked', resolution: '卡住了' })
  const board = mkBoard([d1, p1, b1])
  const h = mkRpcHandlers(board)
  assert.equal((await h['cancel-task']({ taskId: 'd1', reason: '误建' })).ok, true)
  assert.equal((await h['cancel-task']({ taskId: 'p1' })).ok, true)
  assert.equal((await h['cancel-task']({ taskId: 'b1', reason: '放弃' })).ok, true)
  assert.equal(d1.status, 'cancelled'); assert.ok(d1.cancelledAt)
  assert.equal(p1.status, 'cancelled'); assert.ok(p1.cancelledAt)
  assert.equal(b1.status, 'cancelled'); assert.equal(b1.resolution, null) // 阻塞残留 resolution 清空
  // reason 落历史（actor + note）
  assert.ok(d1.history.some(function (x) { return x.to === 'cancelled' && x.actor === 'tester' && /取消: 误建/.test(x.note) }))
  assert.ok(p1.history.some(function (x) { return x.to === 'cancelled' && x.actor === 'tester' && /取消/.test(x.note) }))
  assert.ok(b1.history.some(function (x) { return x.to === 'cancelled' && /取消: 放弃/.test(x.note) }))
})

test('cancel-task RPC: in-progress(真实 run)/verifying/resolved 拒（terminate/archive 语义）', async () => {
  const ip = mkTask({ id: 'ip', status: 'in-progress', claimedBy: 'run-x' })
  const vf = mkTask({ id: 'vf', status: 'verifying' })
  const rs = mkTask({ id: 'rs', status: 'resolved' })
  const board = mkBoard([ip, vf, rs])
  const h = mkRpcHandlers(board)
  let r = await h['cancel-task']({ taskId: 'ip' })
  assert.equal(r.ok, false); assert.match(r.error, /terminate-agent/); assert.equal(ip.status, 'in-progress')
  r = await h['cancel-task']({ taskId: 'vf' })
  assert.equal(r.ok, false); assert.match(r.error, /terminate-agent/); assert.equal(vf.status, 'verifying')
  r = await h['cancel-task']({ taskId: 'rs' })
  assert.equal(r.ok, false); assert.match(r.error, /归档/); assert.equal(rs.status, 'resolved')
})

test('cancel-task RPC: spawn-pending 边缘回退（清认领位，不留死占位）', async () => {
  const sp = mkTask({ id: 'sp', status: 'in-progress', claimedBy: 'spawn-pending', claimedAt: '2026-01-01T00:00:00Z' })
  const board = mkBoard([sp])
  const h = mkRpcHandlers(board)
  const r = await h['cancel-task']({ taskId: 'sp', reason: 'spawn 在途作废' })
  assert.equal(r.ok, true)
  assert.equal(sp.status, 'cancelled')
  assert.equal(sp.claimedBy, null); assert.equal(sp.claimedAt, null) // 占位回退（与 spawn 失败同口径）
  assert.ok(sp.history.some(function (x) { return x.from === 'in-progress' && x.to === 'cancelled' }))
})

test('task_cancel 工具：与 cancel-task RPC 同一门禁口径（放行/拒绝/幂等）', async () => {
  const t = mkTask({ id: 'x1', status: 'pending' })
  let h = mkRpcHandlers(mkBoard([t]))
  let r = await h.__tools['task_cancel'].execute({ taskId: 'x1', reason: '走工具通道' }, {})
  assert.equal(r.ok, true); assert.equal(t.status, 'cancelled')
  // 幂等：再次取消已取消卡 → alreadyCancelled
  r = await h.__tools['task_cancel'].execute({ taskId: 'x1' }, {})
  assert.equal(r.ok, true); assert.equal(r.alreadyCancelled, true)
  // 执行中拒绝（工具通道同门禁）
  const t2 = mkTask({ id: 'x2', status: 'in-progress', claimedBy: 'run-y' })
  h = mkRpcHandlers(mkBoard([t2]))
  r = await h.__tools['task_cancel'].execute({ taskId: 'x2' }, {})
  assert.equal(r.ok, false); assert.match(r.error, /terminate-agent/)
})

test('restore 清 cancelledAt（task-mv1pqy27）：已取消卡 resetToPending 恢复待办不背取消时间戳（行为级，RPC + 工具双通道）', async () => {
  // RPC 通道（归档 tab「↩ 恢复待办」走 update-task resetToPending）
  const c = mkTask({ id: 'rc1', status: 'cancelled', cancelledAt: '2026-01-01T00:00:00Z' })
  const h = mkRpcHandlers(mkBoard([c]))
  const r = await h['update-task']({ taskId: 'rc1', resetToPending: true })
  assert.equal(r.ok, true); assert.equal(c.status, 'pending')
  assert.equal('cancelledAt' in c, false) // delete 语义：字段消失，不背取消时间戳
  // 工具通道（task_update resetToPending）同口径
  const c2 = mkTask({ id: 'rc2', status: 'cancelled', cancelledAt: '2026-01-01T00:00:00Z' })
  const h2 = mkRpcHandlers(mkBoard([c2]))
  const r2 = await h2.__tools['task_update'].execute({ taskId: 'rc2', resetToPending: true }, {})
  assert.equal(r2.ok, true); assert.equal(c2.status, 'pending')
  assert.equal('cancelledAt' in c2, false)
})

test('terminate 认领位清理与状态无关 + 关 run 结局 terminated（源码级，task-mv1pqy27 死结窗口根修）', () => {
  const rpc = readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8')
  // 认领位清理按命中的 run 角色（rec.role）而非卡状态分支（resolved/archived/cancelled 态也清）
  assert.match(rpc, /if \(rec\) \{\s*if \(rec\.role === 'verifier'\) \{ t\.verifierRun = null; delete t\.verifierRunAt \}/)
  assert.match(rpc, /else \{ t\.claimedBy = null; t\.claimedAt = null \}/)
  // 关 run 结局 outcome:'terminated'（与状态无关，凡 terminate 命中该卡的 run 就关账）
  assert.match(rpc, /closeRunHistory\(sid, taskId, String\(rec\.id\), 'terminated'\)/)
  // stale 兜底仍保留：无 rec 的 verifying 卡仍按状态清 verifierRun（rec 不存在时 rec.role 无从判定）
  assert.match(rpc, /else if \(t\.status === 'verifying'\) \{ t\.verifierRun = null; delete t\.verifierRunAt; ah\(t, 'verifying'/)
  // 接线：dispatch 导出 closeRunHistory + index 注入 rpc（未接线则 doTerminate 走 no-op 兜底，关账失效）
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  const idx = readFileSync(new URL('../index.mjs', import.meta.url), 'utf8')
  assert.match(dsp, /closeRunHistory: closeRunHistory/)
  assert.match(idx, /closeRunHistory: dispatch\.closeRunHistory/)
})

test('task_cancel GUI 按钮门禁：canCancel 三态 + 详情页按钮接线 + confirm 预警 + 产物重组装', () => {
  const ksrc = readFileSync(new URL('../lib/client/kernel.js', import.meta.url), 'utf8')
  const tdsrc = readFileSync(new URL('../lib/client/task-detail.js', import.meta.url), 'utf8')
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  // canCancel 谓词与 canDelete 同三态口径（draft/pending/blocked）
  assert.match(ksrc, /function canCancel\(t\) \{ return !!t && \(t\.status === 'draft' \|\| t\.status === 'pending' \|\| t\.status === 'blocked'\) \}/)
  // confirm 预警 + cancel-task RPC 调用
  assert.ok(ksrc.indexOf('取消后不再派发，可在归档恢复。确认取消') >= 0, 'kernel.js 缺 confirm 预警')
  assert.ok(ksrc.indexOf("rpc('cancel-task'") >= 0, 'kernel.js 缺 cancel-task 调用')
  // 详情页按钮门禁：canCancel(task) 才渲染取消按钮
  assert.ok(tdsrc.indexOf('canCancel(task) ? React.createElement') >= 0, 'task-detail.js 缺 canCancel 门禁')
  assert.ok(tdsrc.indexOf('cancelTask(task.id, task.title, setActionMsg)') >= 0, 'task-detail.js 缺取消按钮接线')
  // 产物重组装：关键接线标记出现在 lib/client.js
  for (const m of ['function canCancel(t)', "rpc('cancel-task'", '取消后不再派发，可在归档恢复', 'canCancel(task) ? React.createElement']) {
    assert.ok(built.indexOf(m) >= 0, 'client.js 缺标记：' + m)
  }
})

// ===== 详情面板「取消」消歧（task-mv493xjs，巡检实证 n-mv2turadjv63 误触 task_cancel）=====
test('详情面板消歧：「取消」改名「取消任务」+ 危险操作区视觉分层 + ✕ 关闭钮（源码+产物双锁）', () => {
  const tdsrc = readFileSync(new URL('../lib/client/task-detail.js', import.meta.url), 'utf8')
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  // ① 新文案源码锁定：按钮标签为「取消任务」，不再出现裸「取消」按钮标签（ic('ban', 10), '取消'）
  assert.ok(tdsrc.indexOf("ic('ban', 10), '取消任务'") >= 0, 'task-detail.js 缺「取消任务」新文案')
  assert.ok(tdsrc.indexOf("ic('ban', 10), '取消')") < 0, 'task-detail.js 仍残留裸「取消」按钮标签')
  // ② 视觉分层：破坏性按钮独立成区（虚线分隔 + 「危险操作」前缀 + aria-label），与表单按钮组拉开
  assert.ok(tdsrc.indexOf("'aria-label': '危险操作'") >= 0, 'task-detail.js 缺危险操作区分组')
  assert.ok(tdsrc.indexOf("borderTop: '1px dashed ' + C.err") >= 0, 'task-detail.js 缺危险区顶部分隔线')
  assert.ok(tdsrc.indexOf('危险操作') >= 0, 'task-detail.js 缺「危险操作」前缀标签')
  // ④ ✕ 关闭钮：详情头部右上显性关闭（与「← 返回看板」同行走 state.detailId = null）
  assert.ok(tdsrc.indexOf("title: '关闭详情面板（返回看板）'") >= 0, 'task-detail.js 缺 ✕ 关闭钮')
  // ③ 产物重组装：新文案/分层/关闭钮全部进 lib/client.js
  for (const m of ["ic('ban', 10), '取消任务'", '危险操作', "title: '关闭详情面板（返回看板）'"]) {
    assert.ok(built.indexOf(m) >= 0, 'client.js 缺标记：' + m)
  }
})

// ===== GUI RPC 操作者回退（task-mv493xjs，巡检次生观察①：流转轨迹 actor 显示 unknown）=====
// 面板 HTTP RPC 无 agent 调用栈 → getActorId() 落 'unknown'；rpcActor 回退 args 自带 sessionId。
test('GUI RPC actor 回退：getActorId=unknown 时流转历史 actor 落会话身份（不再 unknown）', async () => {
  const t = mkTask({ id: 'g1', status: 'pending' })
  const board = mkBoard([t])
  const h = mkRpcHandlers(board, { getActorId: () => 'unknown' })
  const r = await h['cancel-task']({ taskId: 'g1', reason: 'GUI 误建' })
  assert.equal(r.ok, true)
  // actor 不再是 unknown，而是 rpcSessionId(args) 归一出的会话 id（测试桩=FULL_SID）
  assert.ok(t.history.some(function (x) { return x.to === 'cancelled' && x.actor === FULL_SID }), 'history actor 未回退到会话 id')
  assert.ok(!t.history.some(function (x) { return x.actor === 'unknown' }), 'history 仍出现 unknown actor')
  // 正对照：有真实 initiator 时不回退（保持 actor 原值）
  const t2 = mkTask({ id: 'g2', status: 'pending' })
  const h2 = mkRpcHandlers(mkBoard([t2]))
  await h2['cancel-task']({ taskId: 'g2' })
  assert.ok(t2.history.some(function (x) { return x.to === 'cancelled' && x.actor === 'tester' }), '有 initiator 时 actor 被意外改写')
  // 归档通道同口径（GUI 高频操作）
  const t3 = mkTask({ id: 'g3', status: 'resolved' })
  const h3 = mkRpcHandlers(mkBoard([t3]), { getActorId: () => 'unknown' })
  const r3 = await h3['archive-task']({ taskId: 'g3' })
  assert.equal(r3.ok, true)
  assert.ok(t3.history.some(function (x) { return x.to === 'archived' && x.actor === FULL_SID }), '归档 history actor 未回退到会话 id')
})

// ===== 反馈修复（task-mux3uvx3，反馈 n-muw706h1uymy）：归档路径触发父卡收口 + task_resolve 守卫对齐 =====
test('归档双通道触发父卡自动收口：archive-task RPC 与 task_archive 工具同一 archiveApply 口径', async () => {
  // RPC 通道：归档末子卡 → 父卡 in-progress → verifying
  const p = mkTask({ id: 'ep', status: 'in-progress' })
  const k1 = mkTask({ id: 'k1', parentId: 'ep', status: 'resolved' })
  const k2 = mkTask({ id: 'k2', parentId: 'ep', status: 'resolved' })
  const board = mkBoard([p, k1, k2])
  const h = mkRpcHandlers(board)
  const r = await h['archive-task']({ taskId: 'k2' })
  assert.equal(r.ok, true); assert.equal(r.parentUpdated, true)
  assert.equal(p.status, 'verifying')
  assert.equal(p.resolution, 'all subtasks resolved')
  // 工具通道同口径
  const p2 = mkTask({ id: 'ep2', status: 'in-progress' })
  const j1 = mkTask({ id: 'j1', parentId: 'ep2', status: 'resolved' })
  const j2 = mkTask({ id: 'j2', parentId: 'ep2', status: 'resolved' })
  const h2 = mkRpcHandlers(mkBoard([p2, j1, j2]))
  const r2 = await h2.__tools['task_archive'].execute({ taskId: 'j2' }, {})
  assert.equal(r2.ok, true); assert.equal(r2.parentUpdated, true); assert.equal(p2.status, 'verifying')
  // 未凑齐不收口（还剩在跑子卡）：归档其中一张已 resolved 的，父卡不动
  const p3 = mkTask({ id: 'ep3', status: 'in-progress' })
  const m1 = mkTask({ id: 'm1', parentId: 'ep3', status: 'resolved' })
  const m2 = mkTask({ id: 'm2', parentId: 'ep3', status: 'in-progress' })
  const h3 = mkRpcHandlers(mkBoard([p3, m1, m2]), { hasActiveRun: () => true })
  const r3 = await h3['archive-task']({ taskId: 'm1' })
  assert.equal(r3.ok, true); assert.equal('parentUpdated' in r3, false); assert.equal(p3.status, 'in-progress')
})

test('batch-op archive：整批落定后触发父卡收口（第三条归档路径同口径）；未凑齐不收口', async () => {
  // 末两张子卡一次批量归档 → 父卡 verifying（旧路径归档后从不查父卡 → 同样卡死）
  const p = mkTask({ id: 'bp', status: 'in-progress' })
  const b1 = mkTask({ id: 'b1', parentId: 'bp', status: 'resolved' })
  const b2 = mkTask({ id: 'b2', parentId: 'bp', status: 'resolved' })
  const b3 = mkTask({ id: 'b3', parentId: 'bp', status: 'cancelled' })
  const h = mkRpcHandlers(mkBoard([p, b1, b2, b3]))
  const r = await h['batch-op']({ op: 'archive', ids: ['b1', 'b2', 'b3'] })
  assert.equal(r.ok, true); assert.equal(r.done, 3); assert.equal(r.parentsClosed, 1)
  assert.equal(p.status, 'verifying')
  // 未凑齐（还有在跑子卡）→ 不收口、不挂 parentsClosed 字段（返回体老契约不变）
  const p2 = mkTask({ id: 'bp2', status: 'in-progress' })
  const d1 = mkTask({ id: 'd1', parentId: 'bp2', status: 'resolved' })
  const d2 = mkTask({ id: 'd2', parentId: 'bp2', status: 'in-progress' })
  const h2 = mkRpcHandlers(mkBoard([p2, d1, d2]))
  const r2 = await h2['batch-op']({ op: 'archive', ids: ['d1'] })
  assert.equal(r2.ok, true); assert.equal('parentsClosed' in r2, false); assert.equal(p2.status, 'in-progress')
  // 不级联：批量只动显式选中的 id（与单卡 archiveApply 的级联刻意不同）
  assert.equal(d2.status, 'in-progress')
})

test('task_resolve 工具：claimedBy=null 的 in-progress 卡放行主窗口（对齐 RPC 口径）；他人认领照旧拒', async () => {
  // claimedBy=null（parentKick 僵尸 epic / 手动置 in-progress 的无人认领卡）→ 放行（工具已有主窗口门禁）
  const t1 = mkTask({ id: 'u1', status: 'in-progress', claimedBy: null })
  const r1 = await mkRpcHandlers(mkBoard([t1])).__tools['task_resolve'].execute({ taskId: 'u1', status: 'blocked' }, {})
  assert.equal(r1.ok, true); assert.equal(t1.status, 'blocked')
  // verifying + resolution 同样放行（父卡检查仍由 resolveApply 内部触发，行为不变）
  const t2 = mkTask({ id: 'u2', status: 'in-progress', claimedBy: null, pipeline: 'full' })
  const r2 = await mkRpcHandlers(mkBoard([t2])).__tools['task_resolve'].execute({ taskId: 'u2', status: 'verifying', resolution: '手动兜底' }, {})
  assert.equal(r2.ok, true); assert.equal(t2.status, 'verifying')
  // 他人认领 → 照旧拒（既有守卫场景不回归）
  const t3 = mkTask({ id: 'u3', status: 'in-progress', claimedBy: 'other' })
  const r3 = await mkRpcHandlers(mkBoard([t3])).__tools['task_resolve'].execute({ taskId: 'u3', status: 'verifying', resolution: 'x' }, {})
  assert.equal(r3.ok, false); assert.match(r3.error, /not claimed by you/); assert.equal(t3.status, 'in-progress')
  // 本人认领 → 放行
  const t4 = mkTask({ id: 'u4', status: 'in-progress', claimedBy: 'tester', pipeline: 'full' })
  const r4 = await mkRpcHandlers(mkBoard([t4])).__tools['task_resolve'].execute({ taskId: 'u4', status: 'verifying', resolution: 'x' }, {})
  assert.equal(r4.ok, true); assert.equal(t4.status, 'verifying')
})

test('反馈修复接线断言：index.mjs 注入 hasActiveRun + get-tasks 附 tasksHash + kernel 短路分支（源码级）', () => {
  const host = hostSrc()
  // index.mjs：hasActiveRun 定义（runsFor 表有记录且 !settled 即活跃）并注入 createRpc deps
  assert.match(host, /function hasActiveRun\(sid, taskId\) \{ var rec = session\.runsFor\(sid\)\[taskId\]; return !!\(rec && !rec\.settled\) \}/)
  assert.match(host, /hasActiveRun: hasActiveRun,/)
  // rpc.mjs：get-tasks 响应附 tasksHash（现算不落盘）；archiveErr 门禁 = 定义1 + RPC1 + 工具1
  assert.match(host, /d\.tasksHash = tasksHash\(d\.tasks\)/)
  const rpcSrc = readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8')
  assert.equal((rpcSrc.match(/archiveErr\(sid, t\)/g) || []).length, 3)
  // kernel：hash 短路分支存在（hash 相同跳过 tasks 赋值 + notify；老 host 无 hash 恒视为变化）
  // task-mv492for：tasksChanged 叠加 unchanged 闸门（host 条件响应不含 tasks 时绝不清空列表）
  const ksrc = readFileSync(new URL('../lib/client/kernel.js', import.meta.url), 'utf8')
  assert.match(ksrc, /var newHash = \(d && d\.tasksHash\) \|\| ''/)
  assert.match(ksrc, /var tasksChanged = !unchanged && \(!newHash \|\| newHash !== state\.tasksHash\)/)
  assert.match(ksrc, /if \(tasksChanged\) \{[\s\S]*?notify\(\)/)
})

// ===== 无障碍两件套（task-mutrubay，反馈 n-mut9rzpyc7p1）：卡片键盘可达 + 详情页「流转到」按钮组（源码级断言）=====
test('无障碍接线：卡片 role/tabIndex/aria-label/onKeyDown/焦点框 + 详情页流转按钮组（源码级）', () => {
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  // ① 卡片键盘可达：button 角色 + Tab 序 + 读屏标签（标题+状态）+ Enter/Space 与点击共用同一激活函数 + 主题色焦点框
  assert.match(cli, /role: 'button', tabIndex: 0, 'aria-label': t\.title \+ '（' \+ \(statusLabels\[t\.status\] \|\| t\.status\) \+ '）'/)
  assert.match(cli, /onKeyDown: function \(e\) \{ if \(e\.key === 'Enter' \|\| e\.key === ' '\) \{ e\.preventDefault\(\); activate\(\) \} \}/)
  assert.match(cli, /onClick: activate,/) // 点击与键盘同一条激活路径（多选=切换选中，否则开详情）
  assert.match(cli, /outline: isCardFocus\(t\.id\) \? '2px solid ' \+ C\.brand : 'none'/) // 主题色焦点框（非浏览器默认蓝框）
  assert.match(cli, /function isCardFocus\(id\)/) // 焦点态走 state 现算（轮询重渲染不丢焦点框）
  // ② 详情页「流转到」按钮组：合法迁移表 + 组容器（读屏可报组名）+ 四状态按钮文案
  assert.match(cli, /var FLOW_DEF = \{/)
  assert.match(cli, /role: 'group', 'aria-label': '状态流转'/)
  assert.match(cli, /'⇄ 流转到：'/)
  assert.match(cli, /'▶ 开始处理'/); assert.match(cli, /'✅ 提交验收'/); assert.match(cli, /'⛔ 标记阻塞'/)
  assert.match(cli, /'↩ 重投待办'/); assert.match(cli, /'✔ 验收通过'/); assert.match(cli, /'↩ 驳回重投'/)
  // 迁移通道与拖拽 transition() 同 RPC 族（host 门禁不变）；失败原因 ⚠️ 回显 actionMsg 行
  assert.match(cli, /function flowTo\(to\)/)
  assert.match(cli, /p = rpc\('claim-task', \{ taskId: task\.id \}\)/)
  assert.match(cli, /p = rpc\('update-task', \{ taskId: task\.id, resetToPending: true \}\)/)
  assert.match(cli, /p = rpc\('resolve-task', \{ taskId: task\.id, status: 'verifying', resolution: res \}\)/)
  assert.match(cli, /p = rpc\('verify-task', \{ taskId: task\.id, verdict: 'approved' \}\)/)
  assert.match(cli, /setActionMsg\('⚠️ 流转失败：' \+ \(r\.error \|\| '未知错误'\)\)/)
})

// ===== no-root 刷屏根治（task-muuf0o7a）：poolCycle root 闸门 + 短 id 幻影板防线 =====
// 事故链：幻影板 tasks-cc24eb5c.json（裸短 id 建出）滞留 pending 卡 → poolCycle 每 15s
// pickDispatch 成功→占位 claim→spawnOneShot 才发现无活 root→console.error→占位超时回收
// →下轮再来，永久 spam。根治 = ①poolCycle 入口 root 闸门（无 root 不派发不写盘零日志）
// + ②touchSession/create-task 拒绝不完整短 id（import- 前缀放行）。

test('isFullSessionId：裸短 id/空值/unknown 拒绝；完整 root id 与 import- 前缀放行', () => {
  assert.equal(isFullSessionId('cc24eb5c'), false)           // 裸短 id（本次幻影板元凶）
  assert.equal(isFullSessionId(''), false)
  assert.equal(isFullSessionId(null), false)
  assert.equal(isFullSessionId(undefined), false)
  assert.equal(isFullSessionId('unknown'), false)
  assert.equal(isFullSessionId('abcdefghij-k'), false)       // 长度 <20
  assert.equal(isFullSessionId('abcdefghijklmno-pqrst'), false) // ≥20 但只有一个 '-'
  assert.equal(isFullSessionId('-abcdefghij-klmnopqr'), false)  // 首字符即 '-' 不算结构
  assert.equal(isFullSessionId('session-cc24eb5c-702c-4f7d-a1b2c3d4e5f6'), true)
  assert.equal(isFullSessionId('import-sess_df0837fa-1'), true) // import- 前缀板合法放行
})

test('touchSession：不完整短 id 不注册进已知会话集合（幻影板不进心跳轮询）', () => {
  const known = {}
  const session = createSession({}, { knownSessions: known, feedbackCache: {}, activeRuns: {}, dispatchedEver: {} })
  session.touchSession('cc24eb5c')     // 裸短 id → 拒绝
  session.touchSession('unknown')      // 既有排除项不变
  session.touchSession(null)
  session.touchSession('session-cc24eb5c-702c-4f7d-a1b2c3d4e5f6') // 完整 id → 注册
  session.touchSession('import-sess_df0837fa-1')                  // import- 前缀 → 放行
  assert.deepEqual(Object.keys(known).sort(), ['import-sess_df0837fa-1', 'session-cc24eb5c-702c-4f7d-a1b2c3d4e5f6'].sort())
})

// poolCycle 直调 harness：ctx 不给 timer（15s 心跳 IIFE 跳过），deps 全 mock，计数读/写/日志
// ctxOver（第三参，可选）：覆盖 ctx 面（如注入 subagents 让真 spawnOneShot 跑起来——回执开关行为测试用）
function mkDispatch(board, over, ctxOver) {
  const counters = { reads: 0, writes: 0, errs: [] }
  const dispatch = createDispatch(
    // 创建期无条件触达：effect（卸载清理注册）/ get('systemPrompt' 引导段)；不给 timer/agents/subagents
    Object.assign({ fs: {}, effect: function () {}, get: function () { return null } }, ctxOver || {}),
    { knownSessions: {}, dispatchedEver: {}, badModels: {}, teamModeCache: {}, activeRuns: {} },
    Object.assign({
      rt: async () => { counters.reads++; return board },
      wt: async () => { counters.writes++ },
      mutateLocked: async (sid, fn) => { counters.writes++; return fn(board) },
      kickCycle: () => {},
      rootForSession: () => undefined, // 默认无活 root（幻影板/死会话场景）
      sessionCwd: () => '', withTimeout: (p) => p, runsFor: () => ({}), feedbackOn: () => true,
      pushSysNote: () => {}, maybeNotify: () => {}, notifyTaskDone: () => {},
    }, over || {}))
  return { dispatch, counters }
}

test('poolCycle root 闸门：无活 root → 直接返回 undefined，不读盘/不写盘/零日志（根治 15s 刷屏）', async () => {
  const { dispatch, counters } = mkDispatch(mkBoard([mkTask()])) // 板上有 pending 卡也不进循环
  const origErr = console.error
  console.error = function () { counters.errs.push(Array.prototype.join.call(arguments, ' ')) }
  try {
    const r = await dispatch.poolCycle('cc24eb5c')
    assert.equal(r, undefined) // 调用方（kickCycle/15s 心跳）忽略返回值，签名兼容
    assert.equal(counters.reads, 0)  // rt 都没跑：零读盘
    assert.equal(counters.writes, 0) // 零写盘
    assert.deepEqual(counters.errs, []) // 零日志
  } finally { console.error = origErr }
})

test('poolCycle root 闸门：有活 root → 正常进循环（空板走空闲快进返回 snap，不写盘）', async () => {
  const board = mkBoard([])
  const { dispatch, counters } = mkDispatch(board, { rootForSession: () => ({ id: FULL_SID }) })
  const r = await dispatch.poolCycle(FULL_SID)
  assert.ok(r && Array.isArray(r.tasks)) // 空闲快进返回 snap（闸门未误伤正常路径）
  assert.equal(counters.reads, 1)
  assert.equal(counters.writes, 0) // 空板无残留 poolStatus/dispatchInfo → 快进不写盘
})

test('create-task RPC：不完整短 id sessionId → 报错不建板；import- 前缀与正常路径放行', async () => {
  // rpcSessionId 覆写为「尊重显式 sessionId 入参」（生产行为：args.sessionId 优先于 actor 归一）
  const honorSid = { rpcSessionId: (args) => (args && args.sessionId) || FULL_SID }
  // ① 裸短 id → 拒绝且不落任务（防幻影板）
  const board = mkBoard([])
  const r = await mkRpcHandlers(board, honorSid)['create-task']({ title: 'T', description: 'd', sessionId: 'cc24eb5c' })
  assert.equal(r.ok, false)
  assert.match(r.error, /sessionId 不完整/)
  assert.equal(board.tasks.length, 0)
  // ② import- 前缀板 → 放行（导入会话是合法板，别误伤）
  const board2 = mkBoard([])
  const r2 = await mkRpcHandlers(board2, honorSid)['create-task']({ title: 'T', description: 'd', sessionId: 'import-sess_df0837fa-1' })
  assert.equal(r2.ok, true)
  assert.equal(board2.tasks.length, 1)
  // ③ 不传 sessionId（正常路径，归一为完整 root id）→ 放行，返回体形态不变
  const board3 = mkBoard([])
  const r3 = await mkRpcHandlers(board3, honorSid)['create-task']({ title: 'T', description: 'd' })
  assert.equal(r3.ok, true)
  assert.equal(board3.tasks.length, 1)
})

test('no-root 刷屏根治接线断言（源码级）：闸门/防线/兜底注释均在位', () => {
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  const ses = readFileSync(new URL('../lib/session.mjs', import.meta.url), 'utf8')
  const rpc = readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8')
  // ① poolCycle 入口即 root 闸门（闸门必须在 rt 读盘之前——不读盘才谈得上零 IO）
  assert.match(dsp, /async function poolCycle\(sid\) \{[\s\S]{0,900}if \(!rootForSession\(sid\)\) return undefined[\s\S]{0,200}var snap = await rt\(sid\)/)
  // spawnOneShot 的 console.error 兜底保留 + 注释说明闸门在上游
  assert.match(dsp, /console\.error\('\[task-board\] no root agent for session ' \+ sid \+ ', skip spawn'\)/)
  assert.match(dsp, /poolCycle 入口已有 root 存活早闸门/)
  // ② touchSession 注册口接入 isFullSessionId；纯函数出口 + rpc.mjs 直引
  // ② touchSession 注册口接入 isFullSessionId；纯函数出口 + rpc.mjs 直引（task-mwzzub2w：目录统一源 childSessionsOf 同款直引出口）
  assert.match(ses, /export function isFullSessionId\(sid\)/)
  assert.match(ses, /sid !== 'unknown' && isFullSessionId\(sid\)\) knownSessions\[sid\]/)
  assert.match(rpc, /import \{ isFullSessionId, isRootSessionHeader, childSessionsOf, liveChildSessionsOf \} from '\.\/session\.mjs'/)
  // create-task handler 校验在 mutateLocked 之前（拒绝时不建板）
  // 窗口放宽到 700：幻影板防线与 return mutateLocked 之间新增了 hooks 角色门禁（本批 hooks=agent run；
  // hooks 是高权限入口，只许主窗口设置），防线本身仍紧随 handler 开头
  assert.match(rpc, /handle\('create-task', async function \(args\) \{ var sid = rpcSessionId\(args\);[\s\S]{0,700}if \(!isFullSessionId\(sid\)\) return \{ ok: false, error: 'sessionId 不完整[\s\S]{0,300}return mutateLocked/)
})

// ===== isRoot 蝶变防抖（task-muupr8ld，反馈 n-muuerxv9ijxs）=====
// 根因：host get-tasks 现算 isRoot（agents.roots() 含本 sid），生成开始/结束瞬间 agents 树重建有瞬态窗口
// 返回假 false；旧口径一次 false 就强收抽屉（state.open=false）→「看板在生成状态切换时突然消失」。
// 修法：客户端防抖——曾确认 true 的会话需连续 3 次 false 才收；从未 true 的子代理会话即时收起；
// 三处消费点（强收/按钮/面板）+ 活动心跳省流统一读 isRootStable；会话切换重置防抖态。
test('isRoot 蝶变防抖（源码级）：计数器 + 连续 3 次阈值 + everTrue 门锁 + 新会话即时收紧', () => {
  const ksrc = readFileSync(new URL('../lib/client/kernel.js', import.meta.url), 'utf8')
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  // ① 防抖态三字段入 state（everTrue/连续 false 计数/稳定值）
  assert.match(ksrc, /isRoot: true, isRootEverTrue: false, isRootFalseN: 0, isRootStable: true/)
  // ② 阈值常量 = 3（host 3s 心跳 ≈ 9s），注释写明为什么防抖/为什么子代理不防抖
  assert.match(ksrc, /var IS_ROOT_FALSE_LIMIT = 3/)
  assert.match(ksrc, /为什么防抖：host rpc\.mjs L97 的 isRoot 是每次 get-tasks 现算的/)
  assert.match(ksrc, /为什么子代理会话不防抖：everTrue=false 的会话（新打开的子代理）立即 isRootStable=false/)
  // ③ 防抖器本体：true → 清零+everTrue+stable；从未 true → 即时 false（门锁）；everTrue 则累计到阈值才翻
  assert.match(ksrc, /function applyIsRoot\(rawIsRoot\) \{/)
  assert.match(ksrc, /if \(rawIsRoot\) \{[\s\S]{0,400}state\.isRootEverTrue = true/)
  assert.match(ksrc, /state\.isRootFalseN = 0[\s\S]{0,80}state\.isRootStable = true/)
  assert.match(ksrc, /else if \(!state\.isRootEverTrue\) \{[\s\S]{0,120}state\.isRootStable = false/)
  assert.match(ksrc, /state\.isRootFalseN\+\+[\s\S]{0,200}if \(state\.isRootFalseN >= IS_ROOT_FALSE_LIMIT\) state\.isRootStable = false/)
  // ④ 轮询只把原始值喂给防抖器（不再直写 state.isRoot）
  assert.match(ksrc, /applyIsRoot\(!d \|\| d\.isRoot !== false\)/)
  assert.doesNotMatch(ksrc, /state\.isRoot = !d \|\| d\.isRoot !== false/)
  // ⑤ 三处消费点 + 活动心跳省流统一读 isRootStable（不得再读单次 isRoot 原始值）
  assert.match(ksrc, /if \(!state\.isRootStable && state\.open\) \{ state\.open = false; state\.detailId = null \}/) // L303 强收
  assert.match(ksrc, /if \(!state\.sessionId \|\| !state\.isRootStable \|\| !state\.open\) return/)                        // 省流轮询
  assert.match(ksrc, /setIsOpen\(state\.open\); setIsRoot\(state\.isRootStable\)/)                                        // 按钮
  assert.match(ksrc, /if \(!isRoot\) return null \/\/ 子代理会话不显示看板入口（读 isRootStable/)
  assert.match(ksrc, /if \(!state\.isRootStable\) return null \/\/ 子代理会话不渲染看板面板（读 isRootStable/)
  assert.doesNotMatch(ksrc, /state\.isRoot === false/) // 旧口径已根除（消费点不再看单次值）
  // ⑥ 会话切换重置防抖态（旧会话的"曾确认 true"不得漂到新会话）
  assert.match(ksrc, /state\.isRootEverTrue = false; state\.isRootFalseN = 0; state\.isRootStable = false; notify\(\); fetchTasks\(\); fetchChildren\(\)/)
  // ⑦ 产物体重组装：断言在源码与 lib/client.js 产物上同口径
  assert.match(cli, /var IS_ROOT_FALSE_LIMIT = 3/)
  assert.match(cli, /isRootEverTrue: false, isRootFalseN: 0, isRootStable: true/)
  assert.equal((cli.match(/applyIsRoot\(/g) || []).length, 2) // 定义 1 + 轮询调用 1
})

test('isRoot 持久语义：host 侧改读 parentSession（根=无父），防抖仍指回客户端', () => {
  const rpcSrc = readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8')
  // isRoot 持久判定入口：根会话=无父，不再读活跃 roots() 集
  assert.match(rpcSrc, /async function isRootPersistent\(sid\)/)
  // task-mv59nn9m + task-mwqu2mmq：持久与活跃回退统一走 isRootSessionHeader——
  // 无父=根；parentSession + delegationDepth=0 的 fork/seed 主会话也认根；显式 origin=subagent 优先拒绝。
  assert.match(rpcSrc, /return isRootSessionHeader\(snap\.header\)/)
  assert.match(rpcSrc, /return isRootSessionHeader\(all\[i\]\.session && all\[i\]\.session\.header\)/)
  assert.match(rpcSrc, /d\.isRoot = await isRootPersistent\(sid\)/)
  // 指针注释：防抖仍在客户端 kernel.js applyIsRoot，曾确认 true 需连续 3 次 false 才收
  assert.match(rpcSrc, /防抖仍在客户端：kernel\.js applyIsRoot/)
  assert.match(rpcSrc, /曾确认 true 的会话需连续 3 次/)
})

// ===== fork 会话认根（task-mv59nn9m，用户报障：ontology_ai「本体数据平台开发」fork 会话看板不可见）=====
// 根因：isRootPersistent stat 主源旧判据 `!header.parentSession` 把 fork/seed 会话
//（v3→v4 迁移产物：parentSession 有值 + delegationDepth:0 + isSeeded:true）误判非根 → isRoot:false → 看板入口消失。
// 修法：判据改 `!h.parentSession || (typeof h.delegationDepth==='number' && h.delegationDepth===0)`；
// delegationDepth 缺省（v3 时代老会话无此字段）且有 parentSession 时维持非根保守判定（兼容 v3 时代子代理）。
test('isRootPersistent 判据 delegationDepth（行为级）：fork 认根 / 子代理非根 / 老形态保守 / 真根不变', async () => {
  function mkPersistCtx(header) {
    return { get: function (name) { if (name === 'sessionPersistence') return { stat: async function () { return { header: header } } }; return undefined } }
  }
  // ① fork/seed 头（parentSession 有 + delegationDepth 0）→ 根（本卡修复目标）
  const h1 = mkRpcHandlers(mkBoard([]), null, mkPersistCtx({ parentSession: 'session-parent', delegationDepth: 0 }))
  assert.equal((await h1['get-tasks']({})).isRoot, true)
  // ② 真子代理头（parentSession 有 + delegationDepth 1）→ 非根
  const h2 = mkRpcHandlers(mkBoard([]), null, mkPersistCtx({ parentSession: 'session-parent', delegationDepth: 1 }))
  assert.equal((await h2['get-tasks']({})).isRoot, false)
  // ③ 老形态头（parentSession 有 + delegationDepth 缺省，v3 时代会话）→ 非根（保守判定不放行）
  const h3 = mkRpcHandlers(mkBoard([]), null, mkPersistCtx({ parentSession: 'session-parent' }))
  assert.equal((await h3['get-tasks']({})).isRoot, false)
  // ④ 真根（无 parentSession）→ 根
  const h4 = mkRpcHandlers(mkBoard([]), null, mkPersistCtx({}))
  assert.equal((await h4['get-tasks']({})).isRoot, true)
  // ⑤ 活跃 agents 回退（无 sessionPersistence）：事发主 fork 同样认根，不能再走 !parentSession 旧口径
  const forkHeader = { parentSession: 'session-parent', delegationDepth: 0, isSeeded: true }
  const h5 = mkRpcHandlers(mkBoard([]), null, { agents: { list: () => [{ id: FULL_SID, session: { header: forkHeader } }] } })
  assert.equal((await h5['get-tasks']({})).isRoot, true)
  // ⑥ 活跃 agents 回退的显式子代理仍非根
  const childHeader = { parentSession: 'session-parent', delegationDepth: 0, origin: 'subagent' }
  const h6 = mkRpcHandlers(mkBoard([]), null, { agents: { list: () => [{ id: FULL_SID, session: { header: childHeader } }] } })
  assert.equal((await h6['get-tasks']({})).isRoot, false)
})

// ===== list-children 契约迁移（task-mwzzub2w，rc.5；截图故障 n-mwzztin5okiv：subs.listChildren is not a function）=====
// 行为级：rc.5 宿主 subagents 无 listChildren → RPC 走 agents.list()+parentSession/origin 过滤直接子代理；
// 无任何目录能力 → 空列表 ok:true 不冒 TypeError；旧 listChildren 路径原样兼容。
const KID1 = 'session-kid-00000000-aaaa-bbbb-cccc-ddddeeee0001'
const KID_FORK = 'session-fork-0000000-aaaa-bbbb-cccc-ddddeeee0002'
const KID_GRAND = 'session-grand-0000000-aaaa-bbbb-cccc-ddddeeee0003'
const KID_OTHER = 'session-othr-00000000-aaaa-bbbb-cccc-ddddeeee0004'
test('list-children rc.5 路径：无 listChildren → agents.list 过滤只收直接子代理；无目录能力不抛 TypeError', async () => {
  // rc.5 宿主形态：subagents 服务在位（start/sendMessage/interrupt）但无 listChildren
  const rc5ctx = {
    subagents: { list: () => ['p'], getProvider: () => ({ inheritsParentContext: false }), start: async () => ({}), startContinuable: async () => ({}), sendMessage: async () => ({}), interrupt: () => {} },
    agents: {
      list: () => [
        { id: KID1, label: 'worker:task-x', session: { header: { id: KID1, parentSession: FULL_SID, origin: 'subagent', delegationDepth: 1 } } },
        { id: KID_FORK, session: { header: { id: KID_FORK, parentSession: FULL_SID, delegationDepth: 0, isSeeded: true } } }, // 主 fork/seed：排除
        { id: KID_GRAND, session: { header: { id: KID_GRAND, parentSession: KID1, origin: 'subagent', delegationDepth: 2 } } }, // 孙代理：排除
        { id: KID_OTHER, session: { header: { id: KID_OTHER, parentSession: 'session-somewhere-else-000000000009', origin: 'subagent', delegationDepth: 1 } } }, // 别家子代理：排除
        { id: FULL_SID, session: { header: { id: FULL_SID, delegationDepth: 0 } } }, // 无父子主会话：排除
      ],
    },
  }
  const h = mkRpcHandlers(mkBoard([]), null, rc5ctx)
  const r = await h['list-children']({})
  assert.equal(r.ok, true)
  assert.deepEqual(r.children, [{ id: KID1, label: 'worker:task-x' }], '只收 parentSession===sid 且 origin=subagent 的直接子代理')
  // 事故原形回归：无 listChildren 且无 agents（更老宿主）→ 不再冒 TypeError，安静返回空列表
  const rOld = await mkRpcHandlers(mkBoard([]), null, { subagents: { list: () => ['p'] } })['list-children']({})
  assert.equal(rOld.ok, true)
  assert.deepEqual(rOld.children, [])
  assert.equal('error' in rOld, false, '目录能力缺失不是本板故障：不冒错（旧实现此处会撞 TypeError 进 error 字段）')
  // 旧路径兼容：listChildren 在位 → 原样透传（含异常 → error 字段，客户端可见化口径不变）
  const rLegacy = await mkRpcHandlers(mkBoard([]), null, { subagents: { listChildren: async () => [{ sessionId: 'c1', label: 'worker:k1' }, { id: 'c2' }] } })['list-children']({})
  assert.deepEqual(rLegacy.children, [{ id: 'c1', label: 'worker:k1' }, { id: 'c2', label: '' }])
  const rLegacyErr = await mkRpcHandlers(mkBoard([]), null, { subagents: { listChildren: async () => { throw new Error('boom') } } })['list-children']({})
  assert.equal(rLegacyErr.ok, true); assert.deepEqual(rLegacyErr.children, []); assert.match(rLegacyErr.error, /boom/)
})

// ===== list-children 挂起根修（task-mx2vny9k）：UI 直查面切活体目录，持久 listDescendants 只留给带超时保护的恢复/哨兵 =====
// v1.9.14 重启后真机实证：get-tasks 200 正常、list-children >120s 无返回（listDescendants 持久查询
// 永久 pending，UI 直查面无超时被拖挂）。行为级：挂死持久查询在位 + agents.list 有活子代理 → RPC
// 立即返回 live children（1s 竞速锁「不得无界等待」）；无 live child → 空数组；冷子会话不在活体表
// 是 UI 面可接受代价——死亡判定红线在 reconcile/哨兵侧（见 settle-stop-interrupt / 源码级接线断言）。
test('list-children 挂起根修（task-mx2vny9k）：listDescendants 永久 pending 时仍立即返回 live children；无 live child 返回空数组', async () => {
  const descCalls = []
  const hangCtx = {
    subagents: {
      // v1.9.14 重启后真机形态：持久 catalog 查询永久挂起；另留 start 等无关服务避免误触其他路径
      listDescendants: function () { descCalls.push(1); return new Promise(function () {}) },
      list: () => ['mock'], start: async () => ({}), sendMessage: async () => ({}), interrupt: () => {},
    },
    agents: {
      list: () => [
        { id: KID1, label: 'worker:task-x', session: { header: { id: KID1, parentSession: FULL_SID, origin: 'subagent', delegationDepth: 1 } } },
        { id: KID_FORK, session: { header: { id: KID_FORK, parentSession: FULL_SID, delegationDepth: 0, isSeeded: true } } }, // 主 fork/seed：排除
        { id: KID_GRAND, session: { header: { id: KID_GRAND, parentSession: KID1, origin: 'subagent', delegationDepth: 2 } } }, // 孙代理：排除
      ],
    },
  }
  const h = mkRpcHandlers(mkBoard([]), null, hangCtx)
  // 无界等待防线：1s 竞速——旧实现会 await 挂死的 listDescendants 永不返回
  const r = await Promise.race([
    h['list-children']({}),
    new Promise((_, rej) => setTimeout(() => rej(new Error('list-children 无界等待回归：1s 未返回')), 1000)),
  ])
  assert.equal(r.ok, true)
  assert.deepEqual(descCalls, [], 'list-children RPC 不得触碰持久 listDescendants（挂死源）')
  assert.deepEqual(r.children, [{ id: KID1, label: 'worker:task-x' }], '立即返回 live children（直接子代理过滤不回退：主 fork/孙代理排除）')
  // 无 live child（agents.list 空表 + 挂死持久查询在位）→ 安静返回空数组，不等待不冒错
  const hEmpty = mkRpcHandlers(mkBoard([]), null, {
    subagents: { listDescendants: () => new Promise(function () {}) },
    agents: { list: () => [] },
  })
  const rEmpty = await Promise.race([
    hEmpty['list-children']({}),
    new Promise((_, rej) => setTimeout(() => rej(new Error('空活体表也不得等待持久查询')), 1000)),
  ])
  assert.equal(rEmpty.ok, true)
  assert.deepEqual(rEmpty.children, [], '无 live child → 空数组（UI 面安静返回，不是挂起也不是 error）')
  assert.equal('error' in rEmpty, false)
  // 边界：无 listChildren、无 agents.list、只有挂死的 listDescendants → null → 空列表 ok:true
  const rNoLive = await mkRpcHandlers(mkBoard([]), null, { subagents: { listDescendants: () => new Promise(function () {}) } })['list-children']({})
  assert.equal(rNoLive.ok, true)
  assert.deepEqual(rNoLive.children, [], '活体面缺席 → 空列表（不退回持久查询兜底，不冒错）')
  assert.equal('error' in rNoLive, false)
})

test('list-children 挂起根修（源码级）：RPC 切 liveChildSessionsOf 活体目录；reconcile/哨兵/终止核验仍走 childSessionsOf 持久主源 + 既有超时', () => {
  const rpc = readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8')
  const settleSrc = readFileSync(new URL('../lib/settle.mjs', import.meta.url), 'utf8')
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  // ① list-children RPC：活体目录 liveChildSessionsOf——UI 直查面不得无界等待持久查询
  assert.match(rpc, /handle\('list-children', async function \(args\) \{ var sid = rpcSessionId\(args\); var q = liveChildSessionsOf\(ctx, sid\)/)
  // list-children 的 handle 体内不得再出现 childSessionsOf（防将来手滑改回持久主源）
  const lcBody = rpc.slice(rpc.indexOf("handle('list-children'"), rpc.indexOf("handle('list-children'") + 1200)
  assert.doesNotMatch(lcBody, /childSessionsOf\(/, 'list-children handle 体内不得调用 childSessionsOf（持久查询挂死源）')
  // ② 终止核验（rpc.mjs blindTarget 路径）保持 childSessionsOf 持久主源 + 3s 超时兜底（挂死不能拖住 terminate）
  assert.match(rpc, /var kidsQ = childSessionsOf\(ctx, sid, makeSignal\(\)\)/)
  assert.match(rpc, /listChildren 核验超时/)
  // ③ 重启 reconcile（settle.mjs）保持 childSessionsOf + withTimeout 5s（agents.list 空结果不当冷会话死亡证据）
  assert.match(settleSrc, /var q = childSessionsOf\(ctx, sid\)/)
  assert.match(settleSrc, /await withTimeout\(q, 5000, 'reconcile listChildren'\)/)
  // ④ 死会话哨兵（dispatch.mjs）保持 childSessionsOf + withTimeout 5s
  assert.match(dsp, /q = childSessionsOf\(ctx, sid\)/)
  assert.match(dsp, /withTimeout\(q, 5000, '死会话哨兵 listChildren'\)/)
  // ⑤ 活体目录出口在 session.mjs 导出（与 childSessionsOf 同源双出口）
  const ses = readFileSync(new URL('../lib/session.mjs', import.meta.url), 'utf8')
  assert.match(ses, /export function liveChildSessionsOf\(ctx, sid, signal\)/)
  // 活体目录体内永不调用 listDescendants（挂死源红线）
  const liveBody = ses.slice(ses.indexOf('export function liveChildSessionsOf'), ses.indexOf('export function liveChildSessionsOf') + 2400)
  assert.doesNotMatch(liveBody, /listDescendants/, 'liveChildSessionsOf 体内不得出现 listDescendants')
})

// ===== 史诗 hooks UI（task-muuw56yf）：卡片相位徽章 + 详情页 hooks 编辑区 =====
// 依赖卡 task-muuw4ov7 落地的真实字段契约（本文件上方 hooks 测试段即其口径）：
//   epic.hooks = { pre: { enabled, prompt, state, runId, pending? }, post: 同构 }；state ∈ idle|running|done|failed；
//   hook run 记在 epic.runs[]（role 'hook-pre'/'hook-post'，{ role, id, at, endedAt, outcome, model }）；
//   update-task RPC 的 hooks 字段浅合并，normalizeHooks 对缺省 state 归零成 idle（故 UI 必须透传 state/runId）；
//   hooks 只许主窗口设置（UI 不做权限预判，失败原因原样回显）。
test('hooks 卡片相位徽章（源码级）：三态文案 + err 色 + 无 hooks 零渲染', () => {
  const card = readFileSync(new URL('../lib/client/board-list.js', import.meta.url), 'utf8')
  // 相位判定唯一出处：hookBadgeOf（读 t.hooks，未声明直接 null = 老卡零渲染）
  assert.match(card, /function hookBadgeOf\(t\) \{/)
  assert.match(card, /var h = t && t\.hooks\n      if \(!h\) return null/)
  // 三个相位文案 + 徽章优先级：failed（pre|post）> pre running > post running > 不渲染
  assert.match(card, /'⚠️ hook 失败待裁决'/)
  assert.match(card, /'⏳ 前置准备中'/)
  assert.match(card, /'🧪 收尾中'/)
  assert.match(card, /if \(\(pre && pre\.state === 'failed'\) \|\| \(post && post\.state === 'failed'\)\) \{/)
  assert.match(card, /if \(pre && pre\.state === 'running'\) return \{ txt: '⏳ 前置准备中'/)
  assert.match(card, /if \(post && post\.state === 'running'\) return \{ txt: '🧪 收尾中'/)
  assert.match(card, /return null\n    \}/) // 末尾兜底：idle / done 不占位
  // 只有「已声明且 enabled」的点位参与相位判定（停用的点位不该报 running/failed）
  assert.match(card, /var pre = \(h\.pre && h\.pre\.enabled\) \? h\.pre : null/)
  assert.match(card, /var post = \(h\.post && h\.post\.enabled\) \? h\.post : null/)
  // 失败徽章走 err 色（与既有 escalation 视觉同源）
  assert.match(card, /return \{ txt: '⚠️ hook 失败待裁决', color: C\.err,/)
  // 挂载点：与「📦 史诗 · x/y」并存（史诗卡限定，相位是附加过程态而非替代进度）
  assert.match(card, /epic \? hookPhaseBadge\(t\) : null,/)
  assert.match(card, /'📦 史诗 · ' \+ csDone \+ '\/' \+ cs\.total/)
  // 组装产物里也要有（require build-client 先跑；npm pretest 已保证）
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  for (const s of ['⏳ 前置准备中', '🧪 收尾中', '⚠️ hook 失败待裁决']) assert.ok(built.includes(s), '产物应含相位文案：' + s)
})

test('hooks 详情页编辑区（源码级）：开关 + prompt + state/耗时 + 失败跳裁决 + run 跳会话 + 保存通道', () => {
  const src = readFileSync(new URL('../lib/client/task-detail.js', import.meta.url), 'utf8')
  // ① 挂载与门禁：史诗（有子任务）或已声明 hooks 才渲染，普通老卡整块不出现
  assert.match(src, /function HooksSection\(props\) \{/)
  assert.match(src, /var kids = state\.tasks\.filter\(function \(x\) \{ return x\.parentId === task\.id \}\)/)
  assert.match(src, /var declared = !!\(kHooks && \(kHooks\.pre \|\| kHooks\.post\)\)/)
  assert.match(src, /if \(kids\.length === 0 && !declared\) return null/)
  // key=task.id 挂载：切换任务重挂组件，编辑缓冲不串卡
  assert.match(src, /React\.createElement\(HooksSection, \{ key: task\.id, task: task \}\)/)
  // ② 两行同构：enabled 开关（原生 checkbox）+ prompt 文本框（薄框架语义写进 placeholder）
  assert.match(src, /phaseRow\('pre', '⏳ 前置（pre）'/)
  assert.match(src, /phaseRow\('post', '🧪 收尾（post）'/)
  assert.match(src, /type: 'checkbox', checked: !!b\.enabled, onChange: function \(e\) \{ setPhase\(ph, \{ enabled: e\.target\.checked \}\) \}/)
  assert.match(src, /placeholder: '补充指令（可选）——前置=让子任务具备开跑条件；后置=把这批活收口。具体动作由 hook agent 自行决策'/)
  // ③ state 展示四态 + 未启用 + 耗时（运行中=已跑、落定=净耗时）
  assert.match(src, /\{ idle: \{ label: off \? '未启用' : '待运行', color: C\.text2 \}, running: \{ label: '运行中', color: C\.brand \}, done: \{ label: '已完成', color: C\.ok \}, failed: \{ label: '失败', color: C\.err \} \}/)
  assert.match(src, /if \(st === 'running'\) dur = '已跑 ' \+ elapsedSince\(run\.at\)/)
  assert.match(src, /else if \(run\.endedAt\) dur = '耗时 ' \+ fmtDur\(/)
  // ④ 失败 → 「前往裁决」：同页锚点跳转（裁决区 id 固定，DetailView 已挂 id）
  assert.match(src, /m\.state === 'failed' \? React\.createElement\('button', \{ onClick: goArbitration/)
  assert.match(src, /'前往裁决'/)
  assert.match(src, /function goArbitration\(\) \{ var el = document\.getElementById\('tskb-escalation'\); if \(el && el\.scrollIntoView\) el\.scrollIntoView\(\{ block: 'center' \}\) \}/)
  assert.match(src, /React\.createElement\('div', \{ id: 'tskb-escalation'/)
  // ⑤ run 跳会话（照 verifierRun 跳转既有模式）+ post 的 run id 落在 verifierRun 位
  assert.match(src, /onClick: function \(\) \{ if \(uiWorkspaceSvc\) uiWorkspaceSvc\.openSession\(m\.run\.id\) \}/)
  assert.match(src, /var rid = runId \|\| \(phase === 'post' \? task\.verifierRun : null\)/)
  assert.match(src, /var role = 'hook-' \+ phase/)
  // ⑥ 保存通道：update-task RPC 的 hooks 字段（UI 不做权限判断，失败原因原样 ⚠️ 回显）
  assert.match(src, /rpc\('update-task', \{ taskId: task\.id, hooks: \{ pre: pre\.item, post: post\.item \} \}\)/)
  assert.match(src, /if \(r && r\.ok === false\) \{ setMsg\('⚠️ ' \+ \(r\.error \|\| '保存失败'\)\); return \}/)
  // ⓪ 防再发（2026-10-05 详情页崩板事故）：组件首行必须完成 React hook 解构——bundler 只注入 React 本体，
  //    裸用 useState = 运行期 ReferenceError → shell 容错层卸载整个 shell.overlay（看板整体消失）
  assert.match(src, /function HooksSection\(props\) \{\s+var _R = React; var useState = _R\.useState/)
  // ⑦ 提交体三条口径：空 prompt=撤点位（null）；state/runId/pending 原样透传（否则在跑的 hook 会被打回 idle）；
  //    运行中的点位不清空（run 还在飞，撤声明会让结算落到空点位）——删除意图保留 + 回一行提示
  assert.match(src, /if \(!String\(b\.prompt \|\| ''\)\.trim\(\)\) \{/)
  assert.match(src, /if \(cur && cur\.state === 'running'\) return \{ item: keep\(cur\), warn: ph \+ ' 运行中：本次不清空该点位（run 还在跑），等它跑完再撤' \}/)
  assert.match(src, /return \{ item: null \}/)
  assert.match(src, /if \(cur\.state\) item\.state = cur\.state/)
  assert.match(src, /if \(cur\.runId\) item\.runId = cur\.runId/)
  assert.match(src, /if \(cur\.pending\) item\.pending = true/)
  assert.match(src, /setMsg\(warns\.length \? '⚠️ ' \+ warns\.join\('；'\) : '✅ 已保存 hooks 配置'\)/)
  // 组装产物里也要有
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  for (const s of ['Hooks（可选点位）', '前往裁决', '保存 hooks']) assert.ok(built.includes(s), '产物应含：' + s)
})

test('README 双份同步记录 hooks UI 口径（相位徽章 / 详情编辑区 / 自行决策 + 歧义兜底）', () => {
  const pkg = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const root = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8')
  assert.equal(pkg, root) // 两份 README 必须字节一致（npm run sync-readme 的约束）
  for (const s of ['可选 hooks', '串行闸门', '自行决策', '歧义上报', '⏳ 前置准备中', '🧪 收尾中', '⚠️ hook 失败待裁决', 'hooks 仅主窗口可设']) {
    assert.ok(pkg.includes(s), 'README 应记录 hooks UI 口径：' + s)
  }
})

// ===== 史诗拆分总开关（epicSplit，板级；口径：只关「引导」不禁「机制」）=====
// false 时两个生效点：① Team 提示词第 6~8 条拆分 doctrine 整条不注入（policy.splitRuleOf）
// ② create-task RPC / task_create 工具返回体不再附 suggestSplit（policy.withSplitHint 第三参）。
// 机制面（显式 parentId 建子卡 / 史诗自动收口 / hooks 状态机）一律不看这个开关。
test('cfg/seed/normalizeBoard: epicSplit 缺省开（缺字段/脏值都算开），只有显式 false 才关', () => {
  assert.equal(core.cfg({}).epicSplit, true)
  assert.equal(core.cfg({ epicSplit: true }).epicSplit, true)
  assert.equal(core.cfg({ epicSplit: false }).epicSplit, false)
  assert.equal(core.cfg({ epicSplit: 'no' }).epicSplit, true) // 脏值不关（默认开）
  assert.equal(core.cfg({ epicSplit: 0 }).epicSplit, true)
  assert.equal(core.seed('s1').epicSplit, true)
  assert.equal(core.normalizeBoard({ tasks: [] }).epicSplit, true)                        // 老看板无字段 → 默认开（行为零变化）
  assert.equal(core.normalizeBoard({ tasks: [], epicSplit: false }).epicSplit, false)      // 显式 false 原样保留
  assert.equal(core.normalizeBoard({ tasks: [], epicSplit: 'x' }).epicSplit, true)         // 脏值收敛成默认开
})

test('splitRuleOf: 第 6~8 条注入出口——缺省/true 拼接完整 doctrine，显式 false 整条不出现', () => {
  const expected = '\n' + TEAM_SPLIT_RULE + '\n' + TEAM_DECISION_TREE + '\n' + TEAM_CONTEXT_PACKING
  assert.equal(splitRuleOf(undefined), expected) // 老调用方/缺省 → 默认开启
  assert.equal(splitRuleOf(true), expected)
  assert.equal(splitRuleOf(false), '')
  assert.doesNotMatch(splitRuleOf(false), /大任务必须拆分|拆解决策树|上下文装配/)
  // 拼接形态：第 5 条末尾直接接出口——关掉时编号 1~5 连续、不留空行尾巴
  assert.equal('5. 尾部。' + splitRuleOf(true), '5. 尾部。' + expected)
  assert.equal('5. 尾部。' + splitRuleOf(false), '5. 尾部。')
})

test('epicSplit 行为①：Team 提示词第 6~8 条随门禁注入/消失（真跑一次 section 组装，不是源码断言）', () => {
  const SID = FULL_SID
  const sections = []
  const ctx = {
    fs: {},
    effect: function () { return function () {} },
    get: function (name) {
      if (name !== 'systemPrompt') return null
      return { section: function (cfg) { sections.push(cfg); return function () {} }, context: function () { return function () {} } }
    },
  }
  // 只给 createDispatch 创建期真正用到的 deps 面；epicSplitOn 就是要验的门禁读取器
  const mkDeps = (on) => ({
    rt: async () => mkBoard([]), wt: async () => {}, mutateLocked: async (sid, fn) => fn(mkBoard([])), kickCycle: () => {},
    rootForSession: () => undefined, sessionCwd: () => '', withTimeout: (p) => p, runsFor: () => ({}),
    feedbackOn: () => false, epicSplitOn: () => on,
    pushSysNote: () => {}, maybeNotify: () => {}, notifyTaskDone: () => {},
  })
  const mkState = () => { const s = { knownSessions: {}, dispatchedEver: {}, badModels: {}, teamModeCache: {}, activeRuns: {} }; s.teamModeCache[SID] = true; return s }
  const textOf = (on) => {
    sections.length = 0
    createDispatch(ctx, mkState(), mkDeps(on))
    const sec = sections.find((s) => s.name === 'task-board:team-mode')
    assert.ok(sec, 'team-mode 引导段已注册')
    return sec.text({ agent: { id: SID } })
  }
  const on = textOf(true)
  assert.ok(on.includes(TEAM_SPLIT_RULE)); assert.match(on, /大任务必须拆分/); assert.match(on, /checkParentAuto/)
  assert.ok(on.includes(TEAM_DECISION_TREE)); assert.match(on, /拆解决策树/)
  assert.ok(on.includes(TEAM_CONTEXT_PACKING)); assert.match(on, /上下文装配/)
  // 第 9 条需求卡工作流（task-mvneoy1u）：随注入段出现，且注入位置在 splitRuleOf 出口内容（第 8 条）之后
  assert.ok(on.includes(TEAM_DECOMPOSE_FLOW)); assert.match(on, /需求卡工作流/)
  assert.ok(on.indexOf(TEAM_DECOMPOSE_FLOW) > on.indexOf(TEAM_CONTEXT_PACKING), '第 9 条注入位置在 splitRuleOf 之后')
  // 第 10/11 条（判档指引 + pipeline 场景，task-mvxpzcr9）：恒拼接在第 9 条之后（同样不受 epicSplit 门禁）
  assert.ok(on.includes(TEAM_SIZE_PIPELINE_GUIDE), 'Team 注入含判档/pipeline 引导段')
  assert.ok(on.indexOf(TEAM_SIZE_GUIDE) > on.indexOf(TEAM_DECOMPOSE_FLOW), '判档段接在第 9 条之后')
  assert.match(on, /判档三问：几个文件？动不动判定核心？要不要全新机制？/)
  assert.match(on, /拿不准按低一档报/)
  assert.match(on, /work=回归测试\/巡检\/文档\/纯查询\/纯报表/)
  assert.match(on, /用户说做回归\/巡检\/盘点 → 归 work/)
  const off = textOf(false)
  // 第 6~8 条整条消失（连 parentId/checkParentAuto 都不再出现），基础 1~5 条引导一字不少
  assert.doesNotMatch(off, /大任务必须拆分|拆解决策树|上下文装配/)
  assert.doesNotMatch(off, /parentId=父卡 id|checkParentAuto|epic 父卡/)
  assert.match(off, /Team 模式已开启/); assert.match(off, /5\. Team 模式下 task_create 默认建为草稿/)
  // 第 9 条**不受 epicSplit 门禁**（流程引导不是劝拆）：6~8 条整条消失时它仍在
  assert.ok(off.includes(TEAM_DECOMPOSE_FLOW), 'epicSplit=false 时第 9 条仍注入')
  assert.match(off, /确认或调档（task_update 改 size\/model）后统一 publish/)
  // 档位/pipeline 与拆分正交：关掉拆分引导时第 10/11 条照样注入（否则「全落标档」盲区原样复发）
  assert.ok(off.includes(TEAM_SIZE_PIPELINE_GUIDE), 'epicSplit=false 时判档/pipeline 段仍注入')
  assert.match(off, /按样例选档，别一律落到标档/)
  assert.match(off, /拿不准按低一档报/)
  assert.match(off, /用户说做回归\/巡检\/盘点 → 归 work/)
  assert.equal(on.replace(splitRuleOf(true), ''), off.replace(splitRuleOf(false), '')) // 除第 6~8 条外逐字相同
})

// ===== teamModeCache 主动预填充（task-mwltzr8y）：agent/created 订阅 + section 未命中兜底 =====
// 病灶（实证 session-74d69769）：Team 已开启的新会话没触发过 rt 三通道（工具/RPC/UI）→ teamModeCache 空
// → Team 提示段不出现 → 主窗口直接用 subagent 绕过看板。修法双管：① 订阅 agent/created（serial 模式，
// await rt 在第一次 prompt 组装前落键）；② section text() 键缺席 → fire-and-forget rt 兜底（agent/created
// 没跑到的边界，如插件热重载后老 agent 已创建完毕）——本轮空串、下一轮有。
// 观察口径：真跑 createDispatch 的 ctx.on 注册回调 + 真 section text() 组装（与可续跑 Worker②/epicSplit①
// 同款）；mock rt 复刻 store.mjs rt() 的落键契约（vt(d) && d.ownerSession===sid → teamModeCache[sid]=
// !!d.teamMode，ENOENT/owner 不符的 seed 路径不落键——这正是 worker 会话「键永不落」的成因）。
function mkTeamSectionEnv(board, rt, withOn) {
  const sections = []
  const listeners = []
  const state = { knownSessions: {}, dispatchedEver: {}, badModels: {}, teamModeCache: {}, activeRuns: {} }
  const ctx = {
    fs: {}, timer: null,
    get: function (name) { return name === 'systemPrompt' ? { section: function (cfg) { sections.push(cfg); return function () {} } } : null },
    // 真实 cordis 的 ctx.effect 立即执行回调取 disposer（订阅当场建立）——与 mkContinuableDispatch 同款。
    effect: function (f) { var d = f(); return function () { if (typeof d === 'function') d() } },
  }
  if (withOn) ctx.on = function (name, fn) { listeners.push({ name: name, fn: fn }); return function () {} }
  createDispatch(ctx, state, {
    rt: rt, wt: async function () {}, mutateLocked: async function (sid, fn) { fn(board) }, kickCycle: function () {},
    rootForSession: () => undefined, sessionCwd: () => '', withTimeout: (p) => p, runsFor: () => ({}),
    feedbackOn: () => false, epicSplitOn: () => true,
    pushSysNote: () => {}, maybeNotify: () => {}, notifyTaskDone: () => {},
  })
  return { state: state, listeners: listeners, sec: sections.find((s) => s.name === 'task-board:team-mode') }
}

test('teamModeCache 预填充①：agent/created 触发 → await rt 落键 → 第一轮 prompt 组装即含 Team 提示段', async () => {
  const SID = FULL_SID
  const board = Object.assign(mkBoard([]), { ownerSession: SID, teamMode: true })
  const rtCalls = []
  const env = mkTeamSectionEnv(board, async function (sid) {
    rtCalls.push(sid)
    if (board.ownerSession === sid) env.state.teamModeCache[sid] = !!board.teamMode
    return board
  }, true)
  // ① 订阅在位：agent/created 已注册，且追加在既有两订阅之后（agent/status 仍居 listeners[0]，
  //    既有 index 口径不漂移——与可续跑 Worker① 的「顺序不断言死」纪律只锁首订阅位）。
  const names = env.listeners.map((l) => l.name)
  assert.ok(names.includes('agent/created'), 'agent/created 订阅在位')
  assert.equal(names.indexOf('agent/status'), 0, 'agent/status 仍为首订阅（listeners[0] 既有口径不漂移）')
  // ② 触发前缓存空（正是被修的病灶形态：Team 已开启但提示段缺席）
  assert.ok(env.sec, 'team-mode 引导段已注册')
  assert.equal(env.state.teamModeCache[SID], undefined)
  // ③ 触发 agent/created（serial 语义：await 回调完成 = 宿主等全部 listener 落定才放行 creation），
  //    rt 被调用且 teamModeCache 落键 true
  const created = env.listeners.find((l) => l.name === 'agent/created')
  await created.fn({ agent: { id: SID }, source: 'startup' })
  assert.deepEqual(rtCalls, [SID], 'agent/created 触发时 rt 被调用')
  assert.equal(env.state.teamModeCache[SID], true, 'teamModeCache 已填充')
  // ④ 第一轮 prompt 组装（缓存命中）即含 Team 提示段——不等第二轮
  assert.match(env.sec.text({ agent: { id: SID } }), /Team 模式已开启/)
  // ⑤ 身份读取双字段兼容（settle.onAgentStatus 同款防御式）：payload 只带 session.id 也能命中
  await created.fn({ agent: { session: { id: SID } }, source: 'resume' })
  assert.deepEqual(rtCalls, [SID, SID], 'session.id 形态同样命中（老宿主 payload 形态兜底）')
})

test('teamModeCache 预填充②：section 未命中 → fire-and-forget rt（本轮空串不阻塞，落键后下一轮有）', async () => {
  const SID = FULL_SID
  const board = Object.assign(mkBoard([]), { ownerSession: SID, teamMode: true })
  const rtCalls = []
  // rt 挂在手动 deferred 上：text() 若 await 了它会直接挂死（测试超时红）——确定性证明 fire-and-forget。
  let resolveRt = null
  const gate = new Promise(function (r) { resolveRt = r })
  const env = mkTeamSectionEnv(board, async function (sid) {
    rtCalls.push(sid)
    await gate
    if (board.ownerSession === sid) env.state.teamModeCache[sid] = !!board.teamMode
    return board
  }, false)
  assert.ok(env.sec, 'team-mode 引导段已注册（ctx.on 缺席的老宿主桩：兜底不依赖事件通道）')
  // ① 本轮：键缺席 → 立刻返回空串（rt 已发出、键未落）——同步返回不等异步
  const out = env.sec.text({ agent: { id: SID } })
  assert.equal(out, '', '本轮返回空串（text() 同步返回，不 await rt）')
  assert.deepEqual(rtCalls, [SID], 'fire-and-forget rt 已发出')
  assert.equal(env.state.teamModeCache[SID], undefined, '本轮键尚未落（异步在途）')
  // ② 节流闸：同一 sid 键未落也只发一次（60s 窗口内重复组装不连环发——worker 键永不落形态的防刷闸）
  env.sec.text({ agent: { id: SID } })
  env.sec.text({ agent: { id: SID } })
  assert.deepEqual(rtCalls, [SID], '节流闸：60s 内重复组装不再发 rt')
  // ③ rt 落键后：下一轮 prompt 组装即含 Team 提示段（本轮已返回空串，下一轮命中缓存）
  resolveRt()
  await flush()
  assert.equal(env.state.teamModeCache[SID], true, 'rt 已落键')
  assert.match(env.sec.text({ agent: { id: SID } }), /Team 模式已开启/, '下一轮组装注入 Team 提示段')
  // ④ 落键后再组装零新发（命中快路径，不再走兜底）
  const n = rtCalls.length
  env.sec.text({ agent: { id: SID } })
  assert.equal(rtCalls.length, n, '命中后不再发预填')
})

test('teamModeCache 预填充③：teamMode 关闭 → 落键 false 不注入、不再发预填（零回归）', async () => {
  const SID = FULL_SID
  const board = Object.assign(mkBoard([]), { ownerSession: SID, teamMode: false })
  const rtCalls = []
  const env = mkTeamSectionEnv(board, async function (sid) {
    rtCalls.push(sid)
    if (board.ownerSession === sid) env.state.teamModeCache[sid] = !!board.teamMode
    return board
  }, true)
  // ① agent/created 路径：teamMode 关的板照常预填（rt 被调、键落 false）——但 prompt 恒不注入
  const created = env.listeners.find((l) => l.name === 'agent/created')
  await created.fn({ agent: { id: SID }, source: 'startup' })
  assert.deepEqual(rtCalls, [SID], 'teamMode 关的板也照常 rt（预填本身不看 teamMode 值）')
  assert.equal(env.state.teamModeCache[SID], false, '键落 false（teamMode 关）')
  assert.equal(env.sec.text({ agent: { id: SID } }), '', 'teamMode 关闭 → 不注入（零回归）')
  // ② 键在场（false）后不再发预填：「键缺席」判定口径（undefined），falsy ≠ 未命中——否则 team-off
  //    板每次组装都会白发一次 rt
  env.sec.text({ agent: { id: SID } })
  assert.equal(rtCalls.length, 1, '键在场即命中判定，不再重发')
})

// ===== Team 提示词判档/pipeline 指引（task-mvxpzcr9）：三档具象样例 + 判档三问 + pipeline 场景 =====
// 病灶（用户 2026-11-01 两连报）：① 判档文案原只写在拆解官一处、且原文「standard=常规模块改动（缺省）」
// = 引力井 → 主窗口建卡全落标档；② pipeline 只有定义没场景（「回归/巡检类归 work」从未写过）→ 一律 full。
// 本族断言把「样例化文案 + 三处同源（Team 注入 / task_create 静态描述 / 拆解官 prompt）」钉死。
test('判档/pipeline 指引文案：三档具象样例 + 判档三问 + 拿不准报低档 + pipeline 三场景（回归点名）', () => {
  const g = TEAM_SIZE_PIPELINE_GUIDE
  // 三档样例逐字（每档 = 判据 + 具象例子），且与静态契约/SIZE_TIER_SAMPLES 同源
  for (const s of [
    'light=单文件小改/文案/配置/断言增补/≤15 分钟（样例：改一句提示文案、加一条断言、调一个常量）',
    'standard=单模块多文件/常规特性/需新断言（样例：加一个开关、修一个判定分支）',
    'heavy=跨模块/改判定链核心/拆分类/高风险（样例：新机制、重构、动结算链）',
  ]) {
    assert.ok(g.includes(s), '判档样例缺：' + s)
    assert.ok(SIZE_TIER_SAMPLES.includes(s), '样例常量应逐字同源：' + s)
    assert.ok(TASK_SIZE_CONTRACT.includes(s), 'task_create 静态契约应同款样例：' + s)
  }
  // 判档三问 + 拿不准报低档（带 sizeHint 自修正出口，别把「低报」说成死路）
  assert.match(TEAM_SIZE_GUIDE, /判档三问：几个文件？动不动判定核心？要不要全新机制？/)
  assert.match(TEAM_SIZE_GUIDE, /拿不准按低一档报/)
  assert.match(TEAM_SIZE_GUIDE, /sizeHint/)
  assert.ok(SIZE_PICK_QUESTIONS.length > 0 && TEAM_SIZE_GUIDE.includes(SIZE_PICK_QUESTIONS))
  // 编号接第 9 条（6~9 已在用）；旧「（缺省）」引力井措辞必须清零
  assert.match(TEAM_SIZE_GUIDE, /^10\. /)
  assert.doesNotMatch(TEAM_SIZE_GUIDE, /（缺省）/)
  assert.doesNotMatch(TASK_SIZE_CONTRACT, /（缺省）/)
  // pipeline 三场景 + 回归/巡检显式点名（work 不再靠猜）
  assert.match(TEAM_PIPELINE_GUIDE, /^11\. /)
  for (const s of ['work=回归测试/巡检/文档/纯查询/纯报表', 'full=代码改动/修 bug/新特性', 'direct=主窗口亲办、不进派发池']) {
    assert.ok(TEAM_PIPELINE_GUIDE.includes(s), 'pipeline 场景缺：' + s)
    assert.ok(PIPELINE_SCENE_CONTRACT.includes(s), 'task_create 静态契约应同款 pipeline 场景：' + s)
  }
  assert.match(TEAM_PIPELINE_GUIDE, /用户说做回归\/巡检\/盘点 → 归 work/)
  assert.match(PIPELINE_SCENE_CONTRACT, /用户说做回归\/巡检\/盘点 → 归 work/)
  // 注入出口 = 两条合成（每条含前导换行，调用方直接字符串相加）
  assert.equal(TEAM_SIZE_PIPELINE_GUIDE, '\n' + TEAM_SIZE_GUIDE + '\n' + TEAM_PIPELINE_GUIDE)
})

test('判档/pipeline 同源落三处：Team 注入位 + task_create 工具描述 + 拆解官 prompt（静态契约层）', () => {
  const src = hostSrc()
  // dispatch 注入：接在第 9 条之后恒拼接（不进 epicSplit 门禁出口——档位与拆分正交）
  assert.ok(src.includes("+ '\\n' + TEAM_DECOMPOSE_FLOW + '\\n' + TEAM_SIZE_PIPELINE_GUIDE"))
  assert.ok(!splitRuleOf(true).includes(TEAM_SIZE_PIPELINE_GUIDE), '判档段不进 epicSplit 门禁出口')
  // task_create 工具描述（真注册出来的 description，不是源码拼串）
  const tc = mkRpcHandlers(mkBoard([])).__tools['task_create']
  assert.ok(tc.description.includes(SIZE_TIER_SAMPLES), 'task_create 描述含三档样例')
  assert.ok(tc.description.includes(PIPELINE_SCENE_CONTRACT), 'task_create 描述含 pipeline 场景指引')
  assert.match(tc.description, /回归\/巡检\/盘点 → 归 work/)
  // 参数级描述同步（模型按参数描述选档/pipeline 的那一面）
  assert.ok(tc.parameters.properties.size.description.includes('加一个开关'), 'size 参数描述同款具象样例')
  assert.match(tc.parameters.properties.pipeline.description, /work=回归测试\/巡检/)
  // 拆解官 prompt 第 3 条：与注入同口径（样例 + 三问），旧「（缺省）」引力井消失
  const p = buildDecomposerPrompt(mkTask({ id: 'pc1', title: 'P' }), '')
  for (const s of ['加一个开关', '修一个判定分支', '新机制', '动结算链', '判档三问', '拿不准按低一档报']) {
    assert.ok(p.includes(s), '拆解官判档文案缺：' + s)
  }
  assert.ok(!p.includes('常规模块改动（缺省）'), '拆解官旧「缺省」引力井必须消灭')
})

// ===== 派发后静默等回执（task-mx4m4sez，用户 2026-12-01）：提示契约双面锁定，调度/通知零改动 =====
// 用户原话：「不用主动等啊，派发卡片不要主动挂起，静默等回执就行，这个也加到 create task 的提示词中吧」。
// 病灶：主窗口建卡/发布后主动 wait_agent / 挂起，或轮询 task_context、task_list 等回执——把主会话钉死在
// 等待上（用户新指令与下一张卡规划全被堵住），而回执本来就由看板异步主动送达，不需要谁去守。
// 本族断言把两处文案的同一句话焊死（单边改动当场红），并锁住「不是结束整个会话」这层语义——
// 否则主窗口会用「收尾结束」来逃逸等待，等于换个姿势违背同一条纪律。
const HANDOFF_CORE = '不主动 wait_agent、不挂起等待回执，也不为等进度轮询 task_context/task_list'
const HANDOFF_SEND = '完成/阻塞/歧义由看板回执主动送达，收到再处理'

test('派发后静默等回执①：task_create 工具描述含交还约定（真注册出来的 description，不猜源码）', () => {
  const tc = mkRpcHandlers(mkBoard([])).__tools['task_create']
  assert.match(tc.description, /建卡\/发布后立即交还当前会话/)
  assert.ok(tc.description.includes(HANDOFF_CORE), 'task_create 描述缺「不主动 wait_agent/不轮询」纪律')
  assert.ok(tc.description.includes(HANDOFF_SEND), 'task_create 描述缺「回执主动送达，收到再处理」')
  // 只做尾部追加：既有粒度/判档/pipeline 契约逐字仍在（新段不挤掉老提示）
  assert.ok(tc.description.includes(TASK_SIZE_CONTRACT))
  assert.ok(tc.description.includes(PIPELINE_SCENE_CONTRACT))
})

test('派发后静默等回执②：Team 主窗口提示词含同款纪律 +「不是结束整个会话」+ 禁止 wait_agent 等回执', () => {
  const SID = FULL_SID
  const board = Object.assign(mkBoard([]), { ownerSession: SID, teamMode: true })
  const env = mkTeamSectionEnv(board, async function () { return board }, false)
  env.state.teamModeCache[SID] = true // 直接落键后取真实组装文本（与 epicSplit① 同款「真跑一次 section」口径）
  const on = env.sec.text({ agent: { id: SID } })
  assert.ok(dispatchMod.TEAM_HANDOFF_RULE, 'dispatch 侧 TEAM_HANDOFF_RULE 常量已导出')
  assert.ok(on.includes(dispatchMod.TEAM_HANDOFF_RULE), 'Team 注入含交还约定段')
  assert.match(on, /建卡\/发布后立即交还当前会话/)
  assert.ok(on.includes(HANDOFF_CORE), 'Team 注入缺「不主动 wait_agent/不轮询」纪律')
  assert.ok(on.includes(HANDOFF_SEND), 'Team 注入缺「回执主动送达，收到再处理」')
  // 交还 ≠ 结束整个会话（否则主窗口会用「收尾」逃逸等待，换姿势违背同一条纪律）
  assert.match(on, /「交还当前会话」不是结束整个会话/)
  assert.match(on, /继续服务用户、处理其他独立工作或规划下一张卡/)
  assert.match(on, /禁止用 wait_agent \/ 轮询等回执/)
  // 位置：第 5 条之后、第 6 条（epicSplit 门禁出口）之前——编号 1~5 连续不被切断
  assert.ok(on.indexOf(dispatchMod.TEAM_HANDOFF_RULE) > on.indexOf('5. Team 模式下 task_create 默认建为草稿'))
  assert.ok(on.indexOf(dispatchMod.TEAM_HANDOFF_RULE) < on.indexOf(TEAM_SPLIT_RULE), '交还约定排在第 6 条之前')
})

test('派发后静默等回执③：两处文案同一句话（防单边漂移）+ 与 epicSplit 正交 + 调度/通知零消费', () => {
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  const tc = mkRpcHandlers(mkBoard([])).__tools['task_create']
  assert.ok(dsp.includes("export var TEAM_HANDOFF_RULE = '"))
  // 两处同一句核心文案：改一边忘另一边当场红（双面锁定）
  assert.ok(tc.description.includes(HANDOFF_CORE))
  assert.ok(dispatchMod.TEAM_HANDOFF_RULE.includes(HANDOFF_CORE))
  // 与 epicSplit 正交：常量不进 splitRuleOf 门禁出口（关掉拆分引导也照样注入），注入点唯一
  assert.ok(!splitRuleOf(true).includes(dispatchMod.TEAM_HANDOFF_RULE))
  assert.ok(!splitRuleOf(false).includes(dispatchMod.TEAM_HANDOFF_RULE))
  const uses = dsp.split('\n').filter((l) => l.includes('TEAM_HANDOFF_RULE') && !/export var TEAM_HANDOFF_RULE/.test(l))
  assert.equal(uses.length, 1, '除定义外只有 Team 注入一个消费点（调度/通知/结算不消费）')
  assert.ok(/\+ TEAM_HANDOFF_RULE \+ splitRuleOf/.test(uses[0]), '注入点紧跟第 5 条、位于 splitRuleOf 之前')
  assert.ok(hostSrc().includes('TEAM_HANDOFF_RULE + splitRuleOf(epicSplitOn(String(agent.id)))'))
})

test('withSplitHint: epicSplit=false 不附 suggestSplit（与未命中同形），缺省/true 零变化', () => {
  const big = mkTask({ title: '全量重写派发引擎' })
  const off = withSplitHint({ ok: true, task: {} }, big, false)
  assert.equal(off.suggestSplit, undefined)
  assert.deepEqual(Object.keys(off), ['ok', 'task']) // 返回体形态与「未命中」逐字同形
  assert.equal(withSplitHint({ ok: true, task: {} }, big, true).suggestSplit, SUGGEST_SPLIT_TEXT)
  assert.equal(withSplitHint({ ok: true, task: {} }, big).suggestSplit, SUGGEST_SPLIT_TEXT)          // 两参老调用零变化
  assert.equal(withSplitHint({ ok: true, task: {} }, big, undefined).suggestSplit, SUGGEST_SPLIT_TEXT) // 缺省=开
})

test('buildWorkerPrompt: Worker prompt 不含拆分条款（引导只在主窗口侧两处动态面，审计锁定）', () => {
  const t = mkTask({ title: '把整个引擎系统级重写', description: 'x'.repeat(600) })
  const p = core.buildWorkerPrompt(t, '', true)
  for (const s of ['建议粒度', '拆分', 'parentId', 'epic 卡', 'TASK_SIZE_CONTRACT', 'TEAM_SPLIT_RULE']) {
    assert.ok(!p.includes(s), 'Worker prompt 不该出现拆分引导：' + s)
  }
  // 源码级：buildWorkerPrompt 体内不引用拆分文案、也不引用门禁出口——Worker 侧没有可跳过的条款，
  // 所以 epicSplit 对 Worker prompt 是零影响（将来若往这里加拆分条款，必须同步接 epicSplit 门禁）
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8')
  const body = coreSrc.slice(coreSrc.indexOf('export function buildWorkerPrompt'), coreSrc.indexOf('export function buildVerifierPrompt'))
  assert.ok(body.length > 500, 'buildWorkerPrompt 切片成功')
  assert.doesNotMatch(body, /TASK_SIZE_CONTRACT|TEAM_SPLIT_RULE|splitRuleOf|建议粒度/)
})

test('epicSplit 透出：get-tasks 返回确定布尔值（缺省 true / 显式 false），set-board-config 白名单落盘', async () => {
  const board = mkBoard([])
  const h = mkRpcHandlers(board)
  assert.equal((await h['get-tasks']({})).epicSplit, true) // 老看板缺字段 → true（零变化）
  await h['set-board-config']({ key: 'epicSplit', value: false })
  assert.equal(board.epicSplit, false)
  assert.equal((await h['get-tasks']({})).epicSplit, false)
  await h['set-board-config']({ key: 'epicSplit', value: true })
  assert.equal((await h['get-tasks']({})).epicSplit, true)
})

test('workerContinuable 透出：get-tasks 返回确定布尔值（缺省 true / 显式 false），set-board-config 白名单落盘', async () => {
  const board = mkBoard([])
  const h = mkRpcHandlers(board)
  assert.equal((await h['get-tasks']({})).workerContinuable, true) // 老看板缺字段 → true（新行为即默认）
  assert.equal((await h['set-board-config']({ key: 'workerContinuable', value: false })).ok, true)
  assert.equal(board.workerContinuable, false)
  assert.equal((await h['get-tasks']({})).workerContinuable, false) // 回退开关可读可写（客户端按需渲染开关）
  await h['set-board-config']({ key: 'workerContinuable', value: true })
  assert.equal((await h['get-tasks']({})).workerContinuable, true)
  // 脏值口径：非布尔落盘值在读路径被 cfg 归一为 true（与 notifyDispatch 同款）
  board.workerContinuable = 'no'
  assert.equal((await h['get-tasks']({})).workerContinuable, true)
})

test('epicSplit 行为：关掉后 create-task 不附 suggestSplit，但显式 parentId 建子卡 + 史诗自动收口照常（机制不禁）', async () => {
  const board = mkBoard([])
  const h = mkRpcHandlers(board)
  const big = { title: '全量重构整个派发引擎', description: '把整个看板的派发与结算链路系统级重写一遍，覆盖全部管线与状态机' }
  const on = await h['create-task'](Object.assign({ id: 'epic-on' }, big))
  assert.equal(on.ok, true); assert.equal(on.suggestSplit, SUGGEST_SPLIT_TEXT) // 缺省开：引导照旧
  assert.equal((await h['set-board-config']({ key: 'epicSplit', value: false })).ok, true)
  const r1 = await h['create-task'](Object.assign({ id: 'epic-off' }, big))
  assert.equal(r1.ok, true); assert.equal('suggestSplit' in r1, false) // 引导关掉：不再劝拆
  // 机制不禁①：显式 parentId 建子卡照常
  const child = await h['create-task']({ id: 'kid-1', title: '拆出来的一小块', description: '明确描述', parentId: 'epic-off' })
  assert.equal(child.ok, true); assert.equal(child.task.parentId, 'epic-off')
  // 机制不禁②：子任务全部了结 → 父卡照常自动转 verifying（checkParentAuto 不看开关）
  const ep = board.tasks.find((x) => x.id === 'epic-off'); ep.status = 'in-progress'
  const kid = board.tasks.find((x) => x.id === 'kid-1'); kid.status = 'resolved'
  assert.equal(core.checkParentAuto(board, kid), ep)
  assert.equal(ep.status, 'verifying')
})

test('epicSplit 接线（源码级）：缓存同步 / Team 引导段门禁 / 双出口第三参 / get-tasks 透出 / UI「功能」小节', () => {
  const src = hostSrc()
  const coreSrc = readFileSync(new URL('../lib/core.mjs', import.meta.url), 'utf8') // hostSrc 不含 core（纯逻辑核）
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  // 配置层（core.mjs：cfg 兜底 / seed 初值 / normalizeBoard 老看板补齐）
  assert.match(coreSrc, /epicSplit: d\.epicSplit !== false/)
  assert.match(coreSrc, /if \(typeof d\.epicSplit !== 'boolean'\) d\.epicSplit = true/)
  assert.match(coreSrc, /notifyDone: true, epicSplit: true, workerContinuable: true, verifyUserGuide: true(, probeEnabled: true, probeIntervalMin: \d+)?, minWorkers: 1/) // seed 缺省开（workerContinuable 随 task-muw5gnhv、verifyUserGuide 随 task-muxyyvg0 插入 epicSplit 与 minWorkers 之间）；probe 字段随 task-mvoulhm7 插入（断言容忍新旧两种形态）
  // 缓存链路：rt() 读盘同步 + set-board-config 当场回填（Team 提示词是同步组装，只能读缓存）
  assert.match(src, /epicSplitCache\[sid\] = nd\.epicSplit !== false/)
  assert.match(src, /function epicSplitOn\(sid\) \{ return epicSplitCache\[sid\] !== false \}/)
  assert.match(src, /epicSplitOn: session\.epicSplitOn/)
  assert.match(src, /var epicSplitOn = deps\.epicSplitOn/)
  assert.match(src, /else if \(args\.key === 'epicSplit'\) \{ d\.epicSplit = !!args\.value; epicSplitCache\[sid\] = d\.epicSplit \}/)
  // ① Team 提示词第 6~8 条经门禁出口注入
  assert.match(src, /splitRuleOf\(epicSplitOn\(String\(agent\.id\)\)\)/)
  // ② 双出口（RPC + 工具）都传第三参
  assert.equal((src.match(/withSplitHint\(\{ ok: true, task: t \}, t, cfg\(d\)\.epicSplit\)/g) || []).length, 2)
  assert.match(src, /d\.epicSplit = cfg\(d\)\.epicSplit/) // get-tasks 透出确定布尔值
  // ③ UI：入池配置弹层「功能」小节一行开关（勾选态缺字段=开）+ 状态透传链
  assert.match(cli, /'功能'/)
  assert.match(cli, /'🧩 史诗拆分：大任务引导拆为 epic \+ 子任务'/)
  assert.match(cli, /checked: props\.epicSplit !== false, onChange: function \(e\) \{ setCfg\('epicSplit', e\.target\.checked\) \}/)
  assert.match(cli, /关掉只停引导：显式 parentId 建子卡与史诗自动收口照常工作/)
  assert.match(cli, /state\.epicSplit = cfgKnobOf\(d, 'epicSplit'\)/) // 读取口径单点定义（task-muw5uudk）
  assert.match(cli, /useState\(state\.epicSplit\)/)
  assert.match(cli, /epicSplit: esOn/)
})

test('README 双份同步记录 epicSplit 开关口径（关引导不禁机制）', () => {
  const pkg = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const root = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8')
  assert.equal(pkg, root) // 两份 README 必须字节一致
  for (const s of ['`epicSplit`', '「**功能**」小节', '只停**引导**', '**机制不禁**', 'parentId']) {
    assert.ok(pkg.includes(s), 'README 应记录 epicSplit 口径：' + s)
  }
})

// ===== 可续跑 Worker（task-muw5hhsh 卡3）：usage 增量聚合（seq 水位线）/ 重启 reconcile / 文档与 UI 收尾 =====
// 为什么必须真跑日志+真跑 poolCycle：卡3 三条 Step 都是「同一会话被结算多次」与「重启后内存表清零」这两类
// 只在真实路径上才成立的形态——源码级断言看不出「第二次结算到底记了多少」，必须让 settleRun 真读真日志。
// 公共 harness：临时 HOME（findRunLog 走 os.homedir()，子进程外改 env 无效）+ 真 spawnOneShot/真事件通道/
// 真 usage 结算（mutateLocked 直写 board 对象）。childId 固定为 'child-old'，与卡2 续跑用例同一形状。
function frameOfSeq(events) {
  return zlib.zstdCompressSync(Buffer.from(events.map(function (e) { return JSON.stringify(e) }).join('\n') + '\n', 'utf8'))
}
// 一次助手 usage 事件（seq 显式给，模拟 v4 日志的全序字段）
function usageEvent(seq, usage) { return { type: 'assistant/message', seq: seq, data: { usage: usage } } }
// 临时会话日志根（deps.sessionsRoot 注入，不碰 os.homedir）——布局与真实一致：<root>/<bucket>/<childId>/session.v4.jsonl.zstd
function mkLogRoot(bucket, childId, chunks) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tbc3-'))
  const dir = path.join(root, bucket, childId)
  fs.mkdirSync(dir, { recursive: true })
  const logPath = path.join(dir, 'session.v4.jsonl.zstd')
  if (chunks && chunks.length) fs.writeFileSync(logPath, Buffer.concat(chunks))
  return { root: root, logPath: logPath, append: function (b) { fs.appendFileSync(logPath, b) } }
}
function mkUsageDispatch(board, over, ctxOver) {
  const listeners = []
  const runs = {}
  const ctx = Object.assign({
    fs: {}, get: function () { return null }, timer: null,
    // 真 cordis 的 ctx.effect 立即执行回调取 disposer（订阅当场建立）——桩里必须照做，否则事件通道测不到
    effect: function (f) { var d = f(); return function () { if (typeof d === 'function') d() } },
    on: function (n, f) { listeners.push(f); return function () {} },
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      start: async () => ({ id: 'run-1', result: new Promise(function () {}), dispose: async function () {} }),
      startContinuable: async () => ({ childId: 'child-old', messageId: 'msg-1' }),
      // 卡3① 要真走「重派续跑」路径（同一 childId 被结算两次）——续跑通道必须在位，
      // 否则第二轮会回落 fresh spawn（虽然 childId 相同、水量线仍生效，但断言的语义就不是续跑了）
      sendMessage: async () => 'msg-2',
      interrupt: () => {},
    },
  }, ctxOver || {})
  const dispatch = createDispatch(ctx, { knownSessions: {}, dispatchedEver: {}, badModels: {}, teamModeCache: {}, activeRuns: { [FULL_SID]: runs } }, Object.assign({
    rt: async () => board, wt: async () => {}, mutateLocked: async (sid, fn) => fn(board), kickCycle: () => {},
    rootForSession: () => ({ id: FULL_SID }),
    withTimeout: (p) => p, runsFor: () => runs, feedbackOn: () => true, pushSysNote: () => {}, maybeNotify: () => {}, notifyTaskDone: () => {},
  }, over || {}))
  return { dispatch, listeners, runs }
}
const fireIdle = async (h, childId) => {
  h.listeners[0]({ agent: { session: { id: childId } }, status: 'running' })
  h.listeners[0]({ agent: { session: { id: childId } }, status: 'idle' })
  await flush(); await flush(); await flush()
}

test('卡3①：usage 增量聚合——同一持久子会话两次结算只记增量（总量=两次增量之和，非双倍）', async () => {
  // 第 1 轮（首派）：seq 0=模型，1=usage 10
  const L = mkLogRoot('b1', 'child-old', [frameOfSeq([{ type: 'request/context', seq: 0, data: { model: 'deepseek-flash' } }, usageEvent(1, { inputTokens: 10, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 10 })])])
  try {
    const t = mkTask({ id: 'u1', title: '增量账卡', status: 'pending' })
    const board = mkBoard([t])
    const h = mkUsageDispatch(board, { sessionsRoot: L.root })
    await h.dispatch.poolCycle(FULL_SID)
    await fireIdle(h, 'child-old') // 首轮结算（本用例环境无子会话助手文本 → 走「空文本按失败」的既有降级臂）
    // 首轮：增量=10（水位线从 0 起 → 全量），水位线落卡 = maxSeq(1)
    assert.equal(t.usage.total, 10)
    assert.equal(h.runs['u1'], undefined)
    const first = t.runs[t.runs.length - 1]
    assert.equal(first.usageSeq, 1)                       // 水位线（下一轮从这之后继续）
    assert.equal(first.usage.total, 10)
    // 第 2 轮：重派续跑（同一 childId）→ 追加 seq 2=usage 5，结算只认增量 5
    L.append(frameOfSeq([usageEvent(2, { inputTokens: 3, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 5 })]))
    await h.dispatch.poolCycle(FULL_SID)
    await fireIdle(h, 'child-old')
    // 断言①：总量 = 10 + 5 = 15（不是全量重复累加的 25）；水位线推进到 2
    assert.equal(t.usage.total, 15)
    assert.equal(t.usage.input, 13)                       // 10 + 3
    assert.equal(t.usage.output, 2)
    assert.equal(t.usage.runs, 2)                         // runs 计数是「结算次数」，不受水位线影响
    const second = t.runs[t.runs.length - 1]
    assert.equal(second.resume, true)                     // 第二轮确实是续跑（沿用同一会话）    assert.equal(second.usageSeq, 2)
    assert.equal(second.usage.total, 5)                   // run 级留账只记本轮增量
    // 第 3 轮：本轮零新增量 → 一行都不记（不记 0，也不重复记）
    await h.dispatch.poolCycle(FULL_SID)
    await fireIdle(h, 'child-old')
    assert.equal(t.usage.total, 15)                       // 总量不动（拿不到增量就跳过累加）
    assert.equal(t.usage.runs, 2)
  } finally { fs.rmSync(L.root, { recursive: true, force: true }) }
})

test('卡3④（基线）：one-shot 路径计账不变——整份日志全量累加一次，与改造前逐字一致', async () => {
  const L = mkLogRoot('b1', 'run-1', [frameOfSeq([
    usageEvent(1, { inputTokens: 4, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 0, totalTokens: 109 }),
    usageEvent(2, { inputTokens: 6, outputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 8, totalTokens: 21 })
  ])])
  try {
    // workerContinuable=false → 走一次性 start（run.id='run-1'）→ rec 无 continuable/无 childId
    const t = mkTask({ id: 'o1', title: '一次性账卡', status: 'pending' })
    const board = Object.assign(mkBoard([t]), { workerContinuable: false })
    const h = mkUsageDispatch(board, { sessionsRoot: L.root }, {
      subagents: {
        list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
        start: async () => ({ id: 'run-1', result: Promise.reject(new Error('boom')), dispose: async function () {} }),
        startContinuable: async () => { throw new Error('开关关：不该走 continuable') },
      },
    })
    await h.dispatch.poolCycle(FULL_SID)
    for (let i = 0; i < 4; i++) await flush()
    // 全量一次：109 + 21 = 130；五分量逐项累加（缓存读单列）
    assert.equal(t.usage.total, 130)
    assert.equal(t.usage.input, 10)
    assert.equal(t.usage.output, 12)
    assert.equal(t.usage.cacheRead, 100)
    assert.equal(t.usage.cacheWrite, 8)
    assert.equal(t.usage.runs, 1)
    // 水位线同样落卡（一次性 run 的日志只被结算这一次，水位线只是留痕，不改变任何口径）
    assert.equal(t.runs[t.runs.length - 1].usageSeq, 2)
    assert.equal(t.runs[t.runs.length - 1].continuable, undefined)
    // 一次性 run 不会被 reconcile 抢去做续跑（continuable 标记是唯一门禁）
    assert.equal(!!t.runs[t.runs.length - 1].continuable, false)
  } finally { fs.rmSync(L.root, { recursive: true, force: true }) }
})

// ===== 可续跑 Worker⑭（task-muwkhqf8 回归修复）：continuable 结算补关 run 记录（结局/usage/超时臂三件套）=====
// 病根：continuable Worker 的 run 记录此前只有事件通道（agent/status running→idle → settleContinuable →
// settleRun）会收尾。Worker 用 board_report 上报完成时任务已被工具通道推进到 verifying，若该 turn 的
// idle 事件没被观测到（伪 idle 被 rec.ran 守卫挡下/冷窗口/重启/事件丢失），run 记录永久停在 outcome='running'
// → ① 软超时臂对已完成 run 误报 ② usage 漏计 ③ 硬超时臂到期对已结算的闲置会话补枪。
// 观察口径（活体形状，非源码断言）：真跑 poolCycle（真 spawnOneShot）+ 真 board_report 工具（execute）
// + 真 usage 结算（真读 zstd 日志 + seq 水位线）+ mock timer 断言软臂被真清掉。
// 可注入的 mock timer：与真实 ctx.timer 的**回调式**形态同构（timeout(cb, ms) 返回 dispose 闭包），
// 记下每个 handle 是否被清 → 「超时臂摘除」在单测里可断言（promise 式桩做不到这点）。
// interval 是必须项：createDispatch 会挂 15s 心跳（返回 disposer），缺了直接 TypeError。
function mkTimerProbe() {
  const handles = []
  return {
    handles,
    timer: {
      timeout: function (cb, ms) {
        const h = { ms: ms, cancelled: false }
        handles.push(h)
        return function () { h.cancelled = true }
      },
      interval: function () { return function () {} },
    },
  }
}
function lastRun(t) { return t.runs[t.runs.length - 1] }

test('可续跑 Worker⑭a（task-muwkhqf8）：board_report 完成 → runs[] 条目关账（completed+endedAt+usage 落账+usageRecorded）+ 软超时臂被摘除', async () => {
  // 真日志：seq 0=模型，1=usage 33 → 增量口径落账 33（首轮水位线 0 = 全量）
  // 桶名/childId 每条用例独占（node --test 内文件用例可并行，共用同一 root 会互相踩日志目录）
  const L = mkLogRoot('b-cu1', 'child-cua', [frameOfSeq([
    { type: 'request/context', seq: 0, data: { model: 'deepseek-flash' } },
    usageEvent(1, { inputTokens: 20, outputTokens: 10, cacheReadTokens: 3, cacheWriteTokens: 0, totalTokens: 33 }),
  ])])
  const TP = mkTimerProbe()
  try {
    const t = mkTask({ id: 'cu1', title: 'continuable 回归卡', status: 'pending' })
    const board = Object.assign(mkBoard([t]), { hardTimeoutMin: 360, softTimeoutMin: 30 })
    const h = mkUsageDispatch(board, { sessionsRoot: L.root }, {
      timer: TP.timer,
      subagents: {
        list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
        start: async () => ({ id: 'run-1', result: new Promise(function () {}), dispose: async function () {} }),
        startContinuable: async () => ({ childId: 'child-cua', messageId: 'msg-1' }),
        sendMessage: async () => 'msg-2', interrupt: () => {},
      },
    })
    await h.dispatch.poolCycle(FULL_SID)
    assert.equal(t.status, 'in-progress')
    assert.equal(h.runs['cu1'].continuable, true)
    // 派发即挂两级超时臂：软臂至少一个 handle（硬臂由 withTimeout 提供，桩里是恒等透传）
    assert.ok(TP.handles.length >= 1, '派发必须挂上软超时臂')
    // Worker 真调 board_report（工具通道）上报完成
    const r = await mkRpcHandlers(board, { reportRunSettled: h.dispatch.settleReportedRun, runsFor: () => h.runs }).__tools['board_report'].execute(
      { taskId: 'cu1', kind: 'complete', summary: '做完了', changes: '改了 a.mjs', selfTest: 'npm test 全绿', diffStat: '+1 -1' }, {})
    assert.equal(r.ok, true)
    assert.equal(t.status, 'verifying')
    // 断言①：run 记录关账——结局 completed + endedAt 落 + usage 落账（增量口径）+ 幂等旗
    const run = lastRun(t)
    assert.equal(run.id, 'child-cua')
    assert.equal(run.outcome, 'completed')
    assert.ok(run.endedAt, 'outcome 关账必须同时落 endedAt')
    assert.equal(run.usage.total, 33)
    assert.equal(run.usage.input, 20)
    assert.equal(run.usage.cacheRead, 3)
    assert.equal(run.usageRecorded, true)   // 幂等旗：重复结算不二次记账
    assert.equal(run.usageSeq, 1)           // 水位线落卡（续跑轮从此继续）
    // 任务级 usage 同步累加 + 活跃表项摘除（任务已落定，不该再占 Worker 并发位）
    assert.equal(t.usage.total, 33)
    assert.equal(t.usage.runs, 1)
    assert.equal(h.runs['cu1'], undefined)
    // 断言②：两级超时臂被摘除——软臂 handle 收到 dispose
    assert.ok(TP.handles.every(x => x.cancelled), '结算后软超时臂必须被真清掉（否则每 30min 刷假告警）')
    // 断言③：重复上报（工具入口重入）不二次关账——任务已不在 in-progress，run 结局/endedAt/usage 均不动
    const endedAt = run.endedAt
    const r2 = await mkRpcHandlers(board, { reportRunSettled: h.dispatch.settleReportedRun, runsFor: () => h.runs }).__tools['board_report'].execute(
      { taskId: 'cu1', kind: 'complete', summary: '再报一次', changes: '', selfTest: '', diffStat: '' }, {})
    assert.equal(r2.ok, false)              // 工具门禁拒绝（not in-progress）
    assert.equal(lastRun(t).endedAt, endedAt)
    assert.equal(t.usage.total, 33)         // usage 不二次累加
    assert.equal(t.usage.runs, 1)
  } finally { fs.rmSync(L.root, { recursive: true, force: true }) }
})

test('可续跑 Worker⑭b（task-muwkhqf8）：文本兜底入口（agent/status idle）同断言——completed+endedAt+usage 落账+超时臂摘除', async () => {
  // 真日志：同一份日志里既有**助手文本**（文本通道据此推进 verifying）又有 usage 帧
  const L = mkLogRoot('b-cu2', 'child-cub', [frameOfSeq([
    { type: 'request/context', seq: 0, data: { model: 'deepseek-flash' } },
    { type: 'assistant/message', seq: 1, data: { message: { role: 'assistant', content: [{ type: 'text', text: '## 开发描述\n文本通道完工\n## 自测情况\nok' }] } } },
    usageEvent(2, { inputTokens: 7, outputTokens: 3, cacheReadTokens: 1, cacheWriteTokens: 0, totalTokens: 11 }),
  ])])
  const TP = mkTimerProbe()
  try {
    const t = mkTask({ id: 'cu2', title: '文本兜底卡', status: 'pending' })
    const board = Object.assign(mkBoard([t]), { hardTimeoutMin: 360, softTimeoutMin: 30 })
    const h = mkUsageDispatch(board, { sessionsRoot: L.root }, {
      timer: TP.timer,
      subagents: {
        list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
        start: async () => ({ id: 'run-1', result: new Promise(function () {}), dispose: async function () {} }),
        startContinuable: async () => ({ childId: 'child-cub', messageId: 'msg-1' }),
        sendMessage: async () => 'msg-2', interrupt: () => {},
      },
    })
    await h.dispatch.poolCycle(FULL_SID)
    await fireIdle(h, 'child-cub') // running→idle：事件通道结算（文本兜底）
    assert.equal(t.status, 'verifying')                 // 有助手文本 → 推进验收（不是「空文本按失败」）
    const run = lastRun(t)
    assert.equal(run.outcome, 'completed')              // 与一次性路径收尾口径一致
    assert.ok(run.endedAt)
    assert.equal(run.usage.total, 11)
    assert.equal(run.usageRecorded, true)
    assert.equal(t.usage.total, 11)
    assert.ok(TP.handles.every(x => x.cancelled), '文本兜底结算同样摘除超时臂')
    assert.equal(h.runs['cu2'], undefined)
  } finally { fs.rmSync(L.root, { recursive: true, force: true }) }
})

test('可续跑 Worker⑭c（task-muwkhqf8 回归）：上报与事件双通道先后到达 → usage 只记一笔、run 结局不被二次改写（幂等）', async () => {
  const L = mkLogRoot('b-cu3', 'child-cuc', [frameOfSeq([
    { type: 'request/context', seq: 0, data: { model: 'deepseek-flash' } },
    { type: 'assistant/message', seq: 1, data: { message: { role: 'assistant', content: [{ type: 'text', text: '## 开发描述\n工具通道完工\n## 自测情况\nok' }] } } },
    usageEvent(2, { inputTokens: 7, outputTokens: 3, cacheReadTokens: 1, cacheWriteTokens: 0, totalTokens: 11 }),
  ])])
  const TP = mkTimerProbe()
  try {
    const t = mkTask({ id: 'cu3', title: '双通道卡', status: 'pending' })
    const board = Object.assign(mkBoard([t]), { hardTimeoutMin: 360, softTimeoutMin: 30 })
    const h = mkUsageDispatch(board, { sessionsRoot: L.root }, {
      timer: TP.timer,
      subagents: {
        list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
        start: async () => ({ id: 'run-1', result: new Promise(function () {}), dispose: async function () {} }),
        startContinuable: async () => ({ childId: 'child-cuc', messageId: 'msg-1' }),
        sendMessage: async () => 'msg-2', interrupt: () => {},
      },
    })
    await h.dispatch.poolCycle(FULL_SID)
    const r = await mkRpcHandlers(board, { reportRunSettled: h.dispatch.settleReportedRun, runsFor: () => h.runs }).__tools['board_report'].execute(
      { taskId: 'cu3', kind: 'complete', summary: '完成', changes: '', selfTest: '', diffStat: '' }, {})
    assert.equal(r.ok, true)
    const endedAt = lastRun(t).endedAt
    // 上报收尾后 idle 事件才到（rec 已摘除 + rec.settled 已立）→ 不二次关账、不二次记账
    h.listeners[0]({ agent: { session: { id: 'child-cuc' } }, status: 'running' })
    h.listeners[0]({ agent: { session: { id: 'child-cuc' } }, status: 'idle' })
    await flush(); await flush(); await flush()
    assert.equal(t.status, 'verifying')                 // 状态不被事件通道回退
    assert.equal(lastRun(t).outcome, 'completed')       // 结局不被改写
    assert.equal(lastRun(t).endedAt, endedAt)           // endedAt 不刷新
    assert.equal(t.usage.total, 11)                     // usage 只有一笔
    assert.equal(t.usage.runs, 1)
  } finally { fs.rmSync(L.root, { recursive: true, force: true }) }
})

test('卡3②③：重启 reconcile——存活的续跑 Worker 被找回重挂观测；已死的会话走硬超时等价物回 pending', async () => {
  const queried = []
  const sent = []
  const spawned = []
  const found = mkTask({
    id: 'k1', title: '重启后仍在跑的卡', status: 'in-progress', claimedBy: 'child-alive', claimedAt: '2026-01-01T00:00:00Z',
    runs: [{ role: 'worker', id: 'child-alive', at: '2026-01-01T00:00:00Z', model: '', outcome: 'running', hardMin: 120, continuable: true }],
  })
  const dead = mkTask({
    id: 'k2', title: '重启后会话已死的卡', status: 'in-progress', claimedBy: 'child-dead', claimedAt: '2026-01-01T00:00:00Z',
    runs: [{ role: 'worker', id: 'child-dead', at: '2026-01-01T00:00:00Z', model: '', outcome: 'running', hardMin: 120, continuable: true }],
  })
  // 干扰项：一次性 run（不可续跑——continuable 标记是唯一门禁）/ 结局已落 timeout-error（归重派续跑路径，reconcile 不抢）
  // claimedAt 取「刚刚」（本用例只测 reconcile，不想顺带触发孤儿回收——那会让干扰项被回收重排，混淆观察口径）
  const nowIso = new Date().toISOString()
  const oneShot = mkTask({
    id: 'k3', title: '一次性 run 卡', status: 'in-progress', claimedBy: 'child-oneshot', claimedAt: nowIso,
    runs: [{ role: 'worker', id: 'child-oneshot', at: nowIso, model: '', outcome: 'running', hardMin: 120 }],
  })
  const failed = mkTask({
    id: 'k4', title: '已落超时结局的卡', status: 'in-progress', claimedBy: 'child-failed', claimedAt: nowIso,
    runs: [{ role: 'worker', id: 'child-failed', at: nowIso, model: '', outcome: 'timeout/error', hardMin: 120, continuable: true }],
  })
  const board = mkBoard([found, dead, oneShot, failed])
  const h = mkUsageDispatch(board, { rootForSession: () => ({ id: FULL_SID }) }, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      start: async () => { spawned.push('one-shot'); return { id: 'run-1', result: new Promise(function () {}), dispose: async function () {} } },
      startContinuable: async () => { spawned.push('continuable'); return { childId: 'child-new', messageId: 'm' } },
      // 死会话的冷复活真实失败（NOT_RESUMABLE）：reconcile 之后本轮重派会先试续跑再回落 fresh spawn
      sendMessage: async (sender, targetId) => { sent.push(targetId); throw new Error('subagent/not-resumable') },
      interrupt: () => {},
      listChildren: async (sid) => { queried.push(sid); return [{ sessionId: 'child-alive', label: 'worker:k1' }] },
    },
  })
  await h.dispatch.poolCycle(FULL_SID)
  // ② 找回存活 run：rec 重建（与 spawnOneShot 的 continuable 形态同构）+ 重挂超时臂 → 任务留在进行中
  assert.deepEqual(queried, [FULL_SID])                     // 查的是 root 会话的 children
  const rec = h.runs['k1']
  assert.ok(rec, '存活子会话必须被重新挂回活跃表')
  assert.equal(rec.id, 'child-alive'); assert.equal(rec.childId, 'child-alive')
  assert.equal(rec.continuable, true); assert.equal(rec.ran, false); assert.equal(rec.settled, false)
  assert.equal(rec.restored, true)                          // 「重启找回」与首次 spawn 可区分
  assert.equal(typeof rec.baselineBytes, 'number')          // 基线取当前日志字节数（重启前产出不冒充本轮交付物）
  assert.equal(typeof rec.startedAt, 'number')
  assert.equal(found.status, 'in-progress'); assert.equal(found.claimedBy, 'child-alive')
  // ③ 会话已死 → 硬超时等价物：回 pending + 清占位 + 落 timeout/error 结局 + 留一行流转记录
  assert.equal(dead.runs[0].outcome, 'timeout/error')
  assert.ok(dead.runs[0].endedAt, '死会话的 run 结局要带 endedAt')
  const deadNote = dead.history.filter((x) => /重启后执行会话已丢失/.test(x.note || ''))
  assert.equal(deadNote.length, 1)
  assert.equal(deadNote[0].to, 'pending')
  assert.equal(dead.lastError, 'host 重启后 Worker 子会话已不存在（reconcile 未找回），任务回收重排')
  // 死会话当轮即被重新派发：先试冷复活（失败）→ 回落全新 Worker（reconcile 只做一次，不阻塞重派）；
  // k1（已找回）占住 Worker 并发位，故本轮 spawned 只有 k2 的替代会话
  assert.deepEqual(sent, ['child-dead'])
  assert.deepEqual(spawned, ['continuable'])
  assert.equal(dead.status, 'in-progress'); assert.equal(dead.claimedBy, 'child-new')
  // 干扰项零变化（reconcile 不越界）：一次性 run 与已落结局的卡都不进 reconcile，也不被它重置
  assert.equal(h.runs['k3'], undefined); assert.equal(oneShot.status, 'in-progress')
  assert.equal(oneShot.claimedBy, 'child-oneshot'); assert.equal(oneShot.runs.length, 1)
  assert.equal(failed.status, 'in-progress'); assert.equal(failed.claimedBy, 'child-failed')
  assert.equal(failed.runs[0].outcome, 'timeout/error'); assert.equal(h.runs['k4'], undefined)
  assert.equal(sent.length, 1)                              // 只有死会话那一次续跑尝试（k3/k4 零 sendMessage）
  // 只做一次（per host 生命周期）：第二轮 listChildren 不再被调用，已找回的 rec 也不被重置
  const before = h.runs['k1']
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(queried.length, 1)
  assert.equal(h.runs['k1'], before)
})

// ===== 僵尸 run 留档清扫（task-mv22z61v）：落定卡 running 无 endedAt 留档关账 + 清卡面认领位 =====
test('僵尸 run 留档清扫：落定卡 running 无 endedAt 留档被关账+清位；在飞卡/活跃 rec 不扫；二次运行零改动', async () => {
  const nowIso = new Date().toISOString()
  // ① 僵尸 verifier 留档：resolved 卡 + verifierRun 残留指向死会话 + runs[] 里 verifier:running 无 endedAt
  const zv = mkTask({ id: 'zv', title: '僵尸 verifier 卡', status: 'resolved', verifierRun: 'v-dead', verifierRunAt: '2026-01-01T00:00:00Z',
    runs: [{ role: 'verifier', id: 'v-dead', at: '2026-01-01T00:00:00Z', model: '', outcome: 'running' }] })
  // ② 僵尸 worker 留档：cancelled 卡 + claimedBy 残留指向死会话
  const zw = mkTask({ id: 'zw', title: '僵尸 worker 卡', status: 'cancelled', claimedBy: 'w-dead', claimedAt: '2026-01-01T00:00:00Z',
    runs: [{ role: 'worker', id: 'w-dead', at: '2026-01-01T00:00:00Z', model: '', outcome: 'running' }] })
  // ③ 已关账留档：outcome 已落定 + endedAt，非 running 条目不该被碰（不误扫非 running 留档）
  const zc = mkTask({ id: 'zc', title: '已关账卡', status: 'resolved',
    runs: [{ role: 'worker', id: 'w-ok', at: '2026-01-01T00:00:00Z', model: '', outcome: 'completed', endedAt: '2026-01-01T00:05:00Z' }] })
  // ④ 在飞卡（in-progress）：running 留档是 reconcile/结算通道辖区，绝不误扫（断言②）
  const inflight = mkTask({ id: 'fly', title: '在飞卡', status: 'in-progress', claimedBy: 'w-alive', claimedAt: nowIso,
    runs: [{ role: 'worker', id: 'w-alive', at: nowIso, model: '', outcome: 'running', continuable: true }] })
  // ⑤ 在飞卡（verifying）+ 活跃 rec：双重护栏——status 非落定 + 内存活跃表里还活着，都该跳过（断言② + 无活跃 rec 才扫）
  const vfy = mkTask({ id: 'vfy', title: '验收中卡', status: 'verifying', verifierRun: 'v-alive', verifierRunAt: nowIso,
    runs: [{ role: 'verifier', id: 'v-alive', at: nowIso, model: '', outcome: 'running' }] })
  const board = mkBoard([zv, zw, zc, inflight, vfy])
  const h = mkUsageDispatch(board)
  h.runs['vfy'] = { id: 'v-alive', role: 'verifier', taskId: 'vfy', startedAt: Date.now(), model: '', settled: false }
  await h.dispatch.poolCycle(FULL_SID)
  // ① 僵尸 verifier 留档：关账（stale-closed + endedAt + note）+ 清 verifierRun 位 + 留一行 history
  assert.equal(zv.runs[0].outcome, 'stale-closed')
  assert.ok(zv.runs[0].endedAt, '僵尸 verifier 留档要带 endedAt')
  assert.equal(zv.runs[0].note, 'host 重启僵尸留档清扫')
  assert.equal(zv.verifierRun, null)
  assert.equal('verifierRunAt' in zv, false)
  assert.equal(zv.history.filter(function (x) { return /僵尸 run 留档已关账/.test(x.note || '') }).length, 1)
  // ② 僵尸 worker 留档：关账 + 清 claimedBy 位
  assert.equal(zw.runs[0].outcome, 'stale-closed')
  assert.ok(zw.runs[0].endedAt)
  assert.equal(zw.runs[0].note, 'host 重启僵尸留档清扫')
  assert.equal(zw.claimedBy, null)
  assert.equal(zw.claimedAt, null)
  // ③ 已关账留档零改动
  assert.equal(zc.runs[0].outcome, 'completed')
  assert.equal(zc.runs[0].endedAt, '2026-01-01T00:05:00Z')
  assert.equal(zc.runs[0].note, undefined)
  // ④⑤ 在飞卡 running 留档零改动（断言②：in-progress/verifying 都不扫）
  assert.equal(inflight.runs[0].outcome, 'running')
  assert.equal(inflight.runs[0].endedAt, undefined)
  assert.equal(inflight.claimedBy, 'w-alive')
  assert.equal(vfy.runs[0].outcome, 'running')
  assert.equal(vfy.runs[0].endedAt, undefined)
  assert.equal(vfy.verifierRun, 'v-alive')
  // ⑤ 幂等：二次运行零改动（关账后 outcome!=running，不再新增 history 行 / 不再刷新 endedAt）
  const zvEndedAt = zv.runs[0].endedAt
  const zwEndedAt = zw.runs[0].endedAt
  const zvHistoryLen = zv.history.length
  const zwHistoryLen = zw.history.length
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(zv.runs[0].outcome, 'stale-closed')
  assert.equal(zv.runs[0].endedAt, zvEndedAt)
  assert.equal(zv.history.length, zvHistoryLen)
  assert.equal(zw.runs[0].outcome, 'stale-closed')
  assert.equal(zw.runs[0].endedAt, zwEndedAt)
  assert.equal(zw.history.length, zwHistoryLen)
})

test('僵尸 run 留档清扫接线（源码级）：sweepZombieRuns 定义 + poolCycle 挂点 + 只清扫落定卡门禁', () => {
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  // 拆分第 7 刀（task-mvt8c1yx-7，仲裁扩权放行）：sweepZombieRuns 随源码搬至 lib/settle.mjs
  // ——函数体机制锁断言随源码重指 settle 源；poolCycle 挂点接线断言仍锁 dispatch 源（挂点改 settle.* 形态）。
  const settleSrc = readFileSync(new URL('../lib/settle.mjs', import.meta.url), 'utf8')
  // ① 清扫函数定义（含「只对落定卡做」状态门禁与「无活跃 rec 才扫」护栏）
  assert.match(settleSrc, /async function sweepZombieRuns\(sid, snap\) \{/)
  assert.match(settleSrc, /if \(t\.status !== 'resolved' && t\.status !== 'cancelled' && t\.status !== 'archived'\) return/)
  assert.match(settleSrc, /if \(rec && !rec\.settled && String\(rec\.id\) === rid\) return/)
  assert.match(settleSrc, /r\.outcome = 'stale-closed'/)
  assert.match(settleSrc, /r\.endedAt = new Date\(\)\.toISOString\(\)/)
  assert.match(settleSrc, /r\.note = 'host 重启僵尸留档清扫'/)
  assert.match(settleSrc, /if \(t\.verifierRun === rid\) \{ t\.verifierRun = null; delete t\.verifierRunAt \}/)
  assert.match(settleSrc, /if \(t\.claimedBy === rid\) \{ t\.claimedBy = null; t\.claimedAt = null \}/)
  assert.match(settleSrc, /return any \? d : null/) // 无改动不写盘（安静板不因清扫产生心跳写盘）
  // ② poolCycle 挂点：reconcile 之后、幽灵回收之前（落定卡僵尸留档 reconcile/reap 都管不到，须在空闲快进前兜到）
  assert.match(dsp, /try \{ await settle\.sweepZombieRuns\(sid, snap\) \} catch \(e\) \{ console\.error\('\[task-board\] 僵尸留档清扫失败:/)
})

test('卡2/卡3 接线（源码级）：usage 水位线落卡 + reconcile 一次性 + 详情页 ↻ 续跑标注 + 文档收尾', () => {
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  // 拆分第 7 刀（task-mvt8c1yx-7，仲裁扩权放行）：usage 水位/accumulateRunUsage/reconcileRoot 随源码搬至
  // lib/settle.mjs——②③机制锁断言随源码重指 settle 源；poolCycle 挂点接线断言仍锁 dispatch 源（settle.* 形态）。
  const settleSrc = readFileSync(new URL('../lib/settle.mjs', import.meta.url), 'utf8')
  const usageSrc = readFileSync(new URL('../lib/usage.mjs', import.meta.url), 'utf8')
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  // ① usage 增量：readRunUsage 收第三参 sinceSeq，只认水位线之后的帧，并回传全份 maxSeq
  assert.match(usageSrc, /export function readRunUsage\(runId, sessionsRoot, sinceSeq\) \{/)
  assert.match(usageSrc, /if \(from > 0 && sq <= from\) continue/)
  assert.match(usageSrc, /maxSeq: -1/)
  // ② 结算侧：水位线从卡上 runs 条目读、增量累加后写回（只增不减）
  assert.match(settleSrc, /function seekSeqOf\(snap, taskId, runId\) \{/)
  assert.match(settleSrc, /since = seekSeqOf\(snap0, rec\.taskId, rec\.id\)/)
  assert.match(settleSrc, /u = readRunUsage\(String\(rec\.id\), sessionsRoot, since\)/)
  // 同 id 的续跑新条目尚未结算（usageSeq 未设）→ 必须继续往前找已结算的那条，否则水位线恒 0（踩过的坑）
  assert.match(settleSrc, /if \(!r \|\| String\(r\.id\) !== String\(runId\)\) continue\s*\n\s*var w = num0\(r\.usageSeq\)\s*\n\s*if \(w > 0\) return w/)
  assert.match(settleSrc, /t\.runs\[ri\]\.usageSeq = Math\.max\(num0\(t\.runs\[ri\]\.usageSeq\), num0\(u\.maxSeq\)\)/)
  // ③ reconcile：per-host 一次性标记 + 子会话目录存活判定（childSessionsOf，task-mwzzub2w rc.5 迁移）+ 重建 rec/重挂超时臂 + 死会话回 pending
  assert.match(settleSrc, /async function reconcileRoot\(sid\) \{/)
  assert.match(settleSrc, /if \(state\.reconcileDone\[sid\]\) return/)
  assert.match(settleSrc, /if \(!hasChildDirectory\(ctx\)\) return/)
  assert.match(settleSrc, /var q = childSessionsOf\(ctx, sid\)/)
  assert.match(settleSrc, /await withTimeout\(q, 5000, 'reconcile listChildren'\)/)
  assert.match(settleSrc, /restored: true, ran: false/)
  assert.match(settleSrc, /baselineBytes: logSizeOf\(childId\)/)
  assert.match(settleSrc, /armTimeouts\(sid, rec, tc, c2\)/)
  assert.match(settleSrc, /last\.outcome = 'timeout\/error'; last\.endedAt = new Date\(\)\.toISOString\(\)/)
  assert.match(settleSrc, /续跑观测已恢复/)
  // poolCycle 入口接线（在读 runs/snap 之前，重建的 rec 参与本轮活跃计数）
  assert.match(dsp, /try \{ await settle\.reconcileRoot\(sid\) \} catch \(e\) \{ console\.error\('\[task-board\] reconcile 失败:'/)
  // ④ 详情页 ↻ 续跑标注（读卡2 落的 runs[i].resume，不猜；老留档零渲染）
  assert.match(cli, /var rsMark = r\.resume === true \? ' ↻' : ''/)
  assert.match(cli, /↻ 冷复活续跑：沿用上一次的子会话，非新开/)
  // ⑤ index.mjs 共享 state 建 reconcileDone 容器（模块间显式注入，不隐式引用）
  const idx = readFileSync(new URL('../index.mjs', import.meta.url), 'utf8')
  assert.match(idx, /reconcileDone: \{\},\s+\/\/ sid -> true/)
})

test('README 双份同步记录可续跑 Worker 三件套（continuable / 重启 reconcile / usage 增量）', () => {
  const pkg = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const root = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8')
  assert.equal(pkg, root) // 两份 README 必须字节一致（npm run sync-readme 的约束；断言⑤）
  for (const s of [
    '### 可续跑 Worker（continuable',   // 新增章节
    '`workerContinuable`',              // 回退开关
    'interrupt 留存（不销毁）',           // 超时留存
    '重派冷复活续跑',                     // 冷复活续跑
    '重启 reconcile',                    // 重启找回
    'usageSeq',                          // usage 增量水位线
    '续跑基线',                          // 不拿旧文本冒充交付物
    'Verifier 与 hooks',                 // 一次性边界
  ]) {
    assert.ok(pkg.includes(s), 'README 应记录可续跑 Worker 口径：' + s)
  }
})

// ===== 设置开关点击即时反馈（task-muw5uudk：乐观更新 + config 变化补渲染）=====
// 用户实证「池配置弹层勾选点击几秒才同步」。两段根因：
//   ① 受控 checkbox（checked 读 props）无乐观更新 → 点击要等 set-board-config + fetchTasks 双往返才翻面；
//   ② fetchTasks 在 tasksHash 不变时跳过 notify（渲染节约设计），config 字段照常赋值但无 notify →
//      开关要等下一次任意 notify（安静板卡数秒）才翻面。
// 断言口径：抽真函数原文执行（不猜注释）+ 源码级接线。键名/字段名从源码动态解析——新增开关自动纳入断言。
test('池配置开关乐观更新：每个开关先写 state+notify 再 rpc，失败回滚并复用错误条（源码级实执）', async () => {
  const src = readFileSync(new URL('../lib/client/dashboard.js', import.meta.url), 'utf8')
  function sliceFn(name, next) {
    const start = src.indexOf('function ' + name + '(')
    assert.ok(start >= 0, 'lib/client/dashboard.js 应定义 ' + name)
    const end = src.indexOf('function ' + next + '(', start + 1)
    assert.ok(end > start, name + ' 之后应紧跟 ' + next)
    return src.slice(start, end)
  }
  const pop = sliceFn('PoolCfgPopover', 'TeamView')
  // ① 每个开关行的 onChange 只能走 setCfg（乐观路径），不得再直接发 rpc（漏一个就回到「等往返才翻面」）
  const handlers = [...pop.matchAll(/type: 'checkbox', checked: [^,]+, onChange: function \(e\) \{ ([^}]*) \}/g)].map(m => m[1])
  assert.ok(handlers.length >= 3, '池配置应有 ≥3 个开关行（实测 ' + handlers.length + ' 个）')
  const keys = []
  for (const h of handlers) {
    const m = h.match(/^setCfg\('([a-zA-Z]+)', e\.target\.checked\)$/)
    assert.ok(m, '开关 onChange 必须是 setCfg(键, e.target.checked) 单调用，实测：' + h)
    keys.push(m[1])
  }
  assert.deepEqual(keys.slice().sort(), ['epicSplit', 'feedbackEnabled', 'notifyDispatch', 'notifyDone', 'verifyUserGuide'])
  // ② 乐观序：先写 state、再 notify、最后才 rpc（顺序颠倒 = 点击仍等往返）
  const setCfgMatch = src.match(/function setCfg\(key, next\) \{[\s\S]*?\n      \}/)
  assert.ok(setCfgMatch, '应定义 setCfg')
  const body = setCfgMatch[0]
  const iState = body.indexOf('state[key] = next === true')
  const iNotify = body.indexOf('notify()')
  const iRpc = body.indexOf("rpc('set-board-config'")
  assert.ok(iState >= 0 && iNotify > iState && iRpc > iNotify, '乐观序必须是 写 state → notify → rpc')
  // ③ 失败回滚分支在位：回滚 state + notify 提示，且回滚先于报错（绝不让开关停在未落盘的值上）
  const iCatch = body.indexOf('.catch(function (e) {')
  assert.ok(iCatch > iRpc, 'setCfg 必须有 .catch 失败分支')
  const catchBody = body.slice(iCatch)
  assert.match(catchBody, /cfgRollback\(key, prev\)/)
  assert.match(catchBody, /reportReadErr\('设置保存失败：' \+ readErrText\(e\)\)/)
  assert.ok(catchBody.indexOf('cfgRollback(key, prev)') < catchBody.indexOf('reportReadErr('), '先回滚再报错')
  const rollbackMatch = pop.match(/function cfgRollback\(key, prev\) \{ state\[key\] = prev; notify\(\) \}/)
  assert.ok(rollbackMatch, '回滚函数应同时还原 state 并 notify')
  // ④ 真执行：乐观翻面 + 成功不回滚 / 失败回滚 + 报错（抽真函数原文跑，不是断言注释）
  function mkHarness(fail) {
    const h = { state: { epicSplit: true, feedbackEnabled: false }, notified: 0, calls: [], errs: [] }
    h.notify = () => { h.notified++ }
    h.reportReadErr = (m) => { h.errs.push(m) }
    h.rpc = (method, args) => { h.calls.push([method, args]); return fail ? Promise.reject(new Error('boom')) : Promise.resolve({ ok: true }) }
    h.readErrText = (e) => String((e && e.message) || e || '网络异常')
    h.setCfg = new Function('state', 'notify', 'rpc', 'reportReadErr', 'readErrText',
      rollbackMatch[0] + '\n' + body + '\nreturn setCfg')(h.state, h.notify, h.rpc, h.reportReadErr, h.readErrText)
    return h
  }
  const ok = mkHarness(false)
  ok.setCfg('epicSplit', false)
  assert.equal(ok.state.epicSplit, false)                                   // 点击瞬时翻面（rpc 尚未 resolve）
  assert.equal(ok.notified, 1)
  assert.deepEqual(ok.calls[0], ['set-board-config', { key: 'epicSplit', value: false }])
  await Promise.resolve().then(() => {})                                    // 放行成功分支微任务
  assert.equal(ok.state.epicSplit, false)                                   // 成功路径不回滚
  const bad = mkHarness(true)
  bad.setCfg('feedbackEnabled', true)
  assert.equal(bad.state.feedbackEnabled, true)                             // 乐观置真
  assert.equal(bad.notified, 1)
  await Promise.resolve().then(() => {}).then(() => {})
  assert.equal(bad.state.feedbackEnabled, false)                            // 失败回滚到旧值
  assert.equal(bad.notified, 2)                                             // 回滚立即补 notify（开关不留假态）
  assert.equal(bad.errs.length, 1)
  assert.match(bad.errs[0], /^设置保存失败：boom$/)
})

test('fetchTasks 设置开关权威纠偏：hash 不变时配置变化补 notify + hash 短路结构保持（源码级）', () => {
  const src = readFileSync(new URL('../lib/client/kernel.js', import.meta.url), 'utf8')
  // ① 取值口径单点定义（缺字段/脏值=开，只有显式 false 才关），且五个开关字段确由它赋值
  const knobSrc = src.match(/function cfgKnobOf\(src, key\) \{[^\n]*\n/)[0]
  const changedSrc = src.match(/function cfgKnobsChanged\(a, b\) \{[^\n]*\n/)[0]
  const cfgKnobOf = new Function(knobSrc + '\nreturn cfgKnobOf')()
  const cfgKnobsChanged = new Function(changedSrc + '\nreturn cfgKnobsChanged')()
  assert.equal(cfgKnobOf({}, 'notifyDispatch'), true)                            // 老 host 无字段 → 开
  assert.equal(cfgKnobOf({ notifyDispatch: false }, 'notifyDispatch'), false)    // 只有显式 false 才关
  const KNOBS = ['feedbackEnabled', 'notifyDispatch', 'notifyDone', 'epicSplit', 'verifyUserGuide']
  for (const k of KNOBS) assert.match(src, new RegExp("state\\." + k + " = cfgKnobOf\\(d, '" + k + "'\\)"))
  // ② 真执行比较器：五个开关任一翻转都算变化（漏一个 → 该开关又要等下一次任意 notify）
  const allOn = { feedbackEnabled: true, notifyDispatch: true, notifyDone: true, epicSplit: true, verifyUserGuide: true }
  assert.equal(cfgKnobsChanged(allOn, Object.assign({}, allOn)), false)
  for (const k of KNOBS) {
    assert.equal(cfgKnobsChanged(allOn, Object.assign({}, allOn, { [k]: false })), true, k + ' 翻转必须被检测到')
  }
  // ③ 接线：赋值前快照（含全部开关）→ 赋值后比对 → 仅在 hash 短路（!tasksChanged）时补 notify
  const snap = src.match(/var cfgKnobs = \{[^}]*\}/)
  assert.ok(snap, 'fetchTasks 应在赋值前快照开关字段')
  const iSnap = src.indexOf(snap[0])
  for (const k of KNOBS) {
    assert.ok(snap[0].includes(k + ': state.' + k), '快照应含 ' + k)
    assert.ok(src.indexOf("state." + k + " = cfgKnobOf(d, '" + k + "')") > iSnap, k + ' 赋值必须在快照之后')
  }
  assert.match(src, /var cfgDelta = !tasksChanged && cfgKnobsChanged\(cfgKnobs, state\)/)
  // task-muwq9u04：usageSummary 变化与开关变化共用这一次补 notify（令牌区选范围即渲染）
  assert.match(src, /var usageDelta = !tasksChanged && JSON\.stringify\(state\.usageSummary \|\| null\) !== usageJsonPrev/)
  assert.match(src, /if \(cfgDelta \|\| usageDelta\) notify\(\)/)
  const iDelta = src.indexOf('var cfgDelta =')
  const iNotify = src.indexOf('if (cfgDelta || usageDelta) notify()')
  const iEsc = src.indexOf('if (tasksChanged) {\n          var newEsc')
  assert.ok(iDelta < iNotify && iEsc > iNotify, '补 notify 必须在配置赋值之后、escalation 分支之前')
  // ④ 既有渲染节约（tasksHash 短路）结构保持——task-mv492for 起 tasksChanged 叠加 unchanged 闸门
  // （host 条件响应 unchanged:true 不含 tasks 全量时保留 state.tasks），hash 比对短路语义不变
  assert.match(src, /var tasksChanged = !unchanged && \(!newHash \|\| newHash !== state\.tasksHash\)/)
  assert.match(src, /if \(tasksChanged\) \{\s*\n\s*state\.tasksHash = newHash\s*\n\s*state\.tasks = \(d && d\.tasks\) \|\| \[\]\s*\n\s*\}/)
  // ⑤ 产物接线：client.js 为拼装产物，真源改动必须已重建（产物与源一致由 build-client --check 兜底）
  const cli = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(cli, /function cfgKnobOf\(src, key\)/)
  assert.match(cli, /if \(cfgDelta \|\| usageDelta\) notify\(\)/)
  assert.match(cli, /function setCfg\(key, next\)/)
})

// ===== 池冻结根修（task-muwlepg6）：幽灵占位 → capW=0 → 整池停止派发 =====
// 活体事故形状（2026-10-06 实测看板）：首个 continuable Worker 经 board_report 完成后，活跃表项（rec）
// 因当时还没有上报通道收尾而漏摘；此后每张卡漏一条，5 条残留 + 1 个真在跑 → poolCycle 的
// activeW=6 > maxWorkers=3 → capW 恒 0 → 9 张 pending 卡一张都派不出去、verifying 卡的 Verifier 也
// 永不 spawn（pickDispatch 的 busyTaskIds 认出自己的幽灵 rec）——而 force dispatch-task 手动通道
// （不经 capW / busyTaskIds）一切正常。下面三条用例把该形状与本卡的三层防御钉死。
test('池冻结根修①（根因复现）：活跃表残留被回收 → capW 不再被拖到 0，pending 卡当轮照常派发', async () => {
  // 幽灵三态（覆盖活体里出现的三种卡面）：verifying（已交验收）/ resolved / archived，全都不可能是
  // 「Worker 正在跑」的形态，各自都带一条同构的 continuable worker rec。
  const gVerify = mkTask({ id: 'g-verify', title: '卡已交验收', status: 'verifying', claimedBy: 'ghost-1', claimedAt: '2026-10-06T10:29:28Z', runs: [{ role: 'worker', id: 'ghost-1', outcome: 'running', continuable: true, at: '2026-10-06T10:29:31Z' }] })
  const gResolved = mkTask({ id: 'g-resolved', title: '卡已 resolved', status: 'resolved', claimedBy: 'ghost-2' })
  const gArchived = mkTask({ id: 'g-archived', title: '卡已归档', status: 'archived', claimedBy: 'ghost-3' })
  // 真在跑的活卡（in-progress + claimedBy === rec.id）：绝不能被回收——误杀等于整轮交付物丢失
  const live = mkTask({ id: 'live1', title: '真在跑', status: 'in-progress', claimedBy: 'live-child' })
  const p1 = mkTask({ id: 'p1', title: '待派 1', createdAt: '2026-01-01T00:00:01Z' })
  const p2 = mkTask({ id: 'p2', title: '待派 2', createdAt: '2026-01-01T00:00:02Z' })
  const p3 = mkTask({ id: 'p3', title: '待派 3', createdAt: '2026-01-01T00:00:03Z' })
  const board = mkBoard([gVerify, gResolved, gArchived, live, p1, p2, p3])
  const h = mkContinuableDispatch(board, { rootForSession: () => ({ id: FULL_SID }) })
  const now = Date.now()
  h.runs['g-verify'] = { id: 'ghost-1', childId: 'ghost-1', continuable: true, role: 'worker', taskId: 'g-verify', startedAt: now, settled: false }
  h.runs['g-resolved'] = { id: 'ghost-2', childId: 'ghost-2', continuable: true, role: 'worker', taskId: 'g-resolved', startedAt: now, settled: false }
  h.runs['g-archived'] = { id: 'ghost-3', childId: 'ghost-3', continuable: true, role: 'worker', taskId: 'g-archived', startedAt: now, settled: false }
  h.runs['live1'] = { id: 'live-child', childId: 'live-child', continuable: true, role: 'worker', taskId: 'live1', startedAt: now, settled: false }
  const logs = []
  const origLog = console.log
  console.log = function () { logs.push(Array.prototype.join.call(arguments, ' ')) }
  try { await h.dispatch.poolCycle(FULL_SID) } finally { console.log = origLog }
  // ① 幽灵条目全部摘除，活条目保留
  assert.equal(h.runs['g-resolved'], undefined)
  assert.equal(h.runs['g-archived'], undefined)
  assert.ok(h.runs['live1'], 'in-progress + claimedBy===rec.id 的真在跑 Worker 绝不能被回收')
  assert.ok(logs.some(s => /回收失效活跃表项（幽灵占位）3 个/.test(s)), '回收动作必须留痕（可观测，不静默）')
  // ② 幽灵摘除后，那张 verifying 卡**当轮**就拿到了 Verifier（旧形状：busyTaskIds 认出它自己的幽灵 rec
  //    → 该卡永远进不了 Verifier 派发）。同一 taskId 的活跃表项从「worker 幽灵」换成「verifier 真 run」，
  //    正是「卡被解冻」的直接证据。
  assert.equal(h.runs['g-verify'].role, 'verifier')
  assert.deepEqual(h.log.oneShot.map(x => x.label), ['verifier:g-verify'])
  assert.equal(gVerify.verifierRun, String(h.runs['g-verify'].id))
  // ③ capW 恢复（maxWorkers=3 - 真活跃 1 = 2）：pending 卡当轮派发——修复前 activeW=4 → capW=0 → 一张不派
  assert.deepEqual(h.log.continuable.map(x => x.label).sort(), ['worker:p1', 'worker:p2'])
  assert.equal(p1.status, 'in-progress'); assert.equal(p2.status, 'in-progress')
  assert.equal(p3.status, 'pending') // 并发上限内，留给下一轮（不是被幽灵卡住）
  // ④ 幽灵的 run 结局用与两条结算通道**同一个** settleRunRecord 补上（不再永久停在 running）
  assert.equal(gVerify.runs[0].outcome, 'completed')
  assert.ok(gVerify.runs[0].endedAt)
  assert.equal(gResolved.runs, undefined) // 无 runs[] 的卡照样摘表项，不因缺数据抛错
  // ⑤ 池状态快照不再出现幽灵（旧形状：poolStatus 里 4 条 busy，其中 3 条是幽灵）
  assert.deepEqual(board.poolStatus.workers.map(w => w.taskId), ['live1'])
  // ⑥ 下一轮心跳照常（池子活过来了）：新 spawn 的 verifier rec 进快照、并发位如实计数——
  //    activeW=3（live1+p1+p2）已到 maxWorkers 上限 → p3 仍按上限留在 pending（是上限，不是幽灵冻结）
  await h.dispatch.poolCycle(FULL_SID)
  assert.deepEqual(board.poolStatus.workers.map(w => w.taskId).sort(), ['live1', 'p1', 'p2'])
  assert.deepEqual(board.poolStatus.verifiers.map(w => w.taskId), ['g-verify'])
  assert.equal(p3.status, 'pending')
})

test('池冻结根修②（防御）：派发单项异常不拖死同轮其余项，下一轮照常派发', async () => {
  // 注入点选「派发即回执」回调（回执/通知层是真实世界里最容易炸的一环）：旧形状下它一抛就抛穿整个
  // toSpawn 循环——本轮后面的卡全部留在 'spawn-pending'（worker 位靠 isOrphan 2min 回收，
  // verifier/hook 位则没有任何自愈路径），且本轮派发整批作废。
  const a = mkTask({ id: 'a1', title: 'A', createdAt: '2026-01-01T00:00:01Z' })
  const b = mkTask({ id: 'b1', title: 'B', createdAt: '2026-01-01T00:00:02Z' })
  let boom = true, n = 0
  const spawned = []
  const h = mkContinuableDispatch(mkBoard([a, b]),
    { notifyDispatched: function () { if (boom) { boom = false; throw new Error('receipt boom') } } },
    {
      subagents: {
        list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
        start: async (name, req) => { spawned.push(req.label); return { id: 'run-' + (++n), result: new Promise(function () {}), dispose: async function () {} } },
        startContinuable: async (spec) => { spawned.push(spec.label); return { childId: 'child-' + (++n), messageId: 'm' } },
      },
    })
  const errs = []
  const origErr = console.error
  console.error = function () { errs.push(Array.prototype.join.call(arguments, ' ')) }
  try { await h.dispatch.poolCycle(FULL_SID) } finally { console.error = origErr }
  // 异常被隔离并留痕（旧形状：异常抛穿 poolCycle，没有这一行）
  assert.ok(errs.some(s => /派发单项异常/.test(s)), '单项异常必须被捕获并留痕')
  // A 那次 spawn 其实成功了（异常发生在回执里）→ 认领位是真实 run id，两个 rec 都在活跃表
  assert.equal(a.claimedBy, 'child-1')
  assert.ok(h.runs['a1'] && h.runs['b1'])
  // 同轮其余项照常派发（旧形状：B 永远停在 'spawn-pending'，只有 worker:a1 被 spawn）
  assert.deepEqual(spawned.sort(), ['worker:a1', 'worker:b1'])
  assert.equal(b.claimedBy, 'child-2')
  // 下一轮照常派发：池没进入冻结态（新增 pending 卡立刻被派出去）
  const c = mkTask({ id: 'c1', title: 'C', createdAt: '2026-01-01T00:00:03Z' })
  h.board.tasks.push(c)
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(c.claimedBy, 'child-3')
})

test('池冻结根修③（防御）：provider 枚举面抛错 → 优雅降级为 spawn-fail 诊断（不再抛穿），四种占位全清、下一轮照常派发', async () => {
  // 异常点在旧形状里是 `pickProvider → subagents.list()`——rc.5 已移除 list()，旧代码不接这一抛，
  // 第一项就把整个循环带走，紧随其后的 verifier 与两个 hook 占位全变死占位（Issue 2026-11-24 故障 B）。
  // 新契约（task-mwqu2mmq）：providerNamesOf 双面探测（list → providers Map）并吞错，最坏返回 null →
  // spawnOneShot 走 spawn-fail 诊断返回 null，四个角色各自隔离、占位全清、下一轮照常派发。
  const w = mkTask({ id: 'w1', title: 'W', createdAt: '2026-01-01T00:00:01Z' })
  const v = mkTask({ id: 'v1', title: 'V', status: 'verifying', createdAt: '2026-01-01T00:00:02Z' })
  // claimedAt 取当下：本用例只验证「spawn 异常时的占位清理」，别让 isOrphan 的 2min 规则先把手动认领的
  // 史诗回收成 pending（那会把 hook 场景变成 worker 场景，测不到本该测的那条路径）
  const claimedAt = new Date().toISOString()
  const epicPre = mkTask({ id: 'e1', title: 'E-pre', status: 'in-progress', claimedBy: 'main', claimedAt: claimedAt, hooks: { pre: { enabled: true, prompt: '准备', state: 'idle', runId: null } } })
  const epicPost = mkTask({ id: 'e2', title: 'E-post', status: 'in-progress', claimedBy: 'main', claimedAt: claimedAt, hooks: { post: { enabled: true, prompt: '收口', state: 'running', pending: true } } })
  let boom = true, n = 0
  const spawned = []
  const h = mkContinuableDispatch(mkBoard([w, v, epicPre, epicPost]), {}, {
    subagents: {
      list: () => { if (boom) throw new Error('subagents list boom'); return ['mock'] },
      getProvider: () => ({ inheritsParentContext: false }),
      start: async (name, req) => { spawned.push(req.label); return { id: 'run-' + (++n), result: new Promise(function () {}), dispose: async function () {} } },
      startContinuable: async (spec) => { spawned.push(spec.label); return { childId: 'child-' + (++n), messageId: 'm' } },
    },
  })
  const errs = []
  const origErr = console.error
  console.error = function () { errs.push(Array.prototype.join.call(arguments, ' ')) }
  try { await h.dispatch.poolCycle(FULL_SID) } finally { console.error = origErr }
  // 新契约：不再有「派发单项异常」抛穿留痕；四条 spawn-fail 诊断各落一卡
  assert.equal(errs.filter(s => /派发单项异常/.test(s)).length, 0, 'provider 枚举抛错已被吞（优雅降级，不抛穿）')
  const failMsgs = [w, v, epicPre, epicPost].map(t => (t.messages || []).filter(m => m.kind === 'spawn-fail').length)
  assert.deepEqual(failMsgs, [1, 1, 1, 1], '四项派发各自落 spawn-fail 诊断（可诊断）')
  // 四种占位全部回收（旧形状：w 卡在 in-progress/spawn-pending，v 卡在 verifying/spawn-pending，
  // e1 卡在 hooks.pre.state='running'（串行闸门永久关闭＝该史诗子任务永不派发），
  // e2 卡在 verifierRun='spawn-pending' 且待跑标记已清（＝永久不收口））
  assert.equal(w.status, 'pending'); assert.equal(w.claimedBy, null); assert.equal(w.claimedAt, null)
  assert.equal(v.verifierRun, null); assert.equal(v.verifierRunAt, undefined)
  assert.equal(epicPre.hooks.pre.state, 'idle'); assert.equal(epicPre.hooks.pre.runId, null); assert.equal(epicPre.hooks.pre.pending, true)
  assert.equal(epicPost.verifierRun, null); assert.equal(epicPost.hooks.post.pending, true)
  assert.deepEqual(Object.keys(h.runs), []) // 没有半成品 rec 占并发位
  // 下一轮（spawn 恢复正常）照常派发四种角色——占位清干净的直接证据。
  // 先清 spawnFails 退避标记：本用例验证的是「占位是否清干净」，不是退避窗口（退避/最大次数另有专测）。
  ;[w, v, epicPre, epicPost].forEach(t => { delete t.spawnFails; delete t.retryAt })
  boom = false
  await h.dispatch.poolCycle(FULL_SID)
  assert.deepEqual(spawned.sort(), ['hook-post:e2', 'hook-pre:e1', 'verifier:v1', 'worker:w1'])
  assert.equal(w.status, 'in-progress'); assert.match(String(w.claimedBy), /^child-/)
  assert.ok(v.verifierRun && v.verifierRun !== 'spawn-pending')
  assert.equal(epicPre.hooks.pre.state, 'running'); assert.ok(epicPre.hooks.pre.runId)
  assert.ok(epicPost.verifierRun && epicPost.verifierRun !== 'spawn-pending'); assert.equal(epicPost.hooks.post.pending, false)
  assert.equal(Object.keys(h.runs).length, 4)
})

test('池冻结根修④（防御）：settle 链里抛异常（kickCycle 注入）不拖死 tick，下一轮 poolCycle 照常派发', async () => {
  // 结算链在 host 事件回调里跑（onAgentStatus → settleContinuable → settleRun → settleWorker）。这里在
  // 结算尾部的 kickCycle 上注入异常（真实世界里它通往回执/通知层），验证：异常被结算链自己吃掉、
  // 任务状态照常推进、且**下一轮 poolCycle 照常派发**（tick 没有被拖死）。
  const w = mkTask({ id: 's1', title: '会结算的卡' })
  const p = mkTask({ id: 'p9', title: '后续待派', createdAt: '2026-01-01T00:00:09Z' })
  let boom = false, n = 0
  const board = Object.assign(mkBoard([w, p]), { maxWorkers: 1 }) // 上限 1：第一轮只派 s1，p9 留给下一轮
  const h = mkContinuableDispatch(board,
    { kickCycle: function () { if (boom) throw new Error('kick boom') } },
    {
      subagents: {
        list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
        start: async (name, req) => ({ id: 'run-' + (++n), result: new Promise(function () {}), dispose: async function () {} }),
        startContinuable: async () => ({ childId: 'child-' + (++n), messageId: 'm' }),
      },
    })
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(w.status, 'in-progress'); assert.equal(p.status, 'pending') // 上限内只派 w
  boom = true
  const errs = []
  const origErr = console.error
  console.error = function () { errs.push(Array.prototype.join.call(arguments, ' ')) }
  try {
    h.listeners[0].fn({ agent: { session: { id: 'child-1' } }, status: 'running' })
    h.listeners[0].fn({ agent: { session: { id: 'child-1' } }, status: 'idle' })
    for (let i = 0; i < 4; i++) await flush()
  } finally { console.error = origErr }
  assert.ok(errs.some(s => /settle worker failed/.test(s)), '结算链异常必须被吃掉并留痕')
  assert.equal(w.status, 'pending')   // 状态推进照常（空文本 → 失败重排）
  assert.equal(w.retryCount, 1)
  assert.equal(h.runs['s1'], undefined)
  // tick 照常：下一轮 poolCycle 立刻把 s1 重新派出去（poolCycle 本体没有被结算异常拖死）
  boom = false
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(w.status, 'in-progress')
  assert.ok(h.runs['s1'])
})

test('池冻结根修⑤（接线，源码级）：幽灵回收在活跃度计数之前 + 轮异常隔离 + 去抖 latch 兜底复位', () => {
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  const sto = readFileSync(new URL('../lib/store.mjs', import.meta.url), 'utf8')
  // ① 回收必须在 activeW 计数与 pickDispatch 之前（否则本轮依旧被幽灵拖住）
  const iReap = dsp.indexOf('reapedN = await settle.reapGhostRecs(sid, snap)') // 拆分第 7 刀：挂点改经 settle 实例
  const iCount = dsp.indexOf('if (rc0.role === \'worker\') activeW++')
  assert.ok(iReap > 0 && iCount > iReap, '幽灵回收必须先于活跃度计数')
  // ② 回收后重读快照（否则空闲快进的 wt(snap) 会把收尾结果覆盖回旧状态）
  //   （task-muxhrkbg 在同一块内追加了 reapNote 打点，块体由单行扩成多行——语义不变，断言随之放宽到块形状）
  assert.match(dsp, /if \(reapedN > 0\) \{\s*try \{ snap = await rt\(sid\) \} catch \(_\) \{\}/)
  // ③ 本轮主体包 try（整轮异常隔离），且刻意不设再入 latch
  //   （task-muxhrkbg 在 try 块内追加 poolLastOkAt 心跳打点：主体正常返回才刷新——异常隔离语义由下面的 catch 断言继续锁死）
  assert.match(dsp, /try \{\s*var cycleRet = await poolCycleBody\(sid, info, runs, snap\)\s*poolHealthFor\(sid\)\.poolLastOkAt = Date\.now\(\)\s*return cycleRet\s*\}/)
  assert.match(dsp, /catch \(e\) \{ console\.error\('\[task-board\] poolCycle 本轮异常（已隔离，下一轮照常）/)
  assert.match(dsp, /刻意\*\*不设\*\*再入守卫/)
  // ④ 持锁段按阶段隔离（五段各自 try/catch，回调照样返回 d → 该写的池状态一定写下去）
  assert.match(dsp, /回收段异常（本轮跳过回收，派发照常）/)
  assert.match(dsp, /派发决策异常（本轮跳过派发，池状态照常写）/)
  assert.match(dsp, /hook 段异常（本轮跳过 hook spawn）/)
  assert.match(dsp, /touches 展示态计算异常（本轮跳过）/)
  assert.match(dsp, /池状态快照异常（本轮跳过）/)
  // ⑤ 派发单项隔离 + 统一占位回收出口（四角色）
  assert.match(dsp, /async function releaseSpawnPlaceholder\(sid, sp, note\) \{/)
  assert.match(dsp, /派发单项异常（已回收占位，继续本轮其余项）/)
  assert.match(dsp, /await releaseSpawnPlaceholder\(sid, sp, 'spawn 失败，回收重新排队'\)/)
  assert.match(dsp, /await releaseSpawnPlaceholder\(sid, sp, 'spawn 失败'\)/)
  // ⑤b 外层异常也必须可诊断 + 受重试治理（task-mwqu2mmq）：真错落卡（spawn-throw）+ 指数退避/最大次数
  assert.match(dsp, /kind: 'spawn-throw'/, '外层派发异常写卡面 spawn-throw（不再只进 console）')
  assert.match(dsp, /💥 ' \+ roleName \+ ' 派发异常/, '异常消息含真实错误文本前缀')
  assert.match(dsp, /var govE = await governSpawnRetry\(sid, sp\)/, '外层异常同样走重试治理（退避/最大次数）')
  // ⑥ spawn-pending 死占位回收扩面到 in-progress（hook-post 的幂等占用位）
  assert.match(dsp, /if \(t\.verifierRun === 'spawn-pending' && \(now - new Date\(t\.verifierRunAt \|\| 0\)\.getTime\(\)\) > 120000\)/)
  assert.match(dsp, /reclaim-hook-pre/)
  // ⑦ 去抖 latch：时间戳 + 兜底复位 + reject 也复位 + poolCycle 调用包 try/catch
  assert.match(sto, /var STALE_LATCH_MS = 10000/)
  assert.match(sto, /if \(latchedAt && Date\.now\(\) - latchedAt < STALE_LATCH_MS\) return/)
  assert.match(sto, /tm\.timeout\(50\)\.then\(go, go\)/)
  assert.match(sto, /kickCycle → poolCycle 调用失败/)
})

// ============================================================================
// continuable 消息通道二修（task-muwox2ii，发版门禁 e2e 两条红的根因）
//   Bug A：续跑指令把权威锚死在「上文历史契约」→ 仲裁后的新指示没人执行，任务收不了口（touches-freeze 场景 H 红）
//   Bug B：doIntervene 只认 rec.run.localAgent（一次性 run 句柄）→ continuable Worker 收不到干预（steer 套件 4/8 红）
// 断言①②③④ 与主窗口调研笔记一一对应。
// ============================================================================

// ===== Bug A ①（行为级）：仲裁消息原文随续跑指令投递 + 末尾立优先级声明 =====
test('续跑优先级①（task-muwox2ii）：仲裁消息原文随续跑指令投递，末尾立「最新裁决优先于历史契约」声明', async () => {
  const parent = { id: FULL_SID }
  const sent = []
  const t = mkTask({
    id: 'pr1', title: '裁决续跑卡', status: 'pending',
    // 真实形状：escalation（Worker 自己上报的疑问）+ arbitration（主窗口裁决答案）都在卡上
    messages: [
      { kind: 'escalation', text: '要不要继续做？', at: '2026-01-01T00:00:01Z', by: 'child-old' },
      { kind: 'arbitration', text: '无需额外信息，直接按完成契约上报完成即可。', at: '2026-01-01T00:00:02Z', by: 'main', action: 'resume' },
    ],
    runs: [{ role: 'worker', id: 'child-old', at: '2026-01-01T00:00:00Z', model: '', outcome: 'incomplete', hardMin: 120, continuable: true }],
  })
  const h = mkContinuableDispatch(mkBoard([t]), { rootForSession: () => parent }, {
    subagents: {
      list: () => ['mock'], getProvider: () => ({ inheritsParentContext: false }),
      start: async () => { throw new Error('续跑命中时不该走一次性路径') },
      startContinuable: async () => { throw new Error('续跑命中时不该 fresh spawn') },
      sendMessage: async (sender, targetId, content, options) => { sent.push({ sender: sender, targetId: targetId, content: content, options: options }); return 'msg-2' },
    },
  })
  await h.dispatch.poolCycle(FULL_SID)
  assert.equal(sent.length, 1)
  const txt = sent[0].content[0].text
  // ① 仲裁消息在续跑指令里**可见**（与 fresh spawn 的 buildWorkerPrompt 同源 core.buildMessages）
  assert.match(txt, /### \[arbitration\] \(2026-01-01T00:00:02Z by main\)/)
  assert.match(txt, /无需额外信息，直接按完成契约上报完成即可。/)
  // ② 末尾的优先级声明：最新裁决/干预优先于历史契约，并显式给出「不要做其他事 vs 上报完成」的反例
  assert.match(txt, /【优先级声明】/)
  assert.match(txt, /本次消息与上面 messages 里的最新裁决\/干预，优先于上文历史中的原始任务契约/)
  assert.match(txt, /两者冲突时以最新指示为准/)
  assert.match(txt, /不要做其他事/)
  // 声明在仲裁消息**之后**（最后一句才读到，不会被当成插入语）
  assert.ok(txt.lastIndexOf('【优先级声明】') > txt.lastIndexOf('### [arbitration]'), '优先级声明必须在消息段之后')
  // 旧文案逐字保留（老断言与老 Worker 的行为锚点不变）
  assert.match(txt, /【断点续跑】/)
  assert.match(txt, /第 2 次尝试/)
  assert.match(txt, /任务契约与验收标准见上文历史/)
  assert.match(txt, /吃不准就 board_report escalate/)
})

// ===== Bug A ②（源码级）：断言接线不被将来改动悄悄抹掉 =====
test('续跑优先级②（源码级）：续跑文案用 core.buildMessages 带消息段 + 优先级声明文案在位且顺序正确', () => {
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  assert.match(dsp, /try \{ msgs = core\.buildMessages\(t\) \} catch \(_\) \{\}/) // 与 fresh spawn 同源（截断口径一致）
  assert.match(dsp, /该任务的最新消息（主窗口裁决\/高优干预\/驳回理由等，请务必遵循）：/)
  assert.match(dsp, /【优先级声明】本次消息与上面 messages 里的最新裁决\/干预，优先于上文历史中的原始任务契约；两者冲突时以最新指示为准/)
  const iMsgs = dsp.indexOf('该任务的最新消息（主窗口裁决')
  const iDecl = dsp.indexOf('【优先级声明】本次消息与上面')
  assert.ok(iMsgs > 0 && iDecl > iMsgs, '先拼消息段，再拼优先级声明')
})

// ===== Bug B ①④（行为级）：continuable rec 干预送得到 + e2e 断言口径（channel='steer'）不变 =====
test('高优干预①（continuable）：rec 无 run 也走宿主投递——host-protocol 优先、保留插件 source、channel=steer', async () => {
  const parent = { id: FULL_SID }
  const hostCalls = []
  const sent = []
  const DELIVER = Symbol.for('dsh.subagent.deliverPrompt')
  const board = mkBoard([mkTask({ id: 'iv1', title: 'continuable 干预卡', status: 'in-progress' })])
  // continuable rec 的真实形态：无 run、有 childId（spawnOneShot 的 continuable 分支）
  const runs = { iv1: { id: 'child-live', childId: 'child-live', continuable: true, ran: true, run: null, role: 'worker', taskId: 'iv1', startedAt: Date.now(), model: '', settled: false } }
  const handlers = mkRpcHandlers(board, { runsFor: () => runs, rootForSession: () => parent }, {
    subagents: {
      [DELIVER]: async function (p, cid, content, source, signal, delivery) { hostCalls.push({ p: p, cid: cid, content: content, source: source, signal: signal, delivery: delivery }); return 'm1' },
      sendMessage: async function (sender, cid, content, options) { sent.push({ sender: sender, cid: cid, content: content, options: options }); return 'm2' },
    },
  })
  const r = await handlers['intervene-agent']({ taskId: 'iv1', message: '插一条高优指令：上报时带上标记 STEER-MARKER-ABC。' })
  assert.equal(r.ok, true)
  assert.equal(r.delivered, true, 'continuable rec 干预必须真的送达（旧实现整段被跳过 → delivered 恒 false）')
  assert.equal(r.channel, 'steer', 'e2e 断言口径不变：channel 必须仍是 steer')
  assert.equal(r.state, 'delivered', '实时送达：state=delivered（task-mv6c7cbo 返回体新字段）')
  assert.equal(hostCalls.length, 1)
  assert.deepEqual(sent, [], 'host-protocol 可用时不再重复走 sendMessage（一次干预只投一次）')
  assert.equal(hostCalls[0].p, parent)                  // 授权者 = 活的直接父 Agent
  assert.equal(hostCalls[0].cid, 'child-live')          // 目标 = 该 continuable 子会话
  assert.equal(hostCalls[0].delivery, 'steer')          // 就近 step 边界消费（不是等整 turn 的 queue）
  assert.ok(hostCalls[0].signal, '投递必须带 AbortSignal（SubagentSendMessageOptions 同族形态）')
  assert.match(hostCalls[0].content[0].text, /STEER-MARKER-ABC/)                       // payload 含干预文本
  assert.equal(hostCalls[0].source.kind, 'plugin:dsh-agent-board')                    // source 保留（e2e 消费断言靠它）
  assert.equal(hostCalls[0].source.form, 'notice')
  // 干预原文照旧落卡（详情页可见 + 后续派发随 prompt 注入，通道补充不改这条既有语义）
  assert.equal(board.tasks[0].messages.filter((m) => m.kind === 'intervention').length, 1)
  assert.equal(board.tasks[0].messages.filter((m) => m.kind === 'intervention')[0].text, '插一条高优指令：上报时带上标记 STEER-MARKER-ABC。')
  // ===== 主窗口高优干预锐化（2026-10-06 活体实证）=====
  // 病根补记：旧实现下 **continuable Worker 正在跑**（rec.continuable=true、run=null）时，干预依然落进
  // 「（无活跃 run，随下次派发注入）」分支——「有无活跃 run」的判定本身对 continuable 误阴。此处把
  // 「live continuable rec 的干预不落入该分支」锁成红绿断言。
  const note1 = board.tasks[0].history[board.tasks[0].history.length - 1].note
  assert.ok(!/无活跃 run/.test(note1), 'live continuable rec 干预不得落「无活跃 run」分支（旧实现正是在这里误阴）: ' + note1)
  assert.ok(!/未实时送达/.test(note1), 'delivered=true 时不得带「未实时送达」后缀: ' + note1)
  assert.match(note1, /^高优干预: 插一条高优指令：上报时带上标记 STEER-MARKER-ABC。$/)
})

// ===== Bug B ②（行为级）：一次性 rec 的既有两跳通道逐字不变 =====
test('高优干预②（一次性 rec 逐字不变）：agent.steer 优先、steer 抛错回退 followup、零宿主投递', async () => {
  const steered = [], followed = [], sent = []
  const board = mkBoard([mkTask({ id: 'iv2', title: '一次性干预卡', status: 'in-progress' })])
  const runs = { iv2: { id: 'run-1', run: { localAgent: { steer: function (m) { steered.push(m) }, followup: function (m) { followed.push(m) } } }, role: 'worker', taskId: 'iv2', settled: false } }
  const handlers = mkRpcHandlers(board, { runsFor: () => runs, rootForSession: () => ({ id: FULL_SID }) }, {
    subagents: { sendMessage: async function () { sent.push('不该走宿主投递'); return 'm' } },
  })
  let r = await handlers['intervene-agent']({ taskId: 'iv2', message: '口径重写：先做 B 再做 A。' })
  assert.equal(r.ok, true); assert.equal(r.delivered, true); assert.equal(r.channel, 'steer')
  assert.equal(steered.length, 1); assert.deepEqual(followed, [])
  assert.deepEqual(sent, [])                                    // 一次性 rec 绝不进宿主投递分支
  assert.equal(steered[0].source.kind, 'plugin:dsh-agent-board')
  assert.equal(steered[0].source.form, 'notice')
  assert.match(steered[0].content[0].text, /口径重写：先做 B 再做 A。/)
  // steer 抛错 → 回退 followup（第三跳不变；老宿主没有 steer 时同样落这里）
  runs.iv2 = { id: 'run-2', run: { localAgent: { steer: function () { throw new Error('no steer') }, followup: function (m) { followed.push(m) } } }, role: 'worker', taskId: 'iv2' }
  r = await handlers['intervene-agent']({ taskId: 'iv2', message: '再插一条' })
  assert.equal(r.delivered, true); assert.equal(r.channel, 'followup'); assert.equal(followed.length, 1)
  // 无活跃 rec：只记录，history 说明文案逐字不变
  const idle = mkTask({ id: 'iv8', title: '无活跃 run 卡', status: 'in-progress' })
  board.tasks.push(idle)
  r = await handlers['intervene-agent']({ taskId: 'iv8', message: '无 run 的干预' })
  assert.equal(r.delivered, false); assert.equal(r.channel, '')
  assert.equal(r.state, 'no-run', '真无 run：state=no-run（GUI 提示色区分字段，task-mv6c7cbo）')
  assert.match(idle.history[idle.history.length - 1].note, /^高优干预: 无 run 的干预（无活跃 run，随下次派发注入）$/)
})

// ===== Bug B ③（行为级）：continuable 回退链三态 =====
test('高优干预③（continuable 回退链）：host 符号不可用 → sendMessage；两条都失败 → 记录注入 + history 留「未实时送达」', async () => {
  const sent = []
  const board = mkBoard([
    mkTask({ id: 'iv4', title: '回退 sendMessage 卡', status: 'in-progress' }),
    mkTask({ id: 'iv5', title: '死会话卡', status: 'in-progress' }),
    mkTask({ id: 'iv6', title: '缺 childId 卡', status: 'in-progress' }),
  ])
  const runs = {
    iv4: { id: 'child-a', childId: 'child-a', continuable: true, run: null, role: 'worker', taskId: 'iv4', settled: false },
    iv5: { id: 'child-b', childId: 'child-b', continuable: true, run: null, role: 'worker', taskId: 'iv5', settled: false },
    iv6: { id: 'rec-no-child', continuable: true, run: null, role: 'worker', taskId: 'iv6', settled: false },
  }
  // 老宿主面：ctx.subagents 上没有 host-protocol 符号键方法，只有公开 sendMessage；
  // child-b 的会话已死（sendMessage 抛 NOT_RESUMABLE）
  const handlers = mkRpcHandlers(board, { runsFor: () => runs, rootForSession: () => ({ id: FULL_SID }) }, {
    subagents: {
      sendMessage: async function (sender, targetId, content, options) {
        if (targetId === 'child-b') throw new Error('subagent/not-resumable')
        sent.push({ sender: sender, targetId: targetId, content: content, options: options })
        return 'm'
      },
    },
  })
  // ① host 不可用 → 公开 sendMessage（卡2 续跑同通道），选项形态 { signal }
  let r = await handlers['intervene-agent']({ taskId: 'iv4', message: 'STEER-回退-MARKER' })
  assert.equal(r.ok, true); assert.equal(r.delivered, true); assert.equal(r.channel, 'steer')
  assert.equal(sent.length, 1); assert.equal(sent[0].targetId, 'child-a')
  assert.match(sent[0].content[0].text, /STEER-回退-MARKER/)
  assert.ok(sent[0].options && sent[0].options.signal, 'sendMessage 选项形态必须是 { signal }')
  // ② 会话已死 → 回退记录注入（现状行为），history 写明未实时送达
  r = await handlers['intervene-agent']({ taskId: 'iv5', message: '送给死会话的干预' })
  assert.equal(r.ok, true); assert.equal(r.delivered, false); assert.equal(r.channel, '')
  const t5 = board.tasks.find((x) => x.id === 'iv5')
  assert.equal(t5.messages.filter((m) => m.kind === 'intervention').length, 1)   // 干预原文照旧落卡（重派时会注入）
  assert.match(t5.history[t5.history.length - 1].note, /高优干预: 送给死会话的干预（干预未能实时送达（会话不可用），已转为重派注入）$/)
  // ③ 无 childId（老/异常 rec 形态）→ 同样回退记录注入，不留「已送达」假象
  r = await handlers['intervene-agent']({ taskId: 'iv6', message: '缺 childId 的干预' })
  assert.equal(r.delivered, false); assert.equal(r.channel, '')
  const t6 = board.tasks.find((x) => x.id === 'iv6')
  assert.match(t6.history[t6.history.length - 1].note, /干预未能实时送达（会话不可用），已转为重派注入/)
  // ④ 已立 settled 旗（结算通道正在认领/会话收尾）→ **不投**（主窗口 2026-10-06 锐化的判活口径）：
  //    投递会打在正在关门的会话上或静默丢失，故直接落记录注入；host/sendMessage 一次都不许调。
  runs.iv7 = { id: 'child-settled', childId: 'child-settled', continuable: true, run: null, role: 'worker', taskId: 'iv7', settled: true }
  board.tasks.push(mkTask({ id: 'iv7', title: '已结算 rec 卡', status: 'in-progress' }))
  const sentBefore = sent.length
  r = await handlers['intervene-agent']({ taskId: 'iv7', message: '送给已结算 rec 的干预' })
  assert.equal(r.delivered, false); assert.equal(r.channel, '')
  assert.equal(sent.length, sentBefore, 'settled rec 不得再投递（sendMessage 零调用）')
  const t7 = board.tasks.find((x) => x.id === 'iv7')
  assert.match(t7.history[t7.history.length - 1].note, /干预未能实时送达（会话不可用），已转为重派注入/)
  assert.equal(t7.messages.filter((m) => m.kind === 'intervention').length, 1)
  // 四条路径的干预原文都进 messages（通道选择不改变「记录一条干预」的既有语义）
  assert.equal(t6.messages.filter((m) => m.kind === 'intervention').length, 1)
})

// ===== 送达提示两态细分（task-mv6c7cbo，实证 n-mv65bhk0mg5w：run 已结算 rec 摘除、claimedBy 仍在续跑窗口，
//       旧文案「无活跃 run」技术为真但对用户误导——干预实际随续跑注入）=====
test('高优干预⑤（续跑窗口细分）：无 rec 但续跑资格/认领位还在 → 文案「随续跑注入」+ state=resume-pending', async () => {
  // 形态 A：run 刚结算留档 incomplete+continuable（resumeTarget 命中），claimedBy 仍指已结算子会话（续跑窗口原形）
  const resumeTask = mkTask({
    id: 'iv9', title: '续跑窗口卡', status: 'in-progress', claimedBy: 'child-done',
    runs: [{ role: 'worker', id: 'child-done', at: '2026-01-01T00:00:00Z', model: '', outcome: 'incomplete', continuable: true }],
  })
  // 形态 B：认领位还在但无任何 runs 留档（resumeTarget 空，纯 claimedBy 重排窗口）
  const claimed = mkTask({ id: 'iv10', title: '重排窗口卡', status: 'in-progress', claimedBy: 'child-x' })
  const board = mkBoard([resumeTask, claimed])
  // resumeTarget 走真实函数（与 index.mjs 生产接线同径：从 createDispatch 返回体取出注入 deps）
  const dsp = mkContinuableDispatch(mkBoard([]))
  const handlers = mkRpcHandlers(board, { runsFor: () => ({}), resumeTarget: dsp.dispatch.resumeTarget })
  // A：resumeTarget 命中 → 续跑窗口文案 + state，且不得再出现失真原文「无活跃 run」
  let r = await handlers['intervene-agent']({ taskId: 'iv9', message: '窗口期干预A' })
  assert.equal(r.ok, true); assert.equal(r.delivered, false); assert.equal(r.channel, '')
  assert.equal(r.state, 'resume-pending')
  const noteA = resumeTask.history[resumeTask.history.length - 1].note
  assert.match(noteA, /^高优干预: 窗口期干预A（run 刚结算\/续跑窗口，干预将随续跑注入）$/)
  assert.ok(!/无活跃 run/.test(noteA), '续跑窗口不得再报「无活跃 run」（task-mv6c7cbo 修复的失真原文）: ' + noteA)
  // 干预原文落 messages——续跑指令经 buildMessages 原文带上（「随续跑注入」语义成立的依据）
  assert.equal(resumeTask.messages.filter((m) => m.kind === 'intervention').length, 1)
  assert.equal(resumeTask.messages.filter((m) => m.kind === 'intervention')[0].text, '窗口期干预A')
  // B：claimedBy 窗口（resumeTarget 空）→ 同一文案与 state
  r = await handlers['intervene-agent']({ taskId: 'iv10', message: '窗口期干预B' })
  assert.equal(r.delivered, false); assert.equal(r.state, 'resume-pending')
  assert.match(claimed.history[claimed.history.length - 1].note, /（run 刚结算\/续跑窗口，干预将随续跑注入）$/)
  // C：deps 未注入 resumeTarget（老宿主/测试桩降级）→ claimedBy 窗口仍命中，语义只降不炸
  const handlers2 = mkRpcHandlers(board, { runsFor: () => ({}) })
  r = await handlers2['intervene-agent']({ taskId: 'iv10', message: '窗口期干预C' })
  assert.equal(r.state, 'resume-pending')
  assert.match(claimed.history[claimed.history.length - 1].note, /干预将随续跑注入/)
})

// ===== 两态细分接线（源码级）：文案/state 字段/透出/接线不被将来改动悄悄抹掉 =====
test('高优干预⑥（源码级）：续跑窗口两态文案 + state 字段 + resumeTarget 透出与 rpc 接线在位', () => {
  const rpcSrc = readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8')
  const dsp = readFileSync(new URL('../lib/dispatch.mjs', import.meta.url), 'utf8')
  const idx = readFileSync(new URL('../index.mjs', import.meta.url), 'utf8')
  assert.match(rpcSrc, /（run 刚结算\/续跑窗口，干预将随续跑注入）/)                 // 续跑窗口文案
  assert.match(rpcSrc, /（无活跃 run，随下次派发注入）/)                              // 真无 run 文案不回归
  assert.match(rpcSrc, /state = 'resume-pending'/)
  assert.match(rpcSrc, /state = 'no-run'/)
  assert.match(rpcSrc, /return \{ ok: true, delivered: delivered, channel: channel, state: state \}/) // 返回体带 state
  assert.match(rpcSrc, /resumeTarget\(t\) !== '' \|\| t\.claimedBy/)               // 两态判据（锁内新鲜快照）
  assert.match(rpcSrc, /var resumeTarget = typeof deps\.resumeTarget === 'function'/) // 缺 dep 降级不炸
  assert.match(dsp, /resumeTarget: resumeTarget/)                                  // dispatch 返回体透出
  assert.match(idx, /resumeTarget: dispatch\.resumeTarget/)                        // 生产接线
})

// ===== Bug B ④（源码级）：投递点接线不被将来改动悄悄抹掉 =====
test('高优干预④（源码级）：continuable 投递点 = host-protocol 符号键 + sendMessage 回退，且分路在 rec.continuable 上', () => {
  const rpcSrc = readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8')
  assert.match(rpcSrc, /Symbol\.for\('dsh\.subagent\.deliverPrompt'\)/)                                  // 宿主适配器入口
  assert.match(rpcSrc, /if \(rec && rec\.continuable === true\) \{/)                                     // 分路门禁
  assert.match(rpcSrc, /await host\.call\(subagents, parent, childId, m\.content, m\.source, makeSignal\(\), 'steer'\)/)
  assert.match(rpcSrc, /await subagents\.sendMessage\(parent, childId, m\.content, \{ signal: makeSignal\(\) \}\)/)
  assert.match(rpcSrc, /if \(rec && rec\.run && rec\.run\.localAgent\) \{/)                              // 一次性路径原样保留
  assert.match(rpcSrc, /干预未能实时送达（会话不可用），已转为重派注入/)
  assert.match(rpcSrc, /if \(!childId \|\| rec\.settled === true \|\| !subagents \|\| !parent\) return \{ delivered: false \}/) // 判活口径（settled 旗）
  // 回退链顺序：host 投递在 sendMessage 之前（能保留插件 source 的通道优先）
  assert.ok(rpcSrc.indexOf('await host.call(subagents, parent, childId') < rpcSrc.indexOf('await subagents.sendMessage(parent, childId'), 'host 投递必须先于 sendMessage 回退')
})

// ===== 巡检三连修（巡检实证三条）：草稿发布预警 / 优先级 chip 单一状态源 / 批量归档跳过原因 =====
test('巡检①：草稿态「保存并重置」改「保存并发布」+ 发布预警 title（源码级 + 文案存在性）', () => {
  const src = readFileSync(new URL('../lib/client/task-detail.js', import.meta.url), 'utf8')
  // 草稿态按钮文案切换（含「发布」字样），非草稿仍「保存并重置」——单一 createElement 内条件三元
  assert.match(src, /task\.status === 'draft' \? ' 保存并发布' : ' 保存并重置'/)
  // 草稿态 title 发布预警文案存在（发布后可能被立即派发）
  assert.match(src, /'发布后按当前工作模式可能被立即派发'/)
  // 组装产物同步（pretest 已跑 build-client）
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(built, /保存并发布/)
  assert.match(built, /发布后按当前工作模式可能被立即派发/)
})

test('巡检②：优先级 chip 高亮与「清除」显隐统一读全局 state.filterPrio（消灭本地 fp 副本）', () => {
  const src = readFileSync(new URL('../lib/client/board-list.js', import.meta.url), 'utf8')
  // chip 高亮读全局 state.filterPrio（单一事实源）
  assert.match(src, /var on = state\.filterPrio\.indexOf\(p\) >= 0/)
  // 「清除」显隐也读全局 state.filterPrio
  assert.match(src, /var hasFilter = q\.trim\(\) \|\| state\.filterPrio\.length > 0 \|\| ft/)
  // 消灭本地副本：不得再出现 fp 副本初始化 / setFp 同步
  assert.doesNotMatch(src, /useState\(state\.filterPrio\)/)
  assert.doesNotMatch(src, /setFp/)
  // 组装产物同步
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(built, /var on = state\.filterPrio\.indexOf\(p\) >= 0/)
  assert.doesNotMatch(built, /setFp/)
})

test('巡检③：batch-op archive 跳过附 reasons（id → 原因）且 client 渲成「标题：原因」列表', async () => {
  // host 行为：非 resolved/cancelled 卡跳过时记录 'cannot archive' 原因（不再只 skip 无因）
  const a = mkTask({ id: 'tf-a', status: 'resolved' })
  const b = mkTask({ id: 'tf-b', status: 'in-progress' })
  const c = mkTask({ id: 'tf-c', status: 'pending' })
  const board = mkBoard([a, b, c])
  const h = mkRpcHandlers(board)
  const r = await h['batch-op']({ op: 'archive', ids: ['tf-a', 'tf-b', 'tf-c'] })
  assert.equal(r.ok, true)
  assert.equal(r.done, 1)
  assert.deepEqual(r.skipped, ['tf-b', 'tf-c'])
  assert.equal(r.reasons['tf-b'], 'cannot archive')
  assert.equal(r.reasons['tf-c'], 'cannot archive')
  assert.equal(a.status, 'archived')
  assert.equal(b.status, 'in-progress')
  // client 渲染：reasonRows 把 reasons 对象转「标题：原因」列表（逐条，不再只显示「跳过 N」无原因）
  const src = readFileSync(new URL('../lib/client/board-list.js', import.meta.url), 'utf8')
  assert.match(src, /function reasonRows\(r\) \{ var m = \(r && r\.reasons\) \|\| \{\}; return Object\.keys\(m\)\.map/)
  assert.match(src, /it\.title \+ '：' \+ it\.reason/)
  assert.match(src, /'跳过原因'/)
  // 组装产物同步
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(built, /it\.title \+ '：' \+ it\.reason/)
  assert.match(built, /'跳过原因'/)
})

// ===== 确认流批量发布（task-mvneoy1u）：batch-op publish 只翻 draft，其他状态 skipped 附原因 =====
test('batch-op publish：仅 draft → pending（复用单卡语义），非 draft 进 skipped 附原因', async () => {
  const a = mkTask({ id: 'pb-a', status: 'draft' })
  const b = mkTask({ id: 'pb-b', status: 'pending' })
  const c = mkTask({ id: 'pb-c', status: 'in-progress' })
  const e = mkTask({ id: 'pb-e', status: 'resolved' })
  const board = mkBoard([a, b, c, e])
  const h = mkRpcHandlers(board)
  const r = await h['batch-op']({ op: 'publish', ids: ['pb-a', 'pb-b', 'pb-c', 'pb-e', 'pb-x'] })
  assert.equal(r.ok, true)
  assert.equal(r.done, 1)
  assert.deepEqual(r.skipped, ['pb-b', 'pb-c', 'pb-e', 'pb-x'])
  // 翻卡语义与单卡 publish 同口径：draft → pending + 流转审计行
  assert.equal(a.status, 'pending')
  assert.ok(a.history.some((x) => x.from === 'draft' && x.to === 'pending' && /batch publish/.test(x.note || '')))
  assert.equal(b.status, 'pending') // 本就是 pending，未被误翻
  // 跳过附原因（客户端 reasonRows 渲成「标题：原因」列表）；不存在的 id 走统一 skip 收口
  assert.match(r.reasons['pb-b'], /仅草稿可发布（当前状态 pending）/)
  assert.match(r.reasons['pb-c'], /仅草稿可发布（当前状态 in-progress）/)
  assert.match(r.reasons['pb-e'], /仅草稿可发布（当前状态 resolved）/)
  assert.equal(r.reasons['pb-x'], '任务不存在')
  // 全 draft 批：整批翻 pending、零跳过
  const board2 = mkBoard([mkTask({ id: 'd1', status: 'draft' }), mkTask({ id: 'd2', status: 'draft' })])
  const r2 = await mkRpcHandlers(board2)['batch-op']({ op: 'publish', ids: ['d1', 'd2'] })
  assert.equal(r2.done, 2); assert.deepEqual(r2.skipped, []); assert.deepEqual(r2.reasons, {})
  assert.equal(board2.tasks[0].status, 'pending'); assert.equal(board2.tasks[1].status, 'pending')
})

// ===== 卡详情 size 档位下拉（task-mvomad2c ③：只读徽标升级为可调下拉，Team 板不可调回空）+ model 特例只读展示 =====
test('卡详情 status 行：size 档位下拉（三档+继承缺省；Team 板无继承项）+ model 特例只读展示（源码 + 组装产物）', () => {
  const src = readFileSync(new URL('../lib/client/task-detail.js', import.meta.url), 'utf8')
  // size 下拉紧随状态徽章（status 行挂点）；value 缺省：Team=standard，非 Team=空（继承）
  assert.ok(src.indexOf("statusLabels[task.status] || task.status), React.createElement('select', { value: task.size || (state.teamMode ? 'standard' : '')") > 0, 'size 下拉紧随状态徽章')
  // 调档写回：update-task size 通道 + fetchTasks 刷新
  assert.match(src, /rpc\('update-task', \{ taskId: task\.id, size: e\.target\.value \}\)\.then\(fetchTasks\)/)
  // Team 板无「继承」选项（硬闸不可调回空）；非 Team 含「继承（标）」空值项（调回=清除 size）
  assert.match(src, /\(state\.teamMode \? \[\] : \[React\.createElement\('option', \{ key: '', value: '' \}, '继承（标）'\)\]\)/)
  assert.match(src, /\['light', '轻（light）'\], \['standard', '标（standard）'\], \['heavy', '重（heavy）'\]/)
  assert.match(src, /Team 板硬闸必填，不可调回继承/)
  // 旧只读口径退役（size 徽标不再只读；🎯model 徽标的只读文案是「改/删走对话」，不受此断言影响）
  assert.ok(src.indexOf('调档走对话 task_update，v1 不做 GUI 编辑') < 0, 'size 徽标不应再为只读')
  // model 特例：存在才显示模型名（只读展示，改/删走对话 task_update）——本卡不动
  assert.match(src, /task\.model \? React\.createElement\('span'/)
  assert.match(src, /'卡级模型特例 model=' \+ task\.model/)
  assert.match(src, /'🎯 ' \+ task\.model\) : null/)
  // 组装产物同步（pretest 已跑 build-client）
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(built, /力度档位（路由板级 laneModels 三档表定模）/)
  assert.match(built, /卡级模型特例 model=/)
  assert.match(built, /value: task\.size \|\| \(state\.teamMode \? 'standard' : ''\)/)
})

// ===== size 普适化①（task-mvomad2c 修正稿）：Team 板建卡缺 size 硬闸拒写（双通道）；非 Team 零约束零提示 =====
test('Team 硬闸：create-task/task_create 缺 size 拒建（文案带三档语义）+ 非法值双模式拒 + 非 Team 零约束', async () => {
  assert.match(core.TEAM_SIZE_REQUIRED_ERR, /light=单点小改\/文档\/配置，standard=常规模块改动（缺省），heavy=跨模块\/高风险\/需强推理/)
  // Team 板：create-task RPC 缺 size 拒（不落卡）
  const teamBoard = mkBoard([]); teamBoard.teamMode = true
  const h1 = mkRpcHandlers(teamBoard)
  const r1 = await h1['create-task']({ title: 'T', description: 'd' })
  assert.equal(r1.ok, false)
  assert.match(r1.error, /Team 模式板建卡\/发布必须显式设力度档位 size：light=单点小改/)
  assert.equal(teamBoard.tasks.length, 0, '拒建不落卡')
  // Team 板：带合法 size 建卡成功且落字段
  const r2 = await h1['create-task']({ title: 'T', description: 'd', size: 'light' })
  assert.equal(r2.ok, true); assert.equal(teamBoard.tasks[0].size, 'light')
  // 非法 size：白名单校验先于硬闸，双模式同文案拒
  const r3 = await h1['create-task']({ title: 'T2', description: 'd', size: 'ultra' })
  assert.equal(r3.ok, false); assert.match(r3.error, /非法 size/)
  // task_create 工具通道同口径：缺档拒 / 带档落 / 非法拒
  const tc = h1.__tools['task_create']
  const r4 = await tc.execute({ title: 'T3', description: 'd' })
  assert.equal(r4.ok, false); assert.match(r4.error, /Team 模式板建卡\/发布必须显式设力度档位 size/)
  const r5 = await tc.execute({ title: 'T4', description: 'd', size: 'heavy' })
  assert.equal(r5.ok, true); assert.equal(teamBoard.tasks[teamBoard.tasks.length - 1].size, 'heavy')
  const r6 = await tc.execute({ title: 'T5', description: 'd', size: 'x' })
  assert.equal(r6.ok, false); assert.match(r6.error, /非法 size/)
  // 非 Team 板：零约束——不设 size 照常建卡且不落字段；显式设档落字段；非法值仍拒
  const solo = mkBoard([])
  const h2 = mkRpcHandlers(solo)
  const r7 = await h2['create-task']({ title: 'T', description: 'd' })
  assert.equal(r7.ok, true); assert.equal('size' in solo.tasks[0], false, '非 Team 缺省不落 size 字段（标档语义零迁移）')
  const r8 = await h2['create-task']({ title: 'T2', description: 'd', size: 'standard' })
  assert.equal(r8.ok, true); assert.equal(solo.tasks[1].size, 'standard')
  const r9 = await h2.__tools['task_create'].execute({ title: 'T3', description: 'd', size: 'bad' })
  assert.equal(r9.ok, false); assert.match(r9.error, /非法 size/)
})

// ===== size 普适化①b：publish 硬闸（update-task/task_update/batch-op 三通道；同调用带 size 一把过）=====
test('Team 硬闸：publish 缺档草稿拒发布（三通道）+ 同调用 publish+size 一把过 + 非 Team 零约束', async () => {
  const teamBoard = mkBoard([]); teamBoard.teamMode = true
  const h = mkRpcHandlers(teamBoard)
  // 存量缺档草稿（绕过建卡硬闸直接落盘，模拟老卡/拆解官物化卡）；另有带档草稿对照
  teamBoard.tasks.push(mkTask({ id: 'd1', status: 'draft' }), mkTask({ id: 'd2', status: 'draft', size: 'light' }))
  // update-task RPC：缺档拒发布（不翻状态）
  const r1 = await h['update-task']({ taskId: 'd1', publish: true })
  assert.equal(r1.ok, false); assert.match(r1.error, /Team 模式板建卡\/发布必须显式设力度档位 size/)
  assert.equal(teamBoard.tasks[0].status, 'draft', '拒发布不翻状态')
  // 同调用 publish+size：size 赋值先于硬闸生效 → 一把过
  const r2 = await h['update-task']({ taskId: 'd1', publish: true, size: 'heavy' })
  assert.equal(r2.ok, true); assert.equal(teamBoard.tasks[0].status, 'pending'); assert.equal(teamBoard.tasks[0].size, 'heavy')
  // 带档草稿直接发布
  const r3 = await h['update-task']({ taskId: 'd2', publish: true })
  assert.equal(r3.ok, true); assert.equal(teamBoard.tasks[1].status, 'pending')
  // task_update 工具通道同口径
  teamBoard.tasks.push(mkTask({ id: 'd3', status: 'draft' }))
  const r4 = await h.__tools['task_update'].execute({ taskId: 'd3', publish: true })
  assert.equal(r4.ok, false); assert.match(r4.error, /Team 模式板建卡\/发布必须显式设力度档位 size/)
  // batch-op publish：缺档跳过附原因、有档照发（整批不熔断）
  teamBoard.tasks.push(mkTask({ id: 'd4', status: 'draft', size: 'standard' }))
  const r5 = await h['batch-op']({ ids: ['d3', 'd4'], op: 'publish' })
  assert.equal(r5.ok, true); assert.equal(r5.done, 1); assert.deepEqual(r5.skipped, ['d3'])
  assert.match(r5.reasons.d3, /Team 板缺力度档位 size/)
  assert.equal(teamBoard.tasks.find((x) => x.id === 'd4').status, 'pending')
  assert.equal(teamBoard.tasks.find((x) => x.id === 'd3').status, 'draft')
  // 非 Team 板：publish 零约束（缺档草稿照发）
  const solo = mkBoard([mkTask({ id: 's1', status: 'draft' })])
  const r6 = await mkRpcHandlers(solo)['update-task']({ taskId: 's1', publish: true })
  assert.equal(r6.ok, true); assert.equal(solo.tasks[0].status, 'pending')
})

// ===== size 普适化②（task-mvomad2c）：建卡表单档位下拉进 create-task 载荷（源码 + 产物）=====
test('建卡表单：档位下拉（非 Team 继承缺省不写 size / Team 去继承缺省标档写 size）（源码 + 组装产物）', () => {
  const src = readFileSync(new URL('../lib/client/board-list.js', import.meta.url), 'utf8')
  // 档位 state：Team 缺省 standard（无继承项，配合 host 硬闸）；非 Team 缺省 ''（继承=不落字段）
  assert.match(src, /var _sz = useState\(wm === 'team' \? 'standard' : ''\), sizeSel = _sz\[0\], setSizeSel = _sz\[1\]/)
  // 下拉选项：Team 无继承项；非 Team 含「继承（标档）」空值项 + 三档
  assert.match(src, /\(wm === 'team' \? \[\] : \[React\.createElement\('option', \{ key: '', value: '' \}, '继承（标档）'\)\]\)/)
  assert.match(src, /\['light', '轻（light）'\], \['standard', '标（standard）'\], \['heavy', '重（heavy）'\]/)
  // 载荷：sizeSel 非空才写 size（继承零值不落字段，保持零值语义=标档）
  assert.match(src, /if \(sizeSel\) payload\.size = sizeSel/)
  assert.match(src, /rpc\('create-task', payload\)/)
  // 组装产物同步
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(built, /if \(sizeSel\) payload\.size = sizeSel/)
  assert.match(built, /继承（标档）/)
})

// ===== size 普适化④（task-mvomad2c）：卡列表行档位小徽标（未设=灰「标」，title 注明缺省口径）=====
test('卡列表行：档位徽标（轻/标/重 brand 色；未设=灰「标」）紧随优先级徽标（源码 + 组装产物）', () => {
  const src = readFileSync(new URL('../lib/client/board-list.js', import.meta.url), 'utf8')
  // 挂点：徽标紧随优先级徽标
  assert.ok(src.indexOf("}, prioLabel[t.priority] || '中'), React.createElement('span', { style: { fontSize: 9, padding: '1px 5px', borderRadius: 3, background: t.size ?") > 0, '档位徽标紧随优先级徽标')
  // 灰态口径：未设=nested 底 + text2 字 + 「标」兜底 + 缺省口径 title；已设=brand 色 + size 值 title
  assert.match(src, /background: t\.size \? 'color-mix\(in srgb, ' \+ C\.brand \+ ' 18%, transparent\)' : C\.nested, color: t\.size \? C\.brand : C\.text2/)
  assert.match(src, /'力度档位未显式设置——缺省=标档语义（路由 laneModels\.standard 槽）'/)
  assert.match(src, /'力度档位 size=' \+ t\.size/)
  assert.match(src, /\(\{ light: '轻', standard: '标', heavy: '重' \}\)\[t\.size\] \|\| '标'\)/)
  // 组装产物同步
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(built, /力度档位未显式设置——缺省=标档语义/)
  assert.match(built, /\(\{ light: '轻', standard: '标', heavy: '重' \}\)\[t\.size\] \|\| '标'\)/)
})

// ===== 巡检三连②（详情编辑 / 表单标签 / 恢复预警）：优先级+标签可编辑 / 标签进 create 载荷 / 恢复 confirm 门禁 =====
test('巡检三连②-①：详情页优先级四档下拉 + 标签编辑走 update-task（含 tags 通道落卡 trim/去空）', async () => {
  const src = readFileSync(new URL('../lib/client/task-detail.js', import.meta.url), 'utf8')
  // 优先级静态 chip → 四档下拉（value 读 task.priority，onChange 落 update-task priority 通道）
  assert.match(src, /value: task\.priority \|\| 'medium', onChange: function \(e\) \{ rpc\('update-task', \{ taskId: task\.id, priority: e\.target\.value \}\)\.then\(fetchTasks\)/)
  assert.match(src, /\['critical', 'high', 'medium', 'low'\]\.map/)
  // 标签编辑：TagsEditor 逗号分隔 input + update-task tags 通道
  assert.match(src, /function TagsEditor\(props\)/)
  assert.match(src, /rpc\('update-task', \{ taskId: task\.id, tags: tags \}\)/)
  // 行为级：update-task RPC tags 通道落卡 + trim/去空（详情页标签编辑的落点）
  const board = mkBoard([mkTask({ id: 't1', tags: [] })])
  const h = mkRpcHandlers(board)
  const r = await h['update-task']({ taskId: 't1', tags: ['bug', '  epic  ', '', '待验收'] })
  assert.equal(r.ok, true)
  assert.deepEqual(board.tasks[0].tags, ['bug', 'epic', '待验收'])
  // 组装产物同步
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(built, /function TagsEditor\(props\)/)
  assert.match(built, /value: task\.priority \|\| 'medium', onChange: function \(e\) \{ rpc\('update-task', \{ taskId: task\.id, priority: e\.target\.value \}\)\.then\(fetchTasks\)/)
})

test('巡检三连②-②：新建表单「标签」字段进 create-task 载荷（逗号分隔 trim+去空）', () => {
  const src = readFileSync(new URL('../lib/client/board-list.js', import.meta.url), 'utf8')
  // 标签输入字段 + 逗号分隔解析（trim + 去空）
  assert.match(src, /var tags = tagsRaw\.split\(/)
  assert.match(src, /'标签（逗号分隔，可空）'/)
  // create-task 载荷带 tags 字段（与 touches/dependsOn 同级）
  assert.match(src, /tags: tags, dependsOn: deps/)
  // 组装产物同步
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(built, /tags: tags, dependsOn: deps/)
})

test('巡检三连②-③：归档「恢复待办」confirm 门禁（list 不弹 / auto+team 弹）+ title 预警', () => {
  const src = readFileSync(new URL('../lib/client/board-list.js', import.meta.url), 'utf8')
  // 工作模式派生（与 fetchTasks 同口径）；list 不弹，auto/team 走 confirm 门禁
  assert.match(src, /var wm = state\.workMode \|\| \(state\.teamMode \? 'team' : \(state\.boardMode === 'auto' \? 'auto' : 'list'\)\)/)
  assert.match(src, /if \(wm !== 'list'\)/)
  assert.match(src, /window\.confirm\('恢复待办后将按当前工作模式立即重新派发，消耗一轮 Worker\+Verifier token。继续/)
  // 按钮 title 预警（非 list 模式），list 模式仅「恢复为待办」
  assert.match(src, /title: wm === 'list' \? '恢复为待办' : '恢复为待办（将按当前工作模式立即重新派发，消耗一轮 Worker\+Verifier token）'/)
  // 组装产物同步
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(built, /window\.confirm\('恢复待办后将按当前工作模式立即重新派发，消耗一轮 Worker\+Verifier token。继续/)
})

// ===== set-board-config 模型字段校验（task-mv73ym2k，实证 n-mv6ezj6vary4）=====
// ① 非法 id 拒写 + 报错带合法清单 ② 合法 id 通过 ③ 空串清除放行 ④ llm 缺失降级放行
// ⑤ 熔断通知分态：UNKNOWN_MODEL → 「配置非法（不在可用清单）」≠「验收连续失败」
function mkLlmCtx(modelsByProvider) {
  // modelsByProvider: { providerId: [{id, name}] }——对齐宿主 llm 服务契约（listProviders/listModels）
  return {
    get: function (name) {
      if (name !== 'llm') return null
      return {
        listProviders: function () { return Object.keys(modelsByProvider).map(function (id) { return { id: id, name: id } }) },
        listModels: async function (p) { return modelsByProvider[p] || [] },
      }
    },
  }
}
const MOCK_MODELS = { deepseek: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }, { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' }], kimi: [{ id: 'kimi-k2', name: 'Kimi K2' }] }

test('set-board-config 模型校验①：非法 id 拒写 + 报错带合法清单，看板不落脏值', async () => {
  const board = mkBoard([])
  const h = mkRpcHandlers(board, {}, mkLlmCtx(MOCK_MODELS))
  // 实证原形：显示名「kimi/kimi-k3」抄成 id（合法的是 kimi/kimi-k2）
  const r = await h['set-board-config']({ key: 'verifierModel', value: 'kimi/kimi-k3' })
  assert.equal(r.ok, false)
  assert.match(r.error, /非法模型 id: kimi\/kimi-k3/)
  assert.match(r.error, /不在当前网关可用清单/)
  assert.match(r.error, /合法清单（3 个，示前 3 个）/) // 总数 + 截断计数透出
  assert.match(r.error, /deepseek\/deepseek-chat/) // 清单样例带合法 id
  assert.match(r.error, /list-models/) // 指引完整清单入口
  assert.equal(board.verifierModel, undefined) // 拒写：看板字段未被污染
  // workerModel 同款门禁
  const r2 = await h['set-board-config']({ key: 'workerModel', value: 'openai/gpt-99' })
  assert.equal(r2.ok, false)
  assert.match(r2.error, /非法模型 id/)
  assert.equal(board.workerModel, undefined)
})

test('set-board-config 模型校验②：合法 id 双字段通过落盘', async () => {
  const board = mkBoard([])
  const h = mkRpcHandlers(board, {}, mkLlmCtx(MOCK_MODELS))
  const r = await h['set-board-config']({ key: 'verifierModel', value: 'kimi/kimi-k2' })
  assert.equal(r.ok, true)
  assert.equal(board.verifierModel, 'kimi/kimi-k2')
  const r2 = await h['set-board-config']({ key: 'workerModel', value: ' deepseek/deepseek-reasoner ' }) // 首尾空格 trim 后命中
  assert.equal(r2.ok, true)
  assert.equal(board.workerModel, 'deepseek/deepseek-reasoner')
})

test('set-board-config 模型校验③：空串/非字符串=清除覆盖，放行不校验', async () => {
  const board = mkBoard([])
  board.verifierModel = 'kimi/kimi-k2'
  const h = mkRpcHandlers(board, {}, mkLlmCtx(MOCK_MODELS))
  const r = await h['set-board-config']({ key: 'verifierModel', value: '' })
  assert.equal(r.ok, true)
  assert.equal(board.verifierModel, '')
  const r2 = await h['set-board-config']({ key: 'verifierModel', value: undefined })
  assert.equal(r2.ok, true)
  assert.equal(board.verifierModel, '')
  // 非模型键不受枚举影响（无 llm 也照常写）
  const h2 = mkRpcHandlers(board)
  const r3 = await h2['set-board-config']({ key: 'maxWorkers', value: 5 })
  assert.equal(r3.ok, true)
  assert.equal(board.maxWorkers, 5)
})

test('set-board-config 模型校验④：llm 服务缺失（老宿主）降级放行，不炸', async () => {
  const board = mkBoard([])
  // 显式给「有 get 但 llm 缺席」的老宿主形态（mkRpcHandlers 默认 ctx 无 get 方法，生产 ctx.get 恒存在）
  const hNoLlm = mkRpcHandlers(board, {}, { get: function () { return null } })
  const r = await hNoLlm['set-board-config']({ key: 'verifierModel', value: 'whatever/display-name' })
  assert.equal(r.ok, true) // 降级放行：不校验直接写
  assert.equal(board.verifierModel, 'whatever/display-name')
  // list-models 在同形态下报服务不可用（既有契约不变）
  const lm = await hNoLlm['list-models']({})
  assert.equal(lm.ok, false)
  assert.match(lm.error, /llm service unavailable/)
})

test('set-board-config 模型校验④b：provider 枚举失败不阻塞，其余 provider 清单仍可校验', async () => {
  const board = mkBoard([])
  const ctxExtra = {
    get: function (name) {
      if (name !== 'llm') return null
      return {
        listProviders: function () { return [{ id: 'broken', name: 'B' }, { id: 'kimi', name: 'K' }] },
        listModels: async function (p) { if (p === 'broken') throw new Error('gateway boom'); return [{ id: 'kimi-k2' }] },
      }
    },
  }
  const h = mkRpcHandlers(board, {}, ctxExtra)
  const rBad = await h['set-board-config']({ key: 'workerModel', value: 'broken/any' }) // 枚举失败的 provider 清单缺席 → 拒
  assert.equal(rBad.ok, false)
  assert.match(rBad.error, /kimi\/kimi-k2/)
  const rOk = await h['set-board-config']({ key: 'workerModel', value: 'kimi/kimi-k2' })
  assert.equal(rOk.ok, true)
  assert.equal(board.workerModel, 'kimi/kimi-k2')
})

// ===== 板级配置审计行 + 模型下拉两段式（task-mv9yuq2l，实证 n-mv8ki92qnhdq：verifierModel 神隐回退零留痕无从审计）=====
// ① set-board-config 成功写入落 {key, from, to, actor, at}；拒写/非白名单不落 ② 截尾 50 条 + get-tasks 透出
// ③ seed/normalizeBoard 归一兜底 ④ 下拉两段式源码级：选中不调 rpc、点保存才调
test('配置审计①：set-board-config 成功写入落审计行 {key, from, to, actor, at}；拒写/非白名单不落', async () => {
  const board = mkBoard([])
  const h = mkRpcHandlers(board, {}, mkLlmCtx(MOCK_MODELS))
  await h['set-board-config']({ key: 'maxWorkers', value: 5 })
  assert.equal(board.configLog.length, 1)
  const e1 = board.configLog[0]
  assert.equal(e1.key, 'maxWorkers')
  assert.equal(e1.from, null) // 老看板首写（无该字段）→ null
  assert.equal(e1.to, 5)
  assert.equal(e1.actor, 'tester') // rpcActor → getActorId()
  assert.ok(typeof e1.at === 'string' && e1.at.length > 0) // ISO 时间戳在位
  // 二次写入：from 读到上轮落盘值（审计链可追「从什么改成什么」）
  await h['set-board-config']({ key: 'maxWorkers', value: 8 })
  assert.equal(board.configLog.length, 2)
  assert.equal(board.configLog[1].from, 5)
  assert.equal(board.configLog[1].to, 8)
  // maxWorkers 越界（999）自 task-mvzoq3ov 起显式拒写：零落盘零审计行（旧行为「静默钳到 10」已退役）
  const r999 = await h['set-board-config']({ key: 'maxWorkers', value: 999 })
  assert.equal(r999.ok, false)
  assert.equal(board.maxWorkers, 8) // 拒写不动卡上值
  assert.equal(board.configLog.length, 2) // 拒写不落审计行
  // 模型键（带枚举校验通道）成功也落：from/to 是 trim 后真值
  await h['set-board-config']({ key: 'verifierModel', value: ' kimi/kimi-k2 ' })
  const em = board.configLog[2]
  assert.equal(em.key, 'verifierModel'); assert.equal(em.from, null); assert.equal(em.to, 'kimi/kimi-k2')
  // 校验拒写（非法模型 id）不落审计行
  const rBad = await h['set-board-config']({ key: 'verifierModel', value: 'kimi/kimi-k3' })
  assert.equal(rBad.ok, false)
  assert.equal(board.configLog.length, 3)
  // 非白名单键：老契约照返 ok:true，但无实际写入 → 不落审计行
  const rX = await h['set-board-config']({ key: 'nonsenseKey', value: 1 })
  assert.equal(rX.ok, true)
  assert.equal(board.configLog.length, 3)
})

test('配置审计②：截尾留最新 50 条；get-tasks 透出（老看板缺字段=空数组）', async () => {
  const board = mkBoard([])
  const h = mkRpcHandlers(board)
  for (let i = 0; i < 55; i++) await h['set-board-config']({ key: 'maxWorkers', value: (i % 10) + 1 })
  assert.equal(board.configLog.length, 50) // 截尾：容量恒定 50
  assert.equal(board.configLog[49].to, (54 % 10) + 1) // 最新一条 = 第 55 次写入
  assert.equal(board.configLog[0].to, (5 % 10) + 1)   // 最旧一条 = 第 6 次写入（前 5 条已被裁掉）
  const got = await h['get-tasks']({})
  assert.ok(Array.isArray(got.configLog))
  assert.equal(got.configLog.length, 50)
  assert.equal(got.configLog[49].key, 'maxWorkers')
  // 老看板（磁盘文件无 configLog 字段）：透出空数组，不炸
  const h2 = mkRpcHandlers(mkBoard([]))
  assert.deepEqual((await h2['get-tasks']({})).configLog, [])
})

test('配置审计③：seed 初值自带 + normalizeBoard 老看板/脏值兜底（core 层归一）', () => {
  assert.deepEqual(core.seed('s1').configLog, []) // 新板种子自带
  const d = { tasks: [] }
  core.normalizeBoard(d)
  assert.deepEqual(d.configLog, []) // 老看板缺字段 → 补空数组
  const d2 = { tasks: [], configLog: 'dirty' }
  core.normalizeBoard(d2)
  assert.deepEqual(d2.configLog, []) // 脏值收敛
  const d3 = { tasks: [], configLog: [{ key: 'maxWorkers', from: 3, to: 5, actor: 'a', at: 't' }] }
  core.normalizeBoard(d3)
  assert.equal(d3.configLog.length, 1) // 合法存量原样保留
})

test('模型下拉两段式④（源码级）：ModelCfg 选中只改草稿态，点 ✓ 保存才调 rpc；组装产物同步', () => {
  const src = readFileSync(new URL('../lib/client/dashboard.js', import.meta.url), 'utf8')
  const start = src.indexOf('function ModelCfg(props)')
  assert.ok(start >= 0, 'dashboard.js 应定义 ModelCfg')
  const end = src.indexOf('function ZoomCfg(', start)
  assert.ok(end > start, 'ModelCfg 之后应紧跟 ZoomCfg（切片边界）')
  const body = src.slice(start, end)
  // ① pick 只写本地草稿态（setVal + setDirty），函数体不得出现 rpc（即点即写是事故原形，绝不回退）
  const pickM = body.match(/function pick\(v\) \{[^}]*\}/)
  assert.ok(pickM, 'ModelCfg 应定义 pick')
  assert.equal(pickM[0].indexOf('rpc('), -1, 'pick 不得直接调 rpc（两段式红线）')
  assert.match(pickM[0], /setVal\(v\)/)
  assert.match(pickM[0], /setDirty\(v !== \(props\.value \|\| ''\)\)/) // dirty 对比服务端权威值
  // ② 提交唯一入口 = save()（rpc('set-board-config') 只住在 save 里）。力度路由六槽 2026-10-26 起迁
  // OrderedModelsEditor 链编辑器（task-mvokikl3，laneModels 写通道随编辑器搬走），ModelCfg 只服务板级模型行
  const saveM = body.match(/function save\(\) \{[\s\S]*?\n      \}/)
  assert.ok(saveM, 'ModelCfg 应定义 save')
  assert.match(saveM[0], /rpc\('set-board-config', \{ key: cfgKey, value: \(val \|\| ''\)\.trim\(\)/)
  assert.equal(saveM[0].indexOf("'laneModels'"), -1, 'ModelCfg 不再承担档位槽写（六槽已迁 OrderedModelsEditor，task-mvokikl3）')
  // ③ 下拉分支（if (models) 到降级分支之间）：onChange 走 pick；dirty 才渲染保存键（onClick: save）
  const selBranch = body.slice(body.indexOf('if (models)'), body.indexOf('// 降级'))
  assert.match(selBranch, /onChange: function \(e\) \{ pick\(e\.target\.value\) \}/)
  assert.match(selBranch, /dirty \? React\.createElement\('button', \{ onClick: save/)
  // ④ 组装产物同步：lib/client.js 含两段式 pick，且不再残留「选中即写」的旧 pick
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(built, /function pick\(v\) \{ setVal\(v\); setDirty\(v !== \(props\.value \|\| ''\)\) \}/)
  assert.equal(built.indexOf("function pick(v) { setVal(v); setDirty(false); rpc('set-board-config'"), -1, '组装产物不得残留即点即写旧 pick')
})

// ===== maxWorkers falsy 陷阱（task-mvzoq3ov，实证 n-mvmtsf9axnn4）=====
// 病灶：旧写 `Math.max(1, Math.min(10, args.value || 3))`——0 是 falsy，用户设 0 想「暂停派发」，
// 实际被静默改写成 3 且 configLog 留一条 from→to:3 的「越调越大」错向审计行（限制像没生效）。
// 新口径：缺省只认 undefined/null/''（落 3，语义不变）；其余 Number() 后校验，非 1-10 整数**显式拒写**，
// 零落盘零审计行。断言：①0 拒写 ②1/10 照写 + 缺省落 3 ③越界/非数字/小数拒写 ④合法写入路径逐字不变
// ⑤GUI PoolCfg 下限=1（源码 + client.js 产物 + 行为：输入 0 不写服务端，Verifier 0 照写）。
test('maxWorkers 陷阱①：设 0 显式拒写——不静默改写为 3、不落盘、不留错向审计行', async () => {
  const board = mkBoard([])
  board.maxWorkers = 5 // 已是合法值：0 被拒后必须原样保留
  const h = mkRpcHandlers(board)
  const r = await h['set-board-config']({ key: 'maxWorkers', value: 0 })
  assert.equal(r.ok, false, '0 必须显式拒写（旧行为 ok:true 且静默落 3）')
  assert.match(r.error, /maxWorkers 合法范围 1-10/)
  assert.match(r.error, /不支持 0/) // 文案明确「不支持 0」：用户想暂停派发不该被引导到 0
  assert.match(r.error, /暂停派发请切「清单模式」/) // 指路：暂停派发的正解是清单模式，不是 0
  assert.equal(board.maxWorkers, 5, '拒写后卡上 maxWorkers 不得被改写')
  assert.ok(!board.configLog || board.configLog.length === 0, '拒写不得留审计行（错向 from→to:3 行是旧 bug 的一部分）')
})

test('maxWorkers 陷阱②：1/10 照写、数字串照收；缺省/空串/null 落 3（缺省语义不变）', async () => {
  const board = mkBoard([])
  const h = mkRpcHandlers(board)
  assert.equal((await h['set-board-config']({ key: 'maxWorkers', value: 1 })).ok, true)
  assert.equal(board.maxWorkers, 1) // 下限 1 是合法值（旧 `|| 3` 也会错吞 1？不会，但边界必锁）
  assert.equal((await h['set-board-config']({ key: 'maxWorkers', value: 10 })).ok, true)
  assert.equal(board.maxWorkers, 10)
  assert.equal((await h['set-board-config']({ key: 'maxWorkers', value: '7' })).ok, true) // 数字串（GUI 曾以字符串提交）照收
  assert.equal(board.maxWorkers, 7)
  for (const v of [undefined, null, '']) {
    board.maxWorkers = 9 // 先置非缺省值，证明缺省确实覆盖为 3
    assert.equal((await h['set-board-config']({ key: 'maxWorkers', value: v })).ok, true)
    assert.equal(board.maxWorkers, 3, '缺省/空串/null → 落 3（缺省语义不变）')
  }
})

test('maxWorkers 陷阱③：11 / -1 / 小数 / 非数字显式拒写，零落盘零审计行', async () => {
  const board = mkBoard([])
  board.maxWorkers = 4
  const h = mkRpcHandlers(board)
  for (const v of [11, -1, 2.5, 'abc', NaN, [], {}]) {
    const r = await h['set-board-config']({ key: 'maxWorkers', value: v })
    assert.equal(r.ok, false, '非法入参必须拒写: ' + String(v))
    assert.match(r.error, /1-10/)
    assert.equal(board.maxWorkers, 4, '拒写不得动卡上值: ' + String(v))
  }
  assert.ok(!board.configLog || board.configLog.length === 0, '全部拒写 → configLog 零新增')
})

test('maxWorkers 陷阱④：合法写入的落盘值与审计行形态逐字不变（from→to 真值链）', async () => {
  const board = mkBoard([])
  board.maxWorkers = 3
  const h = mkRpcHandlers(board)
  await h['set-board-config']({ key: 'maxWorkers', value: 6 })
  assert.equal(board.maxWorkers, 6)
  assert.equal(board.configLog.length, 1)
  assert.deepEqual({ key: board.configLog[0].key, from: board.configLog[0].from, to: board.configLog[0].to, actor: board.configLog[0].actor },
    { key: 'maxWorkers', from: 3, to: 6, actor: 'tester' })
  assert.ok(typeof board.configLog[0].at === 'string' && board.configLog[0].at.length > 0)
})

test('maxWorkers 陷阱⑤：GUI PoolCfg 下限=1（源码 + client.js 产物 + 行为：输入 0 不写服务端，Verifier 0 照写）', () => {
  const src = readFileSync(new URL('../lib/client/dashboard.js', import.meta.url), 'utf8')
  const start = src.indexOf('function PoolCfg(props)')
  assert.ok(start >= 0, 'dashboard.js 应定义 PoolCfg')
  const end = src.indexOf('function MinCfg(', start)
  assert.ok(end > start, 'PoolCfg 之后应紧跟 MinCfg（切片边界）')
  const body = src.slice(start, end)
  // ① 源码：旧 `n >= 0` 边界退役（0 是 falsy 陷阱入口），改显式下限 lo（缺省 1）
  assert.equal(body.indexOf('n >= 0 && n <= 10'), -1, 'PoolCfg 不得残留 n >= 0 边界')
  assert.match(body, /n < lo \|\| n > 10/, 'commit 越界判定须走 lo 下限')
  assert.match(body, /var lo = props\.min === undefined \? 1 : props\.min/, 'PoolCfg 缺省下限=1')
  // ② 接线：maxWorkers 传 min:1 + 出路提示；Verifier 并发显式 min:0（0 对它合法，不被顺带收紧）
  assert.match(src, /cfgKey: 'maxWorkers', value: props\.maxW, min: 1, tip: '最少 1（暂停派发请切清单模式）；1 ~ 10'/)
  assert.match(src, /cfgKey: 'maxVerifiers', value: props\.maxV, min: 0,/)
  // ③ 行为：React 垫片直跑组件（client 无渲染 harness，与历卡同款 new Function 手法）
  const hooks = []
  let hi = 0
  const React = {
    useState: function (init) { const i = hi++; if (!(i in hooks)) hooks[i] = init; return [hooks[i], function (v) { hooks[i] = v }] },
    useEffect: function () {},
    createElement: function (type, props) { return { type: type, props: props || {}, kids: Array.prototype.slice.call(arguments, 2) } },
  }
  const calls = []
  function rpc(name, args) { calls.push([name, args]); return Promise.resolve({ ok: true }) }
  function fetchTasks() { return Promise.resolve() }
  const C = {}, C_INV = '#fff', ic = function () { return null }
  const PoolCfg = new Function('React', 'rpc', 'fetchTasks', 'C', 'C_INV', 'ic', body + '; return PoolCfg')(React, rpc, fetchTasks, C, C_INV, ic)
  function render(props) { hi = 0; return PoolCfg(props) }
  function inputOf(tree) { let hit = null; for (let i = 0; i < tree.kids.length; i++) { if (tree.kids[i] && tree.kids[i].type === 'input') hit = tree.kids[i] } return hit }
  const wProps = { label: 'Worker 并发', cfgKey: 'maxWorkers', value: 3, min: 1, tip: '最少 1（暂停派发请切清单模式）；1 ~ 10' }
  let tree = render(wProps)
  inputOf(tree).props.onChange({ target: { value: '0' } })
  tree = render(wProps) // 受控输入：状态更新后重渲染再失焦（与真实 React 时序一致）
  inputOf(tree).props.onBlur()
  assert.equal(calls.length, 0, 'GUI 输入 0 不得写服务端（旧 bug：写 0 → 服务端静默改成 3）')
  assert.equal(inputOf(render(wProps)).props.value, '3', '越界值失焦回弹服务端权威值')
  // 步进：下限 1 时按「−」仍提交 1，绝不产生 0
  hooks.length = 0
  const atMin = { label: 'Worker 并发', cfgKey: 'maxWorkers', value: 1, min: 1 }
  const minus = render(atMin).kids.filter(function (k) { return k && k.type === 'button' && k.props.title === '减 1' })[0]
  assert.ok(minus, 'PoolCfg 应有「减 1」步进按钮')
  minus.props.onClick()
  assert.equal(calls.length, 1, '下限 1 按「−」只提交合法值（绝不产生 0）')
  assert.deepEqual(calls[0], ['set-board-config', { key: 'maxWorkers', value: 1 }], '「−」在下限提交 1 而非 0')
  assert.equal(inputOf(render(atMin)).props.value, '1')
  // Verifier 并发 0 合法：照写（不被 maxWorkers 修复顺带收紧）
  hooks.length = 0
  calls.length = 0
  const vProps = { label: 'Verifier 并发', cfgKey: 'maxVerifiers', value: 2, min: 0 }
  let vt = render(vProps)
  inputOf(vt).props.onChange({ target: { value: '0' } })
  vt = render(vProps)
  inputOf(vt).props.onBlur()
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], ['set-board-config', { key: 'maxVerifiers', value: 0 }], 'Verifier 并发 0 照写')
  // ④ 产物：pretest 已重组装 client.js
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.ok(built.indexOf('var lo = props.min === undefined ? 1 : props.min') >= 0, 'client.js 缺 PoolCfg 下限标记（需 npm run build-client 重组装）')
  assert.ok(built.indexOf("cfgKey: 'maxWorkers', value: props.maxW, min: 1") >= 0, 'client.js 缺 maxWorkers min:1 接线')
  assert.equal(built.indexOf('n >= 0 && n <= 10'), -1, 'client.js 残留旧 0 边界（需重组装）')
})

// 熔断通知分态行为测试 harness：一次性 verifier run 失败，捕获 pushSysNote 文案 + badModels 落账
async function runVerifierFuseCase(errText) {
  const t = mkTask({ id: 'v-fuse', title: '待验收卡', status: 'verifying' })
  const board = mkBoard([t])
  board.verifierModel = 'kimi/kimi-k3' // 已写入的（非法）模型覆盖 → rec.model 非空才会触发熔断
  const notes = []
  const runs = {}
  const activeRuns = { [FULL_SID]: runs }
  const badModels = {}
  const listeners = []
  const ctx = {
    fs: {}, get: function () { return null }, timer: null,
    effect: function (f) { var d = f(); return function () { if (typeof d === 'function') d() } },
    on: function (name, fn) { listeners.push({ name: name, fn: fn }); return function () {} },
    subagents: {
      list: () => ['mock'],
      getProvider: () => ({ inheritsParentContext: false }),
      // spawn 本身成功（半建会话不存在的问题在 provider 层），run.result 随后以给定错误落定失败
      start: async () => ({ id: 'run-fuse', result: new Promise(function (res, rej) { setImmediate(function () { rej(new Error(errText)) }) }), dispose: async function () {} }),
      startContinuable: async () => ({ childId: 'child-x', messageId: 'm1' }),
    },
  }
  const dispatch = createDispatch(ctx, { knownSessions: {}, dispatchedEver: {}, badModels: badModels, teamModeCache: {}, activeRuns: activeRuns }, {
    rt: async () => board, wt: async () => {}, mutateLocked: async (sid, fn) => fn(board), kickCycle: () => {},
    rootForSession: () => ({ id: FULL_SID }),
    withTimeout: (p) => p, runsFor: () => runs, feedbackOn: () => true,
    pushSysNote: (sid, text) => { notes.push(text) }, maybeNotify: () => {}, notifyTaskDone: () => {},
  })
  await dispatch.poolCycle(FULL_SID)
  assert.ok(runs['v-fuse'], 'verifier run 应已登记活跃表')
  // 等 run.result 拒绝 → settleRun → settleVerifier 链落定
  const flushN = () => new Promise(r => setImmediate(r))
  for (var i = 0; i < 8; i++) await flushN()
  return { notes: notes, badModels: badModels, task: t }
}

test('模型熔断分态①：UNKNOWN_MODEL → 「配置非法（不在可用清单）」，不误报连续失败', async () => {
  const r = await runVerifierFuseCase('spawn failed: UNKNOWN_MODEL: kimi/kimi-k3 (model not configured)')
  assert.equal(r.badModels[FULL_SID + '|kimi/kimi-k3'], true) // 熔断照常落账（下轮回退父级）
  assert.equal(r.notes.length, 1)
  assert.match(r.notes[0], /模型 kimi\/kimi-k3 配置非法（不在可用清单），已熔断回退父级模型/)
  assert.match(r.notes[0], /list-models/) // 指引重配入口
  assert.ok(!/验收连续失败/.test(r.notes[0]), 'mistake 类不得误报为 quality 类')
  assert.equal(r.task.verifyRetries, 1) // 重试计数语义不变
})

test('模型熔断分态②：非 UNKNOWN_MODEL 失败 → 保持「验收连续失败」原文案', async () => {
  const r = await runVerifierFuseCase('provider timeout after 30s')
  assert.equal(r.badModels[FULL_SID + '|kimi/kimi-k3'], true)
  assert.equal(r.notes.length, 1)
  assert.match(r.notes[0], /模型 kimi\/kimi-k3 验收连续失败，已熔断回退父级模型/)
  assert.ok(!/配置非法/.test(r.notes[0]))
})

// ===== 板级 artifacts 生成物声明（task-mw00g0sl，L1 跨生态泛化）：断言①cfg 归一 / ②set-board-config 落盘审计 / ③health 噪声过滤 / ④聚类 proto 前后对照 / ⑤计划闸口提示正交 =====
// 红线复述：无 artifacts 声明时全部行为逐字不变（③④⑤各带无声明对照）；不改 touches 锁语义（artifacts 是认知标注不是锁）；GUI 不下发不展示。
test('artifacts①：cfg 归一化（缺省 [] / 非数组→[] / 非字符串过滤+normTouch 归一+去重保序 / 上限 50）+ seed 缺省 []', () => {
  assert.deepEqual(core.cfg({}).artifacts, [], '老看板缺字段 → []（无声明=行为与旧版逐字一致）')
  assert.deepEqual(core.seed('s1').artifacts, [], 'seed 新板缺省 []')
  assert.deepEqual(core.cfg({ artifacts: 'dist/**' }).artifacts, [], '非数组脏值 → []')
  assert.deepEqual(core.cfg({ artifacts: [{}, 42, null, undefined, ''] }).artifacts, [], '全脏值 → []（元素须字符串）')
  // normTouch 归一（\→/、去 ./、trim）+ 去重保序 + 非字符串/空串过滤；glob 形态原样保存不展开
  assert.deepEqual(
    core.cfg({ artifacts: [' dist/** ', './dist/**', 'dist\\bundle.js', 'dist/**', 42, '', 'src/*_pb2.py', 'dist/bundle.js'] }).artifacts,
    ['dist/**', 'dist/bundle.js', 'src/*_pb2.py'],
    'trim+归一+去重保序，glob 原样'
  )
  // 上限 50：60 项 → 截尾保序 50
  var big = []; for (var i = 0; i < 60; i++) big.push('gen/dir' + i + '/x.js')
  var capped = core.cfg({ artifacts: big }).artifacts
  assert.equal(capped.length, 50, '上限 50 截尾')
  assert.equal(capped[0], 'gen/dir0/x.js'); assert.equal(capped[49], 'gen/dir49/x.js')
  assert.deepEqual(core.cfg({ artifacts: [] }).artifacts, [], '空数组=清除声明（归一后仍 []）')
})

test('artifacts②：set-board-config artifacts 白名单键——归一落盘 + configLog 审计行 + 空数组清除 + 非数组 fail-loud 拒写', async () => {
  const board = mkBoard([])
  const h = mkRpcHandlers(board)
  const r = await h['set-board-config']({ key: 'artifacts', value: ['dist/**', ' src/proto/*_pb2.py ', 'dist/**', 'lib\\client.js', 42, ''] })
  assert.equal(r.ok, true)
  assert.deepEqual(board.artifacts, ['dist/**', 'src/proto/*_pb2.py', 'lib/client.js'], '归一去重保序落盘（glob 原样保存）')
  var log = board.configLog[board.configLog.length - 1]
  assert.equal(log.key, 'artifacts')
  assert.equal(log.from, null, '首次写入 from=null（板无该字段）')
  assert.deepEqual(log.to, ['dist/**', 'src/proto/*_pb2.py', 'lib/client.js'], '审计 to 记归一后落盘值')
  assert.equal(log.actor, 'tester')
  // 空数组=清除声明：审计行 from→to 如实记录
  const r2 = await h['set-board-config']({ key: 'artifacts', value: [] })
  assert.equal(r2.ok, true)
  assert.deepEqual(board.artifacts, [], '空数组=清除')
  var log2 = board.configLog[board.configLog.length - 1]
  assert.deepEqual(log2.from, ['dist/**', 'src/proto/*_pb2.py', 'lib/client.js'])
  assert.deepEqual(log2.to, [])
  // 非数组 fail-loud 拒写：零落盘零审计（「清除」必须是显式 [] 语义，不收字符串手滑）
  var before = JSON.stringify(board.artifacts) + '|' + board.configLog.length
  const r3 = await h['set-board-config']({ key: 'artifacts', value: 'dist/**' })
  assert.equal(r3.ok, false)
  assert.match(r3.error, /artifacts 需为字符串数组/)
  assert.equal(JSON.stringify(board.artifacts) + '|' + board.configLog.length, before, '拒写零落盘零审计')
})

test('artifacts③：health 噪声判定——声明 dist/** 后 dist 路径不再计入热度分母与驳回归因；未声明照常提示；内置三条仍生效', () => {
  // 8 张卡只挂 dist/bundle.js 且各驳回 1 次：未声明时信号 a（8 次声明 100%）+ 信号 d（累计驳回 8 次）双亮
  var ts = []
  for (var i = 0; i < 8; i++) ts.push(mkTask({ id: 't' + i, status: 'resolved', touches: ['dist/bundle.js'], rejectCount: 1 }))
  var plain = computeHealthHints(ts)
  assert.equal(plain.length, 2, '未声明：热点照常报警')
  assert.ok(plain[0].text.indexOf('dist/bundle.js 在近 8 张卡中被 8 次声明 touches') >= 0)
  assert.ok(plain[1].text.indexOf('dist/bundle.js 相关任务被驳回 8 次') >= 0)
  // 声明 'dist/**' 后：同批卡 dist 路径全被过滤——无热度计数、驳回无归因，零提示
  assert.deepEqual(computeHealthHints(ts, ['dist/**']), [], '声明后信号 a 分母/信号 d 归因双双过滤')
  // touchCovers 同款口径：目录形态与精确文件形态声明同样命中；声明不覆盖时不误伤
  assert.deepEqual(computeHealthHints(ts, ['dist']), [], '目录形态（dist）覆盖子树')
  assert.deepEqual(computeHealthHints(ts, ['dist/bundle.js']), [], '精确文件声明只盖自身')
  assert.equal(computeHealthHints(ts, ['dist/other.js']).length, 2, '声明不覆盖时照常提示（不误伤）')
  // 声明不影响相邻真实路径：同卡真实热点照常计入、生成物不进文案
  var ts2 = []
  for (var j = 0; j < 8; j++) ts2.push(mkTask({ id: 'u' + j, status: 'resolved', touches: ['src/real.js', 'dist/bundle.js'], claimedAt: '2026-01-01T00:00:01Z', resolvedAt: '2026-01-01T00:02:00Z' }))
  var mixed = computeHealthHints(ts2, ['dist/**'])
  assert.equal(mixed.length, 1, '真实路径照常计入（信号 a）')
  assert.ok(mixed[0].text.indexOf('src/real.js 在近 8 张卡中被 8 次声明 touches') >= 0)
  assert.equal(mixed[0].text.indexOf('dist/bundle.js'), -1, '生成物不进提示文案')
  // 内置默认三条在板级声明叠加后仍生效：lib/client.js / test / README.md / test/ 子树照旧过滤
  var ts3 = []
  for (var k = 0; k < 10; k++) ts3.push(mkTask({ id: 'w' + k, status: 'resolved', touches: ['lib/client.js', 'test/core.test.mjs', 'README.md', 'src/real.js'] }))
  var builtin = computeHealthHints(ts3, ['dist/**'])
  assert.equal(builtin.length, 1, '内置三条过滤后只剩真实热点')
  assert.ok(builtin[0].text.indexOf('src/real.js') >= 0)
  // 无声明（第二参缺省）与既有单测口径逐字一致：health.test.mjs 全量回归由套件保证
  assert.equal(computeHealthHints(ts).length, 2, '第二参缺省 = 未声明（旧调用面零改动）')
})

test('artifacts④：驳回聚类跨生态——『改了 proto 没重新生成 _pb2.py』命中 artifact-stale（旧正则不命中，前后对照）+ 原词全保留 + advice 通用化', () => {
  const rule = REJECTION_CLUSTER_RULES.find(function (r) { return r.id === 'artifact-stale' })
  const protoText = '验收驳回 · 改了 proto 没重新生成 _pb2.py，接口对不上'
  // 前后对照（本卡核心价值证明）：旧 npm 方言正则对该文本零命中——聚类对 Python 工程原是失效的
  const OLD_ARTIFACT_RE = /重组装|重新组装|产物未|build-client|组装产物|未重建|未重新构建/
  assert.equal(OLD_ARTIFACT_RE.test(protoText), false, '对照：旧正则（npm 方言）对 proto 文本不命中')
  assert.ok(rule.re.test(protoText), '新词族命中 proto 场景（没重新生成/pb2）')
  // 跨生态词族逐词抽测
  for (const t of [
    '验收驳回 · 改了 proto 未重新生成 _pb2.py',
    '验收驳回 · 忘了重新生成 generated 代码',
    '验收驳回 · codegen 没重跑，产物未更新',
    '验收驳回 · 改了源码没重新 uv build，生成物未重建',
    '验收驳回 · 需要重新生成产物后再上报',
  ]) assert.ok(rule.re.test(t), '跨生态样本命中: ' + t)
  // 原词全保留（除 build-client 字面退役）：存量样本与原词族逐词回归
  for (const t of ['产物未重组装（lib/client.js 还是旧的）', '重新组装忘了跑', '组装产物没更新', '未重建就上报', '未重新构建']) assert.ok(rule.re.test(t), '原词保留: ' + t)
  assert.ok(!/build-client/.test(rule.re.source), 'npm 方言字面 build-client 已退役')
  // advice 指向板级声明（通用工程命令口径，不再绑 npm）
  assert.ok(rule.advice.indexOf('boardConfig.artifacts') >= 0, 'advice 指向板级声明')
  assert.ok(rule.advice.indexOf('按工程命令重新生成') >= 0)
  assert.equal(rule.advice.indexOf('npm run build-client'), -1, 'advice 不再绑 npm 命令')
  // 端到端：clusterRejections 把 proto 文本归入 artifact-stale 桶（不再落 other 兜底）
  const cr = clusterRejections([protoText])
  assert.equal(cr.total, 1)
  assert.equal(cr.top[0].id, 'artifact-stale')
  assert.equal(cr.otherCount, 0)
  assert.match(cr.top[0].suggestion, /产物未重组装/)
  assert.match(cr.top[0].suggestion, /boardConfig\.artifacts/)
})

test('artifacts⑤：计划闸口生成物提示——计划含声明产物 → warning 出现且与 outside 判定正交（合规也提示/越界照算/无声明零提示）', async () => {
  // 场景 A：产物在本卡 touches 内（全合规）→ planGate 视图不变，仅返回体多一行生成物提示
  const tA = mkTask({ id: 'ta', status: 'in-progress', claimedBy: 'w1', touches: ['dist/**', 'src/a.mjs'] })
  const boardA = mkBoard([tA]); boardA.artifacts = ['dist/**']
  const gA = await mkRpcHandlers(boardA).__tools['board_report'].execute({ taskId: 'ta', kind: 'progress', question: '计划改动：\n- dist/bundle.js\n- src/a.mjs' })
  assert.equal(gA.ok, true)
  assert.deepEqual(gA.planGate, { files: 2, outside: [] }, 'planGate section 形态不变（不新增 section）')
  assert.match(gA.warning, /计划改动含生成物 dist\/bundle\.js（板上已声明为 artifacts）——应改其源文件后按工程命令重新生成，不要手改产物/, '全合规分支同样给生成物提示（工序错误与边界无关）')
  var gateA = (tA.messages || []).filter(function (m) { return m.kind === 'plan-gate' })
  assert.equal(gateA.length, 1)
  assert.match(gateA[0].text, /计划闸口已过/, '卡 messages 只有过闸行——生成物提示不记卡、不通知主窗口')
  assert.equal('planGateNotify' in gA, false, '无越界无撞锁不通知主窗口')
  // 场景 B：产物不在 touches 内（越界）→ 越界照算 + 生成物提示追加一行（正交：提示不豁免越界）
  const tB = mkTask({ id: 'tb', status: 'in-progress', claimedBy: 'w1', touches: ['src/a.mjs'] })
  const boardB = mkBoard([tB]); boardB.artifacts = ['dist/**']
  const gB = await mkRpcHandlers(boardB).__tools['board_report'].execute({ taskId: 'tb', kind: 'progress', question: '计划改动：\n- dist/bundle.js\n- src/a.mjs' })
  assert.deepEqual(gB.planGate.outside, ['dist/bundle.js'], '生成物不在 touches 仍算越界（判定正交，提示不豁免）')
  assert.match(gB.warning, /计划改动越界：dist\/bundle\.js 不在本卡 touches 内/)
  assert.match(gB.warning, /计划改动含生成物 dist\/bundle\.js（板上已声明为 artifacts）/, '兼有：越界 + 生成物两行 warning 并存')
  assert.equal(gB.warning.split('\n').length, 2, '两行各说各的')
  // 场景 C：无声明（缺字段）→ 零提示，返回体行为与旧版逐字一致
  const tC = mkTask({ id: 'tc', status: 'in-progress', claimedBy: 'w1', touches: ['src/a.mjs'] })
  const gC = await mkRpcHandlers(mkBoard([tC]) /* 无 artifacts 字段 */).__tools['board_report'].execute({ taskId: 'tc', kind: 'progress', question: '计划改动：\n- dist/bundle.js\n- src/a.mjs' })
  assert.deepEqual(gC.planGate.outside, ['dist/bundle.js'])
  assert.ok(!/生成物/.test(gC.warning), '无声明零生成物提示')
  assert.equal(gC.warning.split('\n').length, 1, 'warning 行数与旧版一致（单行越界）')
  // 空数组声明（显式清除）同样零提示
  const boardC2 = mkBoard([mkTask({ id: 'tc2', status: 'in-progress', claimedBy: 'w1', touches: ['src/a.mjs'] })]); boardC2.artifacts = []
  const gC2 = await mkRpcHandlers(boardC2).__tools['board_report'].execute({ taskId: 'tc2', kind: 'progress', question: '计划改动：\n- dist/bundle.js' })
  assert.ok(!/生成物/.test(gC2.warning), '空数组声明（清除）零提示')
})

// 计划闸口·相对路径诊断提示（task-mw5ejg4r，反馈 n-mw506xo40hma 辅修）：全量越界（每个计划文件都
// 越界）且有效边界含目录通配（'/**' 结尾）→ 返回体 warning 追加一段诊断——Worker 清单若是相对该
// 目录的短路径（如 tests/x.py），会因前缀不匹配全量误报。只提示、不阻断、不放行（锁严格性不容
// 错配误放，outside 判定语义逐字不动）；命中条件严格（全量越界 + 有 glob）才出现——部分越界或
// 无 glob 的正常场景零附加文案（integration 场景 s 的「越界无锁=原文案逐字不变」即无 glob 后者）。
test('planGate 相对路径诊断：全量越界+touches 含 /** glob → warning 追加提示；部分越界/无 glob 不追加；圈号清单（修复主案）全链路过闸', async () => {
  // ① 全量越界 + 有 glob → 诊断提示出现（只进返回体 warning，不进卡 messages、不通知主窗口）
  const tA = mkTask({ id: 'ta', status: 'in-progress', claimedBy: 'w1', touches: ['原型/规则管理/app/backend/**'] })
  const gA = await mkRpcHandlers(mkBoard([tA])).__tools['board_report'].execute({ taskId: 'ta', kind: 'progress', question: '计划改动：tests/test_x.py' })
  assert.equal(gA.ok, true)
  assert.deepEqual(gA.planGate.outside, ['tests/test_x.py'], '1/1 全量越界（outside 判定不动）')
  assert.match(gA.warning, /计划改动越界：tests\/test_x\.py 不在本卡 touches 内/)
  assert.match(gA.warning, /另注意：本卡 touches 含目录通配（原型\/规则管理\/app\/backend\/\*\*），若你的清单是相对该目录的短路径（如 tests\/x\.py），请补全为仓库根相对路径重报/, '全量越界+有 glob → 诊断提示')
  var gateA = (tA.messages || []).filter(function (m) { return m.kind === 'plan-gate' })
  assert.equal(gateA.length, 1, '卡 messages 只记既有越界警示行（诊断不重复记卡）')
  assert.ok(!/另注意/.test(gateA[0].text), '诊断提示只进返回体 warning，不进卡 messages')
  // ② 部分越界（2 个文件 1 个越界）→ 无诊断提示（命中条件严格：全量越界才提示）
  const tB = mkTask({ id: 'tb', status: 'in-progress', claimedBy: 'w1', touches: ['原型/规则管理/app/backend/**'] })
  const gB = await mkRpcHandlers(mkBoard([tB])).__tools['board_report'].execute({ taskId: 'tb', kind: 'progress', question: '计划改动：原型/规则管理/app/backend/app/core/rule_engine.py\ntests/test_y.py' })
  assert.deepEqual(gB.planGate.outside, ['tests/test_y.py'], '2 个文件 1 个越界 = 部分越界')
  assert.equal(gB.warning.indexOf('另注意'), -1, '部分越界不出现诊断提示')
  // ③ 无 glob 的全量越界 → 无诊断提示
  const tC = mkTask({ id: 'tc', status: 'in-progress', claimedBy: 'w1', touches: ['lib/core.mjs'] })
  const gC = await mkRpcHandlers(mkBoard([tC])).__tools['board_report'].execute({ taskId: 'tc', kind: 'progress', question: '计划改动：docs/x.md' })
  assert.deepEqual(gC.planGate.outside, ['docs/x.md'], '全量越界但 touches 无目录通配')
  assert.equal(gC.warning.indexOf('另注意'), -1, '无 glob 不出现诊断提示')
  // ④ 实际病例全链路复刻（修复主案行为级断言）：圈号清单 + 全路径 → 剥离后全合规零 warning
  //（修复前 9 文件全量误报的形态；此处取病例头部 4 条做形态代表）
  const tD = mkTask({ id: 'td', status: 'in-progress', claimedBy: 'w1', touches: ['原型/规则管理/app/backend/**'] })
  const gD = await mkRpcHandlers(mkBoard([tD])).__tools['board_report'].execute({ taskId: 'td', kind: 'progress', question: '计划改动：①原型/规则管理/app/backend/app/core/rule_engine.py、②原型/规则管理/app/backend/app/core/proxy.py、③原型/规则管理/app/backend/app/core/field_class_sync.py、④原型/规则管理/app/backend/tests/conftest.py' })
  assert.equal('warning' in gD, false, '圈号全路径清单 → 剥离后全合规不带 warning')
  assert.deepEqual(gD.planGate, { files: 4, outside: [] })
  // ⑤ 辅修与主案组合（病例第二层）：圈号 + 相对目录短路径 → 剥圈号后仍全量越界（outside 语义不
  //放宽）→ 诊断提示引导补全为仓库根相对路径重报
  const tE = mkTask({ id: 'te', status: 'in-progress', claimedBy: 'w1', touches: ['原型/规则管理/app/backend/**'] })
  const gE = await mkRpcHandlers(mkBoard([tE])).__tools['board_report'].execute({ taskId: 'te', kind: 'progress', question: '计划改动：①app/core/rule_engine.py、②tests/conftest.py' })
  assert.deepEqual(gE.planGate.outside, ['app/core/rule_engine.py', 'tests/conftest.py'], '短路径仍按原语义全量越界（不误放）')
  assert.match(gE.warning, /另注意：本卡 touches 含目录通配（原型\/规则管理\/app\/backend\/\*\*），若你的清单是相对该目录的短路径/, '全量越界+有 glob → 诊断提示引导重报')
})

test('artifacts⑦：GUI 不下发不展示——client 侧零接线（本卡不碰 client，产物与模块源均无 artifacts 消费点）', () => {
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.equal(built.indexOf('artifacts'), -1, 'client.js 组装产物无 artifacts 消费')
  const kern = readFileSync(new URL('../lib/client/kernel.js', import.meta.url), 'utf8')
  assert.equal(kern.indexOf('artifacts'), -1, 'kernel state 无 artifacts 字段')
  const dash = readFileSync(new URL('../lib/client/dashboard.js', import.meta.url), 'utf8')
  assert.equal(dash.indexOf('artifacts'), -1, '设置区/仪表盘无 artifacts 下发口')
})

// ===== 工作模式切换乐观 UI（task-mw0e51zd）=====
// 用户 2026-11-03 反馈：清单模式/自动派发/Team 托管三档点击切换「好几秒才显示成功」。
// 客户端病根：WorkModeSwitch.pick 悲观更新——rpc('set-work-mode').then(fetchTasks) 整条链回来才翻转。
// 现口径：点击瞬间本地翻转 state.workMode + notify 立即渲染（受控组件 props.mode 来自 state.workMode，
// 订阅链 setWorkModeState 当场回灌，按钮组高亮立即切换），RPC 后台落盘；成功后照常 fetchTasks
// （3s 轮询 + tasksHash 对账天然收敛），失败回弹闭包捕获的前值 prev。服务端语义本卡零改动。
// 三层断言：①模块源结构（顺序：乐观翻转 → RPC → 失败回弹）②产物重组装同款标记 ③受控组件契约不变。
test('工作模式乐观 UI（task-mw0e51zd）：pick 先翻转 state.workMode+notify 再发 RPC，失败回弹闭包前值', () => {
  const dash = readFileSync(new URL('../lib/client/dashboard.js', import.meta.url), 'utf8')
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  // ① 模块源：整段 pick 提取后逐要素核对（防跨函数误命中——本文件另有两个同名 pick(v)）
  const hit = dash.match(/function pick\(m\) \{[\s\S]*?\n      \}/)
  assert.ok(hit, 'WorkModeSwitch 应保留 pick(m) 入口')
  const pick = hit[0]
  assert.match(pick, /var prev = cur/, '回弹前值必须在发 RPC 前捕获（prev = 当前 props.mode 前值）')
  assert.match(pick, /state\.workMode = m; notify\(\)/, '点击瞬间乐观翻转 + notify 立即渲染')
  assert.match(pick, /rpc\('set-work-mode', \{ mode: m \}\)/, 'RPC 单入口不变（set-work-mode）')
  assert.match(pick, /\.then\(fetchTasks\)/, '成功后照常 fetchTasks 对账')
  assert.match(pick, /\.catch\(function \(\) \{ state\.workMode = prev; notify\(\) \}\)/, '失败回弹前值 + notify 复位')
  const iOpt = pick.indexOf('state.workMode = m; notify()')
  const iRpc = pick.indexOf("rpc('set-work-mode'")
  const iRoll = pick.indexOf('state.workMode = prev; notify()')
  assert.ok(iOpt >= 0 && iRpc > iOpt && iRoll > iRpc, '三段顺序必须是：乐观翻转 → RPC → 失败回弹')
  assert.equal(pick.indexOf('then(function'), -1, '不得退回「RPC 回来才在 then 里改 state」的悲观写法')
  // 受控组件契约不变：模式仍来自 props.mode（乐观写 state 后经订阅链回灌），三档/选中态口径不动
  assert.match(dash, /var cur = props\.mode \|\| 'auto'/)
  assert.match(dash, /\{ k: 'list', name: '清单模式'[\s\S]{0,200}\{ k: 'auto', name: '自动派发'[\s\S]{0,200}\{ k: 'team', name: 'Team 托管'/)
  assert.match(dash, /var on = cur === o\.k/)
  // ② 产物重组装：lib/client.js 为拼装生成物（build-client 拼 kernel/board-list/task-detail/dashboard），源改必须重建
  for (const s of [
    'var prev = cur',
    'state.workMode = m; notify()',
    "rpc('set-work-mode', { mode: m }).then(fetchTasks).catch(function () { state.workMode = prev; notify() })"
  ]) assert.ok(built.indexOf(s) >= 0, 'client.js 缺标记：' + s + '（需 npm run build-client 重组装）')
  // ③ 服务端不动：set-work-mode 仍是同一 RPC 单入口（本卡不碰 store.mjs 写路径）
  const rpcSrc = readFileSync(new URL('../lib/rpc.mjs', import.meta.url), 'utf8')
  assert.ok(rpcSrc.indexOf("handle('set-work-mode'") >= 0, '服务端 set-work-mode RPC 保留')
  assert.equal(pick.indexOf('set-board-mode'), -1, 'UI 不得回退老入口 set-board-mode')
})

// ===== 详情「← 返回看板」键盘可达（反馈 n-mw0zzxhd3cl7 · 卡 task-mw147ony）：div+onClick → 原生 button =====
// 病根（巡检实测）：头部「← 返回看板」是 div+onClick——tagName=DIV / role=null / tabIndex=-1 / 仅 cursor:pointer，
// 即 Tab 不可聚焦、Enter/Space 不激活、读屏不识别为控件；同面板其它控件全是原生 button（仅靠 Esc 兜底属可访问性缺口）。
// 修法：原生 button（天然 Tab 可聚焦 + Enter/Space 激活 + 读屏报按钮，与旁边 ✕ 同款），视觉零变化——复位移除原生
// 按钮皮肤（border:none / 透明底 / fontFamily+lineHeight inherit），仍 11px / brand 色 / cursor:pointer；onClick 不变。
// 顺带巡检本文件其余 div+onClick 导航元素：子任务行（整行=进子卡详情的导航入口）同款 button 化（border/padding 复位）。
test('详情「← 返回看板」原生 button 化：键盘可聚焦激活 + 读屏识别（源码 + 产物双锁，含 div+onClick 导航巡检）', () => {
  const src = readFileSync(new URL('../lib/client/task-detail.js', import.meta.url), 'utf8')
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  // ① 病根退役：旧「div + 返回看板」逐字形态不得残留（精确串，避免正则跨行误判）
  assert.equal(src.indexOf("React.createElement('div', { onClick: function () { state.detailId = null; notify() }"), -1,
    '「← 返回看板」仍是 div+onClick（键盘不可聚焦/不可激活、读屏不识别）')
  // ② 新形：原生 button 承载，onClick 行为与文案逐字不变（Tab 可聚焦 + Enter/Space 激活 + 读屏报「按钮」）
  assert.ok(src.indexOf("React.createElement('button', { onClick: function () { state.detailId = null; notify() }, title: '返回看板列表（Esc 快捷键同样可关闭详情）'") >= 0,
    '「← 返回看板」未改成原生 button（或 title 缺）')
  assert.ok(src.indexOf("}, '← 返回看板')") >= 0, '「← 返回看板」文案被改动')
  // ②b 视觉不变：原生按钮皮肤复位（去掉 UA 的 border/背景/字体族/行高），11px + brand 色 + pointer 保持
  assert.ok(src.indexOf("fontFamily: 'inherit', fontSize: 11, lineHeight: 'inherit', color: C.brand, cursor: 'pointer', border: 'none', background: 'transparent', padding: 0") >= 0,
    '返回看板按钮缺原生皮肤复位（视觉会漂移：UA 边框/底色/13px 字体）')
  // ③ 同文件 div+onClick 导航巡检：子任务行（key: x.id + jump(x.id) 整行导航）也原生 button 化，灰化口径不变
  assert.equal(src.indexOf("return React.createElement('div', { key: x.id, onClick: function () { jump(x.id) }"), -1,
    'FamilySection 子任务行仍是 div+onClick（整行即导航入口，键盘不可达）')
  const kidBtn = src.match(/return React\.createElement\('button', \{ key: x\.id, onClick: function \(\) \{ jump\(x\.id\) \}[^\n]*\n/)
  assert.ok(kidBtn, 'FamilySection 子任务行未原生 button 化')
  assert.match(kidBtn[0], /opacity: arch \? 0\.55 : 1/, '子任务行归档灰化口径不得变')
  assert.match(kidBtn[0], /border: 'none', background: 'transparent', padding: 0/, '子任务行 button 需复位边框/底色/内边距（视觉同 div）')
  assert.match(kidBtn[0], /textAlign: 'left'/, '子任务行 button 需左对齐（否则文字居中，视觉漂移）')
  // ③b 全文件复盘：div+onClick 计数归零（其余 onClick 导航是 span 文本链——L61/L93/L424 依赖 inline 截断/灰化布局，
  // 不在本卡「div+onClick」边界内，留作后续 a11y 卡；此断言防新增 div+onClick 悄悄回潮）
  // 判据：逐个定位 createElement('div', {…}) 的 props 对象（花括号配对切片），看 props 内是否挂 onClick；
  // 不用行内正则——同行的 div 容器后面可能跟 map 出来的 span+onClick（L424 等），会假阳。
  function divsWithClick(s) {
    const out = []
    const tag = "createElement('div', {"
    let i = s.indexOf(tag)
    while (i >= 0) {
      let d = 0
      let j = i + tag.length - 1 // 指向 props 对象的 '{'
      for (; j < s.length; j++) {
        if (s[j] === '{') d++
        else if (s[j] === '}') { d--; if (d === 0) break }
      }
      const props = s.slice(i, j + 1)
      if (props.indexOf('onClick:') >= 0) out.push(props.slice(0, 80))
      i = s.indexOf(tag, j + 1)
    }
    return out
  }
  assert.deepEqual(divsWithClick(src), [], 'task-detail.js 仍有 div+onClick（导航类应全部原生 button 化）')
  // ④ Esc 替代路径不动（本卡只动鼠标控件语义，不碰快捷键接线）
  const kernel = readFileSync(new URL('../lib/client/kernel.js', import.meta.url), 'utf8')
  assert.ok(kernel.indexOf("if (e.key !== 'Escape') return") >= 0, 'kernel.js 的 Esc 关闭详情路径不得被删')
  // ⑤ 产物重拼：lib/client.js 由 build-client 拼装（pretest 已跑）；缺标记=忘了重建
  assert.ok(built.indexOf("title: '返回看板列表（Esc 快捷键同样可关闭详情）'") >= 0, 'client.js 缺返回看板 button 标记（需 npm run build-client）')
  assert.ok(built.indexOf("fontFamily: 'inherit', fontSize: 11, lineHeight: 'inherit', color: C.brand") >= 0,
    'client.js 缺返回看板皮肤复位标记（需 npm run build-client）')
  assert.equal(built.indexOf("React.createElement('div', { onClick: function () { state.detailId = null; notify() }"), -1,
    'client.js 仍残留 div+onClick 旧形（需 npm run build-client 重组装）')
})

// ===== apply 防重入护栏（task-mw368ovj，反馈 n-mw368x5g46ok）：HMR 重执行幂等（源码 + 产物 + 执行级三锁）=====
// 病根：pretest 每次构建都重写 lib/client.js → 宿主 client HMR receiver 重新执行 apply；旧 ctx 从未 dispose
// → 旧注册项（2 处 slots.inject + 7 处 ctx.effect：keydown/style/3s 轮询/12s 心跳/去抖定时器/Resize+Mutation
// Observer）永不回收——每跑一次测试就多挂一套 UI + 一组轮询（用户 2026-11-05 实测叠 5+ 份、请求量翻倍）。
// 修法（幂等 apply）：window 级 __DSH_TASK_BOARD_DISPOSERS__ 登记全部注册句柄，重入先反注册旧句柄再注册新版。
// 不选一次性守卫兜底的理由（宿主能力实证）：dsh-cordis-client-runner slots 服务签名
// 「inject(key, callback): () => void / register(...): () => void」+ cordis Fiber.effect 返回可显式调用的
// dispose wrapper（epoch 幂等）→ 宿主具备真反注册能力，走幂等清理注册（保留 HMR 热更新语义，新版即刻替换旧版）。
// 断言⑤（既有断言全绿）= npm test 全量跑绿本身；①-④ 源码/产物级；⑥ 执行级（vm 沙箱双跑「求值+apply」）。
test('apply 防重入①：护栏在位——window 级 disposers 键 + 遍历反注册旧句柄 + 数组复位（kernel.js 源码断言）', () => {
  const kernel = readFileSync(new URL('../lib/client/kernel.js', import.meta.url), 'utf8')
  assert.ok(kernel.indexOf("var DISPOSERS_KEY = '__DSH_TASK_BOARD_DISPOSERS__'") >= 0, '缺 window 级 disposers 键常量')
  assert.ok(kernel.indexOf('if (Array.isArray(__tskbPrev))') >= 0, '缺旧句柄数组判定')
  assert.ok(kernel.indexOf('for (var __tskbIdx = 0; __tskbIdx < __tskbPrev.length; __tskbIdx++)') >= 0, '缺遍历反注册循环')
  assert.ok(kernel.indexOf("if (typeof __tskbPrev[__tskbIdx] === 'function') __tskbPrev[__tskbIdx]()") >= 0, '缺逐句柄反注册调用')
  assert.ok(kernel.indexOf('__tskbPrev[__tskbIdx]() } catch (_) {}') >= 0, '单句柄异常须 try/catch 吞掉（旧句柄炸不阻断新版挂载）')
  assert.ok(kernel.indexOf('window[DISPOSERS_KEY] = __tskbDisposeList') >= 0, '缺登记数组复位（换上本轮新数组）')
  assert.ok(kernel.indexOf("function __tskbTrack(d) { if (typeof d === 'function') __tskbDisposeList.push(d)") >= 0, '缺 __tskbTrack 登记（函数形态直收）')
  // 位置闸门：护栏必须落在「取到 slots 之后、任何注册之前」——keydown 是 apply 顶层第一个注册动作
  const slotsAt = kernel.indexOf("var slots = ctx.get('slots')")
  const guardAt = kernel.indexOf('window[DISPOSERS_KEY] = __tskbDisposeList')
  const firstRegAt = kernel.indexOf("document.addEventListener('keydown'")
  assert.ok(slotsAt >= 0 && guardAt > slotsAt, '护栏必须在取到 slots 之后')
  assert.ok(firstRegAt > guardAt, '护栏必须在任何注册（keydown 监听）之前')
})

test('apply 防重入②：两处 slots.inject 返回句柄经 __tskbTrack 登记（旧面板/按钮可被反注册回收）', () => {
  const kernel = readFileSync(new URL('../lib/client/kernel.js', import.meta.url), 'utf8')
  assert.ok(kernel.indexOf("__tskbTrack(slots.inject('conversation.session.header.actions'") >= 0, 'header.actions 注入未登记')
  assert.ok(kernel.indexOf("__tskbTrack(slots.inject('shell.overlay'") >= 0, 'shell.overlay 注入未登记')
  // 登记形态兜底：{dispose}/{off} 对象形态也被收（宿主未来形态变化的缓冲）
  assert.ok(kernel.indexOf("typeof d.dispose === 'function') __tskbDisposeList.push(d.dispose)") >= 0, '__tskbTrack 缺 {dispose} 对象形态')
  assert.ok(kernel.indexOf("typeof d.off === 'function') __tskbDisposeList.push(d.off)") >= 0, '__tskbTrack 缺 {off} 对象形态')
})

test('apply 防重入③：7 处 ctx.effect 全部换道登记版 regEffect——3s/12s 轮询、keydown、style、双 Observer 句柄同登记，apply 顶层无残留裸 ctx.effect', () => {
  const kernel = readFileSync(new URL('../lib/client/kernel.js', import.meta.url), 'utf8')
  assert.ok(kernel.indexOf('function regEffect(fn) { return __tskbTrack(ctx.effect(fn)) }') >= 0, '缺 regEffect 定义（ctx.effect 句柄送进登记）')
  // 换道彻底性：除 regEffect 定义内 1 处，kernel 源不再有其它裸 ctx.effect( 调用
  assert.equal((kernel.match(/ctx\.effect\(/g) || []).length, 1, 'kernel.js 只允许 regEffect 定义内出现 1 处 ctx.effect（其余 7 处必须换道）')
  assert.equal((kernel.match(/regEffect\(/g) || []).length, 8, 'regEffect 应为 1 处定义 + 7 处调用')
  // 轮询面（N 份 apply ≠ N 倍请求量）：3s fetchTasks / 12s fetchActivity 经 regEffect 登记
  assert.ok(kernel.indexOf('if (__timer) regEffect(function () { return __timer.interval(fetchTasks, 3000) })') >= 0, '3s 轮询 interval 未走登记版')
  assert.ok(kernel.indexOf('if (__timer) regEffect(function () { return __timer.interval(fetchActivity, 12000) })') >= 0, '12s 活动心跳 interval 未走登记版')
})

test('apply 防重入④：产物同款标记——client.js 含护栏键名/track/regEffect/两处 inject 包裹（需 npm run build-client 重组装）', () => {
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  for (const m of ['__DSH_TASK_BOARD_DISPOSERS__', 'DISPOSERS_KEY', '__tskbDisposeList', '__tskbTrack', 'regEffect', 'Array.isArray(__tskbPrev)', '__tskbPrev[__tskbIdx]()']) {
    assert.ok(built.indexOf(m) >= 0, 'client.js 缺标记：' + m + '（需 npm run build-client 重组装）')
  }
  assert.ok(built.indexOf("__tskbTrack(slots.inject('conversation.session.header.actions'") >= 0, '产物缺 header.actions 注入包裹')
  assert.ok(built.indexOf("__tskbTrack(slots.inject('shell.overlay'") >= 0, '产物缺 shell.overlay 注入包裹')
})

test('apply 防重入⑥（执行级）：vm 沙箱假宿主同窗双跑「模块求值+apply」——第二轮先反注册旧句柄，存活注册计数与首轮逐字相同（面板/轮询零累积）', () => {
  const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  // ----- 自包含假宿主（不依赖本文件其它 helper）：存活计数器 + 按宿主真实形态返回 () => void 句柄 -----
  const live = { injects: 0, intervals: 0, effects: 0, keydown: 0, styles: 0, observers: 0 }
  const disposed = { injects: 0, intervals: 0, effects: 0 }
  const sandbox = {
    window: {},
    localStorage: { getItem: () => null, setItem () {}, removeItem () {} },
    setTimeout: () => 0, clearTimeout () {},
    document: {
      addEventListener: (t) => { if (t === 'keydown') live.keydown++ },
      removeEventListener: (t) => { if (t === 'keydown') live.keydown-- },
      createElement: () => ({ remove () { live.styles-- } }),
      head: { appendChild () { live.styles++ } },
      querySelectorAll: () => [],
      body: {}
    },
    getComputedStyle: () => ({ gridTemplateColumns: '' }),
    MutationObserver: class { observe () { live.observers++ } disconnect () { live.observers-- } },
    ResizeObserver: class { observe () { live.observers++ } disconnect () { live.observers-- } }
  }
  // 假宿主 ctx：每轮新 ctx（HMR = 新插件实例新 ctx，旧 ctx 不 dispose——正是病根场景）
  const makeCtx = () => ({
    get (name) {
      if (name === 'slots') return { inject () { live.injects++; return () => { live.injects--; disposed.injects++ } } }
      if (name === 'timer') return { interval () { live.intervals++; return () => { live.intervals--; disposed.intervals++ } } }
      if (name === 'sessions' || name === 'uiWorkspace') return {}
      return undefined
    },
    effect (fn) { // cordis 语义：effect 体同步执行、返回清理；ctx.effect 返回可显式调用的 dispose wrapper
      live.effects++
      const cleanup = fn()
      let dead = false
      return () => { if (dead) return; dead = true; live.effects--; disposed.effects++; if (typeof cleanup === 'function') { try { cleanup() } catch (_) {} } }
    }
  })
  // 模块求值 = window.__ModuleLoader__.load(factory)（每轮求值产新模块实例；React 桩只在渲染回调里用到，apply 期不触）
  const evalClient = () => {
    let captured = null
    sandbox.window.__ModuleLoader__ = { load: (entry) => { captured = entry.factory(() => ({ createElement: () => null, useState: () => [null, () => {}], useEffect: () => {} })) } }
    vm.runInNewContext(built, sandbox, { filename: 'lib/client.js' })
    assert.ok(captured && typeof captured.apply === 'function', '模块求值应产出 { apply }')
    return captured
  }
  // ----- 第一轮：正常启动 -----
  evalClient().apply(makeCtx())
  const first = Object.assign({}, live)
  assert.deepEqual(first, { injects: 2, intervals: 2, effects: 7, keydown: 1, styles: 1, observers: 2 },
    '首轮注册面：2 注入 + 2 轮询 + 7 effect + 1 keydown + 1 style + 2 observer')
  // ----- 第二轮：pretest 重建产物 → HMR 重执行（同 window、新模块、新 ctx 再 apply）-----
  evalClient().apply(makeCtx())
  assert.equal(disposed.injects, 2, '旧 2 处 slots 注入被反注册（面板/按钮回收，靠 window 级句柄而非旧 ctx dispose）')
  assert.equal(disposed.effects, 7, '旧 7 处 ctx.effect 清理被显式触发（keydown/样式/去抖定时器/双 Observer 全回收）')
  assert.equal(disposed.intervals, 2, '旧 3s/12s 轮询 interval 已停（N 份 apply ≠ N 倍请求量）')
  assert.deepEqual(Object.assign({}, live), first, '第二轮 apply 后存活注册计数与首轮逐字相同（幂等：不叠加面板、不叠轮询）')
  assert.ok(Array.isArray(sandbox.window.__DSH_TASK_BOARD_DISPOSERS__) && sandbox.window.__DSH_TASK_BOARD_DISPOSERS__.length === 9,
    'window 级 disposers 登记本轮 9 句柄（2 inject + 7 effect）')
})
