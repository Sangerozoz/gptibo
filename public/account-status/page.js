import { lookupSubscription } from './read.js'

const raw = document.querySelector('#raw')
const check = document.querySelector('#check')
const message = document.querySelector('#message')
const result = document.querySelector('dl')

const english = document.documentElement.lang === 'en'
if (english) {
  raw.placeholder = 'Paste your Session JSON. All tokens can be removed.'
  check.textContent = 'Check subscription'
  document.querySelector('#clear').textContent = 'Clear'
  const labels = ['Email', 'Username', 'Account created', 'Session expiry', 'Expired?']
  result.querySelectorAll('dt').forEach((item, i) => { item.textContent = labels[i] })
}

const email = document.getElementById('email')
const copy = document.getElementById('copy-email')
let feedbackTimer
function copyLabel(copied) {
  const label = copied ? (english ? 'Copied' : '已复制') : (english ? 'Copy email' : '复制邮箱')
  copy.title = label
  copy.setAttribute('aria-label', label)
  copy.classList.toggle('copied', copied)
}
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
    message.textContent = english ? 'Copy unavailable. Please copy the selected email manually.' : '无法自动复制，请手动复制已选中的邮箱。'
  }
})

const inputPanel = document.querySelector('#input-panel')
const loading = document.querySelector('#loading')
const note = document.querySelector('.note')
const card = document.querySelector('aside')
let pending
function show(state) {
  inputPanel.hidden = note.hidden = state !== 'input'
  loading.hidden = state !== 'loading'
  card.hidden = state !== 'result'
}

function resetResult() {
  clearTimeout(pending)
  show('input')
  clearTimeout(feedbackTimer)
  copy.hidden = true
  copyLabel(false)
  message.textContent = ''
  document.getElementById('plan').textContent = ''
  result.hidden = true
  for (const field of result.querySelectorAll('dd[id], dd span')) field.textContent = ''
  check.disabled = !raw.value.trim()
}
function clear() {
  raw.value = ''
  resetResult()
}
raw.addEventListener('input', resetResult)
check.addEventListener('click', () => {
  if (check.disabled) return
  const { snapshot } = lookupSubscription(raw.value, Date.now(), english)
  clear()
  show('loading')
  pending = setTimeout(() => render(snapshot), 450)
})
function render(snapshot) {
  if (!snapshot) {
    show('input')
    message.textContent = english ? 'Check your JSON and include user details, a plan or session expiry.' : '请检查 JSON 格式，至少保留用户信息、套餐或会话到期时间中的一项。'
    return
  }
  for (const key of ['email', 'plan', 'username', 'created', 'age', 'expiry']) document.getElementById(key).textContent = snapshot[key]
  copy.hidden = !snapshot.email.includes('@')
  const badge = document.getElementById('status')
  const labels = english
    ? { active: 'Not expired', expired: 'Expired', unknown: 'Unknown' }
    : { active: '未到期', expired: '已到期', unknown: '未知' }
  badge.dataset.state = snapshot.status
  badge.textContent = labels[snapshot.status]
  result.hidden = false
  show('result')
}
document.querySelectorAll('#clear, #again').forEach(button => button.addEventListener('click', () => {
  clear()
  raw.focus()
}))
window.addEventListener('pagehide', clear)
window.addEventListener('pageshow', event => { if (event.persisted) clear() })
resetResult()
