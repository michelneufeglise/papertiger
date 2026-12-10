#!/usr/bin/env node
// Build the universal macOS DMG (Apple Silicon + Intel). Usage: npm run build:mac
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const run = (cmd, a) => {
  const r = spawnSync(cmd, a, { cwd: root, stdio: 'inherit' })
  if (r.status !== 0) { console.error(`${cmd} ${a.join(' ')} failed (exit ${r.status})`); process.exit(1) }
}
run('node', ['scripts/fetch-engine.mjs'])
run('npx', ['tauri', 'build', '--target', 'universal-apple-darwin', '--bundles', 'app,dmg'])

const version = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')).version
const dmgDir = join(root, 'src-tauri', 'target', 'universal-apple-darwin', 'release', 'bundle', 'dmg')
const dmg = existsSync(dmgDir) && readdirSync(dmgDir).filter((f) => f.endsWith('.dmg'))
  .map((f) => join(dmgDir, f)).sort((p, q) => statSync(q).mtimeMs - statSync(p).mtimeMs)[0]
if (!dmg) { console.error(`No .dmg found in ${dmgDir}`); process.exit(1) }
mkdirSync(join(root, 'dist-release'), { recursive: true })
const out = join(root, 'dist-release', `papertiger_${version}_universal.dmg`)
copyFileSync(dmg, out)
console.log(`DMG: ${out}`)
