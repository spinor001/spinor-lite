// Node 24. By default this exercises only the local Worker. The production
// origin must be supplied explicitly. No test credential is logged or persisted.
import {randomBytes} from 'node:crypto'

const base = process.argv[2] ?? 'http://127.0.0.1:8798'
if (process.argv.length > 3 || !['http://127.0.0.1:8798', 'https://api.spinor4d.com'].includes(base))
  throw new Error('Expected the local test origin or the explicit production origin')

const fetchHTTP = globalThis.fetch.bind(globalThis)
const fixtures = []
const prefix = 'qa_sec_' + randomBytes(8).toString('hex')
const sharePassword = randomBytes(16).toString('hex')
const personalKey = []
let checks = 0
let stage = 'load browser crypto module'
class CheckFailed extends Error {}
function check(condition, label) {
  if (!condition) throw new CheckFailed(label)
  checks++
}
function report(error) {
  console.error('Failed during', stage, error instanceof CheckFailed ? error.message : 'unexpected error')
  process.exitCode = 1
}
function noSecrets(text) {
  for (const value of [sharePassword, ...personalKey])
    if (text.includes(value)) throw new CheckFailed('Plaintext password or recovery key exposed')
}
async function rejects(fn,label) {
  try { await fn() }
  catch (error) {
    if (error instanceof CheckFailed) throw error
    checks++
    return
  }
  throw new CheckFailed(label)
}

// Use the actual browser crypto code. Share retrieval gets no owner cookies or
// authorization header. Observe HTTP status so network failures cannot pass as
// successful revocation. Never include response bodies or URLs in the log.
globalThis.location = new URL(base)
let shareStatus
globalThis.fetch = async (input,options={})=>{
  const url = new URL(input,base)
  check(url.origin===base && url.pathname==='/public/share' && !url.search && !url.hash,'Share fetch target')
  check(!new Headers(options.headers).has('authorization'),'Owner auth sent during public retrieval')
  noSecrets(String(options.body))
  const res = await fetchHTTP(url,{...options,redirect:'error',signal:AbortSignal.timeout(90000)})
  shareStatus = res.status
  return res
}

async function request(user,method,path,expected,data,extra={}) {
  const headers = {...extra}
  if (user) {
    if (method!=='GET' && ++user.writes>26) throw new CheckFailed('Write budget exceeded')
    headers.Authorization = 'Bearer '+user.token
  }
  let body = data
  if (data!==undefined && !(data instanceof Blob)) {
    headers['Content-Type']='application/json'
    body=JSON.stringify(data)
    noSecrets(body)
  }
  const response=await fetchHTTP(base+path,{
    method,body,headers,signal:AbortSignal.timeout(90000),redirect:'error'
  })
  check(response.status===expected,method+' returned '+response.status+', expected '+expected)
  return response
}
async function json(...args) {
  const response=await request(...args)
  const text=await response.text()
  noSecrets(text)
  return JSON.parse(text)
}
const list = user=>json(user,'GET','/files',200)
const filePath = id=>'/files/'+encodeURIComponent(id)
const trashPath = id=>'/trash/'+encodeURIComponent(id)
const sharePath = id=>filePath(id)+'/share'
const trash = (user,id)=>json(user,'DELETE',filePath(id),200)
const restore = (user,id,body={},status=200)=>json(user,'POST',trashPath(id)+'/restore',status,body)
const purge = (user,id,status=200)=>json(user,'DELETE',trashPath(id),status)

async function register(suffix) {
  const username = prefix+suffix
  const data=await json(null,'POST','/auth/register',201,{username},{'X-Spinor-Client':'token'})
  check(data.username===username && !!data.token,'Fixture registration')
  const user={username,token:data.token,writes:1}
  fixtures.push(user)
  const initial=await list(user)
  check(initial.items.length===0 && initial.trash.length===0 && initial.vault===null,'Expected empty fixture')
  return user
}

async function upload(user,name,raw,key,status=201) {
  const original=new Blob([raw])
  const {blob,seal}=await Vault.encrypt(original,key)
  const vault=await Vault.fingerprint(key)
  const result=await json(user,'POST','/files',status,blob,{
    'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(name),
    'X-File-Seal':seal,'X-Vault-ID':vault,'X-Original-Size':String(original.size)
  })
  if (status!==201) return result
  const item=result.items.find(i=>i.name===name)
  check(item && item.seal===seal && item.bytes===original.size && result.vault===vault,'Encrypted metadata')
  const bytes=await blob.arrayBuffer()
  check(!Buffer.from(bytes).includes(raw.subarray(0,64)),'File marker present in upload')
  return {item,bytes}
}
async function downloaded(user,id) {
  return (await request(user,'GET',filePath(id),200)).arrayBuffer()
}
async function publish(user,item,key,password) {
  const pkg=await Vault.share(item.seal,key,password)
  const {locator,expires}=await json(user,'POST',sharePath(item.id),201,{...pkg.body,seconds:3600})
  check(typeof locator==='string' && locator.length>0 && expires>Date.now(),'Share expiry')
  const url=new URL(pkg.link(locator))
  check(url.origin===base && !url.search && url.hash.length>1,'Same-origin fragment link')
  noSecrets(url.href)
  const info=(await list(user)).items.find(i=>i.id===item.id).share
  check(info && Object.keys(info).sort().join(',')==='expires,protected','Share metadata exposes private fields')
  check(info.expires===expires && info.protected===Boolean(password),'Share protection metadata')
  return url.hash.slice(1)
}
async function receive(fragment,password,name,raw) {
  shareStatus=undefined
  const result=await Vault.receive(fragment,password)
  check(shareStatus===200 && result.name===name && Buffer.from(result.buffer).equals(raw),'Shared file mismatch')
}
async function denied(fragment,password,label) {
  shareStatus=undefined
  await rejects(()=>Vault.receive(fragment,password),label)
  check([401,403,404,410].includes(shareStatus),'Expected server denial for '+label)
}

async function exercise(a,b) {
  stage='encrypted upload and recovery'
  const key=Vault.createKey(),otherKey=Vault.createKey()
  personalKey.push(key,otherKey,key.slice(4),otherKey.slice(4))
  const name='加密数据 100%.bin'
  const raw=randomBytes(131073)
  const {item,bytes}=await upload(a,name,raw,key)
  const id=item.id
  const wire=await downloaded(a,id)
  check(Buffer.from(wire).equals(Buffer.from(bytes)),'Server must return unchanged ciphertext')
  check(Buffer.from(await Vault.decrypt(wire,item.seal,key)).equals(raw),'Owner round trip')
  await rejects(()=>Vault.decrypt(wire,item.seal,otherKey),'Wrong recovery key accepted')
  const damaged=wire.slice(0)
  new Uint8Array(damaged)[damaged.byteLength-1]^=1
  await rejects(()=>Vault.decrypt(damaged,item.seal,key),'Modified ciphertext accepted')
  await json(a,'POST','/files',409,new Blob([raw]),{
    'Content-Type':'application/octet-stream','X-File-Name':'unsealed.bin'
  })
  await upload(a,'wrong-key.bin',randomBytes(256),otherKey,409)
  await json(b,'GET',filePath(id),404)
  check(!(await list(b)).items.length,'Cross-account listing')

  stage='protected sharing and revocation'
  const pkg=await Vault.share(item.seal,key,sharePassword)
  for (const seconds of [59,2592001])
    await json(a,'POST',sharePath(id),400,{...pkg.body,seconds})
  await json(b,'POST',sharePath(id),404,{...pkg.body,seconds:3600})
  const locked=await publish(a,item,key,sharePassword)
  await denied(locked,randomBytes(16).toString('hex'),'Wrong share password')
  await receive(locked,sharePassword,name,raw)
  const replacement=await publish(a,item,key,'')
  await denied(locked,sharePassword,'Replaced link')
  await receive(replacement,'',name,raw)
  await json(b,'DELETE',sharePath(id),404)
  await json(a,'DELETE',sharePath(id),200)
  await denied(replacement,'','Revoked link')

  stage='trash isolation and invalidation'
  const open=await publish(a,item,key,'')
  await receive(open,'',name,raw)
  const moved=await trash(a,id)
  const entry=moved.trash.find(i=>i.id===id)
  check(entry && !entry.share && entry.purgeAt>entry.deletedAt && !moved.items.length,'Trash metadata')
  check(moved.usage.bytes===raw.length && moved.usage.capacity===262144,'Trash must count against capacity')
  await denied(open,'','Link to trashed file')
  await json(a,'GET',filePath(id),404)
  check(!(await list(b)).trash.length,'Foreign trash exposed')
  await restore(b,id,{},404)
  await purge(b,id,404)

  stage='restore, naming collision and purge'
  const other=await upload(a,name,Buffer.alloc(65536,65),key)
  await restore(a,id,{},409)
  const restored=await restore(a,id,{name:'恢复.bin'})
  check(!restored.trash.length && restored.items.length===2,'Restore listing')
  const old=restored.items.find(i=>i.id===id)
  check(old && old.name==='恢复.bin' && !old.share,'Restored item identity and share reset')
  await denied(open,'','Restoration must not revive sharing')
  check(Buffer.from(await Vault.decrypt(await downloaded(a,id),old.seal,key)).equals(raw),'Restored bytes')
  await trash(a,id)
  const remaining=await purge(a,id)
  check(remaining.usage.bytes===65536 && !remaining.trash.length,'Purge releases quota')
  await restore(a,id,{},404)
  await trash(a,other.item.id)
  const empty=await json(a,'DELETE','/trash',200)
  check(!empty.items.length && !empty.trash.length && empty.usage.bytes===0 && empty.usage.capacity===131072,'Empty trash quota')

  stage='full encrypted binary and original-size quota'
  const full=randomBytes(1048576)
  const large=await upload(b,'full.bin',full,otherKey)
  check((await list(b)).usage.bytes===full.length,'Encryption overhead must not reduce usable quota')
  check(Buffer.from(await Vault.decrypt(await downloaded(b,large.item.id),large.item.seal,otherKey)).equals(full),'Full binary round trip')
}

async function cleanup(user) {
  check((await json(user,'GET','/auth/me',200)).username===user.username,'Cleanup account mismatch')
  const listing=await list(user)
  for (const item of listing.items) await trash(user,item.id)
  if (listing.items.length || listing.trash.length) await json(user,'DELETE','/trash',200)
  const final=await list(user)
  check(!final.items.length && !final.trash.length && final.usage.bytes===0,'Empty fixture required')
  await json(user,'POST','/auth/logout',200,{})
}

console.log('Test accounts:',prefix+'a',prefix+'b')
try {
  await import('./ui/vault.js')
  stage='fixture registration'
  const a=await register('a'), b=await register('b')
  await exercise(a,b)
} catch (error) {
  report(error)
} finally {
  for (const user of fixtures) {
    stage='cleanup '+user.username
    try { await cleanup(user) } catch (error) { report(error) }
  }
  globalThis.fetch=fetchHTTP
}
if (!process.exitCode) console.log(checks+' secure checks passed, writes per account '+fixtures.map(u=>u.writes).join(', '))
