# Spinor Lite

[服务状态](https://spinor001.github.io/spinor-lite/) · GitHub Pages + Cloudflare Workers + D1 + SQLite Durable Objects

[公网健康检查](https://spinor-lite.spinor-46e.workers.dev/health)

公开 GET /health 执行一次 D1 查询。其余接口仅供受信任客户端使用，要求 Authorization 请求头携带 Bearer 管理令牌。请勿把令牌嵌入网页或分发到应用中。

- PUT /state 提交 JSON `{"value":"hello"}`，请求体最多 4096 字节，需要 Content-Length。覆盖单条共享状态。
- GET /state 获取最新状态及毫秒时间戳，未写入时返回 null。
- WebSocket /live 接收 changed 通知，发送 ping 可得到 pong。通知尽力送达，客户端重连后应主动读取最新状态。无多用户隔离。

## 在管理电脑上使用

客户端从 `~/.config/spinor-lite/production.json` 读取 `ADMIN_TOKEN` 字段。文件只应允许当前用户读取，凭证不要提交或分享。以下命令直接操作线上服务。初始状态为 `null`。

```bash
node client.mjs get
node client.mjs watch
```

`watch` 在连接或重连时读取一次最新值，收到变更通知时重新读取。按 Ctrl+C 停止。在另一个终端运行下面的命令会覆盖线上唯一一条状态。

```bash
printf '%s' '你好' | node client.mjs set
```

客户端固定连接本项目的 workers.dev 地址。自行部署请修改 client.mjs 的 host 和 src/index.js 中的 GitHub Pages 地址，并使用独立的生产凭证。

## 本地验证

Node 24 下运行 npm ci，在本地 .dev.vars 设置 ADMIN_TOKEN 为随机生成的 64 位十六进制字符串。运行 npx wrangler d1 execute spinor-lite-db --local --file schema.sql，再运行 npm run dev。另开终端执行 npm test，仅覆盖本地测试数据。

## 发布

GitHub Pages 使用 main 分支 docs。Cloudflare 使用 npx wrangler login，确认免费账户，创建 spinor-lite-db，将 wrangler.json 复制为 wrangler.remote.json 并替换 database_id。以下命令均加 --config wrangler.remote.json。

1. npx wrangler d1 execute spinor-lite-db --remote --file schema.sql
2. 首次执行 `npx wrangler deploy --config wrangler.remote.json --secrets-file "$HOME/.config/spinor-lite/production.json"`。文件中只放一个字段 ADMIN_TOKEN，值为独立随机生成的生产令牌。后续部署可省略 --secrets-file 以保留已有密钥。未设置时私有接口拒绝访问。
3. 验证 /health 后，将 docs/config.json 的 api 设置为 Worker 的 HTTPS 地址（无末尾斜杠）并推送。

本项目不包含常驻进程或用户注册。公开健康检查会消耗请求及数据库配额。
