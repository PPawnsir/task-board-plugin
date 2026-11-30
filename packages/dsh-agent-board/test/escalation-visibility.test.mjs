// dsh-agent-board — 已落定卡片活跃歧义提示隐藏单测（test/escalation-visibility.test.mjs，task-mx2nn678）
// 背景：反馈 n-mx2nmlyw8ehx「归档/已完成卡片的歧异不要展示出来」——resolved/archived/cancelled
// 落定卡不再把 escalation 当活跃待裁决展示：卡片红框/左边条红染/「待裁决」红线文案、状态条歧义计数、
// 新歧义自动弹详情、列排序浮顶、详情页自动展开与仲裁表单一律过滤；escalation 字段与系统记录/仲裁史的历史
// 原文保留不删；pending/in-progress/verifying/blocked/draft 提示与裁决入口不变；落定卡重开回
// pending 后提示恢复。client 无渲染 harness（react 不在包依赖，渲染由 dsh web 客户端运行时注入）
// ——与历卡同一纪律：纯函数走 new Function 提取直测（isEscalationVisible 与相邻的 boardStatusCounts
// 一并提取）+ 源码级接线断言（kernel/board-list/task-detail 模块源）+ client.js 产物标记。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const kernel = readFileSync(new URL('../lib/client/kernel.js', import.meta.url), 'utf8')
const blist = readFileSync(new URL('../lib/client/board-list.js', import.meta.url), 'utf8')
const detail = readFileSync(new URL('../lib/client/task-detail.js', import.meta.url), 'utf8')
const built = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

// 纯函数提取（apply 片段不可 import，历卡同款手法）：isEscalationVisible 紧邻 boardStatusCounts 声明，
// 提取窗到 BoardStatusBar 为止（两函数均无外部依赖，可独立求值）
const fnSrc = kernel.slice(kernel.indexOf('function isEscalationVisible'), kernel.indexOf('function BoardStatusBar'))
assert.ok(fnSrc.indexOf('function boardStatusCounts') >= 0, '提取窗须同时含 boardStatusCounts（相邻声明）')
const api = new Function(fnSrc + '\nreturn { isEscalationVisible: isEscalationVisible, boardStatusCounts: boardStatusCounts }')()

function mk(st) { return { id: 't-' + st, status: st, escalation: { question: '示例歧义', at: '2026-11-30T00:00:00Z', by: 'worker-1' } } }

// ===== ① 纯函数：三落定态隐藏，非落定态照常可见 =====
test('①纯函数：resolved/archived/cancelled 落定卡隐藏；pending/in-progress/verifying/blocked/draft 照常可见；无 escalation/null 防御', () => {
  for (const st of ['resolved', 'archived', 'cancelled']) {
    assert.equal(api.isEscalationVisible(mk(st)), false, st + ' 落定卡不得展示活跃歧义提示')
  }
  for (const st of ['pending', 'in-progress', 'verifying', 'blocked', 'draft']) {
    assert.equal(api.isEscalationVisible(mk(st)), true, st + ' 非落定卡的歧义提示须保持可见')
  }
  assert.equal(api.isEscalationVisible({ id: 'x', status: 'pending' }), false, '无 escalation 字段不算歧义卡')
  assert.equal(api.isEscalationVisible(null), false, 'null 任务防御性返回 false')
})

// ===== ② 重开恢复：同任务落定→pending 提示恢复（escalation 字段不删的语义补偿）=====
test('②重开恢复：同一任务对象 resolved 隐藏、改回 pending 后提示恢复（escalation 字段未删）', () => {
  var t = mk('resolved')
  assert.equal(api.isEscalationVisible(t), false, '落定态隐藏')
  t.status = 'pending'
  assert.equal(api.isEscalationVisible(t), true, '重开回 pending 后活跃歧义提示须恢复')
})

// ===== ③ boardStatusCounts 行为：落定卡不计歧义数（不误红），非落定照计 =====
test('③状态条计数：三落定卡 esc=0（不触发红态）；非落定四态照常计数且他计数不受影响', () => {
  var c1 = api.boardStatusCounts([mk('resolved'), mk('archived'), mk('cancelled')])
  assert.equal(c1.esc, 0, '落定卡的 escalation 不得计入状态条歧义数')
  var c2 = api.boardStatusCounts([mk('pending'), mk('in-progress'), mk('verifying'), mk('blocked')])
  assert.equal(c2.esc, 4, '非落定四态照常计数')
  assert.equal(c2.pend, 1, '待办计数不受影响')
  assert.equal(c2.run, 1, '在跑计数不受影响')
  assert.equal(c2.verify, 1, '验收计数不受影响')
  assert.equal(c2.block, 1, '阻塞计数不受影响')
  assert.equal(api.boardStatusCounts([]).esc, 0, '空板零歧义')
})

// ===== ④ kernel 接线：自动弹详情 + escalatedIds + 状态条计数 + 列排序走 isEscalationVisible，旧裸模式退役 =====
test('④kernel 接线：新歧义自动弹详情/escalatedIds 落账/状态条计数/列排序浮顶均走 isEscalationVisible，旧裸消费退役', () => {
  assert.match(kernel, /var newEsc = state\.tasks\.filter\(function \(t\) \{ return isEscalationVisible\(t\) && state\.escalatedIds\.indexOf\(t\.id\) < 0 \}\)/, '自动弹详情过滤缺 isEscalationVisible')
  assert.match(kernel, /state\.escalatedIds = state\.tasks\.filter\(function \(t\) \{ return isEscalationVisible\(t\) \}\)\.map\(function \(t\) \{ return t\.id \}\)/, 'escalatedIds 落账缺 isEscalationVisible')
  assert.match(kernel, /if \(isEscalationVisible\(t\)\) e\+\+/, '状态条计数缺 isEscalationVisible')
  assert.match(kernel, /var e = \(isEscalationVisible\(b\) \? 1 : 0\) - \(isEscalationVisible\(a\) \? 1 : 0\)/, '列排序浮顶缺 isEscalationVisible')
  assert.ok(kernel.indexOf('if (t.escalation) e++') < 0, '旧计数式 if (t.escalation) e++ 须已退役')
  assert.ok(kernel.indexOf('(b.escalation ? 1 : 0)') < 0, '旧排序式 (b.escalation ? 1 : 0) 须已退役')
  assert.ok(kernel.indexOf('return t.escalation && state.escalatedIds') < 0, '旧自动弹过滤式须已退役')
})

// ===== ⑤ board-list 接线：卡片红框/左边条/critGlow/「待裁决」文案让位 =====
test('⑤卡片视觉：边框红染/左边条红染/critGlow/「待裁决 — 点击查看疑问」文案均走 isEscalationVisible，旧裸判定退役', () => {
  assert.match(blist, /var critGlow = t\.priority === 'critical' && !isEscalationVisible\(t\)/, 'critGlow 让位缺 isEscalationVisible')
  assert.match(blist, /\(sel \? C\.brand : \(isEscalationVisible\(t\) \? C\.err : \(critGlow \? C\.err : C\.border\)\)\)/, '卡片边框红染缺 isEscalationVisible')
  assert.match(blist, /borderLeft: '3px solid ' \+ \(isEscalationVisible\(t\) \? C\.err : pc\)/, '卡片左边条红染缺 isEscalationVisible')
  // 驳回补点（task-mx2lwhhy 实例：resolved+escalation 在 resolved 列曾显示该红线文案）：文案三元也须走共享谓词
  assert.match(blist, /isEscalationVisible\(t\) \? React\.createElement\('div', \{ style: \{ fontSize: 10, color: C\.err, fontWeight: 600, marginBottom: 2, display: 'flex', alignItems: 'center', gap: 3 \} \}, ic\('alert-triangle', 10\), '待裁决 — 点击查看疑问'\)/, '卡片「待裁决 — 点击查看疑问」文案缺 isEscalationVisible（落定卡在 resolved 列仍会显示活跃歧义文案）')
  assert.ok(blist.indexOf('t.escalation ? C.err') < 0, '旧红染式 t.escalation ? C.err 须已退役')
  assert.ok(blist.indexOf("t.escalation ? React.createElement('div', { style: { fontSize: 10, color: C.err") < 0, '旧文案判定式（裸 t.escalation）须已退役')
})

// ===== ⑥ task-detail 接线：自动展开三处 + 仲裁表单门禁 =====
test('⑥详情接线：折叠初值/切卡重置/歧义出现展开 + 仲裁表单渲染均走 isEscalationVisible，旧裸门禁退役', () => {
  assert.match(detail, /adv: !!\(task && isEscalationVisible\(task\)\) \} \}\), folds = _y\[0\]/, '折叠初值缺 isEscalationVisible')
  assert.match(detail, /setFolds\(\{ ops: true, act: true, sys: false, arb: false, runs: false, adv: !!\(t && isEscalationVisible\(t\)\) \}\)/, '切卡重置缺 isEscalationVisible')
  assert.match(detail, /if \(task && isEscalationVisible\(task\)\) setFolds/, '歧义出现自动展开缺 isEscalationVisible')
  assert.match(detail, /isEscalationVisible\(task\) \? React\.createElement\('div', \{ id: 'tskb-escalation'/, '仲裁表单渲染门禁缺 isEscalationVisible')
  assert.ok(detail.indexOf('adv: !!(task && task.escalation)') < 0, '旧折叠初值式须已退役')
  assert.ok(detail.indexOf('adv: !!(t && t.escalation)') < 0, '旧切卡重置式须已退役')
  assert.ok(detail.indexOf('if (task && task.escalation) setFolds') < 0, '旧自动展开式须已退役')
  assert.ok(detail.indexOf("task.escalation ? React.createElement('div', { id: 'tskb-escalation'") < 0, '旧仲裁表单门禁式须已退役')
})

// ===== ⑦ 历史保留：escalation 字段与历史渲染不动（不删审计数据）=====
test('⑦历史保留：仲裁史 escalation 类型渲染与表单内原文读取原样保留（仅门禁过滤，不删数据）', () => {
  assert.match(detail, /escalation: \{ color: C\.err, label: 'Worker 上报', icon: 'alert-triangle' \}/, '仲裁史 escalation 类型渲染须保留')
  assert.match(detail, /task\.escalation\.question/, '表单内 escalation 原文字段读取须保留（门禁过滤不删字段）')
  assert.match(detail, /task\.escalation\.at/, '表单内 escalation 时间字段读取须保留')
})

// ===== ⑧ 产物重组装 =====
test('⑧产物：isEscalationVisible 关键标记出现在 lib/client.js（需 npm run build-client 重组装）', () => {
  for (const m of ['function isEscalationVisible', 'isEscalationVisible(t) ? C.err', "isEscalationVisible(task) ? React.createElement('div', { id: 'tskb-escalation'", 'if (isEscalationVisible(t)) e++', "isEscalationVisible(t) ? React.createElement('div', { style: { fontSize: 10, color: C.err, fontWeight: 600, marginBottom: 2, display: 'flex', alignItems: 'center', gap: 3 } }, ic('alert-triangle', 10), '待裁决 — 点击查看疑问'"]) {
    assert.ok(built.indexOf(m) >= 0, 'client.js 缺标记：' + m + '（需 npm run build-client 重组装）')
  }
  assert.ok(built.indexOf("t.escalation ? React.createElement('div', { style: { fontSize: 10, color: C.err") < 0, 'client.js 旧文案判定式（裸 t.escalation）须已随重组装退役')
})
