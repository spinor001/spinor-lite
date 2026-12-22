import { DurableObject } from 'cloudflare:workers';

export class Live extends DurableObject {
  async fetch(request) {
    if (request.method === 'POST') {
      for (const socket of this.ctx.getWebSockets()) {
        try { socket.send('changed') } catch { socket.close() }
      }
      return new Response(null, {status: 204})
    }
    const [client, server] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(server)
    return new Response(null, {status:101, webSocket:client})
  }
  webSocketMessage(ws, msg) {
    if (msg === 'ping') ws.send('pong')
    else ws.close(1008, 'ping only')
  }
  webSocketClose(ws, code, reason) { ws.close(1000) }
}

const json = (data, status=200) => Response.json(data, {status, headers:{
  'Cache-Control':'no-store',
  'Access-Control-Allow-Origin':'https://spinor001.github.io'
}})
async function authorized(req, env) {
  if (!env.ADMIN_TOKEN) return false
  const digest = s => crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))
  return crypto.subtle.timingSafeEqual(await digest(req.headers.get('Authorization') || ''), await digest('Bearer '+env.ADMIN_TOKEN))
}
export default {
  async fetch(req,env,ctx) {
    const path = new URL(req.url).pathname
    try {
      if (path === '/' && req.method === 'GET') {
        return json({service:'spinor-lite',health:'/health',status:'https://spinor001.github.io/spinor-lite/'})
      }
      if (path === '/health' && req.method === 'GET') {
        await env.DB.prepare('SELECT id FROM state LIMIT 1').first()
        return json({service:'spinor-lite',ok:true,db:true,time:new Date().toISOString()})
      }
      if (!['/state','/live'].includes(path)) return json({error:'missing'},404)
      if (!await authorized(req,env)) return json({error:'unauthorized'},401)
      const live = env.LIVE.getByName('state')
      if (path === '/live') {
        if (req.method !== 'GET' || req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return json({error:'websocket required'},426)
        return live.fetch(req)
      }
      if (req.method === 'GET') return json(await env.DB.prepare('SELECT value,updated FROM state WHERE id=1').first())
      if (req.method !== 'PUT') return json({error:'method'},405)
      if (!req.headers.has('Content-Length') || Number(req.headers.get('Content-Length')) > 4096) return json({error:'max 4096 bytes'},413)
      const data = await req.json().catch(()=>null)
      if (typeof data?.value !== 'string') return json({error:'string value required'},400)
      const updated = Date.now()
      await env.DB.prepare('INSERT OR REPLACE INTO state(id,value,updated) VALUES(1,?,?)').bind(data.value,updated).run()
      ctx.waitUntil(live.fetch('https://internal/change',{method:'POST'}))
      return json({updated})
    } catch { return json({ok:false},503) }
  }
}
