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
