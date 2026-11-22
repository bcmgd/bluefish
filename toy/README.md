# 蓝色大肥鱼 · B站 Toy

纯前端 Toy，不依赖 `bluefish.greenac.top` 的页面，只连接服务器：

- WebSocket：`wss://bluefish.greenac.top/ws`
- API：`https://bluefish.greenac.top/api/*`

服务器自身不再提供网页，`bluefish.greenac.top` 的任何页面请求都会 302 到 `https://www.bilibili.com/toy/bluefish`。

## 文件

```text
index.html        入口，已引入 //s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js
game.js           渲染、输入、网络、B站票据、继承等级与云存档
style.css         深海 UI、手机摇杆、右侧冲刺按钮、紧凑 HUD、安全区
fish.svg          玩家鱼
harness-fish.svg  巨型鱼
cover.png         Toy 封面
deepseek.png      鲸鱼素材
```

## 账号与等级

- 点击按钮后在用户手势里调用 `toy.getUserProfile()`，拿到 B站昵称、头像和当前 Toy 内的 `toyOpenId`。
- 昵称自动唯一化，避免和海里已有玩家重名。
- 直接向服务器申请入场票据；昵称来自 B站账号。
- 云存储 `lastLevel` 保存每次游玩的最新等级（`toy.setCloudStorage`，等级变化时写一次）。
- 每次新开一局：初始等级 = 上次等级 × 10%（四舍五入，至少 1 级，最多 30 级）。
- 服务器只接受带有效票据的 `hello`；改协议直接发 WebSocket 会被断开。

## 全屏沉浸

- 页面固定铺满容器：`html/body` fixed、`overflow: hidden`、`viewport-fit=cover`。
- 按 SDK 文档顺序实现：`isSupport('setContainerMode')` → `setContainerMode({ immersive: true })` → `onContainerChange()` 确认；`setContainerMode` 的 Promise 只代表「已调用」，不当作成功。
- 启动、首次点击、进入对局、页面重新可见时都会确认一次。
- 容器把沉浸关掉（权限弹窗返回、系统重置）会自动重试，最多 10 次；刚发出申请时有 1.5 秒生效宽限期，避免重复下发。
- `safeArea` 写入 CSS 变量，HUD、排行榜、地图、摇杆、冲刺按钮、工具栏都避开刘海与底部手势区。
- 沉浸确认后隐藏全屏按钮；被关掉时按钮重新出现，可手动重试。

## 本地预览

```bash
python -m http.server 3100 --directory toy
```

普通浏览器没有 Toy SDK 时不能进入对局：页面会提示「请从 B站 Toy 内打开」，因为服务器要求 B站票据。

## 发布

把 `toy/` 整个目录作为 Toy 的静态页面发布，入口 `index.html`。发布页注意：

- 需要允许外域 WebSocket `wss://bluefish.greenac.top`
- 服务器 `/api/*` 已返回 `Access-Control-Allow-Origin: *`
- 服务器只允许 B站 Toy 的 Origin 访问票据接口
