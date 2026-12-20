window.__ModuleLoader__.load({
  id: 'dsh-remote-agy-bridge',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    var ReactMod = require('react')
    var React = ReactMod && ReactMod.default ? ReactMod.default : ReactMod
    var h = React.createElement

    function fmtTok(n) {
      var v = Number(n || 0)
      if (v >= 1000000) return (v / 1000000).toFixed(2) + 'M'
      if (v >= 1000) return (v / 1000).toFixed(1) + 'K'
      return String(v)
    }

    function fmtCny(n) {
      var v = Number(n || 0)
      return '¥' + (v >= 10 ? v.toFixed(2) : v.toFixed(4))
    }

    function fmtUsd(n) {
      var v = Number(n || 0)
      return '$' + (v >= 10 ? v.toFixed(2) : v.toFixed(4))
    }

    function familyLabel(fam) {
      if (fam === 'antigravity') return 'Antigravity (Gemini / Claude)'
      if (fam === 'codex') return 'GPT 订阅 (Codex)'
      if (fam === 'deepseek') return 'DeepSeek'
      return fam
    }

    var styles = {
      root: { display: 'flex', flexDirection: 'column', gap: '16px', padding: '4px 0', fontSize: '13px', lineHeight: 1.5 },
      card: { border: '1px solid var(--border, rgba(127,127,127,0.28))', borderRadius: '10px', padding: '14px 16px', background: 'var(--card, rgba(127,127,127,0.06))' },
      cardHead: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' },
      title: { fontSize: '15px', fontWeight: 600, margin: 0 },
      sub: { fontSize: '12px', opacity: 0.72, marginTop: '2px' },
      row: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
      input: { padding: '7px 10px', borderRadius: '6px', border: '1px solid var(--border, rgba(127,127,127,0.35))', background: 'transparent', color: 'inherit', fontSize: '13px', minWidth: '220px', flex: '1' },
      btn: { padding: '6px 12px', borderRadius: '6px', border: '1px solid var(--border, rgba(127,127,127,0.35))', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '12.5px' },
      btnPrimary: { padding: '6px 12px', borderRadius: '6px', border: '1px solid #2ea043', background: '#238636', color: '#fff', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600 },
      btnDanger: { padding: '6px 12px', borderRadius: '6px', border: '1px solid rgba(248,81,73,0.55)', background: 'transparent', color: '#f85149', cursor: 'pointer', fontSize: '12.5px' },
      kpiGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '10px', marginBottom: '10px' },
      kpi: { border: '1px solid var(--border, rgba(127,127,127,0.22))', borderRadius: '8px', padding: '10px 12px', background: 'rgba(127,127,127,0.04)' },
      kpiVal: { fontSize: '18px', fontWeight: 700, marginTop: '2px' },
      barWrap: { height: '6px', borderRadius: '99px', background: 'rgba(127,127,127,0.2)', overflow: 'hidden', marginTop: '4px' },
      badge: { fontSize: '11.5px', padding: '2px 8px', borderRadius: '999px', background: 'rgba(46,160,67,0.16)', color: '#3fb950', fontWeight: 600 },
      badgeWarn: { fontSize: '11.5px', padding: '2px 8px', borderRadius: '999px', background: 'rgba(210,153,34,0.16)', color: '#d29922', fontWeight: 600 },
      modelItem: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--border, rgba(127,127,127,0.18))' },
      dock: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '11.5px', padding: '2px 8px', borderRadius: '999px', border: '1px solid var(--border, rgba(127,127,127,0.28))', cursor: 'pointer', opacity: 0.86, whiteSpace: 'nowrap' },
    }

    function QuotaBar(props) {
      var pct = Math.max(0, Math.min(100, Number(props.pct || 0)))
      var color = pct <= 15 ? '#f85149' : pct <= 40 ? '#d29922' : '#2ea043'
      return h('div', { style: { marginTop: '6px' } },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: '12px' } },
          h('span', null, props.label),
          h('span', null, Math.round(pct) + '% 剩余' + (props.resetAt ? ' · 重置 ' + String(props.resetAt).slice(0, 16) : ''))
        ),
        h('div', { style: styles.barWrap },
          h('div', { style: { width: pct + '%', height: '100%', background: color } })
        )
      )
    }

    function RemoteBridgeSettingsSection(props) {
      var rpc = props.rpc
      var statePair = React.useState(null)
      var data = statePair[0], setData = statePair[1]
      var loadingPair = React.useState(true)
      var loading = loadingPair[0], setLoading = loadingPair[1]
      var msgPair = React.useState('')
      var msg = msgPair[0], setMsg = msgPair[1]

      var urlPair = React.useState('')
      var urlInput = urlPair[0], setUrlInput = urlPair[1]
      var codePair = React.useState('')
      var codeInput = codePair[0], setCodeInput = codePair[1]
      var namePair = React.useState('')
      var nameInput = namePair[0], setNameInput = namePair[1]

      var modePair = React.useState('all') // 'all' | 'custom'
      var filterMode = modePair[0], setFilterMode = modePair[1]
      var selPair = React.useState({}) // key -> bool
      var selectedMap = selPair[0], setSelectedMap = selPair[1]

      function hydrateFromStatus(st) {
        setData(st)
        if (st && st.gatewayUrl && !urlInput) setUrlInput(st.gatewayUrl)
        if (st && st.deviceName && !nameInput) setNameInput(st.deviceName)
        if (st) {
          var isAll = st.enabledModels === null || st.enabledModels === undefined
          setFilterMode(isAll ? 'all' : 'custom')
          var nextMap = {}
          ;(st.catalog || []).forEach(function (m) {
            nextMap[m.key] = Boolean(m.enabled)
          })
          setSelectedMap(nextMap)
        }
      }

      async function loadStatus(force) {
        setLoading(true)
        try {
          var res = await rpc.call('/api', 'remote-agy-bridge.status', { force: Boolean(force) })
          hydrateFromStatus(res)
          if (res && res.error) setMsg('连接提示：' + res.error)
        } catch (err) {
          setMsg('加载失败：' + (err && err.message ? err.message : String(err)))
        } finally {
          setLoading(false)
        }
      }

      React.useEffect(function () {
        loadStatus(true)
      }, [])

      async function onConnect(e) {
        if (e && e.preventDefault) e.preventDefault()
        setMsg('正在连接服务器并换领设备专属令牌...')
        try {
          var res = await rpc.call('/api', 'remote-agy-bridge.connect', {
            gatewayUrl: urlInput.trim(),
            inviteCode: codeInput.trim(),
            deviceName: nameInput.trim(),
          })
          setCodeInput('')
          hydrateFromStatus(res)
          setMsg('接入成功！专属令牌已安全落盘至本机。')
        } catch (err) {
          setMsg('接入失败：' + (err && err.message ? err.message : String(err)))
        }
      }

      async function onDisconnect() {
        setMsg('正在断开连接...')
        try {
          var res = await rpc.call('/api', 'remote-agy-bridge.disconnect', {})
          hydrateFromStatus(res)
          setMsg('已断开远程模型网关连接。')
        } catch (err) {
          setMsg('断开失败：' + (err && err.message ? err.message : String(err)))
        }
      }

      async function onSaveModels(nextMode, nextMap) {
        var useMode = nextMode || filterMode
        var useMap = nextMap || selectedMap
        var payloadModels = null
        if (useMode === 'custom') {
          payloadModels = Object.keys(useMap).filter(function (k) { return Boolean(useMap[k]) })
        }
        setMsg('正在保存本机模型筛选配置...')
        try {
          var res = await rpc.call('/api', 'remote-agy-bridge.setModels', { enabledModels: payloadModels })
          hydrateFromStatus(res)
          var enabledCount = (res.catalog || []).filter(function (m) { return m.enabled }).length
          setMsg(useMode === 'all' ? '已恢复全部放行（共 ' + enabledCount + ' 个模型）。' : '已保存！本机 DSH 当前仅展示勾选的 ' + enabledCount + ' 个模型。')
        } catch (err) {
          setMsg('保存模型筛选失败：' + (err && err.message ? err.message : String(err)))
        }
      }

      var meClient = data && data.me ? data.me.client : null
      var pool = data ? data.pool : null
      var catalog = (data && Array.isArray(data.catalog)) ? data.catalog : []
      var grouped = {}
      catalog.forEach(function (m) {
        var f = m.providerFamily || 'antigravity'
        if (!grouped[f]) grouped[f] = []
        grouped[f].push(m)
      })

      return h('div', { style: styles.root },
        // 1. Server + Invite connection card
        h('div', { style: styles.card },
          h('div', { style: styles.cardHead },
            h('div', null,
              h('h3', { style: styles.title }, '远程模型网关接入'),
              h('div', { style: styles.sub }, '公开插件不含默认服务器信息，请输入管理员提供的服务器地址与限次邀请码。')
            ),
            h('div', { style: styles.row },
              data && data.configured
                ? h('span', { style: styles.badge }, '已连接 · ' + (data.clientId || '已授权'))
                : h('span', { style: styles.badgeWarn }, '未接入'),
              h('button', { style: styles.btn, onClick: function () { loadStatus(true) }, disabled: loading }, loading ? '刷新中...' : '刷新状态')
            )
          ),
          h('form', { onSubmit: onConnect, style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
            h('div', { style: styles.row },
              h('input', {
                style: styles.input,
                placeholder: '服务器地址（例如 https://your-gateway.example.com）',
                value: urlInput,
                onChange: function (e) { setUrlInput(e.target.value) },
              }),
              h('input', {
                style: styles.input,
                type: 'password',
                placeholder: data && data.configured ? '换新服务器或重领时填写新邀请码' : '限次邀请码（例如 AGY-XXXX-XXXX-XXXX）',
                value: codeInput,
                onChange: function (e) { setCodeInput(e.target.value) },
              })
            ),
            h('div', { style: styles.row },
              h('input', {
                style: Object.assign({}, styles.input, { maxWidth: '240px' }),
                placeholder: '设备备注名（可选）',
                value: nameInput,
                onChange: function (e) { setNameInput(e.target.value) },
              }),
              h('button', { type: 'submit', style: styles.btnPrimary }, data && data.configured ? '重新换领 / 切换服务器' : '连接并自动换领令牌'),
              data && data.configured
                ? h('button', { type: 'button', style: styles.btnDanger, onClick: onDisconnect }, '断开连接')
                : null
            )
          ),
          data && data.configured
            ? h('div', { style: Object.assign({}, styles.sub, { marginTop: '8px' }) },
                '当前设备：' + (data.clientId || '-') + ' ｜ 令牌：' + (data.tokenMasked || '-') + ' ｜ 配置文件：' + (data.configFile || '~/.dsh/remote-agy.json'))
            : null,
          msg ? h('div', { style: { marginTop: '8px', fontSize: '12.5px', color: '#d29922' } }, msg) : null
        ),

        // 2. My Usage + Pool Quota side by side
        data && data.configured
          ? h('div', { style: styles.card },
              h('div', { style: styles.cardHead },
                h('div', null,
                  h('h3', { style: styles.title }, '我的用量统计（Token 与 API 折算价格）'),
                  h('div', { style: styles.sub }, '仅展示当前授权设备的个人消耗，按官方 API 单价实时折算。')
                )
              ),
              meClient
                ? h('div', null,
                    h('div', { style: styles.kpiGrid },
                      h('div', { style: styles.kpi },
                        h('div', { style: styles.sub }, '今日折算费用'),
                        h('div', { style: styles.kpiVal }, fmtCny(meClient.today && meClient.today.costCny)),
                        h('div', { style: styles.sub }, (meClient.today ? meClient.today.requests : 0) + ' 次 · ' + fmtTok(meClient.today && meClient.today.totalTokens))
                      ),
                      h('div', { style: styles.kpi },
                        h('div', { style: styles.sub }, '本月折算费用'),
                        h('div', { style: styles.kpiVal }, fmtCny(meClient.month && meClient.month.costCny)),
                        h('div', { style: styles.sub }, (meClient.month ? meClient.month.requests : 0) + ' 次 · ' + fmtTok(meClient.month && meClient.month.totalTokens))
                      ),
                      h('div', { style: styles.kpi },
                        h('div', { style: styles.sub }, '累计折算费用'),
                        h('div', { style: styles.kpiVal }, fmtCny(meClient.total && meClient.total.costCny)),
                        h('div', { style: styles.sub }, fmtUsd(meClient.total && meClient.total.costUsd) + ' · ' + (meClient.total ? meClient.total.requests : 0) + ' 次')
                      ),
                      h('div', { style: styles.kpi },
                        h('div', { style: styles.sub }, '累计 Token 构成'),
                        h('div', { style: styles.kpiVal }, fmtTok(meClient.total && meClient.total.totalTokens)),
                        h('div', { style: styles.sub }, '入 ' + fmtTok(meClient.total && meClient.total.inputTokens) + ' · 缓 ' + fmtTok(meClient.total && meClient.total.cacheReadTokens) + ' · 出 ' + fmtTok(meClient.total && meClient.total.outputTokens))
                      )
                    ),
                    Array.isArray(meClient.byModel) && meClient.byModel.length > 0
                      ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                          meClient.byModel.map(function (m) {
                            return h('div', { key: m.provider + '/' + m.model, style: styles.modelItem },
                              h('span', null, m.provider + ' / ' + m.model + '（' + m.requests + ' 次）'),
                              h('span', null, fmtTok(m.totalTokens) + ' Token · ' + fmtCny(m.costCny))
                            )
                          })
                        )
                      : h('div', { style: styles.sub }, '当前设备尚无调用记录，对话后自动更新。')
                  )
                : h('div', { style: styles.sub }, '暂无个人用量数据。')
            )
          : null,

        // 3. Pool Remaining Quota (Anonymized)
        data && data.configured && pool
          ? h('div', { style: styles.card },
              h('div', { style: styles.cardHead },
                h('div', null,
                  h('h3', { style: styles.title }, '总库剩余额度'),
                  h('div', { style: styles.sub }, '脱敏汇总当前所有在线节点的剩余额度与可用余额。')
                )
              ),
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                // Antigravity
                h('div', { style: styles.kpi },
                  h('div', { style: styles.row },
                    h('strong', null, 'Antigravity (Gemini / Claude)'),
                    pool.antigravity && pool.antigravity.loggedIn
                      ? h('span', { style: styles.badge }, pool.antigravity.nodesOnline + ' 节点在线')
                      : h('span', { style: styles.badgeWarn }, '服务端暂未登录')
                  ),
                  pool.antigravity && Array.isArray(pool.antigravity.groups) && pool.antigravity.groups.length > 0
                    ? pool.antigravity.groups.map(function (g, i) { return h(QuotaBar, { key: i, label: g.label, pct: g.remainingPct, resetAt: g.resetAt }) })
                    : null
                ),
                // Codex / GPT
                h('div', { style: styles.kpi },
                  h('div', { style: styles.row },
                    h('strong', null, 'GPT 订阅 (Codex)'),
                    pool.codex && pool.codex.loggedIn
                      ? h('span', { style: styles.badge }, pool.codex.nodesOnline + ' 节点在线')
                      : h('span', { style: styles.badgeWarn }, '服务端暂未登录')
                  ),
                  pool.codex && Array.isArray(pool.codex.groups) && pool.codex.groups.length > 0
                    ? pool.codex.groups.map(function (g, i) { return h(QuotaBar, { key: i, label: g.label, pct: g.remainingPct, resetAt: g.resetAt }) })
                    : null
                ),
                // DeepSeek
                h('div', { style: styles.kpi },
                  h('div', { style: styles.row },
                    h('strong', null, 'DeepSeek'),
                    pool.deepseek && pool.deepseek.loggedIn
                      ? h('span', { style: styles.badge }, pool.deepseek.nodesOnline + ' 节点在线')
                      : h('span', { style: styles.badgeWarn }, '服务端暂未登录'),
                    pool.deepseek && pool.deepseek.balanceAvailable
                      ? h('strong', { style: { marginLeft: 'auto' } }, '总库可用余额：' + (pool.deepseek.currency || 'CNY') + ' ' + Number(pool.deepseek.totalBalance).toFixed(2))
                      : null
                  )
                )
              )
            )
          : null,

        // 4. Client-side Selective Model Filter
        data && data.configured
          ? h('div', { style: styles.card },
              h('div', { style: styles.cardHead },
                h('div', null,
                  h('h3', { style: styles.title }, '本机可用模型筛选（按需放进 DSH）'),
                  h('div', { style: styles.sub }, '服务器提供全量模型，你可以在这里只勾选本机 DSH 需要显示的模型，保存后实时生效。')
                ),
                h('div', { style: styles.row },
                  h('button', {
                    style: filterMode === 'all' ? styles.btnPrimary : styles.btn,
                    onClick: function () { setFilterMode('all'); onSaveModels('all', selectedMap) },
                  }, '全部放行'),
                  h('button', {
                    style: filterMode === 'custom' ? styles.btnPrimary : styles.btn,
                    onClick: function () { setFilterMode('custom') },
                  }, '自定义勾选'),
                  filterMode === 'custom'
                    ? h('button', { style: styles.btnPrimary, onClick: function () { onSaveModels('custom', selectedMap) } }, '保存勾选生效')
                    : null
                )
              ),
              catalog.length === 0
                ? h('div', { style: styles.sub }, '服务端当前暂无可用模型（请等待管理员在服务端登录至少一个账号）。')
                : Object.keys(grouped).map(function (fam) {
                    var list = grouped[fam]
                    return h('div', { key: fam, style: { marginTop: '10px' } },
                      h('div', { style: Object.assign({}, styles.row, { justifyContent: 'space-between', marginBottom: '6px' }) },
                        h('strong', null, familyLabel(fam) + '（' + list.length + ' 个）'),
                        filterMode === 'custom'
                          ? h('div', { style: styles.row },
                              h('button', {
                                style: styles.btn,
                                onClick: function () {
                                  var next = Object.assign({}, selectedMap)
                                  list.forEach(function (m) { next[m.key] = true })
                                  setSelectedMap(next)
                                },
                              }, '本组全选'),
                              h('button', {
                                style: styles.btn,
                                onClick: function () {
                                  var next = Object.assign({}, selectedMap)
                                  list.forEach(function (m) { next[m.key] = false })
                                  setSelectedMap(next)
                                },
                              }, '本组全不选')
                            )
                          : null
                      ),
                      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: '6px' } },
                        list.map(function (m) {
                          var checked = filterMode === 'all' ? true : Boolean(selectedMap[m.key])
                          return h('label', { key: m.key, style: Object.assign({}, styles.modelItem, { cursor: filterMode === 'custom' ? 'pointer' : 'default' }) },
                            h('span', { style: styles.row },
                              h('input', {
                                type: 'checkbox',
                                checked: checked,
                                disabled: filterMode !== 'custom',
                                onChange: function (e) {
                                  var next = Object.assign({}, selectedMap)
                                  next[m.key] = e.target.checked
                                  setSelectedMap(next)
                                },
                              }),
                              h('span', null, m.name || m.id)
                            ),
                            h('code', { style: { fontSize: '11px', opacity: 0.7 } }, m.id)
                          )
                        })
                      )
                    )
                  })
            )
          : null
      )
    }

    function RemoteBridgeDockBadge(props) {
      var rpc = props.rpc
      var stPair = React.useState(null)
      var st = stPair[0], setSt = stPair[1]

      async function refresh(force) {
        try {
          var res = await rpc.call('/api', 'remote-agy-bridge.status', { force: Boolean(force) })
          setSt(res)
        } catch {
          // ignore silent dock poll errors
        }
      }

      React.useEffect(function () {
        refresh(false)
        var t = setInterval(function () { refresh(false) }, 45000)
        return function () { clearInterval(t) }
      }, [])

      if (!st || !st.configured) return null
      var me = st.me && st.me.client ? st.me.client : null
      var pool = st.pool || {}
      var parts = []
      if (me) {
        parts.push('已用 ' + fmtCny(me.total && me.total.costCny) + ' (' + fmtTok(me.total && me.total.totalTokens) + ')')
      }
      var poolParts = []
      if (pool.antigravity && pool.antigravity.loggedIn && Array.isArray(pool.antigravity.groups) && pool.antigravity.groups.length > 0) {
        var minAgy = Math.min.apply(null, pool.antigravity.groups.map(function (g) { return g.remainingPct }))
        poolParts.push('AGY ' + Math.round(minAgy) + '%')
      }
      if (pool.codex && pool.codex.loggedIn && Array.isArray(pool.codex.groups) && pool.codex.groups.length > 0) {
        var minGpt = Math.min.apply(null, pool.codex.groups.map(function (g) { return g.remainingPct }))
        poolParts.push('GPT ' + Math.round(minGpt) + '%')
      }
      if (pool.deepseek && pool.deepseek.loggedIn && pool.deepseek.balanceAvailable) {
        poolParts.push('DS ¥' + Number(pool.deepseek.totalBalance).toFixed(1))
      }
      if (poolParts.length > 0) parts.push('总库 ' + poolParts.join(' · '))
      if (parts.length === 0) parts.push('远程网关已连接')

      return h('span', {
        style: styles.dock,
        title: '远程模型个人累计用量与总库剩余额度（点击刷新，详情见 设置 → 远程模型）',
        onClick: function () { refresh(true) },
      }, parts.join(' ｜ '))
    }

    var inject = ['slots', 'connection']

    function apply(ctx) {
      var connection = ctx.get('connection')
      if (!connection || !connection.rpc) return
      ctx.slots.inject('settings.section', function () {
        return ctx.slots.register(
          {
            name: 'settings.section',
            id: 'remote-agy-bridge',
            order: 92,
            label: function () { return '远程模型' },
            inject: function () { return { rpc: connection.rpc } },
          },
          RemoteBridgeSettingsSection,
        )
      })
      ctx.slots.inject('conversation.composer.dock', function () {
        return ctx.slots.register(
          {
            name: 'conversation.composer.dock',
            id: 'remote-agy-status',
            order: 12,
            inject: function () { return { rpc: connection.rpc } },
          },
          RemoteBridgeDockBadge,
        )
      })
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
