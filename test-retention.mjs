// Exercise the actual alarm handler and lazy expiration without waiting 30 days.
import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {expireTrash,CATALOG,fileKey,privateStorage} from './src/storage.js'

const month=30*24*60*60*1000
function fixture() {
  const items=['first','later','restored','active'].map(id=>({
    kind:'file',id,name:id,parent:null,bytes:10,storedBytes:10
  }))
  const data=new Map([[CATALOG,{items,noteBytes:0,noteStored:0}]])
  for (const item of items) data.set(fileKey(item.id),new ArrayBuffer(10))
  const store={
    kv:{get:k=>structuredClone(data.get(k)),put:(k,v)=>data.set(k,structuredClone(v)),delete:k=>data.delete(k)},
    transactionSync:fn=>fn(),alarm:null,getAlarm(){return this.alarm},setAlarm(time){this.alarm=time}
  }
  async function call(method,path) {
    const req=new Request('https://internal'+path,{method,headers:{'X-Owner':'test'},body:method==='POST'?'{}':undefined})
    return (await privateStorage(req,store)).json()
  }
  return {data,store,call}
}

test('30-day alarm deletes only due files, keeps restores, then schedules next expiration',async t=>{
  const now=Date.UTC(2026,0,1)
  t.mock.timers.enable({apis:['Date'],now})
  const {store,data,call}=fixture()
  await call('DELETE','/files/first')
  await call('DELETE','/files/restored')
  assert.equal(store.alarm,now+month)
  t.mock.timers.tick(60000)
  await call('DELETE','/files/later')
  await call('POST','/trash/restored/restore')
  assert.equal(store.alarm,now+month)
  t.mock.timers.tick(month-60001)
  await expireTrash(store)
  assert.ok(data.has(fileKey('first')))
  t.mock.timers.tick(1)
  await expireTrash(store)
  assert.equal(data.has(fileKey('first')),false)
  assert.equal(store.alarm,now+month+60000)
  assert.deepEqual((await call('GET','/files')).trash.map(x=>x.id),['later'])
  t.mock.timers.tick(60000)
  await expireTrash(store)
  assert.equal(data.has(fileKey('later')),false)
  assert.ok(data.has(fileKey('restored')) && data.has(fileKey('active')))
  assert.equal((await call('GET','/files')).usage.bytes,20)
})
test('late alarm cannot allow restore of an expired entry',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,0,1)})
  const {call,data}=fixture()
  await call('DELETE','/files/first')
  t.mock.timers.tick(month+1)
  await assert.rejects(call('POST','/trash/first/restore'),r=>r.status===404)
  assert.equal(data.has(fileKey('first')),false)
  const listing=await call('GET','/files')
  assert.equal(listing.trash.length,0)
  assert.equal(listing.usage.bytes,30)
})
