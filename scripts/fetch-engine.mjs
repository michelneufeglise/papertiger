#!/usr/bin/env node
// Dev-only: fetch the pinned llama.cpp release (arm64 + x64) and stage a universal
// llama-server + dylibs into src-tauri/binaries/. Usage: npm run fetch:engine [-- --force]
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  chmodSync, copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync,
  readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const TAG = 'b13120'
const ASSETS = {
  arm64: { sha256: '9c93ded76e4f61f1cbef6c81bf7b0578280c48c7c2f0c56e53377d3890f71226' },
  x64: { sha256: 'adeea46d14e075fd06914ab358469e04841064d0aba2440dbe222dd882a0c52c' },
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const force = process.argv.includes('--force')
const outDir = join(root, 'src-tauri', 'binaries')
const libDir = join(outDir, 'lib')
const manifestPath = join(outDir, 'engine.json')
const TRIPLES = ['universal-apple-darwin', 'aarch64-apple-darwin', 'x86_64-apple-darwin']
const binPath = (t) => join(outDir, `llama-server-${t}`)

if (!force && existsSync(manifestPath) && TRIPLES.every((t) => existsSync(binPath(t)))) {
  try {
    const m = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (m.tag === TAG && m.arch === 'universal' && m.dylibs.every((d) => existsSync(join(libDir, d)))) {
      console.log(`llama-server ${TAG} (universal) already staged.`)
      process.exit(0)
    }
  } catch { /* fall through */ }
}

const cache = join(root, 'node_modules', '.cache', 'llama-engine')
mkdirSync(cache, { recursive: true })
const hashFile = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const sh = (cmd, a) => execFileSync(cmd, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])
const deps = (f) => sh('otool', ['-L', f]).split('\n').slice(1)
  .map((l) => l.trim().split(' ')[0]).filter(Boolean)
const rpaths = (f) => {
  const out = sh('otool', ['-l', f]).split('\n')
  const r = []
  out.forEach((l, i) => { if (l.includes('cmd LC_RPATH')) r.push(out[i + 2].trim().split(' ')[1]) })
  return r
}

async function extract(arch) {
  const { sha256 } = ASSETS[arch]
  const name = `llama-${TAG}-bin-macos-${arch}.tar.gz`
  const url = `https://github.com/ggml-org/llama.cpp/releases/download/${TAG}/${name}`
  const tarPath = join(cache, name)
  if (!existsSync(tarPath) || hashFile(tarPath) !== sha256) {
    console.log(`Downloading ${url}`)
    const res = await fetch(url, { redirect: 'follow' })
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`)
    await pipeline(Readable.fromWeb(res.body), createWriteStream(tarPath))
  }
  const got = hashFile(tarPath)
  if (got !== sha256) {
    rmSync(tarPath, { force: true })
    console.error(`sha256 mismatch for ${name}\n expected ${sha256}\n got      ${got}`)
    process.exit(1)
  }
  console.log(`sha256 verified (${arch})`)
  const ex = join(cache, `extract-${TAG}-${arch}`)
  rmSync(ex, { recursive: true, force: true })
  mkdirSync(ex, { recursive: true })
  execFileSync('tar', ['-xzf', tarPath, '-C', ex])
  const server = walk(ex).find((f) => basename(f) === 'llama-server')
  if (!server) throw new Error(`llama-server not found in ${arch} archive`)
  const srcDir = dirname(server)
  const resolveDep = (d, from) => {
    if (!d.startsWith('@')) return null // system library
    const base = basename(d)
    const cand = join(dirname(from), base)
    if (existsSync(cand)) return cand
    const c2 = join(srcDir, base)
    return existsSync(c2) ? c2 : null
  }
  const dylibs = new Map() // referenced filename -> real source path
  const queue = [server]
  while (queue.length) {
    const f = queue.pop()
    for (const d of deps(f)) {
      const p = resolveDep(d, f)
      if (!p) continue
      const n = basename(d)
      if (!dylibs.has(n)) { dylibs.set(n, realpathSync(p)); queue.push(p) }
    }
  }
  return { server, dylibs }
}

const a = await extract('arm64')
const x = await extract('x64')

rmSync(libDir, { recursive: true, force: true })
mkdirSync(libDir, { recursive: true })
const names = [...new Set([...a.dylibs.keys(), ...x.dylibs.keys()])].sort()
for (const n of names) {
  const dest = join(libDir, n)
  const pa = a.dylibs.get(n)
  const px = x.dylibs.get(n)
  if (pa && px) sh('lipo', ['-create', pa, px, '-output', dest])
  else copyFileSync(pa ?? px, dest)
  chmodSync(dest, 0o755)
}

const fat = binPath('universal-apple-darwin')
rmSync(fat, { force: true })
sh('lipo', ['-create', a.server, x.server, '-output', fat])
chmodSync(fat, 0o755)
if (!rpaths(fat).includes('@executable_path/../Frameworks')) {
  sh('install_name_tool', ['-add_rpath', '@executable_path/../Frameworks', fat])
}
for (const n of names) sh('codesign', ['--force', '-s', '-', join(libDir, n)])
sh('codesign', ['--force', '-s', '-', fat])
for (const t of TRIPLES.slice(1)) { rmSync(binPath(t), { force: true }); copyFileSync(fat, binPath(t)); chmodSync(binPath(t), 0o755) }

writeFileSync(manifestPath, JSON.stringify({ tag: TAG, arch: 'universal', dylibs: names }, null, 2) + '\n')
console.log(`Staged universal llama-server + ${names.length} dylibs in src-tauri/binaries/`)
for (const n of names) console.log(`  ${n}: ${sh('lipo', ['-archs', join(libDir, n)]).trim()}`)
