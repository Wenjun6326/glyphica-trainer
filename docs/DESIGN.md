# 设计说明 / Design notes

本文记录修改器所依赖的三个逆向结论，以及注入与通信协议的设计取舍。
**不包含游戏源码**，只描述格式与接口契约。

---

## 1. 容器格式：`glyphica.spk`（neoSphere 包 v1）

16 字节头 + 连续 zlib 数据区 + 文件末尾明文索引。

| 偏移 | 类型 | 字段 | 说明 |
| ---: | --- | --- | --- |
| 0x00 | char[4] | magic | `.spk` |
| 0x04 | u16 | version | 固定 `1` |
| 0x06 | u32 | numFiles | 成员数 |
| 0x0A | u32 | idxOffset | 索引区绝对偏移 |
| 0x0E | u16 | reserved | 读取但未使用 |

索引项（顺序存放）：

```
u16 method        // 必须 == 1（zlib）；其他值引擎拒绝
u16 pathSize      // 路径字节数，含结尾 NUL
u32 offset        // 绝对偏移
u32 fileSize      // 解压后大小
u32 compressSize  // 压缩后大小
char[pathSize]    // 路径（含 NUL）；"#/" 前缀=引擎系统树，无前缀=游戏根
```

要点：

- 每个成员是**独立的 zlib 流**，互不关联；
- 引擎**不做** CRC / 签名 / 沙箱校验，只检查 `method == 1`；
- 因此可以安全地"读全部 → 改其中几个 → 重新打包"，
  这也是本修改器自包含安装（无需预解包目录）的基础；
- 重打包后体积可能略变（不同 zlib 实现的合法输出不同），这不影响加载。

## 2. 存档格式

```
u32 LE  DJB2 哈希(bytes[4..])
bytes[i] = JSON.charCodeAt(i) ^ key      // key: 186（正式）/ 961（试玩）
```

- 8 位截断意味着 JSON 必须为 ASCII；
- 写回前必须做**编解码往返校验**，否则会静默丢字；
- 头哈希不匹配说明不是该存档或被外部改过，应报错而不是猜测。

存档目录：`<Documents>\Sphere Saves\<saveID>\`，`saveID` 取自 `game.json`。

---

## 3. 注入点

| 文件 | 改动 | 目的 |
| --- | --- | --- |
| `scripts/core/main.js` | +1 行 import、`on_update()` 内 +1 行调用 | 提供每帧执行的入口 |
| `scripts/core/console.js` | 末尾 +1 行 `global.__glyphicaCheat = cheatObject` | 暴露游戏内置作弊对象（30+ 命令） |
| `scripts/core/modifier_bridge.js` | 新增文件 | TCP 桥接 + 动作实现 |

纪律：

- 补丁按**唯一锚点**替换，锚点缺失即中止；
- 补丁函数**幂等**（已含标记直接返回）；
- 三份源码在写包前用 `vm.SourceTextModule` 编译校验，失败即回滚；
- 任何 `Module`/语法错误都会让游戏黑屏，所以必须 fail closed。

---

## 4. 通信协议

传输：`127.0.0.1:48731`，换行分隔 JSON，UTF-8 安全子集（逐字节 ASCII）。

### 上行（游戏 → 修改器）

| type | 载荷 |
| --- | --- |
| `hello` | `{api, now}` |
| `status` | `{inGame, coins, health, maxHealth, shields, maxShields, immortal, autoWpm, reroll, maxReroll, level, omen, levelUpCount, enemyCount, weaponCount, weapons[], hasBoss, seq, error, action}` |
| `ack` / `err` | 应用指令后的即时回执（同 status 结构） |

### 下行（修改器 → 游戏）

```jsonc
{
  "seq": 123,               // 状态版本，桥接按 seq 去重
  "coins": 999999,          // 可选：金币
  "health": 9999,           // 可选：血量
  "maxShields": 9,          // 可选：护盾上限
  "immortal": true,         // 可选：无敌
  "autoWpm": 400,           // 可选：自动输入
  "cheat": "allweapons",    // 可选：内置作弊命令透传
  "cheatSeq": 5,            // 一次性
  "action": "burn 10",      // 可选：扩展动作
  "actionSeq": 8            // 一次性，按 seq 去重
}
```

### 动作（`action`）

| 动作 | 参数 | 作用 |
| --- | --- | --- |
| `burn` | 秒 | 全体敌人挂 `heatStatus`，并把时长改写为 `秒×帧率` |
| `freeze` | 秒 | 全体敌人挂 `coldStatus` |
| `slow` | 秒 | 全体敌人挂 `chemicalStatus` |
| `kill` | `noreward`? | 有奖励击杀 / 无奖励清理 |
| `levelUp` | 轮数 | 每把武器各应用 N 张随机升级卡 |
| `levelDown` | `all`? | 回退最后一条可逆升级 |
| `newCard` | `upgrade`/`loot`/`evolution` | 弹出对应卡片界面 |
| `xp` | 经验值 | 加经验（溢出自动触发升级提示） |
| `unlock` | — | 解锁炮塔 + 发放全部武器 |
| `evolveAll` | — | 每把武器触发进化 |
| `reroll` | `<n>` / `+<n>` / `max <n>` | 设置 / 增加 / 提升上限卡片重随次数 |
| `listWeapons` | — | 返回武器进度 |

**守卫设计**：除 `listWeapons`/`unlock` 外，所有动作在"不在关卡内"时返回
`{ok:false, error:'not-in-game'}` 且**不做任何修改**。这让动作在菜单/加载画面
被误触发时是安全的、可观测的。修改器会把 `ok:false` 显示为红色并带上原因。

### 时长单位

游戏内部计时按 **60fps 的帧数**硬编码；桥接用 `Sphere.frameRate`（缺失时回退 60）
把"秒"换算为帧。这是本项目里唯一依赖"帧率恒定"的假设，已在文档中标注为限制。

---

## 5. 为什么用 TCP 而不是文件

开发过程中实测：

| 操作 | 结果 |
| --- | --- |
| `File.exists('~/x')` | 正常返回 |
| `File.load('@/game.json')` | 正常返回 |
| `File.save('~/x', …)` | **挂起**：既不 resolve 也不 reject |

文件 IPC 会因此永久失效。引擎自带 `Socket` 可用，且用法可参考其
`game_modules/webSockets.js`（`connectTo/asyncWrite/asyncRead`）。

**坑**：`asyncRead(n)` 等待"恰好 n 字节"，命令只有几十字节时永远读不到；
必须逐字节读后按行聚合。

---

## 6. 验证策略

- 自检在临时目录做破坏性测试，绝不碰真实游戏目录；
- 容器往返用**逐成员 SHA-256** 与原始包比对，而不是"能解开就行"；
- 端到端只在**回读到新值**时算通过；
- 修改器无效时先跑**未修改的原始产物**做对照，避免把环境问题误判成补丁问题。
