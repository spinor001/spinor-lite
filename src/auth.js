const encoder = new TextEncoder()
const cookieName = '__Host-spinor'
const ttl = 7 * 24 * 3600

export function json(data, status = 200, extra = {}) {
  return Response.json(data, {status, headers: {
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extra
  }})
}

export function fail(status, error) {
  throw json({error}, status, status === 429 ? {'Retry-After':'60'} : {})
}

export async function readBody(req, limit = 32768) {
  if (Number(req.headers.get('Content-Length')) > limit) fail(413, 'too_large')
  if (!req.body) fail(400, 'invalid_body')
  const reader = req.body.getReader()
  let length = 0
  const decoder = new TextDecoder('utf-8', {fatal:true})
  let text = ''
  try {
    for (;;) {
      const {value, done} = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > limit) {
        reader.cancel().catch(()=>{})
        fail(413, 'too_large')
      }
      text += decoder.decode(value, {stream:true})
    }
    return JSON.parse(text + decoder.decode())
  } catch (error) {
    if (error instanceof Response) throw error
    fail(400, 'invalid_body')
  }
}

// All credentials are generated here from 256 random bits, never chosen by users.
function randomSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').slice(0,-1)
}
async function hash(text) {
  const buffer = await crypto.subtle.digest('SHA-256',encoder.encode(text))
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
}
function equal(a,b) {
  const x = encoder.encode(a)
  const y = encoder.encode(b)
  return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x,y)
}
function cookie(value) {
  return cookieName+'='+value+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+(value ? ttl : 0)
}

export async function signIn(req,env,register) {
  const ip = req.headers.get('CF-Connecting-IP') || 'local'
  const limiter = register ? env.REGISTER_LIMIT : env.AUTH_LIMIT
  if (!(await limiter.limit({key:ip})).success) fail(429,'rate_limit')
  const data = await readBody(req, 1024)
  if (typeof data?.username !== 'string' || !/^[A-Za-z0-9_]{3,32}$/.test(data.username))
    fail(400,'invalid_username')
  const username = data.username.toLowerCase()
  const password = register ? randomSecret() : data.password
  if (typeof password !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(password)) fail(401,'invalid_credentials')
  const digest = await hash('credential:'+username+':'+password)
  const db = env.DB
  const now = Date.now()
  let id
  const statements = []
  if (register) {
    id = crypto.randomUUID()
    statements.push(db.prepare('INSERT INTO accounts(id,username,credential_hash,created) VALUES(?,?,?,?)')
      .bind(id,username,digest,now))
  } else {
    const account = await db.prepare('SELECT id,credential_hash FROM accounts WHERE username=?').bind(username).first()
    if (!equal(digest,account?.credential_hash ?? '0'.repeat(44)) || !account) fail(401,'invalid_credentials')
    id = account.id
  }
  const token = 's1_'+randomSecret()
  const expires = now + ttl*1000
  statements.push(
    db.prepare('DELETE FROM sessions WHERE owner=? AND expires<=?').bind(id,now),
    db.prepare('DELETE FROM sessions WHERE digest IN (SELECT digest FROM sessions WHERE owner=? ORDER BY expires DESC LIMIT -1 OFFSET 7)').bind(id),
    db.prepare('INSERT INTO sessions(digest,owner,expires) VALUES(?,?,?)').bind(await hash(token),id,expires)
  )
  try {
    await db.batch(statements)
  } catch (e) {
    if (register && /UNIQUE constraint failed: accounts.username/.test(e.message)) fail(409,'username_taken')
    throw e
  }
  const result = {username,expires}
  if (register) result.password = password
  if (req.headers.get('X-Spinor-Client') === 'token' && !req.headers.has('Origin'))
    return json({...result,token},register ? 201 : 200)
  return json(result,register ? 201 : 200,{'Set-Cookie':cookie(token)})
}

export async function identify(req,env,path) {
  const auth = req.headers.get('Authorization')
  if (auth && env.ADMIN_TOKEN && equal(auth,'Bearer '+env.ADMIN_TOKEN)) {
    if (path.startsWith('/auth/')) fail(403,'user_required')
    return {admin:true, room:'state'}
  }
  // Never fall back to a browser cookie if an explicit credential failed.
  const token = auth !== null ? /^Bearer (s1_[\w-]{43})$/.exec(auth)?.[1] :
    (req.headers.get('Cookie') || '').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1)
  if (!token || !/^s1_[\w-]{43}$/.test(token)) fail(401,'unauthorized')
  const digest = await hash(token)
  const session = await env.DB.prepare(
    'SELECT a.id,a.username,s.expires FROM sessions s JOIN accounts a ON a.id=s.owner WHERE s.digest=? AND s.expires>?'
  ).bind(digest,Date.now()).first()
  if (!session) fail(401,'unauthorized')
  // A stale tab must not save a previous user's draft under a new session.
  const expected = req.headers.get('X-Spinor-User')
  if ((expected !== null || (auth === null && path !== '/auth/me')) && expected !== session.username)
    fail(401,'session_changed')
  return {...session,digest,room:'user:'+session.id}
}

export async function logout(env,user) {
  await env.DB.prepare('DELETE FROM sessions WHERE digest=?').bind(user.digest).run()
  return json({ok:true},200,{'Set-Cookie':cookie('')})
}
