import { build } from 'vite'
import { copyFile, writeFile, mkdir, readFile, readdir } from 'node:fs/promises'
import { dirname } from 'node:path'
const out = '.wrangler/showcase'
await build({ configFile: 'vite.config.ts', root:'showcase', mode:'showcase',
  plugins:[{name:'read-only-catalog',enforce:'pre',resolveId(id){
    if (id === '@/lib/use-store' || id.endsWith('/src/lib/use-store')) return process.cwd()+'/showcase/store.ts'
  }}], publicDir:false,
  envDir:false, build:{outDir:'../'+out,emptyOutDir:true,sourcemap:false} })
for (const file of ['favicon.svg','robots.txt','_headers','brands/codex.svg','brands/openai.svg','brands/duolingo-duo-home.json','brands/duolingo-duo-home.svg','brands/claude.svg','brands/grok.svg',
  ...['lightning','pink-cap','rainbow','purple-cap','red-cap'].map(x=>'hero-heads/'+x+'.png')]) {
  await mkdir(dirname(out+'/'+file),{recursive:true})
  await copyFile('public/'+file,out+'/'+file)
}
const catalogOrigin = 'https://opensun-catalog.sangerxo.workers.dev'
const headers = (await readFile('public/_headers','utf8'))
  .replace(/connect-src [^;]+;/, `connect-src 'self' ${catalogOrigin};`)
  .replace("img-src 'self'", `img-src 'self' ${catalogOrigin}`)
await writeFile(out+'/_headers',headers)
for (const file of await readdir(out+'/assets')) {
  if (!file.endsWith('.js')) continue
  const text=await readFile(out+'/assets/'+file,'utf8')
  const blocked = text.match(/模拟|测试|虚构|演示数据|\/api\/|\/admin|127\.0\.0\.1|auth\/session|\.dev\.vars|Bearer /)
  if (blocked) throw Error('Unexpected public bundle marker: '+blocked[0])
}
await copyFile(out+'/index.html',out+'/orders.html')
for (const id of ['chatgpt','codex-sms','gmail','gemini','duolingo','x-premium']) {
  await mkdir(out+'/product',{recursive:true})
  await copyFile(out+'/index.html',out+'/product/'+id+'.html')
}
