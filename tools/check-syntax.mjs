// check-syntax.mjs — 用 Node 的 ES Module 编译器校验语法
// 用法: node --experimental-vm-modules check-syntax.mjs <file...>
import fs from 'node:fs'
import vm from 'node:vm'

const files = process.argv.slice(2)
let bad = 0
if (!vm.SourceTextModule) {
	console.error('需要 --experimental-vm-modules')
	process.exit(2)
}
for (const f of files) {
	const code = fs.readFileSync(f, 'utf8')
	try {
		new vm.SourceTextModule(code, { identifier: f })
		console.log(`OK   ${f}`)
	} catch (e) {
		bad++
		console.error(`FAIL ${f}: ${e.message}`)
	}
}
process.exit(bad ? 1 : 0)
