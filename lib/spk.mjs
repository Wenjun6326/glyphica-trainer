/**
 * spk.mjs — Sphere Package (.spk) v1 reader / writer
 *
 * 格式（逆向自 D:\neosphere\neosphere.exe 的 package_open，并由 778 文件实测验证）：
 *
 *   头 16 字节（小端，packed）：
 *     0x00 char[4]  magic     ".spk"
 *     0x04 uint16   version   必须 == 1
 *     0x06 uint32   num_files
 *     0x0A uint32   idx_offset（索引绝对偏移）
 *     0x0E uint16   reserved（引擎读取但未使用）
 *
 *   数据区 [16, idx_offset)：每个成员一个独立 zlib 流
 *
 *   索引区（idx_offset 起，num_files 条）：
 *     uint16 method        压缩方法，必须 == 1 (zlib)
 *     uint16 path_size     路径字节数，含结尾 NUL
 *     uint32 offset        成员载荷绝对偏移
 *     uint32 file_size     解压后大小
 *     uint32 compress_size 存储大小
 *     char[path_size]      UTF-8 + NUL（`#/` = 引擎系统树，无前缀 = 游戏根）
 */
import fs from 'node:fs'
import zlib from 'node:zlib'

export const SPK_MAGIC = '.spk'
export const SPK_VERSION = 1
export const METHOD_ZLIB = 1

/** 已压缩媒体：用低压缩等级换取打包速度 */
const MEDIA_EXT = /\.(otf|ttf|wav|ogg|png|jpg|jpeg|zip|mp3|webp)$/i

function pickLevel(name, size) {
	if (size > 8 * 1024 * 1024) return 1
	if (MEDIA_EXT.test(name)) return 1
	if (size > 512 * 1024) return 6
	return 9
}

/** 读取并解析 .spk 索引（不展开成员） */
export function readSpk(filePath) {
	const buf = fs.readFileSync(filePath)
	if (buf.length < 16) throw new Error(`文件过小，不是 .spk: ${filePath}`)
	const magic = buf.toString('latin1', 0, 4)
	if (magic !== SPK_MAGIC) throw new Error(`magic 不匹配: ${JSON.stringify(magic)}`)
	const version = buf.readUInt16LE(4)
	const numFiles = buf.readUInt32LE(6)
	const idxOffset = buf.readUInt32LE(10)
	const reserved = buf.readUInt16LE(14)
	if (idxOffset > buf.length) throw new Error('idx_offset 越界')

	const entries = []
	let p = idxOffset
	for (let i = 0; i < numFiles; i++) {
		if (p + 16 > buf.length) throw new Error(`索引在条目 ${i} 处越界`)
		const method = buf.readUInt16LE(p)
		const pathSize = buf.readUInt16LE(p + 2)
		const offset = buf.readUInt32LE(p + 4)
		const fileSize = buf.readUInt32LE(p + 8)
		const compressSize = buf.readUInt32LE(p + 12)
		const raw = buf.subarray(p + 16, p + 16 + pathSize)
		let name = raw.toString('utf8')
		const nul = name.indexOf('\0')
		if (nul >= 0) name = name.slice(0, nul)
		p += 16 + pathSize
		entries.push({ index: i, method, pathSize, offset, fileSize, compressSize, name })
	}
	return { filePath, bytes: buf, magic, version, numFiles, idxOffset, reserved, entries, size: buf.length }
}

/** 展开单个成员 */
export function readEntryData(pkg, entry) {
	const stored = pkg.bytes.subarray(entry.offset, entry.offset + entry.compressSize)
	if (entry.compressSize === 0) return Buffer.alloc(0)
	if (entry.compressSize === entry.fileSize) return Buffer.from(stored) // 未压缩（本引擎实际不支持，容错）
	try {
		return zlib.inflateSync(stored)
	} catch (err) {
		return zlib.inflateRawSync(stored)
	}
}

/** 列出成员名（用于判断是否已注入补丁） */
export function listNames(filePath) {
	return readSpk(filePath).entries.map((e) => e.name)
}

/**
 * 写出 .spk
 * @param {string} outPath
 * @param {Array<{name:string,data:Buffer}>} files 顺序即数据区顺序
 */
export function writeSpk(outPath, files) {
	if (!files.length) throw new Error('没有要写入的文件')
	const blobs = []
	const index = []
	let offset = 16

	for (const f of files) {
		const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data)
		if (data.length > 0xffffffff) throw new Error(`成员过大: ${f.name}`)
		const comp = zlib.deflateSync(data, { level: pickLevel(f.name, data.length) })
		const nameBuf = Buffer.from(`${f.name}\0`, 'utf8')
		if (nameBuf.length > 0xffff) throw new Error(`路径过长: ${f.name}`)
		index.push({ nameBuf, offset, fileSize: data.length, compressSize: comp.length })
		blobs.push(comp)
		offset += comp.length
	}

	const idxOffset = offset
	const idxBytes = index.reduce((n, e) => n + 16 + e.nameBuf.length, 0)
	const out = Buffer.alloc(idxOffset + idxBytes)

	out.write(SPK_MAGIC, 0, 'latin1')
	out.writeUInt16LE(SPK_VERSION, 4)
	out.writeUInt32LE(files.length, 6)
	out.writeUInt32LE(idxOffset, 10)
	out.writeUInt16LE(0, 14)

	let p = 16
	for (const b of blobs) {
		b.copy(out, p)
		p += b.length
	}

	p = idxOffset
	for (const e of index) {
		out.writeUInt16LE(METHOD_ZLIB, p)
		out.writeUInt16LE(e.nameBuf.length, p + 2)
		out.writeUInt32LE(e.offset, p + 4)
		out.writeUInt32LE(e.fileSize, p + 8)
		out.writeUInt32LE(e.compressSize, p + 12)
		e.nameBuf.copy(out, p + 16)
		p += 16 + e.nameBuf.length
	}

	const tmp = `${outPath}.tmp`
	fs.writeFileSync(tmp, out)
	fs.renameSync(tmp, outPath)
	return { bytes: out.length, numFiles: files.length, idxOffset, indexBytes: idxBytes }
}
