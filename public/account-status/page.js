import { readSnapshot } from './read.js'

const raw = document.querySelector('#raw')
const check = document.querySelector('#check')
const message = document.querySelector('#message')
const result = document.querySelector('dl')

function resetResult() {
  message.textContent = ''
  result.hidden = true
  for (const field of result.querySelectorAll('dd')) field.textContent = ''
  check.disabled = !raw.value.trim()
}
function clear() {
  raw.value = ''
  resetResult()
}
raw.addEventListener('input', resetResult)
check.addEventListener('click', () => {
  const snapshot = readSnapshot(raw.value)
  clear()
  if (!snapshot) {
    message.textContent = '未识别到账号信息。请检查 JSON 格式，至少保留下方列出的一个有效字段。'
    return
  }
  for (const [key, value] of Object.entries(snapshot)) document.getElementById(key).textContent = value
  result.hidden = false
})
document.querySelector('#clear').addEventListener('click', () => {
  clear()
  raw.focus()
})
window.addEventListener('pagehide', clear)
window.addEventListener('pageshow', clear)
