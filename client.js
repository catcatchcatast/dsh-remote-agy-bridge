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
      return (v >= 10 ? v.toFixed(2) : v.toFixed(4)) + ' 元'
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

    function fmtResetTime(resetAt, resetInSec) {
      var ms = null
      if (typeof resetAt === 'number' && Number.isFinite(resetAt) && resetAt > 0) {
        ms = resetAt >= 1e12 ? resetAt : resetAt >= 1e9 ? resetAt * 1000 : null
      } else if (typeof resetAt === 'string' && resetAt.trim()) {
        var parsed = Date.parse(resetAt.trim())
        if (Number.isFinite(parsed) && parsed > 0) ms = parsed
      }
      var diffSec = typeof resetInSec === 'number' && Number.isFinite(resetInSec)
        ? Math.max(0, Math.round(resetInSec))
        : (ms !== null ? Math.max(0, Math.round((ms - Date.now()) / 1000)) : null)
      if (ms === null && diffSec === null) return ''
      var rel = ''
      if (diffSec !== null) {
        if (diffSec <= 0) rel = '即将重置'
        else {
          var days = Math.floor(diffSec / 86400)
          var hours = Math.floor((diffSec % 86400) / 3600)
          var mins = Math.floor((diffSec % 3600) / 60)
          rel = days > 0 ? (days + '天' + hours + '时后') : hours > 0 ? (hours + '时' + mins + '分后') : (Math.max(1, mins) + '分后')
        }
      }
      if (ms === null) return rel
      var d = new Date(ms)
      var now = new Date()
      var sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
      var hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
      var clock = sameDay ? hm : (String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + ' ' + hm)
      return rel ? (clock + '（' + rel + '）') : clock
    }

    function fmtShortCountdown(resetAt, resetInSec) {
      var diffSec = typeof resetInSec === 'number' && Number.isFinite(resetInSec)
        ? Math.max(0, Math.round(resetInSec))
        : (resetAt ? Math.max(0, Math.round((Date.parse(String(resetAt)) - Date.now()) / 1000)) : null)
      if (diffSec === null || !Number.isFinite(diffSec) || diffSec <= 0) return ''
      var days = Math.floor(diffSec / 86400)
      var hours = Math.floor((diffSec % 86400) / 3600)
      var mins = Math.floor((diffSec % 3600) / 60)
      if (days > 0) return days + 'd' + hours + 'h'
      if (hours > 0) return hours + 'h' + mins + 'm'
      return Math.max(1, mins) + 'm'
    }

    function QuotaBar(props) {
      var maxPct = Math.max(100, Number(props.maxPct || 100))
      var pct = Math.max(0, Math.min(maxPct, Number(props.pct || 0)))
      var barPct = Math.max(0, Math.min(100, (pct / maxPct) * 100))
      var color = barPct <= 15 ? '#f85149' : barPct <= 40 ? '#d29922' : '#2ea043'
      var resetText = fmtResetTime(props.resetAt, props.resetInSec)
      var limitText = props.limitedUntil ? fmtResetTime(props.limitedUntil, null) : ''
      var pctText = maxPct > 100
        ? (Math.round(pct) + '% / ' + Math.round(maxPct) + '% 剩余')
        : (Math.round(pct) + '% 剩余')
      return h('div', { style: { marginTop: '6px' } },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '12px', flexWrap: 'wrap' } },
          h('span', null, props.label),
          h('span', null,
            pctText +
            (limitText ? ' · 限制至 ' + limitText : (resetText ? ' · 重置 ' + resetText : ''))
          )
        ),
        h('div', { style: styles.barWrap },
          h('div', { style: { width: barPct + '%', height: '100%', background: color } })
        )
      )
    }

    function unwrapRpcResult(res) {
      if (res && typeof res === 'object' && typeof res.ok === 'boolean') {
        if (!res.ok) {
          var errMsg = (res.error && res.error.message)
            ? res.error.message
            : (typeof res.error === 'string' ? res.error : 'RPC 调用失败')
          throw new Error(errMsg)
        }
        if ('value' in res) return res.value
      }
      return res
    }

    async function callBridgeRpc(rpc, endpoint, payload) {
      var method = 'remote-agy-bridge.' + endpoint
      if (typeof fetch === 'function') {
        var env = null
        try {
          var rpcId = 'rb-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
          var resp = await fetch('/api/' + method, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({
              type: 'client-request',
              rpcId: rpcId,
              method: method,
              payload: payload || {},
            }),
          })
          if (resp && resp.ok) {
            env = await resp.json()
          } else if (!rpc || typeof rpc.call !== 'function') {
            throw new Error('HTTP ' + (resp ? resp.status : 'unknown'))
          }
        } catch (err) {
          if (!rpc || typeof rpc.call !== 'function') throw err
        }
        if (env !== null) {
          var inner = env && env.type === 'server-response' ? env.result : env
          return unwrapRpcResult(inner)
        }
      }
      var raw = await rpc.call('/api', method, payload || {})
      return unwrapRpcResult(raw)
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
          var res = await callBridgeRpc(rpc, 'status', { force: Boolean(force) })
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
          var res = await callBridgeRpc(rpc, 'connect', {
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
          var res = await callBridgeRpc(rpc, 'disconnect', {})
          hydrateFromStatus(res)
          setMsg('已断开远程模型网关连接。')
        } catch (err) {
          setMsg('断开失败：' + (err && err.message ? err.message : String(err)))
        }
      }

      async function onCheckUpdate(applyNow) {
        setMsg(applyNow ? '正在下载并校验最新插件包...' : '正在检查服务端插件版本...')
        try {
          var ep = applyNow ? 'applyUpdate' : 'checkUpdate'
          var res = await callBridgeRpc(rpc, ep, applyNow ? { apply: true } : {})
          hydrateFromStatus(res)
          var pu = res && res.pluginUpdate
          if (pu && pu.error) {
            setMsg('插件更新失败：' + pu.error)
          } else if (pu && pu.restartRequired) {
            setMsg('插件已更新至 v' + pu.stagedVersion + ' 并同步本地缓存，下次重启 DSH 后生效。')
          } else if (pu && pu.updateAvailable) {
            setMsg('发现新版本 v' + pu.latestVersion + '，可点击「立即更新」落盘。')
          } else {
            setMsg('当前插件已是最新版本（v' + (pu ? pu.currentVersion : '-') + '）。')
          }
        } catch (err) {
          setMsg('检查更新失败：' + (err && err.message ? err.message : String(err)))
        }
      }

      async function onToggleAutoUpdate(enabled) {
        setMsg(enabled ? '正在开启后台自动静默更新...' : '正在关闭后台自动静默更新...')
        try {
          var res = await callBridgeRpc(rpc, 'setAutoUpdate', { enabled: Boolean(enabled) })
          hydrateFromStatus(res)
          var pu = res && res.pluginUpdate
          if (enabled && pu && pu.restartRequired) {
            setMsg('已开启后台静默更新，并已自动预更新至 v' + pu.stagedVersion + '（下次重启 DSH 生效）。')
          } else {
            setMsg(enabled ? '已开启后台自动静默更新（下载校验后落盘，重启生效）。' : '已关闭后台自动更新（将仅提示新版本）。')
          }
        } catch (err) {
          setMsg('保存自动更新开关失败：' + (err && err.message ? err.message : String(err)))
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
          var res = await callBridgeRpc(rpc, 'setModels', { enabledModels: payloadModels })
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
                  h('div', { style: styles.sub }, '仅展示当前授权设备的个人消耗，统一按人民币（CNY）实时计费。')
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
                        h('div', { style: styles.sub }, (meClient.total ? meClient.total.requests : 0) + ' 次 · ' + fmtTok(meClient.total && meClient.total.totalTokens))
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

        // 3. Pool Remaining Quota & Reset Times (Strictly Anonymized: no account/node/reset-card details)
        data && data.configured && pool
          ? h('div', { style: styles.card },
              h('div', { style: styles.cardHead },
                h('div', null,
                  h('h3', { style: styles.title }, '总库剩余额度与重置时间'),
                  h('div', { style: styles.sub }, '仅展示当前可用额度与重置/限制解除时间，不展示任何底层账户信息。')
                )
              ),
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                // Antigravity
                h('div', { style: styles.kpi },
                  h('div', { style: styles.row },
                    h('strong', null, 'Antigravity (Gemini / Claude)'),
                    pool.antigravity && (pool.antigravity.available || pool.antigravity.loggedIn)
                      ? h('span', { style: styles.badge }, '可用')
                      : h('span', { style: styles.badgeWarn }, '暂未开放'),
                    pool.antigravity && pool.antigravity.limitedUntil
                      ? h('span', { style: styles.badgeWarn }, '限制至 ' + fmtResetTime(pool.antigravity.limitedUntil, null))
                      : null
                  ),
                  pool.antigravity && Array.isArray(pool.antigravity.groups) && pool.antigravity.groups.length > 0
                    ? pool.antigravity.groups.map(function (g, i) {
                        return h(QuotaBar, { key: i, label: g.label, pct: g.remainingPct, maxPct: g.maxRemainingPct, resetAt: g.resetAt, resetInSec: g.resetInSec, limitedUntil: g.limitedUntil })
                      })
                    : null
                ),
                // Codex / GPT
                h('div', { style: styles.kpi },
                  h('div', { style: styles.row },
                    h('strong', null, 'GPT 订阅 (Codex)'),
                    pool.codex && (pool.codex.available || pool.codex.loggedIn)
                      ? h('span', { style: styles.badge }, '可用')
                      : h('span', { style: styles.badgeWarn }, '暂未开放'),
                    pool.codex && pool.codex.limitedUntil
                      ? h('span', { style: styles.badgeWarn }, '限制至 ' + fmtResetTime(pool.codex.limitedUntil, null))
                      : null
                  ),
                  pool.codex && Array.isArray(pool.codex.groups) && pool.codex.groups.length > 0
                    ? pool.codex.groups.map(function (g, i) {
                        return h(QuotaBar, { key: i, label: g.label, pct: g.remainingPct, maxPct: g.maxRemainingPct, resetAt: g.resetAt, resetInSec: g.resetInSec, limitedUntil: g.limitedUntil })
                      })
                    : null
                ),
                // DeepSeek
                h('div', { style: styles.kpi },
                  h('div', { style: styles.row },
                    h('strong', null, 'DeepSeek'),
                    pool.deepseek && (pool.deepseek.available || pool.deepseek.loggedIn)
                      ? h('span', { style: styles.badge }, '可用')
                      : h('span', { style: styles.badgeWarn }, '暂未开放'),
                    pool.deepseek && pool.deepseek.balanceAvailable
                      ? h('strong', { style: { marginLeft: 'auto' } }, '总库可用余额：' + Number(pool.deepseek.totalBalance).toFixed(2) + ' 元')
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
          : null,

        // 5. Plugin Version & Auto-Update (Mode A: background silent staging, restart to activate)
        (function () {
          var pu = data && data.pluginUpdate ? data.pluginUpdate : null
          if (!pu) return null
          var badgeStyle = pu.restartRequired
            ? styles.badge
            : (pu.updateAvailable || pu.error ? styles.badgeWarn : styles.badge)
          var badgeText = pu.status === 'updating'
            ? '正在后台更新...'
            : pu.restartRequired
              ? ('已预更新至 v' + pu.stagedVersion + ' · 重启 DSH 生效')
              : pu.updateAvailable
                ? ('发现新版本 v' + pu.latestVersion)
                : pu.error
                  ? '更新异常'
                  : '已是最新'
          return h('div', { style: styles.card },
            h('div', { style: styles.cardHead },
              h('div', null,
                h('div', { style: styles.row },
                  h('h3', { style: styles.title }, '客户端插件版本与自动更新'),
                  h('span', { style: badgeStyle }, badgeText)
                ),
                h('div', { style: styles.sub },
                  '当前运行：v' + pu.currentVersion +
                  (pu.latestVersion ? (' ｜ 服务端最新：v' + pu.latestVersion) : '') +
                  (pu.restartRequired ? (' ｜ 磁盘已就绪：v' + pu.stagedVersion + (pu.artifactSynced ? '（已同步缓存包）' : '')) : '')
                )
              ),
              h('div', { style: styles.row },
                pu.updateAvailable && !pu.restartRequired
                  ? h('button', { style: styles.btnPrimary, onClick: function () { onCheckUpdate(true) } }, '立即更新')
                  : null,
                h('button', { style: styles.btn, onClick: function () { onCheckUpdate(false) } }, '检查更新')
              )
            ),
            h('label', { style: Object.assign({}, styles.row, { cursor: 'pointer', fontSize: '12px', marginTop: '4px' }) },
              h('input', {
                type: 'checkbox',
                checked: pu.autoUpdate !== false,
                onChange: function (e) { onToggleAutoUpdate(e.target.checked) },
              }),
              h('span', null, '开启后台静默预更新（从当前网关下载并校验 SHA-256 后自动落盘，不中断对话，下次重启 DSH 生效）')
            ),
            pu.error
              ? h('div', { style: { fontSize: '12px', color: '#d29922', marginTop: '6px' } }, '最近错误：' + pu.error)
              : null
          )
        })()
      )
    }

    function RemoteBridgeDockBadge(props) {
      var rpc = props.rpc
      var stPair = React.useState(null)
      var st = stPair[0], setSt = stPair[1]

      async function refresh(force) {
        try {
          var res = await callBridgeRpc(rpc, 'status', { force: Boolean(force) })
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
      function pickMinGroup(groups) {
        return groups.reduce(function (a, b) {
          var aRatio = Number(a.remainingPct || 0) / Math.max(100, Number(a.maxRemainingPct || 100))
          var bRatio = Number(b.remainingPct || 0) / Math.max(100, Number(b.maxRemainingPct || 100))
          return bRatio < aRatio ? b : a
        }, groups[0])
      }
      if (pool.antigravity && (pool.antigravity.available || pool.antigravity.loggedIn) && Array.isArray(pool.antigravity.groups) && pool.antigravity.groups.length > 0) {
        var minAgyGroup = pickMinGroup(pool.antigravity.groups)
        var agyMax = Math.max(100, Number(minAgyGroup.maxRemainingPct || 100))
        var agyCd = minAgyGroup.remainingPct < agyMax ? fmtShortCountdown(minAgyGroup.resetAt, minAgyGroup.resetInSec) : ''
        poolParts.push('AGY ' + Math.round(minAgyGroup.remainingPct) + '%' + (agyCd ? '(' + agyCd + ')' : ''))
      }
      if (pool.codex && (pool.codex.available || pool.codex.loggedIn) && Array.isArray(pool.codex.groups) && pool.codex.groups.length > 0) {
        var minGptGroup = pickMinGroup(pool.codex.groups)
        var gptMax = Math.max(100, Number(minGptGroup.maxRemainingPct || 100))
        var gptCd = minGptGroup.remainingPct < gptMax ? fmtShortCountdown(minGptGroup.resetAt, minGptGroup.resetInSec) : ''
        poolParts.push('GPT ' + Math.round(minGptGroup.remainingPct) + '%' + (gptCd ? '(' + gptCd + ')' : ''))
      }
      if (pool.deepseek && (pool.deepseek.available || pool.deepseek.loggedIn) && pool.deepseek.balanceAvailable) {
        poolParts.push('DS ' + Number(pool.deepseek.totalBalance).toFixed(1) + ' 元')
      }
      if (poolParts.length > 0) parts.push('总库 ' + poolParts.join(' · '))
      if (parts.length === 0) parts.push('远程网关已连接')

      return h('span', {
        style: styles.dock,
        title: '个人累计用量与总库剩余额度/重置倒计时（点击刷新，详情见 设置 → 远程模型）',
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
