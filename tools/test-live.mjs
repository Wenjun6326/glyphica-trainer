// test-live.mjs — 端到端联调：启动游戏，验证 TCP 桥接的连接、状态回传、实时改值与动作通道
import { spawn } from 'node:child_process'
import path from 'node:path'
import { createIpcServer, DEFAULT_PORT } from '../lib/ipc.mjs'

const GAME_DIR = process.env.GLYPHICA_DIR ?? 'D:\\neosphere'
const PORT = DEFAULT_PORT
const seen = []
let connected = false
let firstHello = null

const ipc = createIpcServer({
	port: PORT,
	onConnect: () => { connected = true },
	onHello: (m) => { firstHello = m; console.log('[test] hello:', JSON.stringify(m)) },
	onStatus: (m) => {
		seen.push(m)
		if (m.action) {
			const r = m.action.result || {}
			console.log(`[test] action=${m.action.name} ok=${m.action.ok} ${m.action.ok ? JSON.stringify(r).slice(0, 160) : `error=${r.error}`}`)
		} else if (seen.length <= 4 || seen.length % 15 === 0) {
			console.log(`[test] status#${seen.length}: inGame=${m.inGame} coins=${m.coins} wpm=${m.autoWpm} enemies=${m.enemyCount}`)
		}
	},
})

await ipc.listen()
console.log(`[test] 监听 127.0.0.1:${PORT}`)

const child = spawn(path.join(GAME_DIR, 'neosphere.exe'), [], { cwd: GAME_DIR, stdio: 'ignore' })
console.log(`[test] 启动游戏 PID ${child.pid}`)

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const deadline = Date.now() + 90_000
while (!firstHello && Date.now() < deadline) await wait(1000)

function summarize(ok, name, detail = '') {
	console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
	return ok
}

let pass = 0
let fail = 0
const assert = (ok, name, detail) => (summarize(ok, name, detail) ? pass++ : fail++)

if (!firstHello) {
	assert(false, '90 秒内收到 bridge hello')
	child.kill()
	ipc.stop()
	console.log(`\n=== 结果: ${pass} 通过, ${fail} 失败 ===`)
	process.exit(1)
}
assert(Boolean(firstHello), '收到 bridge hello', `api=${firstHello.api}`)
assert(connected, '连接建立')

await wait(1200)
assert(seen.length > 0, '收到状态帧', `${seen.length} 帧`)

// ---- 实时数值 ----
const seq = Date.now() * 1000
ipc.send({ seq, coins: 123456, autoWpm: 300, immortal: true, maxShields: 9 })
await wait(1500)
ipc.send({ seq: seq + 1, coins: 777888, autoWpm: 600 })
await wait(3000)
assert(seen.some((m) => m.coins === 777888), '金币实时生效并回读 (777888)')
assert(seen.some((m) => m.autoWpm === 600), '自动输入实时生效并回读 (600)')
assert(seen.some((m) => m.immortal === true), '无敌实时生效')
assert(seen.some((m) => m.maxShields === 9), '护盾上限实时生效 (9)')

// ---- 动作通道 ----
const actions = ['listWeapons', 'burn 5', 'freeze 5', 'levelUp 1', 'levelDown', 'newCard upgrade', 'xp 1000', 'kill', 'reroll 7', 'reroll +3', 'reroll max 9']
let actionSeq = Date.now() * 1000
for (const action of actions) {
	// 状态帧在低帧率下会很慢，用桥接回执里的时间戳判断是否为本条动作（避免匹配到旧回执）
	const before = seen.length
	const sentAt = Date.now()
	ipc.send({ seq: ++actionSeq, action, actionSeq })
	const name = String(action).split(' ')[0]
	let hit = null
	const okWait = Date.now() + 15000
	while (Date.now() < okWait) {
		hit = seen.slice(before).find((m) => m.action && m.action.name === name && Number(m.action.ts) >= sentAt - 50)
		if (hit) break
		await wait(200)
	}
	assert(Boolean(hit), `动作已送达并回执: ${action}`, hit ? (hit.action.ok ? 'ok' : `error=${(hit.action.result || {}).error}`) : '无回执')
}

// ---- 重随次数（数值级验证） ----
assert(seen.some((m) => typeof m.reroll === 'number'), '状态回传包含重随次数 reroll')
assert(seen.some((m) => m.reroll === 7), 'reroll 7 生效（状态回读 7）')
assert(seen.some((m) => m.reroll === 10), 'reroll +3 生效（状态回读 10）')
assert(seen.some((m) => m.maxReroll === 9), 'reroll max 9 生效（上限回读 9）')

// ---- 汇总 ----
const last = seen[seen.length - 1] || {}
console.log('\n=== 结果 ===')
console.log(`  连接: ${firstHello ? 'YES' : 'NO'} | 状态帧: ${seen.length} | inGame: ${last.inGame}`)
console.log(`  最后状态: ${JSON.stringify({ inGame: last.inGame, coins: last.coins, enemies: last.enemyCount, weapons: last.weaponCount, error: last.error })}`)
const actionResults = seen.filter((m) => m.action).map((m) => `${m.action.name}=${m.action.ok ? 'ok' : (m.action.result || {}).error}`)
console.log(`  动作结果: ${actionResults.join(', ')}`)
console.log(`\n=== 结果: ${pass} 通过, ${fail} 失败 ===`)

child.kill()
ipc.stop()
process.exit(fail ? 1 : 0)
