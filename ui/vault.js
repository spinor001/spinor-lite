'use strict'
// Only this browser module handles the recovery key and the share URL fragment.
// Format v1. All IVs are random 96 bits and AES-GCM tags are 128 bits.
;(() => {
  const max = 1048576
  const utf8 = new TextEncoder()
  const random = n => crypto.getRandomValues(new Uint8Array(n))
  const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
  function decode(s, length) {
    if (typeof s !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(s) || s.length!==Math.ceil(length*4/3)) throw Error('invalid_key')
    const bytes = Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))
    if (encode(bytes)!==s) throw Error('invalid_key')
    return bytes
  }
  // Distinct format prevents a recovery key from being submitted as a login password.
  const createKey = () => 'SL1.'+encode(random(32))
  function recovery(key) {
    if (typeof key!=='string' || !key.startsWith('SL1.')) throw Error('invalid_key')
    return decode(key.slice(4),32)
  }
  const fingerprint = async key => encode(await crypto.subtle.digest('SHA-256',recovery(key)))
  const aes = raw => crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt'])
  const params = (iv,scope) => ({name:'AES-GCM',iv,additionalData:utf8.encode('spinor-lite/v1/'+scope)})
  async function wrap(secret, material, scope) {
    const iv=random(12)
    const box=await crypto.subtle.encrypt(params(iv,scope),await aes(secret),material)
    return encode([...iv,...new Uint8Array(box)])
  }
  async function unwrap(secret,seal,scope) {
    const box=decode(seal,72)
    return new Uint8Array(await crypto.subtle.decrypt(params(box.subarray(0,12),scope),await aes(secret),box.subarray(12)))
  }
  async function encrypt(file,key) {
    if (file.size>max) throw Error('too_large')
    const material=random(44) // unique 12-byte IV and 32-byte data key
    let data=new Uint8Array(await file.arrayBuffer())
    let compressed=false
    if (data.byteLength>=24 && typeof CompressionStream==='function') {
      const zipped=await new Response(new Response(data).body.pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
      if (zipped.byteLength<data.length) {data=new Uint8Array(zipped); compressed=true}
    }
    const input=new Uint8Array(data.length+1)
    input[0]=compressed ? 1 : 0
    input.set(data,1)
    const box=await crypto.subtle.encrypt(params(material.subarray(0,12),'file'),await aes(material.subarray(12)),input)
    return {blob:new Blob([box],{type:'application/octet-stream'}),seal:await wrap(recovery(key),material,'owner')}
  }
  async function open(buffer,material) {
    if (buffer.byteLength>max+17 || buffer.byteLength<17) throw Error('invalid_file')
    const data=new Uint8Array(await crypto.subtle.decrypt(params(material.subarray(0,12),'file'),await aes(material.subarray(12)),buffer))
    if (data[0]===0) return data.buffer.slice(1)
    if (data[0]!==1) throw Error('unknown_format')
    // Bound decompression even for a link supplied by a stranger.
    const reader=new Response(data.subarray(1)).body.pipeThrough(new DecompressionStream('gzip')).getReader()
    const result=new Uint8Array(max)
    let offset=0
    while (true) {
      const {value,done}=await reader.read()
      if (done) break
      if (offset+value.length>max) {
        await reader.cancel()
        throw Error('too_large')
      }
      result.set(value,offset)
      offset+=value.length
    }
    return result.buffer.slice(0,offset)
  }
  const decrypt = async (buffer,seal,key) => open(buffer,await unwrap(recovery(key),seal,'owner'))

  // The URL fragment carries a fresh secret. The server gets an independent
  // access proof and the wrapped file key, never the secret or the password.
  async function derive(seed,password) {
    let input=seed
    if (password) {
      const length=Array.from(password).length
      if (length<8 || length>128) throw Error('password_length')
      const base=await crypto.subtle.importKey('raw',utf8.encode(password),'PBKDF2',false,['deriveBits'])
      input=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:seed,iterations:600000},base,256)
    }
    const base=await crypto.subtle.importKey('raw',input,'HKDF',false,['deriveBits'])
    const bits=new Uint8Array(await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt:utf8.encode('spinor-lite/v1'),
      info:utf8.encode('spinor-lite/v1/share-access-and-wrapping')},base,512))
    return {proof:encode(bits.subarray(0,32)),secret:bits.subarray(32)}
  }
  async function share(seal,key,password='') {
    const seed=random(32)
    const {proof,secret}=await derive(seed,password)
    const wrapped=await wrap(secret,await unwrap(recovery(key),seal,'owner'),'share')
    return {
      body:{proof,wrapped,protected:!!password},
      link:locator=>location.origin+'/app/share.html#'+locator+'.'+(password?'p':'u')+'.'+encode(seed)
    }
  }
  function parse(fragment) {
    const fields=/^([a-f0-9]{64}\.[a-f0-9]{32})\.([pu])\.([A-Za-z0-9_-]{43})$/.exec(fragment)
    if (!fields) throw Error('invalid_link')
    return {locator:fields[1],protected:fields[2]==='p',seed:decode(fields[3],32)}
  }
  async function receive(fragment,password='') {
    const link=parse(fragment)
    if (link.protected!==!!password) throw Error('password_length')
    const {secret,proof}=await derive(link.seed,password)
    const response=await fetch('/public/share',{method:'POST',credentials:'omit',redirect:'error',cache:'no-store',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({locator:link.locator,proof}),
      signal:AbortSignal.timeout(90000)})
    if (!response.ok) throw Object.assign(Error('unavailable'),{status:response.status})
    const material=await unwrap(secret,response.headers.get('X-Share-Wrap'),'share')
    const name=decodeURIComponent(response.headers.get('X-File-Name'))
    return {name,buffer:await open(await response.arrayBuffer(),material)}
  }
  globalThis.Vault=Object.freeze({createKey,fingerprint,encrypt,decrypt,share,receive,
    needsPassword:fragment=>parse(fragment).protected})
})()
