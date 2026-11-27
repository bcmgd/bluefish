# 蓝色大肥鱼 · B站 Toy

纯前端 Toy，不依赖 `bluefish.greenac.top` 的页面，只连接服务器：

- WebSocket：`wss://bluefish.greenac.top/ws`
- API：`https://bluefish.greenac.top/api/*`

服务器自身不再提供网页，`bluefish.greenac.top` 的任何页面请求都会 302 到 `https://www.bilibili.com/toy/bluefish`。

## 文件

```text
index.html        入口，已引入 //s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js
game.js           渲染、输入、网络、B站票据、继承等级、云存档、皮肤、战绩图
style.css         深海 UI、手机摇杆、冲刺按钮、紧凑 HUD、安全区、皮肤面板
fish.svg          玩家鱼（DeepSeek 原版皮肤）
harness-fish.svg  巨型鱼
rice.png          稀有食物「白饭」贴图
x/                拟人版皮肤原始素材（swim_01~06.png）
x/opt/            发布用皮肤帧（swim_01~06.webp，共约 190KB）
cover.png         Toy 封面
deepseek.png      鲸鱼素材
```

> 发布时必须把 `x/opt/` 一起上传；`x/` 里的原始 PNG 可以不上传（游戏只读 `x/opt/`）。

## 账号与等级

- 点击按钮后在用户手势里调用 `toy.getUserProfile()`，拿到 B站昵称、头像和当前 Toy 内的 `toyOpenId`。
- 昵称自动唯一化，避免和海里已有玩家重名。
- 直接向服务器申请入场票据（一次 POST 拿票，服务器内部自行生成并消费一次性 challenge）。
- 云存储 `lastLevel` 保存每次游玩的最新等级；每次新开一局：初始等级 = 上次等级 × 10%（至少 1 级，最多 30 级）。
- 服务器只接受带有效票据的 `hello`。

## 食物与等级

- 普通浮游生物：连续吃约 15 秒 = +1 级。
- 金色珍珠：单份价值更高。
- **白饭（稀有）**：地图上同时保持约 5 个，吃掉直接 `+0.2` 级；被吃掉后 9-18 秒换位置重生。
- 食物按网格分布（普通 19×15、珍珠 6×5、白饭 3×2，一格最多一个），不会堆在同一小片区域。
- 吃掉一条鱼额外获得「被吃鱼的等级 × 0.1」级进度。

## 挂机保护

- 服务端记录「最后一次真的游动」的时间（`lastActAt`），只有按住方向移动/冲刺才算活跃，心跳和换肤不算。
- 默认 60 秒没动 → 提示「长时间没有游动，N 秒后会自动退出」；120 秒 → 断开并回到菜单。
- 环境变量可调：`AFK_WARN_SEC` / `AFK_KICK_SEC`。

## 战绩截图

- 对局内右下角工具条的 📷 按钮生成一张 1080×1440 的战绩图：「我在《蓝色大肥鱼》玩到了 Lv.X」。
- 图里包含当前皮肤（拟人版取第一帧）、昵称与体型、日期，以及 `toy.getQrCode()` 生成的 Toy 二维码（拿不到就不画，不影响出图）。
- 保存方式：先判断 `toy.isSupport('saveImageToAlbum')`，为真时调用 `toy.saveImageToAlbum({ base64Data })`（App 内进相册）；否则用浏览器 `a[download]` 下载 `bluefish-LvN.png`。
- 二维码结果缓存，只调用一次 `getQrCode`，避免重复消耗配额。

## 皮肤

- 首页「皮肤」按钮打开面板，展示两套皮肤：DeepSeek 原版、拟人版。
- 首页另有「演示视频」按钮，跳转 `https://www.bilibili.com/video/BV17P1xzvEZH/`（`toy.navigate({type:'video', id:'BV17P1xzvEZH'})`，失败回落 `window.open`）。
- 名称按身份显示：UP主本人看到「拟人」，其他玩家看到「鲸鱼娘」。
- 面板预览与游戏内一致：**120ms 一帧**循环播放；**静止时停在第一帧**，不切换造型。
- 只有游泳帧，**冲刺也不会换成奔跑造型**。
- 素材原图面朝左；朝右时整体左右镜像（与鱼的朝向规则相同）。
- 拟人版需要关注 UP主 @绿色的AC：点击「更换」后调用 `toy.getAuthorRelation()` 检测 `isFollowing`。
  解锁需要同时满足：**关注 UP主 @绿色的AC** 与 **点赞演示视频 BV17P1xzvEZH**。
  - **作者本人**：用 `toy.getAuthorProfile()` 对比昵称（忽略空格/大小写）与头像，两者一致就直接开放，不弹窗、不检测。
  - 未关注：提示「检测到您未关注UP主@绿色的AC」，「去关注」用 `toy.navigate({ type:'space', id:'3493293134448747' })` 跳转，顶部「重新检测」再查一次。
  - 已关注：永久解锁，写入 `localStorage` 与云存储 `skinState`，换设备也不需要重新检测。
  - 环境不支持（外部浏览器）：提示无法检测，引导从 B站 App / 网页打开。
- 换肤后通过 `{t:'skin', s:'human'|'deepseek'}` 同步给服务器，其他人也能看到你的皮肤。

## 全屏沉浸

- 页面固定铺满容器：`html/body` fixed、`overflow: hidden`、`viewport-fit=cover`。
- 按 SDK 文档顺序实现：`isSupport('setContainerMode')` → `setContainerMode({ immersive: true })` → `onContainerChange()` 确认；`setContainerMode` 的 Promise 只代表「已调用」，不当作成功。
- 启动、首次点击、进入对局、页面重新可见时都会确认一次。
- 容器把沉浸关掉（权限弹窗返回、系统重置）会自动重试，最多 10 次；刚发出申请时有 1.5 秒生效宽限期，避免重复下发。
- `safeArea` 写入 CSS 变量，HUD、排行榜、地图、摇杆、冲刺按钮、工具栏都避开刘海与底部手势区。
- 沉浸确认后隐藏全屏按钮；被关掉时按钮重新出现，可手动重试。

## 面板避让

- 鱼游到 HUD / 排行榜 / 小地图 / 吞噬播报下面时，对应面板自动降到 26% 透明度，游开立刻恢复。
- 判定按鱼的屏幕位置与体型半径计算，每 70ms 更新一次；面板矩形缓存 700ms，避免用旧坐标误判。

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
