'use strict'
const form=document.getElementById('receive')
const pass=document.getElementById('pass')
const action=document.getElementById('submit')
const notice=document.getElementById('notice')
const fragment=location.hash.slice(1)
window.addEventListener('hashchange',()=>location.reload())
try {
  pass.required=Vault.needsPassword(fragment)
  document.getElementById('unlockFields').hidden=!pass.required
  action.disabled=false
} catch { notice.textContent='链接不完整，请向分享者索取包含 # 后内容的完整链接。' }
form.addEventListener('submit',async event=>{
  event.preventDefault()
  if (action.disabled) return
  const length=Array.from(pass.value).length
  if (pass.required && (length<8 || length>128)) {
    notice.textContent='分享密码应为 8–128 个字符。'
    return
  }
  action.disabled=pass.disabled=true
  notice.textContent='正在验证链接并解密…'
  try {
    const {name,buffer}=await Vault.receive(fragment,pass.value)
    const url=URL.createObjectURL(new Blob([buffer],{type:'application/octet-stream'}))
    const a=document.createElement('a')
    a.href=url
    a.download=name
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(()=>URL.revokeObjectURL(url),10000)
    notice.textContent='已请求保存「'+name+'」 · '+buffer.byteLength.toLocaleString()+' 字节'
  } catch (e) {
    notice.textContent=e.status===429?'尝试过于频繁，请稍后重试。':
      e.status===403?'分享密码不正确或链接不完整。':
      [404,410].includes(e.status)?'链接已过期、已撤销或文件不存在。':'下载或解密失败，请检查链接和网络。'
  } finally {
    pass.value=''
    action.disabled=pass.disabled=false
  }
})
