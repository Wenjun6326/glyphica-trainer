// probe-load.mjs — 观察游戏启动过程：每 15 秒读一次桥接状态，共 240 秒
import { spawn } from 'node:child_process'
import path from 'node:path'
import { createIpcServer, DEFAULT_PORT } from '../lib/ipc.mjs'

const GAME_DIR = process.env.GLYPHICA_DIR ?? 'D:\\neosphere'
const ipc = createIpcServer({ port: DEFAULT_PORT, onStatus: () => {} })
let last = null
ipc.server.on('connection', () => {})
const srv = createIpcServer({
	port: DEFAULT_PORT,
	onStatus: (m) => { last = m },
})
await srv.listen()
const child = spawn(path.join(GAME_DIR, 'neosphere.exe'), [], { cwd: GAME_DIR, stdio: 'ignore' })
console.log(`[probe] 启动 PID ${child.pid}`)
for (let t = 0; t <= 240; t += 15) {
	await new Promise((r) => setTimeout(r, 15000))
	if (last) {
		console.log(`[${t}s] inGame=${last.inGame} level=${last.level} enemies=${last.enemyCount} weapons=${last.weaponCount} coins=${last.coins} err=${last.error}`)
	} else {
		console.log(`[${t}s] 尚无状态`)
	}
}
child.kill()
srv.stop()
