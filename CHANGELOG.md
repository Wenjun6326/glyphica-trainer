# Changelog / 更新日志

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [1.2.0] — 2026-12-11

### 新增

- **卡片重随次数**：`/reroll <n>` 设为 n、`/reroll +<n>` 增加、`/reroll max <n>` 提升上限并补满
  - 重随（reroll）是升级/战利品卡片界面的重抽次数，`reroll` / `maxReroll` 为全局面量
  - 写入后调用 `ui.buttonHints.refreshReRoll()` 刷新 HUD；若直接写全局未生效则回退到游戏自带的
    `cheat.reroll(delta)` 增量接口
  - `/status` 新增「重随 x/y」一行

### 修复

- **一次性指令被重放**：此前 `/cheat` 的序号在每次状态发送时都会递增，导致后续任何命令都会重新执行
  上一条作弊指令；动作字段在游戏重连后也会重放。现在把待发送状态抽到 `lib/live-state.mjs`，
  一次性指令（cheat/action）只在触发它的那条消息里出现一次，并新增单测覆盖
- **`/unlock` 炮塔键名错误**：`Splattershot` 应为 `SplatterShot`，此前该炮塔无法被解锁
- **`/new` 在自动升级开启时静默选卡**：`autoLevel` 为真时 `levelUp()` 会自动应用升级而不弹界面；
  现在临时关闭 `autoLevel` 并在回执里标记 `autoLevelDisabled`
- **`/level down` 回退进化进度卡可能破坏状态**：`evolutionAdd()` 跨阈值时会提升 `evolutionLevel`
  并重算 `maxEvolution`，无法安全回退；现在仅当 `evolutionLevel === 1` 且进化点足够时才回退，
  否则明确返回 `evolution-progress-not-reversible` / `evolution-progress-insufficient`
- **`start.cmd` 会误用损坏的 runtime**：现在先执行 `runtime\node\node.exe -v` 验证，失败则重新引导
- **`bootstrap-node.ps1` 哈希不匹配即失败**：改为拒绝该镜像并继续尝试下一个源
- 帮助列表补充 `/clear` 与 `/reroll`

### 验证

- 自检新增「修改器消息队列」分节（一次性指令不重放、0/false 有效值、未知字段拒绝等），共 **38/38 通过**
- 端到端新增 `reroll` 数值级断言：状态回读 `7` / `10`、上限 `9`，共 **22/22 通过**

## [1.1.0] — 2026-12-10

**无需预装 Node.js**：启动器会自动检测，缺失时自动下载便携运行时。

### 新增

- **Node.js 自动检测与安装**（`start.cmd` + `tools/bootstrap-node.ps1`）
  - 检测顺序：`PATH` → 常见安装目录 → 上次下载的 `runtime\node\` → 自动下载
  - 下载源按顺序回退：nodejs.org → npmmirror → 清华 → 阿里云 → 华为云
  - 校验官方 `SHASUMS256.txt` 的 SHA-256（源不提供时跳过并提示）
  - 解压优先用系统 `tar.exe`（PS 5.1 的 `Expand-Archive` 对大 zip 不可靠），失败再回退
  - 解压到 `runtime\node\`（已加入 `.gitignore`），不修改系统 PATH、不写注册表
  - 失败时清理半成品并给出两种手动方案
  - 支持 `HTTPS_PROXY` / `HTTP_PROXY` 代理环境变量
- 修改器 banner 显示当前 `node` 版本，便于排查环境问题

### 修复

- 引导脚本在"从 PowerShell 7 启动 Windows PowerShell 5.1"的环境下
  `Get-FileHash` 等模块命令不可用（继承的 `PSModulePath` 指向 PS7）：
  改用零依赖的 .NET SHA-256 实现，并防御性修复 `PSModulePath`
- `tools/publish.mjs` 的 Release 正文改为自动取 CHANGELOG 里最新的版本小节
  （之前硬编码 `1.0.0`）

### 验证

- 清空 `PATH` 后运行 `start.cmd`：检测到缺失 → 下载 → **SHA-256 校验通过** →
  解压 → `node -v` 通过 → 自动继续启动修改器（退出码 0），`runtime\node\` 就位
- 已有 Node.js 时走原路径，不触发下载

## [1.0.0] — 2026-12-10 · 正式版

首个正式版本。字体中文界面 + 英/中双语，实时 TCP 控制，自包含安装。

### 新增

- **武器升级 / 降级**：`/level up [轮数]`、`/level down [all]`
  - 升级：为每把武器从当前可用卡池随机应用升级卡（自动跳过进化卡）
  - 降级：回退最后一条**可逆**升级（modifier 记账型 / 进化进度卡）；
    不可逆时返回 `upgrade-not-reversible` 且不改动任何状态
- **弹出卡片界面**：`/new [upgrade|loot|evolution]`
  - 升级卡（3 选 1）、战利品卡、进化卡三条入口
- **战斗动作**：`/burn <秒>`、`/freeze <秒>`、`/slow <秒>`、`/kill [noreward]`、`/clear`
  - 状态时长按 60fps 由"秒"换算为帧
- **成长与解锁**：`/xp <经验>`、`/unlock`、`/evolve`（全体进化）、`/weapons`（进度查看）
- **动作通道**：协议新增 `action` / `actionSeq`，逐动作回执
  `{name, ok, result}`，一次性动作天然幂等（按 seq 去重）
- **状态面板扩展**：`inGame`、敌人数、待选升级数、等级/难度、武器进度、最近动作
- **CLI**：`--version`、`--help`、`--port`、`--lang`、`--game`、`--no-color`
- **自包含安装器**：直接从游戏 `glyphica.spk` 读取并打补丁，不再需要预先解包目录

### 变更

- 默认界面语言为中文；`/help` 按功能分组重排
- 状态提示更明确：未连接 / 未安装 / 端口占用分别给可操作建议

### 修复

- `start.cmd` 双击闪退：批处理改为纯 ASCII + CRLF + `goto` 结构 + 永远 `pause`
  （旧版"中文 + 裸 LF + 文件内 `chcp`"会让 `cmd.exe` 解析错位并误执行 `exit /b 1`）
- 端口占用时不再静默失败：中英双语提示并降级为"仅离线可用"
- 关闭窗口 / Ctrl+C 注册清理，避免残留 Node 进程占用端口
- 桥接改用逐字节 `asyncRead`（引擎 API 等待"恰好 N 字节"，否则命令永远读不到）

### 验证

- `tools/selftest.mjs`：**28/28 通过**
  - `.spk` 重打包后 778 个成员与原始包**逐字节一致**、索引长度恒等式成立
  - 存档编解码往返一致、与独立实现字节一致、篡改可检出
  - 注入幂等 + 三份源码语法校验通过
  - 临时目录 `install → verify → uninstall` 后与原包逐字节一致
  - TCP：监听/连接/hello/status/下发/动作透传/断开 全通过
- `tools/test-live.mjs`：**15/15 通过**（真实启动游戏）
  - 连接成功；金币 `777888`、自动输入 `600`、无敌、护盾上限 `9` 全部实时回读
  - 8 个动作全部送达并逐条回执（`listWeapons` 成功；需在局内的动作正确返回 `not-in-game` 守卫）

### 已知限制

- 测试环境中游戏本体停留启动画面（与修改器无关，原始包对照同样如此），
  因此"局内效果"未能在本机肉眼验证；协议层与守卫逻辑已验证。
- 游戏内 `saveGame()` 在同环境挂起，金币持久化请用离线 `/save-coins`。
