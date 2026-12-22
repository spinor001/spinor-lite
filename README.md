# Spinor Lite

[服务状态](https://spinor001.github.io/spinor-lite/) · GitHub Pages + Cloudflare Workers + D1 + SQLite Durable Objects

[我的网盘](https://api.spinor4d.com/app/) · [公网健康检查](https://api.spinor4d.com/health)

## 注册登录

打开个人空间，使用 3–32 位字母、数字、下划线注册，英文字母不区分大小写。注册时服务器生成 256 位随机密码，请立即存入密码管理器。密码只返回一次，目前无法找回。不接受自选密码。每个账号拥有独立网盘，并保留一条可编辑的私人文本。压缩不提供端到端加密，请勿存储高敏感内容。

## 使用网盘

登录后可多选或拖放文件到当前目录。支持下载、搜索当前目录、按名称、修改时间或大小排序、新建文件夹、重命名、移动和删除。可在「我的网盘」和「私人文本」之间切换。上传整个文件夹和公开分享暂未开放。

- 每个账号最多 256 个文件和文件夹。文件名最多 255 个 UTF-8 字节，不接受斜杠和控制字符。同一文件夹内禁止重名，重名不会覆盖原文件。
- 多文件逐个上传。某个文件失败时，之前成功的文件会保留。批量写入触发限流后请等待一分钟，刷新列表并只重试未成功的项目。
- 删除前会要求确认。只能删除空文件夹，无回收站，请另存重要文件。下载统一作为附件处理，没有文件内容扫描功能。

## 容量和自动分片

- 每个账号从 128 KiB（131,072 字节）起步。全部文件原始大小与私人文本 UTF-8 字节数合计，按 128 KiB 的整数倍自动扩缩，最高 1 MiB（1,048,576 字节）。文件夹不计字节。超出上限返回 HTTP 413，保留已有内容。没有预留整块物理空间。
- D1 保存账号与会话。用户 UUID 自动路由到独立的 SQLite Durable Object。文件内容按随机 ID 单独存储，目录记录名称、父级、大小及压缩方式。每次写入都在同一事务中检查共享容量并提交。每份内容独立选择 gzip 压缩或原样存储。
- 原有私人文本继续使用原存储键。首次初始化目录时会计入文本，只有旧 D1 记录的用户会自动迁移。仅删除私人文本不会删除文件，反之亦然。运维清理账号前，应先删除该账号全部文件、目录与私人文本，再删除 D1 账号。避免回退至不支持目录或共享配额的代码版本。
- 页面显示原文字节数、当前容量、压缩后负载和节省比例。SQLite 页、索引和元数据会额外占用空间，缩容后数据库物理大小可能不会立即下降。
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
| GET /files | 返回当前账号的扁平目录 items 和总用量 usage，根目录 parent 为 null |
| POST /files | 原始文件字节，Content-Type 为 application/octet-stream。X-File-Name 为经 encodeURIComponent 编码的文件名，子目录额外传 X-Parent-Id |
| POST /folders | `{"name":"项目资料","parent":null}`，新建目录 |
| GET /files/{id} | 下载文件，返回与上传一致的原始字节 |
| PATCH /files/{id} | 修改 name 或 parent，可同时修改，parent 为 null 表示移回根目录 |
| DELETE /files/{id} | 删除文件或空目录 |
| PUT /state | `{"value":"hello"}`，仅保存当前账号的文本，返回 updated 毫秒时间戳和 storage |
| GET /state | 新账号为 null，否则返回 value、updated、storage |
| DELETE /state | 清空当前用户的文本，保留账号与会话 |
| WebSocket /live | 使用支持认证头的客户端。只接收当前用户的 changed 通知，收到通知或重连后主动读取最新值，ping 可得到 pong |

文件和目录创建返回 201，移动、重命名、删除返回 200，均附带更新后的 items 和 usage。usage.bytes 是原始总用量，fileBytes、noteBytes 分别是文件、文本用量，storedBytes 是压缩后的总负载。请用 usage 检查账号总容量。

传统文本接口保留 storage 元数据。storage 中 bytes 为原文字节数，storedBytes 为存储的负载字节数，capacity 为当前容量，maxBytes 为上限，encoding 取 gzip 或 identity。旧管理客户端仍然使用独立的 D1 管理记录和原来的 4096 字节请求体限制。

注册、登录、写入分别限制为每个来源 IP 每分钟 6 次、20 次和每账号每分钟 30 次。限流按 Cloudflare 边缘位置生效，遇到 429 请稍后重试。账号表只存随机密码的摘要，会话表只存令牌摘要。旧管理令牌仅能访问独立的原有状态和通知，不能调用用户管理接口。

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

Node 24 下运行 npm ci，在本地 .dev.vars 设置 ADMIN_TOKEN 为随机生成的 64 位十六进制字符串。运行 npx wrangler d1 execute spinor-lite-db --local --file schema.sql，再运行 npm run dev。另开终端执行 npm test，运行管理接口、双账号隔离、容量边界、压缩往返、网盘管理、并发写入保护与下载字节一致性测试。测试只针对本地环境，频繁重复执行可能触发注册限流。

## 发布

GitHub Pages 使用 main 分支 docs。Cloudflare 使用 npx wrangler login，确认免费账户，创建 spinor-lite-db，将 wrangler.json 复制为 wrangler.remote.json 并替换 database_id。以下命令均加 --config wrangler.remote.json。

1. npx wrangler d1 execute spinor-lite-db --remote --file schema.sql
2. 首次执行 `npx wrangler deploy --config wrangler.remote.json --secrets-file "$HOME/.config/spinor-lite/production.json"`。文件中只放一个字段 ADMIN_TOKEN，值为独立随机生成的生产令牌。后续部署可省略 --secrets-file 以保留已有密钥。未设置时旧管理令牌不可用。
3. 验证 /health 后，将 docs/config.json 的 api 设置为 Worker 的 HTTPS 地址（无末尾斜杠）并推送。

## 外部 DNS 域名

gateway 目录的 _worker.js 和 index.html 直接压缩于 zip 根目录，上传到独立 Cloudflare Pages 项目 spinor-lite-api。该项目只转发到固定的 Worker，关闭跨站重定向跟随。项目自定义域名为 api.spinor4d.com，外部 DNS 需要 CNAME 记录 api 指向 spinor-lite-api.pages.dev。自有部署需同步调整域名白名单和 Worker 地址。公开入口使用该域名。Worker 的 workers.dev 地址仍兼容原有客户端。

Pages 转发和 Worker 调用都会消耗免费额度。请关注账号共享用量。WebSocket 通知按尽力送达处理，不保证永不断线。
