/*
 * modifier_bridge.js — Glyphica 修改器桥接模块（TCP + 动作扩展）
 * ------------------------------------------------------------------
 * 由 modifier 的 /install 注入到游戏包（scripts/core/modifier_bridge.js），
 * 由 main.js 的 on_update() 每帧调用。
 *
 * 为什么用 TCP 而不是文件 IPC：
 *   本发行版引擎的 File.save('~/...') 会静默挂起（不 resolve 也不 reject），
 *   而 Socket（TCP）在运行时可用，且不依赖 SphereFS 沙箱与存档目录。
 *
 * 语法约束：游戏运行在 ChakraCore 上，源码未使用 ?. / ??，本文件同样避免使用。
 *
 * 协议（换行分隔 JSON，127.0.0.1:48731）：
 *   游戏 → 修改器  {"type":"hello","api":3}
 *                  {"type":"status", ... ,"action":{"name":"burn","ok":true,...}}
 *   修改器 → 游戏  {"seq":N,"coins":...,"health":...,"maxShields":...,"immortal":...,
 *                   "autoWpm":...,"cheat":"...","cheatSeq":N,
 *                   "action":"burn 5","actionSeq":N}
 *
 * 动作（action 字段，空格分隔参数）：
 *   burn <秒> | freeze <秒> | slow <秒> | kill [noreward] | clear
 *   levelUp [次数] | levelDown [all] | newCard [upgrade|loot|evolution]
 *   xp <经验> | unlock | evolveAll | listWeapons
 */

import { saveGame } from './loader.js'

const HOST = '127.0.0.1'
const PORT = 48731
const RETRY_FRAMES = 60
const STATUS_EVERY = 30
const FPS_FALLBACK = 60

let socket = null
let connected = false
let connecting = false
let rx = ''
let frameCount = 0
let statusFrame = 0
let lastSeq = null
let lastCheatSeq = null
let lastActionSeq = null
let lastError = null
let lastAction = null
let consoleApiInstalled = false

/* ------------------------------------------------------------------ 传输 */

function encodeAscii(str) {
	const out = new Uint8Array(str.length)
	for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff
	return out.buffer
}

function send(obj) {
	if (!connected || !socket) return false
	try {
		const p = socket.asyncWrite(encodeAscii(JSON.stringify(obj) + '\n'))
		if (p && typeof p.catch === 'function') p.catch(function () { connected = false })
		return true
	} catch (e) {
		connected = false
		return false
	}
}

/* ------------------------------------------------------------------ 守卫 */

function G() {
	return typeof global === 'undefined' ? null : global
}

function inRun() {
	const g = G()
	return Boolean(g && g.spawner && g.spawner.running && g.currentTurret)
}

function fps() {
	try {
		if (typeof Sphere !== 'undefined' && Sphere.frameRate) return Sphere.frameRate
	} catch (e) { /* ignore */ }
	return FPS_FALLBACK
}

/** 秒 → 帧（状态/道具倒计时单位；游戏自身按 60fps 硬编码） */
function toFrames(seconds) {
	const n = Number(seconds)
	if (isFinite(n) && n > 0) return Math.max(1, Math.round(n * fps()))
	return 1
}

/** 当前所有可战斗怪物（type.enemy；不含护甲/拾取物/特效） */
function liveEnemies() {
	const g = G()
	if (!g || !inRun()) return []
	const out = []
	const arr = g.hostilesArray
	if (!arr) return out
	for (let i = 0; i < arr.length; i++) {
		const h = arr[i]
		if (!h || h.active !== true) continue
		let t = null
		try { t = h.getType() } catch (e) { continue }
		if (t === g.type.enemy) out.push(h)
	}
	return out
}

function weapons() {
	const g = G()
	const out = []
	if (!g) return out
	if (Array.isArray(g.allWeapons)) {
		for (let i = 0; i < g.allWeapons.length; i++) {
			const w = g.allWeapons[i]
			if (w && w.constructor && out.indexOf(w) < 0) out.push(w)
		}
	}
	if (g.currentTurret && out.indexOf(g.currentTurret) < 0) out.push(g.currentTurret)
	return out
}

function resolveWeapon(name) {
	const g = G()
	if (!g) return null
	if (!name) return g.currentTurret || null
	const key = String(name).toLowerCase()
	const list = weapons()
	for (let i = 0; i < list.length; i++) {
		if (String(list[i].constructor.name).toLowerCase() === key) return list[i]
	}
	for (let i = 0; i < list.length; i++) {
		const w = list[i]
		const get = w.constructor && w.constructor.getName
		if (typeof get === 'function') {
			const title = String(get.call(w.constructor)).toLowerCase()
			if (title === key) return w
		}
	}
	return null
}

function hudSlot(weapon) {
	try {
		const g = G()
		if (!g || !g.ui || !g.ui.hud || !g.ui.hud.bottom) return null
		return g.ui.hud.bottom.getSlot(weapon)
	} catch (e) {
		return null
	}
}

function menuOpen() {
	try {
		const g = G()
		if (!g) return true
		if (g.inUpgradeMenu) return true
		return !g.ui.upgradeScreen.hidden || !g.ui.lootScreen.hidden || !g.ui.evolutionComplete.hidden
	} catch (e) {
		return true
	}
}

function setStatusFrames(enemy, name, frames) {
	const list = enemy.statusEffects
	if (!list) return false
	for (let i = 0; i < list.length; i++) {
		const se = list[i]
		if (se && se[0] === name) {
			se[1] = frames
			return true
		}
	}
	return false
}

function applyStatusToAll(statusName, seconds) {
	if (!inRun()) return { ok: false, error: 'not-in-game' }
	const frames = toFrames(seconds)
	const list = liveEnemies()
	let count = 0
	for (let i = 0; i < list.length; i++) {
		try {
			list[i].addStatusEffect(statusName)
			setStatusFrames(list[i], statusName, frames)
			count++
		} catch (e) { /* 单个失败不影响其它 */ }
	}
	return { ok: true, count: count, frames: frames, seconds: Number(seconds) || 5 }
}

/* --------------------------------------------------------- 升级 / 降级 */

function removeModifierOnce(modifierName) {
	const g = G()
	const db = g && g.modifiers && g.modifiers.allModifiers
	if (!db) return 0
	let buckets = 0
	for (const entryName in db) {
		const entry = db[entryName]
		const types = ['perc', 'abs']
		for (let ti = 0; ti < types.length; ti++) {
			const bucket = entry && entry[types[ti]]
			if (!bucket || !bucket.modifierCount) continue
			const count = bucket.modifierCount[modifierName] || 0
			if (count <= 0) continue
			for (const stat in bucket.discreteModifiers) {
				const total = bucket.discreteModifiers[stat][modifierName]
				if (total == null) continue
				const per = total / count
				bucket.totalModifier[stat] -= per
				if (Math.abs(bucket.totalModifier[stat]) < 1e-12) bucket.totalModifier[stat] = 0
				const left = total - per
				if (Math.abs(left) < 1e-9) delete bucket.discreteModifiers[stat][modifierName]
				else bucket.discreteModifiers[stat][modifierName] = left
			}
			if (count - 1 <= 0) delete bucket.modifierCount[modifierName]
			else bucket.modifierCount[modifierName] = count - 1
			buckets++
		}
	}
	return buckets
}

/** 给单把武器应用一张随机升级卡（不含进化卡，避免 HUD 槽限制） */
function upgradeOne(weapon) {
	try {
		const g = G()
		if (!weapon || typeof weapon.getUpgrades !== 'function') return { ok: false, error: 'no-upgrade-pool' }
		const pool = []
		const all = weapon.getUpgrades()
		for (let i = 0; i < all.length; i++) {
			const u = all[i]
			if (!u || !u.requirementsMet || u.reference !== weapon) continue
			if ('class' in u) continue
			if (u.showEvolution) continue
			pool.push(u)
		}
		if (pool.length === 0) return { ok: false, error: 'no-eligible-upgrade' }
		const up = pool[Math.floor(Math.random() * pool.length)]
		up.effect(up.reference)
		if (typeof weapon.refreshModifiers === 'function') weapon.refreshModifiers()
		try { g.ui.hud.bottom.addUpgrade(weapon) } catch (e) { /* HUD 不在时忽略 */ }
		if (Array.isArray(g.serializedUpgrades)) g.serializedUpgrades.push([weapon.constructor.name, 'upgrade', up.name])
		if (typeof g.refreshAllModifiers === 'function') g.refreshAllModifiers()
		return { ok: true, weapon: weapon.constructor.name, upgrade: up.name }
	} catch (e) {
		return { ok: false, error: String(e).slice(0, 80) }
	}
}

/** 回退一把武器最后一条可逆的升级记录；不可逆时不做任何修改 */
function downgradeOne(weapon) {
	const g = G()
	if (!g || !weapon) return { ok: false, error: 'no-weapon' }
	const su = g.serializedUpgrades
	if (!Array.isArray(su)) return { ok: false, error: 'no-serializedUpgrades' }
	const wname = weapon.constructor.name
	let idx = -1
	for (let i = su.length - 1; i >= 0; i--) {
		const e = su[i]
		if (Array.isArray(e) && e[0] === wname && e.length >= 3 && (e[1] === 'upgrade' || e[1] === 'evolution')) {
			idx = i
			break
		}
	}
	if (idx < 0) return { ok: false, error: 'nothing-to-downgrade', weapon: wname }
	const entry = su[idx]
	const kind = entry[1]
	const name = entry[2]

	if (kind === 'evolution') {
		return { ok: false, error: 'evolution-not-reversible', weapon: wname, evolution: name }
	}

	// 进化进度卡：只回扣进化点
	const m = /_upgrade_evolution_(common|uncommon|rare)$/.exec(name)
	if (m) {
		const points = { common: 10, uncommon: 20, rare: 30 }[m[1]] || 0
		// evolutionAdd() 若跨过阈值会提升 evolutionLevel 并重算 maxEvolution，无法安全回退
		if ((weapon.evolutionLevel || 1) !== 1) {
			return { ok: false, error: 'evolution-progress-not-reversible', weapon: wname, evolution: name }
		}
		if ((weapon.currentEvolution || 0) < points) {
			return { ok: false, error: 'evolution-progress-insufficient', weapon: wname, evolution: name }
		}
		weapon.currentEvolution = Math.max(0, (weapon.currentEvolution || 0) - points)
		su.splice(idx, 1)
		const slot = hudSlot(weapon)
		if (slot && slot.upgradeCount > 0) {
			try { g.ui.hud.bottom.setUpgrade(weapon, slot.upgradeCount - 1) } catch (e) { /* ignore */ }
		}
		if (typeof g.refreshAllModifiers === 'function') g.refreshAllModifiers()
		return { ok: true, weapon: wname, kind: 'evolution-progress', points: points }
	}

	// 普通升级卡：按 modifier 记账减一次；不存在则视为字段型升级，拒绝且不改状态
	const buckets = removeModifierOnce(name)
	if (buckets === 0) return { ok: false, error: 'upgrade-not-reversible', weapon: wname, upgrade: name }
	su.splice(idx, 1)
	const slot = hudSlot(weapon)
	if (slot && slot.upgradeCount > 0) {
		try { g.ui.hud.bottom.setUpgrade(weapon, slot.upgradeCount - 1) } catch (e) { /* ignore */ }
	}
	if (typeof weapon.refreshModifiers === 'function') weapon.refreshModifiers()
	if (typeof g.refreshAllModifiers === 'function') g.refreshAllModifiers()
	return { ok: true, weapon: wname, kind: 'upgrade', upgrade: name }
}

function weaponsSummary() {
	const list = weapons()
	const out = []
	for (let i = 0; i < list.length; i++) {
		const w = list[i]
		const slot = hudSlot(w)
		let title = ''
		try {
			const get = w.constructor && w.constructor.getName
			if (typeof get === 'function') title = String(get.call(w.constructor))
		} catch (e) { /* ignore */ }
		out.push({
			name: w.constructor.name,
			title: title,
			main: w === G().currentTurret,
			real: Boolean(w.isWeapon),
			evolutionLevel: w.evolutionLevel,
			currentEvolution: w.currentEvolution,
			maxEvolution: w.maxEvolution,
			upgradeCount: slot ? slot.upgradeCount : null
		})
	}
	return out
}

/* ------------------------------------------------------------------ 动作 */

const ACTIONS = {}

ACTIONS.burn = function (arg) {
	return applyStatusToAll('heatStatus', arg || 5)
}

ACTIONS.freeze = function (arg) {
	return applyStatusToAll('coldStatus', arg || 5)
}

ACTIONS.slow = function (arg) {
	return applyStatusToAll('chemicalStatus', arg || 5)
}

ACTIONS.kill = function (arg) {
	if (!inRun()) return { ok: false, error: 'not-in-game' }
	const g = G()
	const noreward = String(arg || '').toLowerCase().indexOf('no') === 0
	const turret = g.currentTurret
	const snapshot = g.hostilesArray ? g.hostilesArray.slice() : []
	let count = 0
	for (let i = snapshot.length - 1; i >= 0; i--) {
		const h = snapshot[i]
		if (!h || h.active !== true) continue
		let t = null
		try { t = h.getType() } catch (e) { continue }
		if (t === g.type.armor) {
			try { if (typeof h.stop === 'function') h.stop() } catch (e) { /* ignore */ }
			continue
		}
		if (t !== g.type.enemy) continue
		try {
			if (!noreward && turret) {
				const dmg = (Number(h.currentHealth) || 0) + (Number(h.currentShield) || 0) + 1
				h.getHit(dmg, turret, null)
			} else {
				h.canSpawnPowerups = false
				h.destroy()
			}
			count++
		} catch (e) { /* ignore single enemy */ }
	}
	return { ok: true, count: count, rewards: !noreward }
}

ACTIONS.clear = function () {
	return ACTIONS.kill('noreward')
}

ACTIONS.levelUp = function (arg) {
	if (!inRun()) return { ok: false, error: 'not-in-game' }
	const g = G()
	const rounds = Math.max(1, Math.min(20, Math.floor(Number(arg) || 1)))
	const targets = weapons().filter(function (w) { return w.isWeapon && typeof w.getUpgrades === 'function' })
	if (targets.length === 0) return { ok: false, error: 'no-upgradable-weapons' }
	let applied = 0
	const errors = []
	for (let r = 0; r < rounds; r++) {
		for (let i = 0; i < targets.length; i++) {
			const res = upgradeOne(targets[i])
			if (res && res.ok) applied++
			else if (errors.length < 5) errors.push((res && res.error) || 'unknown')
		}
	}
	if (typeof g.refreshAllModifiers === 'function') g.refreshAllModifiers()
	return { ok: applied > 0, rounds: rounds, weapons: targets.length, applied: applied, errors: errors }
}

ACTIONS.levelDown = function (arg) {
	if (!inRun()) return { ok: false, error: 'not-in-game' }
	const g = G()
	const all = String(arg || '').toLowerCase() === 'all'
	const targets = all ? weapons().filter(function (w) { return w.isWeapon }) : [g.currentTurret]
	let count = 0
	const errors = []
	for (let i = 0; i < targets.length; i++) {
		if (!targets[i]) continue
		const res = downgradeOne(targets[i])
		if (res && res.ok) count++
		else if (errors.length < 5) errors.push((res && res.error) || 'unknown')
	}
	if (typeof g.refreshAllModifiers === 'function') g.refreshAllModifiers()
	return { ok: count > 0, count: count, errors: errors }
}

ACTIONS.newCard = function (arg) {
	const g = G()
	if (!g) return { ok: false, error: 'no-global' }
	if (!inRun()) return { ok: false, error: 'not-in-game' }
	if (!g.ui || !g.ui.upgradeScreen || !g.ui.lootScreen || !g.ui.evolutionComplete) {
		return { ok: false, error: 'ui-not-ready' }
	}
	if (menuOpen()) return { ok: false, error: 'menu-already-open' }
	const kind = String(arg || 'upgrade').toLowerCase()
	const autoLevelWasOn = Boolean(g.autoLevel)
	if (autoLevelWasOn) g.autoLevel = false
	try {
		if (kind === 'loot') {
			g.ui.showLootUI(false)
			return { ok: true, screen: 'loot' }
		}
		if (kind === 'evolution') {
			const w = g.currentTurret
			if (typeof w.triggerEvolution !== 'function') return { ok: false, error: 'no-evolution-api' }
			if (Array.isArray(g.pendingEvolution) && g.pendingEvolution.length > 0) {
				return { ok: false, error: 'pending-evolution-queued' }
			}
			w.triggerEvolution()
			return { ok: true, screen: 'evolution', weapon: w.constructor.name }
		}
		if ((g.levelUpCount | 0) > 0) g.levelUp()
		else {
			g.levelUpCount = 1
			g.levelUp()
		}
		return { ok: true, screen: 'upgrade', levelUpCount: g.levelUpCount, autoLevelDisabled: autoLevelWasOn }
	} catch (e) {
		return { ok: false, error: String(e).slice(0, 80) }
	}
}

ACTIONS.xp = function (arg) {
	if (!inRun()) return { ok: false, error: 'not-in-game' }
	const g = G()
	const amount = Math.max(1, Math.min(1000000, Math.floor(Number(arg) || 100)))
	try {
		g.addExperience(amount)
		return { ok: true, amount: amount, level: g.currentLevel, levelUpCount: g.levelUpCount }
	} catch (e) {
		return { ok: false, error: String(e).slice(0, 80) }
	}
}

ACTIONS.unlock = function () {
	const g = G()
	if (!g) return { ok: false, error: 'no-global' }
	let unlocked = 0
	try {
		g.save.mainWeaponsUnlocked = g.save.mainWeaponsUnlocked || {}
		const names = ['HeatRay', 'Barrage', 'SplatterShot', 'Overmind', 'Wildcard']
		for (let i = 0; i < names.length; i++) {
			if (g.save.mainWeaponsUnlocked[names[i]] !== true) {
				g.save.mainWeaponsUnlocked[names[i]] = true
				unlocked++
			}
		}
	} catch (e) { /* ignore */ }
	try {
		if (g.__glyphicaCheat && typeof g.__glyphicaCheat.allweapons === 'function') g.__glyphicaCheat.allweapons()
	} catch (e) { /* ignore */ }
	return { ok: true, unlocked: unlocked }
}

ACTIONS.evolveAll = function () {
	const g = G()
	if (!inRun()) return { ok: false, error: 'not-in-game' }
	const api = g.__glyphicaCheat
	if (!api || typeof api.evolve !== 'function') return { ok: false, error: 'no-evolve-api' }
	let count = 0
	const errors = []
	const list = weapons().filter(function (w) { return w.isWeapon })
	for (let i = 0; i < list.length; i++) {
		try {
			api.evolve(list[i].constructor.name)
			count++
		} catch (e) {
			if (errors.length < 5) errors.push(String(e).slice(0, 60))
		}
	}
	return { ok: count > 0, count: count, errors: errors }
}

ACTIONS.reroll = function (arg) {
	const g = G()
	if (!g) return { ok: false, error: 'no-global' }
	const raw = String(arg || '').trim()
	if (!raw) return { ok: false, error: 'missing-argument' }

	let mode = 'set'
	let text = raw
	if (text.charAt(0) === '+') {
		mode = 'add'
		text = text.slice(1).trim()
	} else if (/^max\b/i.test(text)) {
		mode = 'max'
		text = text.replace(/^max\b/i, '').trim()
	}

	const n = Math.trunc(Number(text))
	if (!isFinite(n)) return { ok: false, error: 'bad-number' }

	const before = {
		reroll: typeof g.reroll === 'number' ? g.reroll : 0,
		maxReroll: typeof g.maxReroll === 'number' ? g.maxReroll : 0
	}
	let desired = before.reroll
	if (mode === 'add') desired = before.reroll + n
	else if (mode === 'set') desired = n
	else {
		g.maxReroll = Math.max(1, Math.min(9999, n))
		desired = Math.max(before.reroll, g.maxReroll)
	}
	desired = Math.max(0, Math.min(9999, desired))
	g.reroll = desired

	// 兜底：若直接写全局未生效（变量可能被模块闭包持有），退回游戏自带增量接口
	if ((typeof g.reroll === 'number' ? g.reroll : before.reroll) !== desired) {
		try {
			const api = g.__glyphicaCheat
			if (api && typeof api.reroll === 'function') api.reroll(desired - before.reroll)
		} catch (e) { /* ignore */ }
	}

	try {
		if (g.ui && g.ui.buttonHints && g.ui.buttonHints.ready && !g.ui.buttonHints.animating) {
			g.ui.buttonHints.refreshReRoll()
		}
	} catch (e) { /* ignore */ }

	return {
		ok: true,
		mode: mode,
		before: before,
		after: {
			reroll: typeof g.reroll === 'number' ? g.reroll : null,
			maxReroll: typeof g.maxReroll === 'number' ? g.maxReroll : null
		}
	}
}

ACTIONS.listWeapons = function () {
	return { ok: true, weapons: weaponsSummary(), inGame: inRun() }
}

function runAction(name, arg) {
	const fn = ACTIONS[name]
	if (!fn) return { ok: false, error: 'unknown-action', action: name }
	try {
		return fn(arg)
	} catch (e) {
		return { ok: false, error: String(e).slice(0, 100) }
	}
}

/* ------------------------------------------------------------- 状态应用 */

function applyState(state) {
	if (!state || state.seq === lastSeq) return
	lastSeq = state.seq
	const g = G()
	if (!g) return

	// 金币（本环境存档写入挂起，故仅改内存值；持久化请用修改器离线存档功能）
	if (typeof state.coins === 'number' && g.save && g.save.coins !== state.coins) {
		g.save.coins = Math.max(0, Math.trunc(state.coins))
		if (typeof g.save.coinsTotal !== 'number' || g.save.coinsTotal < g.save.coins) {
			g.save.coinsTotal = g.save.coins
		}
	}

	// 护盾
	if (typeof state.maxShields === 'number') {
		g.maxShields = Math.max(0, Math.trunc(state.maxShields))
		if (typeof g.shields === 'number' && g.shields > g.maxShields) g.shields = g.maxShields
	}

	// 血量
	if (typeof state.health === 'number' && g.currentTurret) {
		const max = g.currentTurret.health || 0
		g.currentTurret.currentHealth = Math.max(0, Math.min(max, state.health))
	}

	// 无敌
	if (typeof state.immortal === 'boolean') g.immortal = state.immortal

	// 自动输入（WPM）
	if (typeof state.autoWpm === 'number') g.wpmSimulator = Math.max(0, state.autoWpm)

	// 内置作弊命令（透传）
	if (typeof state.cheat === 'string' && state.cheat && state.cheatSeq !== lastCheatSeq) {
		lastCheatSeq = state.cheatSeq
		const parts = state.cheat.trim().split(/\s+/)
		const api = g.__glyphicaCheat
		const fn = api ? api[parts[0]] : null
		if (typeof fn === 'function') {
			const args = parts.slice(1).map(function (a) { return isNaN(parseFloat(a)) ? a : parseFloat(a) })
			try {
				fn.apply(api, args)
				lastError = null
			} catch (e) {
				lastError = 'cheat:' + parts[0] + ' ' + String(e).slice(0, 80)
			}
		} else {
			lastError = 'unknown-cheat:' + parts[0]
		}
	}

	// 修改器扩展动作（一次性）
	if (typeof state.action === 'string' && state.action && state.actionSeq !== lastActionSeq) {
		lastActionSeq = state.actionSeq
		const words = state.action.trim().split(/\s+/)
		const name = words[0]
		const arg = words.slice(1).join(' ')
		const res = runAction(name, arg)
		lastAction = { name: name, arg: arg, ok: Boolean(res && res.ok), ts: Date.now(), result: res }
		if (res && res.ok) lastError = null
		else lastError = name + ':' + String((res && res.error) || 'failed').slice(0, 90)
	}
}

/* ------------------------------------------------------------------ 状态 */

function snapshot() {
	const g = G()
	const running = inRun()
	const turret = g ? g.currentTurret : null
	const list = running ? liveEnemies() : []
	const pack = running ? weaponsSummary() : []
	return {
		type: 'status',
		ts: Date.now(),
		inGame: running,
		coins: g && g.save ? g.save.coins : null,
		coinsTotal: g && g.save ? g.save.coinsTotal : null,
		health: turret ? Math.round(turret.currentHealth) : null,
		maxHealth: turret ? Math.round(turret.health) : null,
		shields: g && typeof g.shields === 'number' ? g.shields : null,
		maxShields: g && typeof g.maxShields === 'number' ? g.maxShields : null,
		immortal: Boolean(g && g.immortal),
		autoWpm: g && typeof g.wpmSimulator === 'number' ? g.wpmSimulator : 0,
		reroll: g && typeof g.reroll === 'number' ? g.reroll : null,
		maxReroll: g && typeof g.maxReroll === 'number' ? g.maxReroll : null,
		level: g ? g.currentLevel : null,
		omen: g ? g.omenLevel : null,
		levelUpCount: g ? g.levelUpCount : null,
		enemyCount: list.length,
		weaponCount: pack.length,
		weapons: pack,
		hasBoss: Boolean(g && g.boss),
		seq: lastSeq,
		error: lastError,
		action: lastAction
	}
}

function sendStatus(kind) {
	const snapshotData = snapshot()
	if (kind) snapshotData.type = kind
	send(snapshotData)
}

/* ------------------------------------------------------------- 读取循环 */

async function readerLoop(sock) {
	try {
		while (sock === socket && connected) {
			// 引擎的 asyncRead(n) 等待"恰好 n 字节"，因此按 1 字节读再按行聚合
			const buf = await sock.asyncRead(1)
			const one = new Uint8Array(buf)
			if (!one || one.length === 0) break
			rx += String.fromCharCode(one[0])
			let at
			while ((at = rx.indexOf('\n')) >= 0) {
				const line = rx.slice(0, at).trim()
				rx = rx.slice(at + 1)
				if (!line) continue
				let msg = null
				try {
					msg = JSON.parse(line)
				} catch (e) {
					continue
				}
				try {
					if (msg.op === 'ping') send({ type: 'pong', t: Date.now() })
					else applyState(msg)
					sendStatus('ack')
				} catch (e) {
					lastError = String(e).slice(0, 100)
					sendStatus('err')
				}
			}
		}
	} catch (e) {
		/* 读失败：视为断开 */
	}
	if (sock === socket) {
		connected = false
		socket = null
	}
}

async function tryConnect() {
	if (connected || connecting) return
	connecting = true
	try {
		const s = new Socket()
		await s.connectTo(HOST, PORT)
		socket = s
		connected = true
		rx = ''
		send({ type: 'hello', api: typeof Sphere !== 'undefined' ? Sphere.APILevel : null, now: Date.now() })
		sendStatus('hello')
		readerLoop(s)
	} catch (e) {
		connected = false
	} finally {
		connecting = false
	}
}

/* --------------------------------------------------------- 控制台接口 */

function installConsoleApi() {
	if (consoleApiInstalled) return
	const g = G()
	if (!g) return
	try {
		g.__trainerActions = ACTIONS
		if (g.__glyphicaCheat) {
			for (const key in ACTIONS) {
				if (!g.__glyphicaCheat[key]) g.__glyphicaCheat[key] = ACTIONS[key]
			}
			consoleApiInstalled = true
		}
	} catch (e) { /* ignore */ }
}

/** 由 main.js 的 on_update() 每帧调用 */
export function modifierBridgeTick() {
	++frameCount
	try { installConsoleApi() } catch (e) { /* ignore */ }
	if (!connected && frameCount % RETRY_FRAMES === 0) tryConnect()
	if (connected && frameCount - statusFrame >= STATUS_EVERY) {
		statusFrame = frameCount
		sendStatus()
	}
}
