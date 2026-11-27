# 蓝色大肥鱼 · B站 Toy

纯前端 Toy，不依赖 `bluefish.greenac.top` 的页面，只连接服务器：

- WebSocket：`wss://bluefish.greenac.top/ws`
- API：`https://bluefish.greenac.top/api/*`

服务器自身不再提供网页，`bluefish.greenac.top` 的任何页面请求都会 302 到 `https://www.bilibili.com/toy/bluefish`。

## 文件

```text
index.html        入口，已引入 //s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js
game.js           渲染、输入、网络、B站票据、继承等级、云存档、皮肤
style.css         深海 UI、手机摇杆、右侧冲刺按钮、紧凑 HUD、安全区、皮肤面板
fish.svg          玩家鱼（DeepSeek 原版皮肤）
rice.png          稀有食物「白饭」贴图
harness-fish.svg  巨型鱼
x/                拟人版皮肤素材：swim_01~06、walk_01~08（原始 png）
x/opt/            拟人版皮肤发布用素材：同尺寸裁切后的 webp，共约 485KB
cover.png         Toy 封面
deepseek.png      鲸鱼素材
```

> 发布时必须把 `x/` 整个目录一起上传，缺了会加载不到拟人版。

## 稀有食物：白饭

- 地图上同时保持约 5 个（服务端 CFG.riceTarget），吃掉后 9-18 秒才重生。
- 吃掉一份直接 +0.2 级（走 pplyLevelBonus，跨过整数级时正常升级、正常播升级提示）。
- 被吃掉后 2.5-6 秒在原列表里换个位置重生，数量恒定。
- 贴图 ice.png，客户端按 =13 缩放绘制，双层光环 + 绕行光点，视觉上比珍珠再高一档。
- 食物按网格分布（普通 19×15、珍珠 6×5、白饭 4×3，一格最多一个），不会堆在同一小片区域。

## 挂机保护

- 服务端记录「最后一次真的游动」的时间（lastActAt），只有按住方向移动/冲刺才算活跃，心跳和换肤不算。
- 默认 60 秒没动 → 提示「长时间没有游动，N 秒后会自动退出」；120 秒 → 断开并回到菜单。
- 环境变量可调：AFK_WARN_SEC / AFK_KICK_SEC。

## 皮肤

- 首页「皮肤」按钮打开面板，展示两套皮肤：DeepSeek 原版、拟人版。
- 面板预览与游戏内一致：**120ms 一帧**循环播放。
- 拟人版素材原图面朝左；朝右时整体左右镜像（与鱼的朝向规则相同）。冲刺时播放 `walk` 组，平时播放 `swim` 组。
- 拟人版需要关注 UP主 @绿色的AC：点击「更换」后调用 `toy.getAuthorRelation()` 检测 `isFollowing`。
  - **作者本人**：用 `toy.getAuthorProfile()` 对比昵称（忽略空格/大小写）与头像，两者一致就直接开放，不弹窗、不检测。
  - 未关注：提示「检测到您未关注UP主@绿色的AC」，按钮「去关注」用 `toy.navigate({type:'space', id:'3493293134448747'})` 跳转，顶部「重新检测」再查一次。
  - 检测到已关注：永久解锁，写入 `localStorage` 与云存储 `skinState`，换设备也不需要重新检测。
  - 环境不支持（外部浏览器）：提示无法检测，引导从 B站 App / 网页打开。
- 换肤后通过 `{t:'skin', s:'human'|'deepseek'}` 同步给服务器，其他人也能看到你的皮肤。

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
