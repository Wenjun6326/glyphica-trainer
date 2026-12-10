#!/usr/bin/env node
/**
 * publish.mjs — 一键把本仓库发布到 GitHub（创建公开仓库 + 推送 + 打 tag + 建 Release）
 *
 * 用法（任选其一，token 只在本地使用，不会写进仓库）：
 *   PowerShell:  $env:GITHUB_TOKEN="ghp_xxx"; node tools/publish.mjs
 *   CMD:         set GITHUB_TOKEN=ghp_xxx && node tools/publish.mjs
 *
 * 可选参数：
 *   --repo <名字>     默认 glyphica-trainer
 *   --owner <登录名>  默认取 token 所属账号
 *   --tag <标签>      默认 v1.0.0
 *   --private         创建私有仓库（默认公开）
 *   --skip-release    只推代码和 tag，不建 Release
 *
 * token 需要的最小权限（classic PAT）：`repo`（创建仓库 + 推送 + Release）。
 * 发布完成后建议立即在 GitHub 设置里 revoke 该 token。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const opt = (name, fallback) => {
	const i = args.indexOf(`--${name}`)
	return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN
const REPO = opt('repo', 'glyphica-trainer')
const TAG = opt('tag', 'v1.0.0')
const PRIVATE = args.includes('--private')
const SKIP_RELEASE = args.includes('--skip-release')

if (!TOKEN) {
	console.error('[publish] 缺少 GITHUB_TOKEN。请先设置环境变量，例如：')
	console.error('  PowerShell:  $env:GITHUB_TOKEN="ghp_xxx"; node tools/publish.mjs')
	console.error('  CMD:         set GITHUB_TOKEN=ghp_xxx && node tools/publish.mjs')
	process.exit(1)
}

const API = 'https://api.github.com'
const headers = {
	Authorization: `Bearer ${TOKEN}`,
	Accept: 'application/vnd.github+json',
	'User-Agent': 'glyphica-trainer',
	'Content-Type': 'application/json',
}

async function api(method, url, body) {
	const res = await fetch(`${API}${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined })
	const text = await res.text()
	let data = null
	try {
		data = text ? JSON.parse(text) : null
	} catch {
		data = { raw: text }
	}
	return { status: res.status, data }
}

function git(args2, opts = {}) {
	return execFileSync('git', args2, { cwd: ROOT, encoding: 'utf8', stdio: opts.inherit ? 'inherit' : 'pipe' })
}

function releaseBody() {
	const file = path.join(ROOT, 'CHANGELOG.md')
	if (!fs.existsSync(file)) return ''
	const text = fs.readFileSync(file, 'utf8')
	const m = /^## \[([^\]]+)\]/m.exec(text)
	const start = m ? m.index : -1
	if (start < 0) return text.slice(0, 4000)
	const rest = text.slice(start)
	const next = rest.indexOf('\n## ', 1)
	return (next > 0 ? rest.slice(0, next) : rest).trim()
}

async function main() {
	// 1) 身份
	const who = await api('GET', '/user')
	if (who.status !== 200) {
		console.error(`[publish] token 无效或权限不足（HTTP ${who.status}）`)
		process.exit(1)
	}
	const owner = opt('owner', who.data.login)
	console.log(`[publish] 账号: ${owner}`)

	// 2) 本地 git 状态
	try {
		git(['rev-parse', '--is-inside-work-tree'])
	} catch {
		console.error('[publish] 当前目录不是 git 仓库，请先在项目根目录执行 git init 并提交')
		process.exit(1)
	}
	const branch = (() => {
		try {
			return git(['rev-parse', '--abbrev-ref', 'HEAD']).trim()
		} catch {
			return 'main'
		}
	})()
	const dirty = (() => {
		try {
			return git(['status', '--porcelain']).trim().length > 0
		} catch {
			return false
		}
	})()
	if (dirty) console.log('[publish] 警告: 工作区有未提交改动，推送的是已提交内容')

	// 3) 创建仓库（已存在则复用）
	const created = await api('POST', '/user/repos', {
		name: REPO,
		description: 'Console-window trainer for the neoSphere build of Glyphica: bilingual UI, TCP live control, weapon upgrade/downgrade, card screens, burn/freeze/kill-all.',
		private: PRIVATE,
		has_issues: true,
		has_wiki: false,
		has_projects: false,
	})
	if (created.status === 201) console.log(`[publish] 已创建仓库: ${created.data.html_url}`)
	else if (created.status === 422) console.log('[publish] 仓库已存在，继续推送')
	else {
		console.error(`[publish] 创建仓库失败（HTTP ${created.status}）:`, created.data)
		process.exit(1)
	}

	// 4) 配置 remote 并推送
	const remoteUrl = `https://github.com/${owner}/${REPO}.git`
	try {
		git(['remote', 'set-url', 'origin', remoteUrl])
	} catch {
		git(['remote', 'add', 'origin', remoteUrl])
	}
	const authB64 = Buffer.from(`x-access-token:${TOKEN}`).toString('base64')
	console.log(`[publish] 推送 ${branch} 与 tags 到 ${remoteUrl} …`)
	git(['-c', `http.extraheader=AUTHORIZATION: basic ${authB64}`, 'push', '-u', 'origin', branch, '--tags'], { inherit: true })

	// 5) Release
	if (!SKIP_RELEASE) {
		const rel = await api('POST', `/repos/${owner}/${REPO}/releases`, {
			tag_name: TAG,
			name: `${TAG} · 1.0 正式版`,
			body: releaseBody(),
			draft: false,
			prerelease: false,
		})
		if (rel.status === 201) console.log(`[publish] Release: ${rel.data.html_url}`)
		else if (rel.status === 422) console.log('[publish] Release 已存在，跳过')
		else console.error(`[publish] 创建 Release 失败（HTTP ${rel.status}）:`, rel.data)
	}

	console.log(`\n[publish] 完成 ✅  https://github.com/${owner}/${REPO}`)
}

main().catch((e) => {
	console.error('[publish] 失败:', e?.message ?? e)
	process.exit(1)
})
