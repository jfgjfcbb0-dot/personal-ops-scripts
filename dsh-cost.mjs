#!/usr/bin/env node
/**
 * dsh-cost — 从 DSH 会话日志里按天汇总 token 用量并折算成钱。
 * 不依赖任何 DSH 插件，纯离线读取 ~/.dsh/sessions 下的会话记录。
 *
 * 用法:
 *   dsh-cost                今日 + 最近 7 天
 *   dsh-cost --days 30      最近 30 天
 *   dsh-cost --today        只看今日
 *   dsh-cost --json         机器可读输出
 *   dsh-cost --models       列出当前价格表
 *
 * 价格配置: ~/.dsh/cost-config.json（首次运行自动生成，自己改单价即可）
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import zlib from 'node:zlib'

const HOME = os.homedir()
const DSH = path.join(HOME, '.dsh')
const SESSIONS = path.join(DSH, 'sessions')
const CONFIG_PATH = path.join(DSH, 'cost-config.json')
const HISTORY_PATH = path.join(DSH, 'cost-history.jsonl')

const DEFAULT_CONFIG = {
  currency: 'CNY',
  symbol: '¥',
  exchangeRate: 7.2,
  decimals: 4,
  // 单价单位: 美元 / 每百万 token
  prices: {
    default: { input: 0.22, cacheRead: 0.007, cacheWrite: 0.22, output: 0.66 },
    models: {
      'deepseek-v4.1-flash': { input: 0.22, cacheRead: 0.007, cacheWrite: 0.22, output: 0.66 },
    },
  },
  // 闲时折扣(可选): 例如 0.5 表示该时段 input/output 单价打五折；null 表示不打折
  offPeak: null,
}

function loadConfig () {
  if (!fs.existsSync(CONFIG_PATH)) {
    fs.mkdirSync(DSH, { recursive: true })
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n')
    console.error(`[dsh-cost] 已生成默认价格配置: ${CONFIG_PATH}（单价请自行核对后修改）`)
    return DEFAULT_CONFIG
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
  return { ...DEFAULT_CONFIG, ...cfg, prices: { ...DEFAULT_CONFIG.prices, ...(cfg.prices || {}) } }
}

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
/** 读一个会话文件，返回 JSON 记录数组（兼容多帧 zstd 与未压缩 jsonl） */
function readSessionFile (file) {
  const buf = fs.readFileSync(file)
  if (!file.endsWith('.zstd') && !file.endsWith('.zst')) {
    return buf.toString('utf8').split('\n').filter(Boolean).map(safeParse).filter(Boolean)
  }
  const starts = []
  let i = 0
  while ((i = buf.indexOf(ZSTD_MAGIC, i)) !== -1) { starts.push(i); i += 4 }
  if (starts.length <= 1) {
    try {
      return zlib.zstdDecompressSync(buf).toString('utf8').split('\n').filter(Boolean).map(safeParse).filter(Boolean)
    } catch { return [] }
  }
  let text = ''
  for (let k = 0; k < starts.length; k++) {
    const s = starts[k]
    const e = k + 1 < starts.length ? starts[k + 1] : buf.length
    try { text += zlib.zstdDecompressSync(buf.subarray(s, e)).toString('utf8') } catch { /* 忽略写入中的残帧 */ }
  }
  return text.split('\n').filter(Boolean).map(safeParse).filter(Boolean)
}

function safeParse (line) {
  try { return JSON.parse(line) } catch { return null }
}

/** 列出所有会话文件 */
function listSessionFiles () {
  if (!fs.existsSync(SESSIONS)) return []
  const out = []
  for (const proj of fs.readdirSync(SESSIONS)) {
    const projDir = path.join(SESSIONS, proj)
    if (!fs.statSync(projDir).isDirectory()) continue
    for (const sess of fs.readdirSync(projDir)) {
      const sessDir = path.join(projDir, sess)
      let st
      try { st = fs.statSync(sessDir) } catch { continue }
      if (!st.isDirectory()) continue
      for (const f of fs.readdirSync(sessDir)) {
        if (/^session\.v\d+\.jsonl(\.zstd?|\.zst)?$/.test(f)) out.push({ proj, sess, file: path.join(sessDir, f) })
      }
    }
  }
  return out
}

/** 本地日期 YYYY-MM-DD */
function localDay (ms) {
  const d = new Date(ms)
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 从一条 usage 对象标准化 */
function normUsage (u) {
  if (!u) return null
  const input = Number(u.inputTokens || 0)
  const output = Number(u.outputTokens || 0)
  const cacheRead = Number(u.cacheReadTokens || 0)
  const cacheWrite = Number(u.cacheWriteTokens || 0)
  if (!input && !output && !cacheRead && !cacheWrite) return null
  return { input, output, cacheRead, cacheWrite }
}

function priceFor (cfg, modelKey) {
  const models = cfg.prices.models || {}
  const bare = modelKey.includes(':') ? modelKey.split(':').slice(1).join(':') : modelKey
  return models[modelKey] || models[bare] || cfg.prices.default
}

function costOf (cfg, modelKey, u) {
  const p = priceFor(cfg, modelKey)
  const usd =
    (u.input / 1e6) * (p.input || 0) +
    (u.cacheRead / 1e6) * (p.cacheRead || 0) +
    (u.cacheWrite / 1e6) * (p.cacheWrite || 0) +
    (u.output / 1e6) * (p.output || 0)
  return usd
}

function collect () {
  const cfg = loadConfig()
  const rows = []
  for (const { proj, sess, file } of listSessionFiles()) {
    let records
    try { records = readSessionFile(file) } catch { continue }
    // 会话内模型（可能中途切换，取最近一次选择）
    let model = 'unknown'
    const modelAt = []
    for (const r of records) {
      if (r.type === 'model/selection' && r.data) modelAt.push({ time: r.time || 0, model: `${r.data.provider || ''}:${r.data.model || ''}`.replace(/^:/, '') })
    }
    const modelFor = t => {
      let m = model
      for (const e of modelAt) if (e.time <= t) m = e.model
      return m
    }
    for (const r of records) {
      const t = r.time || 0
      if (!t) continue
      if (r.type === 'assistant/message') {
        const u = normUsage(r.data?.usage || r.data?.message?.usage)
        if (!u) continue
        const m = r.data?.message?.model ? `${r.data.message.provider ? r.data.message.provider + ':' : ''}${r.data.message.model}` : modelFor(t)
        rows.push({ time: t, day: localDay(t), session: sess, proj, kind: 'chat', model: m, ...u })
      } else if (r.type === 'compaction/summary') {
        const u = normUsage(r.data?.usage)
        if (!u) continue
        rows.push({ time: t, day: localDay(t), session: sess, proj, kind: '压缩摘要', model: modelFor(t), ...u })
      }
    }
  }
  for (const r of rows) r.costUsd = costOf(cfg, r.model, r)
  rows.sort((a, b) => a.time - b.time)
  return { cfg, rows }
}

function agg (rows, cfg) {
  const m = new Map()
  for (const r of rows) {
    const k = r.day
    const cur = m.get(k) || { day: k, calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, models: new Set() }
    cur.calls++
    cur.input += r.input
    cur.output += r.output
    cur.cacheRead += r.cacheRead
    cur.cacheWrite += r.cacheWrite
    cur.usd += r.costUsd
    cur.models.add(r.model)
    m.set(k, cur)
  }
  return [...m.values()].sort((a, b) => (a.day < b.day ? 1 : -1))
}

const fmtMoney = (cfg, usd) => cfg.symbol + (usd * cfg.exchangeRate).toFixed(cfg.decimals)
const k = n => n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n)

function printTable (cfg, days) {
  const head = ['日期', '调用', '输入', '缓存读', '输出', '费用']
  const body = days.map(d => [d.day, String(d.calls), k(d.input), k(d.cacheRead), k(d.output), fmtMoney(cfg, d.usd)])
  const widths = head.map((h, i) => Math.max(strw(h), ...body.map(r => strw(r[i]))))
  const line = r => r.map((c, i) => c + ' '.repeat(Math.max(0, (widths[i] || 0) - strw(c)))).join('  ')
  console.log(line(head))
  console.log(widths.map(w => '─'.repeat(w)).join('  '))
  for (const r of body) console.log(line(r))
  const tot = days.reduce((a, d) => ({
    calls: a.calls + d.calls, input: a.input + d.input, output: a.output + d.output,
    cacheRead: a.cacheRead + d.cacheRead, usd: a.usd + d.usd
  }), { calls: 0, input: 0, output: 0, cacheRead: 0, usd: 0 })
  console.log(widths.map(w => '─'.repeat(w)).join('  '))
  console.log(line(['合计', String(tot.calls), k(tot.input), k(tot.cacheRead), k(tot.output), fmtMoney(cfg, tot.usd)]))
}

function strw (s) {
  let w = 0
  for (const ch of s) w += /[\u4e00-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1
  return w
}

// ---- 历史存档 ----
function readHistory () {
  const m = new Map()
  if (!fs.existsSync(HISTORY_PATH)) return m
  for (const line of fs.readFileSync(HISTORY_PATH, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try { const o = JSON.parse(line); if (o.day) m.set(o.day, o) } catch { /* 跳过坏行 */ }
  }
  return m
}

function writeHistory (m) {
  const days = [...m.values()].sort((a, b) => (a.day < b.day ? -1 : 1))
  const tmp = `${HISTORY_PATH}.tmp`
  fs.writeFileSync(tmp, days.map(o => JSON.stringify(o)).join('\n') + '\n')
  fs.renameSync(tmp, HISTORY_PATH)
}

/** 把日志里能看到的每一天按模型汇总后写入历史（同一天覆盖更新，旧数据不丢） */
function snapshot (rows) {
  const hist = readHistory()
  const byDay = new Map()
  for (const r of rows) {
    const d = byDay.get(r.day) || { day: r.day, models: {}, updatedAt: 0 }
    const mm = d.models[r.model] || { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    mm.calls++; mm.input += r.input; mm.output += r.output; mm.cacheRead += r.cacheRead; mm.cacheWrite += r.cacheWrite
    d.models[r.model] = mm
    byDay.set(r.day, d)
  }
  for (const [day, d] of byDay) { d.updatedAt = Date.now(); hist.set(day, d) }
  writeHistory(hist)
  return { days: byDay.size, total: hist.size, file: HISTORY_PATH }
}

/** 历史存档按「当前」单价重算，方便事后修正价格 */
function historyRows (cfg) {
  return [...readHistory().values()].map(d => {
    let calls = 0; let input = 0; let output = 0; let cacheRead = 0; let cacheWrite = 0; let usd = 0
    for (const [model, u] of Object.entries(d.models || {})) {
      calls += u.calls; input += u.input; output += u.output; cacheRead += u.cacheRead; cacheWrite += u.cacheWrite
      usd += costOf(cfg, model, u)
    }
    return { day: d.day, calls, input, output, cacheRead, cacheWrite, usd, models: new Set(Object.keys(d.models || {})) }
  }).sort((a, b) => (a.day < b.day ? 1 : -1))
}

// ---- main ----
const argv = process.argv.slice(2)
const has = f => argv.includes(f)
const val = (f, d) => { const i = argv.indexOf(f); return i >= 0 && argv[i + 1] ? argv[i + 1] : d }
const quiet = has('--quiet')

const { cfg, rows } = collect()

if (has('--models')) {
  console.log('价格表（美元 / 每百万 token）来自 ' + CONFIG_PATH + '：')
  for (const [name, p] of Object.entries(cfg.prices.models || {})) console.log(' ', name, JSON.stringify(p))
  console.log('  [default]', JSON.stringify(cfg.prices.default))
  console.log(`汇率 1 USD = ${cfg.exchangeRate} ${cfg.currency}`)
  const seen = [...new Set(rows.map(r => r.model))]
  console.log('日志里出现过的模型：', seen.join(', ') || '(无)')
  process.exit(0)
}

const today = localDay(Date.now())

// --snapshot：只存底，不打表（给定时任务用）
if (has('--snapshot')) {
  const s = snapshot(rows)
  if (!quiet) console.log(`[dsh-cost] 已存底 ${s.days} 天（历史共 ${s.total} 天）→ ${s.file}`)
  process.exit(0)
}

// --history：看持久化历史（按当前单价重算）
if (has('--history')) {
  const h = historyRows(cfg)
  const n = Number(val('--days', h.length || 1))
  const picked = h.slice(0, n)
  if (!picked.length) { console.log('历史存档还是空的，先跑一次 `dsh-cost` 或 `dsh-cost --snapshot`。'); process.exit(0) }
  console.log('')
  console.log(`  历史存档（${HISTORY_PATH}）`)
  console.log(`  累计 ${fmtMoney(cfg, h.reduce((a, d) => a + d.usd, 0))}   共 ${h.length} 天 · ${h.reduce((a, d) => a + d.calls, 0)} 次调用`)
  console.log('')
  printTable(cfg, picked)
  console.log('')
  process.exit(0)
}

// 默认每次运行都顺手存底，日志清理后历史还在
if (!has('--no-snapshot')) {
  try { snapshot(rows) } catch (e) { console.error('[dsh-cost] 存底失败:', e.message) }
}

if (has('--json')) {
  const byDay = agg(rows, cfg)
  console.log(JSON.stringify({
    today: byDay.find(d => d.day === today) || null,
    days: byDay.map(d => ({ ...d, models: [...d.models] })),
    total: { usd: rows.reduce((a, r) => a + r.costUsd, 0) }
  }, null, 2))
  process.exit(0)
}

const nDays = Number(val('--days', 7))
const byDay = agg(rows, cfg)
const picked = has('--today') || has('--days')
  ? byDay.slice(0, has('--today') ? 1 : nDays)
  : byDay.slice(0, Math.max(7, 1))

const t = byDay.find(d => d.day === today)
if (quiet) process.exit(0)
console.log('')
console.log(`  今日（${today}）  ${t ? fmtMoney(cfg, t.usd) : fmtMoney(cfg, 0)}` +
  (t ? `   ${t.calls} 次调用 · 输入 ${k(t.input)} · 缓存读 ${k(t.cacheRead)} · 输出 ${k(t.output)}` : '   暂无记录'))
console.log(`  历史合计        ${fmtMoney(cfg, rows.reduce((a, r) => a + r.costUsd, 0))}   ${rows.length} 次调用 · ${byDay.length} 天`)
console.log('')
printTable(cfg, picked)
console.log('')
console.log(`  单价配置: ${CONFIG_PATH}   改完直接重跑即可`)
