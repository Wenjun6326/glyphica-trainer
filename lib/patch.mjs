/**
 * patch.mjs — 把修改器补丁注入游戏包（.spk）并支持完整卸载
 *
 * 自包含设计：直接从游戏目录里的原始 .spk 解出成员 → 在内存里打补丁 → 重新打包，
 * 不需要预先解包整个游戏（发布版用户开箱即用）。
 *
 * 注入内容（3 处，全部基于原始源码做最小改动）：
 *   1. 新增   scripts/core/modifier_bridge.js   —— 桥接模块
 *   2. 改写   scripts/core/main.js              —— +1 行 import、on_update() 内 +1 行调用
 *   3. 改写   scripts/core/console.js           —— 末尾暴露内置作弊对象 global.__glyphicaCheat
 *
 * 原始 .spk 会在注入前备份到 modifier/backups/，/uninstall 可一键还原。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { readSpk, readEntryData, writeSpk } from './spk.mjs'
import { BRIDGE_NAME, BACKUP_DIR, EXE_NAME, MODIFIER_ROOT, PAYLOAD_DIR, SPK_NAME, ensureBackupDir } from './env.mjs'

const MAIN_JS = 'scripts/core/main.js'
const CONSOLE_JS = 'scripts/core/console.js'
const IMPORT_ANCHOR = "import { itemInstalled } from './workshop.js'"
const CHECKER = path.join(MODIFIER_ROOT, 'tools', 'check-syntax.mjs')

/* ------------------------------------------------------------------ patches */

export function patchMainJs(src) {
	if (src.includes('modifierBridgeTick')) return src
	if (!src.includes(IMPORT_ANCHOR)) throw new Error(`main.js 补丁锚点未找到: ${IMPORT_ANCHOR}`)
	let out = src.replace(
		IMPORT_ANCHOR,
		`${IMPORT_ANCHOR}\nimport { modifierBridgeTick } from './modifier_bridge.js'`,
	)
	const m = out.match(/on_update\s*\(\s*\)\s*\{/)
	if (!m) throw new Error('main.js 补丁锚点未找到: on_update()')
	const at = out.indexOf(m[0]) + m[0].length
	const nl = out.includes('\r\n') ? '\r\n' : '\n'
	out = `${out.slice(0, at)}${nl}\t\tmodifierBridgeTick()${out.slice(at)}`
	return out
}

export function patchConsoleJs(src) {
	if (src.includes('__glyphicaCheat')) return src
	const nl = src.includes('\r\n') ? '\r\n' : '\n'
	return `${src}${nl}${nl}// [modifier] expose in-game cheat object to the trainer bridge${nl}global.__glyphicaCheat = cheatObject${nl}`
}

/** 语法校验：把待写入的源码交给 Node 以 ES Module 方式编译 */
export function validateSyntax(namedSources) {
	if (!fs.existsSync(CHECKER)) throw new Error(`缺少语法检查器: ${CHECKER}`)
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glyphica-patch-'))
	try {
		const paths = []
		for (const { name, code } of namedSources) {
			const p = path.join(tmpDir, path.basename(name))
			fs.writeFileSync(p, code, 'utf8')
			paths.push(p)
		}
		const r = spawnSync(process.execPath, ['--experimental-vm-modules', CHECKER, ...paths], { encoding: 'utf8' })
		if (r.status !== 0) throw new Error(`补丁源码语法校验失败:\n${r.stdout || ''}${r.stderr || ''}`)
		return true
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true })
	}
}

/* ----------------------------------------------------------------- installed */

export function isInstalled(gameDir) {
	const spkPath = path.join(gameDir, SPK_NAME)
	if (!fs.existsSync(spkPath)) return false
	try {
		return readSpk(spkPath).entries.some((e) => e.name === BRIDGE_NAME)
	} catch {
		return false
	}
}

/* ------------------------------------------------------------------- install */

export function install({ gameDir, log = () => {} }) {
	const spkPath = path.join(gameDir, SPK_NAME)
	if (!fs.existsSync(path.join(gameDir, EXE_NAME))) throw new Error(`找不到 ${EXE_NAME}，游戏目录无效: ${gameDir}`)
	if (!fs.existsSync(spkPath)) throw new Error(`找不到 ${SPK_NAME}: ${spkPath}`)
	if (isInstalled(gameDir)) return { alreadyInstalled: true, spkPath }

	// 1) 备份原始 .spk
	ensureBackupDir()
	const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19)
	const backupPath = path.join(BACKUP_DIR, `${SPK_NAME}.${stamp}.bak`)
	log(`[patch] 备份原始包 -> ${backupPath}`)
	fs.copyFileSync(spkPath, backupPath)

	// 2) 从原始包解出全部成员并在内存中打补丁
	log('[patch] 读取原始包…')
	const pkg = readSpk(spkPath)
	const bridgeSrc = fs.readFileSync(path.join(PAYLOAD_DIR, 'modifier_bridge.js'), 'utf8')
	const files = []
	let mainPatched = null
	let consolePatched = null

	for (const entry of pkg.entries) {
		let data = readEntryData(pkg, entry)
		if (entry.name === MAIN_JS) {
			mainPatched = patchMainJs(data.toString('utf8'))
			data = Buffer.from(mainPatched, 'utf8')
		} else if (entry.name === CONSOLE_JS) {
			consolePatched = patchConsoleJs(data.toString('utf8'))
			data = Buffer.from(consolePatched, 'utf8')
		}
		files.push({ name: entry.name, data })
	}
	if (mainPatched === null) throw new Error(`原始包中缺少 ${MAIN_JS}`)
	if (consolePatched === null) throw new Error(`原始包中缺少 ${CONSOLE_JS}`)
	if (!files.some((f) => f.name === BRIDGE_NAME)) {
		files.push({ name: BRIDGE_NAME, data: Buffer.from(bridgeSrc, 'utf8') })
	}

	// 3) 写入前做语法校验（防止注入出坏包）
	log('[patch] 校验补丁源码语法…')
	validateSyntax([
		{ name: 'main.js', code: mainPatched },
		{ name: 'console.js', code: consolePatched },
		{ name: 'modifier_bridge.js', code: bridgeSrc },
	])

	// 4) 重新打包
	log(`[patch] 重打包 ${files.length} 个成员…`)
	const info = writeSpk(spkPath, files)

	return {
		alreadyInstalled: false,
		spkPath,
		backupPath,
		numFiles: info.numFiles,
		bytes: info.bytes,
		patchedFiles: [MAIN_JS, CONSOLE_JS, BRIDGE_NAME],
	}
}

/* ----------------------------------------------------------------- uninstall */

export function listBackups() {
	if (!fs.existsSync(BACKUP_DIR)) return []
	return fs
		.readdirSync(BACKUP_DIR)
		.filter((n) => n.startsWith(`${SPK_NAME}.`) && n.endsWith('.bak'))
		.map((n) => ({ name: n, path: path.join(BACKUP_DIR, n), mtime: fs.statSync(path.join(BACKUP_DIR, n)).mtimeMs }))
		.sort((a, b) => b.mtime - a.mtime)
}

export function uninstall({ gameDir, backupPath = null }) {
	const spkPath = path.join(gameDir, SPK_NAME)
	const backups = listBackups()
	const chosen = backupPath ?? backups[0]?.path
	if (!chosen || !fs.existsSync(chosen)) throw new Error('没有可用的原始包备份，无法卸载')
	fs.copyFileSync(chosen, spkPath)
	return { restored: chosen, spkPath }
}

/** 校验已安装的包：成员数、桥接文件、随机抽样解压 */
export function verifyPackage(gameDir) {
	const spkPath = path.join(gameDir, SPK_NAME)
	const pkg = readSpk(spkPath)
	const names = new Set(pkg.entries.map((e) => e.name))
	const problems = []
	if (!names.has(BRIDGE_NAME)) problems.push(`缺少 ${BRIDGE_NAME}`)
	const step = Math.max(1, Math.floor(pkg.entries.length / 25))
	const sample = pkg.entries.filter((_, i) => i % step === 0)
	for (const e of sample) {
		const data = readEntryData(pkg, e)
		if (data.length !== e.fileSize) problems.push(`成员解压尺寸不符: ${e.name} (${data.length} != ${e.fileSize})`)
	}
	return { spkPath, numFiles: pkg.numFiles, bytes: pkg.size, hasBridge: names.has(BRIDGE_NAME), missing: [], problems }
}
