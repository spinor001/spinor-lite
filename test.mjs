import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {once} from 'node:events'
import WebSocket from 'ws'
const base='http://127.0.0.1:8798'
const headers={Authorization:'Bearer '+readFileSync('.dev.vars','utf8').trim().split('=')[1]}
const call=(path,init)=>fetch(base+path,init)
for (const path of ['/','/app/','/health']) {
  const res=await call(path,{method:'HEAD'})
  assert.ok(res.status===200 && res.body===null,'HEAD '+path)
}
assert.equal((await (await call('/')).json()).health,'/health')
assert.equal((await (await call('/health')).json()).db,true)
assert.equal((await call('/state',{headers:{Authorization:'Bearer incorrect'}})).status,401)
assert.equal((await call('/live',{headers})).status,426)
assert.equal((await call('/state',{method:'PUT'})).status,401)
assert.equal((await call('/live')).status,401)
assert.equal((await call('/state',{method:'PUT',headers,body:'bad'})).status,400)
assert.equal((await call('/state',{method:'PUT',headers,body:'x'.repeat(4097)})).status,413)
const ws=new WebSocket('ws://127.0.0.1:8798/live',{headers})
const timer=setTimeout(()=>process.exit(1),6000)
await once(ws,'open')
ws.send('ping')
assert.equal(String((await once(ws,'message'))[0]),'pong')
const change=once(ws,'message')
const value=crypto.randomUUID()
assert.equal((await call('/state',{headers,method:'PUT',body:JSON.stringify({value})})).status,200)
assert.equal(String((await change)[0]),'changed')
assert.equal((await (await call('/state',{headers})).json()).value,value)
ws.close()
clearTimeout(timer)
console.log('15 checks passed')
