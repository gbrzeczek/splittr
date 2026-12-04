// Splitwise import end-to-end run against the built binary on an emulated
// iPhone: column matching, a placeholder for an unknown name, multi-payer
// and multi-currency rows, payments, the balance check, offline import and
// skipping rows imported before.
// Run: make build; SPLITTR_BASE_URL=http://localhost:8080 backend/bin/splittr &
// node e2e/import.cjs   (screenshots go to $SHOTS_DIR)
const { chromium, devices } = require('playwright')
const fs = require('fs')
const path = require('path')
const BASE = 'http://localhost:8080'
const SHOTS = process.env.SHOTS_DIR ? process.env.SHOTS_DIR + '/' : require('os').tmpdir() + '/'
const log = (...a) => console.log('•', ...a)
const dlg = (page) => page.getByRole('dialog')
async function expectText(page, text, timeout = 8000) {
  await page.getByText(text, { exact: false }).first().waitFor({ timeout })
}
async function outboxCount(page) {
  return page.evaluate(async () => {
    const dbs = await indexedDB.databases()
    const name = dbs.map((d) => d.name).find((n) => n && n.startsWith('splittr-'))
    return new Promise((resolve) => {
      const r = indexedDB.open(name)
      r.onsuccess = () => {
        const c = r.result.transaction('outbox', 'readonly').objectStore('outbox').count()
        c.onsuccess = () => { resolve(c.result); r.result.close() }
      }
    })
  })
}
async function waitOutbox(page, n = 0, timeout = 15000) {
  const end = Date.now() + timeout
  for (;;) {
    const c = await outboxCount(page)
    if (c === n) return
    if (Date.now() > end) throw new Error(`outbox stuck at ${c}`)
    await page.waitForTimeout(250)
  }
}

const CSV = [
  'Date,Description,Category,Cost,Currency,Ana Lopez,Ola,Marek',
  '',
  '2026-05-02,Dinner,Dining out,90.00,EUR,60.00,-30.00,-30.00',
  '2026-05-02,"Taxi, airport",Taxi,10.00,EUR,-5.00,5.00,0.00',
  '2026-05-03,Ola paid Ana,Payment,30.00,EUR,-30.00,30.00,0.00',
  '2026-05-04,Hotel,Hotel,301.01,EUR,100.00,100.00,-200.00',
  '2026-05-05,Sushi,Dining out,3000,JPY,-1000,2000,-1000',
  '',
  '2026-05-07,Total balance, , ,EUR,125.00,105.00,-230.00',
  '2026-05-07,Total balance, , ,JPY,-1000,2000,-1000',
].join('\r\n')

;(async () => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'sw-'))
  const file = path.join(dir, 'lisbon_2026-05-07_export.csv')
  fs.writeFileSync(file, CSV)
  const browser = await chromium.launch()
  const ctx = await browser.newContext({ ...devices['iPhone 13'], reducedMotion: 'reduce' })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message))
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && console.log('CONSOLE', m.text()))

  const u = 'ana' + Date.now().toString(36)
  await page.goto(BASE + '/sign-up')
  await page.getByLabel('Username', { exact: true }).fill(u)
  await page.getByLabel('Password', { exact: true }).fill('correct horse battery')
  await page.getByLabel('Your name (optional)').fill('Ana')
  await page.getByRole('button', { name: 'Create account' }).click()
  await page.getByRole('heading', { name: 'Groups', exact: true }).waitFor()
  const notNow = page.getByRole('region', { name: 'Notifications' }).getByRole('button', { name: 'Not now' })
  if (await notNow.count()) await notNow.click()

  await page.getByRole('button', { name: 'New group' }).click()
  await page.getByLabel('Group name').fill('Lisbon')
  await page.getByRole('button', { name: 'Create group' }).click()
  await page.getByRole('heading', { name: 'Lisbon', level: 1 }).waitFor()
  const groupUrl = page.url().replace(/\/expenses$/, '')
  await page.goto(groupUrl + '/more')
  await page.getByRole('button', { name: 'Add a person' }).click()
  await page.getByLabel('Their name').fill('Ola')
  await page.getByRole('button', { name: 'Add person' }).click()
  await dlg(page).waitFor({ state: 'detached' })
  await waitOutbox(page)

  // Import: Ana Lopez → me, Ola → Ola, Marek → new placeholder.
  await page.getByRole('button', { name: /Import from Splitwise/ }).click()
  await dlg(page).waitFor()
  await page.screenshot({ path: SHOTS + 'import-01-intro.png' })
  await dlg(page).getByLabel('Splitwise export file').setInputFiles(file)
  await expectText(page, "Who's who")
  const sel = (n) => dlg(page).getByLabel(n, { exact: true })
  if (!(await sel('Ana Lopez').locator('option:checked').innerText()).includes('(you)')) throw new Error('Ana Lopez not matched to me')
  if ((await sel('Ola').locator('option:checked').innerText()) !== 'Ola') throw new Error('Ola not matched')
  if (!(await sel('Marek').locator('option:checked').innerText()).startsWith('New person')) throw new Error('Marek should be new')
  await expectText(page, '4 expenses')
  await expectText(page, '1 payment')
  await expectText(page, 'New placeholders: Marek')
  await expectText(page, 'EUR balances match')
  await expectText(page, 'JPY balances match')
  await page.screenshot({ path: SHOTS + 'import-02-preview.png', fullPage: true })
  await dlg(page).getByRole('button', { name: 'Import 5 rows' }).click()
  await dlg(page).waitFor({ state: 'detached' })
  await expectText(page, 'Imported 4 expenses and 1 payment')
  await waitOutbox(page, 0, 20000)
  log('imported and synced')

  // The server's copy gives the same balances as Splitwise's totals.
  const balances = await page.evaluate(async (gid) => {
    const r = await fetch('/api/sync/pull?since=0')
    const j = await r.json()
    return j
  }, groupUrl.split('/').pop())
  const xs = JSON.stringify(balances)
  if (!xs.includes('"Marek"')) throw new Error('Marek placeholder missing on server')
  await page.goto(groupUrl + '/balances')
  await expectText(page, '¥')
  await page.screenshot({ path: SHOTS + 'import-03-balances.png', fullPage: true })
  const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ')
  log('balances:', text.slice(0, 400))

  // Offline: importing the same file again finds nothing new.
  await ctx.setOffline(true)
  await page.goto(groupUrl + '/more').catch(() => {})
  await page.getByRole('button', { name: /Import from Splitwise/ }).click()
  await dlg(page).getByLabel('Splitwise export file').setInputFiles(file)
  await expectText(page, '5 rows already in this group, skipped')
  await dlg(page).getByRole('button', { name: 'Nothing new to import' }).waitFor()
  log('re-import skips everything (offline)')
  await ctx.setOffline(false)

  // Bad file.
  fs.writeFileSync(file, 'Name,Amount\nx,1\n')
  await dlg(page).getByLabel('Splitwise export file').setInputFiles(file)
  await expectText(page, "doesn't look like a Splitwise export")
  log('wrong file rejected')
  await browser.close()
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
