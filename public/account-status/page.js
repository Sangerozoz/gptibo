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

function resetResult() {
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
  const { snapshot } = lookupSubscription(raw.value, Date.now(), english)
  clear()
  if (!snapshot) {
    message.textContent = english ? 'Check your JSON and include user details, a plan or session expiry.' : '请检查 JSON 格式，至少保留用户信息、套餐或会话到期时间中的一项。'
    return
  }
  for (const key of ['email', 'plan', 'username', 'created', 'age', 'expiry']) document.getElementById(key).textContent = snapshot[key]
  const badge = document.getElementById('status')
  const labels = english
    ? { active: 'Not expired', expired: 'Expired', unknown: 'Unknown' }
    : { active: '未到期', expired: '已到期', unknown: '未知' }
  badge.dataset.state = snapshot.status
  badge.textContent = labels[snapshot.status]
  result.hidden = false
})
document.querySelector('#clear').addEventListener('click', () => {
  clear()
  raw.focus()
})
window.addEventListener('pagehide', clear)
window.addEventListener('pageshow', event => { if (event.persisted) clear() })
resetResult()
