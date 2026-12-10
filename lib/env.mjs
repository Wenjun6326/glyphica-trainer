/**
 * env.mjs — 路径探测与偏好设置
 *
 * 只依赖 Node 内置模块。所有路径都可以通过命令行参数或 prefs.json 覆盖。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const MODIFIER_ROOT = path.resolve(here, '..')
export const PROJECT_ROOT = path.resolve(MODIFIER_ROOT, '..')
export const PREFS_PATH = path.join(MODIFIER_ROOT, 'prefs.json')
export const BACKUP_DIR = path.join(MODIFIER_ROOT, 'backups')
export const PAYLOAD_DIR = path.join(MODIFIER_ROOT, 'payload')

export const SPK_NAME = 'glyphica.spk'
export const EXE_NAME = 'neosphere.exe'
export const SAVE_ID = 'aliasblack.glyphica'
export const BRIDGE_NAME = 'scripts/core/modifier_bridge.js'


/** 已知的游戏目录候选（可在 prefs.json 或 /game 命令里改） */
export const DEFAULT_GAME_DIRS = ['D:\\neosphere']

export function loadPrefs() {
	try {
		return JSON.parse(fs.readFileSync(PREFS_PATH, 'utf8'))
	} catch {
		return {}
	}
}

export function savePrefs(prefs) {
	fs.mkdirSync(MODIFIER_ROOT, { recursive: true })
	fs.writeFileSync(PREFS_PATH, `${JSON.stringify(prefs, null, 2)}\n`, 'utf8')
}

/** 找到一个有效的游戏目录（含 neosphere.exe + glyphica.spk） */
export function resolveGameDir(prefs = loadPrefs()) {
	const candidates = []
	if (prefs.gameDir) candidates.push(prefs.gameDir)
	if (process.env.GLYPHICA_DIR) candidates.push(process.env.GLYPHICA_DIR)
	candidates.push(...DEFAULT_GAME_DIRS)
	for (const dir of candidates) {
		if (!dir) continue
		if (fs.existsSync(path.join(dir, EXE_NAME)) && fs.existsSync(path.join(dir, SPK_NAME))) return dir
	}
	return null
}

export function isValidGameDir(dir) {
	return Boolean(dir) && fs.existsSync(path.join(dir, EXE_NAME)) && fs.existsSync(path.join(dir, SPK_NAME))
}

/**
 * SphereFS 的 `~/` 映射到 `<用户文档>\Sphere Saves\<saveID>`
 * （neoSphere 使用 Allegro 的 ALLEGRO_USER_DOCUMENTS_PATH + "Sphere Saves/"）
 */
export function candidateSaveDirs(prefs = loadPrefs()) {
	const home = os.homedir()
	const docs = [
		path.join(home, 'Documents'),
		path.join(home, 'OneDrive', 'Documents'),
		path.join(home, 'OneDrive', '文档'),
		path.join(home, '文档'),
		path.join(home, 'Saved Games'),
	]
	const dirs = []
	if (prefs.saveDir) dirs.push(prefs.saveDir)
	for (const d of docs) dirs.push(path.join(d, 'Sphere Saves', SAVE_ID))
	return dirs
}

/** 解析存档目录；create=true 时若不存在则创建默认位置 */
export function resolveSaveDir({ create = true, prefs = loadPrefs() } = {}) {
	const candidates = candidateSaveDirs(prefs)
	for (const dir of candidates) {
		if (fs.existsSync(dir)) return { dir, existed: true }
	}
	if (!create) return { dir: null, existed: false }
	const dir = candidates[0]
	try {
		fs.mkdirSync(dir, { recursive: true })
		return { dir, existed: false, created: true }
	} catch {
		return { dir: null, existed: false }
	}
}

/** 找出存档文件（save_*.sav），按修改时间新→旧 */
export function listSaveFiles(saveDir) {
	if (!saveDir || !fs.existsSync(saveDir)) return []
	return fs
		.readdirSync(saveDir)
		.filter((n) => /^save_.+\.sav$/i.test(n) || /^demo_save_.+\.sav$/i.test(n))
		.map((n) => {
			const full = path.join(saveDir, n)
			const st = fs.statSync(full)
			return { name: n, path: full, size: st.size, mtime: st.mtimeMs }
		})
		.sort((a, b) => b.mtime - a.mtime)
}

/** 引擎状态：是否已注入补丁 */
export function ensureBackupDir() {
	fs.mkdirSync(BACKUP_DIR, { recursive: true })
	return BACKUP_DIR
}
