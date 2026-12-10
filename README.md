# Glyphica Trainer

一个 **Windows 命令窗**界面的《Glyphica》单机修改器：英/中双语、`/language` 随时切换，
支持实时改数值、改武器、弹卡片、燃烧/冻结/清怪，以及调用游戏内全部内置作弊命令。

> A console-window trainer for the neoSphere build of **Glyphica**.
> Bilingual (English / 中文), live TCP control, weapon upgrade/downgrade, card screens,
> burn/freeze/kill-all, offline save editing.
>
> **v1.0.0 正式版** · 仅用于单机/离线环境，请勿用于联机或反作弊场景。

---

## 功能总览

| 类别 | 命令 / 能力 |
| --- | --- |
| 界面 | `/language [en\|zh]` 双语切换并持久化；直接回车刷新状态 |
| 安装 | `/install` 注入补丁（自动备份原包）、`/uninstall` 逐字节还原、`/verify` 校验 |
| 数值 | `/coins`、`/health`、`/shield`、`/immortal`、`/auto <wpm>` |
| 武器 | `/level up [轮数]` 升级、`/level down [all]` 降级、`/weapons` 查看进度、`/evolve` 全体进化 |
| 卡片 | `/new [upgrade\|loot\|evolution]` 弹出升级/战利品/进化卡片界面 |
| 战斗 | `/burn <秒>` 全体燃烧、`/freeze <秒>` 全体冻结、`/slow <秒>` 全体减速、`/kill [noreward]`、`/clear` |
| 成长 | `/xp <经验>`、`/unlock` 解锁全部炮塔并发放全部武器 |
| 重随 | `/reroll <n>` 设为 n、`/reroll +<n>` 增加、`/reroll max <n>` 提升上限并补满 |
| 内置作弊 | `/cheat <命令> [参数…]` 透传游戏自带 `cheatObject`（30+ 条） |
| 离线 | `/save-coins`、`/save-show`、`/save-create`（不注入也能改存档） |
| 其他 | `/status` 实时状态、`/game` 目录、`/launch` 启动游戏 |

---

## 快速开始

### 环境要求

- Windows 10/11
- **无需预装 Node.js**：`start.cmd` 会自动检测；找不到时自动下载官方便携版 Node.js
  到 `runtime\node\`（约 30 MB，仅首次，带 SHA-256 校验与多镜像回退）
- 已安装的 Node.js 18+ 也能直接使用（PATH 或常见安装目录）

### 步骤

1. 把本仓库放到任意目录，双击 **`start.cmd`**（或 `node trainer.mjs`）。
   - 首次运行若本机没有 Node.js，会显示 `[setup] ... Downloading a portable Node.js runtime`
     并自动完成下载/解压，之后直接进入修改器；该目录已被 git 忽略，不会污染仓库。
2. 第一次使用，指向自己的游戏目录（默认 `D:\neosphere`）：
   ```
   /game "D:\你的游戏目录"
   ```
3. 注入补丁（**会自动备份原始 `glyphica.spk`**）：
   ```
   /install
   ```
4. 启动游戏：
   ```
   /launch
   ```
   看到 `游戏已连接（端口 48731）` 即成功。
5. 开始修改，例如：
   ```
   /coins 999999
   /level up 3
   /burn 10
   /reroll 5
   /new upgrade
   /auto 400
   ```
6. 收工还原：
   ```
   /uninstall
   ```

单条命令模式（便于脚本化 / CI）：

```powershell
node trainer.mjs --version
node trainer.mjs /language zh
node trainer.mjs --lang en /status
node trainer.mjs /coins 500000
```

---

## 工作原理

### 注入（3 处最小改动）

| 文件 | 改动 |
| --- | --- |
| `scripts/core/main.js` | +1 行 import；`on_update()` 内 +1 行调用桥接 tick |
| `scripts/core/console.js` | 末尾 +1 行暴露 `global.__glyphicaCheat = cheatObject` |
| `scripts/core/modifier_bridge.js` | **新增**：TCP 桥接 + 动作实现（含全部新功能） |

写入前用 Node 的 ES Module 编译器**校验注入源码语法**，失败即中止，绝不写出坏包。

### 通信：loopback TCP，而不是文件

游戏侧桥接用引擎自带 `Socket` 连接 `127.0.0.1:48731`，换行分隔 JSON：

```
游戏 → 修改器   {"type":"hello","api":3}
                {"type":"status","inGame":true,"coins":123,"enemyCount":12,
                 "weapons":[{"name":"Repeater","currentEvolution":40,...}], ...}
修改器 → 游戏   {"seq":N,"coins":999999,"autoWpm":400,
                 "action":"burn 10","actionSeq":M}
```

> 为什么不用文件 IPC：本发行版引擎的 `File.save('~/…')` 在该环境下会**静默挂起**
> （既不 resolve 也不 reject），而 `Socket` 可用且不依赖 SphereFS 沙箱。

### 动作清单（`action` 字段）

`burn <秒>`、`freeze <秒>`、`slow <秒>`、`kill [noreward]`、`levelUp [轮数]`、
`levelDown [all]`、`newCard [upgrade|loot|evolution]`、`xp <经验>`、`unlock`、
`evolveAll`、`listWeapons`。每次动作都会在下一帧状态里回执 `{name, ok, result}`。

---

## 安全与还原

- 只修改 `glyphica.spk` 一个文件，**修改前自动备份**到 `backups/`；`/uninstall` 恢复原始包。
- TCP 服务**只绑定 `127.0.0.1`**，不对外网开放，不上报任何数据。
- 不注入系统级组件（DLL/驱动），不改注册表，不修改游戏目录之外的文件。
- 不在线使用：这是单机修改器。

---

## 已知限制

1. **启动画面停留**：在本项目的测试环境里，游戏本身会停在 AliasBLACK 启动画面
   （`inGame=false`）。对照实验确认**与修改器无关**：未经修改的原始包同样如此，
   最可能原因是引擎对 `~/` 存档根目录的写操作挂起，导致游戏 `LoadAll()` 无法完成。
   此时实时数值仍可读改并回传，但 `burn/level/new` 等需要进入关卡的动作会返回
   `not-in-game`（这是**预期的守卫行为**，不是崩溃）。
2. 金币的落地持久化建议用 `/save-coins`（离线改存档），因为游戏内 `saveGame()`
   在同一环境下同样会挂起。
3. 状态时长单位为**帧**（游戏按 60fps 硬编码），修改器按 60fps 把"秒"换算成帧。
4. `/level down` 只能回退**可逆**的升级（modifier 记账型与进化进度卡）；
   字段型升级/进化不可逆，会返回 `upgrade-not-reversible` 并且**不改动任何状态**。
5. `/install` 每次重写约 240 MB 的游戏包（约 10–20 秒）。
6. **首次运行需要联网**下载 Node.js 便携版（约 30 MB）；失败时会依次尝试
   nodejs.org、npmmirror、清华、阿里云、华为云镜像，并给出手动安装指引。
   下载成功后完全离线可用。

### 没有 Node.js 时会发生什么

`start.cmd` 的检测顺序：

1. `PATH` 里的 `node`
2. 常见安装目录（`%ProgramFiles%\nodejs`、`%LOCALAPPDATA%\Programs\node`、`%APPDATA%\npm` 等）
3. 上次自动下载的 `runtime\node\node.exe`
4. 都没有 → 调用 `tools/bootstrap-node.ps1` 自动下载并校验 SHA-256，解压到 `runtime\node\`

自动下载失败时不会留下半成品：脚本会删除未通过的压缩包并给出两种手动方案
（官网安装包，或手动解压到 `runtime\node`）。全程不修改系统 PATH、不写注册表。

---

## 排障

### `start.cmd` 窗口一闪而过

已修复：旧版批处理含中文 + 裸 LF + 文件内 `chcp`，`cmd.exe` 会解析错位并误执行
`exit /b 1`。当前 `start.cmd` 是**纯 ASCII + CRLF + `goto` 结构 + 永远 `pause`**。

### 仍闪退时怎么看到错误

```powershell
cd /d "路径\glyphica-trainer"
cmd /k start.cmd
```

### 端口 48731 被占用

上一次修改器窗口没关干净。结束残留进程：

```powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'trainer\.mjs' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

或换端口启动：`node trainer.mjs --port 48732`（注意：换端口后实时修改不可用）。

---

## 自检

```powershell
node tools/selftest.mjs
```

当前 **38/38 通过**：`.spk` 往返逐字节一致、存档编解码与独立实现一致、补丁幂等 +
语法校验、临时目录 install→verify→uninstall 还原一致、TCP 协议与动作透传、
修改器消息队列（一次性指令不重放）。

端到端联调（会启动游戏）：

```powershell
node tools/test-live.mjs
```

当前 **22/22 通过**：实时改值回读、8 类动作回执、`reroll` 数值级验证（7 → 10、上限 9）。

---

## 目录结构

```
├── start.cmd                 # Windows 启动器（ASCII/CRLF；自动检测并下载 Node.js）
├── trainer.mjs               # 命令窗 UI、双语、命令分发
├── lib/
│   ├── i18n.mjs              # 英/中词条
│   ├── env.mjs               # 路径与偏好
│   ├── ipc.mjs               # TCP 服务端
│   ├── live-state.mjs        # 待发送状态与一次性指令队列（可单测）
│   ├── spk.mjs               # .spk 读写
│   ├── patch.mjs             # 注入 / 卸载 / 校验（自包含，直接从包读写）
│   └── save.mjs              # 存档编解码（DJB2 + XOR）
├── payload/
│   └── modifier_bridge.js    # 注入到游戏内的桥接与动作实现
├── tools/
│   ├── bootstrap-node.ps1    # 无 Node.js 时自动下载便携运行时（SHA-256 校验）
│   ├── selftest.mjs          # 38 项自检
│   ├── test-live.mjs         # 端到端联调
│   ├── probe-startup.mjs     # 启动诊断（观察 inGame 变化）
│   ├── check-syntax.mjs      # ES Module 语法检查器
│   └── publish.mjs           # 一键发布到 GitHub
├── runtime/                  # 自动下载的便携版 Node.js（git 忽略）
└── backups/                  # 原始包备份（git 忽略）
```

---

## 许可

代码以 [MIT](LICENSE) 许可发布。游戏《Glyphica》及其资源版权归原作者所有，
本仓库**不包含**任何游戏文件、资源或反编译产物。
