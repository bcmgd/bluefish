# 蓝色大肥鱼

多人深海吞噬游戏。

海里没有普通 AI 鱼，只有玩家。每条鱼都是 DeepSeek 的蓝色小鲸鱼。鱼嘴尖始终朝向鼠标，转向带平滑滚动；等级更高的鱼碰到你时，会直接把你吞掉。最高 30 级，吃鱼按被吃鱼的等级 ×0.1 获得成长进度。巨型鱼按在线人数间隔出现（5 人以内约 15 秒、20 人约 8 秒、20 人以上约 4 秒，均上下浮动 3 秒），会锁定最近的玩家追猎。

## 运行

需要 Node 20.6 或更高版本。

```bash
npm install
npm start
```

Windows 如果 PowerShell 禁止运行 `npm.ps1`，可以使用 `npm.cmd start`，或直接：

```bash
node server.js
```

默认地址：

- 游戏：<http://127.0.0.1:3000>
- WebSocket：`ws://127.0.0.1:3000/ws`
- 健康检查：<http://127.0.0.1:3000/api/health>

开发时热重启：

```bash
npm run dev
```

环境变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | HTTP / WebSocket 端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `ALLOWED_ORIGIN` | `https://www.bilibili.com` | Toy 页面所在域名（Origin 精确匹配） |
| `ALLOWED_REFERER_PREFIX` | `https://www.bilibili.com/toy/bluefish` | 仅在 `REQUIRE_REFERER=1` 时使用 |
| `REQUIRE_REFERER` | `0` | 是否额外校验 Referer 路径 |
| `ALLOWED_ORIGIN_SUFFIXES` | 空 | 默认不放子域；填 `bilibili.com` 才放行子域 |
| `ALLOW_NULL_ORIGIN` | `0` | 是否接受不带 Origin 的请求；App WebView 需要时设 `1` |
| `TICKET_REQUIRED` | `1` | 必须持 B站票据才能入局，仅本地调试可设 `0` |
| `DATA_DIR` | `./data` | 票据私钥/公钥持久化目录 |

`.env.example` 只是示例；Node 不会自动读取 `.env`。需要时使用：

```bash
node --env-file=.env server.js
```

PowerShell 示例：

```powershell
$env:PORT=8080
npm start
```

## 公网部署

Node 服务只处理 WebSocket 和 API，不再返回网页：`bluefish.greenac.top` 的任何页面请求都会 302 到 `https://www.bilibili.com/toy/bluefish`。放到 VPS / 容器后，用 Nginx 或 Caddy 做 HTTPS 反向代理，并确保 `/ws` 支持 WebSocket Upgrade。域名和 DNS 请由你自己管理，本项目不会修改域名配置。

Docker：

```bash
docker build -t bluefish .
docker run -p 3000:3000 bluefish
```

## 玩法

- **移动**：原图朝左，朝右时左右镜像；上下移动不重新翻转，保留上一次镜像状态后旋转 90°，转向带平滑滚动。手机端自动显示左下角半透明摇杆和右下角冲刺按钮。
- **冲刺**：短促点击鼠标触发冲刺，消耗 32 点能量；长按不会触发。
- **只有一个等级**：吃发光浮游生物和金色珍珠成长，累计约 15 秒的食物量升 1 级。等级越高体型越大，但最大速度几乎不变（每级只慢 0.4，30 级仍有约 96% 速度）。头顶只显示等级。
- **接触吞噬**：没有攻击键。等级更高的鱼碰到你时，直接把你吃掉；两个相同等级的鱼相撞，随机有一方被吃掉。
- **巨型鱼追猎**：同时最多 ceil(在线人数/5) 条；出现/补充间隔：5 人以内约 15 秒、20 人约 8 秒、20 人以上约 4 秒，均上下浮动 3 秒。每条先追最近的鱼，追 5-10 秒会换目标；附近很近处出现鱼时立刻改追，但同一条猎物最多追 15 秒，超时就放弃换目标；没有别的鱼可换时这条巨型鱼离开。吃掉一条鱼后也会离开，之后按间隔补充。
- **等级**：最高 30 级。吃食物约 15 秒升 1 级；吃掉一条鱼额外获得「被吃鱼的等级 ×0.1」级成长进度。
- **鱼名**：同一片海里不能重名，重名会无法进入。
- **复活**：被吃掉后 3.3 秒后重生，并获得短暂出生保护。1-3 级不掉级，4-9 级掉 1 级，10 级掉 2 级。

## 技术结构

```
server.js           Node HTTP 服务（页面 302 到 Toy）+ API + ws WebSocket
src/game.js         服务器权威游戏循环、玩家、接触吞噬、巨型鱼追猎
toy/                B站 Toy 前端（自包含，唯一在用的前端）
toy/index.html      入口，引入 Toy SDK
toy/game.js         渲染、输入、网络、账号与等级继承
toy/style.css       深海 UI / 摇杆 / 冲刺按钮 / 紧凑 HUD
legacy/public-v1/   旧网页端（已归档，不再对外提供）
legacy/game-v1.js   旧游戏核心（已归档）
legacy/cloudflare/  旧 Cloudflare Worker 实现（已归档）
Dockerfile          可选容器部署
```

网络同步要点：

- 服务端 30Hz 模拟、15Hz 广播玩家状态。
- 状态包含 `vx/vy`；客户端按 RTT 投影服务器位置，自己的鱼持续向服务器投影目标校正。
- 吞噬使用扫掠碰撞检测，避免冲刺或高延迟时漏判。
- 鱼尾切片渲染，移动时摆动。

## 服务与前端

服务器只提供 WebSocket 与 API，**不再提供网页**：`bluefish.greenac.top` 的任何页面请求都会 302 到 `https://www.bilibili.com/toy/bluefish`。

- `WS /ws`：对局；必须先发带 B站票据的 `hello`
- `GET /api/health`：在线人数、巨型鱼状态
- `GET /api/name-check?name=`：鱼名占用检查
- `GET /api/config`：服务器配置与 Toy 地址
- `POST /api/toy/session`：用 B站 profile 换签名票据（Origin 需为 B站域名族）
- `POST /api/toy/refresh`：每 60 秒换新票据
- `GET /api/toy/config`：票据公钥与校验信息

安全与抗刷：

- WS 无票据或伪造票据会被立即断开；一个 B站账号同时只允许一个在线连接。
- 票据由服务器 EC 私钥签名；私钥保存在服务器 `data/`，不进入前端。
- 只放行 Origin 精确等于 `https://www.bilibili.com` 的请求；`toy.bilibili.com` 等子域和外域一律 403，并计数在 `/api/health` 的 `origin` 里。
- API 有每 IP 限流，WS 有每 IP 并发与握手限流。
- 未认证连接最多 8 条、18 秒超时，认证玩家最多 32 人。
- 服务端 30Hz 模拟、状态包稳定 20Hz、食物约 2 秒、排行榜约 1 秒。

前端在 `toy/` 目录，是自包含的 B站 Toy：`toy.getUserProfile()` 登录、票据校验、云存储保存上次等级，并从上次等级的 10% 开始新一局；支持沉浸式全屏和安全区。部署说明见 `toy/README.md`。旧的网页端源码归档在 `legacy/public-v1`（不再对外提供）。

## 检查

```bash
npm run check
```
