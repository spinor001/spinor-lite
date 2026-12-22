import {randomBytes} from 'node:crypto'

const local = 'http://127.0.0.1:8798'
const base = process.argv[2] ?? local
if (process.argv.length > 3 || ![local,'https://api.spinor4d.com'].includes(base))
  throw new Error('Expected the local test origin or the explicit production origin')
const prefix = 'qa_files_'+randomBytes(8).toString('hex')
const step = 128 * 1024, max = 8 * step
const fixtures = []
let checks = 0
function check(ok, label) {
  if (!ok) throw new Error(label)
  checks++
}

async function request(user,method,path,status,body,headers={}) {
  if (user && method !== 'GET' && ++user.writes > 26) throw new Error('Test write budget exceeded')
  if (user) headers.Authorization = 'Bearer '+user.token
  if (body !== undefined && !Buffer.isBuffer(body)) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(body)
  }
  const res = await fetch(base+path,{method,headers,body,redirect:'error',signal:AbortSignal.timeout(90000)})
  check([status].flat().includes(res.status),method+' '+path+' got '+res.status+', expected '+status)
  return res
}
async function json(...args) {
  const res = await request(...args)
  try { return await res.json() }
  catch { throw new Error('Expected JSON from '+args[2]) }
}
async function register(suffix) {
  const username = prefix+suffix
  const data = await json(null,'POST','/auth/register',201,{username},{'X-Spinor-Client':'token'})
  check(data.username===username && !!data.token,'New account was not authenticated')
  const user = {username,token:data.token,writes:1}
  fixtures.push(user)
  const initial = await list(user)
  check(initial.items.length===0 && initial.usage.bytes===0,'Expected an empty test account')
  return user
}
const list = u=>json(u,'GET','/files',200)
const path = id=>'/files/'+encodeURIComponent(id)
const patch = (u,id,body,status=200)=>json(u,'PATCH',path(id),status,body)
async function remove(u,id,status=200) {
  const result=await json(u,'DELETE',path(id),status)
  if (status!==200) return result
  check(result.trash.some(item=>item.id===id),'Expected trash entry')
  return json(u,'DELETE','/trash/'+id,200)
}
const folder = (u,name,parent=null)=>json(u,'POST','/folders',201,{name,parent})
function upload(u,name,body,status=201,parent=null) {
  const headers = {'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(name)}
  if (parent) headers['X-Parent-Id'] = parent
  return json(u,'POST','/files',status,body,headers)
}
function item(result,name,kind='file',parent=null) {
  const match = result.items.filter(x=>x.name===name && x.kind===kind && x.parent===parent)
  check(match.length===1 && !!match[0].id && Number.isSafeInteger(match[0].updated),'Expected one '+kind+' '+name)
  return match[0]
}
function quota({usage},files,notes=0) {
  const bytes = files+notes
  check(usage.fileBytes===files && usage.noteBytes===notes && usage.bytes===bytes,'Inconsistent combined usage')
  check(usage.capacity===Math.max(step,Math.ceil(bytes/step)*step) && usage.maxBytes===max && usage.maxItems===256,'Quota tier')
  check(usage.storedBytes>=0 && usage.storedBytes<=bytes,'Stored payload size')
}
async function download(u,id,original) {
  const res = await request(u,'GET',path(id),200)
  check(/^attachment\b/i.test(res.headers.get('content-disposition')),'Expected attachment')
  check(res.headers.get('x-content-type-options')==='nosniff' && /no-store/i.test(res.headers.get('cache-control')),'Download headers')
  check(Buffer.from(await res.arrayBuffer()).equals(original),'Downloaded bytes differ')
}
async function management(a,b) {
  const zero = item(await upload(a,'empty.bin',Buffer.alloc(0)),'empty.bin')
  await download(a,zero.id,Buffer.alloc(0))
  quota(await remove(a,zero.id),0)
  const outer = item(await folder(a,'工作区'),'工作区','folder')
  const inner = item(await folder(a,'备份',outer.id),'备份','folder',outer.id)
  const name = '测试 100% + 数据.bin'
  const bytes = Buffer.concat([Buffer.from([0,255,128,10]),randomBytes(2048)])
  const created = await upload(a,name,bytes,201,outer.id)
  const file = item(created,name,'file',outer.id)
  check(file.bytes===bytes.length && file.storedBytes===bytes.length && file.encoding==='identity','Raw binary metadata')
  quota(created,bytes.length)
  await download(a,file.id,bytes)
  await json(null,'GET',path(file.id),401,undefined,{'X-Owner':a.username})
  await json(a,'GET',path(file.id),401,undefined,{'X-Spinor-User':b.username})
  await json(a,'POST','/files',415,'bad input')
  check((await list(b)).items.length===0,'Foreign files must not appear in the listing')
  await json(b,'GET',path(file.id),404)
  await patch(b,file.id,{name:'foreign.bin'},404)
  await remove(b,file.id,404)
  await json(null,'GET',path(file.id),401)
  check((await upload(a,name,Buffer.from('overwrite'),409,outer.id)).error==='name_taken','Duplicate name')
  for (const invalid of ['../path','中'.repeat(86)])
    check((await upload(a,invalid,bytes,400)).error==='invalid_name','Unsafe or too long filename')
  check((await remove(a,outer.id,409)).error==='folder_not_empty','Nonempty folder deletion')
  check((await patch(a,outer.id,{parent:inner.id},400)).error==='invalid_parent','Folder cycle')
  const renamed = await patch(a,file.id,{name:'重命名.bin'})
  check(item(renamed,'重命名.bin','file',outer.id).id===file.id,'Rename changes identity')
  const moved = await patch(a,file.id,{parent:inner.id})
  check(item(moved,'重命名.bin','file',inner.id).id===file.id,'Move changes identity')
  await download(a,file.id,bytes)
  await patch(a,file.id,{parent:null})
  await remove(a,inner.id)
  await remove(a,outer.id)
  check(item(await list(a),'重命名.bin').id===file.id,'Move to root')
  quota(await remove(a,file.id),0)
  await json(a,'GET',path(file.id),404)
}
async function capacity(u) {
  const value = '🙂'.repeat(step/4)
  await json(u,'PUT','/state',200,{value})
  quota(await list(u),0,step)
  const rest = Buffer.alloc(max-step,65)
  const combined = await upload(u,'compress.txt',rest)
  const packed = item(combined,'compress.txt')
  check(packed.encoding==='gzip' && packed.storedBytes<rest.length,'Expected a compressed file')
  quota(combined,rest.length,step)
  await json(u,'PUT','/state',413,{value:value+'!'})
  check((await upload(u,'over.bin',Buffer.from([1]),413)).error==='too_large','Shared file limit')
  check((await json(u,'GET','/state',200)).value===value,'Shared limit must protect the previous note')
  await download(u,packed.id,rest)
  quota(await remove(u,packed.id),0,step)
  await json(u,'DELETE','/state',200)
  const data = randomBytes(max)
  const full = await upload(u,'full.bin',data)
  quota(full,max)
  const file = item(full,'full.bin')
  await download(u,file.id,data)
  quota(await remove(u,file.id),0)
  await upload(u,'too-big.bin',Buffer.alloc(max+1),413)
  const parts = [Buffer.alloc(max/2+1,15),Buffer.alloc(max/2+1,16)]
  const attempts = await Promise.allSettled(parts.map((part,i)=>upload(u,'part'+i,part,[201,413])))
  for (const result of attempts) if (result.status==='rejected') throw result.reason
  check(attempts.filter(x=>x.value.error==='too_large').length===1,'Concurrent writes must reject one upload')
  const after = await list(u)
  check(after.items.length===1 && /^part[01]$/.test(after.items[0].name),'Concurrent writes must retain exactly one file')
  quota(after,parts[0].length)
  const winner = after.items[0]
  await download(u,winner.id,parts[Number(winner.name.at(-1))])
  quota(await remove(u,winner.id),0)
}

// Only clean sessions returned by successful registration in this run.
async function cleanup(user) {
  check((await json(user,'GET','/auth/me',200)).username===user.username,'Fixture account mismatch')
  const {items} = await list(user)
  while (items.length) {
    const index = items.findIndex(x=>!items.some(y=>y.parent===x.id))
    if (index<0) throw new Error('Circular folder tree')
    await remove(user,items[index].id)
    items.splice(index,1)
  }
  if ((await list(user)).trash.length) await json(user,'DELETE','/trash',200)
  if (await json(user,'GET','/state',200)) await json(user,'DELETE','/state',200)
  quota(await list(user),0)
  await json(user,'POST','/auth/logout',200,{})
}
console.log('Test accounts:',prefix+'a',prefix+'b')
try {
  await json(null,'GET','/files',401)
  const a = await register('a'), b = await register('b')
  await management(a,b)
  await capacity(b)
} catch (err) {
  console.error('File tests failed:',err.message)
  process.exitCode = 1
} finally {
  for (const user of fixtures) {
    try { await cleanup(user) }
    catch (err) {
      console.error('Cleanup pending:',user.username,err.message)
      process.exitCode = 1
    }
  }
}
if (!process.exitCode) console.log(checks+' file checks passed; writes per account:',fixtures.map(u=>u.writes).join(', '))
