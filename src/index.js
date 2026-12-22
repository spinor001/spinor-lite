import { manageShare, routePublic, redeem } from './shares.js'
import { privateStorage, expireTrash } from './storage.js'
import { DurableObject } from 'cloudflare:workers'
import { fail, identify, json, logout, readBody, signIn } from './auth.js'

// The admin room retains its original id. Each user has a separate Durable Object.
// Recheck the room's active sessions before sending any private notification.
export class Live extends DurableObject {
  async alarm() { await expireTrash(this.ctx.storage) }
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === '/private-state' || path === '/redeem' || isDrive(path)) {
      try {
        if (path === '/redeem') return await redeem(request,this.ctx.storage)
        const response = path.endsWith('/share') ? await manageShare(request,this.ctx,path) :
          await privateStorage(request,this.ctx.storage,this.env.DB)
        if (request.method !== 'GET') this.ctx.waitUntil(this.notify(request.headers.get('X-Owner')))
        return response
      } catch (err) {
        if (err instanceof Response) return err
        return json({error:'storage_unavailable'},503)
      }
    }
    if (request.method === 'POST') {
      const {owner, revoke} = await request.json()
      if (revoke) {
        for (const ws of this.ctx.getWebSockets(revoke)) ws.close(1008,'signed out')
        return new Response(null,{status:204})
      }
      await this.notify(owner)
      return new Response(null,{status:204})
    }
    const [client,server] = Object.values(new WebSocketPair())
    const digest = request.headers.get('X-Session-Hash')
    this.ctx.acceptWebSocket(server,digest ? [digest] : [])
    if (digest) server.serializeAttachment(Number(request.headers.get('X-Expires')))
    return new Response(null,{status:101,webSocket:client})
  }
  async notify(owner) {
    const sockets = this.ctx.getWebSockets()
    if (sockets.length) {
      const valid = owner ? new Set((await this.env.DB.prepare(
        'SELECT digest FROM sessions WHERE owner=? AND expires>?'
      ).bind(owner,Date.now()).all()).results.map(row=>row.digest)) : null
      for (const ws of sockets) {
        try {
          if (valid && !valid.has(this.ctx.getTags(ws)[0])) ws.close(1008,'session expired')
          else ws.send('changed')
        } catch { /* A client may have disconnected while D1 was queried. */ }
      }
    }
  }
  webSocketMessage(ws,msg) {
    const expires = ws.deserializeAttachment()
    if (expires && expires <= Date.now()) ws.close(1008,'session expired')
    else if (msg === 'ping') ws.send('pong')
    else ws.close(1008,'ping only')
  }
  webSocketClose(ws) { ws.close(1000) }
}

function isDrive(path) {
  return path==='/files' || path==='/folders' || path==='/trash' ||
    /^\/files\/[a-f0-9-]{36}(?:\/share)?$/.test(path) ||
    /^\/trash\/[a-f0-9-]{36}(?:\/restore)?$/.test(path)
}

const allowedOrigins = new Set([
  'https://spinor-lite.spinor-46e.workers.dev',
  'https://spinor-lite-api.pages.dev',
  'https://api.spinor4d.com'
])
const statusHeaders = {'Access-Control-Allow-Origin':'https://spinor001.github.io'}
const assetPaths = new Set(['/app/','/app/app.js','/app/style.css','/app/share.html','/app/vault.js','/app/receive.js'])
async function asset(env,url) {
  url.pathname = url.pathname === '/app/' ? '/index.html' : url.pathname.slice(4)
  const resource = await env.ASSETS.fetch(url)
  const res = new Response(resource.body,resource)
  res.headers.set('Cache-Control','no-store')
  res.headers.set('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
  res.headers.set('Referrer-Policy','no-referrer')
  res.headers.set('X-Content-Type-Options','nosniff')
  res.headers.set('X-Frame-Options','DENY')
  return res
}

async function handle(req,env,ctx) {
  const url = new URL(req.url)
  const path = url.pathname
  const method = req.method
  if (method === 'GET' || method === 'HEAD') {
    if (path === '/') return json({service:'spinor-lite',app:'/app/',health:'/health',status:'https://spinor001.github.io/spinor-lite/'},200,statusHeaders)
    if (path === '/health') {
      await env.DB.prepare('SELECT id FROM accounts LIMIT 1').first()
      return json({service:'spinor-lite',ok:true,db:true,time:new Date().toISOString()},200,statusHeaders)
    }
    if (path === '/app') return new Response(null,{status:302,headers:{Location:'/app/'}})
    if (assetPaths.has(path)) return asset(env,url)
  }
  if (path!=='/public/share' && !isDrive(path) && !['/auth/register','/auth/login','/auth/logout','/auth/me','/state','/live'].includes(path)) fail(404,'missing')
  const origin = req.headers.get('Origin')
  if (origin && !allowedOrigins.has(origin) &&
      !(origin === url.origin && ['127.0.0.1','localhost'].includes(url.hostname))) fail(403,'origin')
  if (req.headers.has('Sec-Fetch-Site') && !['same-origin','none'].includes(req.headers.get('Sec-Fetch-Site')))
    fail(403,'cross_site')
  const isJSON = req.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'application/json'
  if (path==='/public/share') {
    if (!isJSON) fail(415,'json_required')
    return routePublic(req,env)
  }
  if (path.startsWith('/auth/') && path !== '/auth/me') {
    if (method !== 'POST') fail(405,'method')
    if (!isJSON) fail(415,'json_required')
    if (path !== '/auth/logout') return signIn(req,env,path === '/auth/register')
  }
  const user = await identify(req,env,path)
  if (path === '/auth/me') {
    if (method !== 'GET') fail(405,'method')
    return json({username:user.username,expires:user.expires})
  }
  if (isDrive(path) && user.admin) fail(403,'user_required')
  const room = env.LIVE.getByName(user.room)
  if (path === '/auth/logout') {
    const response = await logout(env,user)
    await room.fetch('https://internal/logout',{method:'POST',body:JSON.stringify({revoke:user.digest})})
    return response
  }
  if (path === '/live') {
    if (method !== 'GET' || req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') fail(426,'websocket_required')
    const headers = new Headers({Upgrade:'websocket'})
    if (!user.admin) {
      headers.set('X-Session-Hash',user.digest)
      headers.set('X-Expires',String(user.expires))
    }
    return room.fetch('https://internal/live',{headers})
  }
  if (!user.admin) {
    const methods=path==='/state' ? ['GET','PUT','DELETE'] : path==='/files' ? ['GET','POST'] :
      path.endsWith('/share') ? ['POST','DELETE'] :
      path==='/folders' || path.endsWith('/restore') ? ['POST'] :
      path.startsWith('/trash') ? ['DELETE'] : ['GET','PATCH','DELETE']
    if (!methods.includes(method)) fail(405,'method')
    const upload=method==='POST' && path==='/files'
    const body=['POST','PUT','PATCH'].includes(method)
    if (upload && req.headers.get('Content-Type')?.split(';')[0].toLowerCase()!=='application/octet-stream')
      fail(415,'binary_required')
    if (body && !upload && !isJSON) fail(415,'json_required')
    if (method !== 'GET' && !(await env.WRITE_LIMIT.limit({key:user.id})).success) fail(429,'rate_limit')
    // Browser uploads must be sealed. Only the older non-browser token API
    // accepts plaintext before the user's first encrypted upload.
    if (upload && !req.headers.has('X-File-Seal') &&
        (!req.headers.has('Authorization') || origin || req.headers.has('Sec-Fetch-Site')))
      fail(409,'encryption_required')
    // Stream large bodies to the account shard.
    const headers=new Headers({'X-Owner':user.id})
    if (upload) {
      if (Number(req.headers.get('Content-Length'))>1048593) fail(413,'too_large')
      for (const key of ['X-File-Name','X-Parent-Id','X-File-Seal','X-Vault-ID','X-Original-Size']) if (req.headers.has(key)) headers.set(key,req.headers.get(key))
    }
    return room.fetch('https://internal'+(path==='/state'?'/private-state':path),
      {method,headers,body:body?req.body:undefined})
  }
  if (method === 'GET') return json(await env.DB.prepare('SELECT value,updated FROM state WHERE id=1').first())
  if (method !== 'PUT') fail(405,'method')
  const data = await readBody(req,4096)
  if (typeof data?.value !== 'string' || Object.keys(data).length !== 1) fail(400,'value_only')
  const updated = Date.now()
  await env.DB.prepare('INSERT OR REPLACE INTO state(id,value,updated) VALUES(1,?,?)').bind(data.value,updated).run()
  ctx.waitUntil(room.fetch('https://internal/change',{method:'POST',body:JSON.stringify({owner:user.id})}))
  return json({updated})
}
export default {
  async fetch(req,env,ctx) {
    try { return await handle(req,env,ctx) }
    catch (err) {
      if (err instanceof Response) return err
      return json({ok:false,error:'temporarily_unavailable'},503)
    }
  }
}
