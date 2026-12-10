// probe-startup.mjs — 观察游戏启动过程，用于诊断"卡在启动画面"
//
// 每 15 秒打印一次桥接回传的状态；状态变化（inGame/等级/敌人数）会高亮。
// 用法：
//   node tools/probe-startup.mjs                 # 观察 240 秒
//   set PROBE_SECONDS=600 && node tools/probe-startup.mjs
//   set GLYPHICA_DIR=D:\neosphere && node tools/probe-startup.mjs
//
// 前置：已执行 /install（否则桥接不存在，脚本只会显示"尚无状态"）。
import { spawn } from 'node:child_process'
import path from 'node:path'
import { createIpcServer, DEFAULT_PORT } from '../lib/ipc.mjs'

const GAME_DIR = process.env.GLYPHICA_DIR ?? 'D:\\neosphere'
const DURATION = Math.max(15, Number(process.env.PROBE_SECONDS ?? 240) | 0)
const STEP = 15

let last = null
let lastLine = ''

const ipc = createIpcServer({
	port: DEFAULT_PORT,
	onStatus: (m) => {
		last = m
	},
})

try {
	await ipc.listen()
} catch (e) {
	console.error(`[probe] 端口 ${DEFAULT_PORT} 不可用：${e.message}`)
	process.exit(1)
}

const child = spawn(path.join(GAME_DIR, 'neosphere.exe'), [], { cwd: GAME_DIR, stdio: 'ignore' })
console.log(`[probe] 启动 PID ${child.pid}，观察 ${DURATION}s`)

for (let t = 0; t <= DURATION; t += STEP) {
	await new Promise((r) => setTimeout(r, STEP * 1000))
	if (!last) {
		console.log(`[${String(t).padStart(3)}s] 尚无状态（桥接未连接或补丁未安装）`)
		continue
	}
	const line = `inGame=${last.inGame} level=${last.level} enemies=${last.enemyCount} weapons=${last.weaponCount} coins=${last.coins}`
	const changed = lastLine && line !== lastLine
	console.log(`[${String(t).padStart(3)}s] ${changed ? '★ ' : '  '}${line}${last.error ? ` err=${last.error}` : ''}`)
	lastLine = line
}

child.kill()
ipc.stop()
console.log('[probe] 结束')
