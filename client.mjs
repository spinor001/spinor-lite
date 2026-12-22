import {readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import WebSocket from 'ws'

// Only send the administrator token to this deployment. Never follow redirects.
const host = 'spinor-lite.spinor-46e.workers.dev'
const command = process.argv[2]
if (!['get','set','watch'].includes(command)) {
  console.error('node client.mjs get | set（从标准输入读取文本） | watch')
  process.exit(1)
}
const file = join(homedir(),'.config','spinor-lite','production.json')
let token
try { token = JSON.parse(readFileSync(file, 'utf8')).ADMIN_TOKEN } catch {}
if (!token || typeof token !== 'string') {
  console.error('找不到管理令牌，请检查 '+file)
  process.exit(1)
}
const headers = {Authorization:'Bearer '+token}
async function state(body) {
  const r = await fetch('https://'+host+'/state',{
    method:body === undefined ? 'GET' : 'PUT',
    headers:{...headers,'Content-Type':'application/json'},body,
    signal:AbortSignal.timeout(10000),redirect:'error'
  })
  if (!r.ok) throw new Error('HTTP '+r.status)
  console.log(JSON.stringify(await r.json()))
}

async function watch() {
  let delay=1000
  for (;;) {
    const ws = new WebSocket('wss://'+host+'/live',{headers,handshakeTimeout:10000})
    let unauthorized=false
    let updates=Promise.resolve()
    const refresh=()=>{
      updates=updates.then(()=>state()).catch(()=>ws.terminate())
    }
    ws.on('open',()=>{delay=1000; refresh()})
    ws.on('message',data=>{if(String(data)==='changed') refresh()})
    ws.on('unexpected-response',(_,res)=>{
      unauthorized=[401,403].includes(res.statusCode)
      res.resume()
      ws.terminate()
    })
    ws.on('error',()=>ws.terminate())
    await new Promise(resolve=>ws.once('close',resolve))
    await updates
    if (unauthorized) throw new Error('WebSocket 认证失败')
    console.error('连接中断，'+delay/1000+' 秒后重连')
    await wait(delay)
    delay=Math.min(delay*2,30000)
  }
}

try {
  if (command==='watch') await watch()
  else if (command==='get') await state()
  else {
    if (process.stdin.isTTY) throw new Error('请用管道输入文本，如 printf %s hello | node client.mjs set')
    const body=JSON.stringify({value:readFileSync(0,'utf8')})
    if (Buffer.byteLength(body)>4096) throw new Error('JSON 请求体超过 4096 字节')
    await state(body)
  }
} catch(e) {
  console.error(e.message)
  process.exitCode=1
}
