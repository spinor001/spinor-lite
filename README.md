# Spinor Lite

[服务状态](https://spinor001.github.io/spinor-lite/) · GitHub Pages + Cloudflare Workers + D1 + SQLite Durable Objects

[个人空间](https://spinor-lite.spinor-46e.workers.dev/app/) · [公网健康检查](https://spinor-lite.spinor-46e.workers.dev/health)

## 注册登录

打开个人空间，使用 3–32 位字母、数字、下划线注册，英文字母不区分大小写。注册时服务器生成 256 位随机密码，请立即存入密码管理器。密码只返回一次，目前无法找回。不接受自选密码。每个账号保存一条最多 4096 字节的 UTF-8 文本，后写覆盖先写。文本以明文存入 D1，Cloudflare 账号管理员可以直接查看数据库，请勿存储高敏感内容。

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
| PUT /state | `{"value":"hello"}`，仅保存当前账号的文本，返回 updated 毫秒时间戳 |
| GET /state | 新账号为 null，否则返回 value、updated |
| WebSocket /live | 使用支持认证头的客户端。只接收当前用户的 changed 通知，收到通知或重连后主动读取最新值，ping 可得到 pong |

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

Node 24 下运行 npm ci，在本地 .dev.vars 设置 ADMIN_TOKEN 为随机生成的 64 位十六进制字符串。运行 npx wrangler d1 execute spinor-lite-db --local --file schema.sql，再运行 npm run dev。另开终端执行 npm test，运行管理接口与双账号隔离测试。测试只针对本地环境，频繁重复执行可能触发注册限流。

## 发布

GitHub Pages 使用 main 分支 docs。Cloudflare 使用 npx wrangler login，确认免费账户，创建 spinor-lite-db，将 wrangler.json 复制为 wrangler.remote.json 并替换 database_id。以下命令均加 --config wrangler.remote.json。

1. npx wrangler d1 execute spinor-lite-db --remote --file schema.sql
2. 首次执行 `npx wrangler deploy --config wrangler.remote.json --secrets-file "$HOME/.config/spinor-lite/production.json"`。文件中只放一个字段 ADMIN_TOKEN，值为独立随机生成的生产令牌。后续部署可省略 --secrets-file 以保留已有密钥。未设置时旧管理令牌不可用。
3. 验证 /health 后，将 docs/config.json 的 api 设置为 Worker 的 HTTPS 地址（无末尾斜杠）并推送。

## 外部 DNS 域名

gateway 目录的 _worker.js 和 index.html 直接压缩于 zip 根目录，上传到独立 Cloudflare Pages 项目 spinor-lite-api。该项目只转发到固定的 Worker，关闭跨站重定向跟随。项目自定义域名为 api.spinor4d.com，外部 DNS 需要 CNAME 记录 api 指向 spinor-lite-api.pages.dev。自有部署需同步调整域名白名单和 Worker 地址。先验证 DNS、HTTPS、登录读写，再将状态页入口切换到该域名。

Pages 转发和 Worker 调用都会消耗免费额度。请关注账号共享用量。WebSocket 通知按尽力送达处理，不保证永不断线。
