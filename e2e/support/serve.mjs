// Starts the production binary for the e2e suite (Playwright webServer):
// a throwaway SQLite database and media dir, open registration, and an
// in-process stand-in for the Frankfurter FX API. No OCR, no Web Push.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FX_RATES, PORT } from './env.mjs'

const bin = fileURLToPath(new URL('../../backend/bin/splittr', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'splittr-e2e-'))

const fx = createServer((req, res) => {
  if (!req.url?.startsWith('/latest')) {
    res.writeHead(404).end()
    return
  }
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ amount: 1, base: 'EUR', date: '2026-12-01', rates: FX_RATES }))
})
fx.listen(0, '127.0.0.1', () => {
  const { port } = /** @type {import('node:net').AddressInfo} */ (fx.address())
  const app = spawn(bin, [], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      PATH: process.env.PATH,
      SPLITTR_ADDR: `127.0.0.1:${PORT}`,
      SPLITTR_BASE_URL: `http://localhost:${PORT}`,
      SPLITTR_DB_PATH: join(dir, 'splittr.db'),
      SPLITTR_MEDIA_DIR: join(dir, 'media'),
      SPLITTR_REGISTRATION_MODE: 'open',
      SPLITTR_FX_URL: `http://127.0.0.1:${port}`,
      // Each test context sends its own client IP, so the per-IP auth rate
      // limits apply per test instead of to the whole parallel suite.
      SPLITTR_CLIENT_IP_HEADER: 'X-E2E-Client-IP',
    },
  })
  const stop = () => app.kill('SIGTERM')
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  app.on('exit', (code) => {
    fx.close()
    rmSync(dir, { recursive: true, force: true })
    process.exit(code ?? 0)
  })
})
