'use strict'

const el = id => document.getElementById(id)
const note = el('note')
const tabs = 'BroadcastChannel' in window ? new BroadcastChannel('spinor-lite-auth') : null
const bytes = new TextEncoder()
let registering = false
let user = ''
let busy = false
let loaded = false
let saved = ''
let revision = 0

function message(text = '', error = false) {
  el('notice').textContent = text
  el('notice').classList.toggle('error', error)
}
function dirty() {
  return loaded && note.value !== saved
}
function controls() {
  document.querySelectorAll('button').forEach(button => { button.disabled = busy })
  el('username').readOnly = el('password').readOnly = busy
  note.readOnly = busy || !loaded
  const length = bytes.encode(note.value).length
  el('size').textContent = length + ' / 4096 字节'
  el('size').classList.toggle('error', length > 4096)
  el('save').disabled = busy || !dirty() || length > 4096
}
function show(view) {
  for (const id of ['auth', 'backup', 'editor', 'retry']) el(id).hidden = id !== view
  el('logout').hidden = view !== 'editor'
  document.querySelector('main').classList.toggle('wide', view === 'editor')
  message()
  controls()
}
function mode(create) {
  registering = create
  el('signin').setAttribute('aria-pressed', String(!create))
  el('signup').setAttribute('aria-pressed', String(create))
  el('loginFields').hidden = create
  el('password').disabled = create
  el('password').value = ''
  el('createHint').hidden = !create
  el('submit').textContent = create ? '创建账号' : '登录'
  message()
}
function reset() {
  revision++
  user = saved = note.value = el('issued').value = ''
  el('newUser').textContent = el('owner').textContent = el('modified').textContent = ''
  el('credentials').reset()
  loaded = false
  mode(false)
  show('auth')
}

// If a second tab changes accounts, discard replies from the previous session.
async function request(path, method = 'GET', data) {
  const version = revision
  const headers = {}
  if (data !== undefined) headers['Content-Type'] = 'application/json'
  if (path === '/state' || path === '/auth/logout') headers['X-Spinor-User'] = user
  const response = await fetch(path, {
    method, headers, body: JSON.stringify(data), mode: 'same-origin',
    credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    signal: AbortSignal.timeout(15000)
  })
  const result = await response.json()
  if (version !== revision) throw new Error('session changed')
  if (!response.ok) throw Object.assign(new Error(), {status: response.status, path})
  return result
}
async function run(action) {
  if (busy) return
  const version = revision
  busy = true
  controls()
  message('正在处理…')
  try {
    await action()
  } catch (error) {
    if (version !== revision) return
    if (error.status === 401 && error.path === '/auth/login') {
      el('password').value = ''
      message('用户名或密码不正确，请重试。', true)
    } else if (error.status === 401 || error.status === 403) {
      reset()
      if (error.path !== '/auth/me') message('账号已切换或登录已过期，请重新登录。', true)
    } else {
      const errors = {
        400: '请检查用户名和输入内容。',
        409: '用户名已被使用，请换一个或直接登录。',
        413: '文本超过容量，请缩短后再保存。',
        429: '操作过于频繁，请稍后重试。'
      }
      message(errors[error.status] || '未能确认请求结果，请检查网络后重试。', true)
    }
  } finally {
    busy = false
    controls()
  }
}

function markSaved(updated) {
  saved = note.value
  loaded = true
  el('modified').textContent = updated ? '已保存 ' + new Date(updated).toLocaleString('zh-CN') : '还没有保存过文本'
}
async function read() {
  const data = await request('/state')
  note.value = data?.value ?? ''
  markSaved(data?.updated)
  message()
}
async function enter() {
  el('issued').value = ''
  el('newUser').textContent = ''
  el('owner').textContent = user
  show('editor')
  message('正在读取文本…')
  await read()
}
function start() {
  show('retry')
  run(async () => {
    const me = await request('/auth/me')
    user = me.username
    await enter()
  })
}
el('retry').onclick = start
el('signin').onclick = () => mode(false)
el('signup').onclick = () => mode(true)
el('credentials').onsubmit = event => {
  event.preventDefault()
  run(async () => {
    const body = {username: el('username').value}
    if (!registering) body.password = el('password').value
    const result = await request(registering ? '/auth/register' : '/auth/login', 'POST', body)
    user = result.username
    el('credentials').reset()
    tabs?.postMessage('changed')
    if (registering) {
      el('newUser').textContent = user
      el('issued').value = result.password
      show('backup')
    } else {
      await enter()
    }
  })
}
el('copy').onclick = async () => {
  const version = revision
  try {
    await navigator.clipboard.writeText(el('issued').value)
    if (version === revision) message('密码已复制，请保存到密码管理器。')
  } catch {
    if (version !== revision) return
    el('issued').focus()
    el('issued').select()
    message('浏览器未允许复制，请手动复制选中的密码。', true)
  }
}
el('continue').onclick = () => run(enter)
note.oninput = () => {
  controls()
  message()
}
el('save').onclick = () => run(async () => {
  const result = await request('/state', 'PUT', {value: note.value})
  markSaved(result.updated)
  message('已保存到当前账号。')
})
function canDiscard() {
  return !dirty() || confirm('当前修改还未保存，确定放弃修改吗？')
}
el('refresh').onclick = () => {
  if (canDiscard()) run(read)
}
el('logout').onclick = () => {
  if (!canDiscard()) return
  run(async () => {
    await request('/auth/logout', 'POST', {})
    reset()
    tabs?.postMessage('changed')
    message('已退出登录。')
  })
}
if (tabs) tabs.onmessage = () => {
  reset()
  message('其他标签页已更改登录状态，请刷新页面。', true)
}
window.addEventListener('beforeunload', event => {
  if (dirty() || el('issued').value) {
    event.preventDefault()
    event.returnValue = true
  }
})
window.addEventListener('pagehide', reset)
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload()
})
start()
