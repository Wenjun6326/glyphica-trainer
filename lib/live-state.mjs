/**
 * live-state.mjs — 修改器侧的"待发送状态"模型（可单测，无副作用）
 *
 * 要点：
 *  - 数值类字段（coins/health/...）是持续状态，每次发送都可以带上；
 *  - cheat / action 是**一次性**指令，只能在触发它的那一条消息里出现一次。
 *    否则游戏重连或后续任何状态发送都会重放上一条命令（历史 bug）。
 */
export const STAT_KEYS = ['coins', 'health', 'maxShields', 'immortal', 'autoWpm']

export function createLiveState() {
	const live = { coins: null, health: null, maxShields: null, immortal: null, autoWpm: 0 }
	let cheatSeqCounter = 0
	let actionSeqCounter = 0
	let pendingCheat = null
	let pendingAction = null

	return {
		/** 设置持续数值（null 表示不发送该字段，0/false 仍是有效值） */
		set(key, value) {
			if (!STAT_KEYS.includes(key)) throw new Error(`unknown stat: ${key}`)
			live[key] = value
		},
		/** 排队一条一次性内置作弊命令 */
		cheat(text) {
			pendingCheat = String(text)
		},
		/** 排队一条一次性扩展动作 */
		action(text) {
			pendingAction = String(text)
		},
		/** 构造一条下行消息；一次性指令在取走后即清空 */
		buildPayload(seq) {
			const payload = { seq }
			for (const key of STAT_KEYS) {
				if (live[key] !== null) payload[key] = live[key]
			}
			if (pendingCheat !== null) {
				payload.cheat = pendingCheat
				payload.cheatSeq = ++cheatSeqCounter
				pendingCheat = null
			}
			if (pendingAction !== null) {
				payload.action = pendingAction
				payload.actionSeq = ++actionSeqCounter
				pendingAction = null
			}
			return payload
		},
		/** 调试/测试用：查看还有哪些一次性指令未发送 */
		peek() {
			return { pendingCheat, pendingAction }
		},
	}
}
