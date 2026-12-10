#!/usr/bin/env node
/**
 * Glyphica 修改器 / Glyphica Trainer  v1.0.0
 * ------------------------------------------------------------------
 * Windows 命令窗操作界面 · 英/中双语 · TCP 实时控制 + 离线存档编辑
 *
 * 用法:
 *   start.cmd                      交互模式（双击 start.cmd）
 *   node trainer.mjs /coins 99999  单条命令模式（脚本化，适合测试）
 *   node trainer.mjs --lang en --port 48731 --game "D:\neosphere"
 */
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { spawn } from 'node:child_process'

import { t, normalizeLang, LANGS, LANG_NAMES, HELP_ORDER } from './lib/i18n.mjs'
import * as env from './lib/env.mjs'
import { createIpcServer, DEFAULT_PORT } from './lib/ipc.mjs'
import { readSaveFile, writeSaveFile, defaultSave, createSaveFile, editSave, pickSaveFile } from './lib/save.mjs'
import { install, uninstall, isInstalled, verifyPackage, listBackups } from './lib/patch.mjs'
import { createLiveState } from './lib/live-state.mjs'

export const VERSION = '1.2.0'

/* ------------------------------------------------------------------ 输出样式 */

const supportsColor = (() => {
	if (process.argv.includes('--no-color') || process.env.NO_COLOR) return false
	if (process.env.GLYPHICA_COLOR === '1') return true
	if (!process.stdout.isTTY) return false
	try {
		return typeof process.stdout.hasColors === 'function' ? process.stdout.hasColors() : false
	} catch {
		return false
	}
})()

const C = supportsColor
	? { reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m' }
	: { reset: '', bold: '', dim: '', red: '', green: '', yellow: '', cyan: '' }

const ok = (s) => console.log(`${C.green}[${t(lang, 'ok')}]${C.reset} ${s}`)
const warn = (s) => console.log(`${C.yellow}[${t(lang, 'warn')}]${C.reset} ${s}`)
const fail = (s) => console.log(`${C.red}[${t(lang, 'err')}]${C.reset} ${s}`)

/* -------------------------------------------------------------------- 参数 */

const prefs = env.loadPrefs()

function parseArgs(argv) {
	const out = { rest: [], command: null, flags: [] }
	const passthrough = []
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]
		if (a === '--lang' || a === '--language') out.langArg = argv[++i]
		else if (a === '--game') out.gameArg = argv[++i]
		else if (a === '--dir') out.saveDirArg = argv[++i]
		else if (a === '--port') out.portArg = Number(argv[++i])
		else if (a === '--no-color') continue
		else if (a === '--version' || a === '-v') out.flags.push('version')
		else if (a === '--help' || a === '-h') out.flags.push('help')
		else passthrough.push(a)
	}
	if (passthrough.length && passthrough[0].startsWith('/')) {
		out.command = passthrough[0]
		out.rest = passthrough.slice(1)
	}
	return out
}

const ARGS = parseArgs(process.argv.slice(2))
let lang = normalizeLang(ARGS.langArg) ?? normalizeLang(prefs.lang) ?? 'zh'
const port = Number.isFinite(ARGS.portArg) ? ARGS.portArg : (Number.isFinite(prefs.port) ? prefs.port : DEFAULT_PORT)
const gameDir = ARGS.gameArg ?? env.resolveGameDir(prefs)
const saveDir = env.resolveSaveDir({ create: true, prefs: { ...prefs, saveDir: ARGS.saveDirArg ?? prefs.saveDir } }).dir

/* ------------------------------------------------------------- 实时状态 */

const liveState = createLiveState()
let seqCounter = 0
let lastStatus = null
let connected = false
let liveDisabled = false

const ipc = createIpcServer({
	port,
	onConnect() {
		connected = true
		ok(t(lang, 'conn.connected', port))
	},
	onDisconnect() {
		connected = false
		warn(t(lang, 'conn.lost'))
	},
	onHello() {
		connected = true
		ok(t(lang, 'conn.connected', port))
	},
	onStatus(msg) {
		lastStatus = msg
	},
})

function nextSeq() {
	seqCounter = (seqCounter + 1) % 1000
	return Date.now() * 1000 + seqCounter
}

function sendState() {
	if (!ipc.isConnected()) return false
	const payload = liveState.buildPayload(nextSeq())
	const sent = ipc.send(payload)
	// 发送失败时把一次性指令放回队列，避免丢失
	if (!sent) {
		if (payload.cheat) liveState.cheat(payload.cheat)
		if (payload.action) liveState.action(payload.action)
	}
	return sent
}

/* ------------------------------------------------------------- 存档文件名 */

function guessSaveFileName(dir) {
	try {
		const ini = path.join(dir ?? '', 'steam_settings', 'configs.user.ini')
		if (dir && fs.existsSync(ini)) {
			const m = fs.readFileSync(ini, 'utf8').match(/account_steamid\s*=\s*(\d+)/)
			if (m) return `save_${parseInt(m[1], 10)}.sav`
		}
	} catch {}
	return 'save_default.sav'
}

function currentSaveFile() {
	const { file, files } = pickSaveFile(saveDir, null)
	if (file) return { file, files }
	return { file: { path: path.join(saveDir ?? '.', guessSaveFileName(gameDir)), name: guessSaveFileName(gameDir), missing: true }, files }
}

/* ----------------------------------------------------------------- 命令 */

function printBanner() {
	console.log(`${C.cyan}${C.bold}=== ${t(lang, 'banner.title')} v${VERSION} ===${C.reset}`)
	console.log(`${C.dim}${t(lang, 'banner.sub')}${C.reset}`)
	console.log(`${C.dim}${t(lang, 'banner.hint')}${C.reset}`)
	console.log('')
	console.log(`  ${t(lang, 'game.label', gameDir ?? '-')}`)
	if (gameDir) {
		const inst = isInstalled(gameDir)
		console.log(`  ${C.dim}node ${process.version} | patch: ${inst ? 'installed' : 'not installed'} | port: ${port} | saves: ${saveDir ?? '-'}${C.reset}`)
	}
	console.log('')
}

async function cmdHelp() {
	console.log(`${C.bold}${t(lang, 'help.title')}${C.reset}`)
	for (const [cmd, key] of HELP_ORDER) console.log(`  ${C.cyan}${cmd.padEnd(14)}${C.reset} ${t(lang, key)}`)
	console.log(`${C.dim}  ${t(lang, 'help.footer')}${C.reset}`)
}

function cmdLanguage(rest) {
	const arg = rest[0]
	if (!arg) {
		console.log(t(lang, 'lang.current', `${lang} (${LANG_NAMES[lang]})`))
		console.log(`${C.dim}${t(lang, 'lang.usage')} — ${LANGS.map((l) => `${l} (${LANG_NAMES[l]})`).join(', ')}${C.reset}`)
		return
	}
	const next = normalizeLang(arg)
	if (!next) return fail(t(lang, 'lang.bad', arg, LANGS.join(', ')))
	lang = next
	env.savePrefs({ ...env.loadPrefs(), lang })
	ok(t(lang, 'lang.set', `${lang} (${LANG_NAMES[lang]})`))
}

function cmdGame(rest) {
	if (!rest.length) {
		if (gameDir) ok(t(lang, 'game.label', gameDir))
		else warn(t(lang, 'game.notfound', env.EXE_NAME, env.SPK_NAME))
		return
	}
	const dir = rest.join(' ')
	if (!env.isValidGameDir(dir)) return fail(t(lang, 'game.invalid', dir))
	env.savePrefs({ ...env.loadPrefs(), gameDir: dir })
	ok(t(lang, 'game.set', dir))
	console.log(`${C.dim}(restart the trainer to apply the new game directory)${C.reset}`)
}

async function cmdInstall() {
	if (!gameDir) return warn(t(lang, 'game.notfound', env.EXE_NAME, env.SPK_NAME))
	if (isInstalled(gameDir)) return warn(t(lang, 'install.already'))
	console.log(t(lang, 'install.busy'))
	try {
		const res = install({ gameDir, log: (m) => console.log(`${C.dim}${m}${C.reset}`) })
		if (res.alreadyInstalled) return warn(t(lang, 'install.already'))
		ok(t(lang, 'install.done', res.numFiles, (res.bytes / 1048576).toFixed(1), res.backupPath))
		console.log(`${C.dim}  patched: scripts/core/main.js, scripts/core/console.js, ${env.BRIDGE_NAME}${C.reset}`)
		console.log(`${C.dim}  ${t(lang, 'conn.waiting', port)}${C.reset}`)
	} catch (e) {
		fail(t(lang, 'install.fail', e.message))
	}
}

async function cmdUninstall() {
	if (!gameDir) return warn(t(lang, 'game.notfound', env.EXE_NAME, env.SPK_NAME))
	try {
		if (!listBackups().length) return warn(t(lang, 'uninstall.none'))
		ok(t(lang, 'uninstall.done', uninstall({ gameDir }).restored))
	} catch (e) {
		fail(t(lang, 'uninstall.fail', e.message))
	}
}

async function cmdVerify() {
	if (!gameDir) return warn(t(lang, 'game.notfound', env.EXE_NAME, env.SPK_NAME))
	try {
		const res = verifyPackage(gameDir)
		if (res.problems.length || !res.hasBridge) fail(t(lang, 'verify.fail', res.problems.join('; ') || 'bridge missing'))
		else ok(t(lang, 'verify.ok', res.numFiles))
	} catch (e) {
		fail(t(lang, 'verify.fail', e.message))
	}
}

function formatWeapons(st) {
	const list = Array.isArray(st.weapons) ? st.weapons : []
	if (!list.length) return t(lang, 'status.noweapons')
	return list
		.map((w) => {
			const evo = `${w.currentEvolution || 0}/${w.maxEvolution || 0}`
			const upg = w.upgradeCount === null || w.upgradeCount === undefined ? '?' : w.upgradeCount
			return `${w.name}${w.main ? '*' : ''}[evo ${evo} upg ${upg}]`
		})
		.join('  ')
}

function cmdStatus() {
	console.log(`${C.bold}${t(lang, 'status.title')}${C.reset}`)
	console.log(`  ${C.cyan}${t(lang, 'status.conn').padEnd(10)}${C.reset} ${connected ? C.green + 'connected' + C.reset : C.yellow + 'waiting' + C.reset} ${C.dim}(port ${port})${C.reset}`)
	if (!lastStatus) {
		console.log(`${C.dim}  ${t(lang, 'status.noStatus')}${C.reset}`)
		return
	}
	const st = lastStatus
	const age = Math.max(0, Math.round((Date.now() - (st.ts ?? 0)) / 1000))
	console.log(`${C.dim}  ${t(lang, 'status.age', age)}${C.reset}`)
	console.log(`  ${C.cyan}${t(lang, 'status.coins').padEnd(10)}${C.reset} ${st.coins}`)
	console.log(`  ${C.cyan}${t(lang, 'status.health').padEnd(10)}${C.reset} ${st.inGame ? `${st.health} / ${st.maxHealth}` : '-'}  ${C.dim}${st.inGame ? t(lang, 'status.inGame') : t(lang, 'status.menu')}${C.reset}`)
	console.log(`  ${C.cyan}${t(lang, 'status.shields').padEnd(10)}${C.reset} ${st.shields} / ${st.maxShields}`)
	console.log(`  ${C.cyan}${t(lang, 'status.immortal').padEnd(10)}${C.reset} ${st.immortal ? t(lang, 'on') : t(lang, 'off')}`)
	console.log(`  ${C.cyan}${t(lang, 'status.auto').padEnd(10)}${C.reset} ${st.autoWpm ? `${st.autoWpm} WPM` : t(lang, 'off')}`)
	if (typeof st.reroll === 'number') {
		console.log(`  ${C.cyan}${t(lang, 'status.reroll').padEnd(10)}${C.reset} ${st.reroll} / ${typeof st.maxReroll === 'number' ? st.maxReroll : '-'}`)
	}
	if (st.inGame) {
		console.log(`  ${C.cyan}${t(lang, 'status.level').padEnd(10)}${C.reset} ${st.level} / ${st.omen}   ${C.dim}${t(lang, 'status.enemies')}: ${st.enemyCount}   ${t(lang, 'status.levelups')}: ${st.levelUpCount}${C.reset}`)
		console.log(`  ${C.cyan}${t(lang, 'status.weapons').padEnd(10)}${C.reset} ${formatWeapons(st)}`)
	}
	if (st.action) {
		const act = st.action
		const marker = act.ok ? `${C.green}ok${C.reset}` : `${C.red}failed${C.reset}`
		const detail = act.ok ? '' : ` ${C.dim}${(act.result && act.result.error) || ''}${C.reset}`
		console.log(`  ${C.cyan}${t(lang, 'status.action').padEnd(10)}${C.reset} ${act.name} -> ${marker}${detail}`)
	}
	if (st.error) console.log(`  ${C.red}${st.error}${C.reset}`)
}

function needConn() {
	if (liveDisabled) {
		warn(t(lang, 'conn.portbusy', port))
		return true
	}
	if (!ipc.isConnected()) {
		warn(t(lang, 'live.needconn', port))
		return true
	}
	return false
}

function applyLive(key, value, msgKey, msgArg) {
	if (needConn()) return
	liveState.set(key, value)
	if (!sendState()) return fail(t(lang, 'live.needconn', port))
	ok(t(lang, msgKey, msgArg))
	setTimeout(() => {
		if (lastStatus) cmdStatus()
	}, 250)
}

function applyAction(name, arg, okKey, okArg) {
	if (needConn()) return
	const text = `${name}${arg !== undefined && arg !== null && String(arg) !== '' ? ` ${arg}` : ''}`
	liveState.action(text)
	if (!sendState()) return fail(t(lang, 'live.needconn', port))
	ok(t(lang, okKey, okArg === undefined ? text : okArg))
	setTimeout(() => {
		if (lastStatus) cmdStatus()
	}, 400)
}

async function cmdCoins(rest) {
	const n = Number(rest[0])
	if (!Number.isFinite(n) || n < 0) return warn(t(lang, 'coins.usage'))
	applyLive('coins', Math.trunc(n), 'coins.ok', Math.trunc(n))
}

async function cmdHealth(rest) {
	const n = Number(rest[0])
	if (!Number.isFinite(n) || n < 0) return warn(t(lang, 'health.usage'))
	applyLive('health', Math.trunc(n), 'health.ok', Math.trunc(n))
}

async function cmdShield(rest) {
	const n = Number(rest[0])
	if (!Number.isFinite(n) || n < 0) return warn(t(lang, 'shield.usage'))
	applyLive('maxShields', Math.trunc(n), 'shield.ok', Math.trunc(n))
}

async function cmdImmortal(rest) {
	const a = (rest[0] ?? '').toLowerCase()
	let v
	if (['on', '1', 'true', 'yes', '开'].includes(a)) v = true
	else if (['off', '0', 'false', 'no', '关'].includes(a)) v = false
	else if (!a) v = !(lastStatus?.immortal ?? false)
	else return warn(t(lang, 'immortal.usage'))
	applyLive('immortal', v, v ? 'immortal.on' : 'immortal.off')
}

async function cmdAuto(rest) {
	const a = (rest[0] ?? '').toLowerCase()
	if (a === 'off' || a === '0' || a === '关') return applyLive('autoWpm', 0, 'auto.off')
	const n = Number(rest[0])
	if (!Number.isFinite(n) || n <= 0) return warn(t(lang, 'auto.usage'))
	applyLive('autoWpm', Math.trunc(n), 'auto.on', Math.trunc(n))
}

async function cmdCheat(rest) {
	const line = rest.join(' ').trim()
	if (!line) return warn(t(lang, 'cheat.usage'))
	applyLive('cheat', line, 'cheat.ok', line)
}

function secondsArg(rest, usageKey, defaultSeconds) {
	const raw = rest[0]
	if (raw === undefined) return defaultSeconds
	const n = Number(raw)
	if (!Number.isFinite(n) || n <= 0) {
		warn(t(lang, usageKey))
		return null
	}
	return Math.trunc(n)
}

async function cmdBurn(rest) {
	const sec = secondsArg(rest, 'burn.usage', 5)
	if (sec === null) return
	applyAction('burn', sec, 'burn.ok', sec)
}

async function cmdFreeze(rest) {
	const sec = secondsArg(rest, 'freeze.usage', 5)
	if (sec === null) return
	applyAction('freeze', sec, 'freeze.ok', sec)
}

async function cmdSlow(rest) {
	const sec = secondsArg(rest, 'slow.usage', 5)
	if (sec === null) return
	applyAction('slow', sec, 'slow.ok', sec)
}

async function cmdKill(rest) {
	const mode = String(rest[0] ?? '').toLowerCase()
	if (mode && mode !== 'noreward' && mode !== 'no') {
		warn(t(lang, 'kill.usage'))
		return
	}
	const noreward = mode === 'noreward' || mode === 'no'
	applyAction('kill', noreward ? 'noreward' : '', 'kill.ok', noreward ? ' (noreward)' : '')
}

async function cmdClear() {
	applyAction('kill', 'noreward', 'clear.ok')
}

function clampInt(v, min, max, fallback) {
	const n = Math.trunc(Number(v))
	if (!Number.isFinite(n)) return fallback
	return Math.max(min, Math.min(max, n))
}

async function cmdLevel(rest) {
	const sub = String(rest[0] ?? '').toLowerCase()
	if (sub === 'up' || sub === 'u') {
		const rounds = clampInt(rest[1], 1, 20, 1)
		applyAction('levelUp', rounds, 'level.ok', rounds)
		return
	}
	if (sub === 'down' || sub === 'd') {
		const all = String(rest[1] ?? '').toLowerCase() === 'all'
		applyAction('levelDown', all ? 'all' : '', 'level.down.ok', all ? 'all' : 'main')
		return
	}
	warn(t(lang, 'level.usage'))
}

async function cmdNew(rest) {
	const kind = String(rest[0] ?? 'upgrade').toLowerCase()
	if (!['upgrade', 'loot', 'evolution'].includes(kind)) return warn(t(lang, 'new.usage'))
	applyAction('newCard', kind, 'new.ok', kind)
}

async function cmdWeapons() {
	applyAction('listWeapons', '', 'weapons.ok')
}

async function cmdXp(rest) {
	const n = Number(rest[0])
	if (!Number.isFinite(n) || n <= 0) return warn(t(lang, 'xp.usage'))
	applyAction('xp', Math.trunc(n), 'xp.ok', Math.trunc(n))
}

async function cmdUnlock() {
	applyAction('unlock', '', 'unlock.ok')
}

async function cmdEvolve() {
	applyAction('evolveAll', '', 'evolve.ok')
}

/**
 * /reroll <n>        设为 n 次
 * /reroll +<n>       增加 n 次
 * /reroll max <n>    提升上限到 n 并补满
 */
async function cmdReroll(rest) {
	const first = String(rest[0] ?? '').trim()
	if (!first) return warn(t(lang, 'reroll.usage'))
	let arg
	if (/^max$/i.test(first)) {
		const n = Number(rest[1])
		if (!Number.isFinite(n) || n < 1) return warn(t(lang, 'reroll.usage'))
		arg = `max ${Math.trunc(n)}`
	} else if (first.startsWith('+')) {
		const n = Number(first.slice(1))
		if (!Number.isFinite(n)) return warn(t(lang, 'reroll.usage'))
		arg = `+${Math.trunc(n)}`
	} else {
		const n = Number(first)
		if (!Number.isFinite(n) || n < 0) return warn(t(lang, 'reroll.usage'))
		arg = String(Math.trunc(n))
	}
	applyAction('reroll', arg, 'reroll.ok', arg)
}

/* --------------------------------------------------------------- 离线存档 */

function cmdSaveShow() {
	const { file } = currentSaveFile()
	if (!file || file.missing || !fs.existsSync(file.path)) return warn(t(lang, 'save.none', saveDir ?? '-'))
	try {
		const { data } = readSaveFile(file.path)
		console.log(`${C.dim}${t(lang, 'save.list', file.name, fs.statSync(file.path).size)}${C.reset}`)
		ok(t(lang, 'save.show', data.coins, data.coinsTotal, Object.keys(data).length))
	} catch (e) {
		fail(e.message)
	}
}

function cmdSaveCoins(rest) {
	const n = Number(rest[0])
	if (!Number.isFinite(n) || n < 0) return warn(t(lang, 'save.usage'))
	const { file } = currentSaveFile()
	if (!file || file.missing || !fs.existsSync(file.path)) return warn(t(lang, 'save.none', saveDir ?? '-'))
	try {
		const { data, key } = readSaveFile(file.path)
		const res = writeSaveFile(file.path, editSave(data, { coins: Math.trunc(n) }), { key })
		ok(t(lang, 'save.coins.ok', Math.trunc(n), res.backupPath))
	} catch (e) {
		fail(e.message)
	}
}

function cmdSaveCreate(rest) {
	const n = Number(rest[0] ?? 0)
	const coins = Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0
	const target = path.join(saveDir ?? '.', guessSaveFileName(gameDir))
	try {
		createSaveFile(target, editSave(defaultSave(), { coins }))
		ok(t(lang, 'save.created', target, coins))
	} catch (e) {
		fail(e.message)
	}
}

function cmdLaunch() {
	if (!gameDir) return warn(t(lang, 'game.notfound', env.EXE_NAME, env.SPK_NAME))
	try {
		const child = spawn(path.join(gameDir, env.EXE_NAME), [], { cwd: gameDir, detached: true, stdio: 'ignore' })
		child.unref()
		ok(t(lang, 'launch.start', env.EXE_NAME))
	} catch (e) {
		fail(t(lang, 'launch.fail', e.message))
	}
}

/* ----------------------------------------------------------------- 命令分发 */

async function handleLine(raw) {
	const line = raw.trim()
	if (!line) return cmdStatus()
	const [cmd, ...rest] = line.split(/\s+/)
	switch (cmd.toLowerCase()) {
		case '/help':
			return void (await cmdHelp())
		case '/language':
		case '/lang':
			return void cmdLanguage(rest)
		case '/game':
			return void cmdGame(rest)
		case '/install':
			return void (await cmdInstall())
		case '/uninstall':
			return void (await cmdUninstall())
		case '/verify':
			return void (await cmdVerify())
		case '/coins':
			return void (await cmdCoins(rest))
		case '/health':
			return void (await cmdHealth(rest))
		case '/shield':
			return void (await cmdShield(rest))
		case '/immortal':
			return void (await cmdImmortal(rest))
		case '/auto':
			return void (await cmdAuto(rest))
		case '/level':
			return void (await cmdLevel(rest))
		case '/new':
			return void (await cmdNew(rest))
		case '/weapons':
			return void (await cmdWeapons())
		case '/burn':
			return void (await cmdBurn(rest))
		case '/freeze':
			return void (await cmdFreeze(rest))
		case '/slow':
			return void (await cmdSlow(rest))
		case '/kill':
			return void (await cmdKill(rest))
		case '/clear':
			return void (await cmdClear())
		case '/xp':
			return void (await cmdXp(rest))
		case '/unlock':
			return void (await cmdUnlock())
		case '/evolve':
			return void (await cmdEvolve())
		case '/reroll':
			return void (await cmdReroll(rest))
		case '/cheat':
			return void (await cmdCheat(rest))
		case '/status':
			return void cmdStatus()
		case '/save-show':
			return void cmdSaveShow()
		case '/save-coins':
			return void cmdSaveCoins(rest)
		case '/save-create':
			return void cmdSaveCreate(rest)
		case '/launch':
			return void cmdLaunch()
		case '/quit':
		case '/exit':
		case '/q':
			return 'quit'
		default:
			fail(t(lang, 'unknown', cmd))
	}
	return 'continue'
}

/* ------------------------------------------------------------------ 入口 */

async function main() {
	if (ARGS.flags.includes('version')) {
		console.log(`glyphica-trainer v${VERSION}`)
		return
	}
	if (ARGS.flags.includes('help')) {
		await cmdHelp()
		return
	}

	try {
		await ipc.listen()
	} catch (e) {
		liveDisabled = true
		const busy = e?.code === 'EADDRINUSE'
		fail(t(lang, busy ? 'conn.portbusy' : 'conn.listenerr', port, e?.message ?? String(e)))
		if (ARGS.command) process.exitCode = 2
	}

	// 关闭窗口 / Ctrl+C 时释放端口，避免残留进程占用
	const shutdown = (code = 0) => {
		try {
			ipc.stop()
		} catch {}
		process.exit(code)
	}
	process.on('SIGINT', () => shutdown(0))
	process.on('SIGTERM', () => shutdown(0))
	process.on('SIGBREAK', () => shutdown(0))

	if (ARGS.command) {
		await handleLine([ARGS.command, ...ARGS.rest].join(' '))
		await new Promise((r) => setTimeout(r, 1200))
		ipc.stop()
		return
	}

	printBanner()
	cmdStatus()

	const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: t(lang, 'prompt'), historySize: 200 })
	rl.prompt()

	let busy = false
	const queue = []
	const drain = async () => {
		if (busy) return
		busy = true
		while (queue.length) {
			const line = queue.shift()
			try {
				const r = await handleLine(line)
				if (r === 'quit') {
					rl.close()
					busy = false
					ipc.stop()
					return
				}
			} catch (e) {
				fail(e?.message ?? String(e))
			}
			rl.setPrompt(t(lang, 'prompt'))
			rl.prompt()
		}
		busy = false
	}

	rl.on('line', (input) => {
		queue.push(input)
		drain()
	})
	rl.on('close', () => {
		console.log('')
		console.log(t(lang, 'quit'))
		ipc.stop()
	})
}

main().catch((e) => {
	fail(e?.stack ?? String(e))
	process.exitCode = 1
})
