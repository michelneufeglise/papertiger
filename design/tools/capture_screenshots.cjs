// DEV-ONLY tool (not part of the build, not in package.json).
// Captures the README screenshots from the running Vite preview (http://localhost:1430)
// with Playwright WebKit. Needs the dev preview's engine middleware plus the OCR (q8) and writer
// (qwen-4b-q4) model files in the app's models folder; the Humanize shots also need gemma-12b-q8.
// Usage: node design/tools/capture_screenshots.cjs [name ...]   (no names = all)
const { webkit } = require('/Users/michelneufeglise/.npm/_npx/e41f203b7505f1fb/node_modules/playwright')
const path = require('path')
const fs = require('fs')
const { execFileSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const OUT = path.join(ROOT, 'docs', 'screenshots')
const PDF = path.join(ROOT, 'docs', 'sample-page.pdf')
const BASE = 'http://localhost:1430'
fs.mkdirSync(OUT, { recursive: true })

const SETTINGS = {
  setupDone: true,
  // 8-bit is what the wizard recommends on this Mac (Apple Silicon, 16 GB+); PDFs here are read
  // from their text layer, so OCR never runs during the capture.
  ocrQuant: 'q8',
  writerId: 'qwen-4b-q4',
  writerSkipped: false,
  pdfTextLayer: true,
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Humanize shots use a larger writer: qwen3 4B gets most rewrites rejected by the fact guard.
const HUMANIZE_WRITER = { writerId: 'gemma-12b-q8' }

async function newPage(browser, { theme = 'light', setupDone = true, extra = {} } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })
  const seed = { ...SETTINGS, ...extra, setupDone }
  await context.addInitScript(
    ({ seed, theme }) => {
      if (!sessionStorage.getItem('__seeded')) {
        sessionStorage.setItem('__seeded', '1')
        localStorage.setItem('papertiger.settings', JSON.stringify(seed))
        localStorage.setItem('papertiger.theme', theme)
      }
    },
    { seed, theme },
  )
  const page = await context.newPage()
  return { context, page }
}

async function settle(page, extra = 1500) {
  await page.waitForLoadState('networkidle').catch(() => {})
  await page.evaluate(() => document.fonts.ready)
  await sleep(extra)
  await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete), null, { timeout: 10000 }).catch(() => {})
  // Route container must be fully opaque and no exit copy left behind.
  await page.waitForFunction(
    () => {
      const els = Array.from(document.querySelectorAll('div')).filter((d) => d.style && d.style.opacity !== '')
      return els.every((e) => parseFloat(e.style.opacity) === 1 || e.style.opacity === '')
    },
    null,
    { timeout: 8000 },
  ).catch(() => {})
  await sleep(300)
  const bad = await page.evaluate(() => /Something went wrong/i.test(document.body.innerText))
  if (bad) throw new Error('error text on page')
}

async function shot(page, name) {
  // Captured as PNG at 2x, then downscaled to 1600 px and saved as JPEG (about 350 KB each).
  const png = path.join(OUT, name + '.png')
  await page.screenshot({ path: png })
  execFileSync('sips', ['-Z', '1600', '-s', 'format', 'jpeg', '-s', 'formatOptions', '80', png, '--out', path.join(OUT, name + '.jpg')], { stdio: 'ignore' })
  fs.unlinkSync(png)
  console.log('captured', name)
}

async function go(page, route) {
  await page.goto(BASE + route)
  await settle(page)
}

async function addPdf(page, buttonName) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: buttonName }).first().click(),
  ])
  await chooser.setFiles(PDF)
}

const SHOTS = {
  async 'hero-chat'(b) {
    const { context, page } = await newPage(b)
    await go(page, '/')
    await shot(page, 'hero-chat')
    await context.close()
  },
  async night(b) {
    const { context, page } = await newPage(b, { theme: 'dark' })
    await go(page, '/')
    await shot(page, 'night')
    await context.close()
  },
  async wizard(b) {
    const { context, page } = await newPage(b, { setupDone: false })
    // The browser preview cannot read the hardware, so answer the Tauri command `hardware_info`
    // with this Mac's real values. The stub makes isTauri() true, so every engine command is
    // forwarded to the dev middleware (`/__engine/<command>`), exactly like the plain browser does.
    const os = require('os')
    const hw = {
      chip: execFileSync('sysctl', ['-n', 'machdep.cpu.brand_string']).toString().trim(),
      apple_silicon: process.arch === 'arm64',
      ram_gb: Math.round(os.totalmem() / 2 ** 30),
      macos_version: execFileSync('sw_vers', ['-productVersion']).toString().trim(),
      cpu_cores: os.cpus().length,
    }
    await context.addInitScript((hw) => {
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
        transformCallback: () => 0,
        invoke: async (cmd, args) => {
          if (cmd === 'hardware_info') return hw
          const res = await fetch('/__engine/' + cmd, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(args || {}),
          })
          const text = await res.text()
          if (!res.ok) throw new Error(text)
          return text ? JSON.parse(text) : null
        },
      }
    }, hw)
    const steps = [
      ['welcome', 'setup-welcome'],
      ['mac', 'setup-your-mac'],
      ['ocr', 'setup-models'],
      ['writer', 'setup-writer'],
      ['download', 'setup-download'],
      ['style', 'setup-preferences'],
      ['tour', 'setup-tour'],
      ['done', 'setup-done'],
    ]
    for (const [id, name] of steps) {
      await go(page, `/setup?step=${id}`)
      if (id === 'mac') await page.getByText(/llama\.cpp/).first().waitFor({ timeout: 10000 }).catch(() => {})
      if (id === 'download') await page.getByText(/Already downloaded/).first().waitFor({ timeout: 10000 }).catch(() => {})
      if (id === 'tour') {
        await page.locator('button.sketch-btn').first().hover()
        await sleep(800)
      }
      await sleep(500)
      await shot(page, name)
    }
    await context.close()
  },
  async sources(b) {
    const { context, page } = await newPage(b)
    await go(page, '/references')
    await addPdf(page, /Choose files/)
    await page.getByText(/^Extracted$/).first().waitFor({ timeout: 60000 })
    await sleep(1200)
    await shot(page, 'sources')
    await context.close()
  },
  async draft(b) {
    const { context, page } = await newPage(b)
    await go(page, '/editor')
    // Optional: stream a real section until ~200 chars.
    try {
      await page.getByText('Methods', { exact: true }).first().click({ timeout: 3000 })
      await sleep(600)
      await page.getByRole('button', { name: /^Generate$/ }).first().click({ timeout: 3000 })
      await page.waitForFunction(
        () => (document.querySelector('main, body').innerText || '').includes('Writing…'),
        null,
        { timeout: 15000 },
      )
      await sleep(7000)
    } catch (e) {
      console.log('draft: static fallback', e.message.split('\n')[0])
    }
    await shot(page, 'draft')
    await context.close()
  },
  async humanize(b, review) {
    const { context, page } = await newPage(b, { extra: HUMANIZE_WRITER })
    await go(page, '/humanize')
    await addPdf(page, /Add documents/)
    await page.getByText(/1 selected|selected/i).first().waitFor({ timeout: 60000 })
    await sleep(800)
    await page.getByRole('button', { name: /Light/ }).first().click().catch(() => {})
    if (review) await page.getByText(/Manual review/).first().click()
    const run = page.locator('button:not(nav button)').filter({ hasText: /^Humanize/ }).last()
    await run.click()
    await page.getByRole('button', { name: /^Cancel$/ }).waitFor({ timeout: 20000 }).catch(() => {})
    await page.getByRole('button', { name: /^Cancel$/ }).waitFor({ state: 'detached', timeout: 240000 })
    await sleep(1200)
    await sleep(5000) // let the finished-page flash pass
    if (review) {
      await page.getByRole('button', { name: /^Review/ }).first().click()
      await sleep(1500)
    } else {
      // Put the run button near the top, so the finished card and the start of the result show.
      await page.evaluate(() => {
        const run = Array.from(document.querySelectorAll('button')).find((x) => !x.closest('nav') && /^Humanize/.test(x.textContent.trim()))
        const sc = Array.from(document.querySelectorAll('*')).find((e) => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY))
        if (run && sc) sc.scrollTop += run.getBoundingClientRect().top - sc.getBoundingClientRect().top - 24
      })
      await sleep(500)
    }
    await shot(page, review ? 'humanize-review' : 'humanize')
    await context.close()
  },
  async 'humanize-review'(b) {
    return SHOTS.humanize(b, true)
  },
  async settings(b) {
    const { context, page } = await newPage(b)
    await go(page, '/settings')
    // Scroll the Models card to the top so its file names, model files and engine lines show.
    await page.evaluate(() => {
      const h = Array.from(document.querySelectorAll('h2')).find((x) => x.textContent.trim() === 'Models')
      const sc = Array.from(document.querySelectorAll('*')).find((e) => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY))
      if (h && sc) sc.scrollTop += h.getBoundingClientRect().top - sc.getBoundingClientRect().top - 40
    })
    await sleep(500)
    await shot(page, 'settings')
    await context.close()
  },
}

;(async () => {
  const browser = await webkit.launch({
    executablePath: process.env.HOME + '/Library/Caches/ms-playwright/webkit-2227/pw_run.sh',
    headless: true,
  })
  const want = process.argv.slice(2)
  const names = want.length ? want : ['hero-chat', 'wizard', 'sources', 'draft', 'humanize', 'humanize-review', 'settings', 'night']
  for (const n of names) {
    try {
      await SHOTS[n](browser)
    } catch (e) {
      console.error('FAILED', n, e.message.split('\n')[0])
    }
  }
  await browser.close()
})()
