# Spinor Lite

[服务状态](https://spinor001.github.io/spinor-lite/) · GitHub Pages + Cloudflare Workers + D1 + SQLite Durable Objects

[个人空间](https://api.spinor4d.com/app/) · [公网健康检查](https://api.spinor4d.com/health)

## 注册登录

打开个人空间，使用 3–32 位字母、数字、下划线注册，英文字母不区分大小写。注册时服务器生成 256 位随机密码，请立即存入密码管理器。密码只返回一次，目前无法找回。不接受自选密码。每个账号保存一条 UTF-8 文本，后写覆盖先写。压缩不提供端到端加密，请勿存储高敏感内容。

## 容量和自动分片

- 每个账号从 128 KiB（131,072 字节）起步。容量按原文 UTF-8 字节数向上取整至 128 KiB 的整数倍，上限 1 MiB（1,048,576 字节）。覆盖为较小文本时容量自动回落。没有预留整块物理空间。超过上限返回 HTTP 413，保留上次成功写入的数据。
- D1 保存账号与会话。每个用户的 UUID 自动路由到独立的 SQLite Durable Object，文本与实时通知使用同一个对象。无需手工选库。只有保存时才写入文本记录，原文与压缩结果择小保存，极短内容直接保存。元数据与负载作为一个键原子提交。
- 旧 D1 private_state 表仅用于兼容旧记录。读取优先使用新分片，找不到时回读旧数据，首次覆盖后使用新分片。清空时也清除旧记录。运维人员清理账号前应先用该账号删除文本，再删除 D1 账号。仅回退代码到旧版本会看不到新分片的数据，回退时应保留新版读取逻辑。
- 页面显示原文字节数、当前容量、压缩后负载和节省比例。SQLite 页、索引和元数据会额外占用空间，缩容后数据库物理大小可能不会立即下降。
- 使用免费套餐下的 SQLite Durable Objects 共享存储，受[账户总容量和每日配额](https://developers.cloudflare.com/durable-objects/platform/pricing/)约束。容量上限不等于每个注册用户都有等额的保留空间。没有付费存储回退。

## 用户 API

网页使用同源 HttpOnly、Secure、SameSite=Strict Cookie。访问 /state、/live 和 /auth/logout 时使用 X-Spinor-User 头校验页面显示的用户名，防止旧标签页提交到新账号。服务器从会话确定数据归属，任何客户端都不能选择其他用户的存储空间。会话有效期 7 天，每个用户最多 8 个会话。不同域名间不共享浏览器 Cookie，使用同一用户名与密码重新登录即可读取同一份数据。

非浏览器客户端在注册、登录时额外发送 `X-Spinor-Client: token`，不要发送 Origin，响应 JSON 将包含 token。后续请求发送 `Authorization: Bearer <token>`，不要把密码或 token 放入 URL。POST、PUT 一律使用 application/json。请避免在日志中记录请求体、响应凭证或认证头。

| 接口 | 请求和响应 |
| --- | --- |
| GET /health | 公开健康检查，执行 D1 查询 |
| POST /auth/register | `{"username":"alice"}`，返回规范化用户名、一次性显示的随机密码、会话到期时间 |
| POST /auth/login | `{"username":"alice","password":"注册时的密码"}`，创建新会话 |
| GET /auth/me | 返回当前用户名与到期时间（毫秒） |
| POST /auth/logout | `{}`，撤销当前会话并关闭对应实时连接 |
| PUT /state | `{"value":"hello"}`，仅保存当前账号的文本，返回 updated 毫秒时间戳和 storage |
| GET /state | 新账号为 null，否则返回 value、updated、storage |
| DELETE /state | 清空当前用户的文本，保留账号与会话 |
| WebSocket /live | 使用支持认证头的客户端。只接收当前用户的 changed 通知，收到通知或重连后主动读取最新值，ping 可得到 pong |

storage 中 bytes 为原文字节数，storedBytes 为存储的负载字节数，capacity 为当前容量，maxBytes 为上限，encoding 取 gzip 或 identity。旧管理客户端仍然使用独立的 D1 管理记录和原来的 4096 字节请求体限制。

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

Node 24 下运行 npm ci，在本地 .dev.vars 设置 ADMIN_TOKEN 为随机生成的 64 位十六进制字符串。运行 npx wrangler d1 execute spinor-lite-db --local --file schema.sql，再运行 npm run dev。另开终端执行 npm test，运行管理接口、双账号隔离、容量边界、压缩往返及超限保护测试。测试只针对本地环境，频繁重复执行可能触发注册限流。

## 发布

GitHub Pages 使用 main 分支 docs。Cloudflare 使用 npx wrangler login，确认免费账户，创建 spinor-lite-db，将 wrangler.json 复制为 wrangler.remote.json 并替换 database_id。以下命令均加 --config wrangler.remote.json。

1. npx wrangler d1 execute spinor-lite-db --remote --file schema.sql
2. 首次执行 `npx wrangler deploy --config wrangler.remote.json --secrets-file "$HOME/.config/spinor-lite/production.json"`。文件中只放一个字段 ADMIN_TOKEN，值为独立随机生成的生产令牌。后续部署可省略 --secrets-file 以保留已有密钥。未设置时旧管理令牌不可用。
3. 验证 /health 后，将 docs/config.json 的 api 设置为 Worker 的 HTTPS 地址（无末尾斜杠）并推送。

## 外部 DNS 域名

gateway 目录的 _worker.js 和 index.html 直接压缩于 zip 根目录，上传到独立 Cloudflare Pages 项目 spinor-lite-api。该项目只转发到固定的 Worker，关闭跨站重定向跟随。项目自定义域名为 api.spinor4d.com，外部 DNS 需要 CNAME 记录 api 指向 spinor-lite-api.pages.dev。自有部署需同步调整域名白名单和 Worker 地址。公开入口使用该域名。Worker 的 workers.dev 地址仍兼容原有客户端。

Pages 转发和 Worker 调用都会消耗免费额度。请关注账号共享用量。WebSocket 通知按尽力送达处理，不保证永不断线。
