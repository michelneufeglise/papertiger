#!/usr/bin/env node
// Dev-only: fetch the pinned llama.cpp release and stage llama-server + dylibs
// into src-tauri/binaries/. Usage: npm run fetch:engine [-- --arch arm64|x64] [--force]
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
  arm64: {
    triple: 'aarch64-apple-darwin',
    sha256: '9c93ded76e4f61f1cbef6c81bf7b0578280c48c7c2f0c56e53377d3890f71226',
  },
  x64: {
    triple: 'x86_64-apple-darwin',
    sha256: 'adeea46d14e075fd06914ab358469e04841064d0aba2440dbe222dd882a0c52c',
  },
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const force = args.includes('--force')
const ai = args.indexOf('--arch')
const arch = ai >= 0 ? args[ai + 1] : process.arch === 'arm64' ? 'arm64' : 'x64'
if (!ASSETS[arch]) {
  console.error(`Unknown --arch "${arch}" (use arm64 or x64)`)
  process.exit(1)
}
const { triple, sha256 } = ASSETS[arch]
const outDir = join(root, 'src-tauri', 'binaries')
const libDir = join(outDir, 'lib')
const binPath = join(outDir, `llama-server-${triple}`)
const manifestPath = join(outDir, 'engine.json')

if (!force && existsSync(manifestPath) && existsSync(binPath)) {
  try {
    const m = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (m.tag === TAG && m.arch === arch && m.dylibs.every((d) => existsSync(join(libDir, d)))) {
      console.log(`llama-server ${TAG} (${arch}) already staged.`)
      process.exit(0)
    }
  } catch { /* fall through */ }
}

const name = `llama-${TAG}-bin-macos-${arch}.tar.gz`
const url = `https://github.com/ggml-org/llama.cpp/releases/download/${TAG}/${name}`
const cache = join(root, 'node_modules', '.cache', 'llama-engine')
mkdirSync(cache, { recursive: true })
const tarPath = join(cache, name)

const hashFile = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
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
console.log('sha256 verified')

const ex = join(cache, `extract-${TAG}-${arch}`)
rmSync(ex, { recursive: true, force: true })
mkdirSync(ex, { recursive: true })
execFileSync('tar', ['-xzf', tarPath, '-C', ex])

const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])
const files = walk(ex)
const server = files.find((f) => basename(f) === 'llama-server')
if (!server) throw new Error('llama-server not found in archive')
const srcDir = dirname(server)

const sh = (cmd, a) => execFileSync(cmd, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
const deps = (f) => sh('otool', ['-L', f]).split('\n').slice(1)
  .map((l) => l.trim().split(' ')[0]).filter(Boolean)
const rpaths = (f) => {
  const out = sh('otool', ['-l', f]).split('\n')
  const r = []
  out.forEach((l, i) => { if (l.includes('cmd LC_RPATH')) r.push(out[i + 2].trim().split(' ')[1]) })
  return r
}
const resolveDep = (d, from) => {
  const base = basename(d)
  if (!d.startsWith('@')) return null // system library
  const cand = join(dirname(from), base)
  if (existsSync(cand)) return cand
  const c2 = join(srcDir, base)
  return existsSync(c2) ? c2 : null
}

// Transitive dylib closure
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

rmSync(libDir, { recursive: true, force: true })
mkdirSync(libDir, { recursive: true })
copyFileSync(server, binPath)
chmodSync(binPath, 0o755)
for (const [n, p] of dylibs) {
  const dest = join(libDir, n)
  copyFileSync(p, dest)
  chmodSync(dest, 0o755)
}
if (!rpaths(binPath).includes('@executable_path/../Frameworks')) {
  sh('install_name_tool', ['-add_rpath', '@executable_path/../Frameworks', binPath])
}
for (const n of dylibs.keys()) sh('codesign', ['--force', '-s', '-', join(libDir, n)])
sh('codesign', ['--force', '-s', '-', binPath])

const list = [...dylibs.keys()].sort()
writeFileSync(manifestPath, JSON.stringify({ tag: TAG, arch, dylibs: list }, null, 2) + '\n')
console.log(`Staged ${basename(binPath)} + ${list.length} dylibs in src-tauri/binaries/`)
