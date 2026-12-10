/**
 * save.mjs — Glyphica 存档编解码（离线修改）
 *
 * 格式来自 recovered source: scripts/core/storage.js
 *   mangleData: [u32 DJB2 hash][每个字节 = json.charCodeAt(i) ^ key]
 *   demangle  : 校验 u32 hash，再 XOR 还原
 *   key = 186（正式）/ 961（demo）
 *
 * 注意：原实现把 charCode 截断为 8 位再 XOR，因此存档 JSON 必须为纯 ASCII
 *       （游戏自己的存档就是纯 ASCII）。本模块会拒绝写回含非 ASCII 的 JSON。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { BACKUP_DIR, ensureBackupDir, listSaveFiles } from './env.mjs'

export const KEY_NORMAL = 186
export const KEY_DEMO = 961
const HASH_SIZE = 4

function hashByteArray(bytes) {
	let hash = 5381
	for (let i = HASH_SIZE; i < bytes.length; i++) {
		hash = ((hash << 5) + hash) + bytes[i]
		hash = hash & hash
	}
	return hash | 0
}

/** 对象 → 混淆字节（与游戏 mangleData 等价） */
export function mangleData(jsonData, key = KEY_NORMAL) {
	const json = JSON.stringify(jsonData)
	const out = new Uint8Array(json.length + HASH_SIZE)
	for (let i = HASH_SIZE; i < out.length; i++) {
		out[i] = json.charCodeAt(i - HASH_SIZE) ^ key // Uint8Array 赋值自动截断为 8 位
	}
	const hash = hashByteArray(out)
	out[0] = hash & 0xff
	out[1] = (hash >>> 8) & 0xff
	out[2] = (hash >>> 16) & 0xff
	out[3] = (hash >>> 24) & 0xff
	return Buffer.from(out)
}

/** 混淆字节 → 对象（与游戏 demangle 等价）；校验失败返回 undefined */
export function demangle(bytes, key = KEY_NORMAL) {
	const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
	if (buf.length < HASH_SIZE) return undefined
	const storedHash = buf.readInt32LE(0)
	if (storedHash !== hashByteArray(buf)) return undefined
	let s = ''
	for (let i = HASH_SIZE; i < buf.length; i++) s += String.fromCharCode(buf[i] ^ key)
	try {
		return JSON.parse(s)
	} catch {
		return undefined
	}
}

/** 尝试两种 key 解码 */
export function demangleAuto(bytes) {
	return demangle(bytes, KEY_NORMAL) ?? demangle(bytes, KEY_DEMO)
}

/** 新存档默认值（等价于 scripts/core/loader.js 的 `global.save` 初始结构） */
export function defaultSave() {
	return {
		coins: 0,
		coinsTotal: 0,
		difficultyUnlocked: 1,
		fullScreen: false,
		resolution: { width: 1280, height: 720 },
		augments: {},
		turrets: {
			Repeater: {
				trialsRecord: { trial: 0, omen: 0 },
				endlessRecord: { score: 0, omen: 0 },
			},
		},
		gameStates: {},
	}
}

/** 读取存档文件 */
export function readSaveFile(filePath) {
	const bytes = fs.readFileSync(filePath)
	const key = demangle(bytes, KEY_NORMAL) !== undefined ? KEY_NORMAL : KEY_DEMO
	const data = demangle(bytes, key)
	if (data === undefined) throw new Error(`存档解码失败（哈希不匹配）: ${filePath}`)
	return { data, key, bytes, sha256: crypto.createHash('sha256').update(bytes).digest('hex') }
}

/** 备份存档（写回前调用） */
export function backupSaveFile(filePath) {
	ensureBackupDir()
	const dir = path.join(BACKUP_DIR, 'saves')
	fs.mkdirSync(dir, { recursive: true })
	const stamp = new Date().toISOString().replace(/[:.]/g, '-')
	const dest = path.join(dir, `${path.basename(filePath)}.${stamp}.bak`)
	fs.copyFileSync(filePath, dest)
	return dest
}

/** 写回存档（自动备份 + 校验往返） */
export function writeSaveFile(filePath, data, { key = KEY_NORMAL, backup = true } = {}) {
	const json = JSON.stringify(data)
	// 原实现是有损的（8 位截断），非 ASCII 会破坏存档，这里直接拒绝
	if (/[^\x00-\x7F]/.test(json)) {
		throw new Error('存档 JSON 含非 ASCII 字符，游戏自带编码无法无损保存；已中止写回')
	}
	const bytes = mangleData(data, key)
	const roundTrip = demangle(bytes, key)
	if (roundTrip === undefined || JSON.stringify(roundTrip) !== json) {
		throw new Error('存档编码往返校验失败，已中止写回')
	}
	const backupPath = backup ? backupSaveFile(filePath) : null
	const tmp = `${filePath}.tmp`
	fs.writeFileSync(tmp, bytes)
	fs.renameSync(tmp, filePath)
	return { bytes: bytes.length, backupPath, key }
}

/** 创建新存档（游戏首次运行前也可用） */
export function createSaveFile(filePath, data = defaultSave()) {
	fs.mkdirSync(path.dirname(filePath), { recursive: true })
	const bytes = mangleData(data, KEY_NORMAL)
	fs.writeFileSync(filePath, bytes)
	return { path: filePath, bytes: bytes.length }
}

/** 选择要修改的存档（最新的一个，或用显式路径） */
export function pickSaveFile(saveDir, explicitPath = null) {
	if (explicitPath) return { file: { path: explicitPath, name: path.basename(explicitPath) }, files: [] }
	const files = listSaveFiles(saveDir)
	return { file: files[0] ?? null, files }
}

/** 常用字段的便捷修改 */
export function editSave(data, edits) {
	const out = JSON.parse(JSON.stringify(data))
	for (const [k, v] of Object.entries(edits)) {
		if (k === 'coins') {
			out.coins = Math.max(0, Math.trunc(v))
			if (typeof out.coinsTotal !== 'number' || out.coinsTotal < out.coins) out.coinsTotal = out.coins
		} else if (k === 'coinsTotal') {
			out.coinsTotal = Math.max(0, Math.trunc(v))
		} else if (k === 'unlockAllTurrets') {
			out.mainWeaponsUnlocked = out.mainWeaponsUnlocked ?? {}
			for (const n of ['Repeater', 'HeatRay', 'Barrage', 'Wildcard', 'Overmind', 'Splattershot']) out.mainWeaponsUnlocked[n] = true
		} else {
			out[k] = v
		}
	}
	return out
}
