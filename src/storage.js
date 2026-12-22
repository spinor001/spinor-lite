import {fail, json, readBody} from './auth.js'

const STEP = 128 * 1024
const MAX = 8 * STEP
const MAX_ITEMS = 256
// One raw byte can take up to six bytes in a JSON escape, e.g. a NUL.
const MAX_JSON = 6 * MAX + 1024
const NOTE = 'private-state-v2'
const CATALOG = 'drive-catalog-v1'
const fileKey = id => 'file:'+id
const utf8 = new TextEncoder()
const decode = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true})

function capacity(bytes) {
  return Math.max(1, Math.ceil(bytes / STEP)) * STEP
}

function noteStorage(record) {
  return {
    bytes:record.bytes, storedBytes:record.payload.byteLength, encoding:record.encoding,
    maxBytes:MAX, capacity:capacity(record.bytes)
  }
}

function totals({items,noteBytes,noteStored}) {
  let fileBytes=0, storedBytes=noteStored
  for (const item of items) {
    fileBytes+=item.bytes
    storedBytes+=item.storedBytes
  }
  const bytes=fileBytes+noteBytes
  return {bytes,fileBytes,noteBytes,storedBytes,capacity:capacity(bytes),maxBytes:MAX,maxItems:MAX_ITEMS}
}

async function transform(buffer, stream) {
  return new Response(new Response(buffer).body.pipeThrough(stream)).arrayBuffer()
}

async function pack(raw) {
  if (raw.length > MAX) fail(413,'too_large')
  if (raw.length >= 24) {
    const zipped = await transform(raw, new CompressionStream('gzip'))
    if (zipped.byteLength < raw.length)
      return {bytes:raw.length,encoding:'gzip',payload:zipped}
  }
  return {bytes:raw.length,encoding:'identity',payload:raw.buffer}
}

async function unpack({payload,encoding,bytes}) {
  if (encoding !== 'gzip' && encoding !== 'identity') fail(503,'unknown_encoding')
  const raw = encoding === 'gzip' ? await transform(payload,new DecompressionStream('gzip')) : payload
  if (raw.byteLength !== bytes || bytes > MAX) fail(503,'invalid_record')
  return raw
}

// Upgrade a pre-drive account once. Never overwrite a competing initialization.
// The existing SQLite KV note key and its binary record format stay unchanged.
async function initialize(store,db,owner) {
  if (store.kv.get(CATALOG)) return
  let note=store.kv.get(NOTE)
  let old
  if (!note) {
    old=await db.prepare('SELECT value,updated FROM private_state WHERE owner=?').bind(owner).first()
    if (old) note={...await pack(utf8.encode(old.value)),updated:old.updated}
  }
  store.transactionSync(()=>{
    if (store.kv.get(CATALOG)) return
    if (old) store.kv.put(NOTE,note)
    store.kv.put(CATALOG,{items:[],noteBytes:note?.bytes ?? 0,noteStored:note?.payload.byteLength ?? 0})
  })
}

// All potentially slow work (body reads, compression, D1) precedes this block.
// Reload the latest catalogue, validate ownership/limits and commit together.
// This also serializes concurrent note and file writes across devices.
function change(store,mutate,status=200) {
  const result=store.transactionSync(()=>{
    const catalog=store.kv.get(CATALOG)
    const data=mutate(catalog,store.kv)
    const usage=totals(catalog)
    if (usage.bytes > MAX) fail(413,'too_large')
    store.kv.put(CATALOG,catalog)
    return {...(data ?? {items:catalog.items}),usage}
  })
  return json(result,status)
}

async function privateNote(req,store,db,owner) {
  if (req.method === 'GET') {
    const record=store.kv.get(NOTE)
    if (!record) return json(null)
    const usage=totals(store.kv.get(CATALOG))
    return json({value:decode.decode(await unpack(record)),updated:record.updated,storage:noteStorage(record),usage})
  }
  if (req.method === 'DELETE') {
    await db.prepare('DELETE FROM private_state WHERE owner=?').bind(owner).run()
    return change(store,(catalog,kv)=>{
      catalog.noteBytes=catalog.noteStored=0
      kv.delete(NOTE)
      return {ok:true}
    })
  }
  if (req.method !== 'PUT') fail(405,'method')
  const data=await readBody(req,MAX_JSON)
  if (typeof data?.value !== 'string' || Object.keys(data).length!==1) fail(400,'value_only')
  if (data.value.length>MAX) fail(413,'too_large')
  if (/[\uD800-\uDFFF]/u.test(data.value)) fail(400,'invalid_unicode')
  const record=await pack(utf8.encode(data.value))
  return change(store,(catalog,kv)=>{
    const updated=Date.now()
    catalog.noteBytes=record.bytes
    catalog.noteStored=record.payload.byteLength
    kv.put(NOTE,{...record,updated})
    return {updated,storage:noteStorage(record)}
  })
}

function filename(input) {
  if (typeof input!=='string') fail(400,'invalid_name')
  const name=input.normalize('NFC').trim()
  if (!name || name==='.' || name==='..' || utf8.encode(name).length>255 ||
      /[\/\\\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(name))
    fail(400,'invalid_name')
  return name
}

function validateLocation(items,{id,name,parent}) {
  const dirs=new Map(items.filter(i=>i.kind==='folder').map(i=>[i.id,i.parent]))
  for (let p=parent;p!==null;p=dirs.get(p)) {
    if (p===id || !dirs.has(p)) fail(400,'invalid_parent')
  }
  if (items.some(i=>i.id!==id && i.parent===parent && i.name===name)) fail(409,'name_taken')
}

async function readBinary(req) {
  if (!req.body) return new Uint8Array()
  const reader=req.body.getReader()
  const chunks=[]
  let size=0
  for (;;) {
    const {value,done}=await reader.read()
    if (done) break
    size+=value.byteLength
    if (size>MAX) {
      reader.cancel().catch(()=>{})
      fail(413,'too_large')
    }
    chunks.push(value)
  }
  const bytes=new Uint8Array(size)
  let offset=0
  for (const chunk of chunks) {
    bytes.set(chunk,offset)
    offset+=chunk.byteLength
  }
  return bytes
}

async function create(req,store,kind) {
  let name,parent,record
  if (kind==='file') {
    let decoded
    try { decoded=decodeURIComponent(req.headers.get('X-File-Name') || '') }
    catch { fail(400,'invalid_name') }
    name=filename(decoded)
    parent=req.headers.get('X-Parent-Id') || null
    record=await pack(await readBinary(req))
  } else {
    const body=await readBody(req,4096)
    name=filename(body?.name)
    parent=body.parent ?? null
  }
  return change(store,({items},kv)=>{
    if (items.length>=MAX_ITEMS) fail(409,'item_limit')
    const item={
      id:crypto.randomUUID(),kind,name,parent,updated:Date.now(),
      bytes:record?.bytes ?? 0,storedBytes:record?.payload.byteLength ?? 0,
      encoding:record?.encoding ?? 'identity'
    }
    validateLocation(items,item)
    if (record) kv.put(fileKey(item.id),record.payload)
    items.push(item)
  },201)
}

async function download(store,id) {
  const item=store.kv.get(CATALOG).items.find(i=>i.id===id)
  if (item?.kind!=='file') fail(404,'missing')
  const payload=store.kv.get(fileKey(id))
  if (payload===undefined) fail(503,'missing_payload')
  const encoded=encodeURIComponent(item.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16))
  const fallback=item.name.replace(/[^A-Za-z0-9._ -]/g,'_')
  return new Response(await unpack({...item,payload}),{headers:{
    'Content-Type':'application/octet-stream',
    'Content-Disposition':`attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`,
    'X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy':'same-origin',
    'Cache-Control':'private, no-store, no-transform'
  }})
}

async function edit(req,store,id) {
  const patch=req.method==='PATCH' ? await readBody(req,4096) : null
  return change(store,({items},kv)=>{
    const index=items.findIndex(i=>i.id===id)
    if (index===-1) fail(404,'missing')
    const item=items[index]
    if (req.method==='DELETE') {
      if (items.some(i=>i.parent===id)) fail(409,'folder_not_empty')
      if (item.kind==='file') kv.delete(fileKey(id))
      items.splice(index,1)
      return
    }
    if (!patch || typeof patch!=='object' || !Object.keys(patch).length ||
        Object.keys(patch).some(k=>k!=='name' && k!=='parent')) fail(400,'invalid_patch')
    if (Object.hasOwn(patch,'name')) item.name=filename(patch.name)
    if (Object.hasOwn(patch,'parent')) item.parent=patch.parent
    validateLocation(items,item)
    item.updated=Date.now()
  })
}

// Only the front Worker may reach this handler. The authenticated account UUID
// selects the Durable Object. IDs in the URL only address items in that object.
export async function privateStorage(req,store,db) {
  const owner=req.headers.get('X-Owner')
  if (!owner) fail(403,'missing_owner')
  await initialize(store,db,owner)
  const path=new URL(req.url).pathname
  if (path==='/private-state') return privateNote(req,store,db,owner)
  if (path==='/files' && req.method==='GET') {
    const catalog=store.kv.get(CATALOG)
    return json({items:catalog.items,usage:totals(catalog)})
  }
  if (req.method==='POST' && (path==='/files' || path==='/folders'))
    return create(req,store,path==='/files' ? 'file' : 'folder')
  const id=path.split('/')[2]
  if (!id) fail(405,'method')
  if (req.method==='GET') return download(store,id)
  if (['DELETE','PATCH'].includes(req.method)) return edit(req,store,id)
  fail(405,'method')
}
