import {fail, json, readBody} from './auth.js'

const STEP = 128 * 1024
const MAX = 8 * STEP
// One raw byte can take up to six bytes in a JSON escape, e.g. a NUL.
const MAX_JSON = 6 * MAX + 1024
const KEY = 'private-state-v2'
const utf8 = new TextEncoder()
const decode = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true})

function usage(bytes, storedBytes, encoding) {
  return {
    bytes, storedBytes, encoding, maxBytes:MAX,
    capacity:Math.max(1, Math.ceil(bytes / STEP)) * STEP
  }
}

async function transform(buffer, stream) {
  const result = new Response(buffer).body.pipeThrough(stream)
  return new Response(result).arrayBuffer()
}

async function pack(value) {
  if (value.length > MAX) fail(413,'too_large')
  // Reject unpaired surrogates rather than silently replacing them with U+FFFD.
  if (/[\uD800-\uDFFF]/u.test(value)) fail(400,'invalid_unicode')
  const raw = utf8.encode(value)
  if (raw.length > MAX) fail(413,'too_large')
  if (raw.length >= 24) {
    const zipped = await transform(raw, new CompressionStream('gzip'))
    if (zipped.byteLength < raw.length)
      return {bytes:raw.length,encoding:'gzip',payload:zipped}
  }
  return {bytes:raw.length,encoding:'identity',payload:raw.buffer}
}

async function unpack(record) {
  const {payload,encoding,bytes,updated} = record
  if (encoding !== 'gzip' && encoding !== 'identity') fail(503,'unknown_encoding')
  const raw = encoding === 'gzip' ? await transform(payload,new DecompressionStream('gzip')) : payload
  if (raw.byteLength !== bytes || bytes > MAX) fail(503,'invalid_record')
  return {value:decode.decode(raw),updated,storage:usage(bytes,payload.byteLength,encoding)}
}

// Only the authenticated Worker can reach this handler. Each account UUID
// selects a different SQLite-backed Live object, never a client-supplied id.
export async function privateState(req,store,db) {
  const owner = req.headers.get('X-Owner')
  if (!owner) fail(403,'missing_owner')
  if (req.method === 'GET') {
    const record = await store.get(KEY)
    if (record) return json(await unpack(record))
    // D1 is read-only for legacy notes. A new write always takes precedence.
    const old = await db.prepare('SELECT value,updated FROM private_state WHERE owner=?').bind(owner).first()
    if (!old) return json(null)
    const bytes = utf8.encode(old.value).length
    return json({...old,storage:usage(bytes,bytes,'identity')})
  }
  if (req.method === 'DELETE') {
    // Clear legacy data first, so deleting a new note cannot resurrect it.
    await db.prepare('DELETE FROM private_state WHERE owner=?').bind(owner).run()
    await store.delete(KEY)
    return json({ok:true})
  }
  if (req.method !== 'PUT') fail(405,'method')
  const data = await readBody(req,MAX_JSON)
  if (typeof data?.value !== 'string' || Object.keys(data).length !== 1) fail(400,'value_only')
  const record = await pack(data.value)
  const updated = Date.now()
  // Metadata and bytes commit atomically. A failed write retains the old note.
  await store.put(KEY,{...record,updated})
  return json({updated,storage:usage(record.bytes,record.payload.byteLength,record.encoding)})
}
