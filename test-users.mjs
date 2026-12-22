import assert from 'node:assert/strict'
import {once} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
import WebSocket from 'ws'
import {randomBytes} from 'node:crypto'
const base = process.argv[2] || 'http://127.0.0.1:8798'
assert.ok(['http://127.0.0.1:8798','https://spinor-lite.spinor-46e.workers.dev','https://spinor-lite-api.pages.dev','https://api.spinor4d.com'].includes(base))
const run = 'qa_'+crypto.randomUUID().replaceAll('-','').slice(0,16)
console.log('Test accounts:',run+'a',run+'b')
const tokenMode = {'X-Spinor-Client':'token'}
const bearer = u=>({Authorization:'Bearer '+u.token})
const post = (path,data,status,headers=tokenMode)=>call('/auth/'+path,status,headers,'POST',data)
let checks=0
function check(pass,reason) {assert.ok(pass,reason); checks++}
async function call(path,status,headers={},method='GET',data) {
  const res=await fetch(base+path,{redirect:'error',signal:AbortSignal.timeout(90000),method,
    headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)})
  check(res.status===status,method+' '+path+' got '+res.status+' expected '+status)
  const body=await res.json()
  if (res.headers.has('set-cookie')) {
    const cookie=res.headers.get('set-cookie')
    check(cookie.includes('HttpOnly') && cookie.includes('Secure') && cookie.includes('SameSite=Strict'),'cookie flags')
    body.cookie=cookie.split(';')[0]
  }
  return body
}
const read = u=>call('/state',200,bearer(u))
const write = (u,value,code=200)=>call('/state',code,bearer(u),'PUT',{value})
const fixtures=[]
async function register(suffix) {
  const user=await post('register',{username:run+suffix},201)
  fixtures.push(user)
  return user
}
async function connect(user) {
  const ws=new WebSocket(base.replace(/^http/,'ws')+'/live',{headers:bearer(user),handshakeTimeout:10000})
  ws.changes=0
  ws.on('message',m=>{if(m.toString()==='changed')ws.changes++})
  await once(ws,'open')
  return ws
}
const timer=setTimeout(()=>{console.error('timeout');process.exit(1)},240000)
try {
  const [a,b]=await Promise.all([register('a'),register('b')])
  check(a.password!==b.password && a.token!==b.token && a.password?.length===43,'independent credentials')
  await post('register',{username:a.username.toUpperCase()},409)
  await post('login',{username:a.username,password:b.password},401)
  await post('login',{username:a.username,password:a.password},403,{Origin:'https://example.org'})
  await post('register',{username:'bad name'},400)
  const session=await post('login',{username:a.username.toUpperCase(),password:a.password},200,{Origin:base})
  check(!session.password && !session.token && !!session.cookie,'no credential in cookie login JSON')
  const cookie={Cookie:session.cookie}
  check((await call('/auth/me',200,cookie)).username===a.username,'canonical username')
  await call('/state',401,cookie)
  const stale={...cookie,'X-Spinor-User':b.username}
  await call('/state',401,stale,'PUT',{value:'stale'})
  await post('logout',{},401,stale)
  await call('/state',401,{...cookie,Authorization:'Bearer invalid','X-Spinor-User':a.username})
  check(await read(a)===null && await read(b)===null,'empty new accounts')
  const [wa,wb]=await Promise.all([connect(a),connect(b)])
  const signal=AbortSignal.timeout(12000)
  const changed=once(wa,'message',{signal})
  await write(a,'alpha 隐私')
  check(String((await changed)[0])==='changed','A update')
  check(await read(b)===null,'B cannot read A')
  await call('/state',400,bearer(b),'PUT',{owner:a.username,value:'overwritten'})
  const changedB=once(wb,'message',{signal:AbortSignal.timeout(12000)})
  await write(b,'beta')
  check(String((await changedB)[0])==='changed','B update')
  check((await call('/state?username='+a.username,200,bearer(b))).value==='beta','query cannot change owner')
  check((await read(a)).value==='alpha 隐私','private write')
  await wait(250)
  check(wa.changes===1 && wb.changes===1,'only own notification received')
  // Workerd may delay TCP teardown after the WebSocket close handshake.
  const close=once(wa,'close',{signal:AbortSignal.timeout(36000)})
  await post('logout',{},200,bearer(a))
  await call('/state',401,bearer(a))
  check((await close)[0]===1008,'logout revokes socket')
  wb.close()
  const expected={...cookie,'X-Spinor-User':a.username}
  check((await call('/state',200,expected)).value==='alpha 隐私','separate browser session valid')
  await call('/state',401,stale,'DELETE')
  await call('/state',200,expected,'DELETE')
  check((await call('/state',200,expected))===null,'A cleared')
  check((await read(b)).value==='beta','deletion isolated')
  await post('logout',{},200,expected)
  await call('/auth/me',401,cookie)
  await write(b,'🙂'.repeat(1025))
  await write(b,'🙂'.repeat(1024))
  check((await read(b)).value==='🙂'.repeat(1024),'4096 byte limit')
  const step=131072, max=1048576
  async function roundTrip(value,capacity,encoding) {
    const bytes=Buffer.byteLength(value)
    const meta=await write(b,value)
    const copy=await read(b)
    check(copy?.value===value && meta.updated===copy.updated,'round-trip '+bytes)
    check(meta.storage?.bytes===bytes && meta.storage.capacity===capacity && meta.storage.maxBytes===max,'quota '+bytes)
    check(meta.storage.encoding===encoding && (encoding==='gzip' ? meta.storage.storedBytes<bytes : meta.storage.storedBytes===bytes),'encoding '+bytes)
    check(JSON.stringify(copy.storage)===JSON.stringify(meta.storage),'metadata '+bytes)
    console.log('bytes',bytes,'capacity',capacity,encoding,meta.storage.storedBytes)
  }
  await roundTrip('🙂'.repeat(step/4),step,'gzip')
  await roundTrip('x'.repeat(step+1),2*step,'gzip')
  const chinese='数据'.repeat(Math.floor(max/6))+'abcd'
  await roundTrip(chinese,max,'gzip')
  await write(b,chinese+'!',413)
  check((await read(b)).value===chinese,'oversize leaves committed record unchanged')
  await roundTrip(randomBytes(max*3/4).toString('base64'),max,'gzip')
  await roundTrip('\0'.repeat(max),max,'gzip')
  await roundTrip('\uFEFFhi',step,'identity')
  await roundTrip('',step,'identity')
  await call('/state',200,bearer(b),'DELETE')
  check(await read(b)===null,'deleted state remains empty')
  await post('logout',{},200,bearer(b))
  console.log(checks+' checks passed')
} catch (error) {
  console.error(error.message,error.stack.split('\n').slice(1,4))
  for (const {username,password} of fixtures) {
    try {
      const auth=await post('login',{username,password},200)
      await call('/state',200,bearer(auth),'DELETE')
      await post('logout',{},200,bearer(auth))
      console.log('Cleared temporary note:',username)
    } catch { console.error('Cleanup pending:',username) }
  }
  process.exit(1)
} finally { clearTimeout(timer) }
