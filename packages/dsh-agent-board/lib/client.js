/* global window, document, fetch, getComputedStyle, MutationObserver, ResizeObserver */
// dsh-agent-board — Browser 侧 bundle（CJS 工厂，供 dsh web 客户端 ModuleLoader 注入）。
// ⚠️ GENERATED FILE — 请勿直接编辑。源码在 lib/client/*.js（按用户感知域分模块），
//    由 scripts/build-client.cjs 拼装生成（prepublishOnly / pretest 自动挂链）。
window.__ModuleLoader__.load({
  id: "dsh-agent-board",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    'use strict'
    const React = require('react')

function apply(ctx) {
// ============================================================================
// kernel —— 底座域：渲染原语（ic/icText/ActorLink）· RPC 封装（rpc + fetchTasks 轮询族）
//   · 共享状态（state/listeners/notify）· 图标（ICONS）· 共享任务工具（筛选/依赖/管线/耗时）
//   · 面板骨架入口（BoardStatusBar（方案F常驻状态条，合并后的唯一入口）/ ViewTab / TopPanel / slots.inject）
// 本文件是 apply(ctx) 函数体片段，不可独立运行；由 scripts/build-client.cjs 按序拼接生成 lib/client.js。
// ============================================================================

    // 硬依赖声明（见文件尾 module.exports）：新版 dsh（0.1.5-rc.2）启动顺序下，
    // 不声明 inject 时 apply 先于 slots/sessions/timer 服务注册执行，
    // ctx.get 返回 undefined → 静默退出 → 看板按钮消失。声明后 runner 等服务就绪再 apply。
    var slots = ctx.get('slots')
    if (slots === undefined) return
    var sessionsSvc = ctx.get('sessions')
    // 会话跳转走 uiWorkspace.openSession（0.1.7 起 sessions 服务已无 open 方法，
    // 旧调用 sessionsSvc.open 会抛 TypeError: sessionsSvc.open is not a function）
    var uiWorkspaceSvc = ctx.get('uiWorkspace')

    // ===== apply 防重入护栏（task-mw368ovj，反馈 n-mw368x5g46ok）=====
    // 病根：pretest 每次构建都重写 lib/client.js → 宿主 client HMR receiver 侦测变化重新执行 apply；
    // 旧 ctx 从未被 dispose → 它名下的注册项（slots 面板/按钮、keydown、样式、3s/12s 轮询、
    // Resize/MutationObserver）永不回收——每跑一次测试就多挂一套 UI + 一组轮询（用户实测叠 5+ 份）。
    // 修法（幂等 apply）：window 级登记本次 apply 全部注册项的反注册句柄，重入先反注册旧句柄再注册新版，
    // 任何时刻至多一份看板，HMR 热更新语义保留。句柄形态实证（dsh-cordis-client-runner slots 服务签名
    // 「inject(key, callback): () => void」+ cordis Fiber.effect 返回可显式调用的 dispose wrapper）：
    // slots.inject 与 ctx.effect 均返回 () => void；__tskbTrack 另收 {dispose}/{off} 对象形态（缓冲，非当前路径）。
    var DISPOSERS_KEY = '__DSH_TASK_BOARD_DISPOSERS__'
    var __tskbDisposeList = []
    if (typeof window !== 'undefined') {
      var __tskbPrev = window[DISPOSERS_KEY]
      if (Array.isArray(__tskbPrev)) { for (var __tskbIdx = 0; __tskbIdx < __tskbPrev.length; __tskbIdx++) { try { if (typeof __tskbPrev[__tskbIdx] === 'function') __tskbPrev[__tskbIdx]() } catch (_) {} } }
      window[DISPOSERS_KEY] = __tskbDisposeList
    }
    function __tskbTrack(d) { if (typeof d === 'function') __tskbDisposeList.push(d); else if (d && typeof d === 'object' && typeof d.dispose === 'function') __tskbDisposeList.push(d.dispose); else if (d && typeof d === 'object' && typeof d.off === 'function') __tskbDisposeList.push(d.off); return d }
    // ctx.effect 的登记版：返回句柄同进 disposers（重入时旧 effect 清理可被显式触发，不依赖旧 ctx dispose）
    function regEffect(fn) { return __tskbTrack(ctx.effect(fn)) }
    var C = { bg: 'var(--dsw-alias-bg-base)', card: 'var(--dsw-alias-bg-layer-1)', nested: 'var(--dsw-alias-bg-layer-2)', border: 'var(--dsw-alias-border-l1)', border2: 'var(--dsw-alias-border-l2)', brand: 'var(--dsw-alias-brand-primary)', text: 'var(--dsw-alias-label-primary)', text2: 'var(--dsw-alias-label-secondary)', err: 'var(--dsw-alias-state-error-primary)', ok: 'var(--dsw-alias-state-success-primary)', warn: 'var(--dsw-alias-state-warn-primary)', fsBody: 13, fsSub: 12, fsAux: 11 }
    // 字号阶梯（UX redesign 阶段1，task-mwndiu77）：正文 13 / 次要 12 / 辅助 11——组件引用 C.fs* token，
    // 不再写死 10-11px（参照 prototype/ux-redesign.html 的 --fs-body/--fs-sub/--fs-aux）；
    // 8px 图表微标签与既有锁死字号（onboarding 横幅等）不在此轮替换范围。
    var C_INV = 'var(--dsw-alias-label-primary-inverted)' // 品牌底/彩色底上的反色文字（深浅模式自动反转）
    var prioColor = { critical: C.err, high: C.warn, medium: C.brand, low: C.text2 }
    var prioLabel = { critical: '紧急', high: '高', medium: '中', low: '低' }
    var statusLabels = { draft: '草稿', pending: '待办', 'in-progress': '进行中', verifying: '验证中', resolved: '已完成', blocked: '阻塞', cancelled: '已取消', archived: '已归档' }
    var statusColors = { draft: C.text2, pending: C.text2, 'in-progress': C.brand, verifying: C.warn, resolved: C.ok, blocked: C.err, archived: C.text2 }
    // 工作模式三档（v75 收敛）：内部仍存 boardMode/teamMode 两个 flag，UI 只呈现一维三档
    var workModeNames = { list: '清单模式', auto: '自动派发', team: 'Team 托管' }

    // ===== 图标收口（docs/icon-style-guide.md：Lucide 线性 SVG，currentColor 跟随主题）=====
    // ICONS 存 [tag, attrs] 数组，用 createElement 逐个渲染（避免 dangerouslySetInnerHTML 受限）
    var ICONS = {
      'clipboard-list': [
        ['rect', { x: 8, y: 2, width: 8, height: 4, rx: 1 }],
        ['path', { d: 'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2' }],
        ['path', { d: 'M12 11h4' }],
        ['path', { d: 'M12 16h4' }],
        ['path', { d: 'M8 11h.01' }],
        ['path', { d: 'M8 16h.01' }]
      ],
      'bar-chart-3': [
        ['path', { d: 'M3 3v18h18' }],
        ['path', { d: 'M18 17V9' }],
        ['path', { d: 'M13 17V5' }],
        ['path', { d: 'M8 17v-3' }]
      ],
      'alert-triangle': [
        ['path', { d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3' }],
        ['path', { d: 'M12 9v4' }],
        ['path', { d: 'M12 17h.01' }]
      ],
      'zap': [
        ['polygon', { points: '13 2 3 14 12 14 11 22 21 10 12 10 13 2' }]
      ],
      // 方案 F 状态条「验收」段图标（task-mwndjbb8）：Lucide search，口径同 icon-style-guide（线性/currentColor）
      'search': [
        ['circle', { cx: 11, cy: 11, r: 8 }],
        ['path', { d: 'm21 21-4.3-4.3' }]
      ],
      'check': [
        ['path', { d: 'M20 6 9 17l-5-5' }]
      ],
      'check-circle': [
        ['circle', { cx: 12, cy: 12, r: 10 }],
        ['path', { d: 'm9 12 2 2 4-4' }]
      ],
      'x-circle': [
        ['circle', { cx: 12, cy: 12, r: 10 }],
        ['path', { d: 'm15 9-6 6' }],
        ['path', { d: 'm9 9 6 6' }]
      ],
      'x': [
        ['path', { d: 'M18 6 6 18' }],
        ['path', { d: 'm6 6 12 12' }]
      ],
      'refresh-cw': [
        ['path', { d: 'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8' }],
        ['path', { d: 'M21 3v5h-5' }],
        ['path', { d: 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16' }],
        ['path', { d: 'M8 16H3v5' }]
      ],
      'save': [
        ['path', { d: 'M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z' }],
        ['path', { d: 'M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7' }],
        ['path', { d: 'M7 3v4a1 1 0 0 0 1 1h7' }]
      ],
      'archive': [
        ['rect', { width: 20, height: 5, x: 2, y: 3, rx: 1 }],
        ['path', { d: 'M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8' }],
        ['path', { d: 'M10 12h4' }]
      ],
      // 删除入口图标（草稿/待办/阻塞卡片 hover 小按钮、详情页按钮、批量删除共用）
      'trash-2': [
        ['path', { d: 'M3 6h18' }],
        ['path', { d: 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6' }],
        ['path', { d: 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2' }],
        ['path', { d: 'M10 11v6' }],
        ['path', { d: 'M14 11v6' }]
      ],
      'package': [
        ['path', { d: 'M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z' }],
        ['path', { d: 'M12 22V12' }],
        ['path', { d: 'm3.3 7 7.703 4.734a2 2 0 0 0 1.994 0L20.7 7' }],
        ['path', { d: 'm7.5 4.27 9 5.15' }]
      ],
      'clipboard-check': [
        ['rect', { width: 8, height: 4, x: 8, y: 2, rx: 1, ry: 1 }],
        ['path', { d: 'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2' }],
        ['path', { d: 'm9 14 2 2 4-4' }]
      ],
      'clipboard-x': [
        ['rect', { width: 8, height: 4, x: 8, y: 2, rx: 1, ry: 1 }],
        ['path', { d: 'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2' }],
        ['path', { d: 'm15 11-6 6' }],
        ['path', { d: 'm9 11 6 6' }]
      ],
      'scale': [
        ['path', { d: 'm16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z' }],
        ['path', { d: 'm2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z' }],
        ['path', { d: 'M7 21h10' }],
        ['path', { d: 'M12 3v18' }],
        ['path', { d: 'M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2' }]
      ],
      'users': [
        ['path', { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' }],
        ['circle', { cx: 9, cy: 7, r: 4 }],
        ['path', { d: 'M22 21v-2a4 4 0 0 0-3-3.87' }],
        ['path', { d: 'M16 3.13a4 4 0 0 1 0 7.75' }]
      ],
      'bot': [
        ['path', { d: 'M12 8V4H8' }],
        ['rect', { width: 16, height: 12, x: 4, y: 8, rx: 2 }],
        ['path', { d: 'M2 14h2' }],
        ['path', { d: 'M20 14h2' }],
        ['path', { d: 'M15 13v2' }],
        ['path', { d: 'M9 13v2' }]
      ],
      'user': [
        ['path', { d: 'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2' }],
        ['circle', { cx: 12, cy: 7, r: 4 }]
      ],
      'calendar-days': [
        ['rect', { x: 3, y: 4, width: 18, height: 18, rx: 2 }],
        ['path', { d: 'M16 2v4M8 2v4M3 10h18' }],
        ['path', { d: 'M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01M16 18h.01' }]
      ],
      'chevron-up': [
        ['path', { d: 'm18 15-6-6-6 6' }]
      ],
      'layout-grid': [
        ['rect', { x: 3, y: 3, width: 7, height: 7, rx: 1 }],
        ['rect', { x: 14, y: 3, width: 7, height: 7, rx: 1 }],
        ['rect', { x: 3, y: 14, width: 7, height: 7, rx: 1 }],
        ['rect', { x: 14, y: 14, width: 7, height: 7, rx: 1 }]
      ],
      'activity': [
        ['path', { d: 'M22 12h-4l-3 9L9 3l-3 9H2' }]
      ],
      'file-down': [
        ['path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z' }],
        ['path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }],
        ['path', { d: 'M12 18v-6M9 15l3 3 3-3' }]
      ],
      'chevron-down': [
        ['path', { d: 'm6 9 6 6 6-6' }]
      ],
      'chevron-right': [
        ['path', { d: 'm9 18 6-6-6-6' }]
      ],
      'settings': [
        ['path', { d: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z' }],
        ['circle', { cx: 12, cy: 12, r: 3 }]
      ],
      // 模型路由弹层按钮图标（task-mvnyc8vo）：芯片语义（lucide cpu）
      'cpu': [
        ['rect', { x: 4, y: 4, width: 16, height: 16, rx: 2 }],
        ['rect', { x: 9, y: 9, width: 6, height: 6 }],
        ['path', { d: 'M15 2v2' }],
        ['path', { d: 'M15 20v2' }],
        ['path', { d: 'M2 15h2' }],
        ['path', { d: 'M2 9h2' }],
        ['path', { d: 'M20 15h2' }],
        ['path', { d: 'M20 9h2' }],
        ['path', { d: 'M9 2v2' }],
        ['path', { d: 'M9 20v2' }]
      ],
      'rocket': [
        ['path', { d: 'M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z' }],
        ['path', { d: 'm12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z' }],
        ['path', { d: 'M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0' }],
        ['path', { d: 'M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5' }]
      ],
      'flask-conical': [
        ['path', { d: 'M10 2v7.527a2 2 0 0 1-.211.896L4.72 20.55a1 1 0 0 0 .9 1.45h12.76a1 1 0 0 0 .9-1.45l-5.069-10.127A2 2 0 0 1 14 9.527V2' }],
        ['path', { d: 'M8.5 2h7' }],
        ['path', { d: 'M7 16h10' }]
      ],
      'file-text': [
        ['path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' }],
        ['path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }],
        ['path', { d: 'M16 13H8' }],
        ['path', { d: 'M16 17H8' }],
        ['path', { d: 'M10 9H8' }]
      ],
      'message-square': [
        ['path', { d: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z' }]
      ],
      'square-check-big': [
        ['path', { d: 'M21 10.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12.5' }],
        ['path', { d: 'm9 11 3 3L22 4' }]
      ],
      'square': [
        ['rect', { width: 18, height: 18, x: 3, y: 3, rx: 2 }]
      ],
      'stop-circle': [
        ['circle', { cx: 12, cy: 12, r: 10 }],
        ['rect', { width: 6, height: 6, x: 9, y: 9 }]
      ],
      // 取消入口图标（详情页「取消任务」按钮；语义=作废不派发，与删除 trash-2 区分）
      'ban': [
        ['circle', { cx: 12, cy: 12, r: 10 }],
        ['path', { d: 'm4.9 4.9 14.2 14.2' }]
      ],
      'plus': [
        ['path', { d: 'M5 12h14' }],
        ['path', { d: 'M12 5v14' }]
      ],
      'book-open': [
        ['path', { d: 'M12 7v14' }],
        ['path', { d: 'M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z' }]
      ]
    }

    // 图标+文字内联组合的快捷渲染
    function icText(name, size, text) { return React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 3 } }, ic(name, size), text) }
    function ic(name, size) {
      var def = ICONS[name]
      if (!def) return null
      return React.createElement('svg', {
        width: size || 14, height: size || 14, viewBox: '0 0 24 24',
        fill: 'none', stroke: 'currentColor', strokeWidth: 2,
        strokeLinecap: 'round', strokeLinejoin: 'round',
        style: { display: 'inline-block', verticalAlign: '-2px', flexShrink: 0 }
      }, def.map(function (p, i) { return React.createElement(p[0], Object.assign({ key: i }, p[1])) }))
    }

    var COLUMNS = ['draft', 'pending', 'in-progress', 'verifying', 'resolved', 'blocked']
    // 六列列头 title + 空列引导（巡检 n-muyg4fl8tm6r 六列无说明 / n-muygwnxpwcsq 空列零引导）：
    // 黑话→人话（title 悬浮补一句），空列给下一步动作指引（灰字）。
    var COLUMN_META = {
      draft: { title: '草稿：已保存未发布（补完依赖/上下文后统一发布）', empty: '暂无草稿——「+ 新建任务」勾选存为草稿后会出现在这里' },
      pending: { title: '待办：已发布待派发（等 Worker 领取，或等依赖/文件锁释放）', empty: '暂无待办——已发布待派发的任务会出现在这里' },
      'in-progress': { title: '进行中：Worker 子代理正在执行', empty: '暂无执行中——Worker 领取任务后会出现在这里' },
      verifying: { title: '验证中：Worker 已完成，独立 Verifier 复跑验收中', empty: '暂无卡片——Worker 提交验收后会出现在这里' },
      resolved: { title: '已完成：Verifier 验收通过', empty: '暂无已完成——验收通过后会出现在这里' },
      blocked: { title: '阻塞：卡住待处理（等依赖/等主窗口裁决）', empty: '暂无阻塞——任务卡住待裁决时会出现在这里' }
    }
    var reqEpoch = 0 // 会话切换纪元：切会话时自增，旧会话在途响应按纪元丢弃
    // ===== 界面缩放档位（task-mv58e01j，用户 2026-10-12「字体整体偏小」）=====
    // 面板内 ~317 处内联 fontSize px 写死（9/10/11 为主），逐处改不值 → 面板根容器 CSS zoom
    // 等比缩放统一接管（Chromium 支持，字体/图标/间距一并放大；zoom 只作用本面板子树，不碰宿主页面）。
    // 纯客户端偏好（不走 host set-board-config）：localStorage 键 dsh-agent-board-ui-zoom 持久化，缺省 1；
    // 脏值/档位外值/读取异常一律回退 1（白名单校验，不写回——下次选中档位时覆盖）。
    var UI_ZOOM_KEY = 'dsh-agent-board-ui-zoom'
    var UI_ZOOM_LEVELS = [0.9, 1, 1.1, 1.25, 1.5] // 90% / 100%（默认）/ 110% / 125% / 150%
    function readUiZoom() { try { var v = parseFloat(localStorage.getItem(UI_ZOOM_KEY)); return UI_ZOOM_LEVELS.indexOf(v) >= 0 ? v : 1 } catch (_) { return 1 } }
    // ===== 首用引导横幅 dismissal（反馈 n-muygxqc7045b 最低成本方案，task-mvmttnux）=====
    // 纯客户端偏好（同 uiZoom 模式，不走 host set-board-config）：localStorage 键 dsh-agent-board-onboard-dismissed，
    // '1'=用户已 ✕ 关闭、不再渲染；读取异常一律视为未关闭（横幅照常渲染，下次 ✕ 写入成功即持久）。
    var ONBOARD_DISMISS_KEY = 'dsh-agent-board-onboard-dismissed'
    function readOnboardDismissed() { try { return localStorage.getItem(ONBOARD_DISMISS_KEY) === '1' } catch (_) { return false } }
    var state = { sessionId: null, tasks: [], boardMode: 'auto', teamMode: false, workMode: 'auto', minWorkers: 1, maxWorkers: 3, minVerifiers: 0, maxVerifiers: 2, workerModel: '', verifierModel: '', laneModels: null, fallbackModels: null, softTimeoutMin: 30, hardTimeoutMin: 120, cleanupRetentionDays: 7, feedbackEnabled: true, notifyDispatch: true, notifyDone: true, epicSplit: true, verifyUserGuide: true, uiZoom: readUiZoom(), onboardDismissed: readOnboardDismissed(), lessonPushed: {}, isRoot: true, isRootEverTrue: false, isRootFalseN: 0, isRootStable: true, open: false, detailId: null, children: [], dragOver: null, dragTask: null, dispatchInfo: '', view: 'board', layoutLeft: 280, layoutRight: 0, poolStatus: null, escalatedIds: [], filterQ: '', filterPrio: [], filterTag: '', filterReview: false, selectMode: false, selected: {}, undoSnapshot: null, cardHover: '', archSort: 'time-desc', dateRange: { from: '', to: '' }, rfOpen: false, gboOpen: false, activity: {}, archived: [], archQ: '', globalBoards: [], createOpen: false, createFlash: '', mpRole: '', mpSize: '', usageSummary: null, childStats: {}, tasksErr: '', tasksHash: '' }

    // #16 快捷键：Esc 逐级关闭（详情→看板→面板）；输入框聚焦时不劫持
    try {
      var onKey = function (e) {
        if (e.key !== 'Escape') return
        var ae = document.activeElement
        if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) return
        if (!state.open) return
        if (state.createOpen) { state.createOpen = false; notify() }
        else if (state.detailId) { state.detailId = null; notify() }
        else if (state.selectMode) { state.selectMode = false; state.selected = {}; notify() }
        else { state.open = false; notify() }
        e.stopPropagation()
      }
      document.addEventListener('keydown', onKey, true)
      regEffect(function () { return function () { document.removeEventListener('keydown', onKey, true) } })
    } catch (_) {}

    // 注入 escalation 脉冲 + critical 辉光动画样式
    try { var stEl = document.createElement('style'); stEl.textContent = '@keyframes tskb-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.55;transform:scale(1.12)}}@keyframes tskb-crit{0%,100%{box-shadow:0 0 0 0 rgba(239,68,68,.5)}50%{box-shadow:0 0 12px 2px rgba(239,68,68,.22)}}'; document.head.appendChild(stEl); regEffect(function () { return function () { try { stEl.remove() } catch (_) {} } }) } catch (_) {}

    var listeners = []
    function notify() { listeners.forEach(function (fn) { try { fn(state) } catch (_) {} }) }
    function rpc(method, args) { var a = args || {}; a.sessionId = state.sessionId; return fetch('/dsh-agent-board', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: method, args: a }) }).then(function (r) { return r.json() }) }

    // ===== 读路径错误防线（反馈 n-mut9q600tnpx）=====
    // {error} 响应 / 网络 reject 一律保留旧数据（旧卡片继续显示）+ 面板头部下方非阻断错误条，
    // 下次成功自动消失；绝不把 {error} 当空板渲染。console.warn 30s 去抖——3s 轮询失败每次都打会刷屏。
    var readErrWarnAt = 0
    function reportReadErr(msg) {
      state.tasksErr = msg
      var now = Date.now()
      if (now - readErrWarnAt > 30000) { readErrWarnAt = now; try { console.warn('[task-board] ' + msg) } catch (_) {} }
      notify()
    }
    function clearReadErr() { state.tasksErr = '' } // 仅 fetchTasks 成功路径调用（3s 轮询兜底，任何错误条都能随之消失）
    function readErrText(e) { return String((e && e.message) || e || '网络异常') }

    // ===== isRoot 蝶变防抖（反馈 n-muuerxv9ijxs / task-muupr8ld）=====
    // 为什么防抖：host rpc.mjs L97 的 isRoot 是每次 get-tasks 现算的
    // （agents.roots() 是否含本会话 id）。生成开始/结束瞬间 agents 树重建，roots() 存在一个
    // 瞬态窗口返回不含本 sid → 单次 isRoot=false 就触发 L303 强收抽屉（state.open=false），
    // 用户表现为「看板在生成状态切换时突然消失，每次都要重新打开」；按钮/面板同病闪烁。
    // 防抖口径：已确认过 true 的会话（everTrue）需连续 IS_ROOT_FALSE_LIMIT 次 false
    // （host 3s 心跳 ≈ 9s）才把 isRootStable 翻成 false——覆盖瞬态窗口，真正降级仍会收敛。
    // 为什么子代理会话不防抖：everTrue=false 的会话（新打开的子代理）立即 isRootStable=false，
    // 保护语义不削弱——子代理会话本就不该出现看板入口/抽屉，即时收起没有代价。
    // 消费口径：强收（本函数）/状态条入口（BoardStatusBar）/面板（TopPanel）/活动心跳省流（fetchActivity）
    // 四处一律读 isRootStable，不读单次轮询的 state.isRoot 原始值。
    var IS_ROOT_FALSE_LIMIT = 3
    function applyIsRoot(rawIsRoot) {
      state.isRoot = rawIsRoot
      if (rawIsRoot) {
        state.isRootEverTrue = true // 曾确认 true：此后 false 需连续累计（会话生命周期内粘滞，切换会话时重置）
        state.isRootFalseN = 0
        state.isRootStable = true
      } else if (!state.isRootEverTrue) {
        state.isRootStable = false // 从未 true（新打开的子代理会话）：即时收起，不防抖
      } else {
        state.isRootFalseN++
        if (state.isRootFalseN >= IS_ROOT_FALSE_LIMIT) state.isRootStable = false // 连续 3 次 false：真降级（子代理树已重建不含本 sid），收敛
      }
    }

    // ===== 设置开关权威纠偏（反馈：勾选几秒才同步，task-muw5uudk）=====
    // 开关字段（学习反馈/派发回执/完成回执/史诗拆分/自测指南）在 get-tasks 里**无条件**照常赋值，但取值口径是
    // 「缺字段/脏值=开，只有显式 false 才关」，与 host core.cfg 同口径——单点定义，避免纠偏把脏值当真值。
    function cfgKnobOf(src, key) { return !(src && src[key] === false) }
    // 变更检测：与 notify 同类的轻量浅比较（只看这几个布尔开关；settings 无嵌套对象）。
    function cfgKnobsChanged(a, b) { return a.feedbackEnabled !== b.feedbackEnabled || a.notifyDispatch !== b.notifyDispatch || a.notifyDone !== b.notifyDone || a.epicSplit !== b.epicSplit || a.verifyUserGuide !== b.verifyUserGuide || JSON.stringify(a.laneModels || null) !== JSON.stringify(b.laneModels || null) || JSON.stringify(a.fallbackModels || null) !== JSON.stringify(b.fallbackModels || null) }

    function fetchTasks() {
      if (!state.sessionId) return
      var epoch = reqEpoch
      // ===== 统计范围随轮询带给 host（Token 区的模型分布/Top8/累计要按范围重算）=====
      // 为什么过滤在 host 做：run 级数据（runs[i].usage + runs[i].at）只在 host，客户端只拿聚合，
      // 想按范围裁只能重拉一次 host 聚合——所以范围变化时由 RangeFilter 的 setRange 触发本函数（见 dashboard.js）。
      // 空范围（两端皆空）不传 field：host 收到 undefined 即全量聚合，与老 host 的调用形态完全一致；
      // 绝不用空字符串占位（host 侧 `from`/`to` 空串虽也判为无范围，但少传一个字段就少一处口径分叉）。
      var rgSend = activeRange()
      var rpcArgs = (rgSend.from || rgSend.to) ? { range: rgSend } : {}
      // 条件请求瘦身（task-mv492for）：带上轮 tasksHash 作 ifHash，host 比对一致则返回 unchanged:true
      // 轻量响应（不含 tasks 全量，轮询载荷 1.34MB→KB 级）；首轮/会话切换后 state.tasksHash 为空不带
      // ifHash → 全量返回（与不带 ifHash 的老客户端同路径）。空范围时 rpcArgs 由 undefined 改 {} 是同义
      // 形态（rpc 助手 args||{} 归一；host 只读 range/sessionId/ifHash，多传空对象无害）。
      if (state.tasksHash) rpcArgs.ifHash = state.tasksHash
      // 范围守卫：范围已在本轮响应回来前被改掉 → 这份响应属于旧范围，丢弃 usageSummary 赋值
      // （否则旧范围的旧聚合会覆盖新范围的新聚合，用户看到「切了范围数字没变」直到下一次轮询）。
      // 注意 tasksHash 短路只管 tasks：usageSummary 照常赋值（现状已对，保持）。
      var rgKey = rgSend.from + '~' + rgSend.to
      rpc('get-tasks', rpcArgs).then(function (d) {
        if (epoch !== reqEpoch) return // 会话已切换，丢弃过期响应
        if (d && d.error) { reportReadErr('看板数据刷新失败：' + d.error); return } // error 分支：保留旧 tasks/设置，绝不当空板渲染
        clearReadErr()
        // 渲染节约（反馈 n-mut9rzs2mkhg）：host 附 tasksHash（任务关键字段的稳定 hash，口径见 host core.tasksHash）。
        // hash 相同 → 任务列表实质没变：跳过 state.tasks 赋值与 notify（3s 轮询大头是空转重渲染）。
        // 注意区分：tasksErr 清除、boardMode/usageSummary/healthHints/childStats 等轻量字段照常赋值
        // （hash 只管任务列表渲染；这些字段随下次任意 notify 生效，不为它们单独渲染）。
        // 老 host 不返回 tasksHash → 恒视为变化，行为与旧版完全一致。
        var newHash = (d && d.tasksHash) || ''
        // 条件请求瘦身（task-mv492for）：host 判 ifHash 一致时返回 unchanged:true（响应不含 tasks 全量）。
        // state.tasks 必须原样保留——unchanged 优先于 hash 比对：缺 tasks 的响应若误入变化分支，
        // `(d && d.tasks) || []` 会把列表清空。轻量字段不受影响，照常走下方既有赋值链。
        var unchanged = !!(d && d.unchanged)
        var tasksChanged = !unchanged && (!newHash || newHash !== state.tasksHash)
        // 设置开关的权威纠偏（task-muw5uudk）：开关不走 tasksHash，hash 不变分支里照常赋值也没有 notify
        // → 勾选框必须等下一次任意 notify 才翻面（安静板卡数秒）。这里在赋值前快照、赋值后比对，
        // 有变化就补一次 notify：乐观更新（PoolCfgPopover）已让点击瞬时翻面，本兜底是服务端权威值纠偏
        // （乐观值与服务端不一致时以服务端为准，失败回滚亦由此收敛）。
        // 快照 laneModels 存**原值**（非 JSON 串）：比较器 cfgKnobsChanged 已对双侧各做一次 stringify，
        // 快照侧若先 stringify 一次则类型不对称（串 vs 对象/null 恒不等 → null→null 也判变化），
        // 3s 轮询每轮补 notify、tasksHash 渲染节约当场作废（验收驳回回归，task-mvneq4mw）。
        var cfgKnobs = { feedbackEnabled: state.feedbackEnabled, notifyDispatch: state.notifyDispatch, notifyDone: state.notifyDone, epicSplit: state.epicSplit, verifyUserGuide: state.verifyUserGuide, laneModels: state.laneModels || null, fallbackModels: state.fallbackModels || null }
        if (tasksChanged) {
          state.tasksHash = newHash
          state.tasks = (d && d.tasks) || []
        }
        state.boardMode = (d && d.boardMode) || 'auto'
        state.teamMode = !!(d && d.teamMode)
        // 工作模式（三档）读取：优先用服务端派生字段 workMode，缺失时按同口径本地兜底派生
        // （兼容老 host：老版本 get-tasks 不返回 workMode）
        state.workMode = (d && d.workMode) || (state.teamMode ? 'team' : (state.boardMode === 'auto' ? 'auto' : 'list'))
        state.minWorkers = (d && d.minWorkers) || 1
        state.maxWorkers = (d && d.maxWorkers) || 3
        state.minVerifiers = (d && d.minVerifiers) || 0
        state.maxVerifiers = (d && d.maxVerifiers) || 2
        state.verifierModel = (d && d.verifierModel) || ''
        state.workerModel = (d && d.workerModel) || ''
        // 力度路由表（task-mvneq4mw GUI）：cfg 归一形态 {light/standard/heavy:{worker,verifier}} 透传进 state，
        // 池配置弹层「力度路由」小节 6 槽下拉读它；老 host 不返回 → null（弹层按全空槽渲染，与板级模型行同语义）
        state.laneModels = (d && d.laneModels) || null
        // 备用模型链（task-mvnyc8vo GUI 透传 / task-mvnqxlpn 数据面）：cfg 归一后的有序数组透传进 state，
        // 模型路由弹层「备用模型链」文本框读它；老 host 不返回 → null（按空链渲染）。写通道=既有
        // set-board-config key='fallbackModels'（host 逐项合法清单校验，非法整体拒写）。
        state.fallbackModels = (d && d.fallbackModels) || null
        state.softTimeoutMin = (d && d.softTimeoutMin) || 30
        state.hardTimeoutMin = (d && d.hardTimeoutMin) || 120
        state.poolStatus = (d && d.poolStatus) || null
        // token 消耗聚合（board 级，host 端现算）：范围守卫——响应回来时范围若已变，保留旧值不覆盖
        // （新范围的那次请求会带着新聚合回来；老 host 不返回该字段 → null，零渲染）
        // ===== usageSummary 变化检测 + React 订阅（task-muwq9u04 → task-mv10lvud 根修）=====
        // 病根（task-mv10lvud 实测「点今天也没变化」）：范围切换时 setRange 先换 state.dateRange（新对象
        // → setDR 身份变化 → 第一帧渲染成功），随后 fetchTasks 响应把 state.usageSummary 换成新对象并 notify()，
        // 但 TopPanel 的 update() 里所有 setX 值都 Object.is 全等（tasks 引用不变、布尔不变）→ React 18 全量
        // bailout，零重渲染 → Token 区永远拿不到新聚合。notify ≠ React 重渲染，须有「新身份的订阅值」做载体。
        // 修法：TopPanel 补 usageSummary 专属 React state（setUsage(state.usageSummary)），host 每次响应都是
        // 新对象，身份变化天然触发渲染（订阅见 TopPanel 的 update()）。
        // 为什么本处用「上一次的 JSON 串」比对而不是对象引用：host 每次 get-tasks 都现算聚合、**必然返回新对象**
        // （引用比较恒真）→ 3s 轮询每轮都 notify，tasksHash 的渲染节约当场作废。JSON 串只在这份聚合
        // 真变了时才不等（KB 级体积、3s 一次，代价可忽略）；赋值前先快照，赋值后比对。
        var usageJsonPrev = JSON.stringify(state.usageSummary || null)
        var rgNow = activeRange()
        if (rgKey === (rgNow.from + '~' + rgNow.to)) state.usageSummary = (d && d.usageSummary) || null
        var usageDelta = !tasksChanged && JSON.stringify(state.usageSummary || null) !== usageJsonPrev
        // 架构健康提示（架构自省 L1）：与 tasks 同源透传，HealthHints 组件直接读 state.healthHints，
        // 不再自持 rpc('get-tasks')——消灭仪表盘打开期间的双轮询。老 host 无此字段 → 空数组零渲染
        state.healthHints = (d && Array.isArray(d.healthHints)) ? d.healthHints : []
        // 史诗父卡语义层：childStats 由 host 按 tasks 现算（{parentId:{total,resolved,active,activeTitle}}）。
        // 缺省兼容——老 host 不返回该字段时置空对象，卡片/详情层遇空一律不渲染相关元素
        state.childStats = (d && d.childStats) || {}
        // 学习飞轮 v1 能力检测：老 host 不返回该字段 → 视为开启（默认开）；只有显式 false 才关。
        state.feedbackEnabled = cfgKnobOf(d, 'feedbackEnabled')
        // 回执开关（设置区「通知」）：同口径——老 host 不返回 → 视为开，只有显式 false 才关
        state.notifyDispatch = cfgKnobOf(d, 'notifyDispatch')
        state.notifyDone = cfgKnobOf(d, 'notifyDone')
        // 史诗拆分总开关（设置区「功能」）：同上——老 host 不返回 = 开（引导照旧），只有显式 false 才关
        state.epicSplit = cfgKnobOf(d, 'epicSplit')
        // 自测指南开关（设置区「验收」）：同上——缺字段=开（详情块/报告清单段照常），只有显式 false 才关
        state.verifyUserGuide = cfgKnobOf(d, 'verifyUserGuide')
        // 清理保留天数（设置区「存储清理」，卡龄主闸）：数值键，host 已 cfg 归一（缺字段/脏值=7、钳 1-90），
        // 客户端读服务端权威值（与 softTimeoutMin/hardTimeoutMin 同款直接赋值，不做布尔口径纠偏）。
        state.cleanupRetentionDays = (d && d.cleanupRetentionDays) || 7
        // 开关有变 / Token 区聚合有变 → 补一次 notify（tasksChanged 分支已在上面 notify 过，
        // 这里只管 hash 不变时被跳过的那两次：开关乐观更新纠偏 + 统计范围切换后的新聚合）
        var cfgDelta = !tasksChanged && cfgKnobsChanged(cfgKnobs, state)
        if (cfgDelta || usageDelta) notify()
        applyIsRoot(!d || d.isRoot !== false) // 原始值只喂给防抖器，消费点一律读 isRootStable
        if (!state.isRootStable && state.open) { state.open = false; state.detailId = null } // 子代理会话（含连续 3 次 false 的真降级）：强制收起看板
        if (d && d.dispatchInfo && d.dispatchInfoAt && Date.now() - new Date(d.dispatchInfoAt).getTime() < 120000) { state.dispatchInfo = d.dispatchInfo } else { state.dispatchInfo = '' } // 瞬时通知 2min 内有效，过期强制清空（服务端写后不清曾致残留数天）
        // escalation 一等公民：出现新的待裁决任务 → 面板自动弹开直达该任务详情
        // （escalation.question 在 tasksHash 序列化口径内：新歧义必然改变 hash → 必然走变化分支，不会漏弹；
        //   已落定卡 resolved/archived/cancelled 的 escalation 不算新歧义（isEscalationVisible 过滤），
        //   落定后落账不弹详情；重开回 pending 再变活跃时 id 已被清出 escalatedIds → 恢复自动弹。）
        if (tasksChanged) {
          var newEsc = state.tasks.filter(function (t) { return isEscalationVisible(t) && state.escalatedIds.indexOf(t.id) < 0 })
          state.escalatedIds = state.tasks.filter(function (t) { return isEscalationVisible(t) }).map(function (t) { return t.id })
          if (newEsc.length > 0) { state.open = true; state.view = 'board'; state.detailId = newEsc[0].id }
          notify()
        }
      }).catch(function (e) { if (epoch !== reqEpoch) return; reportReadErr('看板数据刷新失败：' + readErrText(e)) }) // 网络 reject 同口径
    }

    // fetchChildren 同病同药：{error} 保留旧 children + 错误条；成功路径不清条（交给 fetchTasks 成功兜底清除，避免并发响应互相抢）
    function fetchChildren() { if (!state.sessionId) return; var epoch = reqEpoch; rpc('list-children').then(function (d) { if (epoch !== reqEpoch) return; if (d && d.error) { reportReadErr('子任务列表刷新失败：' + d.error); return } state.children = (d && d.children) || []; notify() }).catch(function (e) { if (epoch !== reqEpoch) return; reportReadErr('子任务列表刷新失败：' + readErrText(e)) }) }

    // 活动心跳：对进行中/验收中的任务轮询子代理最近动作（卡片与详情展示"现在跑到哪了"）
    function fetchActivity() {
      if (!state.sessionId || !state.isRootStable || !state.open) return // 面板关闭时不轮询活动（省同步 I/O）；isRootStable 口径见 isRoot 蝶变防抖
      var running = state.tasks.filter(function (t) { return t.status === 'in-progress' || t.status === 'verifying' })
      if (!running.length) { if (Object.keys(state.activity).length) { state.activity = {}; notify() } return }
      var pending = running.length
      running.forEach(function (t) {
        var epoch = reqEpoch
        rpc('agent-activity', { taskId: t.id }).then(function (r) {
          if (epoch !== reqEpoch) return // 会话已切换，丢弃过期响应
          pending--
          var act = (r && r.activity) || null
          if (state.activity[t.id] !== act) { state.activity[t.id] = act; notify() }
          else if (pending === 0) notify()
        }).catch(function () { pending-- })
      })
    }

    function fetchArchived() {
      if (!state.sessionId) return
      var epoch = reqEpoch
      rpc('get-tasks', { includeArchived: true }).then(function (d) {
        if (epoch !== reqEpoch) return
        state.archived = ((d && d.tasks) || []).filter(function (t) { return t.status === 'archived' })
        notify()
      }).catch(function () {})
    }

    var __timer = ctx.get('timer')
    // 轮询：get-tasks 已是纯读（v71），3s 开销低；面板关闭时也轮询以更新角标
    if (__timer) regEffect(function () { return __timer.interval(fetchTasks, 3000) })
    if (__timer) regEffect(function () { return __timer.interval(fetchActivity, 12000) })

    function readLayoutOffsets() {
      try {
        var frames = document.querySelectorAll('[data-sidebar-collapsed], [data-details-collapsed]')
        for (var i = 0; i < frames.length; i++) {
          var gtc = getComputedStyle(frames[i]).gridTemplateColumns
          if (gtc) { var parts = gtc.split(/\s+/); return { sidebar: parseInt(parts[0]) || 0, details: parts.length >= 3 ? (parseInt(parts[parts.length - 1]) || 0) : 0 } }
        }
        var all = document.querySelectorAll('[style*="grid-template-columns"]')
        for (var j = 0; j < all.length; j++) { var s = all[j].style.gridTemplateColumns; var m = s.match(/^(\d+)px/); var m2 = s.match(/(\d+)px$/); return { sidebar: m ? parseInt(m[1]) : 280, details: m2 ? parseInt(m2[1]) : 0 } }
      } catch (_) {}
      return { sidebar: 280, details: 0 }
    }

    function syncLayout() { var o = readLayoutOffsets(); if (o.sidebar !== state.layoutLeft || o.details !== state.layoutRight) { state.layoutLeft = o.sidebar; state.layoutRight = o.details; notify() } }
    // 去抖：切会话时 body 子树 style 大面积变动会触发回调风暴，300ms 合并一次
    var layoutTimer = null
    function syncLayoutDebounced() { if (layoutTimer) return; layoutTimer = setTimeout(function () { layoutTimer = null; syncLayout() }, 300) }
    regEffect(function () { return function () { if (layoutTimer) { clearTimeout(layoutTimer); layoutTimer = null } if (createFlashTimer) { clearTimeout(createFlashTimer); createFlashTimer = null } } })
    try { var ro = new ResizeObserver(function () { syncLayoutDebounced() }); ro.observe(document.body); regEffect(function () { return function () { ro.disconnect() } }) } catch (_) {}
    try { var mo = new MutationObserver(function () { syncLayoutDebounced() }); mo.observe(document.body, { attributes: true, attributeFilter: ['style'], subtree: true }); regEffect(function () { return function () { mo.disconnect() } }) } catch (_) {}
    syncLayout()

    // 创建任务后的轻提示（头部短暂显示"✅ 已存草稿/已创建任务"，2.5s 后自动清空；不引入 toast 体系）
    var createFlashTimer = null
    function flashCreated(msg) {
      state.createFlash = msg
      if (createFlashTimer) clearTimeout(createFlashTimer)
      createFlashTimer = setTimeout(function () { createFlashTimer = null; state.createFlash = ''; notify() }, 2500)
    }

    function ago(iso) { if (!iso) return ''; var ms = Date.now() - new Date(iso).getTime(); if (ms < 60000) return '刚刚'; if (ms < 3600000) return Math.floor(ms / 60000) + ' 分钟前'; if (ms < 86400000) return Math.floor(ms / 3600000) + ' 小时前'; return Math.floor(ms / 86400000) + ' 天前' }
    function fmtTime(iso) { if (!iso) return '-'; try { return new Date(iso).toLocaleString() } catch (_) { return iso } }
    function getTask(id) { return state.tasks.find(function (t) { return t.id === id }) }
    function shortId(sid) { return sid ? String(sid).slice(0, 14) : '' }
    function jumpTo(actorId) { if (uiWorkspaceSvc && actorId && actorId !== 'system' && actorId !== 'unknown' && actorId !== 'auto-dispatch') uiWorkspaceSvc.openSession(actorId) }

    function transition(taskId, from, to) {
      if (from === to) return
      var ok = function () { fetchTasks() }; var fail = function () { fetchTasks() }
      if (to === 'pending' && from === 'draft') rpc('update-task', { taskId: taskId, publish: true }).then(ok).catch(fail)
      else if (to === 'pending' && from === 'blocked') rpc('update-task', { taskId: taskId, resetToPending: true }).then(ok).catch(fail) // 阻塞任务拖回待办=重新投放
      else if (to === 'in-progress' && (from === 'pending' || from === 'blocked')) rpc('claim-task', { taskId: taskId }).then(ok).catch(fail)
      else if (to === 'verifying' && from === 'in-progress') { var res = window.prompt('提交验证 — 解决说明（必填）：'); if (res) rpc('resolve-task', { taskId: taskId, status: 'verifying', resolution: res }).then(ok).catch(fail) }
      else if (to === 'resolved' && from === 'verifying') rpc('verify-task', { taskId: taskId, verdict: 'approved' }).then(ok).catch(fail)
      else if (to === 'in-progress' && from === 'verifying') { var c = window.prompt('驳回原因（可选）：'); rpc('verify-task', { taskId: taskId, verdict: 'rejected', comment: c || '' }).then(ok).catch(fail) }
      else if (to === 'blocked' && from === 'in-progress') { var r = window.prompt('阻塞原因（可选）：') || ''; rpc('resolve-task', { taskId: taskId, status: 'blocked', resolution: r }).then(ok).catch(fail) }
      else if (to === 'archived' && from === 'resolved') rpc('archive-task', { taskId: taskId }).then(ok).catch(fail)
    }

    // ===== 删除通道（与 host delete-task / batch-op delete 门禁一一对应）=====
    // 可删状态：草稿/待办/阻塞（未产生执行痕迹）。in-progress/verifying 需先终止；resolved/cancelled 引导归档；
    // 有未归档子任务时 host 会拒删——客户端只做"按钮是否出现"的粗筛，真正的门禁以 host 返回的 error 为准。
    function canDelete(t) { return !!t && (t.status === 'draft' || t.status === 'pending' || t.status === 'blocked') }
    // 误删防呆：真删不可恢复，必须先过 window.confirm（详情页/卡片/批量三处入口共用同一句提示语）
    // 失败时把 host 的中文门禁原因原样回显（如"请先用 terminate-agent 终止"），不做二次翻译。
    function deleteTask(id, title, onMsg) {
      var t = getTask(id)
      var name = title || (t && t.title) || id
      if (!window.confirm('删除不可恢复，确认删除「' + name + '」？')) return Promise.resolve({ ok: false, cancelled: true })
      return rpc('delete-task', { taskId: id }).then(function (r) {
        if (r && r.ok === false) { if (onMsg) onMsg('⚠️ ' + (r.error || '删除失败')) }
        else if (onMsg) onMsg('🗑 已删除「' + name + '」')
        if (state.detailId === id) state.detailId = null // 详情页开着被删任务 → 关掉，避免下一帧渲染"任务不存在"
        fetchTasks()
        return r
      }).catch(function (e) { if (onMsg) onMsg('⚠️ ' + String(e)); return { ok: false, error: String(e) } })
    }

    // ===== 取消通道（与 host cancel-task / task_cancel 门禁一一对应）=====
    // 可取消状态：草稿/待办/阻塞（未进入执行）。in-progress/verifying 需先终止；resolved 引导归档。
    // 取消=显式放弃：置 cancelled + 留档可检索、可在归档 tab「恢复待办」；与删除不同，取消不丢数据。
    function canCancel(t) { return !!t && (t.status === 'draft' || t.status === 'pending' || t.status === 'blocked') }
    // confirm 预警（与 note「取消后不再派发，可在归档恢复」同口径）；失败时 host 门禁原因原样回显。
    function cancelTask(id, title, onMsg) {
      var t = getTask(id)
      var name = title || (t && t.title) || id
      if (!window.confirm('取消后不再派发，可在归档恢复。确认取消「' + name + '」？')) return Promise.resolve({ ok: false, cancelled: true })
      return rpc('cancel-task', { taskId: id }).then(function (r) {
        if (r && r.ok === false) { if (onMsg) onMsg('⚠️ ' + (r.error || '取消失败')) }
        else if (onMsg) onMsg('🚫 已取消「' + name + '」（可在归档 tab 恢复待办）')
        fetchTasks()
        return r
      }).catch(function (e) { if (onMsg) onMsg('⚠️ ' + String(e)); return { ok: false, error: String(e) } })
    }

    function onDragStart(e, task) { e.dataTransfer.setData('text/plain', JSON.stringify({ id: task.id, status: task.status })); e.dataTransfer.effectAllowed = 'move'; state.dragTask = task.id; notify() }
    function onDragEnd() { state.dragTask = null; state.dragOver = null; notify() }
    function onColDragOver(e, st) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (state.dragOver !== st) { state.dragOver = st; notify() } }
    function onColDragLeave(st) { if (state.dragOver === st) { state.dragOver = null; notify() } }
    function onColDrop(e, st) { e.preventDefault(); try { var data = JSON.parse(e.dataTransfer.getData('text/plain')); state.dragOver = null; state.dragTask = null; transition(data.id, data.status, st); notify() } catch (_) {} }

    // ===== 风险队列「待你过目」客户端单一事实源（异常驱动审视①）=====
    // 命中=host 现算的 reviewHint.score>0；待过目=命中 + 未阅（reviewedAt 空）+ 终态（resolved/archived）。
    // 徽章 / chip 过滤 / digest 计数三处同用这一个谓词，避免口径分叉。
    function reviewPending(t) { return !!(t && t.reviewHint && t.reviewHint.score > 0 && !t.reviewedAt && (t.status === 'resolved' || t.status === 'archived')) }
    // #13 筛选：文本（标题/描述/ID）+ 优先级多选 + 标签 + 待过目队列
    function passFilter(t) {
      var q = state.filterQ.trim().toLowerCase()
      if (q && (t.title + ' ' + (t.description || '') + ' ' + t.id).toLowerCase().indexOf(q) < 0) return false
      if (state.filterPrio.length > 0 && state.filterPrio.indexOf(t.priority || 'medium') < 0) return false
      if (state.filterTag && (t.tags || []).indexOf(state.filterTag) < 0) return false
      if (state.filterReview && !reviewPending(t)) return false
      return true
    }
    function allTags() { var s = {}; state.tasks.forEach(function (t) { (t.tags || []).forEach(function (g) { s[g] = 1 }) }); return Object.keys(s) }
    // #18 依赖未满足判断（依赖不存在视为阻塞——创建时已校验，防御性兜底）
    function depsBlocked(t) { if (!Array.isArray(t.dependsOn) || t.dependsOn.length === 0) return false; return t.dependsOn.some(function (id) { var d = getTask(id); return !d || (d.status !== 'resolved' && d.status !== 'archived') }) }
    // #19 管线档位元数据
    var pipeMeta = { full: { icon: 'flask-conical', label: '全流程：Worker 执行 + Verifier 独立验收', short: '全流程' }, work: { icon: 'file-text', label: '免验证：Worker 只做，不验收', short: '免验' }, direct: { icon: 'message-square', label: '主窗口直办：不派 Worker，由当前对话直接处理', short: '直办' } }
    // ===== 耗时口径三分离（task-mutdnitw）：排队 ≠ 执行 ≠ 验收，不再把排队算进耗时 =====
    // waitOf：⏳ 排队时长 = createdAt → claimedAt（未领取则统计到 now）——"等了多久"
    // execOf：⏱ 执行时长 = claimedAt → resolvedAt/archivedAt（未定则统计到 now）——"干了多久"
    //   无 claimedAt（手工/direct 卡没有领取动作）回退原口径 createdAt → resolvedAt/archivedAt/now
    // （验收时长 = resolvedAt → verifiedAt，仪表盘 verifyTimes 已有此口径，卡片不展示）
    function fmtDur(s, e) { var m = Math.max(0, Math.round((e - s) / 60000)); if (m < 1) return '<1m'; if (m < 60) return m + 'm'; var h = Math.floor(m / 60); return h + 'h' + (m % 60 ? (m % 60) + 'm' : '') }
    function waitOf(t) { try { var s = t.createdAt ? new Date(t.createdAt).getTime() : 0; if (!s) return ''; var e = t.claimedAt ? new Date(t.claimedAt).getTime() : Date.now(); return fmtDur(s, e) } catch (_) { return '' } }
    function execOf(t) { try { var sRaw = t.claimedAt || t.createdAt; var s = sRaw ? new Date(sRaw).getTime() : 0; if (!s) return ''; var eRaw = t.resolvedAt || t.archivedAt; var e = eRaw ? new Date(eRaw).getTime() : Date.now(); return fmtDur(s, e) } catch (_) { return '' } }
    // 卡片耗时徽章：draft/pending（还在排队）显「⏳ 等待」；执行后（含 blocked/归档）显「⏱ 执行」；tooltip 写清口径
    function cardDur(t) {
      var st = t.status
      if (st === 'draft' || st === 'pending') { var w = waitOf(t); return w ? { txt: '⏳ 等待 ' + w, tip: '⏳ 排队时长：创建 → 被领取（还没被领取则统计创建至今）——"等了多久"，不含执行' } : null }
      var x = execOf(t)
      return x ? { txt: '⏱ 执行 ' + x, tip: '⏱ 执行时长：被领取 → 完成/归档（进行中则统计领取至今）——"干了多久"，不含排队与验收' + (t.claimedAt ? '' : '；本卡无领取记录（手工/直办），按创建起算') } : null
    }
    function elapsedMin(iso) { var s = iso ? new Date(iso).getTime() : 0; if (!s) return 0; return Math.max(0, Math.round((Date.now() - s) / 60000)) }
    // 历史会话列表：优先用 host 留档的 t.runs（含全部重试）；老任务回退到 claimedBy/verifierRun
    function historyRuns(t) {
      var out = Array.isArray(t.runs) ? t.runs.slice() : []
      if (!out.length) {
        if (t.claimedBy && t.claimedBy !== 'auto-dispatch' && t.claimedBy !== 'system') out.push({ role: 'worker', id: t.claimedBy, at: t.claimedAt })
        if (t.verifierRun) out.push({ role: 'verifier', id: t.verifierRun, at: t.verifiedAt })
      }
      return out.filter(function (r) { return r && r.id })
    }
    function elapsedSince(iso) { var m = elapsedMin(iso); if (!m) return '<1m'; if (m < 60) return m + 'm'; var h = Math.floor(m / 60); return h + 'h' + (m % 60 ? (m % 60) + 'm' : '') }
    function pipeOf(t) { return pipeMeta[t.pipeline] || pipeMeta.full }

    function ActorLink(props) { var id = props.id; if (!id || id === 'system' || id === 'unknown' || id === 'auto-dispatch') return React.createElement('span', { style: { color: C.text2 } }, id || '-'); return React.createElement('span', { onClick: function (e) { e.stopPropagation(); jumpTo(id) }, style: { color: C.brand, cursor: 'pointer', textDecoration: 'underline' }, title: '跳转到 ' + id }, shortId(id)) }

    // ===== 歧义提示落定态过滤（反馈 n-mx2nmlyw8ehx，task-mx2nn678）=====
    // 已落定（resolved/archived/cancelled）的卡不再把 escalation 当「活跃待裁决」展示：卡片红框/
    // 左边条红染、状态条歧义计数（boardStatusCounts）、新歧义自动弹详情（fetchTasks）、列排序浮顶、
    // 详情页自动展开与仲裁表单（task-detail）一律先过这里；pending/in-progress/verifying/blocked/draft
    // 的提示与裁决入口不变。escalation 字段本身保留（系统记录/仲裁史的历史原文照常展示，不删审计数据）；
    // 落定卡重开回 pending 后提示即恢复（status 回非落定）。纯函数（只读 t）——四模块同作用域拼装
    // （build-client.cjs 声明提升），board-list/task-detail 直接复用，不重复实现。
    function isEscalationVisible(t) {
      if (!t || !t.escalation) return false
      var st = t.status
      return st !== 'resolved' && st !== 'archived' && st !== 'cancelled'
    }

    // ===== 方案 F：会话标题栏常驻看板状态条（BoardStatusBar，task-mwndjbb8）=====
    // 状态常驻：不点开看板就知道「有没有事、什么事」（原型 prototype/ux-redesign.html 方案 F）。
    //   ⚡ 在跑数 / 📋 待办数 / 🔍 验收数 / ⚠️ 歧义数（红）/ ⛔ 阻塞数（黄），仅显非零段。
    // 数据源复用 state.tasks（get-tasks 3s 轮询已有全量，零新增采集）；per-session 一对一不变
    // （state.tasks 随会话切换由状态条自身的 sessionId effect 重置——合并入口后该 effect 随按钮迁入本组件）。
    // 点状态条 = 展开/收起完整看板（task-mwnn0m74 合并入口：这就是「智能看板」的唯一入口，独立按钮已移除，
    // toggle 行为与原按钮逐字同效：state.open 取反 + notify）。
    // 有歧义变红、有阻塞变黄（歧义优先红——待裁决比阻塞更需要主窗口注意力，与按钮 esc 徽章同 C.err）；
    // 五计数全零（无活跃）时淡化为静态「📋 看板」入口，不占注意力（仍可点开）。
    // 歧义计数走 isEscalationVisible（task-mx2nn678）：resolved/archived/cancelled 落定卡的
    // escalation 历史字段不计入 esc、不触发红态（活跃待裁决才算数）。
    function boardStatusCounts(tasks) {
      var n = 0, p = 0, v = 0, e = 0, b = 0
      for (var i = 0; i < (tasks || []).length; i++) {
        var t = tasks[i] || {}
        if (t.status === 'in-progress') n++
        else if (t.status === 'pending') p++
        else if (t.status === 'verifying') v++
        else if (t.status === 'blocked') b++
        if (isEscalationVisible(t)) e++
      }
      return { run: n, pend: p, verify: v, esc: e, block: b }
    }
    function BoardStatusBar(props) {
      var _R = React; var useState = _R.useState, useEffect = _R.useEffect
      var _a = useState(boardStatusCounts(state.tasks)), cnt = _a[0], setCnt = _a[1]; var _b = useState(state.open), isOpen = _b[0], setIsOpen = _b[1]; var _c = useState(state.isRootStable), isRoot = _c[0], setIsRoot = _c[1]
      // 合并入口（task-mwnn0m74）：原「智能看板」独立按钮的会话切换重置 effect 原样迁入——状态条是唯一入口，
      // per-session 数据生命周期（tasks/children/activity/archived/detail + isRoot 防抖态）必须由它自己按
      // props.sessionId 重置，否则切会话后状态条会显示旧会话数据。
      useEffect(function () { if (props && props.sessionId) { var sid = String(props.sessionId); if (state.sessionId !== sid) { state.sessionId = sid; reqEpoch++; state.tasks = []; state.tasksHash = ''; state.children = []; state.activity = {}; state.archived = []; state.detailId = null; state.childStats = {}; state.tasksErr = ''; state.isRootEverTrue = false; state.isRootFalseN = 0; state.isRootStable = false; notify(); fetchTasks(); fetchChildren() } } }, [props && props.sessionId]) // 会话切换重置 isRoot 防抖态（everTrue/计数/stable 都按会话生命周期——旧会话的"曾确认 true"不得漂到新会话）；reset 后首轮 get-tasks 判定前按"未确认 root"保守隐藏，避免切进子代理会话时入口闪现
      useEffect(function () { function update() { setCnt(boardStatusCounts(state.tasks)); setIsOpen(state.open); setIsRoot(state.isRootStable) }; listeners.push(update); update(); return function () { var i = listeners.indexOf(update); if (i >= 0) listeners.splice(i, 1) } }, [])
      if (!isRoot) return null // 子代理会话不显示看板入口（读 isRootStable：合并入口后状态条即入口，瞬态 false 不收，见 isRoot 蝶变防抖）
      var active = cnt.run + cnt.pend + cnt.verify + cnt.esc + cnt.block > 0
      if (!active) { // 无活跃：淡化为静态「📋 看板」入口（不占注意力；点击与按钮同效 toggle）
        return React.createElement('button', { onClick: function () { state.open = !state.open; notify() }, title: '看板（当前无活跃任务）——点击展开', style: { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', border: '1px solid ' + C.border, borderRadius: 6, background: isOpen ? C.nested : 'transparent', color: C.text2, cursor: 'pointer', fontSize: C.fsSub, opacity: 0.7 } }, React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center' } }, ic('clipboard-list', 14)), React.createElement('span', null, '看板'))
      }
      var esc = cnt.esc, blk = cnt.block
      var alertColor = esc > 0 ? C.err : (blk > 0 ? C.warn : null) // 歧义红优先于阻塞黄（同色均不打扰：仅描边+淡底，不整条脉动）
      var segs = []
      if (cnt.run > 0) segs.push({ icon: 'zap', n: cnt.run, label: '在跑', color: C.text, tip: 'Worker 子代理正在执行' })
      if (cnt.pend > 0) segs.push({ icon: 'clipboard-list', n: cnt.pend, label: '待办', color: C.text2, tip: '已发布待派发' })
      if (cnt.verify > 0) segs.push({ icon: 'search', n: cnt.verify, label: '验收', color: C.text, tip: 'Verifier 独立验收中' })
      if (esc > 0) segs.push({ icon: 'alert-triangle', n: esc, label: '歧义', color: C.err, tip: '待主窗口裁决', bold: true })
      if (blk > 0) segs.push({ icon: 'ban', n: blk, label: '阻塞', color: C.warn, tip: '任务阻塞待处理', bold: true })
      var tip = '看板状态：' + segs.map(function (s) { return s.n + ' ' + s.label }).join(' / ') + '——点击展开完整看板'
      return React.createElement('button', { onClick: function () { state.open = !state.open; notify() }, title: tip, style: { display: 'inline-flex', alignItems: 'center', gap: 7, padding: '3px 10px', border: '1px solid ' + (alertColor || C.border), borderRadius: 6, background: isOpen ? C.nested : (alertColor ? 'color-mix(in srgb, ' + alertColor + ' 10%, transparent)' : 'transparent'), color: C.text, cursor: 'pointer', fontSize: C.fsSub } }, segs.map(function (s, i) {
        return React.createElement('span', { key: i, title: s.n + ' ' + s.label + '：' + s.tip, style: { display: 'inline-flex', alignItems: 'center', gap: 2, color: s.color, fontWeight: s.bold ? 700 : 500, whiteSpace: 'nowrap' } }, ic(s.icon, 11), React.createElement('b', null, String(s.n)), React.createElement('span', null, s.label))
      }))
    }

    function ViewTab() { var btnBase = { fontSize: C.fsSub, padding: '4px 12px', border: 'none', cursor: 'pointer', fontWeight: 500, borderRadius: 5, transition: 'all .15s' }; function goArch() { state.view = 'archive'; notify(); fetchArchived() } return React.createElement('div', { style: { display: 'inline-flex', borderRadius: 6, border: '1px solid ' + C.border, overflow: 'hidden', background: C.card } }, React.createElement('button', { onClick: function () { state.view = 'board'; notify() }, style: Object.assign({}, btnBase, state.view === 'board' ? { background: C.brand, color: C_INV } : { background: 'transparent', color: C.text2 }) }, React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } }, ic('clipboard-list', 12), '看板')), React.createElement('button', { onClick: function () { state.view = 'team'; notify() }, title: 'Worker / Verifier 执行池（一次性子代理，随任务结算销毁）', style: Object.assign({}, btnBase, state.view === 'team' ? { background: C.brand, color: C_INV } : { background: 'transparent', color: C.text2 }) }, icText('users', 12, '执行池')), React.createElement('button', { onClick: function () { state.view = 'dashboard'; notify() }, style: Object.assign({}, btnBase, state.view === 'dashboard' ? { background: C.brand, color: C_INV } : { background: 'transparent', color: C.text2 }) }, icText('bar-chart-3', 12, '仪表盘')), React.createElement('button', { onClick: goArch, title: '已归档任务（可检索、可恢复）', style: Object.assign({}, btnBase, state.view === 'archive' ? { background: C.brand, color: C_INV } : { background: 'transparent', color: C.text2 }) }, icText('archive', 12, '归档'))) }

    function TopPanel() {
      var _R = React; var useState = _R.useState, useEffect = _R.useEffect
      var _a = useState(state.open), open = _a[0], setOpen = _a[1]; var _b = useState(state.tasks), tasks = _b[0], setTasksState = _b[1]; var _c = useState(state.boardMode), mode = _c[0], setModeState = _c[1]; var _d = useState(state.detailId), detailId = _d[0], setDetailId = _d[1]; var _f = useState(state.dragOver), dragOver = _f[0], setDragOver = _f[1]; var _g = useState(state.dispatchInfo), dispatchInfo = _g[0], setDispatchInfo = _g[1]; var _j = useState(state.view), view = _j[0], setViewState = _j[1]; var _k = useState(state.layoutLeft), layL = _k[0], setLayL = _k[1]; var _l = useState(state.layoutRight), layR = _l[0], setLayR = _l[1]
      var _m = useState(state.minWorkers), minW = _m[0], setMinW = _m[1]; var _n = useState(state.maxWorkers), maxW = _n[0], setMaxW = _n[1]; var _o = useState(state.minVerifiers), minV = _o[0], setMinV = _o[1]; var _p = useState(state.maxVerifiers), maxV = _p[0], setMaxV = _p[1]; var _wm = useState(state.workerModel), workerModel = _wm[0], setWorkerModel = _wm[1]; var _vm = useState(state.verifierModel), verifierModel = _vm[0], setVerifierModel = _vm[1]
      var _q = useState(state.teamMode), teamMode = _q[0], setTeamMode = _q[1]; var _dr = useState(state.dateRange), setDR = _dr[1]
      var _wmo = useState(state.workMode), workMode = _wmo[0], setWorkModeState = _wmo[1]
      var _lms = useState(state.laneModels), laneMs = _lms[0], setLaneMs = _lms[1] // 力度路由表（模型路由弹层「力度路由」小节 6 槽下拉数据源）
      var _fbm = useState(state.fallbackModels), fbMs = _fbm[0], setFbMs = _fbm[1] // 备用模型链（模型路由弹层「备用模型链」文本框数据源）
      var _cro = useState(state.createOpen), createOpen = _cro[0], setCreateOpen = _cro[1]; var _crf = useState(state.createFlash), createFlash = _crf[0], setCreateFlash = _crf[1]
      var _te = useState(state.tasksErr), tasksErr = _te[0], setTasksErr = _te[1] // 读路径错误条（无错不渲染）
      var _sto = useState(state.softTimeoutMin), softT = _sto[0], setSoftT = _sto[1]; var _hto = useState(state.hardTimeoutMin), hardT = _hto[0], setHardT = _hto[1]
      var _fbo = useState(state.feedbackEnabled), fbEnabled = _fbo[0], setFbEnabled = _fbo[1]
      var _ndo = useState(state.notifyDispatch), ndOn = _ndo[0], setNdOn = _ndo[1]; var _nno = useState(state.notifyDone), nnOn = _nno[0], setNnOn = _nno[1]
      var _eso = useState(state.epicSplit), esOn = _eso[0], setEsOn = _eso[1] // 史诗拆分总开关勾选态（设置区「功能」）
      var _vug = useState(state.verifyUserGuide), vugOn = _vug[0], setVugOn = _vug[1] // 自测指南开关勾选态（设置区「验收」）
      var _crd = useState(state.cleanupRetentionDays), crd = _crd[0], setCrd = _crd[1] // 清理保留天数（设置区「存储清理」）
      var _uzm = useState(state.uiZoom), uiZoom = _uzm[0], setUiZoom = _uzm[1] // 界面缩放档位（设置区「界面」，zoom 挂面板根容器）
      var _obd = useState(state.onboardDismissed), obd = _obd[0], setObd = _obd[1] // 首用引导横幅关闭态（✕ 写 localStorage 持久化，仅 board 视图 content 内渲染）
      var _usg = useState(state.usageSummary), setUsage = _usg[1] // Token 区聚合订阅（task-mv10lvud 根修）：usageSummary 换新对象即触发渲染
      useEffect(function () { function update() { setOpen(state.open); setTasksState(state.tasks); setModeState(state.boardMode); setDetailId(state.detailId); setDragOver(state.dragOver); setDispatchInfo(state.dispatchInfo); setViewState(state.view); setLayL(state.layoutLeft); setLayR(state.layoutRight); setMinW(state.minWorkers); setMaxW(state.maxWorkers); setMinV(state.minVerifiers); setMaxV(state.maxVerifiers); setWorkerModel(state.workerModel); setVerifierModel(state.verifierModel); setLaneMs(state.laneModels); setFbMs(state.fallbackModels); setTeamMode(state.teamMode); setWorkModeState(state.workMode); setDR(state.dateRange); setSoftT(state.softTimeoutMin); setHardT(state.hardTimeoutMin); setFbEnabled(state.feedbackEnabled); setNdOn(state.notifyDispatch); setNnOn(state.notifyDone); setEsOn(state.epicSplit); setVugOn(state.verifyUserGuide); setCrd(state.cleanupRetentionDays); setUiZoom(state.uiZoom); setObd(state.onboardDismissed); setCreateOpen(state.createOpen); setCreateFlash(state.createFlash); setTasksErr(state.tasksErr); setUsage(state.usageSummary) }; listeners.push(update); update(); return function () { var i = listeners.indexOf(update); if (i >= 0) listeners.splice(i, 1) } }, [])
      if (!open) return null
      if (!state.isRootStable) return null // 子代理会话不渲染看板面板（读 isRootStable：瞬态 false 不闪，见 isRoot 蝶变防抖）
      var active = tasks.filter(function (t) { return t.status !== 'archived' }); var archived = tasks.filter(function (t) { return t.status === 'archived' })
      var hasFilter = state.filterQ.trim() || state.filterPrio.length > 0 || state.filterTag || state.filterReview
      if (hasFilter) { active = active.filter(passFilter); archived = archived.filter(passFilter) }
      var content
      if (view === 'dashboard') { content = React.createElement(Dashboard) }
      else if (view === 'archive') { content = detailId ? React.createElement(DetailView) : React.createElement(ArchiveView) }
      else if (view === 'team') { content = React.createElement(TeamView) }
      else if (detailId) { content = React.createElement(DetailView) }
      else {
        var prioRank = { critical: 4, high: 3, medium: 2, low: 1 }
        var cols = COLUMNS.map(function (st) { var colTasks = active.filter(function (t) { return t.status === st }); colTasks.sort(function (a, b) { var e = (isEscalationVisible(b) ? 1 : 0) - (isEscalationVisible(a) ? 1 : 0); if (e) return e; var sk = (b.stuckSince ? 1 : 0) - (a.stuckSince ? 1 : 0); if (sk) return sk; var db = (depsBlocked(a) ? 1 : 0) - (depsBlocked(b) ? 1 : 0); if (db) return db; var p = (prioRank[b.priority] || 2) - (prioRank[a.priority] || 2); if (p) return p; return (a.createdAt || '').localeCompare(b.createdAt || '') }); var isOver = dragOver === st; return React.createElement('div', { key: st, onDragOver: function (e) { onColDragOver(e, st) }, onDragLeave: function () { onColDragLeave(st) }, onDrop: function (e) { onColDrop(e, st) }, style: { flex: '1 1 0', minWidth: 150, borderRadius: 8, padding: 6, background: isOver ? C.nested : 'transparent', border: isOver ? '1px dashed ' + C.brand : '1px dashed transparent', transition: 'background .15s, border .15s' } }, React.createElement('div', { title: (COLUMN_META[st] || {}).title, style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 4, padding: '0 2px', cursor: 'help' } }, (statusLabels[st] || st) + ' (' + colTasks.length + ')'), colTasks.length === 0 ? React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, opacity: 0.7, padding: '2px 6px 8px', textAlign: 'center' } }, (COLUMN_META[st] || {}).empty) : colTasks.map(function (t) { return React.createElement(Card, { key: t.id, task: t }) })) })
        // 归档区：排序选择器（默认归档时间降序）+ 纵向滚动列表（不再横向拉条）
        var archSorted = archived.slice().sort(function (a, b) {
          if (state.archSort === 'title') return (a.title || '').localeCompare(b.title || '')
          var ta = a.archivedAt || a.resolvedAt || a.createdAt || '', tb = b.archivedAt || b.resolvedAt || b.createdAt || ''
          return state.archSort === 'time-asc' ? ta.localeCompare(tb) : tb.localeCompare(ta)
        })
        // 首用引导横幅（task-mvmttnux，反馈 n-muygxqc7045b 最低成本方案）：仅未 dismiss 时渲染（localStorage 持久化），
        // 「？」链 README + ✕ 关闭；独立于下方空态 CTA 行，不动空态统一决策（六列骨架照常）。
        content = React.createElement('div', null, React.createElement(FilterBar, null), hasFilter && active.length === 0 && archived.length === 0 ? React.createElement('div', { style: { textAlign: 'center', padding: 16, color: C.text2, fontSize: C.fsSub } }, '无匹配任务') : null, obd ? null : React.createElement('div', { style: { fontSize: 10, color: C.text2, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', background: C.nested, borderRadius: 6 } }, React.createElement('span', null, '看板 = 后台 Worker 执行、Verifier 独立验收；拆解官拆大任务，轻/标/重三档力度路由'), React.createElement('a', { href: 'https://github.com/PPawnsir/task-board-plugin#readme', target: '_blank', rel: 'noopener', title: '查看 README 使用文档', style: { color: C.brand, textDecoration: 'none', fontWeight: 600, flexShrink: 0 } }, '？'), React.createElement('button', { onClick: function () { try { localStorage.setItem(ONBOARD_DISMISS_KEY, '1') } catch (_) {} state.onboardDismissed = true; notify() }, title: '关闭引导（可在 ⚙️ 设置-界面重新开启）', style: { marginLeft: 'auto', border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 10, color: C.text2, padding: '0 2px', lineHeight: 1, flexShrink: 0 } }, '✕')), React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginBottom: 6 } }, state.selectMode ? '多选模式：点击卡片勾选，底部批量操作' : '提示：拖拽卡片到目标列即可流转状态'), tasks.length === 0 ? React.createElement('div', { style: { textAlign: 'center', padding: '16px 8px 12px', color: C.text2, fontSize: 12 } }, '点击右上角', React.createElement('span', { style: { color: C.brand, fontWeight: 600 } }, '「+ 新建任务」'), '创建第一张卡，或直接在对话里说：帮我建一张任务卡') : null, React.createElement('div', { style: { display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 4 } }, cols),  React.createElement(BatchBar, null))
      }
      // 面板根容器（顶层 div）：zoom 挂这里——等比缩放整个面板子树（字体/图标/间距），只影响本面板
      // 不影响宿主页面；uiZoom 为订阅值（设置弹层选档 → state.uiZoom + notify → 本组件重渲染即时生效）。
      // React 的 zoom 属无单位数值型 style（isUnitlessNumber 含 zoom），直接传数值不会拼 px。
      return React.createElement('div', { style: { position: 'fixed', top: 44, left: (layL + 8) + 'px', right: (layR + 8) + 'px', maxHeight: '60vh', zIndex: 900, zoom: uiZoom, background: C.bg, border: '1px solid ' + C.border, borderRadius: '0 0 10px 10px', boxShadow: '0 8px 24px rgba(0,0,0,0.12)', display: 'flex', flexDirection: 'column', overflow: 'hidden' } },
        React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 12px', borderBottom: '1px solid ' + C.border, flexShrink: 0, flexWrap: 'wrap', gap: 4 } },
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } }, React.createElement('span', { style: { fontWeight: 600, fontSize: 13, color: C.text, display: 'inline-flex', alignItems: 'center', gap: 5 } }, ic('clipboard-list', 15), '智能看板'), React.createElement(ViewTab, null), React.createElement(PoolStatus, null)),
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' } },
            React.createElement(PoolCfgPopover, { minW: minW, maxW: maxW, minV: minV, maxV: maxV, softT: softT, hardT: hardT, feedbackEnabled: fbEnabled, notifyDispatch: ndOn, notifyDone: nnOn, epicSplit: esOn, verifyUserGuide: vugOn, retentionDays: crd }),
            // 模型路由独立弹层（task-mvnyc8vo）：板级模型 + 力度路由六槽 + 备用链，从池配置弹层搬走
            React.createElement(ModelRoutePopover, { workerModel: workerModel, verifierModel: verifierModel, laneModels: laneMs, fbModels: fbMs }),
            dispatchInfo ? React.createElement('span', { style: { fontSize: C.fsAux, color: C.brand, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: dispatchInfo }, dispatchInfo) : null,
            React.createElement('button', { onClick: function () { state.createOpen = true; notify() }, title: '新建任务（可存为草稿）', style: { fontSize: C.fsSub, padding: '4px 10px', border: '1px solid ' + C.border, borderRadius: 6, cursor: 'pointer', background: 'transparent', color: C.text2, display: 'inline-flex', alignItems: 'center', gap: 3 } }, ic('plus', 11), '新建任务'),
            createFlash ? React.createElement('span', { style: { fontSize: C.fsSub, color: C.ok } }, createFlash) : null,
            React.createElement('button', { onClick: function () { state.selectMode = !state.selectMode; if (!state.selectMode) state.selected = {}; notify() }, title: '多选批量操作', style: { fontSize: C.fsSub, padding: '4px 10px', border: '1px solid ' + (state.selectMode ? C.brand : C.border), borderRadius: 6, cursor: 'pointer', background: state.selectMode ? C.brand : 'transparent', color: state.selectMode ? C_INV : C.text2, display: 'inline-flex', alignItems: 'center', gap: 3 } }, ic('square-check-big', 11), '多选'),
            React.createElement(WorkModeSwitch, { mode: workMode }),
            React.createElement('button', { onClick: function () { fetchTasks(); fetchChildren() }, title: '刷新', style: { border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 12, color: C.text2, display: 'inline-flex', alignItems: 'center' } }, ic('refresh-cw', 13)),
            React.createElement('button', { onClick: function () { state.open = false; state.detailId = null; notify() }, title: '关闭', style: { border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 14, color: C.text2, display: 'inline-flex', alignItems: 'center' } }, ic('x', 14)))),
        tasksErr ? React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, padding: '4px 12px', fontSize: C.fsSub, color: C.err, background: 'rgba(239,68,68,.08)', borderBottom: '1px solid ' + C.border, flexShrink: 0 }, title: '刷新失败不影响已显示数据，下次轮询成功自动恢复' }, ic('alert-triangle', 12), React.createElement('span', null, tasksErr)) : null,
        // 空态统一（反馈 n-mut9rzoq3flu）：空板不再整块替换为「🎉 暂无任务」单行，统一走 content 渲染六列骨架；引导 CTA 行在 content 内部按空板条件插入
        React.createElement('div', { style: { flex: 1, overflowY: 'auto', padding: '10px 12px' } }, content),
        createOpen ? React.createElement(CreateTaskForm, null) : null)
    }

    // 方案 F 合并入口（task-mwndjbb8 落地状态条，task-mwnn0m74 合并入口）：状态条即「智能看板」唯一入口，
    // 独立的「智能看板」按钮已移除（不再渲染）；仍复用既有注册（不新增注入点，vm 沙箱断言锁注入/句柄计数）。
    __tskbTrack(slots.inject('conversation.session.header.actions', function () { return slots.register({ name: 'conversation.session.header.actions', id: 'task-board-btn', label: '任务看板', order: 30 }, function (props) { return React.createElement(BoardStatusBar, props) }) }))
    __tskbTrack(slots.inject('shell.overlay', function () { return slots.register({ name: 'shell.overlay', id: 'task-board-top-panel' }, function () { return React.createElement(TopPanel) }) }))

// ============================================================================
// board-list —— 看板列表域：批量操作条（BatchBar）· 筛选条（FilterBar）· 卡片（Card）
//   · 归档列表（ArchiveView）· 建卡表单（CreateTaskForm）
// 本文件是 apply(ctx) 函数体片段，不可独立运行；由 scripts/build-client.cjs 按序拼接生成 lib/client.js。
// ============================================================================

    // #14 批量操作条（#16 带一步撤销：快照操作前的 priority/status；delete 是真删，明确不支持撤销）
    function BatchBar() {
      var _R = React; var useState = _R.useState, useEffect = _R.useEffect
      var _a = useState(0), cnt = _a[0], setCnt = _a[1]; var _b = useState(false), on = _b[0], setOn = _b[1]; var _c = useState(''), msg = _c[0], setMsg = _c[1]; var _d = useState(null), undo = _d[0], setUndo = _d[1]; var _e = useState([]), reasons = _e[0], setReasons = _e[1]
      useEffect(function () { function update() { setCnt(Object.keys(state.selected).length); setOn(state.selectMode); setUndo(state.undoSnapshot) }; listeners.push(update); update(); return function () { var i = listeners.indexOf(update); if (i >= 0) listeners.splice(i, 1) } }, [])
      if (!on) return null
      var ids = Object.keys(state.selected)
      function snapshot(op) { return { op: op, at: Date.now(), items: ids.map(function (id) { var t = getTask(id); return t ? { id: id, priority: t.priority, status: t.status } : null }).filter(Boolean) } }
      // 跳过原因逐条渲染：host batch-op 返回 reasons 对象（id → 原因），转成「标题：原因」列表
      // （巡检 n-muyj5p755l3c：批量归档跳过此前只显示「跳过 N」无原因）
      function reasonRows(r) { var m = (r && r.reasons) || {}; return Object.keys(m).map(function (id) { var t = getTask(id); return { title: t ? t.title : shortId(id), reason: String(m[id]) } }) }
      function run(op, value) {
        // 只有可撤销的 op 才需要快照（delete 是真删，快照里的 status/priority 复活不回整张卡）
        var snap = op === 'delete' ? null : snapshot(op)
        var payload = { ids: ids, op: op }; if (value !== undefined) payload.value = value
        rpc('batch-op', payload).then(function (r) {
          state.selected = {}
          // 删除无 undo：done>0 也不留撤销快照（否则「↩️ 撤销」点了恢复不了，纯粹误导）；其他 op 维持一步撤销
          state.undoSnapshot = (r && r.done > 0 && op !== 'delete') ? snap : null
          setReasons(reasonRows(r))
          setMsg('✅ 已处理 ' + (r && r.done || 0) + ' 个' + (r && r.skipped && r.skipped.length ? '，跳过 ' + r.skipped.length + ' 个' : ''))
          fetchTasks()
        }).catch(function (e) { setMsg('⚠️ ' + String(e)) })
      }
      // 批量删除：真删不可恢复，必须先 confirm；确认后走 batch-op delete，逐 id 受 host 同一套状态门禁约束
      function batchDelete() {
        if (cnt === 0) return
        if (!window.confirm('批量删除不可恢复，确认删除选中的 ' + cnt + ' 个任务？\n（执行中/验证中的会被跳过，需先终止；已落定任务请改用归档）')) return
        run('delete')
      }
      function doUndo() { if (!undo) return; rpc('batch-undo', { snapshot: undo }).then(function (r) { setMsg('↩️ 已撤销 ' + (r && r.done || 0) + ' 个'); state.undoSnapshot = null; fetchTasks() }).catch(function (e) { setMsg('⚠️ ' + String(e)) }) }
      var btn = { fontSize: 10, padding: '3px 10px', borderRadius: 4, border: 'none', cursor: 'pointer', fontWeight: 600 }
      return React.createElement('div', { style: { position: 'sticky', bottom: 0, display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', marginTop: 8, background: C.nested, border: '1px solid ' + C.border, borderRadius: 6, flexWrap: 'wrap' } },
        React.createElement('span', { style: { fontSize: 11, color: C.text, fontWeight: 600 } }, '已选 ' + cnt + ' 项'),
        React.createElement('button', { onClick: function () { run('archive') }, disabled: cnt === 0, style: Object.assign({}, btn, { background: C.text2, color: C_INV, display: 'inline-flex', alignItems: 'center', gap: 3 }) }, ic('archive', 11), '批量归档'),
        ['critical', 'high', 'medium', 'low'].map(function (p) { return React.createElement('button', { key: p, onClick: function () { run('set-priority', p) }, disabled: cnt === 0, style: Object.assign({}, btn, { background: prioColor[p], color: C_INV }) }, prioLabel[p]) }),
        // 批量删除（drop 语义）：红底实心 + confirm 防误删；执行中/验证中与有未归档子任务的会被 host 跳过
        React.createElement('button', { onClick: batchDelete, disabled: cnt === 0, title: '删除选中任务（不可恢复；执行中/验证中的需先终止，已落定请用归档）', style: Object.assign({}, btn, { background: C.err, color: C_INV, display: 'inline-flex', alignItems: 'center', gap: 3 }) }, ic('trash-2', 11), '批量删除'),
        undo ? React.createElement('button', { onClick: doUndo, title: '撤销最近一次批量操作（删除不可撤销）', style: Object.assign({}, btn, { background: C.brand, color: C_INV }) }, '↩️ 撤销') : null,
        msg ? React.createElement('span', { style: { fontSize: 10, color: C.text2 } }, msg) : null,
        React.createElement('button', { onClick: function () { state.selected = {}; notify() }, style: { marginLeft: 'auto', fontSize: 10, padding: '3px 8px', border: 'none', background: 'transparent', color: C.text2, cursor: 'pointer' } }, '清除选择'),
        reasons.length > 0 ? React.createElement('div', { style: { flexBasis: '100%', marginTop: 4, padding: '4px 6px', background: C.card, border: '1px solid ' + C.border, borderRadius: 4, maxHeight: 96, overflowY: 'auto' } },
          React.createElement('div', { style: { fontSize: 10, fontWeight: 600, color: C.text2, marginBottom: 2 } }, '跳过原因'),
          reasons.map(function (it, i) { return React.createElement('div', { key: i, style: { fontSize: 10, color: C.text2, marginBottom: 1, wordBreak: 'break-word' } }, it.title + '：' + it.reason) })) : null)
    }

    function FilterBar() {
      var _R = React; var useState = _R.useState, useEffect = _R.useEffect
      // 优先级筛选单一事实源：chip 高亮与「清除」显隐统一读全局 state.filterPrio（消灭本地 fp 副本），
      // 曾因本地态与全局 filterPrio 不同帧更新出现「清除按钮消失但高亮残留」的矛盾画面（巡检 n-muyimk1hpdxv）
      var _a = useState(state.filterQ), q = _a[0], setQ = _a[1]; var _c = useState(state.filterTag), ft = _c[0], setFt = _c[1]
      useEffect(function () { function update() { setQ(state.filterQ); setFt(state.filterTag) }; listeners.push(update); update(); return function () { var i = listeners.indexOf(update); if (i >= 0) listeners.splice(i, 1) } }, [])
      function setQ2(v) { state.filterQ = v; notify() }
      function togglePrio(p) { var i = state.filterPrio.indexOf(p); if (i >= 0) state.filterPrio.splice(i, 1); else state.filterPrio.push(p); notify() }
      function toggleReview() { state.filterReview = !state.filterReview; notify() }
      function clearAll() { state.filterQ = ''; state.filterPrio = []; state.filterTag = ''; state.filterReview = false; notify() }
      var hasFilter = q.trim() || state.filterPrio.length > 0 || ft || state.filterReview
      var chipBase = { fontSize: 10, padding: '2px 8px', borderRadius: 10, border: '1px solid ' + C.border, cursor: 'pointer', background: 'transparent', color: C.text2, transition: 'all .15s' }
      return React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8, flexWrap: 'wrap' } },
        React.createElement('input', { value: q, onChange: function (e) { setQ2(e.target.value) }, placeholder: '🔍 搜索标题/描述/ID…', style: { flex: '0 1 200px', fontSize: 11, padding: '3px 8px', border: '1px solid ' + C.border2, borderRadius: 4, background: C.card, color: C.text } }),
        ['critical', 'high', 'medium', 'low'].map(function (p) { var on = state.filterPrio.indexOf(p) >= 0; return React.createElement('button', { key: p, onClick: function () { togglePrio(p) }, style: Object.assign({}, chipBase, on ? { background: prioColor[p], color: C_INV, borderColor: prioColor[p] } : {}) }, prioLabel[p]) }),
        React.createElement('button', { key: 'review', onClick: toggleReview, title: '只看命中风险信号且未阅的已完成/归档卡（已阅卡不计）', style: Object.assign({}, chipBase, state.filterReview ? { background: C.warn, color: C_INV, borderColor: C.warn } : {}) }, '👁 待你过目'),
        allTags().length > 0 ? React.createElement('select', { value: ft, onChange: function (e) { state.filterTag = e.target.value; notify() }, style: { fontSize: 10, padding: '2px 4px', border: '1px solid ' + C.border, borderRadius: 4, background: C.card, color: C.text } }, React.createElement('option', { value: '' }, '🏷 全部标签'), allTags().map(function (g) { return React.createElement('option', { key: g, value: g }, g) })) : null,
        hasFilter ? React.createElement('button', { onClick: clearAll, style: { fontSize: 10, padding: '2px 8px', borderRadius: 10, border: 'none', background: C.nested, color: C.text2, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 2 } }, ic('x', 9), '清除') : null)
    }

    // 卡片删除入口的 hover 态（值形如 "taskId|del"，未 hover 时为空串）：
    // 只用于控制垃圾桶按钮的淡入/淡出（平时 opacity:0 不抢视觉），不参与拖拽/选中逻辑。
    function isCardHover(id, kind) { return String(state.cardHover || '') === (id + '|' + kind) }
    function setHover(id, kind) { var v = id ? (id + '|' + kind) : ''; if (state.cardHover !== v) { state.cardHover = v; notify() } }

    // 卡片键盘焦点态（无障碍，反馈 n-mut9rzpyc7p1）：内联样式表达不了 :focus 伪类，
    // 用 focus/blur 事件 + state 现算主题色 outline——样式由 state 推导，轮询重渲染也不会丢焦点框。
    function isCardFocus(id) { return String(state.cardFocus || '') === id }
    function setCardFocus(id) { var v = id || ''; if (state.cardFocus !== v) { state.cardFocus = v; notify() } }

    // ===== 卡片「当前动作」行摘要化（client 侧提炼；host 仍下发原文，不改 host）=====
    // host 的 activity 形如 `🔧 pwsh {"command": "Get-ChildItem …"}`（90 字符硬截，常断在 JSON 中段，
    // 原样展示零信息量，反馈 n-mut914xana0t）或 `💬 自由文本`。这里提炼为「工具名 + 关键参数摘要」：
    //   pwsh → 命令体；read/write/edit → 文件 basename；browser_* → 动作名 + 目标（target/url/ref）；
    //   参数摘要 40 字符内、优先在空格/路径分隔符处断点；解析失败/自由文本回退为原文前 40 字符（头部截断）。
    function actCut(s, n) { s = String(s || ''); if (s.length <= n) return s; var c = s.slice(0, n); var last = c.charCodeAt(c.length - 1); if (last >= 0xD800 && last <= 0xDBFF) c = c.slice(0, -1); var sp = Math.max(c.lastIndexOf(' '), c.lastIndexOf('/'), c.lastIndexOf('\\')); if (sp >= Math.floor(n / 2)) c = c.slice(0, sp); return c.replace(/[\s/\\]+$/, '') + '…' } // 不斩断代理对（emoji）
    // 从不完整 JSON 文本里抢指定 key 的第一个字符串值（host 文本常被硬截，JSON.parse 多半失败，正则直达）
    function actArg(rest, key) { var m = String(rest || '').match(new RegExp('"' + key + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)')); return m ? m[1] : '' }
    function actBase(p) { p = String(p || ''); var i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')); return i >= 0 ? p.slice(i + 1) : p }
    function activitySummary(text) {
      var s = String(text || '').trim()
      if (!s) return ''
      if (s.indexOf('💬') === 0) return actCut(s, 40) // 自由文本：保留 💬 前缀从头部截
      var body = s.replace(/^🔧\s*/, '') // 去工具调用前缀（host 格式 🔧 <tool> <argsJSON>）
      var m = body.match(/^([A-Za-z_][\w-]*)\s*([\s\S]*)$/)
      if (!m) return actCut(s, 40)
      var tool = m[1], rest = (m[2] || '').trim()
      if (!rest) return actCut(s, 40)
      var v = ''
      if (tool === 'pwsh') v = actArg(rest, 'command')
      else if (tool === 'read' || tool === 'write' || tool === 'edit') v = actBase(actArg(rest, 'file_path'))
      if (v) return tool + ' ' + actCut(v, 40)
      if (tool.indexOf('browser_') === 0) {
        var act = actArg(rest, 'action'); var tgt = actArg(rest, 'target') || actArg(rest, 'url') || actArg(rest, 'ref')
        var parts = []; if (act) parts.push(act); if (tgt) parts.push(tgt)
        if (parts.length) return tool + ' ' + actCut(parts.join(' '), 40)
      }
      return actCut(s, 40) // 无法解析：原文前 40 字符（从头部截，不再断在 JSON 中段）
    }

    // 史诗/依赖/父子识别层（childStats 缺省兼容：host 未返回该字段时一律不渲染相关元素）：
    //   父卡 = 元信息行首位「📦 史诗 · settled/total」徽章 + 3px 迷你进度条 + activeTitle 非空时「▸ 在跑」行；
    //     settled = resolved | cancelled | archived（含已归档子任务、total 也含），口径同宿主 aggregateChildStats；
    //     老宿主只下发 resolved 时回退读它（缺省兼容）——所以归档子卡不再让徽章从 0/10 退化成 0/9；
    //   子卡 = 标题下一行小字「↳ 父任务标题」（从 state.tasks 找父卡，找不到回退 shortId）；
    //   依赖未满足的待办卡 = 卡片底部灰字「⛓ 等待「第一个未满足依赖标题」」（多个时附「 等 N 个」）。
    // ===== 调研门禁·UI：「⚠️ 无调研」徽章判定（纯 client 侧现算，host 不下发该字段）=====
    // 口径：pipeline ∈ {full, work}（direct 主窗口自处理，无需调研注入）且 touches 非空（声明了要改文件）
    //   且 context.files / context.notes 皆空。context 缺省兼容：老任务无 context 对象按空处理——
    //   即老任务也会亮徽章，这是预期行为（立单质量可见即问责；draft/pending 等状态照常显示，与状态无关）。
    function noResearch(t) {
      var pl = t.pipeline || 'full'
      if (pl !== 'full' && pl !== 'work') return false
      if (!Array.isArray(t.touches) || t.touches.length === 0) return false
      var cx = t.context || {}
      var files = Array.isArray(cx.files) ? cx.files : []
      var notes = typeof cx.notes === 'string' ? cx.notes.trim() : ''
      return files.length === 0 && notes.length === 0
    }
    // ===== epic hook 相位徽章（hooks=agent run 的卡片侧可见性，task-muuw56yf）=====
    // 与 host core.normalizeHooks 契约同源：epic.hooks = { pre: { enabled, prompt, state, runId, pending? }, post: 同构 }，
    // state ∈ idle | running | done | failed（host 状态机推进，UI 只读展示，不在这里改状态）。
    // 缺省兼容硬约束：卡上无 hooks / 该点位未启用 → 返回 null，老卡渲染逐字不变（零额外 DOM）。
    // 优先级与文案（同一时刻只可能有一个相位有话说）：
    //   pre|post failed  → 「⚠️ hook 失败待裁决」（err 色）：史诗已被 host 转 blocked 挂歧义，过程态文案都让位；
    //   pre  running     → 「⏳ 前置准备中」：串行闸门期内，该 epic 的子任务一张都不派；
    //   post running     → 「🧪 收尾中」：子任务已全部了结、epic 仍 in-progress，等收口 run 归还；
    //   idle / done      → 不渲染（普通进行中维持「📦 史诗 · x/y」原样，稳定态不加噪音）。
    function hookBadgeOf(t) {
      var h = t && t.hooks
      if (!h) return null
      var pre = (h.pre && h.pre.enabled) ? h.pre : null
      var post = (h.post && h.post.enabled) ? h.post : null
      if ((pre && pre.state === 'failed') || (post && post.state === 'failed')) {
        var ph = (pre && pre.state === 'failed') ? 'pre' : 'post'
        return { txt: '⚠️ hook 失败待裁决', color: C.err, tip: 'hooks.' + ph + '（' + (ph === 'pre' ? '前置准备' : '收口') + '）运行失败：史诗已转阻塞等人裁决（重试/跳过/放弃），详情页可跳裁决区' }
      }
      if (pre && pre.state === 'running') return { txt: '⏳ 前置准备中', color: C.brand, tip: '前置 hook run 正在跑：完成前该史诗的子任务一张都不派（串行闸门）' }
      if (post && post.state === 'running') return { txt: '🧪 收尾中', color: C.brand, tip: '收口 hook run 正在跑：子任务已全部了结，史诗仍 in-progress，收口完成后才转验证中' }
      return null
    }
    function hookPhaseBadge(t) {
      var b = hookBadgeOf(t)
      if (!b) return null
      return React.createElement('span', { title: b.tip, style: { fontSize: 9, padding: '0 4px', borderRadius: 2, background: 'color-mix(in srgb, ' + b.color + ' 14%, transparent)', color: b.color, fontWeight: 600, whiteSpace: 'nowrap' } }, b.txt)
    }

    // ===== 拆解官状态徽标（task-mvomad6c ②，源卡列表行「🧩 拆解中 / 已提案 ×N」）=====
    // 纯函数现算（不入 state、不落库、不引用 C/ago——自包含，可直接被单测提取执行），
    // 返回 { txt, tone('brand'|'warn'), tip, runId? }，色板映射留给渲染层 decomposePhaseBadge。
    // runId（task-mw0dz3ki ②）= 末条在跑 decomposer run 的 id，「拆解中」徽标据此改可点直跳；
    // 「已提案」分支无活跃 run，不返回 runId（徽标保持静态）。
    // 数据源 = t.runs 留档（role='decomposer'）+ 同板子卡提案批：
    //   在跑   → 末条 decomposer 留档 outcome='running' 且无 endedAt；**超龄守卫**：at 距今
    //            ≥ hardMin（留档自带，缺省 120）分钟视为 host 重启残留（sweepZombieRuns 只扫
    //            落定卡，draft/pending 源卡的 running 留档不会被关账）——不亮「拆解中」，继续下判；
    //   已提案 → 同板存在 proposalOf===本卡 id 且 status='draft' 的子卡（拆解官物化的待确认提案批；
    //            逐张 publish 后 draft 消失、徽标同步熄灭——「待确认」语义精准跟随）；
    //   其余（从未拆解 / 判定不拆 / 失败 / 提案已全发布）→ null 不渲染，老卡零 DOM 变化。
    function decomposeBadgeOf(t, allTasks) {
      if (!t || !Array.isArray(t.runs)) return null
      var last = null
      for (var i = t.runs.length - 1; i >= 0; i--) { if (t.runs[i] && t.runs[i].role === 'decomposer') { last = t.runs[i]; break } }
      if (last && last.outcome === 'running' && !last.endedAt) {
        var ageMs = last.at ? (Date.now() - new Date(last.at).getTime()) : Infinity
        if (isFinite(ageMs) && ageMs < (last.hardMin || 120) * 60000) {
          return { txt: '🧩 拆解中', tone: 'brand', runId: last.id, tip: '拆解官正在读本卡并产出子任务提案（run ' + last.id + '）；拆解期间本卡不派 Worker，落定后转「🧩 已提案」' }
        }
      }
      var kidsN = 0
      var list = Array.isArray(allTasks) ? allTasks : []
      for (var k = 0; k < list.length; k++) { var x = list[k]; if (x && x.proposalOf === t.id && x.status === 'draft') kidsN++ }
      if (kidsN) return { txt: '🧩 已提案 ×' + kidsN, tone: 'warn', tip: '拆解官已产出 ' + kidsN + ' 张草稿子卡：确认后逐张发布（详情页「发布」或 task_update publish=true），全发布后本徽标熄灭' }
      return null
    }
    function decomposePhaseBadge(t) {
      var b = decomposeBadgeOf(t, state.tasks)
      if (!b) return null
      var color = b.tone === 'warn' ? C.warn : C.brand
      var base = { fontSize: 9, padding: '0 4px', borderRadius: 2, background: 'color-mix(in srgb, ' + color + ' 14%, transparent)', color: color, fontWeight: 600, whiteSpace: 'nowrap' }
      // 可点直跳（task-mw0dz3ki ②：「拆解中」徽标此前纯静态，用户看得见徽标却摸不到拆解官会话）：
      // b.runId 仅在「在跑」分支返回（超龄残留不返回→保持静态），点击 stopPropagation 不打开详情页，
      // 直接 openSession 跳拆解官子会话。「已提案」分支无 runId，渲染路径与旧版逐字一致。
      if (b.runId) {
        return React.createElement('span', {
          onClick: function (e) { e.stopPropagation(); if (uiWorkspaceSvc) uiWorkspaceSvc.openSession(b.runId) },
          onMouseDown: function (e) { e.stopPropagation() },
          title: b.tip + ' · 点击跳转拆解官会话',
          style: Object.assign({}, base, { cursor: 'pointer', textDecoration: 'underline' })
        }, b.txt)
      }
      return React.createElement('span', { title: b.tip, style: base }, b.txt)
    }

    // ===== 执行者身份三型（主窗口 claim 与池 Worker 状态区分·direct 标识）=====
    // 病根（主窗口实证）：主窗口手动 claim 后 claimedBy=主窗口 session id，卡面/详情页照旧按
    // 「⚡ 会话id（执行该任务的子代理会话）」口径渲染——读起来像池 Worker 在跑，实际不存在池
    // Worker，「无 Worker 的进行中」被误判为异常。把 in-progress 认领位按执行者身份分三型：
    //   self（主窗口亲办）＝ claimedBy === selfId（GUI 所在主窗口会话认领亲办）；
    //   pool（池 Worker） ＝ claimedBy 命中 t.runs 里 role='worker' 留档（host 派发 spawn 成功后把
    //                        claimedBy 从 'spawn-pending' 换成真实 run id 并同 id 留档 runs——这是
    //                        池 spawn 的可辨识指纹）；
    //   subagent（直接子代理）＝ 其余真实会话 id（主窗口用 subagent 工具直接派生、非池 spawn 的
    //                        子代理领取——board 无对应 role='worker' 留档）。
    // 'spawn-pending'（派发在途占位）与 'auto-dispatch'/'system'（老哨兵）不算任何执行者 → null，
    // 卡面维持原 ⚡ 渲染口径（派发在途既非「无 Worker」也非「亲办」）。pipeline=direct 的卡三型
    // 都可能出现（亲办 / 转手直接子代理 / GUI 手动派发池 Worker），三型统一用执行者徽章表达，
    // 不再一律表现成 Worker 执行中。纯函数（只读 t 与传入 selfId，不引用 state/C/React），
    // 可被单测从源码提取执行。
    function executorKindOf(t, selfId) {
      if (!t || !t.claimedBy) return null
      var sid = String(t.claimedBy)
      if (sid === 'spawn-pending' || sid === 'auto-dispatch' || sid === 'system') return null
      if (selfId && sid === String(selfId)) return 'self'
      var runs = Array.isArray(t.runs) ? t.runs : []
      for (var i = 0; i < runs.length; i++) { if (runs[i] && runs[i].role === 'worker' && String(runs[i].id) === sid) return 'pool' }
      return 'subagent'
    }

    function Card(props) { var t = props.task; var pc = prioColor[t.priority] || prioColor.low; var dragging = state.dragTask === t.id; var preview = (t.deliverable && t.deliverable.summary) || t.resolution; var critGlow = t.priority === 'critical' && !isEscalationVisible(t); var sel = !!state.selected[t.id]; var pm = pipeOf(t); var depBlock = t.status === 'pending' && depsBlocked(t); var delOk = !state.selectMode && canDelete(t); var cs = (state.childStats && state.childStats[t.id]) || null; var csDone = cs ? (typeof cs.settled === 'number' ? cs.settled : cs.resolved) : 0; var epic = !!(cs && cs.total > 0); var parentT = t.parentId ? getTask(t.parentId) : null; var depWaitTitle = ''; var depWaitN = 0; if (depBlock) { t.dependsOn.forEach(function (id) { var d = getTask(id); if (!d || (d.status !== 'resolved' && d.status !== 'archived')) { depWaitN++; if (!depWaitTitle) depWaitTitle = d && d.title ? d.title : id } }) } var durB = cardDur(t);
      // 无障碍（反馈 n-mut9rzpyc7p1）：卡片根以 button 角色进 Tab 序（aria-label=标题+状态），
      // Enter/Space 触发与点击相同的激活行为（多选=切换选中，否则开详情）；
      // focus 态用主题色 C.brand 2px outline（不用浏览器默认蓝框，保持主题一致）
      function activate() { if (state.selectMode) { if (state.selected[t.id]) delete state.selected[t.id]; else state.selected[t.id] = true; notify() } else { state.detailId = t.id; notify() } }
      return React.createElement('div', { role: 'button', tabIndex: 0, 'aria-label': t.title + '（' + (statusLabels[t.status] || t.status) + '）', draggable: !state.selectMode, onDragStart: function (e) { onDragStart(e, t) }, onDragEnd: onDragEnd, onMouseEnter: function () { if (delOk) setHover(t.id, 'del') }, onMouseLeave: function () { if (delOk) setHover('', '') }, onFocus: function () { setCardFocus(t.id) }, onBlur: function () { setCardFocus('') }, onKeyDown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate() } }, onClick: activate, style: { outline: isCardFocus(t.id) ? '2px solid ' + C.brand : 'none', outlineOffset: 2, border: '1px solid ' + (sel ? C.brand : (isEscalationVisible(t) ? C.err : (critGlow ? C.err : C.border))), borderRadius: 6, padding: '6px 8px', marginBottom: 6, background: sel ? C.nested : C.card, borderLeft: '3px solid ' + (isEscalationVisible(t) ? C.err : pc), cursor: state.selectMode ? 'pointer' : 'grab', fontSize: 12, opacity: dragging ? 0.4 : (depBlock ? 0.65 : 1), transition: 'opacity .15s', animation: critGlow ? 'tskb-crit 2s ease-in-out infinite' : 'none' } }, React.createElement('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 4 } }, state.selectMode ? React.createElement('span', { style: { color: sel ? C.brand : C.text2, flexShrink: 0, marginTop: 1, display: 'inline-flex' } }, ic(sel ? 'square-check-big' : 'square', 12)) : null, React.createElement('div', { style: { fontWeight: 600, color: C.text, marginBottom: 2, wordBreak: 'break-word', flex: 1 } }, t.title), React.createElement('span', { style: { flexShrink: 0, marginTop: 1, display: 'inline-flex', color: C.text2 }, title: pm.label }, ic(pm.icon, 10)), React.createElement('span', { style: { fontSize: 9, padding: '1px 5px', borderRadius: 3, background: 'color-mix(in srgb, ' + pc + ' 20%, transparent)', color: pc, flexShrink: 0, marginTop: 1 } }, prioLabel[t.priority] || '中'), React.createElement('span', { style: { fontSize: 9, padding: '1px 5px', borderRadius: 3, background: t.size ? 'color-mix(in srgb, ' + C.brand + ' 18%, transparent)' : C.nested, color: t.size ? C.brand : C.text2, fontWeight: 600, flexShrink: 0, marginTop: 1 }, title: t.size ? '力度档位 size=' + t.size + '（路由板级 laneModels 三档表定模；详情页/对话 task_update 可调）' : '力度档位未显式设置——缺省=标档语义（路由 laneModels.standard 槽）' }, ({ light: '轻', standard: '标', heavy: '重' })[t.size] || '标'), reviewPending(t) ? React.createElement('span', { title: '👁 建议过目（命中风险信号）：\n' + ((t.reviewHint && t.reviewHint.reasons) || []).join('\n'), style: { fontSize: 9, padding: '0 4px', borderRadius: 2, background: 'color-mix(in srgb, ' + C.warn + ' 22%, transparent)', color: C.warn, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0, marginTop: 1 } }, '👁 建议过目') : null, noResearch(t) ? React.createElement('span', { title: '本任务未附调研上下文，Worker 需自行定位——建议补 contextFiles/contextNotes', style: { fontSize: 9, padding: '1px 5px', borderRadius: 3, background: 'color-mix(in srgb, ' + C.warn + ' 18%, transparent)', color: C.warn, fontWeight: 600, flexShrink: 0, marginTop: 1, whiteSpace: 'nowrap' } }, '⚠️ 无调研') : null, (t.usage && t.usage.total) ?React.createElement('span', { style: { fontSize: 9, color: C.text2, flexShrink: 0, marginTop: 1 }, title: '本任务累计 token：' + String(t.usage.total) + '（' + (t.usage.runs || 0) + ' 次 run）' }, '⛁ ' + fmtTokens(t.usage.total)) : null), t.parentId ? React.createElement('div', { style: { fontSize: 10, color: C.text2, marginBottom: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: parentT ? '父任务：' + parentT.title + ' (' + t.parentId + ')' : t.parentId }, '↳ ' + (parentT && parentT.title ? parentT.title : shortId(t.parentId))) : null, isEscalationVisible(t) ? React.createElement('div', { style: { fontSize: 10, color: C.err, fontWeight: 600, marginBottom: 2, display: 'flex', alignItems: 'center', gap: 3 } }, ic('alert-triangle', 10), '待裁决 — 点击查看疑问') : null, t.stuckSince ? React.createElement('div', { title: 'assistant 帧静默 ≥2 分钟（120s）：仅标卡不终止，裁决权交主窗口/用户；静默 ≥10 分钟（600s）由看门狗判死并按模型面故障结算重派', style: { fontSize: 10, color: C.warn, fontWeight: 600, marginBottom: 2, animation: 'tskb-pulse 1.5s ease-in-out infinite' } }, '⏱ 疑似卡顿 · ' + ago(t.stuckSince) + ' — 点击处理') : null, React.createElement('div', { style: { fontSize: 10, color: C.text2, display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' } },
            epic ? React.createElement('span', { title: '史诗父卡：' + csDone + '/' + cs.total + ' 个子任务已了结（完成/取消/归档）', style: { fontSize: 9, padding: '0 4px', borderRadius: 2, background: 'color-mix(in srgb, ' + C.brand + ' 14%, transparent)', color: C.brand, fontWeight: 600 } }, '📦 史诗 · ' + csDone + '/' + cs.total) : null,
            // hook 相位徽章：与 📦 徽章**并存**（相位是 epic 的附加过程态，不是替代进度）
            epic ? hookPhaseBadge(t) : null,
            t.frozen ? React.createElement('span', { title: '已冻结：不参与自动派发（详情页可「解除冻结」）', style: { color: C.brand, fontWeight: 600 } }, '❄ 冻结') : null,
            // 拆解官徽标（task-mvomad6c ②）：源卡「🧩 拆解中 / 已提案 ×N」，非拆解卡零渲染
            decomposePhaseBadge(t),
            (Array.isArray(t.waitingForTouches) && t.waitingForTouches.length) ? React.createElement('span', { title: '等文件锁释放：' + t.waitingForTouches.join('、') + '（touches 冲突，详情页可 force 越权派发）', style: { color: C.warn, fontWeight: 600 } }, '🔒 等文件释放') : null,
            React.createElement('span', { title: pm.label, style: { fontSize: 9, padding: '0 4px', borderRadius: 2, background: C.nested, border: '1px solid ' + C.border } }, pm.short),
            (t.retryCount || 0) + (t.rejectCount || 0) > 0 ? React.createElement('span', { title: '重试 ' + (t.retryCount || 0) + ' 次 / 驳回 ' + (t.rejectCount || 0) + ' 次', style: { color: C.warn, fontWeight: 600 } }, '⟳' + ((t.retryCount || 0) + (t.rejectCount || 0))) : null,
            // 执行者三型徽章（主窗口 claim 与池 Worker 状态区分·direct 标识）：主窗口亲办（claimedBy=本会话）
            // →「🪟 主窗口亲办」；直接子代理（非主窗口且无 runs worker 留档）→「🤖 直接子代理」+会话id；
            // 池 Worker / 派发在途占位 → 维持原「⚡ 会话id…」形态（池 Worker 的既有身份表达，title 区分）。
            t.status === 'in-progress' && t.claimedBy ? (function () {
              var ek = executorKindOf(t, state.sessionId)
              if (ek === 'self') return React.createElement('span', { title: '主窗口亲办：本卡由主窗口会话（' + t.claimedBy + '）认领直接处理，不存在池 Worker——「无 Worker 的进行中」是亲办语义、不是异常（pipeline=direct 的预期执行形态）', style: { color: C.brand, fontWeight: 600, whiteSpace: 'nowrap' } }, '🪟 主窗口亲办')
              if (ek === 'subagent') return React.createElement('span', { title: '执行该任务的直接子代理会话（主窗口 subagent 工具派生、非派发池 spawn）：' + t.claimedBy, style: { color: C.brand, fontWeight: 600, whiteSpace: 'nowrap' } }, '🤖 直接子代理 ' + String(t.claimedBy).slice(0, 8) + '…')
              return React.createElement('span', { title: (ek === 'pool' ? '执行该任务的池 Worker 子代理会话（派发池 spawn）' : '执行该任务的子代理会话（派发在途）') + '：' + t.claimedBy }, '⚡ ' + String(t.claimedBy).slice(0, 8) + '…')
            })() : null,
            t.assignee ? React.createElement('span', { title: '指派给：' + t.assignee }, '👤→' + String(t.assignee).slice(0, 8) + '…') : null,
            durB ? React.createElement('span', { title: durB.tip }, durB.txt) : null,
            // 删除入口（仅草稿/待办/阻塞，多选模式下隐藏以免误触）：hover 才由透明转红，平时不抢视觉
            delOk ? React.createElement('span', {
              onClick: function (e) { e.stopPropagation(); deleteTask(t.id, t.title) }, // 阻止冒泡：不打开详情页
              onMouseDown: function (e) { e.stopPropagation() }, // 也不触发卡片拖拽
              title: '删除任务（不可恢复；执行中请先终止，已落定请用归档）',
              style: { flexShrink: 0, marginTop: 1, display: 'inline-flex', cursor: 'pointer', color: C.err, opacity: isCardHover(t.id, 'del') ? 1 : 0, transition: 'opacity .15s' }
            }, ic('trash-2', 11)) : null),
          // 史诗迷你进度条（3px 高，settled/total 比例，ok 色填充）+ 在跑子任务行（activeTitle 非空才渲染）
          epic ? React.createElement('div', { style: { height: 3, borderRadius: 2, background: C.nested, marginTop: 4, overflow: 'hidden' }, title: '子任务进度 ' + csDone + '/' + cs.total }, React.createElement('div', { style: { height: '100%', width: Math.max(0, Math.min(100, Math.round((csDone / cs.total) * 100))) + '%', background: C.ok, borderRadius: 2, transition: 'width .3s' } })) : null,
          epic && cs.activeTitle ? React.createElement('div', { style: { fontSize: 10, color: C.brand, marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: '在跑子任务：' + cs.activeTitle }, '▸ 在跑：' + cs.activeTitle) : null,
          // 当前动作行：展示摘要（工具名+关键参数），悬停 title 仍是 host 原文
          (t.status === 'in-progress' || t.status === 'verifying') && state.activity[t.id] ? React.createElement('div', { style: { fontSize: 10, color: C.brand, marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: state.activity[t.id] }, '👁 ' + activitySummary(state.activity[t.id])) : null,
          // 里程碑进展（Worker 主动上报的轻量进展，kind=progress）：进行中的卡片显示最新一条 + 相对时间，无则不显示
          t.status === 'in-progress' && t.lastProgress && t.lastProgress.text ? React.createElement('div', { style: { fontSize: 10, color: C.text2, marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: '最近进展（' + (t.lastProgress.by || '') + ' · ' + fmtTime(t.lastProgress.at) + '）：' + t.lastProgress.text }, '📈 ' + t.lastProgress.text + ' · ' + ago(t.lastProgress.at)) : null,
          t.status === 'verifying' && preview ? React.createElement('div', { style: { fontSize: 10, color: C.text2, marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, '📝 ' + preview) : null, depBlock ? React.createElement('div', { style: { fontSize: 10, color: C.text2, marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: '依赖全部完成后才会派发' }, '⛓ 等待「' + depWaitTitle + '」' + (depWaitN > 1 ? ' 等 ' + depWaitN + ' 个' : '')) : null) }

    function ArchiveView() {
      var _R = React; var useState = _R.useState
      var _a = useState(state.archQ || ''), q = _a[0], setQ = _a[1]
      // 归档 tab 数据源口径对齐仪表盘（反馈 n-muyg3e0m9z7i）：直接读 state.tasks（get-tasks 全量含归档），
      // 不再依赖独立 state.archived/fetchArchived——旧路径异步填库却未接入 TopPanel 的 notify 更新项，
      // 归档 tab 打开后停在「暂无归档任务」空态，而仪表盘「已归档」计数来自 state.tasks（全量），二者对不上。
      // 全量 + 按归档/取消时间倒序（archivedAt 优先，回退 cancelledAt/resolvedAt/createdAt）+ 顶部注明条数。
      // 含 cancelled（反馈 n-mv0zbqk... 取消通道）：取消卡在待办列消失（cancelled 不在 COLUMNS）后，
      // 归入本 tab 可见、可「恢复待办」——否则作废卡从 UI 上彻底蒸发、无法找回。
      var archived = state.tasks.filter(function (t) { return t.status === 'archived' || t.status === 'cancelled' })
      var cancelledCount = archived.filter(function (t) { return t.status === 'cancelled' }).length // 文案口径修正：仪表盘「已归档」只数 archived，本 tab 含 cancelled，须单列
      var list = archived.filter(function (t) {
        if (!q) return true
        var qq = q.toLowerCase()
        return (t.title || '').toLowerCase().indexOf(qq) >= 0 || (t.id || '').toLowerCase().indexOf(qq) >= 0 || (t.tags || []).join(' ').toLowerCase().indexOf(qq) >= 0
      }).sort(function (a, b) {
        // 归档/取消时间倒序：archivedAt 优先，回退 cancelledAt/resolvedAt/createdAt（老卡可能缺 archivedAt）
        function archTs(t) { return t.archivedAt || t.cancelledAt || t.resolvedAt || t.createdAt || '' }
        return (archTs(b) || '').localeCompare(archTs(a) || '')
      })
      // 工作模式（与 fetchTasks 同口径）：list=清单模式（恢复不重派）不弹；auto/team 恢复即重派 → confirm 门禁
      var wm = state.workMode || (state.teamMode ? 'team' : (state.boardMode === 'auto' ? 'auto' : 'list'))
      function restore(id) {
        if (wm !== 'list') {
          if (!window.confirm('恢复待办后将按当前工作模式立即重新派发，消耗一轮 Worker+Verifier token。继续？')) return
        }
        rpc('update-task', { taskId: id, resetToPending: true }).then(function () { fetchTasks() }).catch(function () {})
      }
      return React.createElement('div', null,
        React.createElement('input', { value: q, onChange: function (e) { setQ(e.target.value); state.archQ = e.target.value }, placeholder: '检索标题 / ID / 标签…', style: { width: '100%', padding: '7px 10px', fontSize: C.fsSub, border: '1px solid ' + C.border2, borderRadius: 6, background: C.card, color: C.text, marginBottom: 8 } }),
        React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginBottom: 8 }, title: '归档 tab 含已归档 + 已取消两类；仪表盘「已归档」只数已归档，不数已取消' }, '共 ' + archived.length + ' 条' + (cancelledCount > 0 ? '（含已取消 ' + cancelledCount + ' 条）' : '')),
        archived.length === 0 ? React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2, padding: 16, textAlign: 'center' } }, '暂无归档/已取消任务') :
        list.length === 0 ? React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2, padding: 16, textAlign: 'center' } }, '无匹配结果') :
        list.map(function (t) {
          // 归档行点击进详情（用户 2026-10-09 指令）：复用 state.detailId 机制，与看板卡同路径；
          // 详情页对 archived 的操作区既有门禁不回归（恢复待办=保存并重置、删除仅 draft/pending/blocked）。
          return React.createElement('div', { key: t.id, onClick: function () { state.detailId = t.id; notify() }, title: '点击查看详情', style: { padding: '10px 12px', marginBottom: 8, background: C.card, border: '1px solid ' + C.border, borderRadius: 8, cursor: 'pointer' } },
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              React.createElement('span', { style: { fontSize: C.fsBody, fontWeight: 600, color: C.text, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: t.title }, t.title),
              reviewPending(t) ? React.createElement('span', { title: '👁 建议过目（命中风险信号）：\n' + ((t.reviewHint && t.reviewHint.reasons) || []).join('\n'), style: { fontSize: C.fsAux, padding: '1px 6px', borderRadius: 4, background: 'color-mix(in srgb, ' + C.warn + ' 22%, transparent)', color: C.warn, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0 } }, '👁 建议过目') : null,
              t.verification ? React.createElement('span', { title: '验收结论: ' + (t.verification.summary || '').slice(0, 100), style: { fontSize: C.fsAux, padding: '1px 6px', borderRadius: 4, background: t.verification.verdict === 'approved' ? C.ok : C.err, color: C_INV } }, t.verification.verdict === 'approved' ? '过' : '驳') : null,
              t.status === 'cancelled' ? React.createElement('span', { title: '已取消（可恢复待办）', style: { fontSize: C.fsAux, padding: '1px 6px', borderRadius: 4, background: 'color-mix(in srgb, ' + C.warn + ' 20%, transparent)', color: C.warn, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0 } }, '已取消') : null,
              React.createElement('span', { style: { fontSize: C.fsAux, color: C.text2 } }, (t.archivedAt || t.cancelledAt) ? ago(t.archivedAt || t.cancelledAt) : '')),
            t.verification && t.verification.summary ? React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2, marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, '📝 ' + t.verification.summary) : null,
            React.createElement('div', { style: { display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' } },
              React.createElement('button', { onClick: function (e) { e.stopPropagation(); restore(t.id) }, title: wm === 'list' ? '恢复为待办' : '恢复为待办（将按当前工作模式立即重新派发，消耗一轮 Worker+Verifier token）', style: { fontSize: C.fsAux, padding: '3px 9px', border: '1px solid ' + C.brand, borderRadius: 4, background: 'transparent', color: C.brand, cursor: 'pointer' } }, '↩ 恢复待办'),
              (function () {
                var runs = historyRuns(t)
                if (!runs.length) return React.createElement('span', { style: { fontSize: C.fsAux, color: C.text2, opacity: 0.6, padding: '3px 0' } }, '无历史会话')
                // 拆解官可见性同族修正（task-mvomad6c ③）：runs 行此前 W/V 二元标签，decomposer 被误标 W——
                // 加 🧩 标签与独立序数（W/V 序号口径逐字不变）
                var wN = 0, vN = 0, dN = 0
                return React.createElement('span', { style: { display: 'inline-flex', gap: 5, flexWrap: 'wrap' } }, runs.map(function (r, i) {
                  var isD = r.role === 'decomposer'
                  var seq = r.role === 'verifier' ? (++vN) : (isD ? (++dN) : (++wN))
                  var isV = r.role === 'verifier'
                  return React.createElement('button', {
                    key: i, onClick: function (e) { e.stopPropagation(); if (uiWorkspaceSvc) uiWorkspaceSvc.openSession(r.id) },
                    title: (isV ? 'Verifier' : (isD ? '拆解官' : 'Worker')) + ' 第 ' + seq + ' 次' + (r.at ? ' · ' + ago(r.at) : '') + (r.model ? ' · ' + r.model : '') + '（' + r.id + '）',
                    style: { fontSize: C.fsAux, padding: '3px 9px', border: '1px solid ' + (isV ? C.warn : C.brand), borderRadius: 4, background: 'transparent', color: isV ? C.warn : C.brand, cursor: 'pointer' }
                  }, '→ ' + (isV ? 'V' : (isD ? '🧩' : 'W')) + '#' + seq)
                }))
              })()))
        }))
    }

    // ===== GUI 创建任务：＋新建任务 表单弹层（提交走 create-task RPC，Team 托管默认存草稿）=====
    function CreateTaskForm() {
      var _R = React; var useState = _R.useState
      // 草稿默认值：workMode 优先，缺失时按 boardMode/teamMode 本地兜底派生（与 fetchTasks 同口径）
      var wm = state.workMode || (state.teamMode ? 'team' : (state.boardMode === 'auto' ? 'auto' : 'list'))
      var _t = useState(''), title = _t[0], setTitle = _t[1]
      var _d = useState(''), desc = _d[0], setDesc = _d[1]
      var _p = useState('medium'), prio = _p[0], setPrio = _p[1]
      var _pl = useState('full'), pipe = _pl[0], setPipe = _pl[1]
      // 档位（task-mvomad2c size 普适化）：Team 板缺省标档（无继承项，host 硬闸必填）；非 Team 缺省「继承」=不落 size 字段（标档语义）
      var _sz = useState(wm === 'team' ? 'standard' : ''), sizeSel = _sz[0], setSizeSel = _sz[1]
      var _tc = useState(''), touchesRaw = _tc[0], setTouchesRaw = _tc[1]
      var _dp = useState({}), depSel = _dp[0], setDepSel = _dp[1]
      var _ac = useState(''), acc = _ac[0], setAcc = _ac[1]
      var _tg = useState(''), tagsRaw = _tg[0], setTagsRaw = _tg[1]
      var _dr = useState(wm === 'team'), asDraft = _dr[0], setAsDraft = _dr[1]
      var _bs = useState(false), busy = _bs[0], setBusy = _bs[1]
      var _er = useState(''), err = _er[0], setErr = _er[1]
      var _ok = useState(''), okMsg = _ok[0], setOkMsg = _ok[1] // 成功行（仅「创建成功但响应带 warning」的不关窗路径展示）
      var _wn = useState(''), warn = _wn[0], setWarn = _wn[1] // host create-task 成功路径附带的 warning 原文（可能多条合并，原样黄色展示）
      // 依赖候选：当前看板 status 为 draft/pending 的任务
      var cands = state.tasks.filter(function (t) { return t.status === 'draft' || t.status === 'pending' })
      function close() { state.createOpen = false; notify() }
      function toggleDep(id) { var next = Object.assign({}, depSel); if (next[id]) delete next[id]; else next[id] = true; setDepSel(next) }
      function submit() {
        if (busy) return
        var t = title.trim()
        if (!t) { setErr('⚠️ 请先填写标题'); return }
        var touches = touchesRaw.split(/[\n,，;；]/).map(function (s) { return s.trim() }).filter(function (s) { return s.length > 0 })
        var tags = tagsRaw.split(/[,，]/).map(function (s) { return s.trim() }).filter(function (s) { return s.length > 0 })
        var deps = cands.filter(function (x) { return depSel[x.id] }).map(function (x) { return x.id })
        setBusy(true); setErr(''); setOkMsg(''); setWarn('')
        var payload = { title: t, description: desc, priority: prio, pipeline: pipe, touches: touches, tags: tags, dependsOn: deps, acceptance: acc.trim(), draft: asDraft }
        if (sizeSel) payload.size = sizeSel // 档位：继承（空值）不落字段；Team 板缺省标档显式写（host 硬闸缺档拒建）
        rpc('create-task', payload).then(function (r) {
          setBusy(false)
          if (r && r.ok === false) { setErr('⚠️ ' + (r.error || '创建失败')); return }
          fetchTasks()
          // 调研门禁·软警告：host 成功路径可附 warning 字符串（如空描述提醒，可能多条合并）——不拦截创建、
          // 也不打断成功提示：表单保持打开，成功行 + ⚠️ 黄色 warning 原文行同屏展示，读完自行关闭；
          // 清掉标题防「再点一次创建」连击出重复卡（空标题会被校验拦住）。无 warning 维持原关窗 + 头部 flash 行为。
          if (r && r.warning) { setOkMsg(asDraft ? '✅ 已存草稿' : '✅ 已创建任务'); setWarn(String(r.warning)); setTitle(''); return }
          state.createOpen = false
          flashCreated(asDraft ? '✅ 已存草稿' : '✅ 已创建任务')
          notify()
        }).catch(function (e) { setBusy(false); setErr('⚠️ ' + String(e)) })
      }
      var inp = { width: '100%', boxSizing: 'border-box', fontSize: 11, padding: '4px 6px', border: '1px solid ' + C.border, borderRadius: 4, background: C.card, color: C.text, fontFamily: 'inherit' }
      var lblStyle = { fontSize: 10, color: C.text2, marginBottom: 3 }
      function field(label, node, hint) { return React.createElement('div', { style: { marginBottom: 8 } }, React.createElement('div', { style: lblStyle }, label), node, hint ? React.createElement('div', { style: { fontSize: 9, color: C.text2, marginTop: 2, lineHeight: 1.4 } }, hint) : null) }
      var btnGhost = { fontSize: 11, padding: '4px 12px', border: '1px solid ' + C.border, borderRadius: 5, background: 'transparent', color: C.text2, cursor: 'pointer' }
      var btnPrimary = { fontSize: 11, padding: '4px 14px', border: 'none', borderRadius: 5, background: C.brand, color: C_INV, fontWeight: 600, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 }
      // 视口级 overlay（修裁切，反馈 n-mut9rzl4mxe4）：fixed 全屏遮罩脱离看板抽屉（maxHeight 60vh + overflow hidden）
      // 的裁剪上下文（抽屉无 transform/filter，fixed 相对视口定位不被裁）；弹窗限高 80vh、字段区内部滚动、
      // 底部按钮区吸底常驻——标题与「创建并派发」始终同屏，无需盲滚。
      return React.createElement('div', { style: { position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }, onClick: function (e) { if (e.target === e.currentTarget) close() } },
        React.createElement('div', { style: { width: 440, maxWidth: '100%', maxHeight: '80vh', display: 'flex', flexDirection: 'column', background: C.bg, border: '1px solid ' + C.border, borderRadius: 8, boxShadow: '0 12px 32px rgba(0,0,0,0.28)', overflow: 'hidden' } },
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', borderBottom: '1px solid ' + C.border, flexShrink: 0 } },
            React.createElement('span', { style: { fontSize: 13, fontWeight: 600, color: C.text, display: 'inline-flex', alignItems: 'center', gap: 5 } }, ic('plus', 14), '新建任务'),
            React.createElement('button', { onClick: close, title: '关闭', style: { border: 'none', background: 'transparent', cursor: 'pointer', color: C.text2, display: 'inline-flex' } }, ic('x', 14))),
          // 字段区：内容超出 80vh 时在此内部滚动
          React.createElement('div', { style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '10px 12px 4px' } },
          field('标题 *', React.createElement('input', { value: title, onChange: function (e) { setTitle(e.target.value) }, placeholder: '一句话说清要做什么', style: inp })),
          field('描述', React.createElement('textarea', { value: desc, onChange: function (e) { setDesc(e.target.value) }, rows: 3, placeholder: '背景 / 目标 / 约束（可空）', style: Object.assign({}, inp, { resize: 'vertical', minHeight: 46 }) })),
          React.createElement('div', { style: { display: 'flex', gap: 8 } },
            React.createElement('div', { style: { flex: '1 1 0', minWidth: 0 } }, field('优先级', React.createElement('select', { value: prio, onChange: function (e) { setPrio(e.target.value) }, style: inp }, ['critical', 'high', 'medium', 'low'].map(function (p) { return React.createElement('option', { key: p, value: p }, prioLabel[p] + '（' + p + '）') })))),
            React.createElement('div', { style: { flex: '1 1 0', minWidth: 0 } }, field('管线', React.createElement('select', { value: pipe, onChange: function (e) { setPipe(e.target.value) }, style: inp },
              React.createElement('option', { value: 'full' }, '全流程（执行+验证）'),
              React.createElement('option', { value: 'work' }, '免验证（只做不验）'),
              React.createElement('option', { value: 'direct' }, '主窗口处理')), '管线 = 任务走哪种流程：全流程 = Worker 做 + Verifier 验；免验证 = 只做不验；主窗口处理 = 你在对话里直接办')),
            React.createElement('div', { style: { flex: '1 1 0', minWidth: 0 } }, field('档位', React.createElement('select', { value: sizeSel, onChange: function (e) { setSizeSel(e.target.value) }, style: inp },
              (wm === 'team' ? [] : [React.createElement('option', { key: '', value: '' }, '继承（标档）')]).concat([['light', '轻（light）'], ['standard', '标（standard）'], ['heavy', '重（heavy）']].map(function (s) { return React.createElement('option', { key: s[0], value: s[0] }, s[1]) }))), wm === 'team' ? '力度档位（Team 板必填硬闸）：轻=单点小改，标=常规改动，重=跨模块/高风险' : '力度档位 = 路由板级 laneModels 三档表定模；继承 = 不显式设档（标档语义）'))),
          field('标签（逗号分隔，可空）', React.createElement('input', { value: tagsRaw, onChange: function (e) { setTagsRaw(e.target.value) }, placeholder: '如 bug, epic, 待验收', style: inp }), '标签 = 用于筛选的逗号分隔关键字（自动 trim + 去空）'),
          field('touches（文件/glob，逗号或换行分隔，可空）', React.createElement('input', { value: touchesRaw, onChange: function (e) { setTouchesRaw(e.target.value) }, placeholder: 'src/a.mjs, src/**', style: inp }), 'touches = 本卡要改动的文件（glob 匹配）；声明后并行任务间防互踩（文件锁）'),
          field('依赖（全部完成后才派发，可空）', cands.length === 0
            ? React.createElement('div', { style: { fontSize: 10, color: C.text2 } }, '当前无草稿/待办任务可选')
            : React.createElement('div', { style: { maxHeight: 96, overflowY: 'auto', border: '1px solid ' + C.border, borderRadius: 4, padding: '4px 6px', background: C.card } }, cands.map(function (x) {
              return React.createElement('label', { key: x.id, style: { display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, color: C.text, padding: '1px 0', cursor: 'pointer' } },
                React.createElement('input', { type: 'checkbox', checked: !!depSel[x.id], onChange: function () { toggleDep(x.id) } }),
                React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, (statusLabels[x.status] || x.status) + ' · ' + (x.title || x.id)))
            }))),
          field('验收脚本（命令，可空）', React.createElement('input', { value: acc, onChange: function (e) { setAcc(e.target.value) }, placeholder: '如 node --test test/x.test.js', style: Object.assign({}, inp, { fontFamily: 'monospace' }) }), '验收脚本 = 硬性验收命令：Worker 必须真实运行，Verifier 独立复跑'),
          React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: C.text, cursor: 'pointer', marginBottom: 6, flexWrap: 'wrap' } },
            React.createElement('input', { type: 'checkbox', checked: asDraft, onChange: function (e) { setAsDraft(e.target.checked) } }),
            '存为草稿',
            React.createElement('span', { style: { fontSize: 10, color: C.text2 } }, wm === 'team' ? '（Team 托管默认草稿；取消勾选 = 立即派发）' : '（先补依赖/上下文，稍后统一发布）'))),
          // 底部：错误行 + 按钮区吸底常驻（flexShrink:0，不随字段区滚动）
          React.createElement('div', { style: { flexShrink: 0, padding: '8px 12px 12px', borderTop: '1px solid ' + C.border, background: C.bg } },
            okMsg ? React.createElement('div', { style: { fontSize: 11, color: C.ok, marginBottom: 6 } }, okMsg) : null,
            warn ? React.createElement('div', { style: { fontSize: 11, color: C.warn, marginBottom: 6, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, '⚠️ ' + warn) : null,
            err ? React.createElement('div', { style: { fontSize: 11, color: C.err, marginBottom: 6 } }, err) : null,
            React.createElement('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 6 } },
              React.createElement('button', { onClick: close, style: btnGhost }, '取消'),
              React.createElement('button', { onClick: submit, disabled: busy, title: asDraft ? '创建为草稿（不派发）' : '创建并立即交给 Worker 执行', style: btnPrimary }, busy ? '创建中…' : (asDraft ? '存为草稿' : '创建并交给 Worker'))))))
    }

// ============================================================================
// task-detail —— 任务详情域：裁决对话与沉淀（MsgThread）· 依赖区块（DepsSection）
//   · 详情抽屉（DetailView：编辑/流转/裁决/冻结/touches/历史会话/高优介入）
// 本文件是 apply(ctx) 函数体片段，不可独立运行；由 scripts/build-client.cjs 按序拼接生成 lib/client.js。
// ============================================================================

    function MsgThread(props) {
      var msgs = props.messages || []
      // 学习飞轮 v1：总开关关闭时，候选教训卡片连同「沉淀」按钮整个不渲染（不生成也不展示）
      if (!state.feedbackEnabled) msgs = msgs.filter(function (m) { return m && m.kind !== 'lesson-candidate' })
      if (msgs.length === 0) return null
      var kindStyle = { escalation: { color: C.err, label: 'Worker 上报', icon: 'alert-triangle' }, arbitration: { color: C.brand, label: '主窗口裁决', icon: 'scale' }, intervention: { color: C.warn, label: '高优介入', icon: 'zap' }, progress: { color: C.text2, label: '进展', icon: 'activity' }, 'lesson-candidate': { color: C.brand, label: '候选教训', icon: 'book-open' } }
      // 「沉淀」按钮语义：把这条候选教训 push 给主窗口 agent，由它自己选笔记/记忆工具落库
      // （看板不知道对方有没有这类工具、也不知道最终存到哪——零耦合）。推送成功即置灰。
      function lessonKey(m, i) { return String(props.taskId || '') + '|' + String((m && m.at) || i) }
      function pushLesson(m, i) {
        var key = lessonKey(m, i)
        rpc('push-lesson', { taskId: props.taskId, text: String(m.text || '') }).then(function (r) {
          state.lessonPushed[key] = (r && r.ok) ? true : 'fail'
          notify()
        }).catch(function () { state.lessonPushed[key] = 'fail'; notify() })
      }
      return React.createElement('div', { style: { marginBottom: 8 } },
        React.createElement('div', { style: { fontSize: 11, fontWeight: 600, color: C.text2, marginBottom: 3 } }, '裁决对话 (' + msgs.length + ')'),
        msgs.map(function (m, i) {
          var ks = kindStyle[m.kind] || { color: C.text2, label: m.kind }
          var head = React.createElement('div', { style: { fontSize: 10, fontWeight: 600, color: ks.color, marginBottom: 2, display: 'inline-flex', alignItems: 'center', gap: 3 } }, ic(ks.icon, 10), ks.label + ' · ' + (m.by || '') + ' · ' + ago(m.at))
          var body = React.createElement('div', { style: { fontSize: 10, color: C.text, whiteSpace: 'pre-wrap', maxHeight: 140, overflowY: 'auto' } }, m.text)
          if (m.kind !== 'lesson-candidate') {
            return React.createElement('div', { key: i, style: { marginBottom: 4, padding: '5px 8px', borderLeft: '2px solid ' + ks.color, background: C.nested, borderRadius: 4 } }, head, body)
          }
          var st = state.lessonPushed[lessonKey(m, i)]
          var btnStyle = { fontSize: 9, padding: '2px 7px', borderRadius: 3, flexShrink: 0, cursor: st === true ? 'default' : 'pointer', fontWeight: 600, whiteSpace: 'nowrap' }
          if (st === true) { btnStyle.border = '1px solid ' + C.border; btnStyle.background = 'transparent'; btnStyle.color = C.text2 }
          else if (st === 'fail') { btnStyle.border = 'none'; btnStyle.background = C.err; btnStyle.color = C_INV }
          else { btnStyle.border = '1px solid ' + C.brand; btnStyle.background = 'transparent'; btnStyle.color = C.brand }
          return React.createElement('div', { key: i, style: { marginBottom: 4, padding: '5px 8px', borderLeft: '2px solid ' + C.brand, background: 'color-mix(in srgb, ' + C.brand + ' 6%, transparent)', borderRadius: 4 } },
            React.createElement('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 6 } },
              React.createElement('div', { style: { flex: 1, minWidth: 0 } },
                React.createElement('div', { style: { fontSize: 10, fontWeight: 600, color: ks.color, marginBottom: 2, display: 'inline-flex', alignItems: 'center', gap: 3 } }, '📚', ks.label + ' · ' + (m.by || '') + ' · ' + ago(m.at)),
                body),
              React.createElement('button', { onClick: function () { if (st !== true) pushLesson(m, i) }, disabled: st === true, title: st === true ? '已推送给主窗口 agent' : (st === 'fail' ? '推送失败，点击重试' : '把这条候选教训推给主窗口 agent，由它用笔记/记忆工具沉淀'), style: btnStyle }, st === true ? '✅ 已推送' : (st === 'fail' ? '⚠ 重试' : '沉淀'))))
        }))
    }

    // #18 依赖管理区块：列出依赖（状态+跳转+移除）+ 添加依赖下拉
    function DepsSection(props) {
      var task = props.task
      var deps = Array.isArray(task.dependsOn) ? task.dependsOn : []
      var candidates = state.tasks.filter(function (x) { return x.id !== task.id && x.status !== 'archived' && deps.indexOf(x.id) < 0 })
      function saveDeps(next) { rpc('update-task', { taskId: task.id, dependsOn: next }).then(function (r) { if (r && r.ok === false) setMsg('⚠️ ' + (r.error || '失败')); fetchTasks() }).catch(function (e) { setMsg('⚠️ ' + String(e)) }) }
      var _R = React; var useState = _R.useState
      var _m = useState(''), msg = _m[0], setMsg = _m[1]
      return React.createElement('div', { style: { marginBottom: 8, padding: '6px 8px', border: '1px solid ' + C.border, borderRadius: 6, background: C.card } },
        React.createElement('div', { style: { fontSize: 11, fontWeight: 600, color: C.text2, marginBottom: 4 } }, '⛓ 依赖任务（全部完成后才会派发）' + (deps.length ? ' · ' + deps.length : '')),
        deps.length === 0 ? React.createElement('div', { style: { fontSize: 10, color: C.text2, marginBottom: 4 } }, '无依赖 — 可立即派发') : deps.map(function (id) {
          var dt = getTask(id)
          var satisfied = dt && (dt.status === 'resolved' || dt.status === 'archived')
          return React.createElement('div', { key: id, style: { display: 'flex', alignItems: 'center', gap: 5, marginBottom: 3, fontSize: 10 } },
            React.createElement('span', { style: { padding: '0 5px', borderRadius: 3, fontSize: 9, background: satisfied ? C.ok : (statusColors[dt && dt.status] || C.text2), color: C_INV, flexShrink: 0 } }, dt ? (statusLabels[dt.status] || dt.status) : '不存在'),
            React.createElement('span', { onClick: function () { if (dt) { state.detailId = id; notify() } }, style: { color: dt ? C.brand : C.text2, cursor: dt ? 'pointer' : 'default', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }, title: id }, dt ? dt.title : id),
            React.createElement('span', { onClick: function () { saveDeps(deps.filter(function (x) { return x !== id })) }, title: '移除依赖', style: { cursor: 'pointer', color: C.text2, flexShrink: 0, display: 'inline-flex' } }, ic('x', 10)))
        }),
        candidates.length > 0 ? React.createElement('select', { value: '', onChange: function (e) { if (e.target.value) saveDeps(deps.concat([e.target.value])) }, style: { width: '100%', fontSize: 10, padding: '2px 4px', marginTop: 2, border: '1px solid ' + C.border, borderRadius: 4, background: C.card, color: C.text } },
          React.createElement('option', { value: '' }, '＋ 添加依赖…'),
          candidates.map(function (x) { return React.createElement('option', { key: x.id, value: x.id }, x.title.slice(0, 36) + ' (' + (statusLabels[x.status] || x.status) + ')') })) : null,
        msg ? React.createElement('div', { style: { fontSize: 10, color: C.err, marginTop: 3 } }, msg) : null)
    }

    // 父子区块（与 DepsSection 并列）：
    //   子卡 = 父链面包屑「↳ 史诗：<父标题>」，点击回跳父卡详情；
    //   父卡 = 子任务清单（状态色点 + 标题 + 状态标签，点击直达子卡详情；标题行汇总 settled/total）。
    //   归档留档（反馈 task-muupgfot）：清单**含已归档子任务**——归档后子任务不该从详情消失，
    //     否则史诗拆分过程整段丢失、只剩一个分母缩水的数字。归档行灰化（降透明度 + 次要文字色）
    //     + 行尾「已归档」徽章，并沉底排在未归档之后（稳定排序：未归档保持 state.tasks 既有顺序）；
    //     仅降视觉权重不改交互——点击照旧进子卡详情看留档。
    //   口径与卡片 📦 徽章同源：settled = resolved | cancelled | archived（宿主 aggregateChildStats 的
    //     settled/resolved 字段），total 含归档，所以详情与卡片永远显示同一个 N/M。
    //   数据源是 state.tasks 按 parentId 现算（parentId 为老字段），不依赖 host 的 childStats，天然缺省兼容；
    //   既无父也无子的普通卡整块不渲染。嵌套史诗（本身也是子卡的父卡）两段同区块上下排列。
    function FamilySection(props) {
      var task = props.task
      var parentT = task.parentId ? getTask(task.parentId) : null
      // 不按状态过滤（归档也要留在清单里）；仅按「是否归档」稳定排序把归档沉底（V8 sort 稳定，未归档保序）
      var kids = state.tasks.filter(function (x) { return x.parentId === task.id })
        .sort(function (a, b) { return (a.status === 'archived' ? 1 : 0) - (b.status === 'archived' ? 1 : 0) })
      if (!task.parentId && kids.length === 0) return null
      var settledN = kids.filter(function (x) { return x.status === 'resolved' || x.status === 'cancelled' || x.status === 'archived' }).length
      function jump(id) { state.detailId = id; notify() }
      return React.createElement('div', { style: { marginBottom: 8, padding: '6px 8px', border: '1px solid ' + C.border, borderRadius: 6, background: C.card } },
        task.parentId ? React.createElement('div', { style: { fontSize: 11, marginBottom: kids.length ? 6 : 0 } },
          React.createElement('span', { style: { color: C.text2, fontWeight: 600 } }, '↳ 史诗：'),
          React.createElement('span', { onClick: function () { if (parentT) jump(task.parentId) }, title: parentT ? parentT.title + ' (' + task.parentId + ')' : task.parentId, style: { color: parentT ? C.brand : C.text2, cursor: parentT ? 'pointer' : 'default', fontWeight: 600 } }, parentT && parentT.title ? parentT.title : shortId(task.parentId))) : null,
        kids.length > 0 ? React.createElement('div', null,
          React.createElement('div', { style: { fontSize: 11, fontWeight: 600, color: C.text2, marginBottom: 4 } }, '📦 子任务 · ' + settledN + '/' + kids.length + ' 已了结'),
          kids.map(function (x) {
            var arch = x.status === 'archived'
            // 无障碍（同卡顺带巡检）：本行原是 div+onClick 的「子任务行 = 导航入口」，键盘不可达；
            // 改原生 button 并复位原生按钮皮肤（border:none/透明底/左对齐/字体族 inherit/宽 100%），视觉与 div 行逐字一致。
            return React.createElement('button', { key: x.id, onClick: function () { jump(x.id) }, title: (statusLabels[x.status] || x.status) + ' · ' + x.id + (arch ? ' · 已归档留档（点击查看）' : ''), style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3, fontSize: 10, cursor: 'pointer', opacity: arch ? 0.55 : 1, width: '100%', border: 'none', background: 'transparent', padding: 0, fontFamily: 'inherit', textAlign: 'left', color: C.text } },
              React.createElement('span', { style: { width: 7, height: 7, borderRadius: '50%', background: statusColors[x.status] || C.text2, flexShrink: 0 } }),
              React.createElement('span', { style: { color: arch ? C.text2 : C.brand, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 } }, x.title || x.id),
              arch
                ? React.createElement('span', { style: { fontSize: 9, padding: '0 4px', borderRadius: 2, background: C.nested, color: C.text2, border: '1px solid ' + C.border, flexShrink: 0 } }, '已归档')
                : React.createElement('span', { style: { fontSize: 9, color: C.text2, flexShrink: 0 } }, statusLabels[x.status] || x.status))
          })) : null)
    }

    // ===== Hooks（可选点位）· 史诗前置/后置 agent run 的编辑与状态面板（task-muuw56yf）=====
    // 契约以 host core.normalizeHooks / mergeHooks 为准（勿凭记忆改字段名）：
    //   epic.hooks = { pre: { enabled, prompt, state, runId, pending? }, post: 同构 }，state ∈ idle|running|done|failed；
    //   hook run 记在 epic.runs[]（role 'hook-pre'/'hook-post'，字段 { role, id, at, endedAt, outcome, model }）。
    // 写入通道 = update-task RPC 的 hooks 字段（浅合并：未提交的点位保留原值，传 null 撤点位）。
    // 三条 UI 口径：
    //   ① 老卡零渲染：既无子任务、也未声明 hooks 的普通卡整块不出现（与卡片相位徽章同一门禁）；
    //   ② 权限不在 UI 判断——「hooks 仅主窗口可设」由 host 双重门禁裁决，失败原因原样 ⚠️ 回显；
    //      客户端预判角色只会把真实错误变成灰按钮，反而更难查；
    //   ③ state 只读展示（host 状态机推进，重启可恢复）；重试=把 state 置回 idle，走裁决通道，
    //      这里只负责给 failed 一个「前往裁决」锚点，不另造裁决入口。
    function hookRunOf(task, phase, runId) {
      var role = 'hook-' + phase
      // host 侧 run id 落位不对称：pre 在 spawn 成功时回填 hooks.pre.runId，post 复用 verifierRun 位
      // （claim 占位换真 id）；且两端结算都把 runId 归零——所以取不到时按角色回退「最后一条」。
      var rid = runId || (phase === 'post' ? task.verifierRun : null)
      var runs = Array.isArray(task.runs) ? task.runs : []
      var hit = null
      for (var i = 0; i < runs.length; i++) {
        if (!runs[i] || runs[i].role !== role) continue
        if (rid && runs[i].id !== rid) continue
        hit = runs[i] // 顺序遍历取最后一条匹配：重试后的新 run 覆盖旧展示
      }
      return hit
    }
    function hookStateMeta(task, phase) {
      var h = (task.hooks && task.hooks[phase]) || null
      var st = (h && h.state) || 'idle'
      var off = !h || !h.enabled
      var run = hookRunOf(task, phase, h && h.runId)
      var meta = { idle: { label: off ? '未启用' : '待运行', color: C.text2 }, running: { label: '运行中', color: C.brand }, done: { label: '已完成', color: C.ok }, failed: { label: '失败', color: C.err } }[st] || { label: String(st), color: C.text2 }
      // 耗时：运行中 = 距 spawn 的已跑时长；已落定 = spawn → endedAt 净耗时（老 run 无 endedAt 则不显示）
      var dur = ''
      if (run && run.at) {
        if (st === 'running') dur = '已跑 ' + elapsedSince(run.at)
        else if (run.endedAt) dur = '耗时 ' + fmtDur(new Date(run.at).getTime(), new Date(run.endedAt).getTime())
      }
      return { state: st, off: off, label: meta.label, color: meta.color, run: run, dur: dur }
    }
    function HooksSection(props) {
      var _R = React; var useState = _R.useState // 与全库组件同例：bundler 只注入 React 本体，hook 须自行解构（漏了就是运行期 ReferenceError，shell 容错层直接卸载整个 overlay——2026-10-05 详情页崩板事故）
      var task = props.task
      var kHooks = task.hooks || null
      var _a = useState(''), msg = _a[0], setMsg = _a[1]
      var _b = useState(false), saving = _b[0], setSaving = _b[1]
      // 编辑缓冲以「卡上现值」为初值；父层以 key=task.id 挂载 → 切换任务自动重挂，缓冲不会串卡
      var _c = useState({ pre: { enabled: !!(kHooks && kHooks.pre && kHooks.pre.enabled), prompt: (kHooks && kHooks.pre && kHooks.pre.prompt) || '' }, post: { enabled: !!(kHooks && kHooks.post && kHooks.post.enabled), prompt: (kHooks && kHooks.post && kHooks.post.prompt) || '' } }), buf = _c[0], setBuf = _c[1]
      var kids = state.tasks.filter(function (x) { return x.parentId === task.id })
      var declared = !!(kHooks && (kHooks.pre || kHooks.post))
      if (kids.length === 0 && !declared) return null
      function setPhase(ph, patch) { var nb = { pre: buf.pre, post: buf.post }; nb[ph] = Object.assign({}, nb[ph], patch); setBuf(nb) }
      // 提交体组装（三条口径缺一都踩坑）：
      //   a) prompt 清空 = 撤掉该点位：host normalizeHooks 明确拒绝空 prompt，撤点位用 null 表达才在契约内
      //      （不该把「我不想要这个 hook 了」变成一条报错）；**例外**——该点位 state='running' 时不清空：
      //      run 还在飞，撤掉声明会让它的结算落到空点位（表现为白跑一轮），删除意图原样保留并回一行提示；
      //   b) 已声明点位的 state/runId/pending 原样回传：normalizeHooks 对缺省 state 归零成 idle，
      //      不透传就等于「改一下 prompt 把在跑/已落定的 hook 打回待运行」；
      //   c) 凑不出 prompt 的点位一律提交 null（幂等删除，不凭空造点位）。
      function payloadFor(ph) {
        var cur = (task.hooks && task.hooks[ph]) || null
        var b = buf[ph] || { enabled: false, prompt: '' }
        function keep(h) { var it = { enabled: !!h.enabled, prompt: String(h.prompt || '') }; if (h.state) it.state = h.state; if (h.runId) it.runId = h.runId; if (h.pending) it.pending = true; return it }
        if (!String(b.prompt || '').trim()) {
          if (cur && cur.state === 'running') return { item: keep(cur), warn: ph + ' 运行中：本次不清空该点位（run 还在跑），等它跑完再撤' }
          return { item: null }
        }
        var item = { enabled: !!b.enabled, prompt: String(b.prompt).slice(0, 4000) }
        if (cur) {
          if (cur.state) item.state = cur.state
          if (cur.runId) item.runId = cur.runId
          if (cur.pending) item.pending = true
        }
        return { item: item }
      }
      function save() {
        if (saving) return
        var pre = payloadFor('pre'), post = payloadFor('post')
        var warns = [pre.warn, post.warn].filter(Boolean)
        setSaving(true); setMsg('')
        rpc('update-task', { taskId: task.id, hooks: { pre: pre.item, post: post.item } }).then(function (r) {
          setSaving(false)
          if (r && r.ok === false) { setMsg('⚠️ ' + (r.error || '保存失败')); return }
          setMsg(warns.length ? '⚠️ ' + warns.join('；') : '✅ 已保存 hooks 配置')
          fetchTasks()
        }).catch(function (e) { setSaving(false); setMsg('⚠️ ' + String(e)) })
      }
      // 「前往裁决」= 同页锚点跳转（裁决区 id 固定 tskb-escalation，由 DetailView 渲染）；
      // hook 失败时 host 已把 epic 转 blocked 并挂好 escalation，这里只把视线送过去。
      function goArbitration() { var el = document.getElementById('tskb-escalation'); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' }) }
      function phaseRow(ph, title, hint) {
        var m = hookStateMeta(task, ph)
        var b = buf[ph] || { enabled: false, prompt: '' }
        return React.createElement('div', { key: ph, style: { marginBottom: 6, padding: '5px 7px', border: '1px solid ' + C.border, borderRadius: 5, background: C.nested } },
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 } },
            React.createElement('label', { style: { fontSize: 11, fontWeight: 600, color: C.text, display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' } },
              React.createElement('input', { type: 'checkbox', checked: !!b.enabled, onChange: function (e) { setPhase(ph, { enabled: e.target.checked }) }, title: '启用该点位（停用后 host 全链路跳过它）' }),
              title),
            React.createElement('span', { title: 'state 由 host 状态机推进（写在卡上，重启可恢复）；失败后重试=把 state 置回 idle，走裁决通道', style: { fontSize: 9, padding: '0 5px', borderRadius: 3, background: 'color-mix(in srgb, ' + m.color + ' 16%, transparent)', color: m.color, fontWeight: 600 } }, m.label),
            m.dur ? React.createElement('span', { style: { fontSize: 9, color: C.text2 } }, m.dur) : null,
            m.run && m.run.id ? React.createElement('button', { onClick: function () { if (uiWorkspaceSvc) uiWorkspaceSvc.openSession(m.run.id) }, title: '查看该 hook run 的会话（' + m.run.id + (m.run.model ? ' · ' + m.run.model : '') + '）', style: { fontSize: 9, padding: '1px 6px', border: '1px solid ' + C.brand, borderRadius: 3, background: 'transparent', color: C.brand, cursor: 'pointer' } }, '→ 查看会话') : null,
            m.state === 'failed' ? React.createElement('button', { onClick: goArbitration, title: '跳到本页裁决区：重试（置回 idle）/ 跳过（置 done 放行）/ 放弃（终止史诗）', style: { fontSize: 9, padding: '1px 6px', border: 'none', borderRadius: 3, background: C.err, color: C_INV, cursor: 'pointer', fontWeight: 600 } }, '前往裁决') : null),
          React.createElement('textarea', { value: b.prompt, onChange: function (e) { setPhase(ph, { prompt: e.target.value }) }, rows: 2, placeholder: '补充指令（可选）——前置=让子任务具备开跑条件；后置=把这批活收口。具体动作由 hook agent 自行决策', style: { width: '100%', fontSize: 11, padding: '4px 6px', border: '1px solid ' + C.border2, borderRadius: 4, background: C.card, color: C.text, resize: 'vertical', boxSizing: 'border-box', fontFamily: 'inherit' } }),
          React.createElement('div', { style: { fontSize: 9, color: C.text2, marginTop: 3, lineHeight: 1.6 } }, hint))
      }
      return React.createElement('div', { style: { marginBottom: 8, padding: '6px 8px', border: '1px solid ' + C.border, borderRadius: 6, background: C.card } },
        React.createElement('div', { style: { fontSize: 11, fontWeight: 600, color: C.text2, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 } }, ic('zap', 11), 'Hooks（可选点位）'),
        phaseRow('pre', '⏳ 前置（pre）', '让子任务具备开跑条件：未完成前该史诗的子任务一张都不派（串行闸门）。'),
        phaseRow('post', '🧪 收尾（post）', '把这批活收口：全部子任务了结后跑一遍，完成后史诗才转验证中。'),
        React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
          React.createElement('button', { onClick: save, disabled: saving, title: '保存到卡上（update-task RPC，hooks 字段浅合并）', style: { fontSize: 10, padding: '3px 8px', border: 'none', borderRadius: 3, background: C.brand, color: C_INV, cursor: saving ? 'default' : 'pointer', opacity: saving ? 0.6 : 1, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 3 } }, saving ? '保存中…' : [ic('save', 10), ' 保存 hooks']),
          msg ? React.createElement('span', { style: { fontSize: 10, color: C.text2 } }, msg) : null),
        React.createElement('div', { style: { fontSize: 9, color: C.text2, marginTop: 4, lineHeight: 1.6 } }, '每个点位是一次真实 agent 运行（不是声明式命令）：prompt 只给薄框架契约与上下文，动作由 hook agent 自行决策，吃不准会歧义上报；失败即转阻塞等人裁决（重试/跳过/放弃），不会自动重跑。清空 prompt 保存 = 撤掉该点位。hooks 仅主窗口可设（host 门禁，失败原因原样回显）。'))
    }

    // ===== 审视摘要区（异常驱动审视①④）：详情顶部新块，仅 reviewHint 命中时显示 =====
    // 四问动线 + 来源徽标，素材全用现有字段纯展示拼装（reviewHint 由 host 现算、get-tasks 透出）：
    //   ①为什么在这 → reviewHint.reasons（host 现算中文理由行）
    //   ②改了什么 → deliverable.summary + deliverable.diff（git diff --stat 原文），标「Worker 汇报」来源徽标
    //   ③机器怎么验的 → verification 结论（标「Verifier 实证」）+ 验收脚本 + 驳回/仲裁史（标「系统记录」）
    //   ④怎么亲自确认 → verification.userTest 自测指南复用渲染，缺省显示 tier=internal 提示
    // 已阅（reviewedAt 非空）仍显示：已阅只收敛列表徽章/chip，详情块不消失——用户要真正过目，不能打开即闪退。
    function ReviewSummary(props) {
      var task = props.task
      var rh = task.reviewHint
      if (!rh || !(rh.score > 0)) return null
      function srcBadge(text, color) { return React.createElement('span', { style: { fontSize: 9, padding: '0 5px', borderRadius: 3, background: 'color-mix(in srgb, ' + color + ' 16%, transparent)', color: color, fontWeight: 600, flexShrink: 0 } }, text) }
      // ③ 驳回/仲裁史：history（歧义/裁决/驳回/干预/rejected）+ messages（rejection/arbitration）
      var histLines = []
      if (Array.isArray(task.history)) task.history.forEach(function (h) { if (h && h.note && /歧义|裁决|驳回|干预|rejected/i.test(h.note)) histLines.push('[' + (h.timestamp || '') + '] ' + String(h.note).slice(0, 160)) })
      if (Array.isArray(task.messages)) task.messages.forEach(function (m) { if (m && (m.kind === 'rejection' || m.kind === 'arbitration')) histLines.push('[' + (m.kind === 'rejection' ? '驳回' : '裁决') + '] ' + String(m.text || '').slice(0, 160)) })
      histLines = histLines.slice(0, 5)
      var q3rows = []
      if (task.verification) q3rows.push(React.createElement('div', { key: 'v', style: { display: 'flex', alignItems: 'flex-start', gap: 4, marginBottom: 2 } }, srcBadge('Verifier 实证', C.ok), React.createElement('span', { style: { fontSize: 11, color: C.text } }, (task.verification.verdict === 'approved' ? '验收通过' : '验收驳回') + (task.verification.summary ? '：' + task.verification.summary : ''))))
      if (task.acceptance) q3rows.push(React.createElement('div', { key: 'a', style: { display: 'flex', alignItems: 'flex-start', gap: 4, marginBottom: 2 } }, srcBadge('系统记录', C.text2), React.createElement('span', { style: { fontSize: 10, color: C.text2, fontFamily: 'monospace' } }, '验收脚本：' + task.acceptance)))
      if (histLines.length) q3rows.push(React.createElement('div', { key: 'h', style: { display: 'flex', alignItems: 'flex-start', gap: 4 } }, srcBadge('系统记录', C.text2), React.createElement('span', { style: { fontSize: 10, color: C.text2, whiteSpace: 'pre-wrap', lineHeight: 1.5 } }, '驳回/仲裁史：\n' + histLines.join('\n'))))
      // ④ 自测指南：复用现有 userTest 渲染口径，缺省 tier=internal 提示
      var q4
      var ut = task.verification && task.verification.userTest
      if (ut) {
        var tierMeta = ut.tier === 'ui' ? { c: C.ok, label: 'UI 可操作' } : (ut.tier === 'metric' ? { c: C.brand, label: '看指标' } : { c: C.text2, label: '纯内部' })
        q4 = React.createElement('div', { style: { marginBottom: 6 } },
          React.createElement('div', { style: { fontSize: 10, fontWeight: 600, color: C.text2, marginBottom: 2, display: 'flex', alignItems: 'center', gap: 4 } }, '④ 怎么亲自确认', srcBadge('自测指南 · ' + tierMeta.label, tierMeta.c)),
          ut.gist ? React.createElement('div', { style: { fontSize: 11, color: C.text, marginBottom: 2 } }, ut.gist) : null,
          ut.steps && ut.steps.length ? React.createElement('div', { style: { fontSize: 10, color: C.text } }, ut.steps.map(function (s, i) { return React.createElement('div', { key: i, style: { marginBottom: 1 } }, (i + 1) + '. ' + s) })) : null,
          ut.expect ? React.createElement('div', { style: { fontSize: 10, color: C.text2 } }, '预期：' + ut.expect) : null)
      } else {
        q4 = React.createElement('div', { style: { fontSize: 10, color: C.text2, lineHeight: 1.5 } }, '④ 怎么亲自确认：本卡无用户自测指南（tier=internal / 未附 userTest）——纯内部改动，验证靠测试套件')
      }
      return React.createElement('div', { id: 'tskb-review-summary', style: { marginBottom: 8, padding: '8px 10px', border: '1px solid ' + C.warn, borderRadius: 6, background: 'color-mix(in srgb, ' + C.warn + ' 7%, transparent)' } },
        React.createElement('div', { style: { fontSize: 12, fontWeight: 700, color: C.warn, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 } }, ic('alert-triangle', 13), '待你过目 · 命中 ' + rh.score + ' 条风险信号'),
        React.createElement('div', { style: { marginBottom: 6 } },
          React.createElement('div', { style: { fontSize: 10, fontWeight: 600, color: C.text2, marginBottom: 2 } }, '① 为什么在这'),
          (rh.reasons || []).map(function (r, i) { return React.createElement('div', { key: i, style: { fontSize: 11, color: C.text, lineHeight: 1.5 } }, '· ' + r) })),
        React.createElement('div', { style: { marginBottom: 6 } },
          React.createElement('div', { style: { fontSize: 10, fontWeight: 600, color: C.text2, marginBottom: 2, display: 'flex', alignItems: 'center', gap: 4 } }, '② 改了什么', srcBadge('Worker 汇报', C.brand)),
          (task.deliverable && task.deliverable.summary) ? React.createElement('div', { style: { fontSize: 11, color: C.text, whiteSpace: 'pre-wrap', marginBottom: 2 } }, task.deliverable.summary) : React.createElement('div', { style: { fontSize: 10, color: C.text2, marginBottom: 2 } }, '(无开发描述)'),
          (task.deliverable && task.deliverable.diff) ? React.createElement('div', { style: { fontSize: 10, color: C.text2, whiteSpace: 'pre-wrap', maxHeight: 80, overflowY: 'auto', fontFamily: 'monospace' } }, task.deliverable.diff) : null),
        q3rows.length ? React.createElement('div', { style: { marginBottom: 6 } },
          React.createElement('div', { style: { fontSize: 10, fontWeight: 600, color: C.text2, marginBottom: 2 } }, '③ 机器怎么验的'),
          q3rows) : null,
        q4)
    }

    // 标签编辑（巡检三连①）：逗号分隔 input，提交走 update-task 的 tags 通道（trim + 去空）
    // 流程展示与实时编辑（task-mwqu2mmq）：full=Worker+Verifier / work=只做不验 / direct=主窗口。
    // 后端 update-task 本就支持 pipeline 热更新；这里补齐详情入口。验证中 full→work 是唯一附带状态推进的
    // 分支：必须经用户 confirm 明确「主窗口人工通过、跳过 Verifier」，随后 verify-task(force:true) 原子语义
    // 收口；在跑 Verifier 的迟到结论仍由既有 lateVerdict 通道保留，不冒充它已完成本次独立验收。
    function PipelineEditor(props) {
      var task = props.task
      var _B = React.useState(false), busy = _B[0], setBusy = _B[1]
      var _E = React.useState(''), err = _E[0], setErr = _E[1]
      var current = task.pipeline || 'full'
      function save(next) {
        if (busy || next === current) return
        var skipVerify = task.status === 'verifying' && current === 'full' && next === 'work'
        if (skipVerify && !window.confirm('改为免验证并跳过当前独立验收？\n\n本卡将按「主窗口人工验收通过」直接完成；若 Verifier 已在运行，它稍后返回的结论只会作为迟到记录保留，不会改变本次人工决定。')) return
        setBusy(true); setErr('')
        rpc('update-task', { taskId: task.id, pipeline: next }).then(function (r) {
          if (r && r.ok === false) throw new Error(r.error || '流程更新失败')
          if (!skipVerify) return null
          return rpc('verify-task', { taskId: task.id, verdict: 'approved', comment: '主窗口将流程从 full 改为 work，手动跳过独立 Verifier 验收', force: true }).then(function (vr) {
            if (vr && vr.ok === false) throw new Error('流程已改为免验证，但跳过验收未完成：' + (vr.error || '验收失败') + '。可点击下方「验收通过」手动收口')
          })
        }).then(function () { return fetchTasks() }).catch(function (e) { setErr(String(e && e.message ? e.message : e)); fetchTasks() }).finally(function () { setBusy(false) })
      }
      return React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 }, title: pipeOf(task).label + '；选中立即保存。验证中从全流程改为免验证时，经确认后按主窗口人工验收通过完成' },
        React.createElement('span', { style: { fontSize: 10, color: C.text2 } }, '流程'),
        React.createElement('select', { value: current, disabled: busy, onChange: function (e) { save(e.target.value) }, title: pipeOf(task).label, style: { fontSize: 10, padding: '1px 4px', border: '1px solid ' + C.border, borderRadius: 3, background: C.card, color: current === 'full' ? C.brand : C.warn, fontWeight: 600 } },
          React.createElement('option', { value: 'full' }, '全流程（执行+验收）'),
          React.createElement('option', { value: 'work' }, '免验证（只做不验）'),
          React.createElement('option', { value: 'direct' }, '主窗口处理')),
        busy ? React.createElement('span', { style: { fontSize: 9, color: C.text2 } }, '保存中…') : null,
        err ? React.createElement('span', { style: { fontSize: 9, color: C.err, maxWidth: 260 }, title: err }, err) : null)
    }

    function TagsEditor(props) {
      var task = props.task
      var _R = React; var useState = _R.useState
      var _s = useState((task.tags || []).join(', ')), draft = _s[0], setDraft = _s[1]
      function commit() {
        var tags = draft.split(/[,，]/).map(function (s) { return s.trim() }).filter(function (s) { return s.length > 0 })
        rpc('update-task', { taskId: task.id, tags: tags }).then(function () { fetchTasks() }).catch(function () {})
      }
      return React.createElement('div', { style: { marginBottom: 8, padding: '6px 8px', border: '1px solid ' + C.border, borderRadius: 6, background: C.card } },
        React.createElement('div', { style: { fontSize: 11, fontWeight: 600, color: C.text2, marginBottom: 4 } }, '🏷 标签（逗号分隔）'),
        React.createElement('div', { style: { display: 'flex', gap: 4 } },
          React.createElement('input', { value: draft, onChange: function (e) { setDraft(e.target.value) }, onKeyDown: function (e) { if (e.key === 'Enter') commit() }, placeholder: '如 bug, epic, 待验收', style: { flex: 1, minWidth: 0, fontSize: 11, padding: '4px 8px', border: '1px solid ' + C.border2, borderRadius: 4, background: C.card, color: C.text, fontFamily: 'inherit', boxSizing: 'border-box' } }),
          React.createElement('button', { onClick: commit, title: '保存标签（逗号分隔，自动 trim + 去空）', style: { fontSize: 10, padding: '3px 10px', border: 'none', borderRadius: 4, background: C.brand, color: C_INV, cursor: 'pointer', flexShrink: 0 } }, '保存')))
    }

    // touches 声明编辑（task-mvxw7hn5）：文件锁声明主窗口/GUI 可改（生命周期门禁在 host——运行中拒写）。
    // 未持锁态（draft/pending/blocked/cancelled/resolved）渲染 textarea + 保存，提交走 update-task RPC 的
    // touches 通道（替换式更新，空清单=清除声明回「无锁」态）；in-progress/verifying 只读展示 + 申报指引
    //（此阶段边界由 Worker 以实际覆盖面申报：escalate→仲裁扩权；落定后可在此修正）。
    // 分隔符兼容逗号/顿号/分号/换行；Ctrl+Enter 快捷提交。
    function TouchesEditor(props) {
      var task = props.task
      var running = task.status === 'in-progress' || task.status === 'verifying'
      var _R = React; var useState = _R.useState
      var _s = useState((task.touches || []).join(', ')), draft = _s[0], setDraft = _s[1]
      var _m = useState(''), msg = _m[0], setMsg = _m[1]
      function commit() {
        var touches = draft.split(/[,，、;；\n]+/).map(function (s) { return s.trim() }).filter(function (s) { return s.length > 0 }).slice(0, 20)
        rpc('update-task', { taskId: task.id, touches: touches }).then(function (r) {
          if (r && r.ok === false) setMsg('⛔ ' + ((r && r.error) || '保存失败'))
          else setMsg('✅ touches 已更新（' + touches.length + ' 项' + (touches.length ? '' : '——空清单=清除声明，回「无锁」态') + '）')
          fetchTasks()
        }).catch(function (e) { setMsg('⛔ ' + String(e)) })
      }
      return React.createElement('div', { style: { marginBottom: 6, padding: '4px 6px', background: C.nested, borderRadius: 4 } },
        React.createElement('div', { style: { fontSize: 11, fontWeight: 600, color: C.text2, marginBottom: 4 } }, '🔒 文件级排他（touches · ' + (running ? '运行中只读' : '逗号/换行分隔，空=清除声明') + '）'),
        running ? React.createElement('div', null,
          React.createElement('div', { style: { fontSize: 10, color: C.text2, wordBreak: 'break-all' } }, '🔒 ' + ((Array.isArray(task.touches) && task.touches.length) ? task.touches.join('、') : '（未声明）')),
          React.createElement('div', { style: { fontSize: 9, color: C.text2, marginTop: 2 } }, '运行中任务的 touches 由 Worker 以实际覆盖面申报（escalate→仲裁扩权）；落定后可在此修正。')) : React.createElement('div', { style: { display: 'flex', gap: 4, alignItems: 'flex-start' } },
          React.createElement('textarea', { value: draft, onChange: function (e) { setDraft(e.target.value) }, onKeyDown: function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) commit() }, placeholder: '如 src/x.mjs、src/**（每行一条或逗号分隔；空=清除声明）', rows: 2, style: { flex: 1, minWidth: 0, fontSize: 11, padding: '4px 8px', border: '1px solid ' + C.border2, borderRadius: 4, background: C.card, color: C.text, fontFamily: 'inherit', boxSizing: 'border-box', resize: 'vertical' } }),
          React.createElement('button', { onClick: commit, title: '保存 touches 声明（替换式更新；空清单=清除声明回「无锁」态）', style: { fontSize: 10, padding: '3px 10px', border: 'none', borderRadius: 4, background: C.brand, color: C_INV, cursor: 'pointer', flexShrink: 0 } }, '保存')),
        msg ? React.createElement('div', { style: { fontSize: 10, color: C.text2, marginTop: 3, wordBreak: 'break-all' } }, msg) : null)
    }

    // ===== 活跃拆解官 run 择出（task-mw0dz3ki ①）=====
    // 病根：详情页顶部跳转（canJump）要求 in-progress/verifying + claimedBy，而拆解源卡恒为
    // draft/pending 且无认领 → 顶部没有任何会话入口，用户只能翻到底部历史区才找到 🧩 按钮。
    // 本函数给出「当前活跃拆解官 run」供顶部并列入口使用，口径与 board-list decomposeBadgeOf 逐条对齐：
    //   · 末条 role='decomposer' 留档（重拆取最后一次）；
    //   · outcome='running' 且无 endedAt（已关账的不算活跃）；
    //   · 超龄守卫：at 距今 ≥ hardMin（缺省 120）分钟视为 host 重启残留——sweepZombieRuns 只扫落定卡，
    //     draft/pending 源卡的 running 留档不会被关账，不守卫会在重启后长生一个指向死会话的按钮。
    // 纯函数（只读 t.runs + Date.now()，不引用 state/C），可直接被单测从源码提取执行。
    function activeDecomposeRunOf(t) {
      if (!t || !Array.isArray(t.runs)) return null
      var last = null
      for (var i = t.runs.length - 1; i >= 0; i--) { if (t.runs[i] && t.runs[i].role === 'decomposer') { last = t.runs[i]; break } }
      if (!last || !last.id || last.outcome !== 'running' || last.endedAt) return null
      var ageMs = last.at ? (Date.now() - new Date(last.at).getTime()) : Infinity
      if (!isFinite(ageMs) || ageMs >= (last.hardMin || 120) * 60000) return null
      return last
    }

    // ===== 耗时口径（阶段2 详情页重构①·核心信息四格卡）：纯函数，只读 t 现有字段 =====
    // in-progress/verifying 读 claimedAt（当前 run 已跑时长）；verifying 无领取位时读 resolvedAt（验收已跑）；
    // resolved/archived 读 createdAt→resolvedAt 净总耗时；其余（draft/pending/blocked/cancelled）读 createdAt 存在时长。
    // 纯展示口径，与「当前动作」运行信息行（elapsedSince(claimedAt)）同源不同壳，不影响任何结算逻辑。
    function coreDurText(t) {
      if (!t) return '—'
      if ((t.status === 'in-progress' || t.status === 'verifying') && t.claimedAt) return '已跑 ' + elapsedSince(t.claimedAt)
      if (t.status === 'verifying' && t.resolvedAt) return '验收 ' + elapsedSince(t.resolvedAt)
      if (t.resolvedAt && t.createdAt) return '总耗时 ' + fmtDur(new Date(t.createdAt).getTime(), new Date(t.resolvedAt).getTime())
      return t.createdAt ? '存在 ' + elapsedSince(t.createdAt) : '—'
    }

    // ===== 分区折叠（阶段2 详情页重构③）：通用 Section 组件（受控折叠，状态由 DetailView folds 持有） =====
    // 信息层级口径：核心信息（四格卡）+ 操作区 + 当前动作默认展开；系统记录/仲裁史/执行历史(runs)/高级操作默认折叠。
    // 折叠头必须是原生 button（本文件 div+onClick 纪律归零，键盘可达 + aria-expanded 供读屏）；
    // 视觉沿用全库卡片语言（border + C.card + 圆角 8）；箭头 chevron-right 旋转 90° 指示展开态。
    function Section(props) {
      var open = props.open !== false
      var hint = typeof props.hint === 'string' ? props.hint : ''
      return React.createElement('div', { id: props.id, style: { marginBottom: 8, border: '1px solid ' + C.border, borderRadius: 8, background: C.card, overflow: 'hidden' } },
        React.createElement('button', { onClick: function () { if (props.onToggle) props.onToggle(props.k) }, 'aria-expanded': open ? 'true' : 'false', title: (open ? '收起' : '展开') + '「' + props.title + '」分区（核心信息/操作/当前动作默认展开；系统记录/仲裁史/执行历史/高级操作默认折叠）', style: { display: 'flex', alignItems: 'center', gap: 6, width: '100%', padding: '8px 12px', border: 'none', background: 'transparent', color: C.text, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' } },
          React.createElement('span', { style: { fontSize: 10, color: C.text2, display: 'inline-block', flexShrink: 0, transform: open ? 'rotate(90deg)' : 'none' } }, ic('chevron-right', 10)),
          React.createElement('span', { style: { fontSize: C.fsSub, fontWeight: 600, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, props.title),
          hint ? React.createElement('span', { style: { fontSize: C.fsAux, color: C.text2, flexShrink: 0, maxWidth: '55%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, hint) : null),
        open ? React.createElement('div', { style: { padding: '2px 12px 10px' } }, props.children) : null)
    }

    function DetailView() {
      var _R = React; var useState = _R.useState, useEffect = _R.useEffect; var task = getTask(state.detailId)
      var _a = useState(task ? task.title : ''), editTitle = _a[0], setEditTitle = _a[1]; var _b = useState(task ? task.description || '' : ''), editDesc = _b[0], setEditDesc = _b[1]; var _c = useState(false), saving = _c[0], setSaving = _c[1]; var _d = useState(state.boardMode), mode = _d[0], setMode = _d[1]
      var _e2 = useState(''), arbAnswer = _e2[0], setArbAnswer = _e2[1]; var _f2 = useState(''), interveneMsg = _f2[0], setInterveneMsg = _f2[1]; var _g2 = useState(''), actionMsg = _g2[0], setActionMsg = _g2[1]; var _h2 = useState('resume'), arbAction = _h2[0], setArbAction = _h2[1]
      // ===== 分区折叠状态（阶段2 详情页重构③④）===== 操作区/当前动作默认展开；系统记录/仲裁史/runs 默认折叠；
      // 高级操作默认折叠，但打开的卡存在活跃歧义（escalation 待裁决）时自动展开——仲裁表单收在该区，
      // 不能让待裁决的上报被折叠埋没。切卡（detailId 变化）重置回默认口径。
      // （isEscalationVisible 门禁 task-mx2nn678：resolved/archived/cancelled 落定卡的历史歧义不算活跃，
      //   不自动展开也不渲染仲裁表单——历史原文照常保留在系统记录/仲裁史分区。）
      var _y = useState(function () { return { ops: true, act: true, sys: false, arb: false, runs: false, adv: !!(task && isEscalationVisible(task)) } }), folds = _y[0], setFolds = _y[1]
      useEffect(function () { function update() { setMode(state.boardMode) }; listeners.push(update); update(); return function () { var i = listeners.indexOf(update); if (i >= 0) listeners.splice(i, 1) } }, [])
      // 已阅落账（异常驱动审视①③）：打开命中且未阅的详情页即幂等 mark-reviewed——
      // host 幂等只写一次；本轮渲染仍按「未阅」展示审视摘要区（fetchTasks 回来前不闪退）。
      useEffect(function () { var t = getTask(state.detailId); if (t && t.reviewHint && t.reviewHint.score > 0 && !t.reviewedAt) { rpc('mark-reviewed', { taskId: t.id }).then(fetchTasks).catch(function () {}) } }, [state.detailId])
      // 切卡重置折叠态（默认口径不变）；歧义上报出现时自动展开高级操作区（tskb-escalation 仲裁表单在内）
      useEffect(function () { var t = getTask(state.detailId); setFolds({ ops: true, act: true, sys: false, arb: false, runs: false, adv: !!(t && isEscalationVisible(t)) }) }, [state.detailId])
      useEffect(function () { if (task && isEscalationVisible(task)) setFolds(function (f) { return f.adv ? f : Object.assign({}, f, { adv: true }) }) }, [state.detailId, (task && task.escalation && task.escalation.at) || ''])
      if (!task) { state.detailId = null; return React.createElement('div', { style: { padding: 20, color: C.text2 } }, '任务不存在') }
      function doAction(fn) { fn().then(fetchTasks).catch(function () {}) }
      // ===== 折叠交互（阶段2 ③④）===== toggleFold 切分区；openAdv 展开高级操作并滚到锚点
      //（操作区「编辑/干预」按钮即走此通道——操作区列全生命周期操作，表单本体收在高级操作折叠区）。
      function toggleFold(k) { var nf = {}; nf[k] = !folds[k]; setFolds(Object.assign({}, folds, nf)) }
      function openAdv(anchor) {
        setFolds(Object.assign({}, folds, { adv: true }))
        // 折叠区展开是异步重渲染：下一拍再滚（与 HooksSection goArbitration 同款 scrollIntoView 口径）
        setTimeout(function () { var el = document.getElementById(anchor); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' }) }, 50)
      }
      // 恢复待办/重开（resolved·cancelled·archived 操作区主档）：与归档 tab restore 同款 confirm 门禁
      //（auto/team 模式恢复即重派，先确认防误触烧 token）；RPC 走既有 update-task resetToPending 通道。
      function doResetPending(what) {
        var wm = state.workMode || (state.teamMode ? 'team' : (state.boardMode === 'auto' ? 'auto' : 'list'))
        if (wm !== 'list') { if (!window.confirm(what + '后将按当前工作模式立即重新派发，消耗一轮 Worker+Verifier token。继续？')) return }
        doAction(function () { return rpc('update-task', { taskId: task.id, resetToPending: true }) })
      }
      function saveEdit() { setSaving(true); rpc('update-task', { taskId: task.id, title: editTitle, description: editDesc, resetToPending: true }).then(function () { setSaving(false); fetchTasks() }).catch(function () { setSaving(false) }) }
      function jumpToAgent() { if (uiWorkspaceSvc && task.claimedBy) uiWorkspaceSvc.openSession(task.claimedBy) }
      // 拆解官会话跳转（task-mw0dz3ki ①）：与 jumpToAgent 同款，只是绑定拆解 run id 而非 claimedBy
      function jumpToRun(runId) { if (uiWorkspaceSvc && runId) uiWorkspaceSvc.openSession(runId) }
      function submitArbitration() { if (!arbAnswer.trim()) return; var act = arbAction === 'hold' ? 'hold' : 'resume'; rpc('resolve-escalation', { taskId: task.id, answer: arbAnswer, action: act }).then(function (r) { setActionMsg(r && r.ok ? (act === 'hold' ? '✅ 裁决已记录，任务已挂起冻结（❄ 不参与自动派发）' : '✅ 裁决已转达，任务重新排队派发') : '⚠️ ' + ((r && r.error) || '失败')); setArbAnswer(''); setArbAction('resume'); fetchTasks() }).catch(function (e) { setActionMsg('⚠️ ' + String(e)) }) }
      function doUnfreeze() { rpc('unfreeze-task', { taskId: task.id }).then(function (r) { setActionMsg(r && r.ok ? '✅ 已解除冻结，重新进入派发池' : '⚠️ ' + ((r && r.error) || '失败')); fetchTasks() }).catch(function (e) { setActionMsg('⚠️ ' + String(e)) }) }
      function doTerminate() { rpc('terminate-agent', { taskId: task.id }).then(function (r) { setActionMsg(r && r.ok ? '⏹ 已终止 ' + (r.terminated || '') + '，任务重新排队' : '⚠️ ' + ((r && r.error) || '无活动 Agent')); fetchTasks() }).catch(function (e) { setActionMsg('⚠️ ' + String(e)) }) }
      function doDismiss() { rpc('dismiss-suspect', { taskId: task.id }).then(function () { setActionMsg('✅ 已清除卡死标记，继续观察'); fetchTasks() }).catch(function (e) { setActionMsg('⚠️ ' + String(e)) }) }
      // 手动派发（touches 文件级排他）：host 默认尊重文件锁，冲突时返回 touches-conflict；
      // 这里 confirm 列出"在等谁"后带 force:true 重发（人工越权通道：明知会并行改同一批文件）。
      // force 只在用户明确确认时加——默认调用形态与旧版一致（不带 force）。
      function doManualDispatch(role) {
        function send(force) { var a = { taskId: task.id, role: role }; if (force) a.force = true; return rpc('dispatch-task', a) }
        return send(false).then(function (r) {
          if (r && r.ok === false && r.error === 'touches-conflict') {
            var ids = Array.isArray(r.conflicts) ? r.conflicts : []
            var names = ids.map(function (id) { var t2 = getTask(id); return (t2 ? t2.title : id) + ' (' + id + ')' }).join('、')
            if (window.confirm('⚠️ 文件锁冲突：以下任务正持有同一批文件（touches 重叠；in-progress/verifying 卡持锁，状态流转到 resolved/cancelled/归档 即自动放行）：\n\n' + (names || ids.join('、')) + '\n\n强行并行可能互相覆盖改动/diff 冲突。仍要越权派发吗？')) return send(true)
            setActionMsg('⛔ 已取消派发（等文件锁释放，或调整 touches 声明）')
            return { ok: false, cancelled: true }
          }
          return r
        })
      }
      function submitIntervene() { if (!interveneMsg.trim()) return; rpc('intervene-agent', { taskId: task.id, message: interveneMsg }).then(function (r) { setActionMsg(r && r.ok ? '✅ 高优指令已插入 ' + shortId(r.agent) + ' 队首' : '⚠️ ' + ((r && r.error) || '无活动 Agent')); setInterveneMsg(''); fetchTasks() }).catch(function (e) { setActionMsg('⚠️ ' + String(e)) }) }
      var isManual = task.assignMode === 'manual'; var canJump = (task.status === 'in-progress' || task.status === 'verifying') && task.claimedBy && task.claimedBy !== state.sessionId
      // 拆解官顶部跳（task-mw0dz3ki ①）：canJump 条件（in-progress/verifying + claimedBy）对拆解源卡
      // 恒不成立，故独立择出活跃拆解 run 作并列入口；canJump 语义本身零改动。
      var decRun = activeDecomposeRunOf(task)
      var canIntervene = task.status === 'in-progress' || task.status === 'verifying'
      // ===== 无障碍·「流转到」按钮组（反馈 n-mut9rzpyc7p1）：状态流转不再只有拖拽一条路 =====
      // 合法迁移与拖拽 transition()（kernel.js）逐条对齐——host 门禁不变，失败原因 ⚠️ 回显 actionMsg 行；
      // 原生 button 元素天然键盘可达（Tab 聚焦 + Enter/Space 触发），读屏可报组名与按钮名
      var FLOW_DEF = {
        'pending': [{ to: 'in-progress', label: '▶ 开始处理', color: C.brand, tip: '领取并开始处理（待办 → 进行中）' }],
        'in-progress': [{ to: 'verifying', label: '✅ 提交验收', color: C.ok, tip: '提交验证（进行中 → 验证中），需填解决说明' }, { to: 'blocked', label: '⛔ 标记阻塞', color: C.warn, tip: '标记为阻塞（进行中 → 阻塞）' }],
        'blocked': [{ to: 'pending', label: '↩ 重投待办', color: C.brand, tip: '解除阻塞重新投放（阻塞 → 待办）' }, { to: 'in-progress', label: '▶ 开始处理', color: C.brand, tip: '领取并开始处理（阻塞 → 进行中）' }],
        'verifying': [{ to: 'resolved', label: '✔ 验收通过', color: C.ok, tip: '验收通过（验证中 → 已完成）' }, { to: 'in-progress', label: '↩ 驳回重投', color: C.err, tip: '驳回回执行中（验证中 → 进行中）' }]
      }
      var flowBtns = FLOW_DEF[task.status] || []
      // ===== 操作区·生命周期操作表（阶段2 详情页重构②）：按状态择出不同操作按钮，主/次/危险三档 =====
      // 档位视觉：primary=brand 实底（推进主线）/ok·warn 实底=发布/派发类彩色操作（沿用既有按钮配色）/
      // secondary=描边辅助（表单类入口）/danger=err 描边（与「危险操作」区同款破坏性视觉）。
      // 硬约束：全部复用既有动作函数与 RPC（saveEdit/doManualDispatch/doTerminate/doResetPending/…），
      // 零新增数据源/事件流——「编辑/干预」是展开高级操作折叠区的入口（表单本体在折叠区内），
      // 状态流转按钮仍由上方 FLOW_DEF「流转到」组承载（合法迁移与拖拽 transition() 逐条对齐，不变）。
      // draft 无「拆解」按钮：拆解官只走对话工具 task_decompose（host 无对应 HTTP RPC，GUI 不能私开通道），
      // 拆解可见性由顶部「🧩 拆解官正在拆解本卡」横幅承载。
      var OPS_TIER = {
        primary: { border: 'none', background: C.brand, color: C_INV, fontWeight: 600 },
        ok: { border: 'none', background: C.ok, color: C_INV, fontWeight: 600 },
        warn: { border: 'none', background: C.warn, color: C_INV, fontWeight: 600 },
        secondary: { border: '1px solid ' + C.border2, background: 'transparent', color: C.text2, fontWeight: 400 },
        danger: { border: '1px solid ' + C.err, background: 'transparent', color: C.err, fontWeight: 600 }
      }
      var OPS_DEF = {
        'draft': [
          { tier: 'primary', label: '保存并发布', icon: 'save', run: function () { saveEdit() }, tip: '保存标题/描述并发布（草稿 → 待办）；发布后按当前工作模式可能被立即派发' },
          { tier: 'ok', label: '发布（进入派发池）', icon: 'rocket', run: function () { doAction(function () { return rpc('update-task', { taskId: task.id, publish: true }) }) }, tip: '不改内容直接发布：草稿 → 待办，进入派发池' },
          { tier: 'secondary', label: '编辑', run: function () { openAdv('tskb-adv-edit') }, tip: '展开高级操作·编辑区（标题/描述/优先级/档位/标签/touches）' }
        ],
        'pending': [
          { tier: 'warn', label: '派发', icon: 'zap', run: function () { doAction(function () { return doManualDispatch('worker') }) }, tip: '手动派发给一次性 Worker 子代理（文件锁冲突时弹 confirm 列出持锁卡，确认后带 force 越权）' },
          { tier: 'secondary', label: '编辑', run: function () { openAdv('tskb-adv-edit') }, tip: '展开高级操作·编辑区（标题/描述/优先级/档位/标签/touches）' }
        ],
        'in-progress': [
          { tier: 'secondary', label: '干预', icon: 'message-square', run: function () { openAdv('tskb-adv-intervene') }, tip: '展开高级操作·高优干预输入（插入执行 Agent 队首，当前 step 结束即响应）' }
        ],
        'verifying': [
          { tier: 'warn', label: '派发验收（换 verifier）', icon: 'zap', gate: function () { return !task.escalation }, run: function () { doAction(function () { return doManualDispatch('verifier') }) }, tip: '手动派发给一次性 Verifier 子代理（换人重验；已挂歧义时先裁决再派）' },
          { tier: 'secondary', label: '干预', icon: 'message-square', run: function () { openAdv('tskb-adv-intervene') }, tip: '展开高级操作·高优干预输入' }
        ],
        'resolved': [
          { tier: 'primary', label: '归档', icon: 'archive', run: function () { doAction(function () { return rpc('archive-task', { taskId: task.id }) }) }, tip: '归档入历史（列表移入归档 tab，可恢复）' },
          { tier: 'secondary', label: '重开（回待办）', icon: 'refresh-cw', run: function () { doResetPending('重开') }, tip: '重置回待办重新执行（auto/team 模式恢复即重派，有 confirm 门禁）' }
        ],
        'blocked': [],
        'cancelled': [
          { tier: 'primary', label: '恢复待办', icon: 'refresh-cw', run: function () { doResetPending('恢复待办') }, tip: '已取消可恢复：重置回待办重新入池（auto/team 模式有 confirm 门禁）' }
        ],
        'archived': [
          { tier: 'primary', label: '恢复待办', icon: 'refresh-cw', run: function () { doResetPending('恢复待办') }, tip: '归档可恢复：重置回待办重新入池（与归档 tab「恢复待办」同款 confirm 门禁）' }
        ]
      }
      // in-progress 危险档：终止当前 run（与「当前动作」运行信息行同款 doTerminate；有活跃 run 才出现）
      if (task.status === 'in-progress' && task.claimedBy) OPS_DEF['in-progress'].push({ tier: 'danger', label: '终止', icon: 'stop-circle', run: function () { doTerminate() }, tip: '终止执行 Agent，任务回待办重新排队' })
      var extraOps = (OPS_DEF[task.status] || []).filter(function (o) { return !o.gate || o.gate() })
      function flowTo(to) {
        var p = null
        if (to === 'in-progress' && (task.status === 'pending' || task.status === 'blocked')) p = rpc('claim-task', { taskId: task.id })
        else if (to === 'pending' && task.status === 'blocked') p = rpc('update-task', { taskId: task.id, resetToPending: true })
        else if (to === 'verifying' && task.status === 'in-progress') { var res = window.prompt('提交验证 — 解决说明（必填）：'); if (!res) return; p = rpc('resolve-task', { taskId: task.id, status: 'verifying', resolution: res }) }
        else if (to === 'blocked' && task.status === 'in-progress') { var rs = window.prompt('阻塞原因（可选）：') || ''; p = rpc('resolve-task', { taskId: task.id, status: 'blocked', resolution: rs }) }
        else if (to === 'resolved' && task.status === 'verifying') p = rpc('verify-task', { taskId: task.id, verdict: 'approved' })
        else if (to === 'in-progress' && task.status === 'verifying') { var cm = window.prompt('驳回原因（可选）：'); p = rpc('verify-task', { taskId: task.id, verdict: 'rejected', comment: cm || '' }) }
        if (!p) return
        p.then(function (r) { if (r && r.ok === false) setActionMsg('⚠️ 流转失败：' + (r.error || '未知错误')); else setActionMsg('✅ 已流转到「' + (statusLabels[to] || to) + '」'); fetchTasks() }).catch(function (e) { setActionMsg('⚠️ ' + String(e)) })
      }
      return React.createElement('div', { style: { padding: '4px 2px' } },
        // 头部行（task-mv493xjs 巡检次生观察②）：左「← 返回看板」+ 右上显性 ✕ 关闭钮（原来只有文字链不够显性）
        React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 } },
          // 无障碍（反馈 n-mw0zzxhd3cl7 · 卡 task-mw147ony）：「← 返回看板」原为 div+onClick（role=null/tabIndex=-1，
          // 键盘不可 Tab 聚焦、Enter/Space 不激活、读屏不识别为控件）；改原生 button 后天然 Tab 可聚焦 + Enter/Space 激活
          // + 读屏报「按钮」，与旁边 ✕ 同款。视觉零变化：border:none + 透明底 + 字体族/行高 inherit 复位原生按钮皮肤，
          // 仍 11px / brand 色 / cursor:pointer；onClick 与 Esc 快捷键路径均不变。
          React.createElement('button', { onClick: function () { state.detailId = null; notify() }, title: '返回看板列表（Esc 快捷键同样可关闭详情）', style: { fontFamily: 'inherit', fontSize: 11, lineHeight: 'inherit', color: C.brand, cursor: 'pointer', border: 'none', background: 'transparent', padding: 0 } }, '← 返回看板'),
          React.createElement('button', { onClick: function () { state.detailId = null; notify() }, title: '关闭详情面板（返回看板）', style: { fontSize: 11, padding: '1px 6px', border: '1px solid ' + C.border, borderRadius: 3, background: 'transparent', color: C.text2, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', lineHeight: 1.4 } }, ic('x', 11))),
        // ===== 核心信息四格卡（阶段2 详情页重构①）：状态/优先级·档位/执行模型/耗时置顶，一眼可读 =====
        // 只读汇总（编辑入口=操作区「编辑」→高级操作·编辑区）；数据源全是既有字段（statusColors/prioLabel/
        // task.size/task.model/coreDurText），零新增采集。2×2 栅格对齐原型 prototype/ux-redesign.html .detail-core。
        (function () {
          function cell(label, value, color, tip) {
            return React.createElement('div', { title: tip || '', style: { padding: '8px 10px', background: C.nested, borderRadius: 6, minWidth: 0 } },
              React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginBottom: 2 } }, label),
              React.createElement('div', { style: { fontSize: C.fsSub, fontWeight: 700, color: color || C.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, value))
          }
          var sizeTxt = task.size ? ((task.size === 'light' ? '轻' : task.size === 'heavy' ? '重' : '标') + '（' + task.size + '）') : '标（继承）'
          // ===== 执行者类型后缀（主窗口 claim 与池 Worker 状态区分·direct 标识）=====
          // 状态格 in-progress 附执行者身份：三型（主窗口亲办/直接子代理/池 Worker）以认领位判定
          // （executorKindOf，与卡面徽章同口径）；claimedBy=主窗口 session id 时状态格直接读出
          // 「主窗口亲办」，不再默认「Worker 执行中」语义。非 in-progress / 无认领 → 空串零变化。
          var exTxt = ''
          if (task.status === 'in-progress' && task.claimedBy) {
            var ek = executorKindOf(task, state.sessionId)
            if (ek === 'self') exTxt = ' · 主窗口亲办'
            else if (ek === 'subagent') exTxt = ' · 直接子代理'
            else if (ek === 'pool') exTxt = ' · 池 Worker'
          }
          return React.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8, marginBottom: 8 } },
            cell('状态', (statusLabels[task.status] || task.status) + exTxt, statusColors[task.status] || C.text2, '当前生命周期状态（' + (statusLabels[task.status] || task.status) + '）；状态流转走下方「操作区·流转到」按钮组或拖拽卡片' + (exTxt ? '；执行中卡附执行者类型（主窗口亲办 / 直接子代理 / 池 Worker）——主窗口亲办=本会话认领直接处理，不存在池 Worker，非异常' : '')),
            cell('优先级 / 档位', (prioLabel[task.priority] || '中') + ' · ' + sizeTxt, prioColor[task.priority] || C.brand, '优先级四档（紧急/高/中/低）+ 力度档位（路由板级 laneModels 三档表定模）；调档走下方「编辑」区或 size 下拉'),
            cell('执行模型', task.model || '板级默认', C.text2, task.model ? '卡级模型特例 model=' + task.model + '（取模链最高优先；只读展示——改/删走对话 task_update）' : '无卡级特例：按档位走 laneModels 档位路由，缺省回板级 Worker/Verifier 模型'),
            cell('耗时', coreDurText(task), C.text2, '口径：执行/验收中=当前 run 已跑时长；已落定=创建→落定净总耗时；其余=存在时长。明细见「当前动作」区与执行历史'))
        })(),
        // ===== 主窗口亲办横幅（主窗口 claim 与池 Worker 状态区分·direct 标识）=====
        // claimedBy=本会话（主窗口手动 claim / pipeline=direct 亲办）时明示执行形态：不存在池
        // Worker，「无 Worker 的进行中」是亲办语义、不是异常——不再被误读成「Worker 执行中 / 派发故障」。
        // 门禁三条件：in-progress + 有认领 + executorKindOf 判 self（占位/哨兵值不亮横幅）。
        task.status === 'in-progress' && task.claimedBy && executorKindOf(task, state.sessionId) === 'self' ? React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8, padding: '5px 8px', border: '1px solid ' + C.brand, borderRadius: 6, background: 'color-mix(in srgb, ' + C.brand + ' 8%, transparent)', flexWrap: 'wrap' } },
          React.createElement('span', { style: { fontSize: 11, fontWeight: 600, color: C.brand } }, '🪟 主窗口亲办'),
          React.createElement('span', { style: { fontSize: 10, color: C.text2 } }, '本卡由主窗口会话认领直接处理' + (task.pipeline === 'direct' ? '（pipeline=direct 的预期形态）' : '（手动 claim）') + '——不存在池 Worker，「无 Worker 的进行中」不是异常；执行者类型按认领位区分：主窗口亲办 / 直接子代理 / 池 Worker'),
          React.createElement('span', { title: '认领会话即主窗口本会话：' + task.claimedBy, style: { fontSize: 10, color: C.text2, fontFamily: 'monospace', marginLeft: 'auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 160 } }, String(task.claimedBy).slice(0, 12) + '…')) : null,
        // ===== 拆解官顶部跳（task-mw0dz3ki ①，用户 2026-11-03 反馈「拆解期间看不到会话跳转」）=====
        // 只在存在活跃拆解官 run 时渲染（activeDecomposeRunOf：末条 running + 超龄守卫）：
        // 源卡 draft/pending 无 claimedBy → 顶部 canJump 恒不亮，此前唯一入口在底部历史会话区，
        // 用户拆完才翻到。此处并列一个 brand 描边按钮直跳拆解官会话；canJump 条件零改动。
        decRun ? React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8, padding: '5px 8px', border: '1px solid ' + C.brand, borderRadius: 6, background: 'color-mix(in srgb, ' + C.brand + ' 8%, transparent)', flexWrap: 'wrap' } },
          React.createElement('span', { style: { fontSize: 11, fontWeight: 600, color: C.brand } }, '🧩 拆解官正在拆解本卡'),
          React.createElement('span', { style: { fontSize: 10, color: C.text2 } }, '源卡 draft/pending 期间不派 Worker；想看拆解过程点右侧按钮，不必等落定后翻底部历史区'),
          React.createElement('button', { onClick: function () { jumpToRun(decRun.id) }, title: '打开拆解官子会话（run ' + decRun.id + (decRun.model ? ' · ' + decRun.model : '') + '）：实时查看拆解过程与提案产出', style: { fontSize: 11, padding: '4px 12px', border: '1px solid ' + C.brand, borderRadius: 4, background: 'transparent', color: C.brand, cursor: 'pointer', fontWeight: 600, marginLeft: 'auto' } }, '🧩 → 查看拆解官会话')) : null,
        React.createElement(ReviewSummary, { task: task }),
        // ===== 操作区（阶段2 详情页重构②·默认展开）：状态流转按钮组 + 生命周期操作行 + 危险操作档 =====
        // 状态流转（键盘可达的状态迁移入口，替代拖拽；无合法迁移的状态（draft/resolved 等）整块不渲染）
        // + 按生命周期择出的操作按钮（主/次/危险三档，OPS_DEF）+ 破坏性操作独立成区（视觉分层口径保留：
        // 虚线分隔 + 「危险操作」前缀 + aria-label，与历史事故 n-mv2turadjv63 误触防护一脉相承）。
        React.createElement(Section, { k: 'ops', title: '⚡ 操作', hint: '当前状态：' + (statusLabels[task.status] || task.status), open: folds.ops, onToggle: toggleFold },
          flowBtns.length > 0 ? React.createElement('div', { role: 'group', 'aria-label': '状态流转', style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginBottom: 8, padding: '5px 8px', border: '1px solid ' + C.border, borderRadius: 6, background: C.card } },
            React.createElement('span', { style: { fontSize: 10, fontWeight: 600, color: C.text2 } }, '⇄ 流转到：'),
            flowBtns.map(function (b) { return React.createElement('button', { key: b.to, onClick: function () { flowTo(b.to) }, title: b.tip, style: { fontSize: 10, padding: '3px 9px', border: '1px solid ' + b.color, borderRadius: 3, background: 'transparent', color: b.color, cursor: 'pointer', fontWeight: 600 } }, b.label) })) : null,
          // 生命周期操作行：extraOps 按状态择出（主/次/危险三档配色 OPS_TIER）；「编辑/干预」展开高级操作折叠区
          extraOps.length > 0 ? React.createElement('div', { role: 'group', 'aria-label': '生命周期操作', style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginBottom: 8, padding: '5px 8px', border: '1px solid ' + C.border, borderRadius: 6, background: C.nested } },
            React.createElement('span', { style: { fontSize: 10, fontWeight: 600, color: C.text2 } }, '操作（' + (statusLabels[task.status] || task.status) + '）：'),
            extraOps.map(function (o) { return React.createElement('button', { key: o.label, onClick: o.run, title: o.tip, style: Object.assign({ fontSize: 10, padding: '3px 9px', borderRadius: 3, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 3 }, OPS_TIER[o.tier]) }, o.icon ? [ic(o.icon, 10), ' ' + o.label] : o.label) })) : null,
          // ===== 破坏性操作区（task-mv493xjs 消歧，巡检实证 n-mv2turadjv63 误触）=====
          // 视觉分层：与上方操作按钮组（流转/生命周期操作）拉开——独立一行 + 顶部虚线分隔 + 「危险操作」
          // 前缀标签。「取消」改名「取消任务」：按表单惯例会被误读为「关面板」，实际是 task_cancel
          // 破坏性流转（confirm 确认在 kernel.cancelTask 已存在）。
          // 取消（仅草稿/待办/阻塞）语义=作废留档（可恢复）；删除=真删不可恢复，被 host 门禁拒绝时原因回显 actionMsg。
          (canCancel(task) || canDelete(task)) ? React.createElement('div', { role: 'group', 'aria-label': '危险操作', style: { display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center', marginTop: 8, paddingTop: 6, borderTop: '1px dashed ' + C.err } },
            React.createElement('span', { style: { fontSize: 9, color: C.err, fontWeight: 700, marginRight: 2, letterSpacing: 1 } }, '危险操作'),
            canCancel(task) ? React.createElement('button', { onClick: function () { cancelTask(task.id, task.title, setActionMsg) }, title: '取消任务（取消后不再派发，可在归档恢复待办）', style: { fontSize: 10, padding: '3px 8px', border: '1px solid ' + C.warn, borderRadius: 3, background: 'transparent', color: C.warn, cursor: 'pointer', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 3 } }, ic('ban', 10), '取消任务') : null,
            canDelete(task) ? React.createElement('button', { onClick: function () { deleteTask(task.id, task.title, setActionMsg) }, title: '删除任务（不可恢复；执行中请先终止，已落定请用归档）', style: { fontSize: 10, padding: '3px 8px', border: '1px solid ' + C.err, borderRadius: 3, background: 'transparent', color: C.err, cursor: 'pointer', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 3 } }, ic('trash-2', 10), '删除') : null) : null),
        // 操作回显行（流转/派发/裁决等动作的 ⚠️/✅ 结果统一落 actionMsg，紧跟操作区）
        actionMsg ? React.createElement('div', { style: { fontSize: 11, color: C.text2, marginBottom: 6 } }, actionMsg) : null,
        // 最近失败（host settle 失败路径写入 task.lastError；缺字段静默不渲染，≤2 行截断，悬停看全文）
        task.lastError ? React.createElement('div', { style: { fontSize: 11, color: C.err, marginBottom: 8, padding: '4px 8px', border: '1px solid ' + C.err, borderRadius: 6, background: 'color-mix(in srgb, ' + C.err + ' 8%, transparent)', display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden', wordBreak: 'break-all' }, title: String(task.lastError) }, '最近失败: ' + String(task.lastError)) : null,
        task.frozen ? React.createElement('div', { style: { fontSize: 11, color: C.text, marginBottom: 8, padding: '6px 8px', border: '1px solid ' + C.brand, borderRadius: 6, background: 'color-mix(in srgb, ' + C.brand + ' 8%, transparent)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
          React.createElement('span', { style: { fontWeight: 600 } }, '❄ 已冻结：不参与自动派发'),
          React.createElement('span', { style: { fontSize: 10, color: C.text2 } }, '裁决挂起' + (task.frozenAt ? '（' + ago(task.frozenAt) + '）' : '') + '，留出补 dependsOn/上下文的时间；解冻后重新入池'),
          React.createElement('button', { onClick: doUnfreeze, title: '清除冻结标记并触发派发', style: { fontSize: 10, padding: '3px 8px', border: 'none', borderRadius: 3, background: C.brand, color: C_INV, cursor: 'pointer', fontWeight: 600, marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 3 } }, ic('refresh-cw', 10), '解除冻结')) : null,
        (Array.isArray(task.waitingForTouches) && task.waitingForTouches.length) ? React.createElement('div', { style: { fontSize: 11, color: C.text, marginBottom: 8, padding: '6px 8px', border: '1px solid ' + C.warn, borderRadius: 6, background: 'color-mix(in srgb, ' + C.warn + ' 8%, transparent)' } },
          React.createElement('div', { style: { fontWeight: 600, marginBottom: 2 } }, '🔒 等文件锁释放：暂不自动派发'),
          React.createElement('div', { style: { fontSize: 10, color: C.text2, marginBottom: 4 } }, '本任务声明的 touches 与以下进行中任务重叠（同一批文件并行改会互踩）；它们提交验收/完成后自动派发。'),
          React.createElement('div', { style: { fontSize: 10, display: 'flex', flexWrap: 'wrap', gap: 5 } }, task.waitingForTouches.map(function (id) { var t2 = getTask(id); return React.createElement('span', { key: id, onClick: function () { if (t2) { state.detailId = id; notify() } }, title: t2 ? (t2.title + ' (' + id + ')') : id, style: { padding: '1px 5px', borderRadius: 3, background: C.nested, border: '1px solid ' + C.border, color: t2 ? C.brand : C.text2, cursor: t2 ? 'pointer' : 'default' } }, (t2 ? t2.title.slice(0, 20) : shortId(id)) + ' · ' + shortId(id)) })),
          Array.isArray(task.touches) && task.touches.length ? React.createElement('div', { style: { fontSize: 10, color: C.text2, marginTop: 4 } }, '本任务 touches: ' + task.touches.join('、')) : null) : null,
        // 起草 lint（task.lintWarnings[]，host 建卡/更新卡现算落盘，get-tasks 透出）：
        // 四规则软警告（粒度过粗/双仓库歧义/缺验收/标题缺动词或描述空）随卡展示，缺字段/空数组整块不渲染（老卡零影响）。
        Array.isArray(task.lintWarnings) && task.lintWarnings.length ? React.createElement('div', { style: { fontSize: 11, color: C.text, marginBottom: 6, padding: '5px 8px', border: '1px solid ' + C.warn, borderRadius: 6, background: 'color-mix(in srgb, ' + C.warn + ' 8%, transparent)' } },
          task.lintWarnings.map(function (w, i) { return React.createElement('div', { key: i, style: { fontSize: 10, color: C.text2, lineHeight: 1.6, display: 'flex', alignItems: 'flex-start', gap: 4 } }, React.createElement('span', { style: { flexShrink: 0 } }, '⚠️'), React.createElement('span', null, w)) })) : null,
        // ===== 当前动作区（阶段2 详情页重构③·默认展开）：实时动作脉冲 + 运行信息行 =====
        // 两块按既有门禁渲染（activity 仅 in-progress/verifying；运行信息仅 in-progress+claimedBy），
        // 都缺席时整区不渲染（draft/pending 卡零 DOM 变化）。
        (function () {
          var act = (task.status === 'in-progress' || task.status === 'verifying') && state.activity[task.id] ? React.createElement('div', { style: { fontSize: 10, color: C.brand, padding: '4px 8px', background: C.nested, borderRadius: 4, display: 'flex', alignItems: 'center', gap: 4, animation: 'tskb-pulse 2s ease-in-out infinite', marginBottom: 6 } }, ic('activity', 10), React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, '当前动作: ' + state.activity[task.id])) : null
          // ===== 运行信息行分型（主窗口 claim 与池 Worker 状态区分·direct 标识）=====
          // 亲办卡（claimedBy=本会话）不再按「子代理会话」口径渲染——主窗口本会话不在子代理列表，
          // 「子会话 id：对应子代理列表同名条目」对亲办是误导；改示「认领会话: …（主窗口本会话 · 亲办）」。
          // 池 Worker/直接子代理/派发在途维持原行（'子会话 id' 字面量与终止按钮原样——既有断言口径
          // 零回归），仅前插执行者类型芯片区分三型（🪟 亲办 / 🤖 直接子代理 / ⚡ 池 Worker）。
          var exKind = task.status === 'in-progress' && task.claimedBy ? executorKindOf(task, state.sessionId) : null
          var run = task.status === 'in-progress' && task.claimedBy ? React.createElement('div', { style: { fontSize: 10, color: C.text2, padding: '5px 8px', background: C.nested, borderRadius: 4, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            exKind === 'self' ? React.createElement('span', { style: { color: C.brand, fontWeight: 700, whiteSpace: 'nowrap' } }, '🪟 主窗口亲办') : null,
            exKind === 'subagent' ? React.createElement('span', { style: { color: C.brand, fontWeight: 700, whiteSpace: 'nowrap' } }, '🤖 直接子代理') : null,
            exKind === 'pool' ? React.createElement('span', { style: { color: C.text2, fontWeight: 700, whiteSpace: 'nowrap' } }, '⚡ 池 Worker') : null,
            ic('activity', 10),
            React.createElement('span', null, '已运行 ' + elapsedSince(task.claimedAt) + '（软超时 ' + state.softTimeoutMin + ' 分提醒 · 硬超时 ' + state.hardTimeoutMin + ' 分自动终止）'),
            elapsedMin(task.claimedAt) > state.softTimeoutMin ? React.createElement('span', { style: { color: C.warn, fontWeight: 600 } }, '⏱ 已超软超时') : null,
            exKind === 'self'
              ? React.createElement('span', { title: '认领会话即主窗口本会话（' + task.claimedBy + '）：亲办非子代理——不在子代理列表，「无 Worker 的进行中」是亲办语义、不是异常', style: { fontSize: 10, color: C.text2, fontFamily: 'monospace', wordBreak: 'break-all', flexBasis: '100%' } }, '认领会话: ' + task.claimedBy + '（主窗口本会话 · 亲办，非子代理）')
              : React.createElement('span', { title: '当前活跃 run 的子会话 id（continuable 即 childId）；终止前先到子代理列表核对该 id 的同名条目，避免误杀别的合法 Worker', style: { fontSize: 10, color: C.text2, fontFamily: 'monospace', wordBreak: 'break-all', flexBasis: '100%' } }, '子会话 id: ' + task.claimedBy + '（对应子代理列表同名条目）'),
            React.createElement('button', { onClick: doTerminate, title: '终止该执行 Agent，任务回 pending 重新排队', style: { fontSize: 10, padding: '2px 8px', border: '1px solid ' + C.err, borderRadius: 3, background: 'transparent', color: C.err, cursor: 'pointer', marginLeft: 'auto' } }, '⏹ 立即终止')) : null
          if (!act && !run) return null
          return React.createElement(Section, { k: 'act', title: '📡 当前动作', hint: state.activity[task.id] ? String(state.activity[task.id]).slice(0, 30) : (task.claimedBy ? (exKind === 'self' ? '主窗口亲办' : '执行中') : (statusLabels[task.status] || task.status)), open: folds.act, onToggle: toggleFold }, act, run)
        })(),
        task.stuckSince ? React.createElement('div', { style: { marginBottom: 8, padding: '8px 10px', border: '1px solid ' + C.warn, borderRadius: 6, background: 'color-mix(in srgb, ' + C.warn + ' 8%, transparent)' } },
          React.createElement('div', { style: { fontSize: 12, fontWeight: 700, color: C.warn, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 } }, ic('alert-triangle', 13), '执行 Agent 疑似卡顿'),
          React.createElement('div', { style: { fontSize: 11, color: C.text, marginBottom: 6 } }, '标记于 ' + ago(task.stuckSince) + '（assistant 帧静默 ≥2 分钟（120s），仅标卡不终止，裁决权交主窗口/用户；静默 ≥10 分钟（600s）将由看门狗判死并按模型面故障结算重派）。你可以查看其会话后决定：'),
          React.createElement('div', { style: { display: 'flex', gap: 6 } },
            React.createElement('button', { onClick: doTerminate, style: { fontSize: 11, padding: '4px 12px', border: 'none', borderRadius: 4, background: C.err, color: C_INV, cursor: 'pointer', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 } }, ic('stop-circle', 12), '终止任务（重新排队）'),
            React.createElement('button', { onClick: doDismiss, style: { fontSize: 11, padding: '4px 12px', border: '1px solid ' + C.border, borderRadius: 4, background: 'transparent', color: C.text2, cursor: 'pointer' } }, '继续观察'),
            canJump ? React.createElement('button', { onClick: jumpToAgent, style: { fontSize: 11, padding: '4px 12px', border: '1px solid ' + C.brand, borderRadius: 4, background: 'transparent', color: C.brand, cursor: 'pointer' } }, '→ 查看会话') : null)) : null,
        // ===== 高级操作区（阶段2 详情页重构④·默认折叠）：仲裁 / 干预 / 手动派发 / 跳转 / 编辑 =====
        // 低频强操作收进折叠区，解决详情页被系统区淹没的问题；操作区按生命周期列出的「编辑/干预」
        // 按钮走 openAdv 展开本区并滚到对应锚点。活跃歧义（isEscalationVisible）时本区自动展开——仲裁表单在内，
        // 待裁决的上报不能被折叠埋没（hooks 失败「前往裁决」的锚点 tskb-escalation 也落在此区）；
        // 落定卡（resolved/archived/cancelled）的历史歧义不渲染表单（task-mx2nn678）。
        React.createElement(Section, { k: 'adv', title: '⚙ 高级操作', hint: '仲裁 · 干预 · 手动派发 · 跳转 · 编辑', open: folds.adv, onToggle: toggleFold },
        isEscalationVisible(task) ? React.createElement('div', { id: 'tskb-escalation', style: { marginBottom: 8, padding: '8px 10px', border: '1px solid ' + C.err, borderRadius: 6, background: 'color-mix(in srgb, ' + C.err + ' 8%, transparent)' } },
          React.createElement('div', { style: { fontSize: 12, fontWeight: 700, color: C.err, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 } }, ic('alert-triangle', 13), 'Worker 上报歧义 — 等待主窗口裁决'),
          React.createElement('div', { style: { fontSize: 11, color: C.text, marginBottom: 6, whiteSpace: 'pre-wrap', maxHeight: 160, overflowY: 'auto' } }, task.escalation.question),
          React.createElement('div', { style: { fontSize: 10, color: C.text2, marginBottom: 6 } }, '上报于 ' + ago(task.escalation.at) + ' · ' + (task.escalation.by || '')),
          React.createElement('textarea', { value: arbAnswer, onChange: function (e) { setArbAnswer(e.target.value) }, rows: 2, placeholder: '输入裁决指示，将直接转达给原 Worker（保有上下文）…', style: { width: '100%', fontSize: 11, padding: '5px 8px', marginBottom: 4, border: '1px solid ' + C.err, borderRadius: 4, background: C.card, color: C.text, resize: 'vertical', boxSizing: 'border-box', fontFamily: 'inherit' } }),
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            React.createElement('select', { value: arbAction, onChange: function (e) { setArbAction(e.target.value) }, title: '裁决后任务去向：重新派发=立即回派发池；挂起冻结=不参与自动派发，留出补 dependsOn/上下文的时间', style: { fontSize: 10, padding: '4px 4px', border: '1px solid ' + C.err, borderRadius: 4, background: C.card, color: C.text } },
              React.createElement('option', { value: 'resume' }, '裁决后：重新派发'),
              React.createElement('option', { value: 'hold' }, '裁决后：挂起冻结 ❄')),
            React.createElement('button', { onClick: submitArbitration, disabled: !arbAnswer.trim(), style: { fontSize: 11, padding: '4px 12px', border: 'none', borderRadius: 4, background: C.err, color: C_INV, cursor: 'pointer', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 } }, ic('scale', 12), '提交裁决'),
            arbAction === 'hold' ? React.createElement('span', { style: { fontSize: 10, color: C.text2 } }, '冻结后不参与自动派发，补完上下文可在详情页「解除冻结」放行') : null)) : null,
        canIntervene ? React.createElement('div', { id: 'tskb-adv-intervene', style: { marginTop: 8, padding: '6px 8px', border: '1px dashed ' + C.warn, borderRadius: 6 } },
          React.createElement('div', { style: { fontSize: 11, fontWeight: 600, color: C.warn, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 } }, ic('zap', 11), '高优先级介入（插入执行 Agent 队首）'),
          React.createElement('div', { style: { display: 'flex', gap: 4 } },
            React.createElement('input', { value: interveneMsg, onChange: function (e) { setInterveneMsg(e.target.value) }, onKeyDown: function (e) { if (e.key === 'Enter') submitIntervene() }, placeholder: '给执行中的 Agent 下达高优指令…', style: { flex: 1, fontSize: 11, padding: '4px 8px', border: '1px solid ' + C.border2, borderRadius: 4, background: C.card, color: C.text } }),
            React.createElement('button', { onClick: submitIntervene, disabled: !interveneMsg.trim(), style: { fontSize: 11, padding: '4px 10px', border: 'none', borderRadius: 4, background: C.warn, color: C_INV, cursor: 'pointer', fontWeight: 600 } }, '介入'))) : null,
        // 手动派发 / 终止子区：按钮与操作区生命周期操作行同一动作函数（doManualDispatch/doTerminate），
        // 此处为高级通道（附文件锁越权说明）；门禁口径不变——派发仅 pending、派发验收仅 verifying 且无歧义、
        // 终止仅 in-progress 且有活跃 run。
        (task.status === 'pending' || (task.status === 'verifying' && !task.escalation) || (task.status === 'in-progress' && task.claimedBy)) ? React.createElement('div', { style: { marginTop: 8, padding: '6px 8px', border: '1px dashed ' + C.warn, borderRadius: 6 } },
          React.createElement('div', { style: { fontSize: 11, fontWeight: 600, color: C.warn, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 } }, ic('zap', 11), '手动派发 / 终止'),
          React.createElement('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap' } },
            task.status === 'pending' ? React.createElement('button', { onClick: function () { doAction(function () { return doManualDispatch('worker') }) }, title: '手动派发给一次性 Worker 子代理', style: { fontSize: 10, padding: '3px 8px', border: 'none', borderRadius: 3, background: C.warn, color: C_INV, cursor: 'pointer', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 3 } }, ic('zap', 10), '派发') : null,
            task.status === 'verifying' && !task.escalation ? React.createElement('button', { onClick: function () { doAction(function () { return doManualDispatch('verifier') }) }, title: '手动派发给一次性 Verifier 子代理', style: { fontSize: 10, padding: '3px 8px', border: 'none', borderRadius: 3, background: C.warn, color: C_INV, cursor: 'pointer', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 3 } }, ic('zap', 10), '派发验收') : null,
            task.status === 'in-progress' && task.claimedBy ? React.createElement('button', { onClick: doTerminate, title: '终止该执行 Agent，任务回 pending 重新排队', style: { fontSize: 10, padding: '3px 8px', border: '1px solid ' + C.err, borderRadius: 3, background: 'transparent', color: C.err, cursor: 'pointer', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 3 } }, ic('stop-circle', 10), '终止当前 run') : null),
          React.createElement('div', { style: { fontSize: 10, color: C.text2, marginTop: 4, lineHeight: 1.6 } }, '文件锁冲突时弹 confirm 列出持锁卡（in-progress/verifying 卡持锁，落定即放行），确认后带 force:true 越权派发；终止=停掉执行 Agent 回待办重排。与操作区同名按钮同一动作，此处附完整口径说明。')) : null,
        // 跳转子区：Worker/Verifier 会话（canJump 口径零改动）+ 拆解官会话（顶部横幅的折叠区副本）
        (canJump || decRun) ? React.createElement('div', { style: { marginTop: 8, padding: '6px 8px', border: '1px dashed ' + C.border, borderRadius: 6 } },
          React.createElement('div', { style: { fontSize: 11, fontWeight: 600, color: C.text2, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 } }, ic('bot', 11), '跳转（子会话）'),
          React.createElement('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap' } },
            canJump ? React.createElement('button', { onClick: jumpToAgent, title: '打开当前执行/验收 Agent 的子会话（' + task.claimedBy + '）', style: { fontSize: 10, padding: '3px 8px', border: '1px solid ' + C.brand, borderRadius: 3, background: 'transparent', color: C.brand, cursor: 'pointer', fontWeight: 600 } }, '→ Worker 会话') : null,
            decRun ? React.createElement('button', { onClick: function () { jumpToRun(decRun.id) }, title: '打开拆解官子会话（run ' + decRun.id + '）：实时查看拆解过程与提案产出', style: { fontSize: 10, padding: '3px 8px', border: '1px solid ' + C.brand, borderRadius: 3, background: 'transparent', color: C.brand, cursor: 'pointer', fontWeight: 600 } }, '🧩 拆解官会话') : null)) : null,
        // 编辑子区（tskb-adv-edit）：标题/描述/优先级/档位/模型徽标/管线/标签/touches/保存——原散落控件收拢
        React.createElement('div', { id: 'tskb-adv-edit', style: { marginTop: 8 } },
          React.createElement('div', { style: { fontSize: 11, fontWeight: 600, color: C.text2, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 } }, ic('file-text', 11), '编辑（标题 / 描述 / 属性 / 标签 / touches）'),
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8, flexWrap: 'wrap' } }, React.createElement('select', { value: task.priority || 'medium', onChange: function (e) { rpc('update-task', { taskId: task.id, priority: e.target.value }).then(fetchTasks).catch(function () {}) }, title: '优先级（四档：紧急/高/中/低）', style: { fontSize: 10, padding: '1px 4px', border: '1px solid ' + C.border, borderRadius: 3, background: C.card, color: (prioColor[task.priority] || prioColor.low), fontWeight: 600 } }, ['critical', 'high', 'medium', 'low'].map(function (p) { return React.createElement('option', { key: p, value: p }, prioLabel[p] + '（' + p + '）') })), React.createElement('span', { style: { fontSize: 11, padding: '1px 8px', borderRadius: 3, background: C.nested, color: C.text } }, statusLabels[task.status] || task.status), React.createElement('select', { value: task.size || (state.teamMode ? 'standard' : ''), onChange: function (e) { rpc('update-task', { taskId: task.id, size: e.target.value }).then(fetchTasks).catch(function () {}) }, title: '力度档位（路由板级 laneModels 三档表定模）：轻=单点小改/文档/配置，标=常规模块改动，重=跨模块/高风险' + (state.teamMode ? '；Team 板硬闸必填，不可调回继承' : '；继承=清除 size 回标档语义'), style: { fontSize: 10, padding: '1px 4px', border: '1px solid ' + C.border, borderRadius: 3, background: C.card, color: C.brand, fontWeight: 600 } }, (state.teamMode ? [] : [React.createElement('option', { key: '', value: '' }, '继承（标）')]).concat([['light', '轻（light）'], ['standard', '标（standard）'], ['heavy', '重（heavy）']].map(function (s) { return React.createElement('option', { key: s[0], value: s[0] }, s[1]) }))), task.model ? React.createElement('span', { style: { fontSize: 9, padding: '1px 6px', borderRadius: 3, background: 'color-mix(in srgb, ' + C.warn + ' 18%, transparent)', color: C.warn, fontWeight: 700, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: '卡级模型特例 model=' + task.model + '（取模链最高优先；只读展示——改/删走对话 task_update，v1 不做 GUI 编辑）' }, '🎯 ' + task.model) : null, React.createElement('select', { value: task.pipeline || 'full', onChange: function (e) { rpc('update-task', { taskId: task.id, pipeline: e.target.value }).then(fetchTasks).catch(function () {}) }, title: '管线档位', style: { fontSize: 10, padding: '1px 4px', border: '1px solid ' + C.border, borderRadius: 3, background: C.card, color: C.text2 } }, React.createElement('option', { value: 'full' }, '全流程（执行+验证）'), React.createElement('option', { value: 'work' }, '免验证（只做不验）'), React.createElement('option', { value: 'direct' }, '主窗口处理')), task.pipelineAuto ? React.createElement('span', { style: { fontSize: 9, color: C.text2 }, title: '由规则自动分类，可手动覆盖' }, 'auto') : null, isManual ? React.createElement('span', { style: { fontSize: 10, color: C.text2, display: 'inline-flex', alignItems: 'center', gap: 2 } }, ic('user', 10), '手动派发') : null),
          React.createElement(PipelineEditor, { key: task.id + '|pipeline', task: task }),
          React.createElement(TagsEditor, { key: task.id, task: task }),
          React.createElement(TouchesEditor, { key: task.id + '|touches', task: task }),
        React.createElement('input', { value: editTitle, onChange: function (e) { setEditTitle(e.target.value) }, style: { width: '100%', fontSize: 13, fontWeight: 600, padding: '4px 6px', marginBottom: 6, border: '1px solid ' + C.border2, borderRadius: 4, background: C.card, color: C.text, boxSizing: 'border-box' } }),
        React.createElement('div', { style: { fontSize: 10, color: C.text2, marginBottom: 8, lineHeight: 1.7 } }, React.createElement('div', null, 'ID: ' + task.id), React.createElement('div', null, '创建: ' + fmtTime(task.createdAt) + '（' + ago(task.createdAt) + '）'), task.claimedBy ? React.createElement('div', null, '领取人: ', React.createElement(ActorLink, { id: task.claimedBy }), ' · ' + ago(task.claimedAt)) : null, task.resolvedAt ? React.createElement('div', null, '提交: ' + fmtTime(task.resolvedAt)) : null, task.verifiedAt ? React.createElement('div', null, '验收: ' + fmtTime(task.verifiedAt) + ' by ', React.createElement(ActorLink, { id: task.verifiedBy })) : null),
        React.createElement('div', { style: { fontSize: 11, fontWeight: 600, color: C.text2, marginBottom: 3 } }, '任务描述'),
        React.createElement('textarea', { value: editDesc, onChange: function (e) { setEditDesc(e.target.value) }, rows: 3, style: { width: '100%', fontSize: 12, padding: '6px 8px', marginBottom: 6, border: '1px solid ' + C.border2, borderRadius: 4, background: C.card, color: C.text, resize: 'vertical', boxSizing: 'border-box', fontFamily: 'inherit' } }),
        task.context && task.context.instructions ? React.createElement('div', { style: { fontSize: 11, color: C.text2, marginBottom: 6, padding: '4px 6px', background: C.nested, borderRadius: 4 } }, '指引: ' + task.context.instructions) : null,
        // ===== 调研注入清单（调研门禁·详情侧，与卡片「⚠️ 无调研」徽章同口径）=====
        // 一行汇总派发时注入给 Worker/Verifier 的调研上下文：files 数量 + basename 清单（悬停看完整路径）、
        // notes 字数统计（悬停看原文，超 500 字截断标注）；两者皆空 → 明示「无调研注入」。
        // context 缺省兼容：老任务无 context 对象按空处理——同样亮出空态，这是预期（立单质量问责）。
        // 行风格对齐上方「最近失败」行（border + color-mix 淡底）：空态 warn 黄调，有内容走中性 nested。
        (function () {
          var cx = task.context || {}
          var files = Array.isArray(cx.files) ? cx.files : []
          var notes = typeof cx.notes === 'string' ? cx.notes : ''
          var empty = files.length === 0 && notes.trim().length === 0
          var parts = []
          if (files.length) parts.push(files.length + ' 个文件（' + files.map(function (f) { return actBase(f) }).join('、') + '）')
          if (notes.trim()) parts.push('调研笔记 ' + notes.length + ' 字')
          var tip = empty ? '本任务未附调研上下文，Worker 需自行定位——建议补 contextFiles/contextNotes'
            : (files.length ? '完整路径：\n' + files.join('\n') : '') + (notes.trim() ? (files.length ? '\n\n' : '') + '调研笔记原文：\n' + (notes.length > 500 ? notes.slice(0, 500) + '…（共 ' + notes.length + ' 字）' : notes) : '')
          return React.createElement('div', { style: { fontSize: 11, marginBottom: 8, padding: '4px 8px', border: '1px solid ' + (empty ? C.warn : C.border), borderRadius: 6, background: empty ? 'color-mix(in srgb, ' + C.warn + ' 8%, transparent)' : C.nested, color: empty ? C.warn : C.text2, wordBreak: 'break-word' }, title: tip },
            '📎 调研注入: ' + (empty ? '无调研注入——Worker 需自行定位，建议补 contextFiles/contextNotes' : parts.join(' · ')))
        })(),
        // 保存按钮（编辑区收尾；草稿态语义=保存并发布——发布预警 title，巡检 n-muyi5yfec8m0）
        React.createElement('button', { onClick: saveEdit, disabled: saving, title: task.status === 'draft' ? '发布后按当前工作模式可能被立即派发' : '保存并重置为待办', style: { fontSize: 10, padding: '3px 8px', border: 'none', borderRadius: 3, background: C.brand, color: C_INV, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 3 } }, saving ? '保存中…' : [ic('save', 10), task.status === 'draft' ? ' 保存并发布' : ' 保存并重置']))),
        React.createElement(FamilySection, { task: task }),
        // Hooks 区（史诗可选点位）：key=task.id 保证切换任务时重挂，编辑缓冲不串卡
        React.createElement(HooksSection, { key: task.id, task: task }),
        React.createElement(DepsSection, { task: task }),
        task.acceptance ? React.createElement('div', { style: { fontSize: 11, color: C.text, marginBottom: 6, padding: '5px 8px', background: C.nested, borderRadius: 4, borderLeft: '2px solid ' + C.ok, fontFamily: 'monospace', display: 'flex', alignItems: 'center', gap: 4 } }, ic('flask-conical', 11), '硬性验收: ' + task.acceptance) : null,
        task.resolution ? React.createElement('div', { style: { fontSize: 11, color: C.text, marginBottom: 6, padding: '5px 8px', background: C.nested, borderRadius: 4, borderLeft: '2px solid ' + C.warn, maxHeight: 120, overflowY: 'auto', whiteSpace: 'pre-wrap' } }, '📝 ' + task.resolution) : null,
        task.deliverable ? React.createElement('div', { style: { marginBottom: 8, padding: '6px 8px', border: '1px solid ' + C.border, borderRadius: 6, background: C.card } },
          React.createElement('div', { style: { fontSize: 11, fontWeight: 700, color: C.brand, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 } }, ic('package', 12), '交付报告 · ' + (task.deliverable.by || '') + ' · ' + ago(task.deliverable.at)),
          React.createElement('div', { style: { fontSize: 11, color: C.text, marginBottom: 4, whiteSpace: 'pre-wrap' } }, task.deliverable.summary || '(无开发描述)'),
          task.deliverable.changes ? React.createElement('div', { style: { marginTop: 4 } }, React.createElement('div', { style: { fontSize: 10, fontWeight: 600, color: C.text2 } }, '改动清单'), React.createElement('div', { style: { fontSize: 10, color: C.text2, whiteSpace: 'pre-wrap', maxHeight: 100, overflowY: 'auto' } }, task.deliverable.changes)) : null,
          task.deliverable.selfTest ? React.createElement('div', { style: { marginTop: 4 } }, React.createElement('div', { style: { fontSize: 10, fontWeight: 600, color: C.text2 } }, '自测情况'), React.createElement('div', { style: { fontSize: 10, color: C.text2, whiteSpace: 'pre-wrap', maxHeight: 100, overflowY: 'auto' } }, task.deliverable.selfTest)) : null) : null,
        task.verification ? React.createElement('div', { style: { marginBottom: 8, padding: '6px 8px', border: '1px solid ' + (task.verification.verdict === 'approved' ? C.ok : C.err), borderRadius: 6, background: C.card } },
          React.createElement('div', { style: { fontSize: 11, fontWeight: 700, color: task.verification.verdict === 'approved' ? C.ok : C.err, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 } }, ic(task.verification.verdict === 'approved' ? 'clipboard-check' : 'clipboard-x', 12), (task.verification.verdict === 'approved' ? '验收通过' : '验收驳回') + ' · ' + (task.verification.by || '') + ' · ' + ago(task.verification.at)),
          React.createElement('div', { style: { fontSize: 11, color: C.text, marginBottom: 4, whiteSpace: 'pre-wrap' } }, task.verification.summary || '(无测试概要)'),
          task.verification.checks ? React.createElement('div', { style: { marginTop: 4 } }, React.createElement('div', { style: { fontSize: 10, fontWeight: 600, color: C.text2 } }, '核对项'), React.createElement('div', { style: { fontSize: 10, color: C.text2, whiteSpace: 'pre-wrap', maxHeight: 120, overflowY: 'auto' } }, task.verification.checks)) : null,
          // ===== 自测指南块（task-muxyyvg0）：双门禁——板级开关 verifyUserGuide 关 / 未挂 userTest 字段，
          // 任一整块不渲染。tier 徽章三档配色：ui 绿（界面可操作）/ metric 蓝（看指标变化）/ internal 灰（纯内部）。
          task.verification.userTest && state.verifyUserGuide !== false ? (function () {
            var ut = task.verification.userTest
            var tierMeta = ut.tier === 'ui' ? { c: C.ok, label: 'UI 可操作' } : (ut.tier === 'metric' ? { c: C.brand, label: '看指标' } : { c: C.text2, label: '纯内部' })
            return React.createElement('div', { style: { marginTop: 6, padding: '5px 8px', background: C.nested, borderRadius: 4 } },
              React.createElement('div', { style: { fontSize: 10, fontWeight: 600, color: C.text2, marginBottom: 3, display: 'flex', alignItems: 'center', gap: 5 } },
                '📋 自测指南',
                React.createElement('span', { style: { fontSize: 9, padding: '0 5px', borderRadius: 3, background: tierMeta.c, color: C_INV, fontWeight: 700 }, title: 'tier=' + (ut.tier || 'internal') + '（ui=界面可操作 / metric=看指标变化 / internal=纯内部无用户可感知面）' }, tierMeta.label)),
              ut.gist ? React.createElement('div', { style: { fontSize: 11, color: C.text, marginBottom: 3 } }, ut.gist) : null,
              ut.steps && ut.steps.length ? React.createElement('div', { style: { fontSize: 10, color: C.text, marginBottom: 3 } }, ut.steps.map(function (s, i) { return React.createElement('div', { key: i, style: { marginBottom: 1 } }, (i + 1) + '. ' + s) })) : null,
              ut.expect ? React.createElement('div', { style: { fontSize: 10, color: C.text2 } }, '预期：' + ut.expect) : null)
          })() : null) : null,
        // ===== 迟到 Verifier 结论块（验收时序三洞 ③）：verifier 结论落到已落定卡后的留痕展示 =====
        // 主窗口抢批/归档早于 Verifier 结算时，其独立结论落 t.lateVerdict 而非静默丢弃——此处整块展示
        // （verdict/summary/checks + note 说明 + 时间来源），与上方正常 verification 块并列可对照。
        task.lateVerdict ? React.createElement('div', { style: { marginBottom: 8, padding: '6px 8px', border: '1px solid ' + (task.lateVerdict.verdict === 'approved' ? C.ok : C.err), borderRadius: 6, background: 'color-mix(in srgb, ' + (task.lateVerdict.verdict === 'approved' ? C.ok : C.err) + ' 8%, transparent)' } },
          React.createElement('div', { style: { fontSize: 11, fontWeight: 700, color: task.lateVerdict.verdict === 'approved' ? C.ok : C.err, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 } }, ic('alert-triangle', 12), '迟到 Verifier 结论 · ' + (task.lateVerdict.by || '') + ' · ' + ago(task.lateVerdict.at)),
          React.createElement('div', { style: { fontSize: 10, color: C.text2, marginBottom: 4 } }, String(task.lateVerdict.note || '')),
          React.createElement('div', { style: { fontSize: 11, color: C.text, marginBottom: 4, whiteSpace: 'pre-wrap' } }, (task.lateVerdict.verdict === 'approved' ? '验收通过' : '验收驳回') + (task.lateVerdict.summary ? '：' + task.lateVerdict.summary : '')),
          task.lateVerdict.checks ? React.createElement('div', { style: { marginTop: 4 } }, React.createElement('div', { style: { fontSize: 10, fontWeight: 600, color: C.text2 } }, '核对项'), React.createElement('div', { style: { fontSize: 10, color: C.text2, whiteSpace: 'pre-wrap', maxHeight: 120, overflowY: 'auto' } }, task.lateVerdict.checks)) : null) : null,
        // ===== 仲裁史（阶段2 详情页重构③·默认折叠）：裁决对话消息流（上报/裁决/介入/进展/候选教训） =====
        // 高频信息上移后，消息流整段折叠收起；有内容才渲染（空卡零 DOM）。
        (Array.isArray(task.messages) && task.messages.length) ? React.createElement(Section, { k: 'arb', title: '⚖ 仲裁史 · 裁决对话', hint: task.messages.length + ' 条', open: folds.arb, onToggle: toggleFold },
          React.createElement(MsgThread, { messages: task.messages, taskId: task.id })) : null,
        // ===== 系统记录（阶段2 详情页重构③·默认折叠）：流转轨迹（状态迁移审计行，actor+时间+备注） =====
        Array.isArray(task.history) && task.history.length > 0 ? React.createElement(Section, { k: 'sys', title: '🗂 系统记录 · 流转轨迹', hint: task.history.length + ' 条', open: folds.sys, onToggle: toggleFold },
          React.createElement('div', { style: { fontSize: 10, color: C.text2, padding: '4px 6px', background: C.nested, borderRadius: 4 } }, task.history.map(function (h, i) { return React.createElement('div', { key: i, style: { marginBottom: 2 } }, React.createElement('span', { style: { color: C.brand } }, statusLabels[h.to] || h.to), ' · ' + ago(h.timestamp) + ' · ', React.createElement(ActorLink, { id: h.actor }), h.note ? ' · ' + h.note : '') }))) : null,
        // （破坏性操作区已上移至「操作区」末档——虚线分隔/「危险操作」前缀/aria-label 视觉分层口径原样保留）
        (function () {
          // 历史会话：无论任务处于哪个阶段都完整列出（Worker 各次 + Verifier 各次 + 拆解官各次）
          var runs = historyRuns(task)
          if (!runs.length) return null
          // 拆解官可见性（task-mvomad6c ③）：decomposer 角色标签 🧩（此前 fallback 进 worker 桶被误标 W）。
          var roleMeta = { worker: { label: 'W', color: C.brand, tip: 'Worker' }, verifier: { label: 'V', color: C.warn, tip: 'Verifier' }, decomposer: { label: '🧩', color: C.brand, tip: '拆解官' } }
          // 序数按角色分桶：W/V 序号与旧口径逐字一致（未知角色如 hook 仍计 Worker 桶，与 fallback 标签同桶）；
          // decomposer 独立编号（🧩 #1 #2…重拆次数一眼可读）。
          var seqN = {}
          // ===== 执行历史（阶段2 详情页重构③·默认折叠）：Worker/Verifier/拆解官全部会话（含重试/续跑） =====
          return React.createElement(Section, { k: 'runs', title: '👥 执行历史（runs）', hint: runs.length + ' 条 · 点击跳转', open: folds.runs, onToggle: toggleFold },
            React.createElement('div', { style: { padding: '6px 8px', background: C.nested, borderRadius: 6 } },
            React.createElement('div', { style: { fontSize: 10, fontWeight: 600, color: C.text2, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 } }, ic('users', 10), '历史会话（点击跳转查看，含全部重试）'),
            React.createElement('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
              runs.map(function (r, i) {
                var rm = roleMeta[r.role] || roleMeta.worker
                var seqKey = roleMeta[r.role] ? r.role : 'worker'
                seqN[seqKey] = (seqN[seqKey] || 0) + 1; var seq = seqN[seqKey]
                // 拆解官在跑高亮：源卡不动卡面状态（无 claimedBy/verifierRun 可比对），以留档 running 未关账为在跑口径
                var isCur = (r.role === 'worker' && task.claimedBy === r.id) || (r.role === 'verifier' && task.verifierRun === r.id) || (r.role === 'decomposer' && r.outcome === 'running' && !r.endedAt)
                var okMark = r.outcome === 'completed' ? ' ✅' : (r.outcome === 'running' ? ' ⏳' : (r.outcome ? ' ⚠' : ''))
                // 续跑标记（卡2 落的 runs[i].resume 字段；卡3 Step3 在此显式标注）：同一条会话的第二次及以后
                // 派发是「冷复活续跑」而不是新开 Worker，不标出来会让人把「第 2/3 次」误读成又开了一个新会话。
                // 只读 r.resume，不猜（老留档没有该字段 → 零渲染，与改造前逐字一致）。
                var rsMark = r.resume === true ? ' ↻' : ''
                // 耗时展示（task-mvomad6c ③顺带补齐全角色）：落定 run 显 at→endedAt 净耗时，在跑显已跑时长
                var durTxt = r.at ? (r.endedAt ? ' · 耗时 ' + fmtDur(new Date(r.at).getTime(), new Date(r.endedAt).getTime()) : ' · 已跑 ' + elapsedSince(r.at)) : ''
                return React.createElement('button', {
                  key: i, onClick: function () { if (uiWorkspaceSvc) uiWorkspaceSvc.openSession(r.id) },
                  title: rm.tip + ' 第 ' + seq + ' 次' + (r.resume === true ? '（↻ 冷复活续跑：沿用上一次的子会话，非新开）' : '') + (r.at ? ' · ' + ago(r.at) : '') + (r.model ? ' · ' + r.model : '') + (r.outcome ? ' · ' + r.outcome : '') + durTxt + '（' + r.id + '）',
                  style: { fontSize: 10, padding: '2px 8px', border: '1px solid ' + (isCur ? rm.color : C.border), borderRadius: 3, background: isCur ? C.card : 'transparent', color: rm.color, cursor: 'pointer', fontWeight: isCur ? 600 : 400 }
                }, '→ ' + rm.tip + ' #' + seq + (r.at ? ' · ' + ago(r.at) : '') + okMark + rsMark)
              }))))
        })())
    }

// ============================================================================
// dashboard —— 仪表盘域：统计（computeStats/TrendChart/StatCard/BarRow/ResearchRoiRow）· 范围筛选（RangeFilter）
//   · 全局总览（GlobalBoards）· 报告（buildReport/ReportButton）· Token 消耗（TokenUsage）
//   · 架构健康（HealthHints，架构自省 L1）
//   · 团队池（TeamView/PoolStatus）· 设置（WorkModeSwitch/PoolCfg/MinCfg/ModelCfg/OrderedModelsEditor/PoolCfgPopover/ModelRoutePopover）
// 本文件是 apply(ctx) 函数体片段，不可独立运行；由 scripts/build-client.cjs 按序拼接生成 lib/client.js。
// ============================================================================

    function computeStats(tasks) {
      var total = tasks.length, byStatus = {}, byPriority = {}, byAgent = {}, queueTimes = [], execTimes = [], verifyTimes = [], todayDone = 0, todayStart = new Date(); todayStart.setHours(0, 0, 0, 0); var recentActivity = []
      var dailyDone = [] // #15 近 7 天每日完成趋势
      for (var di = 6; di >= 0; di--) { var dayStart = new Date(todayStart); dayStart.setDate(dayStart.getDate() - di); var dayEnd = new Date(dayStart); dayEnd.setDate(dayEnd.getDate() + 1); dailyDone.push({ label: (dayStart.getMonth() + 1) + '/' + dayStart.getDate(), count: 0, start: dayStart, end: dayEnd }) }
      tasks.forEach(function (t) { byStatus[t.status] = (byStatus[t.status] || 0) + 1; byPriority[t.priority || 'medium'] = (byPriority[t.priority || 'medium'] || 0) + 1; if (t.claimedBy && (t.status === 'in-progress' || t.status === 'verifying')) { if (!byAgent[t.claimedBy]) byAgent[t.claimedBy] = 0; byAgent[t.claimedBy]++ } if (t.createdAt && t.claimedAt) queueTimes.push(new Date(t.claimedAt) - new Date(t.createdAt)); if (t.claimedAt && t.resolvedAt) execTimes.push(new Date(t.resolvedAt) - new Date(t.claimedAt)); if (t.verifiedAt && t.resolvedAt) verifyTimes.push(new Date(t.verifiedAt) - new Date(t.resolvedAt)); if (t.resolvedAt) { var rd = new Date(t.resolvedAt); if (rd >= todayStart) todayDone++; for (var k = 0; k < dailyDone.length; k++) { if (rd >= dailyDone[k].start && rd < dailyDone[k].end) { dailyDone[k].count++; break } } } if (Array.isArray(t.history)) t.history.forEach(function (h) { recentActivity.push({ taskId: t.id, title: t.title, from: h.from, to: h.to, actor: h.actor, timestamp: h.timestamp, note: h.note }) }) })
      recentActivity.sort(function (a, b) { return (b.timestamp || '').localeCompare(a.timestamp || '') }); recentActivity = recentActivity.slice(0, 10)
      function avgMs(arr) { if (arr.length === 0) return null; var s = arr.reduce(function (a, b) { return a + b }, 0); return Math.round(s / arr.length) }
      function fmtMs(ms) { if (!ms) return '-'; var m = Math.floor(ms / 60000); if (m < 60) return m + ' 分钟'; var h = Math.floor(m / 60); if (h < 24) return h + ' 小时 ' + (m % 60) + ' 分'; return Math.floor(h / 24) + ' 天 ' + (h % 24) + ' 时' }
      // 调研 ROI 分组（task-mutnjesa）：resolved/archived 且有执行数据（claimedAt→resolvedAt 可算，
      //   无 claimedAt 的手工/direct 卡跳过）的卡按「有无调研注入」分两组——有调研 = context.files /
      //   context.notes 任一非空（context 缺省按无调研，与详情页「调研注入」行同口径）。
      //   与 usageSummary 同哲学：纯现算零存储。任一组为空或总样本 <4 时 roi=null（样本太少没说服力，不渲染）。
      var roiYes = [], roiNo = []
      tasks.forEach(function (t) {
        if (t.status !== 'resolved' && t.status !== 'archived') return
        if (!t.claimedAt || !t.resolvedAt) return
        var execMs = new Date(t.resolvedAt) - new Date(t.claimedAt)
        if (!(execMs >= 0)) return // 时间戳异常（NaN/负值）跳过
        var cx = t.context || {}
        var hasRes = (Array.isArray(cx.files) && cx.files.length > 0) || (typeof cx.notes === 'string' && cx.notes.trim().length > 0)
        // token 口径与「Token 消耗区」一致化（task-muupnnq5）：取**有效消耗**（输入+输出+缓存写，不含缓存读），
        //   不再拿含缓存读的 total 冒充——本板实测缓存读占总量 ~94%，用 total 会让 ROI 行的 token 均值虚高十几倍，
        //   与 Token 区大数字口径互相打架。分量字段缺失的老/存量卡兜底退化为 total 并打 tokFallback 标记（title 标注），
        //   绝不把总量伪装成有效值；无任何结算记录的卡 tok=null，不参与均值（不拉低样本）。
        var tk = roiTokenOf(t.usage)
        ;(hasRes ? roiYes : roiNo).push({ execMs: execMs, tok: tk.tok, tokFallback: tk.fallback })
      })
      var roi = null
      if (roiYes.length > 0 && roiNo.length > 0 && roiYes.length + roiNo.length >= 4) {
        var roiAgg = function (arr) {
          var execMs = Math.round(arr.reduce(function (a, b) { return a + b.execMs }, 0) / arr.length)
          var toks = [], fb = 0
          arr.forEach(function (x) { if (x.tok !== null) { toks.push(x.tok); if (x.tokFallback) fb++ } })
          return { n: arr.length, execMs: execMs, tok: toks.length ? Math.round(toks.reduce(function (a, b) { return a + b }, 0) / toks.length) : null, tokN: toks.length, tokFallbackN: fb }
        }
        roi = { yes: roiAgg(roiYes), no: roiAgg(roiNo) }
      }
      // 耗时口径三分离（task-mutdnitw）：avgQueue=平均排队（创建→被领取）、avgExec=平均执行（被领取→完成），均只统计领取过的卡；avgVerify 口径不动（完成→验收）
      return { total: total, byStatus: byStatus, byPriority: byPriority, byAgent: byAgent, avgQueue: fmtMs(avgMs(queueTimes)), avgExec: fmtMs(avgMs(execTimes)), avgVerify: fmtMs(avgMs(verifyTimes)), todayDone: todayDone, dailyDone: dailyDone, recentActivity: recentActivity, roi: roi }
    }

    // 单卡 token 口径（task-muupnnq5）：ROI 行与「Token 消耗区」口径同源，避免同一张卡两处两个数。
    //   有分量（input/output/cacheWrite 任一 >0）→ 有效消耗（不含缓存读）；只有 total 的老/存量卡 → 兜底 total 并标 fallback；
    //   两者皆无 → tok=null（无结算样本，跳过而不是记 0，避免拉低均值）。
    //   注：客户端 bundle 只注入 React（无模块系统），故此处内联，host 侧同款判定在 lib/usage.mjs taskEffectiveTokens。
    function roiTokenOf(u) {
      if (!u) return { tok: null, fallback: false }
      function pos(v) { var n = Number(v); return isFinite(n) && n > 0 ? n : 0 }
      var inp = pos(u.input), outp = pos(u.output), cw = pos(u.cacheWrite), tot = pos(u.total)
      if (inp > 0 || outp > 0 || cw > 0) return { tok: inp + outp + cw, fallback: false }
      if (tot > 0) return { tok: tot, fallback: true }
      return { tok: null, fallback: false }
    }

    function TrendChart(props) {
      var data = props.data || []
      var max = 1; data.forEach(function (d) { if (d.count > max) max = d.count })
      return React.createElement('div', { style: { padding: '12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8, marginBottom: 14 } },
        React.createElement('div', { style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 6 } }, '近 7 天完成趋势'),
        React.createElement('div', { style: { display: 'flex', alignItems: 'flex-end', gap: 4, height: 40 } },
          data.map(function (d, i) {
            var h = d.count > 0 ? Math.max(10, Math.round(d.count / max * 36)) : 3
            return React.createElement('div', { key: i, style: { flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', gap: 1 }, title: d.label + ': ' + d.count + ' 个完成' },
              d.count > 0 ? React.createElement('span', { style: { fontSize: 8, color: C.text2 } }, String(d.count)) : null,
              React.createElement('div', { style: { width: '100%', maxWidth: 28, height: h + 'px', borderRadius: 2, background: d.count > 0 ? C.ok : C.nested, transition: 'height .3s' } }),
              React.createElement('span', { style: { fontSize: 8, color: C.text2 } }, d.label))
          })))
    }

    function StatCard(props) { return React.createElement('div', { style: { flex: '1 1 0', minWidth: 80, padding: '12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8, textAlign: 'center' } }, React.createElement('div', { style: { fontSize: 20, fontWeight: 700, color: props.color || C.text } }, String(props.value)), React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2, marginTop: 2 } }, props.label)) }

    // 双行指标卡（耗时口径三分离：原「平均完成时间」一个展示位拆为 排队/执行 两行，不挤占其他指标位）
    function StatCardDual(props) { return React.createElement('div', { style: { flex: '1 1 0', minWidth: 80, padding: '10px 12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8, textAlign: 'center' }, title: props.title }, React.createElement('div', { style: { fontSize: 14, fontWeight: 700, color: props.color || C.text } }, String(props.value1)), React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2, marginTop: 1 } }, props.label1), React.createElement('div', { style: { fontSize: 14, fontWeight: 700, color: props.color || C.text, marginTop: 3 } }, String(props.value2)), React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2, marginTop: 1 } }, props.label2)) }

    // 调研 ROI 对比行（task-mutnjesa）：让数据替道理说话——「有调研 vs 无调研」分组账单直接摆给主窗口看，
    //   比任何引导文案都管用。数据源 computeStats 的 roi（null = 任一组为空或总样本 <4，整块不渲染）；
    //   无调研组明显更慢（平均执行 > 有调研组 1.2 倍，阈值写清避免把随机波动误读成结论）时其数字用 warn 色。
    //   token 口径（task-muupnnq5）：**有效消耗**（输入+输出+缓存写，不含缓存读），与「Token 消耗区」大数字同源；
    //   组内只要有一张卡走了 total 兜底（无分量字段的老/存量卡），该数字后加 '~' 并在 title 里写明张数。
    function ResearchRoiRow(props) {
      var roi = props.roi
      if (!roi) return null
      function fmtM(ms) { var m = Math.round(ms / 60000); if (m < 60) return m + 'm'; return (m / 60).toFixed(1) + 'h' }
      var noSlower = roi.no.execMs > roi.yes.execMs * 1.2
      function grp(icon, label, g, warnNums) {
        var approx = (g.tokFallbackN || 0) > 0
        var tip = g.tok === null ? label + '：无带 usage 结算记录的卡，token 均值不可计'
          : g.n + ' 卡中 ' + g.tokN + ' 张有 usage 结算记录；均值口径 = 有效消耗（输入+输出+缓存写，不含缓存读）'
            + (approx ? '；其中 ' + g.tokFallbackN + ' 张无分量字段（老/存量结算），退化为含缓存读的合计值参与均值（故标 ~）' : '')
        return React.createElement('span', { title: tip },
          icon + ' ' + label + ' ',
          React.createElement('span', { style: { fontWeight: 600, color: warnNums ? C.warn : C.text } }, g.n + ' 卡 平均 ' + fmtM(g.execMs) + '/约 ' + (g.tok === null ? '-' : (approx ? '~' : '') + fmtTokens(g.tok)) + ' tok'))
      }
      return React.createElement('div', { style: { padding: '10px 12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8, marginBottom: 14, fontSize: C.fsSub, color: C.text2, display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }, title: 'resolved/archived 且领取过的卡按有无调研注入分组现算（执行 = 被领取→完成；token 均值只计有 usage 结算记录的卡，口径 = 有效消耗：输入+输出+缓存写，不含缓存读；老卡无分量字段时退化为合计并标 ~）' },
        React.createElement('span', { style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, display: 'inline-flex', alignItems: 'center', gap: 4 } }, ic('scale', 11), '调研 ROI'),
        grp('📎', '有调研', roi.yes, false),
        React.createElement('span', null, '·'),
        grp('⚠️', '无调研', roi.no, noSlower))
    }

    function BarRow(props) { var pct = props.total > 0 ? (props.count / props.total * 100) : 0; return React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 } }, React.createElement('span', { style: { width: 40, fontSize: C.fsSub, color: C.text2, textAlign: 'right', flexShrink: 0 } }, props.label), React.createElement('div', { style: { flex: 1, height: 8, background: C.nested, borderRadius: 4, overflow: 'hidden' } }, React.createElement('div', { style: { height: '100%', width: pct + '%', background: props.color || C.brand, borderRadius: 4, transition: 'width .3s' } })), React.createElement('span', { style: { width: 24, fontSize: C.fsSub, color: C.text2, flexShrink: 0 } }, String(props.count))) }

    // ===== 仪表盘：日期范围筛选（共享给报告与全局总览）=====
    function tsInRange(iso, from, to) {
      if (!iso) return false
      var d = new Date(iso); if (isNaN(d.getTime())) return false
      var ds = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2)
      if (from && ds < from) return false
      if (to && ds > to) return false
      return true
    }
    function taskLastTs(t) {
      var last = t.createdAt || ''
      ;(t.history || []).forEach(function (h) { if (h.timestamp > last) last = h.timestamp })
      if (t.deliverable && t.deliverable.at > last) last = t.deliverable.at
      if (t.verification && t.verification.at > last) last = t.verification.at
      if (t.archivedAt && t.archivedAt > last) last = t.archivedAt
      return last
    }
    function activeRange() { var f = state.dateRange || {}; return { from: f.from || '', to: f.to || '' } }
    function rangeLabel() { var r = activeRange(); return !r.from && !r.to ? '全部时间' : (r.from || '…') + ' ~ ' + (r.to || '…') }
    function RangeFilter() {
      var _R = React; var useState = _R.useState
      var _a = useState(state.rfOpen || false), open = _a[0], setOpen = _a[1]
      var rg = activeRange()
      function setRange(from, to) {
        state.dateRange = { from: from, to: to }
        // 报告/总览是本地现算，notify 即可；Token 区的模型分布/Top8/累计要按范围重算，
        // 而过滤在 host（run 级数据只在 host）→ 必须重拉一次 get-tasks（fetchTasks 会带上新范围）。
        // fetchTasks 在 kernel 域定义，同处 apply 函数体 → 函数声明提升，此处可用。
        if (typeof fetchTasks === 'function') fetchTasks()
        notify()
      }
      function preset(days) {
        if (days === 0) { setRange('', ''); return }
        var to = new Date(); var from = new Date(Date.now() - (days - 1) * 86400000)
        function fmt(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2) }
        setRange(fmt(from), fmt(to))
      }
      var headBtn = { fontSize: C.fsSub, padding: '3px 10px', border: '1px solid ' + (rg.from || rg.to ? C.brand : C.border), borderRadius: 5, background: (rg.from || rg.to) ? C.nested : C.card, color: (rg.from || rg.to) ? C.brand : C.text2, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }
      var chip = { fontSize: C.fsSub, padding: '2px 8px', border: '1px solid ' + C.border2, borderRadius: 10, background: C.card, color: C.text2, cursor: 'pointer' }
      var dateInput = { fontSize: C.fsSub, padding: '2px 6px', border: '1px solid ' + C.border2, borderRadius: 4, background: C.card, color: C.text }
      return React.createElement('div', { style: { marginBottom: 10 } },
        React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
          React.createElement('button', { onClick: function () { state.rfOpen = !open; setOpen(!open) }, style: headBtn },
            ic('calendar-days', 11),
            React.createElement('span', null, '统计范围: ' + rangeLabel()),
            ic(open ? 'chevron-up' : 'chevron-down', 10))),
        open ? React.createElement('div', { style: { marginTop: 6, padding: '12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8 } },
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            React.createElement('span', { style: { fontSize: C.fsSub, color: C.text2 } }, '快捷:'),
            React.createElement('button', { onClick: function () { preset(1) }, style: chip }, '今天'),
            React.createElement('button', { onClick: function () { preset(7) }, style: chip }, '近 7 天'),
            React.createElement('button', { onClick: function () { preset(30) }, style: chip }, '近 30 天'),
            React.createElement('button', { onClick: function () { preset(0) }, style: chip }, '全部'),
            React.createElement('span', { style: { flex: 1 } }),
            React.createElement('label', { style: { fontSize: C.fsSub, color: C.text2, display: 'inline-flex', alignItems: 'center', gap: 4 } }, '开始',
              React.createElement('input', { type: 'date', value: rg.from, onChange: function (e) { setRange(e.target.value, rg.to) }, style: dateInput })),
            React.createElement('label', { style: { fontSize: C.fsSub, color: C.text2, display: 'inline-flex', alignItems: 'center', gap: 4 } }, '截至',
              React.createElement('input', { type: 'date', value: rg.to, onChange: function (e) { setRange(rg.from, e.target.value) }, style: dateInput })),
            React.createElement('span', { style: { fontSize: C.fsAux, color: C.text2 } }, '作用于报告、全局总览与 Token 区（模型分布/Top8/累计）')),
          React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginTop: 5 } }, '报告统计「时间范围内有活动」的任务；总览只显示范围内有活跃的会话；Token 区按 run 的本地日落点过滤（今日与近 7 天为固定口径，不受范围影响）。')) : null)
    }

    function GlobalBoards() {
      var _R = React; var useState = _R.useState, useEffect = _R.useEffect
      var _a = useState(state.globalBoards), boards = _a[0], setBoards = _a[1]
      var _b = useState(state.gboOpen || false), open = _b[0], setOpen = _b[1]
      function load() { rpc('list-boards').then(function (r) { var b = (r && r.boards) || []; state.globalBoards = b; setBoards(b) }).catch(function () {}) }
      useEffect(function () { load() }, [])
      if (!boards.length) return null
      var rg = activeRange()
      var shown = boards.filter(function (b) { return !rg.from && !rg.to ? true : tsInRange(b.lastActivity, rg.from, rg.to) })
      var activeN = boards.filter(function (b) { return b.counts.inProgress || b.counts.verifying || b.counts.pending || b.counts.blocked }).length
      return React.createElement('div', { style: { padding: '12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8, marginBottom: 14 } },
        React.createElement('div', { onClick: function () { state.gboOpen = !open; setOpen(!open); if (!open) load() }, style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 } },
          ic('layout-grid', 11),
          React.createElement('span', null, '全局会话总览（本机 ' + boards.length + ' 个看板 · ' + activeN + ' 个活跃）'),
          open && (rg.from || rg.to) ? React.createElement('span', { style: { fontSize: C.fsAux, color: C.brand } }, '范围: ' + rangeLabel()) : null,
          React.createElement('span', { style: { marginLeft: 'auto', display: 'inline-flex', color: C.text2 } }, ic(open ? 'chevron-up' : 'chevron-down', 11))),
        open ? (shown.length === 0 ? React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2, padding: '6px 0' } }, '时间范围内无活跃会话') : shown.map(function (b, i) {
          var isSelf = b.session === state.sessionId
          return React.createElement('div', { key: i, style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: C.fsSub, padding: '3px 0', borderBottom: '1px solid ' + C.nested } },
            React.createElement('span', { onClick: function () { if (!isSelf && uiWorkspaceSvc) uiWorkspaceSvc.openSession(b.session) }, style: { color: isSelf ? C.text2 : C.brand, cursor: isSelf ? 'default' : 'pointer', textDecoration: isSelf ? 'none' : 'underline', minWidth: 90 } }, (isSelf ? '★ ' : '') + shortId(b.session)),
            React.createElement('span', { style: { color: C.text2 } }, workModeNames[b.teamMode ? 'team' : (b.boardMode === 'auto' ? 'auto' : 'list')]),
            React.createElement('span', { style: { display: 'inline-flex', gap: 5 } },
              b.counts.inProgress ? React.createElement('span', { style: { color: C.brand } }, '▶' + b.counts.inProgress) : null,
              b.counts.verifying ? React.createElement('span', { style: { color: C.warn } }, '验' + b.counts.verifying) : null,
              b.counts.pending ? React.createElement('span', { style: { color: C.text } }, '待' + b.counts.pending) : null,
              b.counts.blocked ? React.createElement('span', { style: { color: C.err } }, '🛑' + b.counts.blocked) : null,
              !(b.counts.inProgress || b.counts.verifying || b.counts.pending || b.counts.blocked) ? React.createElement('span', { style: { color: C.text2 } }, '空闲') : null),
            b.activeTitles.length ? React.createElement('span', { style: { color: C.text2, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: b.activeTitles.join('；') }, b.activeTitles.join('；')) : null,
            b.lastActivity ? React.createElement('span', { style: { color: C.text2 } }, ago(b.lastActivity)) : null)
        })) : null)
    }

    // ===== 每日批次摘要（近 24h，异常驱动审视③）：报告导出「批次一页纸」段的数据源 =====
    // 纯聚合现有字段（不新建状态、不重拉）：完成/驳回/token/超时按 run 与消息的 at 滚 24h 窗口现算，
    // 幽灵回收读当前 healthHints 里的一次性 info（「本轮回收 N 个幽灵活跃表项」，无则 0）；
    // 一句话质量趋势按近 24h 落定的 resolved 任务一次通过率（rejectCount=0 占比）。
    // 范围无关：报告顶部的批次摘要永远反映「最近 24h」实况，不受「统计范围」筛选影响。
    function batchDigest() {
      var now = Date.now(), since = now - 86400000
      var all = (Array.isArray(state.tasks) ? state.tasks : []).concat(Array.isArray(state.archived) ? state.archived : [])
      var resolved = 0, rejected = 0, tokTot = 0, tokEff = 0, timeouts = 0, trendResolved = 0, trendFirstPass = 0, reviewPending = 0
      function in24(iso) { var d = Date.parse(iso); return isFinite(d) && d >= since && d <= now }
      function pos(v) { var n = Number(v); return isFinite(n) && n > 0 ? n : 0 }
      all.forEach(function (t) {
        if (!t) return
        var doneAt = t.resolvedAt || t.verifiedAt || ''
        if (doneAt && in24(doneAt)) {
          resolved++
          if (t.status === 'resolved') { trendResolved++; if (!(t.rejectCount > 0)) trendFirstPass++ }
        }
        if (Array.isArray(t.messages)) t.messages.forEach(function (m) { if (m && m.kind === 'rejection' && m.at && in24(m.at)) rejected++ })
        if (Array.isArray(t.runs)) t.runs.forEach(function (r) {
          if (!r || !r.at || !in24(r.at)) return
          var u = (r.usage && typeof r.usage === 'object') ? r.usage : {}
          var inp = pos(u.input), outp = pos(u.output), cr = pos(u.cacheRead), cw = pos(u.cacheWrite)
          var tot = pos(u.total) || (inp + outp + cr + cw)
          tokTot += tot; tokEff += inp + outp + cw
          if (r.outcome === 'timeout/error' || r.outcome === 'timeout') timeouts++
        })
        // ===== 未过目计数（异常驱动审视①⑤）：命中风险信号且未阅的已完成/归档卡 =====
        if (reviewPending(t)) reviewPending++
      })
      var ghosts = 0
      var hints = Array.isArray(state.healthHints) ? state.healthHints : []
      hints.forEach(function (h) { var m = h && h.text ? String(h.text).match(/本轮回收 (\d+) 个幽灵活跃表项/) : null; if (m) ghosts += pos(m[1]) })
      var trend = trendResolved > 0 ? ('一次通过率 ' + Math.round(trendFirstPass / trendResolved * 100) + '%（近 24h 完成 ' + trendResolved + ' 张中 ' + trendFirstPass + ' 张零驳回）') : '近 24h 无完成记录，暂无质量趋势'
      var has = resolved > 0 || rejected > 0 || tokTot > 0 || timeouts > 0 || ghosts > 0 || trendResolved > 0
      return { has: has, resolved: resolved, rejected: rejected, tokTot: tokTot, tokEff: tokEff, timeouts: timeouts, ghosts: ghosts, trend: trend, reviewPending: reviewPending }
    }

    function buildReport() {
      var lines = ['# 任务看板报告', '', '生成时间: ' + new Date().toLocaleString(), '工作模式: ' + (workModeNames[state.workMode || (state.teamMode ? 'team' : (state.boardMode === 'auto' ? 'auto' : 'list'))] || '自动派发'), '', '统计范围: ' + rangeLabel()]
      // ===== 每日批次摘要（异常驱动审视③）：报告顶部一页纸，近 24h 五字段 + 一句话质量趋势 =====
      var dg = batchDigest()
      if (dg.has) {
        lines.push('## 批次摘要（近 24 小时）')
        lines.push('- 完成：' + dg.resolved + ' 张')
        lines.push('- 驳回：' + dg.rejected + ' 次')
        lines.push('- Token：约 ' + fmtTokens(dg.tokTot) + (dg.tokEff > 0 ? '（其中有效 ' + fmtTokens(dg.tokEff) + '）' : ''))
        lines.push('- 异常事件：超时 ' + dg.timeouts + ' 次 · 幽灵回收 ' + dg.ghosts + ' 次')
        lines.push('- 质量趋势：' + dg.trend)
        lines.push('- 未过目：' + dg.reviewPending + ' 张')
        lines.push('')
      } else {
        lines.push('## 批次摘要（近 24 小时）')
        lines.push('近 24 小时无活动记录（无完成 / 驳回 / 消耗 / 异常事件）')
        lines.push('- 未过目：' + dg.reviewPending + ' 张')
        lines.push('')
      }
      var groups = { inProgress: [], verifying: [], pending: [], blocked: [], resolved: [] }
      var rg = activeRange()
      state.tasks.forEach(function (t) {
        if (t.status === 'archived') return
        if ((rg.from || rg.to) && !tsInRange(taskLastTs(t), rg.from, rg.to)) return
        var g = groups[t.status]; if (g) g.push(t)
      })
      if (groups.inProgress.length) { lines.push('## 进行中'); groups.inProgress.forEach(function (t) { lines.push('- ' + t.title + '（' + (t.claimedBy ? shortId(t.claimedBy) : '-') + '）') }); lines.push('') }
      if (groups.verifying.length) { lines.push('## 验证中'); groups.verifying.forEach(function (t) { lines.push('- ' + t.title) }); lines.push('') }
      if (groups.pending.length) { lines.push('## 待办'); groups.pending.forEach(function (t) { lines.push('- ' + t.title + ((t.retryCount || 0) + (t.rejectCount || 0) > 0 ? '（⟳' + ((t.retryCount || 0) + (t.rejectCount || 0)) + '）' : '')) }); lines.push('') }
      if (groups.blocked.length) { lines.push('## 阻塞'); groups.blocked.forEach(function (t) { lines.push('- ' + t.title + (t.escalation ? '（待裁决）' : '')) }); lines.push('') }
      var doneAll = state.archived.length ? state.archived : state.tasks.filter(function (t) { return t.status === 'resolved' }); var done = doneAll.filter(function (t) { return !(rg.from || rg.to) || tsInRange(taskLastTs(t), rg.from, rg.to) })
      if (done.length) { lines.push('## 已完成（含归档，近 ' + Math.min(done.length, 20) + ' 条）'); done.slice(0, 20).forEach(function (t) { lines.push('- ' + t.title + (t.verification ? '｜验收: ' + t.verification.verdict : '') + (t.deliverable && t.deliverable.summary ? '｜' + t.deliverable.summary.slice(0, 80) : '')) }); lines.push('') }
      // ===== 本版自测清单（verifyUserGuide 开关门禁，task-muxyyvg0）=====
      // 已验收卡的 userTest 聚合：按验收通过时间（resolvedAt，兜底 verification.at）倒序取近 10 张，
      // tier=internal 的收末尾并标注「无用户可感知面」——用户照着清单逐张自测；开关关掉整段不出现。
      if (state.verifyUserGuide !== false) {
        var ugList = done.filter(function (t) { return t.verification && t.verification.userTest })
        ugList.sort(function (a, b) { return String(b.resolvedAt || b.verification.at || '').localeCompare(String(a.resolvedAt || a.verification.at || '')) })
        var ugTop = ugList.slice(0, 10)
        var ugAct = ugTop.filter(function (t) { return t.verification.userTest.tier !== 'internal' })
        var ugInternal = ugTop.filter(function (t) { return t.verification.userTest.tier === 'internal' })
        var ugOrdered = ugAct.concat(ugInternal)
        if (ugOrdered.length) {
          lines.push('## 本版自测清单（验收通过时间倒序 · 近 ' + ugOrdered.length + ' 张）')
          ugOrdered.forEach(function (t) {
            var ut = t.verification.userTest
            var tierTag = ut.tier === 'ui' ? 'UI 可操作' : (ut.tier === 'metric' ? '看指标' : '纯内部 · 无用户可感知面')
            lines.push('### ' + t.title + '（' + tierTag + '）')
            if (ut.gist) lines.push('- 改动：' + ut.gist)
            if (ut.steps && ut.steps.length) { lines.push('- 自测步骤：'); ut.steps.forEach(function (s, i) { lines.push('  ' + (i + 1) + '. ' + s) }) }
            if (ut.expect) lines.push('- 预期：' + ut.expect)
            lines.push('')
          })
        }
      }
      return lines.join('\n')
    }

    function ReportButton() {
      var _R = React; var useState = _R.useState
      var _a = useState(''), msg = _a[0], setMsg = _a[1]
      function gen() {
        var md = buildReport()
        try { navigator.clipboard.writeText(md).then(function () { setMsg('✅ 已复制到剪贴板'); setTimeout(function () { setMsg('') }, 2500) }, function () { download(md) }) } catch (_) { download(md) }
        function download(text) {
          try { var blob = new Blob([text], { type: 'text/markdown' }); var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'board-report.md'; a.click(); setMsg('✅ 已下载 board-report.md'); setTimeout(function () { setMsg('') }, 2500) } catch (_) { setMsg('⚠️ 导出失败') }
        }
      }
      return React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 5 } }, React.createElement('button', { onClick: gen, title: '生成本看板 markdown 报告并复制', style: { fontSize: C.fsSub, padding: '3px 10px', border: '1px solid ' + C.border, borderRadius: 5, background: C.card, color: C.text, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 } }, ic('file-down', 12), '生成报告'), msg ? React.createElement('span', { style: { fontSize: C.fsSub, color: C.ok } }, msg) : null)
    }

    // ===== Token 消耗区（数据源：host 端 get-tasks 的 usageSummary）=====
    // usageSummary 由 host 从各任务 t.usage 现算（t.usage 来自 Worker/Verifier 会话 v4 日志的
    // assistant/message.usage 聚合）。这里只做展示、不做计费断言；日志读不到/还没有 run 结算时
    // usageSummary.total 为 0，一律显示「暂无数据」。
    // 日账（usageSummary.byDayFull：{'YYYY-MM-DD': {t,e}}）用于「今日」大数字与「近 7 天」条形。
    // 双指标口径：t = 总量（含缓存读）、e = 有效消耗（输入+输出+缓存写，不含缓存读）。
    // 主显口径（task-muxnqunk，用户 2026-10-07 裁决「算总的吧」，推翻 task-muwq9u04 的有效主显）：
    // 本区主数字一律总量 t（含缓存读），有效消耗 e 退居悬浮 title / 次要小字；e === null 的旧口径日
    // （老 number 日账 / 存量兜底，没有逐 run 拆分）现在就是正常柱（t 恒有值）——
    // task-muwsnyqv ③ 的「今日显— / 矮灰柱」旧口径规则顺势退役。
    // dayKey 口径与 host 记账完全一致——本地 getters 拼，绝不用 toISOString()（UTC 会让
    // 晚上 8 点后的消耗落到次日，今日消耗直接错位）。
    function localDayKey(d) {
      var x = d || new Date()
      function p2(n) { return (n < 10 ? '0' : '') + n }
      return x.getFullYear() + '-' + p2(x.getMonth() + 1) + '-' + p2(x.getDate())
    }
    // 近 n 天的本地日 key 序列（旧 → 新，最后一个是今天）；本地日期构造天然跨月/跨年正确
    function lastNDays(n) {
      var out = []
      var now = new Date()
      for (var i = n - 1; i >= 0; i--) out.push(localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)))
      return out
    }
    function fmtTokens(n) {
      var v = Number(n) || 0
      if (v >= 1000000000) return (v / 1000000000).toFixed(1) + 'B'
      if (v >= 1000000) return (v / 1000000).toFixed(v >= 10000000 ? 0 : 1) + 'M'
      if (v >= 1000) return (v / 1000).toFixed(v >= 10000 ? 0 : 1) + 'k'
      return String(v)
    }
    // 一行「标签 + 条形 + 数值」：模型分布与任务 Top 同款（在仪表盘里局部渲染，不改动通用 BarRow）
    function UsageRow(props) {
      var pct = props.max > 0 ? Math.max(2, Math.round(props.value / props.max * 100)) : 0
      var clickable = !!props.onClick
      return React.createElement('div', { onClick: props.onClick, title: props.title, style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, cursor: clickable ? 'pointer' : 'default' } },
        React.createElement('span', { style: { width: 110, fontSize: C.fsSub, color: props.labelColor || C.text2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flexShrink: 0 } }, props.label),
        React.createElement('div', { style: { flex: 1, height: 8, background: C.nested, borderRadius: 4, overflow: 'hidden' } },
          React.createElement('div', { style: { height: '100%', width: pct + '%', background: props.color || C.brand, borderRadius: 4, transition: 'width .3s' } })),
        React.createElement('span', { style: { width: 54, fontSize: C.fsSub, color: C.text2, textAlign: 'right', flexShrink: 0 } }, fmtTokens(props.value)))
    }
    function TokenUsage(props) {
      var u = props.usage
      var box = { padding: '12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8, marginBottom: 14 }
      // 范围激活标记：Token 区的模型分布/Top8/累计已按「统计范围」过滤（host 侧重算），
      // 不加标记的话用户没法判断看到的数字是全量还是范围内——标记与 RangeFilter 同源（activeRange）。
      var tg = activeRange()
      var tgOn = !!(tg.from || tg.to)
      var head = React.createElement('div', { style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 } }, ic('bar-chart-3', 11), 'Token 消耗',
        tgOn ? React.createElement('span', { style: { fontSize: C.fsAux, fontWeight: 400, color: C.brand, border: '1px solid ' + C.brand, borderRadius: 8, padding: '0 6px' }, title: '模型分布 / 任务消耗 Top 8 / 累计已按统计范围过滤：' + rangeLabel() }, '范围内: ' + rangeLabel()) : null)
      // ===== 主窗口（本会话对话）消耗（task-muwsol23）：host 增量尾读主会话 v4 日志聚合 =====
      // 隔离口径：只在 Token 区单列一行 + 模型分布尾部追加一条；不进累计 / Top 8 / 模型归属摊派。
      // 缺字段（老 host）/ 读不到日志 / 无 usage → mw=null → 两处都不渲染（静默降级，不炸轮询）。
      // 口径翻转（task-muxnqunk）：今日/累计主数字显总量（含缓存读——缓存读不再单列，已含在 total 里），
      // 有效消耗进悬浮 title。
      var mw = (u && u.mainWindow && typeof u.mainWindow === 'object' && typeof u.mainWindow.effective === 'number') ? u.mainWindow : null
      var todayKey0 = localDayKey()
      var mwToday = 0
      if (mw && mw.byDay && typeof mw.byDay === 'object') {
        var mwc0 = mw.byDay[todayKey0]
        mwToday = (mwc0 && typeof mwc0.t === 'number') ? mwc0.t : 0
      }
      // 主窗口单列行（累计行下方）：「主窗口（本会话）：今日 X · 累计 Y」（总量口径，有效值见悬浮 title）
      function mwLine() {
        if (!mw) return null
        return React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2, marginBottom: 8 }, title: '主窗口（本会话对话）消耗：总量口径（含缓存读）；有效消耗（输入+输出+缓存写，不含缓存读）= ' + String(mw.effective) + ' tok。host 增量尾读本会话 v4 日志聚合' + (tgOn ? '；随统计范围裁剪（按助手消息的本地日落点）' : '') + '。与看板派发口径并列展示——不进累计 / Top 8 / 模型归属摊派' },
          '主窗口（本会话）：今日 ',
          React.createElement('span', { style: { color: C.text, fontWeight: 600 } }, fmtTokens(mwToday)),
          ' · 累计 ',
          React.createElement('span', { style: { color: C.text, fontWeight: 600 } }, fmtTokens(mw.total)))
      }
      if (!u || !u.total) return React.createElement('div', { style: box }, head, React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2 } }, '暂无数据（Worker/Verifier 会话日志里还没有 usage 记录）'), mwLine())
      // ===== 主数字口径翻转（task-muxnqunk，用户 2026-10-07 裁决「算总的吧」，推翻 task-muwq9u04 的
      // 有效主显）：模型分布行与 Top8 行的主数字一律显示**总量**（byModel / topTasks[].total，含缓存读），
      // 有效消耗（byModelEff / topTasks[].effective）退到 title 悬浮；老 host 缺 byModelEff / 老卡无
      // 五分量留账时 title 标「有效不可知」（口径不伪造）。
      // 排序按**显示口径**（总量）降序：条形长度与行序一致，否则首行不是最长的条。
      var models = Object.keys(u.byModel || {}).map(function (m) {
        var tt = u.byModel[m] || 0
        var ee = (u.byModelEff && typeof u.byModelEff[m] === 'number') ? u.byModelEff[m] : null
        return { model: m, total: tt, eff: ee }
      }).sort(function (a, b) { return b.total - a.total })
      var maxM = models.length ? (models[0].total || 1) : 1
      // 主窗口行与 run 模型同一把尺（参与归一，条形长度才可比），但固定尾部追加、不参与排序（见渲染处）
      if (mw && mw.total > maxM) maxM = mw.total
      var top = (u.topTasks || []).map(function (x) {
        var ee = (typeof x.effective === 'number') ? x.effective : null
        return { id: x.id, title: x.title, total: x.total, cacheRead: x.cacheRead, runs: x.runs, eff: ee }
      }).sort(function (a, b) { return b.total - a.total })
      var maxT = top.length ? (top[0].total || 1) : 1
      // 日账：今日数字取本地日 key，没有日账（缺字段/老 host）时退化为 0，不炸也不误报。
      // 读侧兼容两种单元形态：老 number（只有总量，有效值不可知）→ { t: n, e: null }。
      // 固定口径数据源（task-muwsnyqv ②）：「今日」「近 7 天」读**未过滤**的 byDayFull——caption
      // 承诺这两处不随统计范围变，读范围内 byDay 会让「今天被范围裁掉」时大数字凭空归零（实证）。
      // 老 host 缺 byDayFull → 退化读 byDay（范围内口径，数值可能偏小但形态一致，不炸）。
      var byDay = (u.byDayFull && typeof u.byDayFull === 'object') ? u.byDayFull : ((u.byDay && typeof u.byDay === 'object') ? u.byDay : {})
      function dayOf(v) {
        if (v && typeof v === 'object') return { t: Number(v.t) || 0, e: (v.e === 0 || v.e) ? Number(v.e) || 0 : null }
        return { t: Number(v) || 0, e: null }
      }
      var todayKey = localDayKey()
      var todayCell = dayOf(byDay[todayKey])
      // 口径翻转（task-muxnqunk）：今日大数字显总量 t（含缓存读），有效 e 退次要小字/悬浮；
      // e===null 的旧口径日不影响主显（t 恒有值），只在悬浮注明有效不可知；t=0 且无日账 = 今日尚无结算，照常显示 0。
      var days = lastNDays(7)
      var maxDay = 1
      var hasDayData = false
      // maxDay 按总量归一（主显口径）——task-muwsnyqv ③ 的「只按有效归一 + 旧口径灰柱」规则随
      // 口径翻转退役：总量就是主口径，不再存在「缓存读撑歪有效柱」的问题。
      for (var di = 0; di < days.length; di++) { var dc = dayOf(byDay[days[di]]); if (dc.t > maxDay) maxDay = dc.t; if (dc.t > 0 || dc.e > 0) hasDayData = true }
      function mini(label, value) { return React.createElement('span', { style: { fontSize: C.fsSub, color: C.text2 } }, label + ' ', React.createElement('span', { style: { color: C.text, fontWeight: 600 } }, fmtTokens(value))) }
      // 累计三分量：有效（真实成本）+ 缓存读（占了 total 的大头，必须单列才看得出虚高来源）+ 合计
      var effTotal = (typeof u.effective === 'number') ? u.effective : ((u.input || 0) + (u.output || 0) + (u.cacheWrite || 0))
      return React.createElement('div', { style: box },
        head,
        React.createElement('div', { style: { display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 8 } },
          React.createElement('span', { style: { fontSize: 20, fontWeight: 700, color: C.brand }, title: '今日总量（本地日 ' + todayKey + '）= 输入+输出+缓存写+缓存读（含缓存读）；一次 run 的消耗整笔记在结算日；有效消耗（不含缓存读）' + (todayCell.e === null ? '不可知：该日账为旧口径数据，只有总量' : '= ' + String(todayCell.e) + ' tok') }, fmtTokens(todayCell.t)),
          React.createElement('span', { style: { fontSize: C.fsSub, color: C.text2 } }, 'tokens（今日总量，含缓存读）'),
          (todayCell.e !== null && todayCell.t > todayCell.e) ? React.createElement('span', { style: { fontSize: C.fsSub, color: C.text2 }, title: '今日有效消耗 = 输入+输出+缓存写（不含缓存读）；与总量的差额就是缓存读' }, '其中有效 ', React.createElement('span', { style: { color: C.text, fontWeight: 600 } }, fmtTokens(todayCell.e))) : null,
          React.createElement('span', { style: { fontSize: C.fsSub, color: C.text2 } }, '累计（本看板） 有效 ', React.createElement('span', { style: { color: C.text, fontWeight: 600 } }, fmtTokens(effTotal)), ' · 缓存读 ', React.createElement('span', { style: { color: C.text, fontWeight: 600 } }, fmtTokens(u.cacheRead)), ' · 合计 ', React.createElement('span', { style: { color: C.text, fontWeight: 600 } }, fmtTokens(u.total))),
          mini('输入', u.input), mini('输出', u.output), u.cacheWrite ? mini('缓存写', u.cacheWrite) : null),
        // 主窗口（本会话对话）单列行：累计行下方，与看板派发口径并列不混入（mw=null 静默不渲染）
        mwLine(),
        // 近 7 天迷你条形：高按区间 max 归一（今天高亮 brand，其余浅底 + 边框），
        // 柱高一律取**总量**（含缓存读，口径翻转 task-muxnqunk）；e===null 的旧口径日就是正常柱
        // （t 恒有值），有效值在 tooltip 里对照（不可知则注明）。7 天全为 0 时整块不渲染。
        hasDayData ? React.createElement('div', { style: { marginBottom: 8 } },
          React.createElement('div', { style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 4 } }, '近 7 天（总量，含缓存读）'),
          React.createElement('div', { style: { display: 'flex', alignItems: 'flex-end', gap: 4 } },
            days.map(function (k) {
              var c = dayOf(byDay[k])
              var v = c.t || 0
              var isToday = k === todayKey
              var h = v > 0 ? Math.max(3, Math.round(v / maxDay * 32)) : 3
              return React.createElement('div', { key: k, title: k.slice(5) + '：总量 ' + String(v) + ' tok（含缓存读）' + (c.e !== null ? ' / 有效 ' + String(c.e) + ' tok' : '；有效不可知（旧口径日账）'), style: { flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 } },
                React.createElement('div', { style: { width: '100%', height: h, background: isToday ? C.brand : C.nested, border: '1px solid ' + (isToday ? C.brand : C.border), borderRadius: 2 } }),
                React.createElement('span', { style: { fontSize: 8, color: isToday ? C.brand : C.text2, whiteSpace: 'nowrap' } }, k.slice(5)))
            }))) : null,
        React.createElement('div', { style: { display: 'flex', gap: 12, flexWrap: 'wrap' } },
          React.createElement('div', { style: { flex: '1 1 240px', minWidth: 200 } },
            React.createElement('div', { style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 4 } }, '按模型分布（总量）'),
            models.length === 0 ? React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2 } }, '暂无数据') : models.map(function (m) {
              return React.createElement(UsageRow, { key: m.model, label: m.model, value: m.total, max: maxM, color: C.brand, title: m.model + '：总量 ' + String(m.total) + ' tokens（含缓存读）' + (m.eff === null ? '；有效不可知（本模型无分量留账）' : ' · 有效 ' + String(m.eff) + ' tokens（输入+输出+缓存写）') })
            }),
            // 模型分布尾部追加「主窗口（对话）」一条（task-muwsol23）：总量为 0 不渲染；
            // 琥珀色与 run 模型（brand）区分，固定尾部不参与排序，与派发口径并列不混入
            (mw && mw.total > 0) ? React.createElement(UsageRow, { key: 'main-window', label: '主窗口（对话）', value: mw.total, max: maxM, color: C.warn, title: '主窗口（对话）：总量 ' + String(mw.total) + ' tokens（含缓存读）· 有效 ' + String(mw.effective) + ' tokens（不含缓存读）——本会话对话消耗，与看板派发口径并列不混入（不进累计 / Top 8）' }) : null),
          React.createElement('div', { style: { flex: '1 1 240px', minWidth: 200 } },
            React.createElement('div', { style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 4 } }, '任务消耗 Top 8（总量）'),
            top.length === 0 ? React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2 } }, '暂无数据') : top.map(function (x) {
              var t = getTask(x.id)
              return React.createElement(UsageRow, { key: x.id, label: x.title || x.id, value: x.total, max: maxT, color: C.ok, labelColor: t ? C.brand : C.text2, title: x.title + '（总量 ' + String(x.total) + ' tokens（含缓存读） · 其中缓存读 ' + String(x.cacheRead || 0) + (x.eff === null ? '；有效不可知（老卡无五分量留账）' : ' · 有效 ' + String(x.eff) + ' tokens（输入+输出+缓存写）') + ' · ' + (x.runs || 0) + ' 次 run）' + (t ? '——点击查看详情' : ''), onClick: t ? function () { state.detailId = x.id; notify() } : undefined })
            }))),
        // 口径边界：累计 / Top 8 只统计看板派发的 Worker/Verifier run；主窗口对话消耗自 task-muwsol23 起
        // 单列一行 + 模型分布尾部一条并列展示（不越界混入累计/Top8/归属摊派），caption 必须讲清并列关系。
        // 范围说明（task-muwc7hjd）：用户常把 RangeFilter 当成「整页过滤」，但今日大数字与近 7 天柱子
        // 是自身固定口径（今日=本地今天、近 7 天=最近 7 个本地日）——不随范围变，必须在文案里讲清，
        // 否则「选了范围数字没变」看起来像 bug。模型分布/Top8/累计才是范围生效的三处。
        React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginTop: 6, lineHeight: 1.5 } }, '口径：累计与 Top 8 仅看板派发的 Worker/Verifier run（= 一次执行）消耗；主窗口行=本会话对话消耗，与看板派发口径并列不混入（单列一行 + 模型分布尾部一条，不进累计 / Top 8）；主数字（今日 / 近 7 天 / 模型分布 / Top 8 / 主窗口行）均为总量口径（含缓存读）；有效消耗（input+output+cacheWrite，不含缓存读）见悬浮 title'),
        React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginTop: 2, lineHeight: 1.5 } }, '统计范围作用于按模型分布 / 任务消耗 Top 8 / 累计三分量（按 run 的本地日落点过滤）；今日与「近 7 天」为固定口径，不随范围变化。'),
        // 「→ 模型表现」滚动锚链接（task-muxhtgi2 卡3）：一键滚到下方模型×场景八指标表
        // （与详情页 goArbitration 同一 scrollIntoView 原语；目标区空态也挂锚 id，链接始终可达）
        React.createElement('div', { style: { fontSize: C.fsAux, marginTop: 4 } },
          React.createElement('span', { onClick: function () { var el = document.getElementById('tskb-model-perf'); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' }) }, style: { color: C.brand, cursor: 'pointer' }, title: '滚动到下方「模型表现」区：模型 × 场景（角色 × 规模段）八指标对比表' }, '→ 模型表现')))
    }

    // ===== 模型表现区（记分卡卡3，task-muxhtgi2）：八指标表格 × 场景筛选器（本地过滤不重拉）=====
    // 数据源：state.usageSummary.scoreboard——卡2 host 聚合底座（buildScoreboard）挂进 get-tasks 响应，
    //   与 Token 区同通道透传、同一 range 口径（范围切换重拉后随 notify 同步刷新，本区零自持请求）。
    //   每桶 = 模型 × 角色（worker/verifier）× 规模段（small/medium/large，按任务有效 token 分桶）。
    // 本区三件事全部本地现算：
    //   ① 场景筛选器：角色（全部/worker/verifier）+ 规模段（全部/小/中/大）——scoreboard 已在响应里，
    //     筛选只是 buckets 数组 pass，绝不重拉（组件内无 rpc/fetchTasks）；
    //   ② 八指标表格：每 模型×场景桶 一行，八列——有效均值/耗时中位/驳回率/一次通过率/超时率/失败率/
    //     续跑率/缓存命中率；表头列名带 title 口径说明（与卡2 host 注释同源）；
    //   ③ 样本护栏：insufficient（runs<5）行整行灰显 + title 前缀「样本 <5，仅供参考」——
    //     仅供参考，不参与任何「最优」视觉强调（本区 v1 不做任何高亮排名，从源头规避）。
    // 空态：scoreboard 缺字段 / buckets 空 → 「暂无足够 run 数据」（锚 id 照挂，Token 区链接始终可达）；
    //   筛选后空 → 「当前筛选无匹配桶」。
    // 锚点：区根 id='tskb-model-perf'，Token 区 caption 的「→ 模型表现」链接 scrollIntoView 过来。
    var MP_SIZE_LABEL = { small: '小', medium: '中', large: '大' }
    // 率类/耗时格式化：null = 无样本（不假装 0，与 host 同哲学）
    function mpPct(r) { return (r === null || r === undefined || !isFinite(r)) ? '—' : Math.round(r * 100) + '%' }
    function mpDur(ms) { if (ms === null || ms === undefined || !isFinite(ms)) return '—'; var m = Math.round(ms / 60000); if (m < 1) return '<1m'; if (m < 60) return m + 'm'; return (m / 60).toFixed(1) + 'h' }
    // 八列定义：label + title 口径说明 + 取值格式化（口径一句话版与 README 仪表盘段同步维护）
    var MP_COLS = [
      { k: 'effAvg', label: '有效均值', title: '有效 token 均值 = 桶内 run 有效消耗（输入+输出+缓存写，不含缓存读）的均值；无 usage 留账的 run 不进均值（不伪造 0）', fmt: function (b) { return b.effAvg === null ? '—' : fmtTokens(b.effAvg) } },
      { k: 'durMedianMs', label: '耗时中位', title: 'run 耗时（endedAt - at）中位数；P90 见行 title；无合法时刻的 run 不进分布', fmt: function (b) { return mpDur(b.durMedianMs) } },
      { k: 'rejectRate', label: '驳回率', title: '驳回率 = 归因到本桶 run 的验收驳回次数 / 桶内 runs（归因 = 驳回前最近 worker run）', fmt: function (b) { return mpPct(b.rejectRate) } },
      { k: 'firstPassRate', label: '一次通过率', title: '一次通过率 = 桶内 resolved 任务中 rejectCount=0（零驳回）的占比；桶内无 resolved 任务 → —', fmt: function (b) { return mpPct(b.firstPassRate) } },
      { k: 'timeoutRate', label: '超时率', title: '超时率 = outcome 超时落定（timeout/error）的 run / 桶内 runs', fmt: function (b) { return mpPct(b.timeoutRate) } },
      // 失败率列（task-mv73ym6i）：跑崩的 run 不再隐形——incomplete（猝死/未产出结算）/error/failed
      // 计入；terminated 人工终止不计入（人工动作非模型表现）；超时落定走「超时率」列不重复计。
      { k: 'failRate', label: '失败率', title: '失败率 = 跑崩落定（outcome 为 incomplete/error/failed）的 run / 桶内 runs；terminated 人工终止不计入（人工动作非模型表现）；超时落定走「超时率」列，不重复计', fmt: function (b) { return mpPct(b.failRate) } },
      { k: 'resumeRate', label: '续跑率', title: '续跑率 = resume:true 续跑记录 / 桶内 runs', fmt: function (b) { return mpPct(b.resumeRate) } },
      { k: 'cacheHitRate', label: '缓存命中率', title: '缓存命中率 = cacheRead / (input + cacheRead)；⚠️ 跨 provider 口径可能不一（input 是否含缓存读各家不同），对比前先核口径；无 usage 样本 → —', fmt: function (b) { return mpPct(b.cacheHitRate) } }
    ]
    // ===== 按档位小表（task-mvneq4mw）：行=力度三档（轻/标/重），列=runs/驳回/异常/token =====
    // 数据源 sb.bySize（host 装配层 assembleScoreboard 按 run.size 留档归桶；无 size 老 run 归标档，零迁移）。
    // 口径：驳回 = 归因到该档 worker run 的验收驳回；异常 = 超时落定 + 跑崩落定（行 title 拆分）；
    // token = 有效口径（输入+输出+缓存写，与本区八指标同），行 title 附总量（含缓存读）；随统计范围裁剪。
    // 只认 worker/verifier run（hook 恒父模型、不进档位统计）；全部档位零 runs 时整块不渲染（不画空表）。
    var LANE_LABEL = { light: '轻档', standard: '标档', heavy: '重档' }
    function LaneTable(props) {
      var bySize = props.bySize
      if (!bySize) return null
      var lanes = ['light', 'standard', 'heavy']
      var totalRuns = 0
      for (var li = 0; li < lanes.length; li++) totalRuns += (bySize[lanes[li]] && bySize[lanes[li]].runs) || 0
      if (!totalRuns) return null
      var thL2 = { fontSize: C.fsAux, color: C.text2, fontWeight: 600, textAlign: 'left', padding: '2px 4px', borderBottom: '1px solid ' + C.border, whiteSpace: 'nowrap' }
      var thR2 = { fontSize: C.fsAux, color: C.text2, fontWeight: 600, textAlign: 'right', padding: '2px 4px', borderBottom: '1px solid ' + C.border, whiteSpace: 'nowrap', cursor: 'help' }
      var tdL2 = { fontSize: C.fsSub, color: C.text, textAlign: 'left', padding: '3px 4px', borderBottom: '1px solid ' + C.nested, whiteSpace: 'nowrap' }
      var tdR2 = { fontSize: C.fsSub, color: C.text, textAlign: 'right', padding: '3px 4px', borderBottom: '1px solid ' + C.nested, whiteSpace: 'nowrap' }
      return React.createElement('div', { style: { marginTop: 8 } },
        React.createElement('div', { style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 4 } }, '按档位'),
        React.createElement('table', { style: { width: '100%', borderCollapse: 'collapse' } },
          React.createElement('thead', null, React.createElement('tr', null,
            React.createElement('th', { style: thL2 }, '档位'),
            React.createElement('th', { style: thR2, title: '该档已落定 Worker/Verifier run 数（hook 不计入）' }, 'runs'),
            React.createElement('th', { style: thR2, title: '驳回 = 归因到该档 worker run 的验收驳回次数' }, '驳回'),
            React.createElement('th', { style: thR2, title: '异常 = 超时落定（timeout/error）+ 跑崩落定（incomplete/error/failed）的 run 数；terminated 人工终止不计入' }, '异常'),
            React.createElement('th', { style: thR2, title: 'token = 有效口径合计（输入+输出+缓存写，不含缓存读）；行悬浮见总量（含缓存读）' }, 'token'))),
          React.createElement('tbody', null, lanes.map(function (ln) {
            var b = bySize[ln] || { runs: 0, rejected: 0, failed: 0, timeouts: 0, tokSum: 0, effSum: 0 }
            var tip = LANE_LABEL[ln] + '：runs=' + b.runs + '；驳回 ' + b.rejected + '；异常 ' + (b.failed + b.timeouts) + '（超时 ' + b.timeouts + ' + 跑崩 ' + b.failed + '）；token 有效 ' + fmtTokens(b.effSum) + ' · 总量 ' + fmtTokens(b.tokSum) + '（含缓存读）；老 run 无 size 归标档'
            return React.createElement('tr', { key: ln, title: tip },
              React.createElement('td', { style: tdL2 }, LANE_LABEL[ln]),
              React.createElement('td', { style: tdR2 }, String(b.runs)),
              React.createElement('td', { style: tdR2 }, String(b.rejected)),
              React.createElement('td', { style: tdR2 }, String(b.failed + b.timeouts)),
              React.createElement('td', { style: tdR2 }, fmtTokens(b.effSum)))
          }))),
        React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginTop: 4, lineHeight: 1.5 } }, '口径：行 = 力度档位（run.size 派发留档，老 run 无 size 归标档）；只计 Worker/Verifier run（hook 恒父模型不计入）；驳回 = 归因到该档 worker run 的验收驳回；异常 = 超时 + 跑崩；token = 有效口径（悬浮行看总量）；随统计范围裁剪'))
    }
    function ModelPerf(props) {
      var _R = React; var useState = _R.useState
      var _a = useState(state.mpRole || ''), roleF = _a[0], setRoleF = _a[1]
      var _b = useState(state.mpSize || ''), sizeF = _b[0], setSizeF = _b[1]
      function pickRole(v) { state.mpRole = v; setRoleF(v) }
      function pickSize(v) { state.mpSize = v; setSizeF(v) }
      var box = { padding: '12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8, marginBottom: 14 }
      // 范围激活标记与 Token 区同源：scoreboard 由 host 按同一 range 裁剪，范围内数据必须亮明身份
      var tg = activeRange()
      var tgOn = !!(tg.from || tg.to)
      var head = React.createElement('div', { style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 } }, ic('bot', 11), '模型表现',
        tgOn ? React.createElement('span', { style: { fontSize: C.fsAux, fontWeight: 400, color: C.brand, border: '1px solid ' + C.brand, borderRadius: 8, padding: '0 6px' }, title: '本区桶数据已按统计范围过滤（与 Token 区同一 range 口径）：' + rangeLabel() }, '范围内: ' + rangeLabel()) : null)
      var sb = props.sb
      var buckets = (sb && Array.isArray(sb.buckets)) ? sb.buckets : []
      // 空态：无 scoreboard（老 host）/ 无入桶 run → 一句话空态（锚 id 照挂，Token 区链接始终可达）；
      // 按档位小表仍渲染（它不要求学模型名——无模型老 run 也烧了档位 token，档位视图可能恰好还有数据）
      if (!buckets.length) return React.createElement('div', { id: 'tskb-model-perf', style: box }, head, React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2 } }, '暂无足够 run 数据（还没有可入桶的已落定 Worker/Verifier run 留账）'), React.createElement(LaneTable, { bySize: sb && sb.bySize }))
      // 本地筛选：角色 × 规模段，纯数组 pass 不重拉
      var shown = buckets.filter(function (b) { return (!roleF || b.role === roleF) && (!sizeF || b.size === sizeF) })
      function chip(cur, setter, v, label) {
        var on = cur === v
        return React.createElement('button', { onClick: function () { setter(v) }, style: { fontSize: C.fsSub, padding: '1px 8px', border: '1px solid ' + (on ? C.brand : C.border2), borderRadius: 10, background: on ? C.nested : C.card, color: on ? C.brand : C.text2, cursor: 'pointer' } }, label)
      }
      var thL = { fontSize: C.fsAux, color: C.text2, fontWeight: 600, textAlign: 'left', padding: '2px 4px', borderBottom: '1px solid ' + C.border, whiteSpace: 'nowrap' }
      var thR = { fontSize: C.fsAux, color: C.text2, fontWeight: 600, textAlign: 'right', padding: '2px 4px', borderBottom: '1px solid ' + C.border, whiteSpace: 'nowrap', cursor: 'help' }
      var tdL = { fontSize: C.fsSub, color: C.text, textAlign: 'left', padding: '3px 4px', borderBottom: '1px solid ' + C.nested, whiteSpace: 'nowrap' }
      var tdR = { fontSize: C.fsSub, color: C.text, textAlign: 'right', padding: '3px 4px', borderBottom: '1px solid ' + C.nested, whiteSpace: 'nowrap' }
      var insufN = shown.filter(function (b) { return b.insufficient }).length
      return React.createElement('div', { id: 'tskb-model-perf', style: box },
        head,
        // 场景筛选器（本地）：角色 + 规模段两组 chip；右侧计数「显示/总数 · 样本不足 N」
        React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', marginBottom: 6 } },
          React.createElement('span', { style: { fontSize: C.fsSub, color: C.text2 } }, '角色'),
          chip(roleF, pickRole, '', '全部'), chip(roleF, pickRole, 'worker', 'worker'), chip(roleF, pickRole, 'verifier', 'verifier'),
          React.createElement('span', { style: { fontSize: C.fsSub, color: C.text2, marginLeft: 6 } }, '规模段'),
          chip(sizeF, pickSize, '', '全部'), chip(sizeF, pickSize, 'small', '小'), chip(sizeF, pickSize, 'medium', '中'), chip(sizeF, pickSize, 'large', '大'),
          React.createElement('span', { style: { fontSize: C.fsAux, color: C.text2, marginLeft: 'auto' } }, shown.length + '/' + buckets.length + ' 桶' + (insufN ? ' · ' + insufN + ' 桶样本不足' : ''))),
        shown.length === 0 ? React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2, padding: '4px 0' } }, '当前筛选无匹配桶（试试放宽角色/规模段）')
        : React.createElement('div', { style: { overflowX: 'auto' } },
          React.createElement('table', { style: { width: '100%', borderCollapse: 'collapse' } },
            React.createElement('thead', null, React.createElement('tr', null,
              React.createElement('th', { style: thL }, '模型'),
              React.createElement('th', { style: thL }, '场景'),
              React.createElement('th', { style: thR, title: '桶内已落定 run 数；<5 为样本不足，整行灰显仅供参考' }, '样本'),
              MP_COLS.map(function (c) { return React.createElement('th', { key: c.k, style: thR, title: c.title }, c.label) }))),
            React.createElement('tbody', null, shown.map(function (b) {
              // 样本护栏：insufficient 行整行灰显 + title 前缀「样本 <5，仅供参考」，不进任何最优强调
              var tip = (b.insufficient ? '样本 <5，仅供参考——' : '') + b.model + ' × ' + b.role + ' × ' + (MP_SIZE_LABEL[b.size] || b.size) + '：runs=' + b.runs + '；有效总额 ' + fmtTokens(b.effSum) + ' tok；耗时 P90 ' + mpDur(b.durP90Ms) + '（八指标口径见表头 title）'
              return React.createElement('tr', { key: b.model + '|' + b.role + '|' + b.size, title: tip, style: { opacity: b.insufficient ? 0.45 : 1 } },
                React.createElement('td', { style: tdL }, b.model),
                React.createElement('td', { style: tdL }, b.role + '·' + (MP_SIZE_LABEL[b.size] || b.size)),
                React.createElement('td', { style: tdR }, String(b.runs)),
                MP_COLS.map(function (c) { return React.createElement('td', { key: c.k, style: tdR }, c.fmt(b)) }))
            })))),
        React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginTop: 6, lineHeight: 1.5 } }, '口径：每行 = 模型 × 角色 × 规模段桶（规模按任务有效 token：小 <1M / 中 1~10M / 大 >10M）；率类分母为桶内 runs，一次通过率分母为桶内 resolved 任务；失败率 = 跑崩落定（outcome 为 incomplete/error/failed）的 run / 桶内 runs，terminated 人工终止不计入；runs<5 行灰显 = 样本不足仅供参考；随统计范围裁剪（与 Token 区同一 range）'),
        // 按档位小表（task-mvneq4mw）：三档 × runs/驳回/异常/token，挂在八指标表下方
        React.createElement(LaneTable, { bySize: sb && sb.bySize }))
    }

    // ===== 质量趋势区（记分卡卡4，task-muxhtgil）：一次通过率趋势 / 卡时长分布 / 超时率走势 / 续跑成功率 =====
    // 数据源：state.usageSummary.scoreboard.trends——卡2 host 聚合底座（assembleScoreboard）的全局 rollup，
    //   与模型表现区同通道（get-tasks 响应透传）、同一 range 口径（host 已按 run/落定日裁剪，client 只渲染，
    //   组件体内零 rpc/fetchTasks 不重拉）。
    // 四块（P1 质量 KPI 并入的全局视图）：
    //   ① 一次通过率趋势：近 14 天柱形（firstPassByDay：resolved 任务按落定日，当日零驳回占比），今日柱高亮 + 块头标今日值；
    //   ② 卡时长分布：四桶横条（durationBuckets：<10m / 10-30m / 30-60m / >60m，创建→落定墙钟，60m 端点归 30-60m 桶）；
    //   ③ 超时率走势：近 14 天迷你柱行（timeoutByDay：当日超时落定 run / 当日 runs）；
    //   ④ 续跑成功率：resume 续跑 run 的 completed 占比（卡2出参为范围总量口径、无 byDay——迷你行显率 + 成功/次数，不伪造逐日）。
    // 空态灰显：trends 缺字段（老 host）/ 四块皆无数据 → 整区一句灰字（锚 id 照挂）；单块无数据 → 块内灰字「暂无…」。
    // 范围联动：trends 各字段已被 host 按统计范围裁剪，区头带「范围内: …」徽章（与 Token / 模型表现区同源 activeRange）；
    //   近 14 天为固定窗口（设计口径：标今日值），范围落在窗口外时对应日柱为空，caption 写明。
    var QT_DUR_BUCKETS = [
      { k: 'lt10m', label: '<10m', tip: '卡时长 <10 分钟' },
      { k: 'm10to30', label: '10-30m', tip: '卡时长 10~30 分钟' },
      { k: 'm30to60', label: '30-60m', tip: '卡时长 30~60 分钟（含 60m 端点）' },
      { k: 'gt60m', label: '>60m', tip: '卡时长 >60 分钟' }
    ]
    // 近 14 天柱形通用画法（① 通过率 / ③ 超时率共用）：cells = [{ k, rate(null=当日无样本), tip }]
    //   今日柱 brand 高亮 + 率值顶标；无样本日画 3px 灰基线（title 写明无样本，不假装 0%）。
    function qtDayBars(cells, color, todayKey) {
      return React.createElement('div', { style: { display: 'flex', alignItems: 'flex-end', gap: 3, height: 46, minWidth: 0, overflow: 'hidden' } },
        cells.map(function (c) {
          var isToday = c.k === todayKey
          var h = c.rate === null ? 3 : Math.max(4, Math.round(c.rate * 34))
          h = Math.min(22, h) // clamp 柱高：100% 柱封顶 22px——46px 绘图容器扣掉上下率值/日期标签与 gap/描边后不越出，防单日 100% 黑柱向上盖住右列
          var kp = c.k.split('-')
          var dLabel = Number(kp[1]) + '/' + Number(kp[2])
          return React.createElement('div', { key: c.k, style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', gap: 1 }, title: c.tip },
            c.rate !== null ? React.createElement('span', { style: { fontSize: 8, color: isToday ? C.brand : C.text2 } }, mpPct(c.rate)) : null,
            React.createElement('div', { style: { width: '100%', maxWidth: 22, height: h + 'px', borderRadius: 2, background: c.rate === null ? C.nested : (isToday ? C.brand : color), border: '1px solid ' + (isToday ? C.brand : (c.rate === null ? C.border : color)) } }),
            React.createElement('span', { style: { fontSize: 8, color: isToday ? C.brand : C.text2 } }, dLabel))
        }))
    }
    function QualityTrends(props) {
      var sb = props.sb
      var tr = (sb && sb.trends && typeof sb.trends === 'object') ? sb.trends : null
      var box = { padding: '12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8, marginBottom: 14 }
      // 范围激活标记与 Token / 模型表现区同源：trends 由 host 按同一 range 裁剪，范围内数据必须亮明身份
      var tg = activeRange()
      var tgOn = !!(tg.from || tg.to)
      var head = React.createElement('div', { style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 } }, ic('check-circle', 11), '质量趋势',
        tgOn ? React.createElement('span', { style: { fontSize: C.fsAux, fontWeight: 400, color: C.brand, border: '1px solid ' + C.brand, borderRadius: 8, padding: '0 6px' }, title: '本区趋势数据已按统计范围过滤（与 Token 区同一 range 口径）：' + rangeLabel() }, '范围内: ' + rangeLabel()) : null)
      var fpByDay = (tr && tr.firstPassByDay && typeof tr.firstPassByDay === 'object') ? tr.firstPassByDay : {}
      var durB = (tr && tr.durationBuckets && typeof tr.durationBuckets === 'object') ? tr.durationBuckets : null
      var toByDay = (tr && tr.timeoutByDay && typeof tr.timeoutByDay === 'object') ? tr.timeoutByDay : {}
      var rsm = (tr && tr.resume && typeof tr.resume === 'object') ? tr.resume : null
      // 整区空态判定：四块皆无数据（率类按日单元求和 / 时长按四桶求和 / 续跑按 runs）
      var fpSum = 0; for (var fk in fpByDay) { if (Object.prototype.hasOwnProperty.call(fpByDay, fk)) fpSum += (fpByDay[fk] && fpByDay[fk].resolved) || 0 }
      var toSum = 0; for (var tk2 in toByDay) { if (Object.prototype.hasOwnProperty.call(toByDay, tk2)) toSum += (toByDay[tk2] && toByDay[tk2].runs) || 0 }
      var durSum = 0
      if (durB) QT_DUR_BUCKETS.forEach(function (b) { durSum += Number(durB[b.k]) || 0 })
      var rsmRuns = (rsm && rsm.runs) || 0
      if (!tr || (fpSum + toSum + durSum + rsmRuns) === 0) {
        return React.createElement('div', { id: 'tskb-quality-trends', style: box }, head,
          React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2 } }, '暂无足够 run 数据（还没有可统计的已落定 Worker/Verifier run / resolved 任务）'))
      }
      var days14 = lastNDays(14)
      var todayKey = localDayKey()
      // 块头：左块名 + 右侧今日/汇总值（fontWeight 400 小字）
      function blockHead(label, rightEl, tip) {
        return React.createElement('div', { title: tip, style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 4, display: 'flex', alignItems: 'baseline', gap: 6 } }, label,
          rightEl ? React.createElement('span', { style: { marginLeft: 'auto', fontWeight: 400, fontSize: C.fsAux } }, rightEl) : null)
      }
      // ===== ① 一次通过率趋势（近 14 天）：当日率 = 落定 resolved 任务中零驳回（rejectCount=0）占比 =====
      var fpCells = days14.map(function (k) {
        var c = fpByDay[k]
        var resolved = (c && c.resolved) || 0
        var firstPass = (c && c.firstPass) || 0
        return { k: k, rate: resolved ? firstPass / resolved : null, tip: k + '：' + (resolved ? ('一次通过率 ' + mpPct(firstPass / resolved) + '（零驳回 ' + firstPass + ' / 落定 ' + resolved + '）') : '无 resolved 任务落定') }
      })
      var fpHas = false; fpCells.forEach(function (c) { if (c.rate !== null) fpHas = true })
      var fpToday = fpCells[fpCells.length - 1]
      var block1 = React.createElement('div', { style: { flex: '1 1 260px', minWidth: 230, overflow: 'hidden' } },
        blockHead('一次通过率（近 14 天）', React.createElement('span', null, '今日 ', React.createElement('span', { style: { color: fpToday.rate !== null ? C.brand : C.text2, fontWeight: 600 } }, fpToday.rate !== null ? mpPct(fpToday.rate) : '—')), '一次通过率 = 当天落定「已完成」任务里零驳回（rejectCount=0）的占比；驳回 = Verifier 验收判 reject'),
        fpHas ? qtDayBars(fpCells, C.ok, todayKey)
          : React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2 } }, '近 14 天窗口内暂无 resolved 任务落定'))
      // ===== ② 卡时长分布（四桶横条）：创建 → 落定（verifiedAt||resolvedAt）墙钟，含排队/执行/验收全程 =====
      var durMax = 1
      if (durB) QT_DUR_BUCKETS.forEach(function (b) { var v = Number(durB[b.k]) || 0; if (v > durMax) durMax = v })
      var block2 = React.createElement('div', { style: { flex: '1 1 180px', minWidth: 170 } },
        blockHead('卡时长分布', durSum > 0 ? React.createElement('span', null, React.createElement('span', { style: { color: C.text, fontWeight: 600 } }, String(durSum)), ' 张落定卡') : null, '卡时长 = 创建 → 落定的墙钟（含排队/执行/验收全程）'),
        durSum === 0 ? React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2 } }, '暂无时长样本')
        : React.createElement('div', null, QT_DUR_BUCKETS.map(function (b) {
            var v = Number(durB[b.k]) || 0
            var pct = v > 0 ? Math.max(2, Math.round(v / durMax * 100)) : 0
            return React.createElement('div', { key: b.k, style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }, title: b.tip + '：' + v + ' 张（创建→落定墙钟，含排队 / 执行 / 验收全程）' },
              React.createElement('span', { style: { width: 44, fontSize: C.fsSub, color: C.text2, textAlign: 'right', flexShrink: 0 } }, b.label),
              React.createElement('div', { style: { flex: 1, height: 8, background: C.nested, borderRadius: 4, overflow: 'hidden' } },
                React.createElement('div', { style: { height: '100%', width: pct + '%', background: C.brand, borderRadius: 4, transition: 'width .3s' } })),
              React.createElement('span', { style: { width: 24, fontSize: C.fsSub, color: C.text2, flexShrink: 0 } }, String(v)))
          })))
      // ===== ③ 超时率走势（近 14 天迷你柱行）：当日率 = 超时落定（timeout/error）run / 当日 runs =====
      var toCells = days14.map(function (k) {
        var c = toByDay[k]
        var runs = (c && c.runs) || 0
        var timeouts = (c && c.timeout) || 0
        return { k: k, rate: runs ? timeouts / runs : null, tip: k + '：' + (runs ? ('超时率 ' + mpPct(timeouts / runs) + '（超时 ' + timeouts + ' / run ' + runs + '）') : '无 run 落定') }
      })
      var toHas = false; toCells.forEach(function (c) { if (c.rate !== null) toHas = true })
      var toToday = toCells[toCells.length - 1]
      var block3 = React.createElement('div', { style: { flex: '1 1 260px', minWidth: 230, overflow: 'hidden' } },
        blockHead('超时率走势（近 14 天）', React.createElement('span', null, '今日 ', React.createElement('span', { style: { color: toToday.rate !== null ? C.warn : C.text2, fontWeight: 600 } }, toToday.rate !== null ? mpPct(toToday.rate) : '—')), '超时率 = 超时落定（timeout/error）的 run 占当天 run 的比例'),
        toHas ? qtDayBars(toCells, C.warn, todayKey)
          : React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2 } }, '近 14 天窗口内暂无 run 落定'))
      // ===== ④ 续跑成功率（范围总量口径，卡2出参无 byDay）：resume:true 续跑记录中 completed 占比 =====
      var rsmRate = (rsm && typeof rsm.rate === 'number' && isFinite(rsm.rate)) ? rsm.rate : null
      var block4 = React.createElement('div', { style: { flex: '1 1 180px', minWidth: 170 } },
        blockHead('续跑成功率', rsmRuns > 0 ? React.createElement('span', null, React.createElement('span', { style: { color: C.text, fontWeight: 600 } }, String((rsm && rsm.completed) || 0) + '/' + rsmRuns), ' 续跑成功') : null, '续跑成功率 = resume 续跑记录中 outcome=completed 的占比；续跑 = 前次超时/失败后继续跑'),
        rsmRuns === 0 ? React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2 } }, '暂无续跑记录')
        : React.createElement('div', { title: '续跑成功率 = resume:true 续跑记录中 outcome=completed 的占比（范围总量口径，host 出参无逐日）；续跑 = 前次 run 超时/失败后续跑' },
            React.createElement('div', { style: { fontSize: 16, fontWeight: 700, color: rsmRate !== null ? C.ok : C.text2 } }, rsmRate !== null ? mpPct(rsmRate) : '—'),
            React.createElement('div', { style: { height: 6, background: C.nested, borderRadius: 3, overflow: 'hidden', marginTop: 4 } },
              React.createElement('div', { style: { height: '100%', width: (rsmRate !== null ? Math.round(rsmRate * 100) : 0) + '%', background: C.ok, borderRadius: 3, transition: 'width .3s' } }))))
      return React.createElement('div', { id: 'tskb-quality-trends', style: box },
        head,
        React.createElement('div', { style: { display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 8 } }, block1, block2),
        React.createElement('div', { style: { display: 'flex', gap: 16, flexWrap: 'wrap' } }, block3, block4),
        // 口径 caption：一句讲清统计本体（看板派发 run / 任务落定）+ 驳回定义 + 固定窗口与范围的关系
        React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginTop: 8, lineHeight: 1.5 } }, '口径：仅看板派发的 Worker/Verifier run 与任务落定记录（按本地日落点，随统计范围裁剪）；一次通过率 = 当日落定 resolved 任务中零驳回占比（驳回 = 验收 verdict rejected，归因驳回前最近 worker run）；超时 = run 落定 timeout/error；续跑成功率 = resume 续跑记录中 completed 占比（范围总量口径，无逐日）；卡时长 = 创建 → 落定墙钟（含排队 / 验收）。通过率与超时率为近 14 天固定窗口——范围落在窗口外时对应日柱为空'))
    }

    // ===== 驳回聚类区（记分卡卡5，task-muxhu1zv）：驳回原因 Top3 +「建议沉淀为约定」文本（一键复制）=====
    // 数据源：state.usageSummary.scoreboard.rejectionClusters——host 规则法聚类（关键词模板，首命中归类；
    //   按驳回消息自身日落点随统计范围裁剪），与卡3/卡4 同通道透传，本区只渲染零 rpc（不重拉）。
    //   每行 = TopN 类目 + 占比（count/total）+ 结构化建议文本 + 「复制」按钮（建议文本进剪贴板，
    //   沉淀动作人工——v1 只输出文本，不代调 notes 插件）；代表原文（截断 80 字 ×≤3 条）放行 title 悬浮。
    // 缺省兼容：老 host 无 rejectionClusters 字段 → 返回 null 整块不渲染（与 HealthHints 同哲学）；
    //   有字段但 total=0 → 区头 + 一句空态「暂无驳回记录」。
    function RejectionClusters(props) {
      var _R = React; var useState = _R.useState
      var _c = useState(''), copiedId = _c[0], setCopiedId = _c[1]
      var sb = props.sb
      var rc = sb && sb.rejectionClusters
      if (!rc || typeof rc !== 'object') return null // 老 host 缺字段：整块不渲染（零残留）
      var box = { padding: '12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8, marginBottom: 14 }
      var tg = activeRange()
      var tgOn = !!(tg.from || tg.to)
      var head = React.createElement('div', { style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 } }, ic('flask-conical', 11), '驳回聚类',
        tgOn ? React.createElement('span', { style: { fontSize: C.fsAux, fontWeight: 400, color: C.brand, border: '1px solid ' + C.brand, borderRadius: 8, padding: '0 6px' }, title: '本区已按统计范围过滤（按驳回消息本地日落点，与 Token 区同一 range）：' + rangeLabel() }, '范围内: ' + rangeLabel()) : null)
      var top = Array.isArray(rc.top) ? rc.top : []
      if (!rc.total || !top.length) {
        return React.createElement('div', { id: 'tskb-rejection-clusters', style: box }, head,
          React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2 } }, '暂无驳回记录（验收驳回后会按关键词模板聚类出 Top3 类目与约定建议）'))
      }
      // 复制建议文本：clipboard API 不可用/被拒时静默降级（按钮不变样，下轮再试）
      function copySugg(c) {
        var text = String(c.suggestion || '')
        if (!text) return
        try {
          navigator.clipboard.writeText(text).then(function () {
            setCopiedId(c.id); setTimeout(function () { setCopiedId('') }, 2000)
          }, function () {})
        } catch (_) {}
      }
      return React.createElement('div', { id: 'tskb-rejection-clusters', style: box },
        head,
        top.map(function (c, i) {
          var tip = (c.samples && c.samples.length) ? '代表原文：\n' + c.samples.map(function (s) { return '· ' + s }).join('\n') : '（无代表原文）'
          return React.createElement('div', { key: c.id, title: tip, style: { marginBottom: 6, paddingBottom: 6, borderBottom: i < top.length - 1 ? '1px solid ' + C.nested : 'none' } },
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: C.fsSub } },
              React.createElement('span', { style: { color: C.warn, fontWeight: 700 } }, 'Top' + (i + 1)),
              React.createElement('span', { style: { color: C.text, fontWeight: 600 } }, c.label),
              React.createElement('span', { style: { color: C.text2, fontSize: C.fsSub } }, c.pct + '%（' + c.count + '/' + rc.total + '）'),
              React.createElement('button', { onClick: function () { copySugg(c) }, title: '复制「建议沉淀为约定」文本（粘贴到派发约定/Worker prompt，沉淀动作人工）', style: { marginLeft: 'auto', fontSize: C.fsAux, padding: '1px 8px', border: '1px solid ' + C.border2, borderRadius: 9, background: C.card, color: copiedId === c.id ? C.ok : C.text2, cursor: 'pointer' } }, copiedId === c.id ? '✅ 已复制' : '📋 复制约定建议')),
            React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, lineHeight: 1.5, marginTop: 2 } }, String(c.suggestion || '')))
        }),
        React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginTop: 4, lineHeight: 1.5 } }, '口径：规则法关键词模板聚类（首命中归类，不上 embedding）；占比分母 = ' + (tgOn ? '范围内' : '') + '驳回总数（' + rc.total + ' 条）' + (rc.restCount ? '；另有 ' + rc.restCount + ' 类未进 Top3' : '') + '；建议文本一键复制后人工沉淀为约定'))
    }

    // ===== 架构健康提示区（架构自省 L1 · 数据源：state.healthHints）=====
    // healthHints 由 host lib/health.mjs 的 computeHealthHints(tasks) 每次请求现算（纯函数零存储零 IO）：
    //   [{ level: 'warn'|'info', text }]。kernel fetchTasks 已将其与 tasks 同源透传进 state.healthHints，
    //   本组件不再自持 rpc('get-tasks')（消灭仪表盘打开期间的 3s 双轮询），随面板 notify 重渲染同步刷新。
    //   缺省兼容：老 host 无此字段 / 非数组 / 空数组 → 返回 null，整块不渲染（零残留）。无按钮无状态。
    function HealthHints() {
      var hints = (Array.isArray(state.healthHints) ? state.healthHints : []).filter(function (h) { return h && h.text })
      if (!hints.length) return null
      // 三级配色：err=🚨 红（C.err，数据安全红线）；warn=⚠️ 琥珀（C.warn）；info=ℹ️ 蓝灰（DSH 现有 business 信息色）
      var infoColor = 'var(--dsw-alias-state-business-primary)'
      return React.createElement('div', { style: { padding: '12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8, marginBottom: 14 } },
        React.createElement('div', { style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 } }, ic('activity', 11), '架构健康'),
        // 术语白话（巡检 n-muyg5m7o5r00）：settle/touches/p90 等黑话第一屏无解，补一行术语说明
        React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginBottom: 5, lineHeight: 1.5 } }, '运行时自检告警，多为自动恢复的瞬时异常。术语：settle = 任务结算通道；touches = 任务声明的改动文件（文件锁）；p90 = 执行时长第 90 百分位'),
        hints.map(function (h, i) {
          var warn = h.level === 'warn'
          var err = h.level === 'err'
          var col = err ? C.err : (warn ? C.warn : infoColor)
          return React.createElement('div', { key: i, style: { display: 'flex', alignItems: 'baseline', gap: 5, fontSize: C.fsSub, lineHeight: 1.5, color: col, marginBottom: 3 } },
            React.createElement('span', { style: { flexShrink: 0 } }, err ? '🚨' : (warn ? '⚠️' : 'ℹ️')),
            React.createElement('span', null, String(h.text)))
        }))
    }

    // ===== 存储清理区（已结算会话清理，task-mv2131cz）：数据源 host 端 cleanup-preview / cleanup-run =====
    // preview 纯读盘零副作用；run 需 confirm:true 二次确认（删除不可恢复，token 账已入卡不受影响）。
    // 可删判定口径在 host lib/cleanup.mjs：卡龄主闸（卡归档满 cleanupRetentionDays 天）+ 三底闸（落定/不活跃/路径安全）。
    function fmtBytes(n) {
      var v = Number(n) || 0
      if (v >= 1073741824) return (v / 1073741824).toFixed(1) + ' GB'
      if (v >= 1048576) return (v / 1048576).toFixed(v >= 10485760 ? 0 : 1) + ' MB'
      if (v >= 1024) return (v / 1024).toFixed(v >= 10240 ? 0 : 1) + ' KB'
      return String(v) + ' B'
    }
    function StorageCleanup() {
      var _R = React; var useState = _R.useState
      var _p = useState(null), prev = _p[0], setPrev = _p[1]
      var _o = useState(false), open = _o[0], setOpen = _o[1]
      var _r = useState(null), report = _r[0], setReport = _r[1]
      var _m = useState(''), msg = _m[0], setMsg = _m[1]
      var _b = useState(false), busy = _b[0], setBusy = _b[1]
      var _c = useState(false), confirmOn = _c[0], setConfirmOn = _c[1]
      function preview() {
        setBusy(true); setMsg('')
        rpc('cleanup-preview').then(function (r) {
          if (r && r.ok) { setPrev(r); setReport(null); setConfirmOn(false) } else { setMsg((r && r.error) || '预览失败') }
          setBusy(false)
        }).catch(function (e) { setMsg('预览失败: ' + (e && e.message || e)); setBusy(false) })
      }
      function runClean() {
        setBusy(true); setMsg('')
        rpc('cleanup-run', { confirm: true }).then(function (r) {
          setReport(r); setPrev(null); setConfirmOn(false); setBusy(false)
          if (r && r.ok) { if (typeof fetchTasks === 'function') fetchTasks() } else { setMsg((r && r.error) || '清理失败') }
        }).catch(function (e) { setMsg('清理失败: ' + (e && e.message || e)); setBusy(false) })
      }
      var box = { padding: '12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8, marginBottom: 14 }
      var head = React.createElement('div', { style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 } }, ic('trash-2', 11), '存储清理')
      var btn = { fontSize: C.fsSub, padding: '2px 10px', border: '1px solid ' + C.border, borderRadius: 5, background: C.card, color: C.text, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }
      var dangerBtn = { fontSize: C.fsSub, padding: '2px 10px', border: '1px solid ' + C.err, borderRadius: 5, background: C.card, color: C.err, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }
      function skippedLine(s, i) {
        return React.createElement('div', { key: 'sk' + i, style: { fontSize: C.fsAux, color: C.text2, marginBottom: 2 } },
          React.createElement('span', { style: { color: C.warn } }, '⏭ '), String(s.id || '').slice(0, 14) + '…：' + (s.text || s.reason || ''))
      }
      return React.createElement('div', { style: box },
        head,
        React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
          React.createElement('button', { onClick: preview, disabled: busy, style: btn, title: '扫描本看板归档超过保留天数的卡片的会话，估算可释放空间（只读不删）' }, ic('refresh-cw', 11), busy ? '扫描中…' : '预览可清理会话'),
          prev ? React.createElement('span', { style: { fontSize: C.fsSub, color: C.text } }, prev.total > 0 ? ('可删 ' + prev.total + ' 个会话 · 约 ' + fmtBytes(prev.totalBytes)) : '无可删会话') : null,
          prev && prev.total > 0 ? React.createElement('button', { onClick: function () { setOpen(!open); setConfirmOn(false) }, style: btn }, ic(open ? 'chevron-up' : 'chevron-down', 10), open ? '收起明细' : '展开明细') : null,
          prev && prev.total > 0 ? (confirmOn ? React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
              React.createElement('button', { onClick: runClean, disabled: busy, style: dangerBtn, title: '确认删除不可恢复；token 账已入卡不受影响' }, ic('check', 11), '确认清理（不可恢复）'),
              React.createElement('button', { onClick: function () { setConfirmOn(false) }, style: btn }, '取消'))
            : React.createElement('button', { onClick: function () { setConfirmOn(true) }, disabled: busy, style: btn, title: '删除不可恢复；token 账已入卡不受影响' }, ic('trash-2', 11), '清理')) : null),
        msg ? React.createElement('div', { style: { fontSize: C.fsAux, color: C.err, marginTop: 4 } }, msg) : null,
        report && report.ok ? React.createElement('div', { style: { fontSize: C.fsSub, color: C.text, marginTop: 5 } },
          '✅ 已释放约 ' + fmtBytes(report.freedBytes) + '（删除 ' + report.deleted + ' 个会话' + ((report.skipped && report.skipped.length) ? ' · 跳过 ' + report.skipped.length + ' 个' : '') + '）') : null,
        report && report.ok && report.skipped && report.skipped.length ? React.createElement('div', { style: { marginTop: 4 } }, report.skipped.map(skippedLine)) : null,
        open && prev && prev.total > 0 ? React.createElement('div', { style: { marginTop: 6, borderTop: '1px solid ' + C.nested, paddingTop: 5 } },
          React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginBottom: 4 } }, '可删会话（会话目录 + projcache 缓存一并删除）'),
          (prev.byTask || []).map(function (b) {
            return React.createElement('div', { key: b.taskId, style: { marginBottom: 3, fontSize: C.fsAux, color: C.text2 } },
              React.createElement('span', { style: { color: C.brand } }, shortId(b.title)), '：' + b.count + ' 个 · 约 ' + fmtBytes(b.bytes))
          }),
          React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginTop: 2 } }, '数据来源：本看板 runs[] 里所属卡已归档超过 ' + (state.cleanupRetentionDays || 7) + ' 天、且 outcome 已落定并已不活跃的 Worker/Verifier 会话；token 账早已记入卡片，删除不影响任何统计。')
        ) : null,
        prev && prev.total === 0 && prev.skipped && prev.skipped.length ? React.createElement('div', { style: { marginTop: 5 } },
          React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginBottom: 3 } }, '无符合条件可删的会话（跳过项）'),
          prev.skipped.slice(0, 8).map(skippedLine)) : null)
    }

    function Dashboard() {
      var stats = computeStats(state.tasks); var statusOrder = ['pending', 'in-progress', 'verifying', 'resolved', 'blocked', 'archived']; var prioOrder = ['critical', 'high', 'medium', 'low']
      return React.createElement('div', null,
        React.createElement(RangeFilter),
        React.createElement(GlobalBoards),
        React.createElement('div', { style: { display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' } }, React.createElement(StatCard, { label: '总任务', value: stats.total, color: C.text }), React.createElement(StatCard, { label: '待办', value: stats.byStatus['pending'] || 0, color: C.text2 }), React.createElement(StatCard, { label: '进行中', value: stats.byStatus['in-progress'] || 0, color: C.brand }), React.createElement(StatCard, { label: '验证中', value: stats.byStatus['verifying'] || 0, color: C.warn }), React.createElement(StatCard, { label: '已完成', value: stats.byStatus['resolved'] || 0, color: C.ok }), React.createElement(StatCard, { label: '已归档', value: stats.byStatus['archived'] || 0, color: C.text2 })),
        React.createElement(HealthHints),
        React.createElement(StorageCleanup),
        React.createElement(TokenUsage, { usage: state.usageSummary }),
        // 模型表现区（卡3）：Token 区正下方；scoreboard 随 usageSummary 同通道透传（老 host 缺字段 → null → 空态）
        React.createElement(ModelPerf, { sb: (state.usageSummary && state.usageSummary.scoreboard) || null }),
        // 质量趋势区（卡4）：模型表现区正下方；同一 scoreboard 出参的 trends 全局 rollup（老 host 缺字段 → null → 空态灰显）
        React.createElement(QualityTrends, { sb: (state.usageSummary && state.usageSummary.scoreboard) || null }),
        // 驳回聚类区（卡5）：质量趋势区正下方；scoreboard.rejectionClusters（老 host 缺字段 → 组件返回 null 整块不渲染）
        React.createElement(RejectionClusters, { sb: (state.usageSummary && state.usageSummary.scoreboard) || null }),
        React.createElement('div', { style: { display: 'flex', gap: 14, marginBottom: 14, flexWrap: 'wrap' } },
          React.createElement('div', { style: { flex: '1 1 0', minWidth: 200, padding: '12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8 } }, React.createElement('div', { style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 6 } }, '按状态分布'), statusOrder.map(function (s) { return React.createElement(BarRow, { key: s, label: statusLabels[s] || s, count: stats.byStatus[s] || 0, total: stats.total, color: statusColors[s] || C.brand }) })),
          React.createElement('div', { style: { flex: '1 1 0', minWidth: 200, padding: '12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8 } }, React.createElement('div', { style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 6 } }, '按优先级分布'), prioOrder.map(function (p) { return React.createElement(BarRow, { key: p, label: prioLabel[p] || p, count: stats.byPriority[p] || 0, total: stats.total, color: prioColor[p] || C.brand }) }))),
        React.createElement('div', { style: { display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' } }, React.createElement(StatCardDual, { label1: '平均排队', value1: stats.avgQueue, label2: '平均执行', value2: stats.avgExec, title: '耗时口径三分离：⏳ 排队 = 创建 → 被领取（等了多久）；⏱ 执行 = 被领取 → 完成（干了多久）；均不含验收时长' }), React.createElement(StatCard, { label: '平均验证时间', value: stats.avgVerify }), React.createElement(StatCard, { label: '今日完成', value: stats.todayDone, color: C.ok })),
        React.createElement(ResearchRoiRow, { roi: stats.roi }),
        React.createElement(TrendChart, { data: stats.dailyDone }),
        Object.keys(stats.byAgent).length > 0 ? React.createElement('div', { style: { padding: '12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8, marginBottom: 14 } }, React.createElement('div', { style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 6 } }, 'Agent 负载（进行中+验证中）'), Object.keys(stats.byAgent).map(function (aid) { return React.createElement('div', { key: aid, style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3, fontSize: C.fsSub } }, React.createElement(ActorLink, { id: aid }), React.createElement('span', { style: { color: C.text2 } }, stats.byAgent[aid] + ' 个任务')) })) : null,
        React.createElement('div', { style: { padding: '12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8 } }, React.createElement('div', { style: { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 6 } }, '最近活跃'), stats.recentActivity.length === 0 ? React.createElement('div', { style: { fontSize: C.fsSub, color: C.text2 } }, '暂无记录') : stats.recentActivity.map(function (a, i) { return React.createElement('div', { key: i, style: { fontSize: C.fsSub, color: C.text2, marginBottom: 3, display: 'flex', gap: 4, alignItems: 'center' } }, React.createElement('span', { style: { color: statusColors[a.to] || C.brand, fontWeight: 600 } }, statusLabels[a.to] || a.to), React.createElement('span', { style: { color: C.text, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, a.title), React.createElement(ActorLink, { id: a.actor }), React.createElement('span', null, ago(a.timestamp))) })))
    }

    // 工作模式选择器（v75）：boardMode/teamMode 双开关收敛为一维三档，点击走 set-work-mode 单入口。
    // 老 RPC（set-board-mode/set-team-mode）在服务端保留兼容，UI 不再使用。
    function WorkModeSwitch(props) {
      var cur = props.mode || 'auto'
      // 乐观 UI（task-mw0e51zd，用户反馈「切模式好几秒才显示成功」）：点击瞬间先本地翻转 state.workMode + notify
      // 立即渲染（TopPanel 订阅链 setWorkModeState(state.workMode) → 按钮组高亮当场切换），RPC 后台落盘；
      // 成功后照常 fetchTasks（3s 轮询 + hash 对账天然收敛，乐观值与服务器一致时无感）；
      // 失败回弹到闭包捕获的前值 prev（同样 notify 立即复位）。服务端语义/校验不动。
      function pick(m) {
        if (m === cur) return
        var prev = cur
        state.workMode = m; notify()
        rpc('set-work-mode', { mode: m }).then(fetchTasks).catch(function () { state.workMode = prev; notify() })
      }
      // 档位文案：名称 + 一句说明（说明常驻显示在按钮内，选中态高亮不可用 title 才看得到）
      var opts = [
        { k: 'list', name: '清单模式', desc: '只读清单，不自动派发', icon: 'clipboard-list' },
        { k: 'auto', name: '自动派发', desc: '建卡即派给后台子代理', icon: 'zap' },
        { k: 'team', name: 'Team 托管', desc: '草稿起步，你裁决全流程', icon: 'users' }
      ]
      var btnBase = { border: 'none', cursor: 'pointer', fontWeight: 500, textAlign: 'center', display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: 1, padding: '3px 9px', transition: 'all .15s', lineHeight: 1.25 }
      return React.createElement('div', { title: '工作模式（清单 / 自动派发 / Team 托管）——歧义裁决、Verifier 验收、文件锁（touches）排他在三档下全部生效', style: { display: 'inline-flex', borderRadius: 8, border: '1px solid ' + C.border, overflow: 'hidden', background: C.card } }, opts.map(function (o) {
        var on = cur === o.k
        return React.createElement('button', {
          key: o.k, onClick: function () { pick(o.k) }, title: o.name + '：' + o.desc,
          style: Object.assign({}, btnBase, on ? { background: C.brand, color: C_INV } : { background: 'transparent', color: C.text2 })
        },
          React.createElement('span', { style: { fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 3 } }, ic(o.icon, 11), o.name),
          React.createElement('span', { style: { fontSize: 9, opacity: on ? 0.85 : 0.7, whiteSpace: 'nowrap' } }, o.desc))
      }))
    }

    // 并发输入（设置弹层「池配置」Worker/Verifier 两行）。边界口径（task-mvzoq3ov，实证 n-mvmtsf9axnn4）：
    // 旧版 commit 边界是 n >= 0（允许输入/步进到 0），而服务端当时 `value || 3` 把 0 静默改写成 3——
    // 用户设 0 想「暂停派发」，实际看到的是「限制完全没生效」外加一条 from→to:3 的错向审计行。
    // 现口径：下限取 props.min，**maxWorkers 传 min:1**（1 是合法最小值；暂停派发请切「清单模式」），
    // Verifier 并发显式传 min:0（0=不要 Verifier，语义合法）；越界值失焦/回车即回弹服务端权威值（不写服务端），
    // input title 给出下限与出路（「最少 1（暂停派发请切清单模式）」）。
    function PoolCfg(props) { var _R = React; var useState = _R.useState, useEffect = _R.useEffect; var lo = props.min === undefined ? 1 : props.min; var _a = useState(String(props.value)), val = _a[0], setVal = _a[1]; var _b = useState(false), dirty = _b[0], setDirty = _b[1]; useEffect(function () { setVal(String(props.value)); setDirty(false) }, [props.value]); function commit(v) { var n = parseInt(v, 10); if (isNaN(n) || n < lo || n > 10) { setVal(String(props.value)); setDirty(false); return } setVal(String(n)); setDirty(false); rpc('set-board-config', { key: props.cfgKey, value: n }).then(fetchTasks).catch(function () {}) } function step(d) { var n = parseInt(val, 10); if (isNaN(n)) n = lo; commit(String(Math.max(lo, Math.min(10, n + d)))) } var miniBtn = { fontSize: C.fsAux, padding: '0px 4px', border: '1px solid ' + C.border2, borderRadius: 2, background: C.nested, color: C.text2, cursor: 'pointer', lineHeight: '14px' }; return React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 1, fontSize: C.fsSub, color: C.text2 } }, props.label, React.createElement('button', { onClick: function () { step(-1) }, title: '减 1', style: miniBtn }, '−'), React.createElement('input', { value: val, title: props.tip || (lo + ' ~ 10'), onChange: function (e) { setVal(e.target.value); setDirty(e.target.value !== String(props.value)) }, onBlur: function () { if (dirty) commit(val) }, onKeyDown: function (e) { if (e.key === 'Enter') commit(val) }, style: { width: 22, padding: '0px 2px', fontSize: C.fsAux, textAlign: 'center', border: '1px solid ' + (dirty ? C.brand : C.border2), borderRadius: 2, background: C.card, color: C.text } }), React.createElement('button', { onClick: function () { step(1) }, title: '加 1', style: miniBtn }, '＋'), dirty ? React.createElement('button', { onClick: function () { commit(val) }, title: '应用', style: { fontSize: C.fsAux, padding: '0px 5px', border: 'none', borderRadius: 2, background: C.brand, color: C_INV, cursor: 'pointer', lineHeight: '14px', fontWeight: 600, display: 'inline-flex', alignItems: 'center' } }, ic('check', 9)) : null) }
    function MinCfg(props) {
      var _R = React; var useState = _R.useState, useEffect = _R.useEffect
      var _a = useState(String(props.value)), val = _a[0], setVal = _a[1]
      var _b = useState(false), dirty = _b[0], setDirty = _b[1]
      useEffect(function () { setVal(String(props.value)); setDirty(false) }, [props.value])
      function commit(v) {
        var n = parseInt(v, 10)
        if (isNaN(n) || n < props.min || n > props.max) { setVal(String(props.value)); setDirty(false); return }
        setVal(String(n)); setDirty(false); rpc('set-board-config', { key: props.cfgKey, value: n }).then(function (r) { if (typeof props.onSaved === 'function') props.onSaved(r); return fetchTasks() }).catch(function () {})
      }
      return React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: C.fsSub, color: C.text2 } },
        props.label,
        React.createElement('input', {
          value: val, title: props.tip || (props.min + ' ~ ' + props.max + ' 分钟'),
          onChange: function (e) { setVal(e.target.value); setDirty(e.target.value !== String(props.value)) },
          onBlur: function () { if (dirty) commit(val) },
          onKeyDown: function (e) { if (e.key === 'Enter') commit(val) },
          style: { width: 38, padding: '0px 3px', fontSize: C.fsAux, textAlign: 'center', border: '1px solid ' + (dirty ? C.brand : C.border2), borderRadius: 2, background: C.card, color: C.text }
        }),
        React.createElement('span', { style: { fontSize: C.fsAux, color: C.text2 } }, '分'),
        dirty ? React.createElement('button', { onClick: function () { commit(val) }, title: '应用', style: { fontSize: C.fsAux, padding: '0px 5px', border: 'none', borderRadius: 2, background: C.brand, color: C_INV, cursor: 'pointer', lineHeight: '14px', fontWeight: 600, display: 'inline-flex', alignItems: 'center' } }, ic('check', 9)) : null)
    }
    // 清理保留天数输入（卡龄主闸设置项 cleanupRetentionDays，1~90 天）：与 MinCfg 同款受控输入 + 失焦/回车提交，
    // 越界值直接回弹到服务端权威值（不留脏态），成功走 set-board-config → fetchTasks 由服务端权威值纠偏。
    function RetentionCfg(props) {
      var _R = React; var useState = _R.useState, useEffect = _R.useEffect
      var _a = useState(String(props.value)), val = _a[0], setVal = _a[1]
      var _b = useState(false), dirty = _b[0], setDirty = _b[1]
      useEffect(function () { setVal(String(props.value)); setDirty(false) }, [props.value])
      function commit(v) {
        var n = parseInt(v, 10)
        if (isNaN(n) || n < 1 || n > 90) { setVal(String(props.value)); setDirty(false); return }
        setVal(String(n)); setDirty(false); rpc('set-board-config', { key: 'cleanupRetentionDays', value: n }).then(fetchTasks).catch(function () {})
      }
      return React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: C.fsSub, color: C.text2 } },
        props.label,
        React.createElement('input', {
          value: val, title: props.tip || ('1 ~ 90 天，默认 7'),
          onChange: function (e) { setVal(e.target.value); setDirty(e.target.value !== String(props.value)) },
          onBlur: function () { if (dirty) commit(val) },
          onKeyDown: function (e) { if (e.key === 'Enter') commit(val) },
          style: { width: 38, padding: '0px 3px', fontSize: C.fsAux, textAlign: 'center', border: '1px solid ' + (dirty ? C.brand : C.border2), borderRadius: 2, background: C.card, color: C.text }
        }),
        React.createElement('span', { style: { fontSize: C.fsAux, color: C.text2 } }, '天'),
        dirty ? React.createElement('button', { onClick: function () { commit(val) }, title: '应用', style: { fontSize: C.fsAux, padding: '0px 5px', border: 'none', borderRadius: 2, background: C.brand, color: C_INV, cursor: 'pointer', lineHeight: '14px', fontWeight: 600, display: 'inline-flex', alignItems: 'center' } }, ic('check', 9)) : null)
    }

    // ===== 取模来源角标（task-mvnyc8vo，用户「能看到子 agent 当前在用什么模型跑」）=====
    // board/parent=常规继承路径不标（绝大多数，标了反成噪音）；其余路径给小角标，一眼看出本次取模走了哪条路：
    // card=卡级特例「卡」/ lane=档位路由「档」/ fallback=备用模型链「备」/ cooldown-downgrade=冷却降档「降」。
    var MODEL_SRC_BADGE = { card: '卡', lane: '档', fallback: '备', 'cooldown-downgrade': '降' }
    var MODEL_SRC_LABEL = { card: '卡级特例', lane: '档位路由', board: '板级模型', parent: '继承父模型', fallback: '备用模型链', 'cooldown-downgrade': '冷却降档' }
    function modelSourceBadge(src) {
      if (!src || src === 'board' || src === 'parent') return null
      return React.createElement('span', { title: '取模来源：' + (MODEL_SRC_LABEL[src] || src), style: { fontSize: 8, padding: '0 3px', borderRadius: 3, border: '1px solid ' + C.warn, color: C.warn, lineHeight: '11px', flexShrink: 0 } }, MODEL_SRC_BADGE[src] || src)
    }

    function PoolStatus() {
      var ps = state.poolStatus
      if (!ps) return null
      var wBusy = (ps.workers || []).filter(function (w) { return w.busy })
      var vBusy = (ps.verifiers || []).filter(function (v) { return v.busy })
      var wActive = wBusy.length
      var wTotal = state.maxWorkers // 分母=并发上限而非当前池实例数，空闲也显示 0/上限
      var vActive = vBusy.length
      var vTotal = state.maxVerifiers
      // 拆解官可见性（task-mvomad6c ①）：decomposer 与 hook 同归 verifiers 桶，靠条目 role 择出——
      // 在跑时于 Verifier 计数旁独立亮「🧩 拆解中 ×N」。Verifier x/y 计数口径不变（并发位占用语义：
      // decomposer 计 verifier 位，剔掉会让水位失真）；缺 role 字段的老快照条目零渲染（能力检测）。
      var decBusy = vBusy.filter(function (v) { return v.role === 'decomposer' })
      // 在跑子代理模型可见（task-mvnyc8vo）：每个 busy run 渲染 model 小芯片 + 取模来源角标，
      // 与执行池成员卡同口径；缺 model 字段的老数据条目不渲染芯片。
      var chips = wBusy.concat(vBusy).filter(function (m) { return !!m.model })
      return React.createElement('span', { style: { fontSize: 9, color: C.text2, display: 'inline-flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' } },
        // 池水位标注（反馈 n-mut9rzoq3flu / n-muyg4wl9208c）：裸数字第一屏无解，补可见文字标签 + title
        React.createElement('span', { title: '活跃 Worker 数/上限（⚡ = 在跑）', style: { display: 'inline-flex', alignItems: 'center', gap: 2 } }, ic('zap', 10), 'Worker ' + wActive + '/' + wTotal),
        React.createElement('span', { title: '活跃 Verifier 数/上限（✓ = 在跑；拆解官在跑也占 Verifier 并发位，见右侧 🧩 计数）', style: { display: 'inline-flex', alignItems: 'center', gap: 2 } }, ic('check', 10), 'Verifier ' + vActive + '/' + vTotal),
        decBusy.length ? React.createElement('span', { title: '拆解官运行中（占 Verifier 并发位，源卡：' + decBusy.map(function (m) { return m.taskId || '-' }).join('、') + '）——读码产出子任务提案，落定后源卡亮「🧩 已提案」徽标', style: { display: 'inline-flex', alignItems: 'center', gap: 2, color: C.brand, fontWeight: 600 } }, '🧩 拆解中 ×' + decBusy.length) : null,
        chips.map(function (m) {
          return React.createElement('span', { key: m.id, title: '在跑模型：' + m.model + '（任务 ' + (m.taskId || '-') + (m.modelSource ? '，取模来源：' + (MODEL_SRC_LABEL[m.modelSource] || m.modelSource) : '') + '）', style: { display: 'inline-flex', alignItems: 'center', gap: 2, padding: '0 4px', border: '1px solid ' + C.border, borderRadius: 3, background: C.card, maxWidth: 150 } },
            React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, m.model),
            modelSourceBadge(m.modelSource))
        }))
    }

    // #11 头部减负：池配置收纳进 ⚙️ 弹出层（并发/超时/开关）；模型区（含 #17 verifier 异构模型设置、
    // 力度路由六槽、备用链）2026-10-25 起搬至「模型路由」独立弹层 ModelRoutePopover（task-mvnyc8vo）。
    // 六槽/备用链 2026-10-26 起升级为 OrderedModelsEditor 有序链编辑器（task-mvokikl3：下拉添加+芯片 ×/↑ 排序，
    // 槽位读写整个有序数组）——原「GUI 只编首选」的 laneFirst 单选形态退役。
    function ModelCfg(props) {
      var _R = React; var useState = _R.useState, useEffect = _R.useEffect
      var _a = useState(props.value || ''), val = _a[0], setVal = _a[1]
      var _b = useState(false), dirty = _b[0], setDirty = _b[1]
      var _m = useState(null), models = _m[0], setModels = _m[1]
      var cfgKey = props.cfgKey || 'verifierModel'
      var label = props.label || 'Verifier 模型'
      // 只服务板级 Worker/Verifier 模型行（两段式单选，空=「继承父级」）。力度路由档位槽曾复用本组件
      // （task-mvneq4mw lane 分支），2026-10-26 起随链式编辑器升级迁往 OrderedModelsEditor（task-mvokikl3）——
      // 档位槽走 laneModels 部分合并写通道的职责随编辑器搬走，本组件不再承担。
      var inhLabel = props.inheritLabel || '继承父级'
      // 下拉列出当前网关可用模型（host list-models RPC）；枚举失败降级为文本输入
      useEffect(function () {
        var cancelled = false
        rpc('list-models').then(function (r) { if (!cancelled && r && r.ok && Array.isArray(r.models) && r.models.length) setModels(r.models) }).catch(function () {})
        return function () { cancelled = true }
      }, [])
      useEffect(function () { setVal(props.value || ''); setDirty(false) }, [props.value])
      function save() {
        setDirty(false)
        rpc('set-board-config', { key: cfgKey, value: (val || '').trim() }).then(fetchTasks).catch(function () {})
      }
      // 下拉两段式（task-mv9yuq2l，实证 n-mv8ki92qnhdq：巡检戳即点即写 → verifierModel 神隐回退无从审计）：
      // 选中只改本地草稿态 + 亮 dirty（对比服务端权威值 props.value），点旁边 ✓ 保存键才走 save() 提交 rpc——
      // 与下方降级文本输入同款两段式语义，巡检路过戳一下不再直接写配置。
      function pick(v) { setVal(v); setDirty(v !== (props.value || '')) }
      if (models) {
        return React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: C.fsSub, color: C.text2 } }, label,
          React.createElement('select', { value: val, onChange: function (e) { pick(e.target.value) }, title: label + '（空=' + inhLabel + '；选中后点 ✓ 才保存）', style: { width: 150, padding: '0px 4px', fontSize: C.fsAux, border: '1px solid ' + (dirty ? C.brand : C.border), borderRadius: 2, background: C.card, color: C.text } },
            React.createElement('option', { value: '' }, inhLabel),
            models.map(function (m) { return React.createElement('option', { key: m.id, value: m.id }, m.name + ' (' + m.provider + ')') })),
          dirty ? React.createElement('button', { onClick: save, title: '保存 ' + label, style: { fontSize: C.fsAux, padding: '0px 5px', border: 'none', borderRadius: 2, background: C.brand, color: C_INV, cursor: 'pointer', lineHeight: '14px', fontWeight: 600, display: 'inline-flex', alignItems: 'center' } }, ic('check', 9)) : null)
      }
      // 降级：文本输入（模型枚举不可用时）
      return React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: C.fsSub, color: C.text2 } }, label,
        React.createElement('input', { value: val, onChange: function (e) { setVal(e.target.value); setDirty(e.target.value !== (props.value || '')) }, onBlur: function () { if (dirty) save() }, onKeyDown: function (e) { if (e.key === 'Enter') save() }, placeholder: '空=' + inhLabel, style: { width: 110, padding: '0px 4px', fontSize: C.fsAux, border: '1px solid ' + (dirty ? C.brand : C.border2), borderRadius: 2, background: C.card, color: C.text } }),
        dirty ? React.createElement('button', { onClick: save, title: '应用', style: { fontSize: C.fsAux, padding: '0px 5px', border: 'none', borderRadius: 2, background: C.brand, color: C_INV, cursor: 'pointer', lineHeight: '14px', fontWeight: 600, display: 'inline-flex', alignItems: 'center' } }, ic('check', 9)) : null)
    }

    // 界面缩放档位选择（task-mv58e01j，用户反馈「字体整体偏小」）：90/100/110/125/150% 五档下拉。
    // 纯客户端偏好——不走 set-board-config（host 不管 UI 偏好）：选中即 localStorage.setItem 持久化
    // + state.uiZoom + notify，TopPanel 根容器 zoom 订阅即时生效；非法档位（脏值）不采纳。
    function ZoomCfg() {
      var cur = state.uiZoom || 1
      function pick(v) {
        var n = parseFloat(v)
        if (UI_ZOOM_LEVELS.indexOf(n) < 0) return
        state.uiZoom = n
        try { localStorage.setItem(UI_ZOOM_KEY, String(n)) } catch (_) {}
        notify()
      }
      return React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: C.fsSub, color: C.text2 } }, '界面缩放',
        React.createElement('select', { value: String(cur), onChange: function (e) { pick(e.target.value) }, title: '界面缩放：等比放大/缩小面板内字体、图标与间距（选中即时生效，本地记忆）', style: { padding: '0px 4px', fontSize: C.fsAux, border: '1px solid ' + C.border, borderRadius: 2, background: C.card, color: C.text } },
          UI_ZOOM_LEVELS.map(function (z) { return React.createElement('option', { key: String(z), value: String(z) }, Math.round(z * 100) + '%' + (z === 1 ? '（默认）' : '')) })))
    }

    // 首用引导横幅重开入口（task-mvnnkv7x-2）：✕ 关闭后此前无任何重开通道（kernel.js 仅 localStorage.setItem
    // 写键，title 写死「不再显示」）。照 ZoomCfg 同族纯客户端偏好范式：localStorage.removeItem(ONBOARD_DISMISS_KEY)
    // + state.onboardDismissed=false + notify——TopPanel update 链 setObd 订阅即时重渲染出横幅，无需刷新。
    // 仅关闭态（state.onboardDismissed=true）有意义：组件内自守 + 「界面」小节挂载点双闸，未关闭时不渲染。
    function OnboardReset() {
      if (!state.onboardDismissed) return null
      function reopen() {
        try { localStorage.removeItem(ONBOARD_DISMISS_KEY) } catch (_) {}
        state.onboardDismissed = false; notify()
      }
      return React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: C.fsSub, color: C.text2 } }, '引导横幅',
        React.createElement('button', { onClick: reopen, title: '重新显示首用引导横幅（board 视图顶部定位行）', style: { padding: '0px 5px', fontSize: C.fsAux, border: '1px solid ' + C.border, borderRadius: 2, background: C.card, color: C.text, cursor: 'pointer', lineHeight: '14px' } }, '重新显示'))
    }

    // ===== 模型健康点（task-mvoulhm7）：🟢健康 / 🟡降级（链路存活，task-mvrqdw4k 空响应分治） / 🟡冷却中至HH:mm / 🔴熔断 / ⚪未知 =====
    // 数据只来自 get-tasks.modelHealth；title 悬浮展示探测/run 时间、最近延迟与近 5 次 run 聚合。
    // degraded（task-mvrqdw4k）：纯 EMPTY_RESPONSE=供应商怪癖（链路通但极简请求零内容），与 cooldown 同图标不同文案。
    var MODEL_HEALTH_META = { healthy: { icon: '🟢', label: '健康', color: C.ok }, degraded: { icon: '🟡', label: '降级', color: C.warn }, cooldown: { icon: '🟡', label: '冷却中', color: C.warn }, circuit: { icon: '🔴', label: '熔断', color: C.err }, unknown: { icon: '⚪', label: '未知', color: C.text2 } }
    function healthHhmm(ts) { var d = new Date(Number(ts)); return isNaN(d.getTime()) ? '' : ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) }
    function healthTimeText(v) { if (!v) return ''; var d = new Date(v); return isNaN(d.getTime()) ? String(v) : d.toLocaleString() }
    function ModelHealthDot(props) {
      var h = (props.health && props.health[props.model]) || { state: 'unknown', note: '尚无健康信号' }
      var meta = MODEL_HEALTH_META[h.state] || MODEL_HEALTH_META.unknown
      var untilText = h.state === 'cooldown' && h.until ? healthHhmm(h.until) : ''
      var label = meta.label + (untilText ? '至 ' + untilText : '')
      var lines = [props.model + '：' + label]
      if (h.note) lines.push(String(h.note))
      if (h.lastProbe) lines.push('最近探测：' + healthTimeText(h.lastProbe))
      if (h.lastSeen) lines.push('最近信号：' + healthTimeText(h.lastSeen))
      if (typeof h.latencyMs === 'number') lines.push('最近延迟：' + h.latencyMs + 'ms')
      if (Array.isArray(h.recentRuns) && h.recentRuns.length) lines.push('近 ' + h.recentRuns.length + ' 次 run：' + h.recentRuns.filter(function (r) { return r.ok }).length + ' 次成功')
      return React.createElement('span', { role: 'img', 'aria-label': props.model + ' ' + label, title: lines.join('\n'), style: { color: meta.color, cursor: 'help', flexShrink: 0, fontSize: 9, lineHeight: '12px' } }, meta.icon)
    }

    // ===== 有序模型链编辑器（task-mvokikl3 链式编辑器：下拉添加 + 芯片排序，替代首选单选与文本框）=====
    // 弹层内复用 7 处（力度路由六槽 + 备用模型链）：当前链渲染为模型芯片行（每片 × 移除 + ↑ 前移一位），
    // 尾部下拉（合法目录全量、过滤已在链中的）+「添加」追加到链尾；空链显示 props.emptyHint 占位语义
    // （六槽=「继承板级」、备用链=「无（不启用）」）。改动即写：props.onSave(nextArr) 返回 rpc Promise——
    // 复用既有 set-board-config 通道（laneModels 槽位写**整个有序数组** / fallbackModels 写**整个数组**，
    // 零 RPC 改动），host 逐项合法清单校验、非法整体拒写（ok:false 亮 ⚠️ 不静默吞）；写成功后 fetchTasks 回读权威值。
    // props.models=null（目录枚举失败/老宿主）时降级为文本输入 + 添加，不丢功能。
    // effort 选择器（task-mwkbo9z6，前置：子卡1 task-mwkbm37s list-models 带 efforts/defaultEffort +
    // 子卡2 task-mwkbmu9k 配置面支持 {id,effort?}）：槽位值两形态（string | {id,effort?} 混合有序数组）——
    // ①芯片显示「id · effort」（纯字符串槽位只显 id，零视觉变化）②添加时 effort 下拉（选项=该模型 efforts，
    // 默认选中 defaultEffort，「默认」=不指定 effort 走模型默认档；无 efforts/目录不可用下拉隐藏）③芯片
    // effort 文本点击展开改档小下拉；写仍走既有 onSave 通道（提交两形态混合数组，host 侧已归一，通道零改）。
    // ===== 槽位两形态重建纯函数（task-mwkbo9z6）：commit 提交前的落形层 =====
    // 入参：next=有序数组（既有交互 ×/↑/清理/改档传 id 数组；add 传混合数组——新项已是 {id,effort} 终形）；
    // effMap=当前槽值逐 id effort（删除/前移/清理不碰 per-id effort → 存量 id 重建时原样带回，改档不丢档）；
    // effPatch=芯片改档单项覆盖（id→新 effort；''=清除回纯字符串）。
    // 出参：无 effort=纯字符串、有 effort={id,effort}（只含这两键、均 trim）的混合有序数组——host 两形态
    // 既有归一（task-mwkbmu9k set-board-config/normalizeLaneSlot），纯字符串槽位零视觉变化。脏项（非字符串/
    // 缺 id/空 id）丢弃，与读侧容错同口径。
    function rebuildEffItems(next, effMap, effPatch) {
      var out = []
      var arr = Array.isArray(next) ? next : []
      for (var i = 0; i < arr.length; i++) {
        var nx = arr[i]
        var isObj = nx && typeof nx === 'object'
        var id = isObj ? (typeof nx.id === 'string' ? nx.id.trim() : '') : (typeof nx === 'string' ? nx.trim() : '')
        if (!id) continue
        var eff = ''
        if (effPatch && (id in effPatch)) { if (typeof effPatch[id] === 'string' && effPatch[id].trim()) eff = effPatch[id].trim() }
        else if (isObj && typeof nx.effort === 'string' && nx.effort.trim()) eff = nx.effort.trim()
        else if (effMap && effMap[id]) eff = effMap[id]
        out.push(eff ? { id: id, effort: eff } : id)
      }
      return out
    }
    function OrderedModelsEditor(props) {
      var _R = React; var useState = _R.useState
      // 读侧容错：老 host 单字符串形态归一为单元素数组；非字符串/空串项滤掉（host 归一后恒为干净数组，此处只是防御）
      var raw = Array.isArray(props.value) ? props.value : (typeof props.value === 'string' && props.value ? [props.value] : (props.value && typeof props.value === 'object' && typeof props.value.id === 'string' ? [props.value] : []))
      // 槽位两形态拆解（task-mwkbo9z6）：list=同序 id 数组（既有去重/下架/清理判定全按 id 走，口径零改）；
      // effs=同序 effort 平行数组（''=该槽无 effort=纯字符串形态，芯片只显示 id——零视觉变化）。
      var list = [], effs = []
      for (var ri = 0; ri < raw.length; ri++) {
        var rv = raw[ri]
        if (typeof rv === 'string' && rv.trim()) { list.push(rv.trim()); effs.push('') }
        else if (rv && typeof rv === 'object' && typeof rv.id === 'string' && rv.id.trim()) { list.push(rv.id.trim()); effs.push(typeof rv.effort === 'string' && rv.effort.trim() ? rv.effort.trim() : '') }
      }
      var _p = useState(''), pickVal = _p[0], setPickVal = _p[1]
      var _m = useState(''), msg = _m[0], setMsg = _m[1]
      // 添加时 effort 选择（task-mwkbo9z6 ②）：''=「默认」（不指定 effort，走模型默认档）；模型切换时重置为该模型 defaultEffort
      var _pe = useState(''), pickEff = _pe[0], setPickEff = _pe[1]
      // 芯片改档小下拉（task-mwkbo9z6 ③）：当前展开改档的芯片下标（null=全收起）
      var _ee = useState(null), effEdit = _ee[0], setEffEdit = _ee[1]
      var models = Array.isArray(props.models) ? props.models : null
      // 下拉过滤已在链中的（链内唯一，重复添加无意义）
      var avail = models ? models.filter(function (m) { return list.indexOf(m.id) < 0 }) : null
      // 下架判定（task-mwcw1q7b 可发现性）：目录可用时，链内「不在目录中」的模型 = 已下架（或手输的非法 id，
      // 同样该被看见）→ 芯片标「⚠️下架」+ warn 描边，一眼可辨。目录不可用时无法判定 → inDir=null → 一律不标
      // （不误标）：props.models=null（老宿主/枚举失败）与空目录数组（枚举回空，无法区分「真无模型」与降级）
      // 两种都视为不可判定。只加展示标记，不动任何交互/写通道（diff 校验归子卡A），不新增 RPC。
      var inDir = null
      if (models && models.length) { inDir = {}; for (var mi = 0; mi < models.length; mi++) { if (models[mi] && models[mi].id) inDir[models[mi].id] = 1 } }
      // effort 元数据索引（task-mwkbo9z6）：子卡1（task-mwkbm37s）list-models 每模型带 efforts（档位 id 清单，
      // 模型不支持思考等级/解析失败=空数组；老宿主无该字段）与 defaultEffort（默认档，缺席省略）。effortsOf/
      // defaultEffortOf 是添加时 effort 下拉与芯片改档的共用选项源；目录不可用（models=null/空目录）或该模型
      // 无 efforts（空/缺席）→ effortsOf 返回 null → 相关 effort UI 全隐藏（只按 id 添加，零变化）。
      var modelMeta = null
      if (models && models.length) { modelMeta = {}; for (var mmi = 0; mmi < models.length; mmi++) { if (models[mmi] && models[mmi].id) modelMeta[models[mmi].id] = models[mmi] } }
      function effortsOf(id) { var mm = modelMeta && modelMeta[id]; return (mm && Array.isArray(mm.efforts) && mm.efforts.length) ? mm.efforts : null }
      function defaultEffortOf(id) { var mm = modelMeta && modelMeta[id]; return (mm && typeof mm.defaultEffort === 'string' && mm.defaultEffort) ? mm.defaultEffort : '' }
      // 添加时 effort 下拉选项源（task-mwkbo9z6 ②）：当前选中模型的 efforts 清单；null（未选/无 efforts/
      // 目录不可用/降级手输）→ 下拉不渲染
      var pickEfforts = pickVal ? effortsOf(pickVal) : null
      // 失效计数（task-mwcw2jx8 一键清理）：与上方下架判定同源同判（inDir 索引）——目录不可用（inDir=null，
      // 老宿主/枚举失败/空目录）或链内全部在目录时恒 0 →「清理失效」按钮不渲染（无失效项不添乱）。
      var retiredCount = inDir ? list.filter(function (m) { return !inDir[m] }).length : 0
      // 提交期间置灰防连点：busy 在 commit 进出两处置位/复位，仅接线到「清理失效」按钮 disabled（×/↑/添加交互不动）
      var _busy = useState(false), busy = _busy[0], setBusy = _busy[1]
      // 提交统一入口（task-mwkbo9z6 起带 effort）：既有交互（×/↑/清理）传 id 数组、add 传混合数组、芯片改档
      // 传 id 数组+effPatch——重建层（rebuildEffItems）把存量 id 的 effort 按 effMap 原样带回（删除/前移/
      // 清理/重排不碰 per-id effort，改档不丢档）、add 传入的 {id,effort} 终形直通、effPatch 承接改档单项
      // 覆盖（''=清除回纯字符串）；重建后仍走 props.onSave 既有通道（host 已支持两形态混合数组，通道零改）。
      function commit(next, effPatch) {
        setMsg(''); setBusy(true)
        var effMap = {}
        for (var ci = 0; ci < list.length; ci++) { if (effs[ci]) effMap[list[ci]] = effs[ci] }
        next = rebuildEffItems(next, effMap, effPatch)
        Promise.resolve(props.onSave(next)).then(function (r) {
          setBusy(false)
          if (r && r.ok === false) { setMsg('⚠️ ' + (r.error || '保存失败')); setTimeout(function () { setMsg('') }, 5000); return }
          fetchTasks()
        }).catch(function () { setBusy(false); setMsg('⚠️ 保存失败'); setTimeout(function () { setMsg('') }, 3000) })
      }
      function removeAt(i) { var next = list.slice(); next.splice(i, 1); commit(next) }
      function upAt(i) { if (i <= 0) return; var next = list.slice(); var t = next[i - 1]; next[i - 1] = next[i]; next[i] = t; commit(next) }
      // 添加（task-mwkbo9z6 起 effort 随新链项声明）：选中档位（pickEff 非空且该模型确有 efforts 清单）→
      // 追加 {id,effort} 终形；「默认」（pickEff=''）/无 efforts 模型/目录降级手输 → 纯字符串（不指定
      // effort，走模型默认档——老形态零变化）。effort 合法性（支不支持该档）由 host 写路径校验兜底。
      function add() { var v = (pickVal || '').trim(); if (!v || list.indexOf(v) >= 0) return; setPickVal(''); setPickEff(''); if (pickEff && effortsOf(v)) v = { id: v, effort: pickEff }; commit(list.concat([v])) }
      // 芯片改档（task-mwkbo9z6 ③）：改档小下拉改选 → 整链走 commit（{id,effort} 形态由重建层落形）；
      //「默认」=清除 effort 回纯字符串；未改档（与当前一致）只收起不下发（省一次 RPC + 审计行）。
      // 选项源与添加时 effort 下拉同（effortsOf）；该模型无 efforts/目录不可用时点击不展开（无选项可给）。
      function changeEffort(i, eff) {
        setEffEdit(null)
        if (!list[i] || (effs[i] || '') === (eff || '')) return
        var patch = {}; patch[list[i]] = eff || ''
        commit(list.slice(), patch)
      }
      // 一键清理失效（task-mwcw2jx8）：过滤掉所有不在目录的项，剩余数组交 props.onSave（与 removeAt 同通道）。
      // 纯删除在 host diff 校验（子卡A task-mwcw0z5t：仅「当前配置没有的新值」过合法清单）下天然放行——
      // 只删不增、剩余项全在合法目录，零新增 RPC、零校验改动；成功后 fetchTasks 回读由 commit 既有逻辑承接。
      function cleanRetired() { if (!inDir) return; commit(list.filter(function (m) { return !!inDir[m] })) }
      var chipBtn = { fontSize: C.fsAux, padding: '0px 2px', border: 'none', background: 'transparent', color: C.text2, cursor: 'pointer', lineHeight: '12px' }
      return React.createElement('span', { style: { display: 'inline-flex', alignItems: 'flex-start', gap: 4, fontSize: C.fsAux, color: C.text2, whiteSpace: 'normal' } },
        props.label ? React.createElement('span', { style: { paddingTop: 1, minWidth: 62 } }, props.label) : null,
        React.createElement('span', { style: { display: 'inline-flex', flexWrap: 'wrap', gap: 3, alignItems: 'center', maxWidth: 250 } },
          list.length === 0 ? React.createElement('span', { style: { color: C.text2, fontStyle: 'italic', paddingTop: 1 } }, props.emptyHint || '无') : null,
          list.map(function (m, i) {
            var retired = !!(inDir && !inDir[m])
            // 芯片 effort（task-mwkbo9z6 ①）：{id,effort} 槽位显示「id · effort」；effOpts=该模型 efforts
            //（改档选项源，与添加时下拉同源；null=无 efforts/目录不可用 → effort 文本不可点）
            var eff = effs[i] || ''
            var effOpts = effortsOf(m)
            var chipTitle = (i === 0 ? '首选' : '第 ' + (i + 1) + ' 顺位') + ' · 按序取第一个健康模型'
            if (retired) chipTitle += ' · ⚠️该模型已不在当前网关可用清单——可直接点 × 移除（仅新增值校验）；要替换请从下方下拉选择'
            if (eff) chipTitle += ' · 思考等级 ' + eff + (effOpts ? '（点击等级文本改档，「默认」=解除）' : '')
            return React.createElement('span', { key: m + '@' + i, title: chipTitle, style: { display: 'inline-flex', alignItems: 'center', gap: 1, padding: '0px 2px 0px 4px', border: '1px solid ' + (retired ? C.warn : C.border), borderRadius: 3, background: C.nested, color: C.text, whiteSpace: 'nowrap' } },
              React.createElement(ModelHealthDot, { model: m, health: props.health }),
              React.createElement('span', null, m),
              // effort 文本段（task-mwkbo9z6 ①③）：gated 于 eff——纯字符串槽位不渲染（芯片只显 id，零视觉变化）；
              // 点击展开改档小下拉（选项=efforts+「默认」）；改档中渲染 select 替换文本，失焦收起不下发
              eff ? (effEdit === i
                ? React.createElement('select', { value: eff, onChange: function (e) { changeEffort(i, e.target.value) }, onBlur: function () { setEffEdit(null) }, title: '改思考等级（默认=不指定 effort，走模型默认档）', style: { fontSize: C.fsAux, padding: '0px 1px', border: '1px solid ' + C.border, borderRadius: 2, background: C.card, color: C.text } },
                  React.createElement('option', { value: '' }, '默认'),
                  (effOpts || []).map(function (ef) { return React.createElement('option', { key: ef, value: ef }, ef) }))
                : React.createElement('span', { onClick: function () { if (effOpts) setEffEdit(effEdit === i ? null : i) }, title: effOpts ? '点击修改思考等级（当前 ' + eff + '）' : '思考等级 ' + eff, style: { cursor: effOpts ? 'pointer' : 'default' } }, ' · ' + eff)) : null,
              retired ? React.createElement('span', { style: { color: C.warn, fontSize: 8, lineHeight: '12px', flexShrink: 0 } }, '⚠️下架') : null,
              i > 0 ? React.createElement('button', { onClick: function () { upAt(i) }, title: '前移一位（↑）', style: chipBtn }, '↑') : null,
              React.createElement('button', { onClick: function () { removeAt(i) }, title: '移除（×）', style: chipBtn }, '×'))
          })),
        // 尾部：下拉（过滤已选）/ 目录缺失降级文本输入 + effort 下拉（task-mwkbo9z6 ②）+「添加」追加链尾
        avail ? React.createElement('select', { value: pickVal, onChange: function (e) { setPickVal(e.target.value); setPickEff(e.target.value ? defaultEffortOf(e.target.value) : '') }, title: '选择要追加到链尾的模型（已在链中的已过滤）', style: { width: 150, padding: '0px 2px', fontSize: C.fsAux, border: '1px solid ' + C.border, borderRadius: 2, background: C.card, color: C.text } },
          React.createElement('option', { value: '' }, '选择模型…'),
          avail.map(function (m) { return React.createElement('option', { key: m.id, value: m.id }, m.name + ' (' + m.provider + ')') }))
          : React.createElement('input', { value: pickVal, onChange: function (e) { setPickVal(e.target.value) }, onKeyDown: function (e) { if (e.key === 'Enter') add() }, placeholder: 'provider/model', title: '模型目录不可用，手输 provider/model 后点添加', style: { width: 110, padding: '0px 4px', fontSize: C.fsAux, border: '1px solid ' + C.border2, borderRadius: 2, background: C.card, color: C.text } }),
        // 添加时 effort 下拉（task-mwkbo9z6 ②）：选中模型带 efforts 清单才渲染（无 efforts/未选/目录不可用/
        // 降级手输 → pickEfforts=null → 隐藏，只添加 id）；选项=该模型 efforts，默认选中 defaultEffort
        //（模型切换即重置）；「默认」=不指定 effort（纯字符串添加，走模型默认档）。
        pickEfforts ? React.createElement('select', { value: pickEff, onChange: function (e) { setPickEff(e.target.value) }, title: '思考等级（默认=不指定 effort，走模型默认档）', style: { padding: '0px 2px', fontSize: C.fsAux, border: '1px solid ' + C.border, borderRadius: 2, background: C.card, color: C.text } },
          React.createElement('option', { value: '' }, '默认'),
          pickEfforts.map(function (ef) { return React.createElement('option', { key: ef, value: ef }, ef) })) : null,
        React.createElement('button', { onClick: add, disabled: !pickVal, title: '追加到链尾', style: { fontSize: C.fsAux, padding: '0px 5px', border: '1px solid ' + C.border, borderRadius: 2, background: C.card, color: pickVal ? C.brand : C.text2, cursor: pickVal ? 'pointer' : 'default', lineHeight: '14px', fontWeight: 600 } }, '添加'),
        // 「清理失效（N）」一键按钮（task-mwcw2jx8）：retiredCount>0 才渲染（同槽多个下架模型逐个 × 要点 N
        // 次等 N 次 RPC，此键一次收口）；warn 描边与「⚠️下架」芯片标记同色系；busy 置灰防连点
        retiredCount ? React.createElement('button', { onClick: cleanRetired, disabled: busy, title: '一键移除全部已下架模型（仅删除，不新增）', style: { fontSize: C.fsAux, padding: '0px 5px', border: '1px solid ' + C.warn, borderRadius: 2, background: C.card, color: C.warn, cursor: busy ? 'default' : 'pointer', lineHeight: '14px', fontWeight: 600, flexShrink: 0 } }, '清理失效（' + retiredCount + '）') : null,
        msg ? React.createElement('span', { style: { color: C.err, maxWidth: 140 } }, msg) : null)
    }

    // ===== 弹层定位共用钳制（task-mvt05utl，用户 2026-10-29「排版有点乱」①主修：弹层左探被裁）=====
    // 病灶：两弹层（PoolCfgPopover/ModelRoutePopover）fixed 定位统一右锚定（right=视口右缘-按钮右缘，
    // 内容向左延伸），按钮贴抽屉左缘（窄窗下工具栏折行，⚙/路由按钮落到第二行左端）时弹层左半
    // 探出抽屉/视口被裁。修法：clampPopoverPos 纯函数统一预算锚点（两弹层共用）——
    //   · 默认右锚定：右缘贴按钮右缘（zoom=1 且不越界时与旧式输出逐字一致）
    //   · 左溢：按钮右缘-预算宽 < 抽屉左缘+8 → 改左锚定（左缘=抽屉左缘+8，right 收起不双锚拉宽）
    //   · 右溢：左锚后右缘仍越过抽屉右缘-8 → 钳回右锚（右缘=抽屉右缘-8；抽屉比弹层还窄的极端兜底）
    //   · 缩放：各项除以档位还原（fixed 弹层在 zoom 子树内 inset 再被缩一次，沿用既有 /z 口径）
    // popW=弹层预算宽（whiteSpace:nowrap，宽随文案，常量估算：PoolCfg≈360 / ModelRoute≈500）；
    // bounds=抽屉可视边界（popoverBounds 实测面板根；缺省退化视口两缘，钳制退化为纯视口口径不炸）。
    function clampPopoverPos(r, popW, z, bounds) {
      var zz = z || 1
      var b = bounds || { left: 0, right: window.innerWidth }
      var m = 8
      var top = (r.bottom + 4) / zz
      var maxH = Math.max(140, (window.innerHeight - r.bottom - 16) / zz)
      var right = Math.max(m, window.innerWidth - r.right) / zz
      var left = null
      if (r.right - popW < b.left + m) {
        left = (b.left + m) / zz
        if ((b.left + m) + popW > b.right - m) { left = null; right = Math.max(m, window.innerWidth - (b.right - m)) / zz }
      }
      return { top: top, left: left, right: left != null ? null : right, maxH: maxH }
    }
    // 抽屉可视边界实测（钳制输入）：沿按钮向上找首个 position:fixed 祖先——面板根容器（kernel TopPanel
    // 顶层 fixed div，overflow:hidden 即抽屉）；getBoundingClientRect 返回可视坐标（zoom 后真实边界，
    // 免 zoom 换算、不依赖自身 inset 是否被缩的口径）。找不到（结构变化/异常）退化视口两缘不炸。
    function popoverBounds(fromEl) {
      try {
        var el = fromEl && fromEl.parentElement
        while (el && el !== document.body) {
          if (getComputedStyle(el).position === 'fixed') { var rb = el.getBoundingClientRect(); return { left: rb.left, right: rb.right } }
          el = el.parentElement
        }
      } catch (_) {}
      return { left: 0, right: window.innerWidth }
    }
    // 弹层预算宽（whiteSpace:nowrap 内容宽随文案，常量估算；偏大偏向左锚=修被裁病灶的安全侧）
    var POOL_POPOVER_W = 360
    var ROUTE_POPOVER_W = 500

    // ===== 模型路由独立弹层（task-mvnyc8vo，用户 2026-10-25「模型配置独立弹出卡片」）=====
    // 模型相关全部配置从池配置弹层**搬走**（不是复制）到本弹层：①板级 Worker/Verifier 模型（ModelCfg
    // 复用）②力度路由六槽 ③fallbackModels 备用链——②③ 2026-10-26 起统一为 OrderedModelsEditor
    // 有序链编辑器（task-mvokikl3：下拉添加+芯片 ×/↑ 排序，替代首选单选与文本框）；池配置弹层只留并发/超时/开关。
    // 弹层样式复用 PoolCfgPopover 的 fixed 定位模式（脱离面板 overflow 裁剪 + uiZoom 档位补偿）。
    function ModelRoutePopover(props) {
      var _R = React; var useState = _R.useState, useEffect = _R.useEffect, useRef = _R.useRef
      var _a = useState(false), open = _a[0], setOpen = _a[1]
      var _p = useState(null), pos = _p[0], setPos = _p[1]
      var ref = useRef(null); var btnRef = useRef(null)
      // 链编辑器共用模型目录：弹层取一次 list-models 下发 7 处编辑器（六槽+备用链），免每编辑器各发一次 RPC；
      // 目录不可用（老宿主/枚举失败）时 routeModels 恒 null，编辑器降级为文本输入 + 添加，不丢功能。
      var _rm = useState(null), routeModels = _rm[0], setRouteModels = _rm[1]
      // 健康面局部读取（不改 kernel 全局状态）：弹层打开即取 + 15s 刷新；关闭时令 epoch 失效，迟到响应丢弃。
      var _mh = useState({}), modelHealth = _mh[0], setModelHealth = _mh[1]
      var _pe = useState(true), probeEnabled = _pe[0], setProbeEnabled = _pe[1]
      var _pi = useState(15), probeIntervalMin = _pi[0], setProbeIntervalMin = _pi[1]
      var healthEpoch = useRef(0)
      function refreshModelHealth() {
        var epoch = healthEpoch.current, args = state.tasksHash ? { ifHash: state.tasksHash } : {}
        return rpc('get-tasks', args).then(function (d) {
          if (!d || d.error || epoch !== healthEpoch.current) return d
          setModelHealth(d.modelHealth || {})
          setProbeEnabled(d.probeEnabled !== false)
          setProbeIntervalMin(Number(d.probeIntervalMin) > 0 ? Number(d.probeIntervalMin) : 15)
          return d
        }).catch(function () { return null })
      }
      useEffect(function () { if (!open) return; refreshModelHealth(); var timer = setInterval(refreshModelHealth, 15000); return function () { clearInterval(timer); healthEpoch.current++ } }, [open])
      useEffect(function () {
        var cancelled = false
        rpc('list-models').then(function (r) { if (!cancelled && r && r.ok && Array.isArray(r.models) && r.models.length) setRouteModels(r.models) }).catch(function () {})
        return function () { cancelled = true }
      }, [])
      // 改动即写（复用既有 set-board-config 通道，零 RPC 改动）：六槽=laneModels 部分合并、槽位写**整个有序数组**
      // （非仅首选——task-mvokikl3 起 GUI 可编完整链）；备用链=fallbackModels 整个数组。host 逐项合法清单校验、
      // 任一非法整体拒写（ok:false 由编辑器亮 ⚠️ 不静默吞）；写成功后编辑器侧 fetchTasks 回读权威值。
      function saveLaneSlot(lane, role, nextArr) { var patch = {}; patch[lane] = {}; patch[lane][role] = nextArr; return rpc('set-board-config', { key: 'laneModels', value: patch }) }
      function saveFallbackChain(nextArr) { return rpc('set-board-config', { key: 'fallbackModels', value: nextArr }) }
      function saveProbeEnabled(next) { setProbeEnabled(next); return rpc('set-board-config', { key: 'probeEnabled', value: next }).then(refreshModelHealth).catch(refreshModelHealth) }
      useEffect(function () { if (!open) return; function onDown(e) { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }; document.addEventListener('mousedown', onDown); return function () { document.removeEventListener('mousedown', onDown) } }, [open])
      function toggle() {
        // 与 PoolCfgPopover 同口径：fixed + 视口坐标（面板 overflow:hidden 会裁 absolute 弹层）；
        // 界面缩放补偿——zoom 子树内 getBoundingClientRect 返回缩放后坐标，各项除以档位还原 CSS px。
        // 锚点统一走 clampPopoverPos（task-mvt05utl）：左溢改左锚，修按钮贴抽屉左缘时弹层左探被裁。
        var z = state.uiZoom || 1
        if (!open && btnRef.current) { var r = btnRef.current.getBoundingClientRect(); setPos(clampPopoverPos(r, ROUTE_POPOVER_W, z, popoverBounds(btnRef.current))) }
        setOpen(!open)
      }
      // 分组卡片 + 字号阶梯（阶段1 补漏，task-mwnlwd0e）：与仪表盘/归档卡片同族——弹层根已是 C.card，
      // 组卡抬一层 C.nested 圆角卡；组头 fsSub·600，配置项标签 fsSub / 值·输入·注释 fsAux（取代旧
      // 10/9px 平铺）。只改布局与信息层级：定位（fixed + clampPopoverPos + uiZoom 补偿）、读写通道零改动。
      var cfgCard = { background: C.nested, border: '1px solid ' + C.border, borderRadius: 8, padding: '8px 10px', marginBottom: 8 }
      var cfgHead = { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 5 }
      return React.createElement('span', { ref: ref, style: { position: 'relative', display: 'inline-flex' } },
        React.createElement('button', { ref: btnRef, onClick: toggle, title: '模型路由（板级模型 / 力度路由六槽 / 备用模型链）', style: { fontSize: 12, padding: '3px 8px', border: '1px solid ' + (open ? C.brand : C.border), borderRadius: 6, cursor: 'pointer', background: open ? C.nested : 'transparent', color: C.text2, display: 'inline-flex', alignItems: 'center' } }, ic('cpu', 13)),
        open && pos ? React.createElement('div', { style: { position: 'fixed', top: pos.top + 'px', left: pos.left != null ? pos.left + 'px' : null, right: pos.right != null ? pos.right + 'px' : null, padding: '8px 10px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.15)', zIndex: 1000, whiteSpace: 'nowrap', maxHeight: (pos.maxH || 300) + 'px', overflowY: 'auto' } },
          // ① 板级模型（从池配置弹层搬入，组件与写通道逐字不变）
          React.createElement('div', { style: cfgCard },
            React.createElement('div', { style: cfgHead }, '板级模型'),
            React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 5 } },
              React.createElement(ModelCfg, { label: 'Worker 模型', cfgKey: 'workerModel', value: props.workerModel }),
              props.workerModel ? React.createElement(ModelHealthDot, { model: props.workerModel, health: modelHealth }) : null,
              React.createElement('span', { style: { fontSize: C.fsAux, color: C.text2 } }, '（Worker 执行模型）')),
            React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
              React.createElement(ModelCfg, { label: 'Verifier 模型', cfgKey: 'verifierModel', value: props.verifierModel }),
              props.verifierModel ? React.createElement(ModelHealthDot, { model: props.verifierModel, health: modelHealth }) : null,
              React.createElement('span', { style: { fontSize: C.fsAux, color: C.text2 } }, '（Verifier 异构审查）'))),
          // 主动健康嗅探配置：只打本页已配置模型；关掉后冷却/熔断/run 被动健康面仍然保留。
          React.createElement('div', { style: cfgCard },
            React.createElement('div', { style: cfgHead }, '健康嗅探（事前调度）'),
            React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center', whiteSpace: 'normal', maxWidth: 360 } },
              React.createElement('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: C.fsSub, color: C.text, cursor: 'pointer' }, title: '每间隔对板级/档位/备用链中已配置模型发一次 maxTokens=1 的极短 ping；不创建子代理' },
                React.createElement('input', { type: 'checkbox', checked: !!probeEnabled, onChange: function (e) { saveProbeEnabled(e.target.checked) } }), '主动探测'),
              React.createElement(MinCfg, { label: '间隔', cfgKey: 'probeIntervalMin', value: probeIntervalMin, min: 1, max: 1440, tip: '主动健康探测间隔（1~1440 分钟，默认 15）', onSaved: refreshModelHealth }),
              React.createElement('span', { style: { fontSize: C.fsAux, color: C.text2 } }, '仅已配置模型 · 关闭仍保留被动健康'))),
          // ② 力度路由六槽（链编辑器，task-mvokikl3）：三档 × Worker/Verifier 各一条有序模型链——
          // 读写整个槽位数组（非仅首选）；空链=继承上方板级模型行。
          React.createElement('div', { style: cfgCard },
            React.createElement('div', { style: cfgHead }, '力度路由'),
            [['light', '轻档'], ['standard', '标档'], ['heavy', '重档']].map(function (ln) {
              var laneObj = (props.laneModels && props.laneModels[ln[0]]) || {}
              return React.createElement('div', { key: ln[0], style: { marginBottom: 4 } },
                React.createElement('div', { style: { marginBottom: 2 } },
                  React.createElement(OrderedModelsEditor, { label: ln[1] + ' Worker', value: laneObj.worker, models: routeModels, emptyHint: '继承板级', health: modelHealth, onSave: function (next) { return saveLaneSlot(ln[0], 'worker', next) } })),
                React.createElement('div', null,
                  React.createElement(OrderedModelsEditor, { label: ln[1] + ' Verifier', value: laneObj.verifier, models: routeModels, emptyHint: '继承板级', health: modelHealth, onSave: function (next) { return saveLaneSlot(ln[0], 'verifier', next) } })))
            }),
            React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginTop: 1, whiteSpace: 'normal', maxWidth: 360 } }, '每槽=有序模型链：按序取第一个健康模型（首选冷却/熔断则次选递补，槽内全病走备用链→降档→父模型）；空链 = 继承上方 Worker/Verifier 模型行；卡档位走对话 task_update size=light/standard/heavy')),
          // ③ 备用模型链：同款链编辑器（task-mvokikl3，替代逗号/换行文本框）
          React.createElement('div', { style: cfgCard },
            React.createElement('div', { style: cfgHead }, '备用模型链'),
            React.createElement(OrderedModelsEditor, { label: '备用链', value: props.fbModels, models: routeModels, emptyHint: '无（不启用）', health: modelHealth, onSave: saveFallbackChain }),
            React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginTop: 3, whiteSpace: 'normal', maxWidth: 360 } }, '取模口径：卡级特例 → 档位路由 → 板级模型；备用链=档位链全不可用时的跨档逃生索——候选冷却/熔断时按链顺序找首个健康替代，链尽再走降档/父模型兜底；空链=不启用'))) : null)
    }

    function PoolCfgPopover(props) {
      var _R = React; var useState = _R.useState, useEffect = _R.useEffect, useRef = _R.useRef
      var _a = useState(false), open = _a[0], setOpen = _a[1]
      var _p = useState(null), pos = _p[0], setPos = _p[1]
      var ref = useRef(null); var btnRef = useRef(null)
      // 开关点击即时反馈（反馈：勾选几秒才同步，task-muw5uudk）：
      // checked 是受控值（读 Props→state，由 3s 轮询通知才更新），此前 onChange 只发 rpc →
      // 点下去要等 set-board-config + fetchTasks 双往返（安静板卡上 tasksHash 不变还会被渲染节约吃掉）才翻面。
      // 口径：**先写 state + notify（点击瞬时翻面）→ 再 rpc('set-board-config') → 失败回滚 state + notify
      // 并复用错误条 reportReadErr（沿用「读路径错误防线」：绝不让开关停在未落盘的值上）**。
      // 成功路径的权威纠偏在 kernel.fetchTasks（配置变化检测），此处不重复 fetchTasks：3s 轮询自会带回真值。
      function cfgRollback(key, prev) { state[key] = prev; notify() }
      function setCfg(key, next) {
        var prev = !!state[key] // 乐观更新前的值，失败回滚用
        state[key] = next === true // 归一成布尔：默认开口径由服务端权威值（fetchTasks）纠偏
        notify() // 立即翻面，不等 rpc
        rpc('set-board-config', { key: key, value: next === true }).catch(function (e) { cfgRollback(key, prev); reportReadErr('设置保存失败：' + readErrText(e)) })
      }
      useEffect(function () { if (!open) return; function onDown(e) { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }; document.addEventListener('mousedown', onDown); return function () { document.removeEventListener('mousedown', onDown) } }, [open])
      function toggle() {
        // position:fixed + 视口坐标：面板容器是 overflow:hidden + maxHeight:60vh，
        // absolute 弹窗在面板内容短时会被裁掉下半截（超时配置行曾被整个裁掉）。
        // fixed 脱离任何祖先裁剪（面板无 transform/filter，不会形成包含块）。
        // 界面缩放补偿（task-mv58e01j）：根容器挂了 CSS zoom 后，getBoundingClientRect 返回缩放后的
        // 可视坐标，而 fixed 弹层在 zoom 子树内 top/right/maxHeight 会再被缩一次 → 各项除以档位还原成
        // CSS px，弹层仍贴着按钮且不溢出视口底（zoom=1 时与旧行为逐字一致）。
        // 锚点统一走 clampPopoverPos（task-mvt05utl）：左溢改左锚——修按钮贴抽屉左缘（窄窗工具栏折行后
        // ⚙ 落到第二行左端）时弹层左半探出抽屉/视口被裁（2026-10-29 截图病灶本体）。
        var z = state.uiZoom || 1
        if (!open && btnRef.current) { var r = btnRef.current.getBoundingClientRect(); setPos(clampPopoverPos(r, POOL_POPOVER_W, z, popoverBounds(btnRef.current))) }
        setOpen(!open)
      }
      // 分组卡片 + 字号阶梯（阶段1 补漏，task-mwnlwd0e，与 ModelRoutePopover 同款）：组卡 C.nested 圆角卡
      // + 组头 fsSub·600，配置项标签 fsSub / 值·输入·注释 fsAux——只改布局与信息层级，定位（fixed +
      // clampPopoverPos + uiZoom 补偿）与开关读写（setCfg 乐观更新/失败回滚）零改动。
      var cfgCard = { background: C.nested, border: '1px solid ' + C.border, borderRadius: 8, padding: '8px 10px', marginBottom: 8 }
      var cfgHead = { fontSize: C.fsSub, fontWeight: 600, color: C.text2, marginBottom: 5 }
      return React.createElement('span', { ref: ref, style: { position: 'relative', display: 'inline-flex' } },
        React.createElement('button', { ref: btnRef, onClick: toggle, title: '池配置', style: { fontSize: 12, padding: '3px 8px', border: '1px solid ' + (open ? C.brand : C.border), borderRadius: 6, cursor: 'pointer', background: open ? C.nested : 'transparent', color: C.text2, display: 'inline-flex', alignItems: 'center' } }, ic('settings', 13)),
        open && pos ? React.createElement('div', { style: { position: 'fixed', top: pos.top + 'px', left: pos.left != null ? pos.left + 'px' : null, right: pos.right != null ? pos.right + 'px' : null, padding: '8px 10px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.15)', zIndex: 1000, whiteSpace: 'nowrap', maxHeight: (pos.maxH || 300) + 'px', overflowY: 'auto' } },
          React.createElement('div', { style: cfgCard },
            React.createElement('div', { style: cfgHead }, '并发上限（一次性派发，用完即销毁）'),
            React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
              React.createElement(PoolCfg, { label: 'Worker 并发', cfgKey: 'maxWorkers', value: props.maxW, min: 1, tip: '最少 1（暂停派发请切清单模式）；1 ~ 10' }),
              React.createElement(PoolCfg, { label: 'Verifier 并发', cfgKey: 'maxVerifiers', value: props.maxV, min: 0, tip: '0 ~ 5；0=不要 Verifier（验收需人工）' }))),
          // 模型相关配置（板级 Worker/Verifier 模型行 + 力度路由六槽）已搬至「模型路由」独立弹层
          //（task-mvnyc8vo，ModelRoutePopover）——本弹层只留并发/超时/开关。
          React.createElement('div', { style: cfgCard },
            React.createElement('div', { style: cfgHead }, '两级超时（软超时只提醒主窗口，由你决定继续等待或终止）'),
            React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
              React.createElement(MinCfg, { label: '软超时', cfgKey: 'softTimeoutMin', value: props.softT, min: 1, max: 480, tip: '超过后在看板提醒主窗口，不终止 run（1~480 分钟）' }),
              React.createElement(MinCfg, { label: '硬超时', cfgKey: 'hardTimeoutMin', value: props.hardT, min: 1, max: 1440, tip: '兜底：人不在线时自动终止挂死 run 并重试（1~1440 分钟）' }))),
          // 学习飞轮 v1 总开关：关掉后不生成候选教训、prompt 不提软召回、详情页不渲染「沉淀」按钮
          React.createElement('div', { style: cfgCard },
            React.createElement('div', { style: cfgHead }, '学习反馈'),
            React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: 5, fontSize: C.fsSub, color: C.text, cursor: 'pointer', whiteSpace: 'normal', maxWidth: 300 } },
              React.createElement('input', { type: 'checkbox', checked: !!props.feedbackEnabled, onChange: function (e) { setCfg('feedbackEnabled', e.target.checked) } }),
              React.createElement('span', null, '候选教训（Verifier 驳回/仲裁结论自动生成候选，Worker prompt 提示先检索历史教训）'))),
          // 回执开关（用户要求「回执可以做一个开关，放到设置里」）：派发/完成两类回执各自可关，缺省都开。
          // 只影响回执播报，不影响派发与状态机；歧义裁决通知不在此闸门内（见下行说明文案）。
          React.createElement('div', { style: cfgCard },
            React.createElement('div', { style: cfgHead }, '通知'),
            React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: 5, fontSize: C.fsSub, color: C.text, cursor: 'pointer', whiteSpace: 'normal', maxWidth: 300 } },
              React.createElement('input', { type: 'checkbox', checked: props.notifyDispatch !== false, onChange: function (e) { setCfg('notifyDispatch', e.target.checked) } }),
              React.createElement('span', null, '⚡ 派发回执（任务被 Worker/Verifier 领走时播报）')),
            React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: 5, fontSize: C.fsSub, color: C.text, cursor: 'pointer', whiteSpace: 'normal', maxWidth: 300, marginTop: 3 } },
              React.createElement('input', { type: 'checkbox', checked: props.notifyDone !== false, onChange: function (e) { setCfg('notifyDone', e.target.checked) } }),
              React.createElement('span', null, '✅ 完成回执（任务完成或阻塞时聚合播报）')),
            React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginTop: 3, whiteSpace: 'normal', maxWidth: 300 } }, '歧义裁决通知不受这两个开关影响（任务等人裁决必须提醒）')),
          // 自测指南开关（verifyUserGuide，缺省 true，「通知」小节旁的「验收」小节）：关掉后
          // ① Verifier prompt 不再要求「## 自测指南」段（省 token）；② 验收落账不挂 userTest；
          // ③ 详情页自测指南块与报告「本版自测清单」段整块不渲染。老看板缺字段=开。
          React.createElement('div', { style: cfgCard },
            React.createElement('div', { style: cfgHead }, '验收'),
            React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: 5, fontSize: C.fsSub, color: C.text, cursor: 'pointer', whiteSpace: 'normal', maxWidth: 300 } },
              React.createElement('input', { type: 'checkbox', checked: props.verifyUserGuide !== false, onChange: function (e) { setCfg('verifyUserGuide', e.target.checked) } }),
              React.createElement('span', null, '📋 自测指南（验收结论附用户自测步骤，详情页与报告展示）'))),
          // 史诗拆分总开关（板级 epicSplit，缺省 true）：**只关引导，不禁机制**——关掉后 Team 提示词不再
          // 注入「大任务必须拆分」第 6~8 条拆分 doctrine、create-task 响应不再附 suggestSplit 软提示；显式传 parentId 建
          // 子卡、史诗自动收口/hooks 状态机照常（用户/主窗口明确要拆时不受阻）。勾选态缺字段=开，与 host 同口径。
          React.createElement('div', { style: cfgCard },
            React.createElement('div', { style: cfgHead }, '功能'),
            React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: 5, fontSize: C.fsSub, color: C.text, cursor: 'pointer', whiteSpace: 'normal', maxWidth: 300 } },
              React.createElement('input', { type: 'checkbox', checked: props.epicSplit !== false, onChange: function (e) { setCfg('epicSplit', e.target.checked) } }),
              React.createElement('span', null, '🧩 史诗拆分：大任务引导拆为 epic + 子任务')),
            React.createElement('div', { style: { fontSize: C.fsAux, color: C.text2, marginTop: 3, whiteSpace: 'normal', maxWidth: 300 } }, '关掉只停引导：显式 parentId 建子卡与史诗自动收口照常工作')),
          // 清理保留天数（卡龄主闸 cleanupRetentionDays，默认 7、可配 1-90）：回收与归档生命周期对齐——
          // 卡片归档满该天数后，其会话才进入可清理池。仪表盘「存储清理」区文案读同一服务端权威值。
          React.createElement('div', { style: cfgCard },
            React.createElement('div', { style: cfgHead }, '存储清理'),
            React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
              React.createElement(RetentionCfg, { label: '归档保留', value: props.retentionDays, tip: '卡片归档后多少天可被完全回收（1~90 天，默认 7）' }),
              React.createElement('span', { style: { fontSize: C.fsAux, color: C.text2 } }, '（归档满该天数后其会话可被清理回收）'))),
          // 界面缩放档位（task-mv58e01j）：设置弹层「界面」小节——五档下拉选中即 localStorage
          // 持久化 + state.uiZoom + notify 即时生效（zoom 挂在 TopPanel 根容器，只影响本面板）。
          React.createElement('div', { style: cfgCard },
            React.createElement('div', { style: cfgHead }, '界面'),
            React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
              React.createElement(ZoomCfg, null),
              React.createElement('span', { style: { fontSize: C.fsAux, color: C.text2 } }, '（等比缩放面板字体/图标/间距，仅本面板生效并本地记忆）')),
            // 引导横幅重开行（task-mvnnkv7x-2）：仅关闭态（obd=true）渲染——横幅挂着时无需重开入口
            state.onboardDismissed ? React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 3 } },
              React.createElement(OnboardReset, null),
              React.createElement('span', { style: { fontSize: C.fsAux, color: C.text2 } }, '（首用定位行已 ✕ 关闭，点此重新显示）')) : null)) : null)
    }

    function TeamView() {
      var ps = state.poolStatus || { workers: [], verifiers: [] }
      // v74 一次性模型：每个活跃卡片 = 一个在跑的 run（随任务结算销毁），没有常驻成员
      function memberCard(m, role) {
        var isW = role === 'worker'
        // 拆解官可见性（task-mvomad6c ①同族）：verifiers 桶里的 decomposer 条目不再冒充「Verifier · 执行中」
        // （缺 role 的老快照条目 isDec=false，维持原标签——零回归）
        var isDec = !isW && m.role === 'decomposer'
        var curTask = m.taskId ? getTask(m.taskId) : null
        return React.createElement('div', { key: m.id, style: { minWidth: 170, padding: '8px 10px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8, borderTop: '3px solid ' + (isW ? C.brand : C.warn) } },
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 } },
            React.createElement('span', { style: { display: 'inline-flex', color: isW ? C.brand : C.warn } }, ic(isW ? 'zap' : 'clipboard-check', 13)),
            React.createElement('span', { style: { fontSize: 12, fontWeight: 700, color: C.text } }, (isW ? 'Worker' : (isDec ? '🧩 拆解官' : 'Verifier')) + ' · 执行中'),
            React.createElement('span', { style: { marginLeft: 'auto', fontSize: 9, padding: '1px 6px', borderRadius: 3, background: C.brand, color: C_INV } }, '忙碌')),
          m.model ? React.createElement('div', { style: { fontSize: 9, color: C.text2, marginBottom: 3, display: 'flex', alignItems: 'center', gap: 3 }, title: '本次取模：' + m.model + (m.modelSource ? '（' + (MODEL_SRC_LABEL[m.modelSource] || m.modelSource) + '）' : '') }, React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, '🧬 ' + m.model), modelSourceBadge(m.modelSource)) : null,
          curTask ? React.createElement('div', { onClick: function () { state.detailId = curTask.id; state.view = 'board'; notify() }, style: { fontSize: 10, color: C.brand, cursor: 'pointer', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: curTask.title }, '→ ' + curTask.title) : React.createElement('div', { style: { fontSize: 10, color: C.text2 } }, '→ ' + m.taskId),
          React.createElement('div', { style: { fontSize: 9, color: C.text2, marginTop: 3 }, title: '一次性子代理会话：' + (m.runId || '') }, '会话 ' + String(m.runId || '').slice(0, 8) + '…（用完即销毁）'))
      }
      var ws = ps.workers || [], vs = ps.verifiers || []
      var _R2 = React; var _st = _R2.useState(''), editMsg = _st[0], setEditMsg = _st[1]
      // ===== 执行池四区（task-mwndka2w，原型 prototype/ux-redesign.html 执行池）：成员卡与超时策略之外 =====
      // 新增 模型健康 / 最近完成 / 资源水位 三区。数据面纪律：全部复用既有通道现算、零新增采集——
      // ① 模型清单/水位/feed 读 state（laneModels / poolStatus / tasks 的 run 留账）；
      // ② 健康四态与 effort/下架元数据走既有 RPC：get-tasks.modelHealth（挂载即取 + 15s 局部刷新，
      //    与 ModelRoutePopover 同款「局部拉取、不改 kernel 全局 state」，epoch 丢迟到响应）+
      //    list-models 目录（一次取；老宿主/枚举失败 → null：已下架不标、默认 effort 档关闭，不误报
      //    ——OrderedModelsEditor 的 inCat 同口径）。
      var _tvh = _R2.useState(null), mhData = _tvh[0], setMhData = _tvh[1]
      var _tvc = _R2.useState(null), catModels = _tvc[0], setCatModels = _tvc[1]
      var mhEpoch = _R2.useRef(0)
      function refreshTeamHealth() {
        var epoch = mhEpoch.current, args = state.tasksHash ? { ifHash: state.tasksHash } : {}
        return rpc('get-tasks', args).then(function (d) {
          if (!d || d.error || epoch !== mhEpoch.current) return d
          setMhData(d.modelHealth || null)
          return d
        }).catch(function () { return null })
      }
      _R2.useEffect(function () { refreshTeamHealth(); var timer = setInterval(refreshTeamHealth, 15000); return function () { clearInterval(timer); mhEpoch.current++ } }, [])
      _R2.useEffect(function () {
        var cancelled = false
        rpc('list-models').then(function (r) { if (!cancelled && r && r.ok && Array.isArray(r.models) && r.models.length) setCatModels(r.models) }).catch(function () {})
        return function () { cancelled = true }
      }, [])
      function saveTimeout(cfgKey, v, min, max) {
        var n = parseInt(v, 10)
        if (isNaN(n) || n < min || n > max) { setEditMsg('范围 ' + min + '~' + max + ' 分钟'); setTimeout(function () { setEditMsg('') }, 2500); return }
        rpc('set-board-config', { key: cfgKey, value: n }).then(function () { setEditMsg('✅ 已保存'); setTimeout(function () { setEditMsg('') }, 2000); fetchTasks() }).catch(function () { setEditMsg('⚠️ 保存失败'); setTimeout(function () { setEditMsg('') }, 2500) })
      }
      var tIn = { width: 44, padding: '1px 3px', fontSize: 10, textAlign: 'center', border: '1px solid ' + C.border, borderRadius: 3, background: C.card, color: C.text }
      // ===== 三区现算数据（纯函数助手定义在本组件之后，函数声明提升跨用）=====
      var tmr = teamModelRows(state.workerModel, state.verifierModel, state.laneModels, state.fallbackModels, catModels)
      var feed = teamDoneFeed(state.tasks, 6)
      var hourTok = teamHourTokens(state.tasks, new Date())
      var todayN = teamTodayDone(state.tasks, new Date())
      var wBusyN = (ps.workers || []).filter(function (m) { return m && m.busy }).length
      var vBusyN = (ps.verifiers || []).filter(function (m) { return m && m.busy }).length
      var wCap = state.maxWorkers || 3, vCap = state.maxVerifiers || 2
      function pctOf(v, max) { var x = Number(v) || 0; if (!(max > 0)) return 0; var p = Math.round(x / max * 100); return x > 0 ? Math.max(2, p) : 0 }
      function waterRow(label, valText, pct, tip, color) {
        return React.createElement('div', { style: { marginBottom: 8 } },
          React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 10, color: C.text2, marginBottom: 3 }, title: tip },
            React.createElement('span', null, label),
            React.createElement('span', { style: { color: C.text, fontWeight: 600 } }, valText)),
          React.createElement('div', { style: { height: 8, background: C.nested, borderRadius: 4, overflow: 'hidden' } },
            React.createElement('div', { style: { height: '100%', width: pct + '%', background: color || C.brand, borderRadius: 4, transition: 'width .3s' } })))
      }
      var zoneBox = { flex: '1 1 230px', minWidth: 230, padding: '12px', background: C.card, border: '1px solid ' + C.border, borderRadius: 8 }
      function zoneHead(icon, text, tip) {
        return React.createElement('div', { title: tip, style: { fontSize: 11, fontWeight: 600, color: C.text2, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 4 } }, ic(icon, 11), text)
      }
      return React.createElement('div', null,
        React.createElement('div', { style: { marginBottom: 10, padding: '6px 8px', background: C.card, border: '1px solid ' + C.border, borderRadius: 6, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 10, color: C.text2 } },
          ic('activity', 11),
          React.createElement('span', null, '超时策略:'),
          React.createElement('span', { style: { color: C.brand, fontWeight: 600 } }, '软超时'),
          React.createElement('input', { type: 'number', defaultValue: String(state.softTimeoutMin || 30), min: 1, max: 480, title: '超过该时长只提醒主窗口，不终止 run', onBlur: function (e) { saveTimeout('softTimeoutMin', e.target.value, 1, 480) }, onKeyDown: function (e) { if (e.key === 'Enter') saveTimeout('softTimeoutMin', e.target.value, 1, 480) }, style: tIn }),
          React.createElement('span', null, '分（仅提醒，由你决定继续等待或终止）'),
          React.createElement('span', { style: { margin: '0 3px', color: C.border } }, '·'),
          React.createElement('span', { style: { color: C.warn, fontWeight: 600 } }, '硬超时'),
          React.createElement('input', { type: 'number', defaultValue: String(state.hardTimeoutMin || 120), min: 1, max: 1440, title: '人不在线时兜底：自动终止挂死 run 并重试', onBlur: function (e) { saveTimeout('hardTimeoutMin', e.target.value, 1, 1440) }, onKeyDown: function (e) { if (e.key === 'Enter') saveTimeout('hardTimeoutMin', e.target.value, 1, 1440) }, style: tIn }),
          React.createElement('span', null, '分（兜底自动终止并重试）'),
          editMsg ? React.createElement('span', { style: { color: editMsg.indexOf('✅') === 0 ? C.ok : C.err, fontWeight: 600 } }, editMsg) : null),
        React.createElement('div', { style: { fontSize: 12, fontWeight: 600, color: C.text, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 } }, ic('zap', 12), 'Worker 池 (' + ws.length + ')'),
        ws.length === 0 ? React.createElement('div', { style: { fontSize: 10, color: C.text2, marginBottom: 10 } }, '暂无 Worker（有待办任务时自动扩容）') : React.createElement('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 } }, ws.map(function (m) { return memberCard(m, 'worker') })),
        React.createElement('div', { style: { fontSize: 12, fontWeight: 600, color: C.text, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 } }, ic('clipboard-check', 12), 'Verifier 池 (' + vs.length + ')'),
        vs.length === 0 ? React.createElement('div', { style: { fontSize: 10, color: C.text2 } }, '暂无 Verifier（有验证中任务时自动扩容）') : React.createElement('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } }, vs.map(function (m) { return memberCard(m, 'verifier') })),
        // ===== 执行池四区 · 新增三区（task-mwndka2w）：模型健康 / 最近完成 / 资源水位 =====
        React.createElement('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 } },
          // ② 模型健康：本板已配置模型（板级 ∪ 力度路由六槽 ∪ 备用链，与 host 侧 configuredModelIds 同口径）
          // 逐个健康态（ModelHealthDot 四态图标 + 状态标签）+ effort 档 + 目录外「已下架」标记。
          React.createElement('div', { style: zoneBox },
            zoneHead('activity', '模型健康 (' + tmr.order.length + ')', '本板已配置模型的健康态（get-tasks.modelHealth，15s 局部刷新）与 effort 档；「已下架」按 list-models 目录判定（目录不可用不标，不误报）'),
            tmr.order.length === 0 ? React.createElement('div', { style: { fontSize: 10, color: C.text2 } }, '未配置模型（板级 / 力度路由 / 备用链均为空，可在「模型路由」弹层配置）') : tmr.order.map(function (mid) {
              var h = (mhData && mhData[mid]) || null
              var meta = (h && MODEL_HEALTH_META[h.state]) || MODEL_HEALTH_META.unknown
              var retired = !!(tmr.inCat && !tmr.inCat[mid])
              var eff = tmr.effConf[mid] || (tmr.defEff && tmr.defEff[mid]) || ''
              return React.createElement('div', { key: mid, style: { display: 'flex', alignItems: 'center', gap: 5, padding: '5px 0', borderBottom: '1px solid ' + C.nested } },
                React.createElement(ModelHealthDot, { model: mid, health: mhData }),
                React.createElement('span', { title: mid, style: { flex: 1, minWidth: 0, fontSize: 10, color: C.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, mid),
                React.createElement('span', { title: '思考等级 effort 档：' + (eff ? (tmr.effConf[mid] ? '档位槽显式配置「' + eff + '」' : '模型默认档「' + eff + '」（list-models defaultEffort）') : '未指定（走模型默认档）'), style: { fontSize: 9, color: C.text2, flexShrink: 0 } }, eff || '—'),
                retired ? React.createElement('span', { title: '该模型已不在当前网关可用清单（list-models 目录无此 id）——可到「模型路由」弹层清理或替换', style: { fontSize: 9, color: C.err, fontWeight: 600, flexShrink: 0 } }, '⚠️已下架') : React.createElement('span', { title: (h && h.note) || '尚无健康信号', style: { fontSize: 9, color: meta.color, flexShrink: 0, cursor: 'help' } }, meta.label))
            }),
            mhData === null ? React.createElement('div', { style: { fontSize: 9, color: C.text2, marginTop: 6 } }, '健康信号读取中（get-tasks.modelHealth）…') : null,
            catModels === null ? React.createElement('div', { style: { fontSize: 9, color: C.text2, marginTop: 3 } }, '模型目录不可用：已下架判定与默认 effort 档关闭') : null),
          // ③ 最近完成：resolved 卡按 resolvedAt（兜底 verifiedAt）倒序 feed（带相对时间，点击进详情）。
          React.createElement('div', { style: zoneBox },
            zoneHead('check', '最近完成 (' + feed.length + ')', 'state.tasks 中 status=resolved 的卡按完成时间倒序取近 6 条（数据零新增采集）；点击条目进任务详情'),
            feed.length === 0 ? React.createElement('div', { style: { fontSize: 10, color: C.text2 } }, '暂无已完成任务（Worker 提交验收、验收通过后出现在这里）') : feed.map(function (t) {
              var doneAt = t.resolvedAt || t.verifiedAt
              return React.createElement('div', { key: t.id, onClick: function () { state.detailId = t.id; state.view = 'board'; notify() }, title: (t.title || t.id) + '\n完成时间：' + healthTimeText(doneAt) + '（点击查看任务详情）', style: { display: 'flex', alignItems: 'center', gap: 4, padding: '5px 0', borderBottom: '1px solid ' + C.nested, cursor: 'pointer' } },
                React.createElement('span', { style: { flex: 1, minWidth: 0, fontSize: 10, color: C.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, '✅ ' + (t.title || t.id)),
                React.createElement('span', { style: { fontSize: 9, color: C.text2, flexShrink: 0 } }, '· ' + ago(doneAt)))
            })),
          // ④ 资源水位：Worker/Verifier 并发水位条（poolStatus busy / 上限，与池状态条同口径）+
          // 本小时 token 消耗（run 留账按 at 归桶现算，水位对照今日峰值小时）+ 今日完成数。
          React.createElement('div', { style: zoneBox },
            zoneHead('bar-chart-3', '资源水位', 'Worker/Verifier 并发（poolStatus busy / 上限）· 本小时 token 消耗（run 留账现算，对照今日峰值小时）· 今日完成数（resolvedAt 过今日零点，与仪表盘统计卡同口径）'),
            waterRow('Worker 并发', wBusyN + ' / ' + wCap, pctOf(wBusyN, wCap), '在跑 Worker 数 / 并发上限（⚡ = 在跑）'),
            waterRow('Verifier 并发', vBusyN + ' / ' + vCap, pctOf(vBusyN, vCap), '在跑 Verifier 数 / 并发上限（拆解官在跑也占 Verifier 并发位）'),
            waterRow('本小时 token 消耗', hourTok.cur ? '~' + fmtTokens(hourTok.cur) : '暂无消耗', pctOf(hourTok.cur, hourTok.peak), '今日当前时钟小时（' + ('0' + new Date().getHours()).slice(-2) + ':00 起）run 留账 token 合计，总量口径（input+output+缓存读+缓存写，老 run 缺 total 时分量兜底）；今日峰值小时 ' + (hourTok.peak ? fmtTokens(hourTok.peak) : '—') + ' · 今日合计 ' + fmtTokens(hourTok.today), C.warn),
            React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 10, color: C.text2 } },
              React.createElement('span', null, '今日完成任务'),
              React.createElement('span', { style: { color: C.text, fontWeight: 600 } }, todayN + ' 张')))))
    }

    // ===== 执行池四区纯函数（task-mwndka2w）：三区数据面全部「入参显式现算、零存储零采集」，行为级可测 =====
    // 模型清单：板级 ∪ 力度路由六槽 ∪ 备用链（与 host 侧 configuredModelIds 同口径去重保序）；
    // 槽位两形态（string | {id,effort}，task-mwkbo9z6）→ 每模型 effort 档（首个非空显式档优先）；
    // 目录（list-models）非空才建 inCat/defEff 索引——null/空目录不标下架、不猜默认档（OrderedModelsEditor 同口径）。
    function teamModelRows(workerModel, verifierModel, laneModels, fallbackModels, catModels) {
      var occ = []
      function add(v) {
        var s = '', eff = ''
        if (typeof v === 'string') s = v.trim()
        else if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.id === 'string') { s = v.id.trim(); if (typeof v.effort === 'string' && v.effort.trim()) eff = v.effort.trim() }
        if (s) occ.push({ id: s, eff: eff })
      }
      add(workerModel); add(verifierModel)
      if (laneModels && typeof laneModels === 'object' && !Array.isArray(laneModels)) {
        var lanes = ['light', 'standard', 'heavy']
        for (var i = 0; i < lanes.length; i++) {
          var lane = laneModels[lanes[i]] || {}
          for (var role in lane) {
            if (!Object.prototype.hasOwnProperty.call(lane, role)) continue
            var arr = lane[role]
            if (Array.isArray(arr)) for (var j = 0; j < arr.length; j++) add(arr[j])
          }
        }
      }
      if (Array.isArray(fallbackModels)) for (var f = 0; f < fallbackModels.length; f++) add(fallbackModels[f])
      var order = [], effConf = {}
      for (var k = 0; k < occ.length; k++) {
        var o = occ[k]
        if (!Object.prototype.hasOwnProperty.call(effConf, o.id)) { effConf[o.id] = o.eff; order.push(o.id) }
        else if (!effConf[o.id] && o.eff) effConf[o.id] = o.eff
      }
      var inCat = null, defEff = null
      if (catModels && catModels.length) {
        inCat = {}; defEff = {}
        for (var c = 0; c < catModels.length; c++) {
          var cm = catModels[c]
          if (cm && typeof cm.id === 'string' && cm.id) {
            inCat[cm.id] = 1
            if (typeof cm.defaultEffort === 'string' && cm.defaultEffort) defEff[cm.id] = cm.defaultEffort
          }
        }
      }
      return { order: order, effConf: effConf, inCat: inCat, defEff: defEff }
    }
    // 最近完成 feed：resolved 卡按 resolvedAt（兜底 verifiedAt）倒序取近 N 条（默认 6）；
    // 点击进详情的交互在 TeamView 渲染层，本函数只管过滤排序切片。
    function teamDoneFeed(tasks, n) {
      var take = Number(n) > 0 ? Math.floor(Number(n)) : 6
      var list = Array.isArray(tasks) ? tasks : []
      var out = []
      for (var i = 0; i < list.length; i++) {
        var t = list[i]
        if (!t || t.status !== 'resolved' || !(t.resolvedAt || t.verifiedAt)) continue
        out.push(t)
      }
      out.sort(function (a, b) { return String(b.resolvedAt || b.verifiedAt || '').localeCompare(String(a.resolvedAt || a.verifiedAt || '')) })
      return out.slice(0, take)
    }
    // 本小时 token 消耗（资源水位）：任务 run 留账（t.runs[].at + usage，总量口径、老 run 缺 total 时
    // 分量兜底求和）按今天的小时桶归集——cur=当前时钟小时，peak=今日峰值小时（水位条分母），
    // today=今日合计；非今日/无法解析/无 usage 的 run 一律不计（不伪造 0）。
    function teamHourTokens(tasks, now) {
      var n = (now instanceof Date) ? now : new Date()
      var buckets = {}, total = 0
      var list = Array.isArray(tasks) ? tasks : []
      for (var i = 0; i < list.length; i++) {
        var t = list[i]
        if (!t || !Array.isArray(t.runs)) continue
        for (var j = 0; j < t.runs.length; j++) {
          var r = t.runs[j]
          if (!r || !r.at) continue
          var at = new Date(r.at)
          if (isNaN(at.getTime())) continue
          if (at.getFullYear() !== n.getFullYear() || at.getMonth() !== n.getMonth() || at.getDate() !== n.getDate()) continue
          var u = (r.usage && typeof r.usage === 'object') ? r.usage : null
          var tok = 0
          if (u) {
            tok = Number(u.total) || 0
            if (!tok) tok = (Number(u.input) || 0) + (Number(u.output) || 0) + (Number(u.cacheRead) || 0) + (Number(u.cacheWrite) || 0)
          }
          if (!tok) continue
          var hk = at.getHours()
          buckets[hk] = (buckets[hk] || 0) + tok
          total += tok
        }
      }
      var cur = buckets[n.getHours()] || 0, peak = 0
      for (var k in buckets) if (Object.prototype.hasOwnProperty.call(buckets, k) && buckets[k] > peak) peak = buckets[k]
      return { cur: cur, peak: peak, today: total }
    }
    // 今日完成数（资源水位）：resolvedAt 过了今天本地零点的任务数（与仪表盘 computeStats 的
    // todayDone 同口径：只认 resolvedAt、不筛 status——驳回重投的卡 resolvedAt 已被置空，天然不计）。
    function teamTodayDone(tasks, now) {
      var n = (now instanceof Date) ? now : new Date()
      var start = new Date(n.getFullYear(), n.getMonth(), n.getDate())
      var list = Array.isArray(tasks) ? tasks : []
      var cnt = 0
      for (var i = 0; i < list.length; i++) {
        var t = list[i]
        if (!t || !t.resolvedAt) continue
        var d = new Date(t.resolvedAt)
        if (!isNaN(d.getTime()) && d >= start) cnt++
      }
      return cnt
    }
}

module.exports = { name: 'dsh-agent-board', inject: ['slots', 'sessions', 'uiWorkspace', 'timer'], apply: apply }
return module.exports
  }
})
