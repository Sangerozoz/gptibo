// Local preview only. Run alongside wrangler dev to expire fixtures even with no browser open.
import { setTimeout as sleep } from 'node:timers/promises'
const port = Number(process.argv[2] ?? 8791)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid localhost port')
const origin = 'http://127.0.0.1:' + port
let failures = 0
while (true) {
  try {
    const response = await fetch(origin + '/api/orders/demo-sweep', {
      method:'POST', headers:{Origin:origin,'Content-Type':'application/json'},body:'{}',
      redirect:'error', signal:AbortSignal.timeout(3000)
    })
    if (!response.ok || !(await response.json()).ok) throw new Error('Sweep not enabled')
    if (failures) console.log('Local expiry clock recovered')
    failures = 0
  } catch { if (++failures === 1) console.warn('Local expiry clock unavailable, retrying') }
  await sleep(failures ? 10000 : 3000)
}
