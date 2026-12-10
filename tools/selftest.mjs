/**
 * selftest.mjs — 修改器自检（不触碰真实游戏目录）
 *
 *   1. .spk 写入器往返：用原始游戏包重打包 → 逐成员与原始包比对 SHA-256
 *   2. 存档编解码：往返一致 + 篡改检测 + 独立实现交叉校验
 *   3. 补丁函数：锚点命中 + 幂等 + 注入后语法校验
 *   4. 端到端：在临时目录复制游戏 → install → verify → uninstall → 还原后与原包一致
 *   5. TCP 通信协议：监听/连接/hello/status/下发/动作透传/断开
 *
 * 用法: node modifier/tools/selftest.mjs
 *   可用环境变量 GLYPHICA_DIR 指定游戏目录（默认 D:\neosphere）
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

import { readSpk, readEntryData, writeSpk } from '../lib/spk.mjs'
import { mangleData, demangle, defaultSave, editSave, KEY_NORMAL } from '../lib/save.mjs'
import { patchMainJs, patchConsoleJs, validateSyntax, install, uninstall, verifyPackage, isInstalled, listBackups } from '../lib/patch.mjs'
import { createIpcServer } from '../lib/ipc.mjs'
import { createLiveState } from '../lib/live-state.mjs'
import { MODIFIER_ROOT, PROJECT_ROOT, SPK_NAME, EXE_NAME, BRIDGE_NAME } from '../lib/env.mjs'

const GAME_DIR = process.env.GLYPHICA_DIR ?? 'D:\\neosphere'
const PRISTINE = path.join(PROJECT_ROOT, 'extracted')
const tmpRoot = fs.mkdtempSync(path.join(MODIFIER_ROOT, '.selftest-'))

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
let pass = 0
let failed = 0
function check(name, cond, detail = '') {
	if (cond) {
		pass++
		console.log(`  PASS  ${name}`)
	} else {
		failed++
		console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
	}
}

/* ---------------------------------------------------------------- 1. spk */
console.log('\n[1] .spk 写入器往返（以原始游戏包为基准）')
const originalSpk = path.join(GAME_DIR, SPK_NAME)
// 若游戏包已被注入补丁，则以最新备份（原始包）为基线，保证自检在"已安装/未安装"两种状态下都能跑
let baselineSpk = originalSpk
let baselineNote = ''
if (fs.existsSync(originalSpk)) {
	try {
		if (isInstalled(GAME_DIR)) {
			const backups = listBackups()
			if (backups.length) {
				baselineSpk = backups[0].path
				baselineNote = `游戏包已打补丁，改用原始备份作为基线 (${path.basename(baselineSpk)})`
			}
		}
	} catch {
		/* ignore */
	}
}
if (baselineNote) console.log(`  注意: ${baselineNote}`)

if (!fs.existsSync(baselineSpk)) {
	console.log(`  SKIP  找不到 ${baselineSpk}（可用 GLYPHICA_DIR 指定）`)
} else {
	const origPkg = readSpk(baselineSpk)
	const origSums = new Map()
	for (const e of origPkg.entries) origSums.set(e.name, sha(readEntryData(origPkg, e)))
	console.log(`  原始包: ${origPkg.numFiles} 成员, ${origPkg.size} 字节`)

	const files = origPkg.entries.map((e) => ({ name: e.name, data: readEntryData(origPkg, e) }))
	const outSpk = path.join(tmpRoot, 'roundtrip.spk')
	const t0 = Date.now()
	writeSpk(outSpk, files)
	console.log(`  重打包耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s, 大小 ${fs.statSync(outSpk).size}`)

	const newPkg = readSpk(outSpk)
	check('成员数一致', newPkg.numFiles === origPkg.numFiles)
	let mismatch = 0
	const newNames = new Set(newPkg.entries.map((e) => e.name))
	for (const n of origSums.keys()) if (!newNames.has(n)) mismatch++
	for (const e of newPkg.entries) if (origSums.get(e.name) !== sha(readEntryData(newPkg, e))) mismatch++
	check('全部成员内容与原始包逐字节一致', mismatch === 0, `${mismatch} 个不一致`)
	const idxLen = newPkg.entries.reduce((n, e) => n + 16 + e.pathSize, 0)
	check('索引长度恒等式', idxLen === newPkg.size - newPkg.idxOffset, `${idxLen} != ${newPkg.size - newPkg.idxOffset}`)

	// 若本机还有解包目录，额外做一次投影一致性校验
	if (fs.existsSync(path.join(PRISTINE, '_manifest.json'))) {
		const manifest = JSON.parse(fs.readFileSync(path.join(PRISTINE, '_manifest.json'), 'utf8'))
		let diskMismatch = 0
		for (const e of manifest.entries) {
			const disk = path.join(PRISTINE, e.rel)
			if (!fs.existsSync(disk)) { diskMismatch++; continue }
			if (sha(fs.readFileSync(disk)) !== origSums.get(e.name)) diskMismatch++
		}
		check('解包目录与原始包一致（若存在）', diskMismatch === 0, `${diskMismatch} 个不一致`)
	}
}

/* --------------------------------------------------------------- 2. save */
console.log('\n[2] 存档编解码')
const obj = editSave(defaultSave(), { coins: 123456, coinsTotal: 999999 })
const bytes = mangleData(obj, KEY_NORMAL)
const back = demangle(bytes, KEY_NORMAL)
check('往返一致', JSON.stringify(back) === JSON.stringify(obj))
check('头部 4 字节为 DJB2', bytes.length === JSON.stringify(obj).length + 4)

function refHash(arr) {
	let h = 5381
	for (let i = 4; i < arr.length; i++) {
		h = ((h << 5) + h) + arr[i]
		h = h & h
	}
	return h | 0
}
const json = JSON.stringify(obj)
const ref = new Uint8Array(json.length + 4)
for (let i = 4; i < ref.length; i++) ref[i] = json.charCodeAt(i - 4) ^ KEY_NORMAL
const h = refHash(ref)
ref[0] = h & 0xff
ref[1] = (h >>> 8) & 0xff
ref[2] = (h >>> 16) & 0xff
ref[3] = (h >>> 24) & 0xff
check('与独立实现字节一致', Buffer.compare(Buffer.from(ref), bytes) === 0)

const tampered = Buffer.from(bytes)
tampered[10] ^= 0xff
check('篡改后哈希校验失败', demangle(tampered, KEY_NORMAL) === undefined)

/* --------------------------------------------------------------- 3. patch */
console.log('\n[3] 补丁函数')
let mainSrc = ''
let consoleSrc = ''
try {
	const pkg = readSpk(baselineSpk)
	const mainEntry = pkg.entries.find((e) => e.name === 'scripts/core/main.js')
	const consoleEntry = pkg.entries.find((e) => e.name === 'scripts/core/console.js')
	if (mainEntry) mainSrc = readEntryData(pkg, mainEntry).toString('utf8')
	if (consoleEntry) consoleSrc = readEntryData(pkg, consoleEntry).toString('utf8')
} catch {
	/* ignore */
}
if (!mainSrc || !consoleSrc) {
	console.log('  SKIP  找不到原始包中的 main.js / console.js')
} else {
	const mainPatched = patchMainJs(mainSrc)
	const consolePatched = patchConsoleJs(consoleSrc)
	check('main.js 注入 import', mainPatched.includes("import { modifierBridgeTick } from './modifier_bridge.js'"))
	check('main.js 注入调用', mainPatched.includes('modifierBridgeTick()'))
	check('main.js 仅注入一次（幂等）', patchMainJs(mainPatched) === mainPatched)
	check('console.js 暴露作弊对象', consolePatched.includes('global.__glyphicaCheat = cheatObject'))
	check('console.js 幂等', patchConsoleJs(consolePatched) === consolePatched)
	const bridgeSrc = fs.readFileSync(path.join(MODIFIER_ROOT, 'payload/modifier_bridge.js'), 'utf8')
	validateSyntax([
		{ name: 'main.js', code: mainPatched },
		{ name: 'console.js', code: consolePatched },
		{ name: 'modifier_bridge.js', code: bridgeSrc },
	])
	check('注入源码语法校验通过', true)
	check('桥接模块含动作通道', bridgeSrc.includes('actionSeq') && bridgeSrc.includes('ACTIONS.burn'))
	check('桥接模块含重随动作与状态字段', bridgeSrc.includes('ACTIONS.reroll') && bridgeSrc.includes('maxReroll'))
}

/* ----------------------------------------------------------- 4. end-to-end */
console.log('\n[4] 端到端：临时目录 install → verify → uninstall')
if (!fs.existsSync(baselineSpk)) {
	console.log('  SKIP  找不到原始游戏包')
} else {
	const sandbox = path.join(tmpRoot, 'game')
	fs.mkdirSync(sandbox, { recursive: true })
	fs.copyFileSync(path.join(GAME_DIR, EXE_NAME), path.join(sandbox, EXE_NAME))
	fs.copyFileSync(baselineSpk, path.join(sandbox, SPK_NAME))
	const beforeSha = sha(fs.readFileSync(path.join(sandbox, SPK_NAME)))
	const backupsBefore = new Set(listBackups().map((b) => b.name))

	const inst = install({ gameDir: sandbox })
	const origCount = readSpk(baselineSpk).numFiles
	check('安装后成员数 +1', inst.numFiles === origCount + 1, String(inst.numFiles))
	check('已标记为已安装', isInstalled(sandbox))
	const ver = verifyPackage(sandbox)
	check('校验无问题', ver.problems.length === 0, ver.problems.join('; '))
	check('桥接文件存在', ver.hasBridge)

	const restored = uninstall({ gameDir: sandbox })
	const afterSha = sha(fs.readFileSync(path.join(sandbox, SPK_NAME)))
	check('卸载后与原包逐字节一致', beforeSha === afterSha)
	check('卸载后不再标记安装', !isInstalled(sandbox))
	console.log(`  还原来源: ${path.basename(restored.restored)}`)
	for (const b of listBackups()) {
		if (!backupsBefore.has(b.name)) fs.rmSync(b.path, { force: true })
	}
}

/* ----------------------------------------------------------- 5. TCP IPC */
console.log('\n[5] TCP 通信协议')
{
	const net = await import('node:net')
	const port = 49000 + Math.floor(Math.random() * 500)
	const got = { connect: false, hello: null, status: [], disconnected: false, fromServer: '' }
	const ipc = createIpcServer({
		port,
		onConnect: () => { got.connect = true },
		onHello: (m) => { got.hello = m },
		onStatus: (m) => got.status.push(m),
		onDisconnect: () => { got.disconnected = true },
	})
	await ipc.listen()
	check('服务端监听成功', ipc.port === port)

	const client = net.connect(port, '127.0.0.1')
	const clientGot = new Promise((resolve) => {
		client.on('data', (d) => {
			got.fromServer += d.toString('latin1')
			if (got.fromServer.includes('\n')) resolve(true)
		})
	})
	await new Promise((r) => client.on('connect', r))
	await new Promise((r) => setTimeout(r, 100))
	check('游戏侧连接触发 onConnect', got.connect)

	client.write(`${JSON.stringify({ type: 'hello', api: 3 })}\n`)
	client.write(`${JSON.stringify({ type: 'status', coins: 123, autoWpm: 600, inGame: true })}\n`)
	await new Promise((r) => setTimeout(r, 150))
	check('收到 hello 帧', got.hello?.type === 'hello' && got.hello.api === 3)
	check('收到 status 帧', got.status.some((m) => m.coins === 123 && m.autoWpm === 600))

	ipc.send({ seq: 1, coins: 999, action: 'burn 5', actionSeq: 7 })
	const payload = await Promise.race([clientGot, new Promise((r) => setTimeout(() => r(null), 800))])
	check('服务端可下发指令', Boolean(payload) && got.fromServer.includes('"coins":999'))
	check('动作字段可透传', got.fromServer.includes('"action":"burn 5"') && got.fromServer.includes('"actionSeq":7'))

	client.destroy()
	await new Promise((r) => setTimeout(r, 150))
	check('断开触发 onDisconnect', got.disconnected)
	ipc.stop()
}

/* --------------------------------------------------- 6. 修改器消息队列 */
console.log('\n[6] 修改器消息队列（一次性指令不得重放）')
{
	const st = createLiveState()
	st.set('coins', 0)
	st.set('immortal', false)
	st.set('autoWpm', 600)
	const p1 = st.buildPayload(1)
	check('持续数值进入消息（0/false 也是有效值）', p1.coins === 0 && p1.immortal === false && p1.autoWpm === 600)
	check('未设置的字段被省略', !('health' in p1) && !('maxShields' in p1))
	check('普通消息不带一次性指令', !('cheat' in p1) && !('action' in p1))

	st.cheat('coins 100')
	st.action('burn 5')
	const p2 = st.buildPayload(2)
	check('作弊指令随消息发送一次', p2.cheat === 'coins 100' && p2.cheatSeq === 1)
	check('动作随消息发送一次', p2.action === 'burn 5' && p2.actionSeq === 1)
	const p3 = st.buildPayload(3)
	check('后续消息不再重放作弊指令', !('cheat' in p3) && !('cheatSeq' in p3))
	check('后续消息不再重放动作', !('action' in p3) && !('actionSeq' in p3))
	check('一次性队列已清空', st.peek().pendingCheat === null && st.peek().pendingAction === null)

	let threw = false
	try { st.set('nope', 1) } catch (e) { threw = true }
	check('拒绝未知字段', threw)
}

/* -------------------------------------------------------------- 清理/汇总 */
fs.rmSync(tmpRoot, { recursive: true, force: true })
console.log(`\n=== 结果: ${pass} 通过, ${failed} 失败 ===`)
process.exit(failed ? 1 : 0)
