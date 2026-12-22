'use strict'

const el = id => document.getElementById(id)
const note = el('note')
const tabs = 'BroadcastChannel' in window ? new BroadcastChannel('spinor-lite-auth') : null
const bytes = new TextEncoder()
const step = 128 * 1024
const limit = 1024 * 1024
const number = new Intl.NumberFormat('zh-CN')
let storage = null
let measureTimer
let registering = false
let user = ''
let busy = false
let loaded = false
let saved = ''
let revision = 0
let items = []
let usage = null
let directory = null
const dialog = el('operation')
const fileList = el('fileList')
let operation = null
let trash = []
let vaultID = null
let unlocked = null
let pendingUnlock = null
let shareItem = null
const keyDialog = el('vaultDialog')
const shareDialog = el('shareDialog')
const trashList = el('trashList')
const assertCurrent = version => {
  if (revision !== version || !user) throw new Error('session changed')
}

function message(text = '', error = false) {
  el('notice').textContent = text
  el('notice').classList.toggle('error', error)
}
function dirty() {
  return loaded && note.value !== saved
}
function measure() {
  clearTimeout(measureTimer)
  const changed = dirty()
  const current = changed ? null : storage
  const length = current?.bytes ?? bytes.encode(note.value).length
  const total = length + (usage?.fileBytes ?? 0)
  const capacity = Math.min(limit, Math.max(1, Math.ceil(total / step)) * step)
  const over = total > limit
  el('draft').hidden = !changed
  const cap = capacity === limit ? '1 MiB' : capacity / 1024 + ' KiB'
  const summary = over ? '，超出 ' + number.format(total - limit) + ' 字节'
    : '，合计 ' + number.format(total) + ' 字节 / ' + cap
  el('size').textContent = '文本 ' + number.format(length) + ' 字节' + summary
  el('meter').max = capacity
  el('meter').value = Math.min(total, capacity)
  el('size').classList.toggle('error', over)
  el('meter').classList.toggle('error', over)
  el('save').disabled = busy || !changed || over
  return changed && !over
}

function saving({bytes, storedBytes}) {
  const percent = bytes ? 100 * (bytes - storedBytes) / bytes : 0
  return percent === 0 ? '0%' : percent < 0.1 ? '不足 0.1%' :
    percent > 99.9 ? '超过 99.9%' : percent.toFixed(1) + '%'
}
function describeStorage(info) {
  if (!info) return ''
  const {storedBytes, encoding} = info
  const format = encoding === 'gzip' ? 'gzip 压缩后 ' : '原样存储 '
  return '上次保存的文本负载 · ' + format + number.format(storedBytes) +
    ' 字节，节省 ' + saving(info) + '（不含加密元数据和数据库开销）'
}

function controls() {
  document.querySelectorAll('button').forEach(button => { button.disabled = busy })
  for (const id of ['filePicker','search','sort','opName','targetFolder']) el(id).disabled = busy
  for (const id of ['keySaved','recoveryKey','shareDuration','shareMinutes','sharePassword']) el(id).disabled = busy
  el('emptyTrash').disabled = busy || !trash.length
  el('unlock').disabled = busy || (!el('keySetup').hidden && !el('keySaved').checked)
  el('opName').required = !el('naming').hidden
  el('username').readOnly = el('password').readOnly = busy
  note.readOnly = busy || !loaded
  measure()
}
function show(view) {
  const signedIn = view === 'editor' || view === 'drive' || view === 'trash'
  for (const id of ['auth', 'backup', 'editor', 'drive', 'trash', 'retry']) el(id).hidden = id !== view
  el('logout').hidden = el('space').hidden = !signedIn
  el('driveTab').setAttribute('aria-pressed', String(view === 'drive'))
  el('trashTab').setAttribute('aria-pressed', String(view === 'trash'))
  el('noteTab').setAttribute('aria-pressed', String(view === 'editor'))
  document.querySelector('main').classList.toggle('wide', signedIn)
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
  storage = null
  el('storage').textContent = ''
  loaded = false
  clearDrive()
  mode(false)
  show('auth')
}

// If a second tab changes accounts, discard replies from the previous session.
async function request(path, method = 'GET', data, extraHeaders = {}) {
  const version = revision
  const auth = path.startsWith('/auth/')
  const headers = {...extraHeaders}
  if (!auth || path === '/auth/logout') headers['X-Spinor-User'] = user
  let body = data
  if (data instanceof Blob) headers['Content-Type'] = 'application/octet-stream'
  else if (data !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(data)
  }
  const response = await fetch(path, {
    method, headers, body, mode: 'same-origin',
    credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    signal: AbortSignal.timeout(auth ? 15000 : 90000)
  })
  const binary = response.ok && method === 'GET' && path.startsWith('/files/')
  const result = binary ? await response.arrayBuffer() : await response.json().catch(() => undefined)
  if (version !== revision) throw new Error('session changed')
  if (!response.ok) throw Object.assign(new Error(), {status:response.status, code:result?.error, path})
  if (result === undefined) throw new Error('invalid response')
  return result
}
function failure(error) {
  const codes = {
    name_taken: '当前目录已有同名项目，请更换名称。',
    folder_not_empty: '只能删除空文件夹，请先移走其中的内容。',
    item_limit: '已达到项目数量上限，请检查回收站和文件列表。',
    vault_mismatch: '密钥不匹配，请刷新页面并输入正确的恢复密钥。',
    encryption_required: '必须加密上传，请刷新页面并使用正确的恢复密钥。',
    crypto_unavailable: '浏览器暂时无法加密，请使用支持 WebCrypto 的浏览器并刷新。',
    invalid_key: '恢复密钥不正确，请检查后再试。',
    cannot_decrypt: '无法解密，请检查恢复密钥和文件完整性。',
    cannot_encrypt: '本机加密失败，文件未上传。',
    share_failed: '无法生成分享，请检查恢复密钥和密码。',
    invalid_name: '名称无效，请勿使用斜杠、控制字符或超长名称。',
    invalid_parent: '目标文件夹无效，请刷新后重试。'
  }
  const statuses = {
    400: '请检查用户名和输入内容。',
    404: '没有找到该项目，请刷新文件列表。',
    409: '项目发生变化，请刷新后重试。',
    413: '超出共享容量，请缩小内容或先释放空间。',
    429: '操作过于频繁，请稍后重试。'
  }
  if (error.path === '/auth/register' && error.status === 409) return '用户名已被使用，请换一个或直接登录。'
  return codes[error.code] || statuses[error.status] || '未能确认请求结果，请检查网络后重试。'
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
      const feedback = keyDialog.open ? 'keyMessage' : shareDialog.open ? 'shareMessage' : dialog.open ? 'opMessage' : null
      if (feedback) {
        el(feedback).textContent = failure(error)
        message()
      } else message(failure(error), true)
    }
  } finally {
    busy = false
    controls()
  }
}

function markSaved(updated, info) {
  saved = note.value
  storage = info ?? null
  el('storage').textContent = describeStorage(storage)
  loaded = true
  el('modified').textContent = updated ? '已保存 ' + new Date(updated).toLocaleString('zh-CN') : '还没有保存过文本'
}
async function read() {
  message('正在读取文本，请稍候…')
  const data = await request('/state')
  note.value = data?.value ?? ''
  markSaved(data?.updated, data?.storage)
  message()
}
async function enter() {
  el('issued').value = ''
  el('newUser').textContent = ''
  el('owner').textContent = user
  show('drive')
  await refreshDrive()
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
// Large multiline pastes can spend seconds in Chromium's rich editing path.
// Replace the plain-text selection once and keep the byte counter in sync.
function insertLargeText(event, text) {
  if (note.readOnly || !event.cancelable || !text || text.length < 16384) return
  event.preventDefault()
  note.setRangeText(text, note.selectionStart, note.selectionEnd, 'end')
  note.dispatchEvent(new Event('input',{bubbles:true}))
}
note.addEventListener('paste', event => insertLargeText(event,event.clipboardData?.getData('text/plain')))
note.addEventListener('beforeinput', event => {
  if (!event.isComposing && event.inputType === 'insertText') insertLargeText(event,event.data)
})
note.oninput = () => {
  message()
  // Avoid re-encoding a large document on every keystroke.
  clearTimeout(measureTimer)
  if (note.textLength < 32768) measure()
  else measureTimer = setTimeout(measure, 120)
}
el('save').onclick = () => {
  if (!measure()) return
  run(async () => {
    message('正在保存，请保持页面打开…')
    const result = await request('/state', 'PUT', {value: note.value})
    if (result.usage) renderQuota(result.usage)
    markSaved(result.updated, result.storage)
    message('已保存到当前账号。')
  })
}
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
  if (dirty() || el('issued').value || el('newKey').value || el('shareLink').value) {
    event.preventDefault()
    event.returnValue = true
  }
})
window.addEventListener('pagehide', reset)
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload()
})

// Keep the directory tree in memory only. Never use a file name as markup or a URL.
const collator = new Intl.Collator('zh-CN', {numeric:true})
const date = new Intl.DateTimeFormat('zh-CN',{dateStyle:'short',timeStyle:'short',hour12:false})
const folder = item => item.kind === 'folder'
const urlFor = item => '/files/' + encodeURIComponent(item.id)
function node(tag, text, className) {
  const element = document.createElement(tag)
  if (text !== undefined) element.textContent = text
  if (className) element.className = className
  return element
}
function button(label, click, className) {
  const control = node('button', label, className)
  control.type = 'button'
  control.onclick = click
  control.disabled = busy
  return control
}
function icon(isFolder) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns,'svg')
  const shape = document.createElementNS(ns,'path')
  svg.setAttribute('width','30')
  svg.setAttribute('height','30')
  svg.setAttribute('viewBox','0 0 24 24')
  svg.setAttribute('aria-hidden','true')
  shape.setAttribute('d',isFolder ? 'M2 6Q2 4 4 4H9L12 7H20Q22 7 22 9V18Q22 20 20 20H4Q2 20 2 18ZM2 10H22' :
    'M5 2H14L19 7V22H5ZM14 2V7H19M8 12H16M8 16H14')
  shape.setAttribute('stroke','currentColor')
  shape.setAttribute('stroke-width','1.5')
  shape.setAttribute('stroke-linejoin','round')
  shape.setAttribute('fill','none')
  svg.append(shape)
  return svg
}
function clearReport() {
  el('failures').hidden = true
  el('failedNames').replaceChildren()
  el('failedCount').textContent = ''
}
function clearDrive() {
  if (dialog.open) dialog.close()
  operation = directory = usage = null
  items = []
  trash = []
  unlocked = vaultID = null
  closeKey()
  closeSharing()
  trashList.replaceChildren()
  el('trashCount').textContent = el('vaultState').textContent = ''
  el('vaultAction').hidden = true
  fileList.replaceChildren()
  el('targetFolder').replaceChildren()
  el('breadcrumbs').replaceChildren()
  el('quota').hidden = true
  el('driveMeter').value = 0
  el('search').value = el('opName').value = el('filePicker').value = ''
  el('sort').value = 'name'
  el('dropZone').classList.remove('hover')
  for (const id of ['opItem','opMessage','matchCount','empty','used','itemCount','breakdown','compressed']) el(id).textContent = ''
  clearReport()
}
function renderQuota(next) {
  usage = next
  el('quota').hidden = false
  el('used').textContent = '已用 ' + number.format(next.bytes) + ' 字节 / ' + (next.capacity === limit ? '1 MiB' : next.capacity/1024 + ' KiB')
  el('itemCount').textContent = '网盘项目 ' + (items.length + trash.length) + ' / ' + next.maxItems + '，含回收站 ' + trash.length + ' 项'
  el('driveMeter').max = next.capacity
  el('driveMeter').value = next.bytes
  const deleted = trash.reduce((sum, item)=>sum+item.bytes,0)
  el('breakdown').textContent = '文件 ' + number.format(next.fileBytes) + ' 字节（含回收站 ' + number.format(deleted) + ' 字节）· 文本 ' + number.format(next.noteBytes) +
    ' 字节 · 按原始大小每 128 KiB 自动扩缩，上限 1 MiB'
  el('compressed').textContent = '存储负载 ' + number.format(next.storedBytes) + ' 字节，节省 ' + saving(next) + '（不含加密元数据和数据库开销）'
}
function applyListing(result) {
  items = result.items
  trash = result.trash ?? []
  vaultID = result.vault ?? null
  if (unlocked && unlocked.id !== vaultID) unlocked = null
  describeVault()
  if (directory && !items.some(x=>x.id===directory && folder(x))) directory = null
  renderQuota(result.usage)
}
function pathTo(id) {
  const parts = []
  while (id && parts.length < items.length) {
    const item = items.find(x=>x.id===id)
    if (!item) break
    parts.unshift(item)
    id = item.parent
  }
  return parts
}
function navigate(id) {
  directory = id
  el('search').value = ''
  message()
  clearReport()
  renderFiles()
}
function renderPath() {
  const crumbs = el('breadcrumbs')
  crumbs.replaceChildren()
  el('backFolder').hidden = !directory
  for (const {id,name} of [{id:null,name:'全部文件'},...pathTo(directory)]) {
    if (id) crumbs.append(' / ')
    const part = button(name, () => navigate(id))
    part.title = name
    if (id === directory) part.setAttribute('aria-current','location')
    crumbs.append(part)
  }
  crumbs.scrollLeft = crumbs.scrollWidth
}
function row(item) {
  const line = node('li')
  const entry = node('div',undefined,folder(item) ? 'entry folder' : 'entry')
  const meta = node('div')
  const title = folder(item) ? button(item.name,()=>navigate(item.id)) : node('strong',item.name)
  const size = folder(item) ? items.filter(x=>x.parent===item.id).length + ' 项' :
    number.format(item.bytes) + ' 字节' + (item.encoding==='gzip' ? ' · gzip 后 ' + number.format(item.storedBytes) + ' 字节' : '')
  meta.append(title,node('p',size + ' · ' + date.format(item.updated),'hint'))
  if (!folder(item)) {
    meta.append(node('p',item.seal ? '端到端加密' : '旧版明文文件，重新上传后可分享',item.seal ? 'hint shared' : 'hint legacy'))
    if (item.share) {
      const expired = item.share.expires <= Date.now()
      const status = item.share.protected ? '密码分享' : '链接分享'
      meta.append(node('p',expired ? '分享已过期' : status + ' · ' + date.format(item.share.expires) + ' 到期','hint'))
    }
  }
  entry.append(icon(folder(item)),meta)
  const actions = node('div',undefined,'fileActions')
  if (!folder(item)) {
    actions.append(button('下载',()=>item.seal ? withKey(()=>download(item)) : run(()=>download(item)),'download'))
    if (item.seal) actions.append(button('分享',()=>withKey(()=>openSharing(item)),'download'))
    if (item.share && item.share.expires > Date.now()) actions.append(button('取消分享',()=>edit('revoke',item)))
  }
  actions.append(button('重命名',()=>edit('rename',item)), button('移动',()=>edit('move',item)),
    button('删除',()=>edit('delete',item),'remove'))
  line.append(entry,actions)
  return line
}
function renderFiles() {
  renderTrash()
  renderPath()
  const query = el('search').value.trim().toLowerCase()
  const sort = el('sort').value
  const found = items.filter(x=>x.parent===directory && x.name.toLowerCase().includes(query))
  found.sort((a,b)=>{
    const order = sort==='new' ? b.updated-a.updated : sort==='big' ? b.bytes-a.bytes : sort==='small' ? a.bytes-b.bytes : 0
    return Number(folder(b))-Number(folder(a)) || order || collator.compare(a.name,b.name)
  })
  fileList.replaceChildren(...found.map(row))
  el('matchCount').textContent = found.length + ' 项'
  el('empty').hidden = !!found.length
  el('empty').textContent = query ? '没有匹配的项目。' : '这里还没有文件，上传文件或新建文件夹吧。'
}
async function refreshDrive() {
  message('正在读取网盘…')
  applyListing(await request('/files'))
  renderFiles()
  message()
}
async function download(item) {
  message('正在下载…')
  const version = revision
  let content = await request(urlFor(item))
  if (item.seal) {
    message('正在本机解密…')
    try { content = await window.Vault.decrypt(content,item.seal,unlocked.key) }
    catch { throw {code:'cannot_decrypt'} }
    assertCurrent(version)
  }
  const url = URL.createObjectURL(new Blob([content],{type:'application/octet-stream'}))
  const anchor = node('a')
  anchor.download = item.name
  anchor.href = url
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(()=>URL.revokeObjectURL(url),10000)
  message('已请求浏览器保存文件。')
}
function validName(name) {
  return name.trim() && name!=='.' && name!=='..' && !/[\/\\\u0000-\u001f\u007f]/.test(name) && bytes.encode(name).length <= 255
}
function edit(type,item) {
  if (busy) return
  message()
  const isDelete = type === 'delete'
  operation = {type,item}
  const titles = {
    create:'新建文件夹',rename:'重命名',move:'移动到文件夹',delete:'移入回收站',
    restore:'恢复项目',purge:'永久删除',empty:'清空回收站',revoke:'取消分享'
  }
  const warnings = {
    delete:'移入回收站后保留约 30 天，仍占用空间，现有分享链接将立即失效。',
    purge:'永久删除后无法恢复。',
    empty:'回收站中的全部项目都会被永久删除，无法恢复。',
    revoke:'现有链接将立即失效，已下载的副本无法收回。'
  }
  const dangerous = !!warnings[type]
  el('opTitle').textContent = titles[type]
  el('opItem').textContent = item?.name ?? (type==='empty' ? '当前共 ' + trash.length + ' 项' : '')
  el('naming').hidden = !['create','rename','restore'].includes(type)
  el('moving').hidden = type!=='move'
  el('opName').required = !el('naming').hidden
  el('opName').value = type==='rename' || type==='restore' ? item.name : ''
  el('opConfirm').textContent = dangerous ? titles[type] : '确定'
  el('opConfirm').classList.toggle('danger',dangerous)
  el('opMessage').textContent = warnings[type] || ''
  if (type==='restore') {
    const found = items.find(x=>x.id===item.parent && folder(x))
    el('opMessage').textContent = '恢复到' + (found ? '「'+found.name+'」' : '根目录') + '，可改名避免重复。'
  }
  if (type==='move') {
    const choices = items.filter(folder).map(x=>pathTo(x.id)).filter(path=>!path.some(x=>x.id===item.id))
      .map(path=>({id:path.at(-1).id, name:'全部文件 / '+path.map(x=>x.name).join(' / ')}))
      .sort((a,b)=>collator.compare(a.name,b.name))
    choices.unshift({id:null,name:'全部文件'})
    const options = choices.filter(x=>x.id!==directory).map(x=>new Option(x.name,x.id ?? ''))
    el('targetFolder').replaceChildren(...options)
    if (!options.length) el('opMessage').textContent = '请先创建其他文件夹。'
    el('opConfirm').disabled = !options.length
  } else {
    const blocked = isDelete && folder(item) && items.some(x=>x.parent===item.id)
    if (blocked) el('opMessage').textContent = '只能删除空文件夹，请先移走其中的内容。'
    el('opConfirm').disabled = blocked
  }
  dialog.showModal()
  if (!el('naming').hidden) el('opName').select()
}
el('opForm').onsubmit = event => {
  event.preventDefault()
  if (busy || !operation || el('opConfirm').disabled) return
  const {type,item} = operation
  const name = el('opName').value.trim()
  if (!el('naming').hidden && !validName(name)) {
    el('opMessage').textContent = '请输入有效名称，最多 255 个 UTF-8 字节，不可包含斜杠。'
    return
  }
  const parent = el('targetFolder').value || null
  run(async()=>{
    el('opMessage').textContent = '正在处理…'
    const trashUrl = item && '/trash/' + encodeURIComponent(item.id)
    const execute = {
      create:()=>request('/folders','POST',{name,parent:directory}),
      delete:()=>request(urlFor(item),'DELETE'),
      restore:()=>request(trashUrl+'/restore','POST',name===item.name ? {} : {name}),
      purge:()=>request(trashUrl,'DELETE'),
      empty:()=>request('/trash','DELETE'),
      revoke:()=>request(urlFor(item)+'/share','DELETE'),
      rename:()=>request(urlFor(item),'PATCH',{name}),
      move:()=>request(urlFor(item),'PATCH',{parent})
    }
    const result = await execute[type]()
    dialog.close()
    el('search').value = ''
    applyListing(result)
    renderFiles()
    message({create:'已新建文件夹。',rename:'已重命名。',move:'已移动。',delete:'已移入回收站。',
      restore:'已恢复。',purge:'已永久删除。',empty:'回收站已清空。',revoke:'分享已取消。'}[type])
  })
}
dialog.oncancel = event => { if (busy) event.preventDefault() }
dialog.onclose = () => { if (!dialog.open) operation = null }
el('opCancel').onclick = () => dialog.close()
el('newFolder').onclick = () => edit('create')
el('backFolder').onclick = () => navigate(items.find(x=>x.id===directory)?.parent ?? null)
el('search').oninput = el('sort').onchange = renderFiles
el('refreshFiles').onclick = () => run(refreshDrive)
el('driveTab').onclick = () => {
  show('drive')
  run(refreshDrive)
}
el('noteTab').onclick = () => {
  show('editor')
  if (!loaded) run(read)
}

// Serialize writes so each response includes the latest account quota and listing.
function upload(files) {
  if (busy || !user || el('drive').hidden || !files.length) return
  const version = revision
  withKey(async()=>{
    clearReport()
    el('search').value = ''
    let count = 0
    const errors = []
    for (const [index,file] of files.entries()) {
      message('正在上传 ' + (index+1) + ' / ' + files.length + ' · ' + file.name)
      if (!validName(file.name) || file.size > limit) {
        errors.push(file.name + '：' + (file.size > limit ? '文件大于 1 MiB。' : '文件名无效或过长。'))
        continue
      }
      try {
        let encrypted
        try { encrypted = await window.Vault.encrypt(file,unlocked.key) }
        catch { throw {code:'cannot_encrypt'} }
        assertCurrent(version)
        if (!encrypted?.seal || !(encrypted.blob instanceof Blob)) throw {code:'cannot_encrypt'}
        const headers = {'X-File-Name':encodeURIComponent(file.name),'X-File-Seal':encrypted.seal,
          'X-Vault-ID':unlocked.id,'X-Original-Size':String(file.size)}
        if (directory) headers['X-Parent-Id'] = directory
        applyListing(await request('/files','POST',encrypted.blob,headers))
        count++
      } catch (error) {
        if (revision !== version || error.status === 401 || error.status === 403) throw error
        errors.push(file.name + '：' + failure(error))
        if (![400,409,413].includes(error.status) || ['item_limit','vault_mismatch','encryption_required'].includes(error.code)) break
      }
    }
    if (errors.length) {
      el('failedCount').textContent = errors.length + ' 项未确认成功，查看原因'
      el('failedNames').replaceChildren(...errors.map(text=>node('li',text)))
      el('failures').hidden = false
      el('failures').open = true
    }
    const skipped = files.length-count-errors.length
    renderFiles()
    message('已上传 ' + count + ' / ' + files.length + ' 个文件。' + (skipped ? '另有 '+skipped+' 项未尝试。' : ''),errors.length>0)
  }, true)
}
el('upload').onclick = () => el('filePicker').click()
el('filePicker').onchange = event => {
  const files = Array.from(event.target.files)
  event.target.value = ''
  upload(files)
}
const drop = el('dropZone')
drop.ondragover = event => {
  event.preventDefault()
  if (!busy) drop.classList.add('hover')
}
drop.ondragleave = event => {
  if (!drop.contains(event.relatedTarget)) drop.classList.remove('hover')
}
drop.ondrop = event => {
  event.preventDefault()
  drop.classList.remove('hover')
  if (busy) return
  if (Array.from(event.dataTransfer.items).some(item=>item.webkitGetAsEntry?.()?.isDirectory)) {
    message('请拖放文件。上传整个文件夹暂不支持。',true)
    return
  }
  upload(Array.from(event.dataTransfer.files))
}
for (const name of ['dragover','drop']) window.addEventListener(name,event=>{
  if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
})

function renderTrash() {
  const size = trash.reduce((sum,item)=>sum + item.bytes,0)
  el('trashCount').textContent = '共 ' + trash.length + ' 项 · ' + number.format(size) + ' 字节'
  el('trashEmpty').hidden = !!trash.length
  el('emptyTrash').disabled = busy || !trash.length
  const removed = [...trash].sort((a,b)=>b.deletedAt-a.deletedAt)
  trashList.replaceChildren(...removed.map(item=>{
    const line = node('li')
    const entry = node('div',undefined,folder(item) ? 'entry folder' : 'entry')
    const meta = node('div')
    const description = folder(item) ? '文件夹' : number.format(item.bytes)+' 字节'+(item.seal ? ' · 已加密' : '')
    meta.append(node('strong',item.name),node('p',description+' · '+date.format(item.deletedAt)+' 删除','hint'),
      node('p',date.format(item.purgeAt)+' 永久清除','hint legacy'))
    entry.append(icon(folder(item)),meta)
    const actions = node('div',undefined,'fileActions')
    actions.append(button('恢复',()=>edit('restore',item),'download'),button('永久删除',()=>edit('purge',item),'remove'))
    line.append(entry,actions)
    return line
  }))
}
el('trashTab').onclick = () => {
  show('trash')
  run(refreshDrive)
}
el('refreshTrash').onclick = () => run(refreshDrive)
el('emptyTrash').onclick = () => edit('empty')

// Only a fingerprint goes to the service. The key is discarded on lock or session change.
function describeVault() {
  el('vaultState').textContent = unlocked ? '本页已解锁' : vaultID ? '加密文件已锁定' : '文件内容端到端加密'
  el('vaultAction').hidden = !vaultID && !unlocked
  el('vaultAction').textContent = unlocked ? '锁定' : '解锁'
}
function closeKey() {
  if (keyDialog.open) keyDialog.close()
  pendingUnlock = null
  el('keyMessage').textContent = el('newKey').value = el('recoveryKey').value = ''
  el('keySaved').checked = false
}
function withKey(action,allowCreate=false) {
  if (busy || !user || keyDialog.open || shareDialog.open) return
  if (!window.Vault) return message(failure({code:'crypto_unavailable'}),true)
  if (!usage || (!vaultID && !allowCreate && !unlocked)) return message('请先刷新网盘，确认加密设置后重试。',true)
  if (unlocked) return run(action)
  message()
  const setup = !vaultID
  pendingUnlock = {action,setup,version:revision}
  el('keyEntry').hidden = setup
  el('keySetup').hidden = !setup
  el('keySaved').required = setup
  el('recoveryKey').required = !setup
  el('keySaved').checked = false
  el('recoveryKey').value = ''
  try { el('newKey').value = setup ? window.Vault.createKey() : '' }
  catch {
    closeKey()
    return message(failure({code:'crypto_unavailable'}),true)
  }
  el('vaultTitle').textContent = setup ? '保存独立恢复密钥' : '解锁加密文件'
  el('unlock').textContent = setup ? '继续上传' : '解锁'
  el('unlock').disabled = setup
  keyDialog.showModal()
  if (!setup) el('recoveryKey').focus()
}
el('vaultAction').onclick = () => {
  if (unlocked) {
    unlocked = null
    describeVault()
    message('当前页面已锁定，密钥已从页面移除。')
  } else withKey(()=>message('已在当前页面解锁。'))
}
keyDialog.oncancel = event => {
  event.preventDefault()
  if (!busy) closeKey()
}
el('cancelKey').onclick = closeKey
el('keySaved').onchange = () => { el('unlock').disabled = !el('keySaved').checked }
el('vaultForm').onsubmit = event => {
  event.preventDefault()
  if (!pendingUnlock || busy) return
  const {action,setup,version} = pendingUnlock
  if (version !== revision || (setup && !el('keySaved').checked)) return
  run(async()=>{
    const key = setup ? el('newKey').value : el('recoveryKey').value.trim()
    let id
    try { id = await window.Vault.fingerprint(key) }
    catch { throw {code:'invalid_key'} }
    assertCurrent(version)
    if (!id || (vaultID && vaultID !== id)) throw {code:'invalid_key'}
    unlocked = {key,id}
    closeKey()
    describeVault()
    await action()
  })
}
async function copyField(id, feedback) {
  const version = revision
  const field = el(id)
  const value = field.value
  if (!value) return
  let copied = false
  try {
    await navigator.clipboard.writeText(value)
    copied = true
  } catch {}
  if (version !== revision || field.value !== value) return
  if (!copied) {
    field.focus()
    field.select()
  }
  el(feedback).textContent = copied ? '已复制，请妥善保管。' : '请手动复制已选中的内容。'
}
el('copyKey').onclick = () => copyField('newKey','keyMessage')

function closeSharing() {
  if (shareDialog.open) shareDialog.close()
  shareItem = null
  el('sharePassword').value = el('shareLink').value = ''
  el('shareItem').textContent = el('shareExpiry').textContent = el('shareMessage').textContent = ''
}
function openSharing(item) {
  shareItem = item
  message()
  el('shareItem').textContent = item.name
  el('shareTitle').textContent = '分享文件'
  el('replaceHint').hidden = !item.share || item.share.expires <= Date.now()
  el('createShare').textContent = el('replaceHint').hidden ? '生成链接' : '替换旧链接'
  el('shareForm').hidden = false
  el('shareResult').hidden = true
  el('shareDuration').value = '86400'
  el('shareMinutes').value = ''
  el('shareDuration').onchange()
  shareDialog.showModal()
}
el('shareDuration').onchange = () => {
  const custom = el('shareDuration').value === 'custom'
  el('customTime').hidden = !custom
  el('shareMinutes').required = custom
  if (!custom) el('shareMinutes').value = ''
}
shareDialog.oncancel = event => {
  event.preventDefault()
  if (!busy) closeSharing()
}
el('cancelShare').onclick = el('closeShare').onclick = closeSharing
el('copyShare').onclick = () => copyField('shareLink','shareMessage')
el('shareForm').onsubmit = event => {
  event.preventDefault()
  if (busy || !shareItem || !unlocked || el('shareForm').hidden) return
  const item = shareItem
  const version = revision
  const password = el('sharePassword').value
  const length = Array.from(password).length
  const duration = el('shareDuration').value
  const seconds = duration==='custom' ? Number(el('shareMinutes').value)*60 : Number(duration)
  if (!Number.isInteger(seconds) || seconds < 60 || seconds > 2592000) {
    el('shareMessage').textContent = '请设置 1 分钟至 30 天的有效期。'
    return
  }
  if (length && (length < 8 || length > 128 || password === unlocked.key)) {
    el('shareMessage').textContent = '请使用 8–128 个字符的独立密码，不能使用恢复密钥。'
    return
  }
  run(async()=>{
    el('shareMessage').textContent = '正在本机准备加密分享…'
    let packet
    try { packet = await window.Vault.share(item.seal,unlocked.key,password) }
    catch { throw {code:'share_failed'} }
    assertCurrent(version)
    const result = await request(urlFor(item)+'/share','POST',{...packet.body,seconds})
    el('shareLink').value = packet.link(result.locator)
    el('sharePassword').value = ''
    el('shareMessage').textContent = ''
    el('shareTitle').textContent = '分享链接已生成'
    el('shareForm').hidden = true
    el('shareResult').hidden = false
    el('shareExpiry').textContent = new Date(result.expires).toLocaleString('zh-CN') + ' 到期 · ' +
      (password ? '需要分享密码' : '获得完整链接即可下载')
    item.share = {expires:result.expires,protected:!!password}
    renderFiles()
    message()
  })
}

start()
