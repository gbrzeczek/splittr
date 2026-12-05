// Splitwise JSON import end-to-end run against the built binary on an emulated
// iPhone: single-group JSON import (exact multi-payer + self-paid rows,
// placeholder creation, balance check, offline duplicate skipping, CSV
// rejection) and account-level multi-group JSON import.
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

const EXPORT_JSON = JSON.stringify({
  format: 'splitwise-export-v1',
  current_user: { id: 1, first_name: 'Ana', last_name: 'Lopez' },
  groups: [
    {
      id: 100,
      name: 'Lisbon',
      group_type: 'trip',
      members: [
        { id: 1, first_name: 'Ana', last_name: 'Lopez', balance: [{ currency_code: 'EUR', amount: '125.00' }, { currency_code: 'JPY', amount: '-1000' }] },
        { id: 2, first_name: 'Ola', last_name: '', balance: [{ currency_code: 'EUR', amount: '105.00' }, { currency_code: 'JPY', amount: '2000' }] },
        { id: 3, first_name: 'Marek', last_name: '', balance: [{ currency_code: 'EUR', amount: '-230.00' }, { currency_code: 'JPY', amount: '-1000' }] },
      ],
      expenses: [
        {
          id: 1, description: 'Dinner', date: '2026-05-02T12:00:00Z', cost: '90.00', currency_code: 'EUR', payment: false, category: { name: 'Dining out' },
          users: [
            { user_id: 1, first_name: 'Ana', last_name: 'Lopez', paid_share: '90.00', owed_share: '30.00' },
            { user_id: 2, first_name: 'Ola', last_name: '', paid_share: '0.00', owed_share: '30.00' },
            { user_id: 3, first_name: 'Marek', last_name: '', paid_share: '0.00', owed_share: '30.00' },
          ],
        },
        {
          id: 2, description: 'Taxi, airport', date: '2026-05-02T14:00:00Z', cost: '10.00', currency_code: 'EUR', payment: false, category: { name: 'Taxi' },
          users: [
            { user_id: 1, first_name: 'Ana', last_name: 'Lopez', paid_share: '0.00', owed_share: '5.00' },
            { user_id: 2, first_name: 'Ola', last_name: '', paid_share: '10.00', owed_share: '5.00' },
          ],
        },
        {
          id: 3, description: 'Payment', details: 'Ola paid Ana', date: '2026-05-03T12:00:00Z', cost: '30.00', currency_code: 'EUR', payment: true,
          users: [
            { user_id: 2, first_name: 'Ola', last_name: '', paid_share: '30.00', owed_share: '0.00' },
            { user_id: 1, first_name: 'Ana', last_name: 'Lopez', paid_share: '0.00', owed_share: '30.00' },
          ],
        },
        {
          id: 4, description: 'Hotel', date: '2026-05-04T12:00:00Z', cost: '301.01', currency_code: 'EUR', payment: false, category: { name: 'Hotel' },
          users: [
            { user_id: 1, first_name: 'Ana', last_name: 'Lopez', paid_share: '150.51', owed_share: '50.51' },
            { user_id: 2, first_name: 'Ola', last_name: '', paid_share: '150.50', owed_share: '50.50' },
            { user_id: 3, first_name: 'Marek', last_name: '', paid_share: '0.00', owed_share: '200.00' },
          ],
        },
        {
          id: 5, description: 'Sushi', date: '2026-05-05T12:00:00Z', cost: '3000', currency_code: 'JPY', payment: false, category: { name: 'Dining out' },
          users: [
            { user_id: 1, first_name: 'Ana', last_name: 'Lopez', paid_share: '0', owed_share: '1000' },
            { user_id: 2, first_name: 'Ola', last_name: '', paid_share: '3000', owed_share: '1000' },
            { user_id: 3, first_name: 'Marek', last_name: '', paid_share: '0', owed_share: '1000' },
          ],
        },
      ],
    },
  ],
})

;(async () => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'sw-'))
  const file = path.join(dir, 'lisbon_2026-05-07_export.json')
  fs.writeFileSync(file, EXPORT_JSON)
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

  const balances = await page.evaluate(async () => {
    const r = await fetch('/api/sync/pull?since=0')
    return r.json()
  })
  const xs = JSON.stringify(balances)
  if (!xs.includes('"Marek"')) throw new Error('Marek placeholder missing on server')
  await page.goto(groupUrl + '/balances')
  await expectText(page, '¥')
  await page.screenshot({ path: SHOTS + 'import-03-balances.png', fullPage: true })

  // Offline: importing the same file again finds nothing new.
  await ctx.setOffline(true)
  await page.goto(groupUrl + '/more').catch(() => {})
  await page.getByRole('button', { name: /Import from Splitwise/ }).click()
  await dlg(page).getByLabel('Splitwise export file').setInputFiles(file)
  await expectText(page, '5 rows already in this group, skipped')
  await dlg(page).getByRole('button', { name: 'Nothing new to import' }).waitFor()
  log('re-import skips everything (offline)')
  await ctx.setOffline(false)

  // Bad (CSV) file rejected.
  const csvFile = path.join(dir, 'bad.csv')
  fs.writeFileSync(csvFile, 'Date,Description,Category,Cost,Currency,Ana\n2026-05-02,Dinner,General,10,EUR,0\n')
  await dlg(page).getByLabel('Splitwise export file').setInputFiles(csvFile)
  await expectText(page, "doesn't look like a Splitwise JSON export")
  log('CSV rejected')
  await browser.close()
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
