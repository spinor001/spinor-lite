# Spinor Lite

[服务状态](https://spinor001.github.io/spinor-lite/) · GitHub Pages + Cloudflare Workers + D1 + SQLite Durable Objects

[我的网盘](https://api.spinor4d.com/app/) · [公网健康检查](https://api.spinor4d.com/health)

## 注册登录

打开个人空间，使用 3–32 位字母、数字、下划线注册，英文字母不区分大小写。注册时服务器生成 256 位随机密码，请立即存入密码管理器。密码只返回一次，目前无法找回。不接受自选密码。每个账号拥有独立网盘，并保留一条可编辑的私人文本。登录密码与文件恢复密钥相互独立，请分别保存。

## 使用网盘

登录后可多选或拖放文件到当前目录。支持下载、搜索当前目录、按名称、修改时间或大小排序、新建文件夹、重命名、移动和删除。支持单文件限时分享，可在「我的网盘」「私人文本」和「回收站」之间切换。暂不支持上传或分享整个文件夹。

- 每个账号最多 256 个文件和文件夹。文件名最多 255 个 UTF-8 字节，不接受斜杠和控制字符。同一文件夹内禁止重名，重名不会覆盖原文件。
- 多文件逐个上传。某个文件失败时，之前成功的文件会保留。批量写入触发限流后请等待一分钟，刷新列表并只重试未成功的项目。
- 删除文件或空文件夹时会要求确认，随后转入回收站并立即撤销该文件的分享。回收站计入容量和项目总数，保留 30 天。后台闹钟按最早到期时间清理，若闹钟延迟，访问网盘时会再次检查。永久删除或清空后，应用内无法恢复。
- 恢复时可改名。原目录不存在时恢复到根目录。恢复不会让旧分享重新生效。请另存重要文件，网盘不扫描文件内容。

## 加密与分享

首次从网页上传文件时，浏览器会生成以 `SL1.` 开头的独立恢复密钥。请存入密码管理器，勾选已保存后再上传。刷新、锁定、退出或换设备后需重新输入。**密钥只显示一次。遗失后，服务器无法找回密钥或解密文件。** 锁定只清除页面中的解密密钥，登录状态仍允许管理、删除文件。使用公共电脑时请退出登录。

网页新上传的文件在本机按需 gzip 压缩，再通过 Web Crypto 使用每文件独立的 AES-256-GCM 密钥和随机 IV 加密。恢复密钥只在页面中解封文件密钥。服务端保存密钥指纹、加密后的文件密钥和文件密文。文件名、目录、大小、时间、账号信息与「私人文本」不在端到端加密范围内。旧文件会标记为明文，需下载并用网页重新上传才可加密分享。请先确认新副本能成功解密，再按需清理旧副本及回收站。

选择文件旁的「分享」，设置 1 分钟至 30 天的有效期，默认 1 天。可设置独立的 8–128 字符密码。完整链接仅显示一次。接收者用浏览器打开即可下载，无需注册。不设密码时，完整链接即为下载凭据。请通过不同渠道发送链接和密码，注意浏览器历史与剪贴板。每个文件同时只保留一个链接，重新生成会替换旧链接。取消分享、删除文件或到期都会阻止后续下载，已经获取的副本无法收回。

链接的 `#` 片段携带随机秘密。分享密码仅在浏览器参与 PBKDF2-SHA-256（600,000 轮），随后通过 HKDF-SHA-256 派生访问证明和独立的密钥包装密钥。无密码分享直接从链接秘密派生。服务器收到证明后存储其摘要，验证到期时间、当前授权和证明后返回密文及重新封装的文件密钥。接收方在本机解密。请使用可信设备和正确的 HTTPS 域名，网页加密依赖所加载的客户端代码，尚未经过独立安全审计。

## 容量和自动分片

- 每个账号从 128 KiB（131,072 字节）起步。全部文件原始大小与私人文本 UTF-8 字节数合计，按 128 KiB 的整数倍自动扩缩，最高 1 MiB（1,048,576 字节）。文件夹不计字节。超出上限返回 HTTP 413，保留已有内容。没有预留整块物理空间。
- D1 保存账号与会话。用户 UUID 自动路由到独立的 SQLite Durable Object。文件内容按随机 ID 单独存储，目录记录名称、父级、大小及压缩方式。每次写入都在同一事务中检查共享容量并提交。每份内容独立选择 gzip 压缩或原样存储。
- 原有私人文本继续使用原存储键。首次初始化目录时会计入文本，只有旧 D1 记录的用户会自动迁移。仅删除私人文本不会删除文件，反之亦然。运维清理账号前，应先删除该账号全部文件、目录与私人文本，并清空回收站，再删除 D1 账号。避免回退至不支持密文、回收站或共享配额的代码版本。
- 页面显示原文字节数、当前容量、压缩后负载和节省比例。每份密文额外的 17 字节、SQLite 页、索引和元数据会额外占用空间，缩容后数据库物理大小可能不会立即下降。
- 使用免费套餐下的 SQLite Durable Objects 共享存储，受[账户总容量和每日配额](https://developers.cloudflare.com/durable-objects/platform/pricing/)约束。容量上限不等于每个注册用户都有等额的保留空间。没有付费存储回退。

## 用户 API

网页使用同源 HttpOnly、Secure、SameSite=Strict Cookie。访问文件、文件夹、/state、/live 和 /auth/logout 时使用 X-Spinor-User 头校验页面显示的用户名，防止旧标签页提交到新账号。服务器从会话确定数据归属，任何客户端都不能选择其他用户的存储空间。会话有效期 7 天，每个用户最多 8 个会话。不同域名间不共享浏览器 Cookie，使用同一用户名与密码重新登录即可读取同一份数据。

非浏览器客户端在注册、登录时额外发送 `X-Spinor-Client: token`，不要发送 Origin，响应 JSON 将包含 token。后续请求发送 `Authorization: Bearer <token>`，不要把密码或 token 放入 URL。除上传文件外，写入请求体使用 application/json。请避免在日志中记录请求体、响应凭证或认证头。

| 接口 | 请求和响应 |
| --- | --- |
| GET /health | 公开健康检查，执行 D1 查询 |
| POST /auth/register | `{"username":"alice"}`，返回规范化用户名、一次性显示的随机密码、会话到期时间 |
| POST /auth/login | `{"username":"alice","password":"注册时的密码"}`，创建新会话 |
| GET /auth/me | 返回当前用户名与到期时间（毫秒） |
| POST /auth/logout | `{}`，撤销当前会话并关闭对应实时连接 |
| GET /files | 返回当前账号的目录 items、回收站 trash、恢复密钥指纹 vault 和总用量 usage。根目录 parent 为 null |
| POST /files | 网页发送密文字节，Content-Type 为 application/octet-stream。X-File-Name 为经 encodeURIComponent 编码的文件名，子目录额外传 X-Parent-Id。密文请求头见下文 |
| POST /folders | `{"name":"项目资料","parent":null}`，新建目录 |
| GET /files/{id} | 有 seal 的项目返回密文，旧文件返回原始字节 |
| PATCH /files/{id} | 修改 name 或 parent，可同时修改，parent 为 null 表示移回根目录 |
| DELETE /files/{id} | 将文件或空目录移至回收站 |
| POST /trash/{id}/restore | 使用 `{}` 恢复或传 `{"name":"新名称"}`，重名返回 409 |
| DELETE /trash/{id} | 永久删除此回收站项目 |
| DELETE /trash | 清空当前用户的回收站 |
| POST /files/{id}/share | 提交浏览器生成的 proof、wrapped、protected 和有效秒数 seconds（60–2592000），返回 locator 和 expires |
| DELETE /files/{id}/share | 立即撤销分享 |
| POST /public/share | 无需登录，凭 locator 和 proof 领取密文与 X-Share-Wrap，错误证明返回 403，过期返回 410，无效链接返回 404 |
| PUT /state | `{"value":"hello"}`，仅保存当前账号的文本，返回 updated 毫秒时间戳和 storage |
| GET /state | 新账号为 null，否则返回 value、updated、storage |
| DELETE /state | 清空当前用户的文本，保留账号与会话 |
| WebSocket /live | 使用支持认证头的客户端。只接收当前用户的 changed 通知，收到通知或重连后主动读取最新值，ping 可得到 pong |

加密客户端参见 [ui/vault.js](ui/vault.js) 与 [调用示例](test-secure.mjs)。上传同时发送 X-File-Seal（封装后的文件密钥）、X-Vault-ID（恢复密钥指纹）及 X-Original-Size（原始字节数）。不上传恢复密钥、分享密码或链接片段。为兼容旧程序，仅未启用加密的账号可通过非浏览器 Bearer 客户端上传明文。首次成功上传密文后，该账号拒绝后续明文上传和不匹配的密钥指纹。

文件和目录创建返回 201，移动、重命名、删除返回 200，均附带更新后的 items 和 usage。usage.bytes 是原始总用量，fileBytes 包括回收站，trashBytes 为其中待清理的部分，noteBytes 为文本用量，storedBytes 是扣除加密开销后的压缩负载。请用 usage 检查账号总容量。

传统文本接口保留 storage 元数据。storage 中 bytes 为原文字节数，storedBytes 为存储的负载字节数，capacity 为当前容量，maxBytes 为上限，encoding 取 gzip 或 identity。旧管理客户端仍然使用独立的 D1 管理记录和原来的 4096 字节请求体限制。

注册、登录、写入分别限制为每个来源 IP 每分钟 6 次、20 次和每账号每分钟 30 次。公开分享下载每个来源 IP 每分钟最多 30 次。限流按 Cloudflare 边缘位置生效，遇到 429 请稍后重试。账号表只存随机密码的摘要，会话表只存令牌摘要。旧管理令牌仅能访问独立的原有状态和通知，不能调用用户管理接口。

## 在管理电脑上使用

客户端从 `~/.config/spinor-lite/production.json` 读取 `ADMIN_TOKEN` 字段。文件只应允许当前用户读取，凭证不要提交或分享。以下命令直接操作线上服务。初始状态为 `null`。

```bash
node client.mjs get
node client.mjs watch
```

`watch` 在连接或重连时读取一次最新值，收到变更通知时重新读取。按 Ctrl+C 停止。在另一个终端运行下面的命令会覆盖独立的管理状态。

```bash
printf '%s' '你好' | node client.mjs set
```

客户端固定连接本项目的 workers.dev 地址。自行部署请修改 client.mjs 的 host 和 src/index.js 中的 GitHub Pages 地址，并使用独立的生产凭证。

## 本地验证

Node 24 下运行 npm ci，在本地 .dev.vars 设置 ADMIN_TOKEN 为随机生成的 64 位十六进制字符串。运行 npx wrangler d1 execute spinor-lite-db --local --file schema.sql，再运行 npm run dev。另开终端执行 npm test，运行管理接口、双账号隔离、容量边界、压缩往返、网盘管理、并发写入保护与下载字节一致性测试。再等至少一分钟，运行 `npm run test:secure` 验证回收站定时清理、密文往返、分享撤销与账号隔离。默认测试本地环境，两组测试连续执行可能触发注册限流。

## 发布

GitHub Pages 使用 main 分支 docs。Cloudflare 使用 npx wrangler login，确认免费账户，创建 spinor-lite-db，将 wrangler.json 复制为 wrangler.remote.json 并替换 database_id。以下命令均加 --config wrangler.remote.json。

1. npx wrangler d1 execute spinor-lite-db --remote --file schema.sql
2. 首次执行 `npx wrangler deploy --config wrangler.remote.json --secrets-file "$HOME/.config/spinor-lite/production.json"`。文件中只放一个字段 ADMIN_TOKEN，值为独立随机生成的生产令牌。后续部署可省略 --secrets-file 以保留已有密钥。未设置时旧管理令牌不可用。
3. 验证 /health 后，将 docs/config.json 的 api 设置为 Worker 的 HTTPS 地址（无末尾斜杠）并推送。

## 外部 DNS 域名

gateway 目录的 _worker.js 和 index.html 直接压缩于 zip 根目录，上传到独立 Cloudflare Pages 项目 spinor-lite-api。该项目只转发到固定的 Worker，关闭跨站重定向跟随。项目自定义域名为 api.spinor4d.com，外部 DNS 需要 CNAME 记录 api 指向 spinor-lite-api.pages.dev。自有部署需同步调整域名白名单和 Worker 地址。公开入口使用该域名。Worker 的 workers.dev 地址仍兼容原有客户端。

Pages 转发和 Worker 调用都会消耗免费额度。请关注账号共享用量。WebSocket 通知按尽力送达处理，不保证永不断线。
