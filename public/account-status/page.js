import { lookupSubscription } from './read.js'
import { extractAccessToken, buildReport, buildDemoReport } from './report.js'

const raw = document.querySelector('#raw')
const check = document.querySelector('#check')
const inputError = document.querySelector('#input-error')
const message = document.querySelector('#message')
const email = document.getElementById('email')
const copy = document.getElementById('copy-email')
const verdictBox = document.getElementById('verdict-box')
const verdict = document.getElementById('verdict')
const verdictNote = document.getElementById('verdict-note')
const mainRows = document.getElementById('main-rows')
const previousBox = document.getElementById('previous')
const previousTitle = document.getElementById('previous-title')
const previousRows = document.getElementById('previous-rows')
const extraRows = document.getElementById('extra-rows')
const footnote = document.getElementById('footnote')

const english = document.documentElement.lang === 'en'
const copyText = english
  ? {
      checking: 'Checking…',
      check: 'Check subscription',
      missingFormat: 'Check the JSON format: paste the complete content from chatgpt.com/api/auth/session.',
      missingToken: 'The Session JSON must include accessToken to read subscription details.',
      expired: 'This Session has expired. Log in to ChatGPT again and copy a fresh Session page.',
      network: 'Network unavailable. Please try again.',
      failed: 'Could not read the subscription right now. Please try again shortly.',
      copyUnavailable: 'Copy unavailable. Please copy the selected email manually.',
    }
  : {
      checking: '查询中…',
      check: '查询订阅',
      missingFormat: '请检查 JSON 格式，粘贴 chatgpt.com/api/auth/session 页面的完整内容。',
      missingToken: 'Session 中缺少 accessToken，无法查询订阅详情，请粘贴完整内容。',
      expired: '这份 Session 已过期，请重新登录 ChatGPT 后复制新的 Session。',
      network: '网络异常，请稍后重试。',
      failed: '暂时没查到订阅信息，请稍后重试。',
      copyUnavailable: '无法自动复制，请手动复制已选中的邮箱。',
    }

if (english) {
  raw.placeholder = 'Paste your full Session JSON (accessToken is used only for this lookup).'
  check.textContent = copyText.check
  document.querySelector('#clear').textContent = 'Clear'
}

function copyLabel(copied) {
  const label = copied ? (english ? 'Copied' : '已复制') : (english ? 'Copy email' : '复制邮箱')
  copy.title = label
  copy.setAttribute('aria-label', label)
  copy.classList.toggle('copied', copied)
}
let feedbackTimer
copy.addEventListener('click', async () => {
  const address = email.textContent
  if (copy.hidden || !address) return
  try {
    await navigator.clipboard.writeText(address)
    if (email.textContent !== address) return
    clearTimeout(feedbackTimer)
    message.textContent = ''
    copyLabel(true)
    feedbackTimer = setTimeout(() => copyLabel(false), 1600)
  } catch {
    if (email.textContent !== address) return
    window.getSelection()?.selectAllChildren(email)
    message.textContent = copyText.copyUnavailable
  }
})

const inputPanel = document.querySelector('#input-panel')
const note = document.querySelector('.note')
const loading = document.querySelector('#loading')
const result = document.querySelector('aside')
function showPanel(state) {
  inputPanel.hidden = note.hidden = state !== 'input'
  loading.hidden = state !== 'loading'
  result.hidden = state !== 'result'
}

let requestId = 0
let busy = false

function setInputError(text, invalid = true) {
  inputError.textContent = text
  if (text && invalid) raw.setAttribute('aria-invalid', 'true')
  else raw.removeAttribute('aria-invalid')
}

function clearResults() {
  clearTimeout(feedbackTimer)
  verdictBox.hidden = true
  delete verdictBox.dataset.answer
  verdict.textContent = ''
  verdictNote.textContent = ''
  verdictNote.hidden = true
  email.textContent = ''
  copy.hidden = true
  copyLabel(false)
  setInputError('', false)
  message.textContent = ''
  mainRows.replaceChildren()
  mainRows.hidden = true
  previousBox.hidden = true
  previousTitle.textContent = ''
  previousRows.replaceChildren()
  extraRows.replaceChildren()
  extraRows.hidden = true
  footnote.textContent = ''
  footnote.hidden = true
}

function refreshButton() {
  showPanel(busy ? 'loading' : 'input')
  check.disabled = busy || !raw.value.trim()
  check.textContent = busy ? copyText.checking : copyText.check
}

function reset() {
  requestId++
  busy = false
  clearResults()
  refreshButton()
}

function appendRows(dl, rows) {
  for (const row of rows) {
    const wrap = document.createElement('div')
    const dt = document.createElement('dt')
    dt.textContent = row.label
    const dd = document.createElement('dd')
    const value = document.createElement('span')
    value.textContent = row.value
    dd.append(value)
    if (row.hint) {
      const hint = document.createElement('span')
      hint.className = 'hint'
      hint.textContent = row.hint
      dd.append(hint)
    }
    wrap.append(dt, dd)
    dl.append(wrap)
  }
}

function display(report) {
  raw.value = ''
  showPanel('result')
  clearResults()
  verdictBox.hidden = false
  verdictBox.dataset.answer = report.answer
  verdict.textContent = report.verdict
  verdictNote.textContent = report.verdictNote
  verdictNote.hidden = !report.verdictNote
  email.textContent = report.email
  copy.hidden = !report.email.includes('@')
  if (report.rows.length) {
    appendRows(mainRows, report.rows)
    mainRows.hidden = false
  }
  if (report.previous && report.previous.length) {
    previousTitle.textContent = report.previousTitle
    appendRows(previousRows, report.previous)
    previousBox.hidden = false
  }
  if (report.way) {
    appendRows(extraRows, [report.way])
    extraRows.hidden = false
  }
  footnote.textContent = [report.checked, report.footnote].filter(Boolean).join(' · ')
  footnote.hidden = false
}

async function runCheck() {
  if (busy) return
  const text = raw.value
  const { demo, snapshot } = lookupSubscription(text, Date.now(), english)
  if (!snapshot) {
    clearResults()
    setInputError(copyText.missingFormat, true)
    return
  }
  if (demo) {
    const id = ++requestId
    busy = true
    clearResults()
    refreshButton()
    await new Promise(resolve => setTimeout(resolve, 450))
    if (id !== requestId) return
    busy = false
    display(buildDemoReport(snapshot, Date.now(), english))
    return
  }
  const token = extractAccessToken(text)
  if (!token) {
    clearResults()
    setInputError(copyText.missingToken, true)
    return
  }
  const id = ++requestId
  busy = true
  clearResults()
  refreshButton()
  let response
  let payload = null
  try {
    response = await fetch('/api/account-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: token }),
    })
    payload = await response.json().catch(() => null)
  } catch {
    response = null
  }
  if (id !== requestId) return
  busy = false
  refreshButton()
  if (!response) {
    setInputError(copyText.network, false)
    return
  }
  if (!response.ok || !payload?.ok) {
    const code = typeof payload?.code === 'string' ? payload.code : ''
    if (code === 'session_expired') setInputError(copyText.expired, true)
    else if (code === 'missing_token') setInputError(copyText.missingToken, true)
    else if (code === 'upstream_blocked' || code === 'upstream_unavailable' || code === 'upstream_busy') setInputError(copyText.failed, false)
    else setInputError(typeof payload?.error === 'string' && payload.error ? payload.error : copyText.failed, response.status === 400 || response.status === 401)
    return
  }
  const report = buildReport(payload, Date.now(), english)
  if (!report) {
    setInputError(copyText.failed, false)
    return
  }
  display(report)
}

raw.addEventListener('input', reset)
check.addEventListener('click', () => { void runCheck() })
document.querySelectorAll('#clear, #again').forEach(button => button.addEventListener('click', () => {
  raw.value = ''
  reset()
  raw.focus()
}))
window.addEventListener('pagehide', () => { raw.value = ''; reset() })
window.addEventListener('pageshow', event => { if (event.persisted) { raw.value = ''; reset() } })
reset()
