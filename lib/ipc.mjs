/**
 * ipc.mjs — 修改器 ↔ 游戏 的 TCP 通信层（换行分隔 JSON）
 *
 * 为什么不用文件：本发行版引擎的 File.save('~/…') 会静默挂起；
 * Socket(TCP) 在运行时可用（引擎自带 webSockets.js 就基于它）。
 */
import net from 'node:net'

export const DEFAULT_PORT = 48731

export function createIpcServer({ port = DEFAULT_PORT, onStatus = () => {}, onConnect = () => {}, onDisconnect = () => {}, onHello = () => {} } = {}) {
	let sock = null

	const server = net.createServer((s) => {
		if (sock && sock !== s) {
			try {
				sock.destroy()
			} catch {}
		}
		sock = s
		s.setNoDelay(true)
		let buf = ''
		s.on('data', (data) => {
			buf += data.toString('latin1')
			let at
			while ((at = buf.indexOf('\n')) >= 0) {
				const line = buf.slice(0, at).trim()
				buf = buf.slice(at + 1)
				if (!line) continue
				let msg
				try {
					msg = JSON.parse(line)
				} catch {
					continue
				}
				try {
					if (msg.type === 'hello') onHello(msg)
					else if (msg.type === 'status' || msg.type === 'ack' || msg.type === 'err') onStatus(msg)
				} catch {}
			}
		})
		s.on('close', () => {
			if (sock === s) {
				sock = null
				onDisconnect()
			}
		})
		s.on('error', () => {})
		onConnect()
	})

	return {
		server,
		port,
		listen() {
			return new Promise((resolve, reject) => {
				server.once('error', reject)
				server.listen(port, '127.0.0.1', () => {
					server.removeListener('error', reject)
					resolve(port)
				})
			})
		},
		isConnected() {
			return Boolean(sock)
		},
		send(obj) {
			if (!sock) return false
			try {
				sock.write(`${JSON.stringify(obj)}\n`, 'latin1')
				return true
			} catch {
				return false
			}
		},
		stop() {
			try {
				sock?.destroy()
			} catch {}
			sock = null
			server.close()
		},
	}
}
