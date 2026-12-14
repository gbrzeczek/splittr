// Phase 3 end-to-end run against the built binary on an emulated iPhone.
// Run: make build; node e2e/fxstub.cjs &
// SPLITTR_BASE_URL=http://localhost:8080 SPLITTR_FX_URL=http://localhost:8099 backend/bin/splittr &
// node e2e/phase3.cjs   (Chromium + Playwright preinstalled; screenshots go to $SHOTS_DIR)
const { chromium, devices } = require('playwright')
const BASE = 'http://localhost:8080'
const SHOTS = process.env.SHOTS_DIR ? process.env.SHOTS_DIR + '/' : require('os').tmpdir() + '/'
const STEP = process.argv[2] || 'all'
const log = (...a) => console.log('•', ...a)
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
        const tx = r.result.transaction('outbox', 'readonly')
        const c = tx.objectStore('outbox').count()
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
async function signup(page, user, name) {
  await page.goto(BASE + '/sign-up')
  await page.getByLabel('Username', { exact: true }).fill(user)
  await page.getByLabel('Password', { exact: true }).fill('correct horse battery')
  await page.getByLabel('Your name (optional)').fill(name)
  await page.getByRole('button', { name: 'Create account' }).click()
  await page.getByRole('heading', { name: 'Groups', exact: true }).waitFor()
}
async function key(page, digits) {
  for (const d of digits) {
    if (d === '.') await page.getByRole('button', { name: 'Decimal separator' }).click()
    else await page.getByRole('group', { name: 'Amount keypad' }).getByRole('button', { name: d, exact: true }).click()
  }
}

;(async () => {
  const browser = await chromium.launch()
  const ctx = await browser.newContext({ ...devices['iPhone 13'] })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message))
  page.on('console', (m) => m.type() === 'error' && console.log('CONSOLE', m.text()))
  const u = 'ana' + Date.now().toString(36)
  await signup(page, u, 'Ana')
  log('signed up', u)

  await page.getByRole('button', { name: 'New group' }).click()
  await page.getByLabel('Group name').fill('Lisbon')
  await page.getByRole('button', { name: 'Create group' }).click()
  await page.getByRole('heading', { name: 'Lisbon', level: 1 }).waitFor()
  log('group created', page.url())
  const groupUrl = page.url().replace(/\/expenses$/, '')

  // Placeholders
  for (const n of ['Ola', 'Marek']) {
    await page.goto(groupUrl + '/more')
    await page.getByRole('button', { name: 'Add a person' }).click()
    await page.getByLabel('Their name').fill(n)
    await page.getByRole('button', { name: 'Add person' }).click()
    await page.getByRole('dialog').waitFor({ state: 'detached' })
  }
  await waitOutbox(page)
  log('placeholders added')

  // 1) Quick add, even split
  await page.goto(groupUrl + '/expenses')
  await page.getByRole('button', { name: 'Add expense' }).click()
  await page.getByRole('dialog', { name: 'New expense' }).waitFor()
  await page.getByLabel('What was it for?').fill('Dinner')
  await key(page, '48.10')
  await expectText(page, '3 people · $16.03–$16.04 each')
  await page.screenshot({ path: SHOTS + '01-quickadd.png' })
  await page.getByRole('dialog').getByRole('button', { name: 'Add expense' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await expectText(page, 'Dinner')
  await expectText(page, 'You paid $48.10')
  await waitOutbox(page)
  await page.screenshot({ path: SHOTS + '02-feed.png' })
  log('quick add ok')

  const dlg = () => page.getByRole('dialog')

  // 2) Payment details on my profile (shown to payers in suggestions)
  await page.goto(BASE + '/account')
  await page.getByRole('button', { name: /Add IBAN/ }).click()
  await dlg().getByLabel('Details').fill('PT50 0002 0123 1234 5678 9015 4')
  await dlg().getByRole('button', { name: 'Save' }).click()
  await expectText(page, 'Payment details saved')
  log('payment details saved')

  // 3) Multi-payer exact + percent split via the full editor
  await page.goto(groupUrl + '/expenses')
  await page.getByRole('button', { name: 'Add expense' }).click()
  await dlg().getByRole('button', { name: 'More options' }).click()
  await dlg().getByLabel('Title').fill('Hotel')
  await dlg().getByLabel('Amount (USD)').fill('300')
  await dlg().getByRole('button', { name: 'Paid by me, change' }).click()
  const paid = dlg().getByRole('region', { name: 'Paid by' })
  await paid.getByRole('button', { name: 'Paid by mode: Evenly' }).click()
  await paid.getByRole('menuitemradio', { name: 'Exact' }).click()
  await paid.getByLabel('Ana (you) amount (paid by)').fill('200')
  await paid.getByLabel('Ola amount (paid by)').fill('100')
  const split = dlg().getByRole('region', { name: 'Split' })
  await split.getByRole('button', { name: 'Split mode: Evenly' }).click()
  await split.getByRole('menuitemradio', { name: 'Percent' }).click()
  await split.getByLabel('Ana (you) percent (split)').fill('50')
  await split.getByLabel('Ola percent (split)').fill('25')
  await split.getByLabel('Marek percent (split)').fill('25')
  await page.screenshot({ path: SHOTS + '03-full-editor.png', fullPage: false })
  await dlg().getByRole('button', { name: 'Add expense' }).click()
  await dlg().waitFor({ state: 'detached' })
  await expectText(page, 'You and Ola paid $300.00')
  log('multi-payer exact/percent ok')

  // 4) Shares split, two payers evenly
  await page.getByRole('button', { name: 'Add expense' }).click()
  await dlg().getByRole('button', { name: 'More options' }).click()
  await dlg().getByLabel('Title').fill('Taxi')
  await dlg().getByLabel('Amount (USD)').fill('10')
  await dlg().getByRole('button', { name: 'Paid by me, change' }).click()
  await dlg().getByRole('region', { name: 'Paid by' }).getByLabel('Marek paid').check()
  const split2 = dlg().getByRole('region', { name: 'Split' })
  await split2.getByRole('button', { name: 'Split mode: Evenly' }).click()
  await split2.getByRole('menuitemradio', { name: 'Shares' }).click()
  await split2.getByLabel('Ana (you) shares (split)').fill('2')
  await split2.getByLabel('Ola shares (split)').fill('1')
  await split2.getByLabel('Marek shares (split)').fill('')
  await dlg().getByRole('button', { name: 'Add expense' }).click()
  await dlg().waitFor({ state: 'detached' })
  await page.getByRole('button', { name: /Taxi/ }).click()
  await expectText(page, '$6.67') // 2/3 of $10
  await page.screenshot({ path: SHOTS + '04-detail.png' })
  await page.keyboard.press('Escape')
  await dlg().waitFor({ state: 'detached' })
  log('shares ok')

  // 5) Foreign currency with an edited rate
  await page.getByRole('button', { name: 'Add expense' }).click()
  await page.getByLabel('What was it for?').fill('Museum')
  await key(page, '20')
  await dlg().getByRole('button', { name: 'Currency USD' }).click()
  await dlg().getByRole('radio', { name: /^EUR/ }).click()
  const rate = dlg().getByLabel('Exchange rate: 1 EUR in USD')
  for (let i = 0; (await rate.inputValue()) !== '1.0834'; i++) {
    if (i > 30) throw new Error('rate not auto-filled: ' + (await rate.inputValue()))
    await page.waitForTimeout(100)
  }
  await rate.fill('1.1')
  await expectText(page, '$22.00, locked on the expense')
  await dlg().getByRole('button', { name: 'Done' }).click()
  await dlg().getByRole('button', { name: 'Add expense' }).click()
  await dlg().waitFor({ state: 'detached' })
  await expectText(page, 'You paid €20.00 → $22.00')
  await waitOutbox(page)
  log('fx with edited rate ok')

  // 6) Delete + Undo
  await page.getByRole('button', { name: /Hotel/ }).click()
  await dlg().getByRole('button', { name: 'Delete expense' }).click()
  await expectText(page, 'Expense deleted')
  if (await page.getByRole('button', { name: /Hotel/ }).count()) throw new Error('hotel still listed')
  await page.getByRole('button', { name: 'Undo' }).click()
  await page.getByRole('button', { name: /Hotel/ }).waitFor()
  await waitOutbox(page)
  log('delete + undo ok')

  // 7) Settlement from a simplified-debt suggestion
  await page.getByRole('link', { name: 'Balances' }).click()
  await page.getByRole('button', { name: 'Copy IBAN' }).first().waitFor()
  await page.screenshot({ path: SHOTS + '05-balances.png' })
  await page.getByRole('button', { name: 'Record payment from Ola to You in USD' }).click()
  await dlg().getByRole('button', { name: 'Record payment' }).click()
  await expectText(page, 'Settlement recorded')
  await waitOutbox(page)
  if (await page.getByRole('button', { name: /Record payment from Ola to You/ }).count()) throw new Error('Ola still owes')
  log('settlement ok')

  // 8) Activity log entries
  await page.goto(groupUrl + '/activity')
  await expectText(page, 'deleted “Hotel”')
  await expectText(page, 'restored “Hotel”')
  await expectText(page, 'recorded a payment')
  await page.screenshot({ path: SHOTS + '06-activity.png' })
  log('activity ok')

  // 9) Offline expense with a photo, synced on reconnect
  await page.goto(groupUrl + '/expenses')
  await page.getByRole('heading', { name: 'Lisbon', level: 1 }).waitFor()
  await ctx.setOffline(true)
  await page.getByRole('button', { name: 'Add expense' }).click()
  await page.getByLabel('What was it for?').fill('Groceries')
  await key(page, '12')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64')
  await dlg().getByLabel('Attach receipt photo').setInputFiles({ name: 'r.png', mimeType: 'image/png', buffer: png })
  await expectText(page, '1 photo attached')
  await dlg().getByRole('button', { name: 'Add expense' }).click()
  await dlg().waitFor({ state: 'detached' })
  await expectText(page, 'Offline · 1 queued')
  await page.getByRole('img', { name: 'Waiting to sync' }).first().waitFor()
  await page.getByRole('img', { name: 'Has a photo' }).first().waitFor()
  await page.screenshot({ path: SHOTS + '07-offline.png' })
  await ctx.setOffline(false)
  await waitOutbox(page, 0, 30000)
  const end = Date.now() + 20000
  for (;;) {
    const r = await page.evaluate(async () => (await (await fetch('/api/sync/pull?since=0')).json()).attachments)
    if (r.length === 1) {
      const st = await page.evaluate(async (a) => (await fetch(`/api/groups/${a.group_id}/attachments/${a.id}`)).status, r[0])
      if (st !== 200) throw new Error('attachment not served: ' + st)
      break
    }
    if (Date.now() > end) throw new Error('attachment never uploaded')
    await page.waitForTimeout(500)
  }
  log('offline expense + attachment synced')

  // 10) Guest view shows expenses and balances
  await page.goto(groupUrl + '/more')
  await page.getByRole('button', { name: 'Create guest link' }).click()
  const url = await dlg().getByLabel('Guest link').inputValue()
  const guest = await (await browser.newContext({ ...devices['iPhone 13'] })).newPage()
  await guest.goto(url)
  await expectText(guest, 'View only')
  await expectText(guest, 'Groceries')
  await expectText(guest, 'Museum')
  await guest.getByRole('link', { name: 'Balances' }).click()
  await expectText(guest, 'Marek owes Ana')
  // Payment details (optional, added in step 2) are shown with copy.
  await guest.getByRole('button', { name: 'Copy IBAN of Ana' }).first().waitFor()
  await guest.screenshot({ path: SHOTS + '08-guest.png' })
  log('guest view ok')

  // 11) Change the group's currency: old expenses keep USD, new ones are
  // in EUR, so balances are shown per currency. Settle the EUR balance
  // with a payment made in USD at an exchange rate.
  await page.goto(groupUrl + '/more')
  await page.getByRole('button', { name: /Name, kind, currency/ }).click()
  await dlg().getByLabel('Default currency').selectOption('EUR')
  await expectText(page, 'Existing expenses and payments keep their currency')
  await dlg().getByRole('button', { name: 'Save' }).click()
  await dlg().waitFor({ state: 'detached' })
  await waitOutbox(page)
  await page.goto(groupUrl + '/expenses')
  await page.getByRole('button', { name: 'Add expense' }).click()
  await page.getByLabel('What was it for?').fill('Tram')
  await key(page, '9')
  await dlg().getByRole('button', { name: 'Add expense' }).click()
  await dlg().waitFor({ state: 'detached' })
  await waitOutbox(page)
  await page.getByRole('link', { name: 'Balances' }).click()
  await page.getByRole('button', { name: 'Record payment from Ola to You in EUR' }).waitFor()
  await page.getByRole('button', { name: 'Record payment from Ola to You in USD' }).waitFor()
  // Two currencies → two net lines on the card.
  await expectText(page, 'per currency')
  const eurRow = page.getByText('€3.00').first()
  await eurRow.waitFor()
  await page.screenshot({ path: SHOTS + '09-two-currencies.png' })
  await page.getByRole('button', { name: 'Record payment from Ola to You in EUR' }).click()
  await dlg().getByLabel('Paid in').selectOption('USD')
  await dlg().getByLabel(/Exchange rate: 1 USD in EUR/).fill('0.5')
  await dlg().getByLabel('Amount (USD)').fill('6')
  await expectText(page, 'Settles €3.00, locked on the payment')
  await page.screenshot({ path: SHOTS + '10-cross-currency-payment.png' })
  await dlg().getByRole('button', { name: 'Record payment' }).click()
  await expectText(page, 'Settlement recorded')
  await waitOutbox(page)
  await page.goto(groupUrl + '/expenses')
  await expectText(page, 'settles €3.00')
  log('currency change + cross-currency payment ok')

  await browser.close()
})().catch((e) => {
  console.error('FAILED', e)
  process.exit(1)
})
