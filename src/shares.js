import {fail,readBody} from './auth.js'
import {CATALOG,fileKey,change} from './storage.js'

const proofPattern=/^[A-Za-z0-9_-]{43}$/
const digest=proof=>crypto.subtle.digest('SHA-256',new TextEncoder().encode(proof))

// A locator selects one object and one random grant. It is not a credential.
// The proof is derived in the browser independently of the file-wrapping key.
export async function manageShare(req,ctx,path) {
  const id=path.split('/')[2]
  const store=ctx.storage
  if (!store.kv.get(CATALOG)) fail(404,'missing')
  let grant
  if (req.method==='POST') {
    const body=await readBody(req,2048)
    if (!Number.isInteger(body?.seconds) || body.seconds<60 || body.seconds>2592000)
      fail(400,'invalid_expiry')
    if (typeof body.proof!=='string' || !proofPattern.test(body.proof) ||
        typeof body.wrapped!=='string' || !/^[A-Za-z0-9_-]{96}$/.test(body.wrapped) ||
        typeof body.protected!=='boolean') fail(400,'invalid_share')
    grant={id:crypto.randomUUID().replaceAll('-',''),expires:Date.now()+body.seconds*1000,
      protected:body.protected,hash:await digest(body.proof),wrapped:body.wrapped}
  }
  return change(store,({items})=>{
    const item=items.find(i=>i.id===id && !i.deletedAt && i.kind==='file')
    if (!item) fail(404,'missing')
    if (!item.seal) fail(409,'encryption_required')
    if (!grant) {
      delete item.share
      return
    }
    item.share=grant
    return {locator:ctx.id.toString()+'.'+grant.id,expires:grant.expires}
  },grant?201:200)
}

export async function routePublic(req,env) {
  if (req.method!=='POST') fail(405,'method')
  const key=req.headers.get('CF-Connecting-IP') || 'local'
  if (!(await env.SHARE_LIMIT.limit({key})).success) fail(429,'rate_limit')
  const data=await readBody(req,1024)
  if (typeof data?.locator!=='string' || !/^[0-9a-f]{64}\.[0-9a-f]{32}$/.test(data.locator) ||
      typeof data.proof!=='string' || !proofPattern.test(data.proof)) fail(404,'missing')
  const [room,grant]=data.locator.split('.')
  let id
  try {id=env.LIVE.idFromString(room)} catch {fail(404,'missing')}
  // Do not forward cookies, authentication headers or client-selected paths.
  return env.LIVE.get(id).fetch('https://internal/redeem',{
    method:'POST',body:JSON.stringify({grant,proof:data.proof})
  })
}

export async function redeem(req,store) {
  const {grant,proof}=await req.json()
  const hash=await digest(proof)
  // No awaits between checking the current grant and obtaining the bytes.
  const item=store.kv.get(CATALOG)?.items.find(i=>i.share?.id===grant && !i.deletedAt && i.kind==='file' && i.seal)
  if (!item) fail(404,'missing')
  if (item.share.expires<=Date.now()) fail(410,'expired')
  if (!crypto.subtle.timingSafeEqual(hash,item.share.hash)) fail(403,'denied')
  const payload=store.kv.get(fileKey(item.id))
  if (!payload) fail(404,'missing')
  return new Response(payload,{headers:{
    'X-File-Name':encodeURIComponent(item.name),
    'X-Share-Wrap':item.share.wrapped,
    'Content-Type':'application/octet-stream',
    'Content-Disposition':'attachment; filename="encrypted.bin"',
    'Cache-Control':'private, no-store, no-transform',
    'Cross-Origin-Resource-Policy':'same-origin',
    'Content-Security-Policy':"default-src 'none'; sandbox",
    'X-Content-Type-Options':'nosniff'
  }})
}
