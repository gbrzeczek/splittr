// Phase 4 end-to-end run against the built binary on an emulated iPhone:
// summaries, trip intelligence, private budget, charts (light and dark),
// CSV and PNG exports (also offline), notification settings, guest charts
// and a multi-currency group.
// Run: make build; node e2e/fxstub.cjs &
// eval "$(backend/bin/splittr vapid-keys | sed 's/^/export /')"
// SPLITTR_BASE_URL=http://localhost:8080 SPLITTR_FX_URL=http://localhost:8099 backend/bin/splittr &
// node e2e/phase4.cjs   (screenshots and exports go to $SHOTS_DIR)
const { chromium, devices } = require('playwright')
const fs = require('fs')
const BASE = 'http://localhost:8080'
const SHOTS = process.env.SHOTS_DIR ? process.env.SHOTS_DIR + '/' : require('os').tmpdir() + '/'
const log = (...a) => console.log('•', ...a)
const iso = (offset) => {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
async function expectText(page, text, timeout = 8000) {
  await page.getByText(text, { exact: false }).first().waitFor({ timeout })
}
async function expectNoText(page, text) {
  if (await page.getByText(text, { exact: false }).count()) throw new Error(`unexpected text: ${text}`)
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
async function key(page, digits) {
  for (const d of digits) {
    if (d === '.') await page.getByRole('button', { name: 'Decimal separator' }).click()
    else await page.getByRole('group', { name: 'Amount keypad' }).getByRole('button', { name: d, exact: true }).click()
  }
}
const dlg = (page) => page.getByRole('dialog')
async function quickAdd(page, { title, amount, category, date }) {
  await page.getByRole('button', { name: 'Add expense' }).click()
  await dlg(page).waitFor()
  await page.getByLabel('What was it for?').fill(title)
  await key(page, amount)
  if (category) {
    await dlg(page).getByRole('button', { name: /^Category/ }).click()
    await dlg(page).getByRole('radio', { name: category }).click()
  }
  if (date) {
    await dlg(page).getByRole('button', { name: /^Date/ }).click()
    if (date === 'Yesterday') await dlg(page).getByRole('button', { name: 'Yesterday' }).click()
    else {
      await dlg(page).getByLabel('Date').fill(date)
      await dlg(page).getByRole('button', { name: 'Done' }).click()
    }
  }
  await dlg(page).getByRole('button', { name: 'Add expense' }).click()
  await dlg(page).waitFor({ state: 'detached' })
}
async function heroText(page) {
  return (await page.getByRole('region', { name: 'Spent by me' }).innerText()).replace(/\s+/g, ' ')
}
async function setTheme(page, groupUrl, theme) {
  await page.goto(groupUrl + '/more')
  await page.getByRole('radiogroup', { name: 'Appearance' }).getByRole('radio', { name: theme }).click()
}

;(async () => {
  const browser = await chromium.launch()
  // Reduced motion: charts don't animate, so screenshots are stable.
  const ctx = await browser.newContext({ ...devices['iPhone 13'], acceptDownloads: true, reducedMotion: 'reduce' })
  // Headless Chromium reports notification permission as "denied" up front.
  // Stand in for a real phone: "default" until asked, then the answer
  // (denied here), remembered across reloads.
  const fakePermission = (answer) => {
    const key = 'e2e.notificationPermission'
    Object.defineProperty(Notification, 'permission', { configurable: true, get: () => localStorage.getItem(key) || 'default' })
    Notification.requestPermission = async () => {
      localStorage.setItem(key, answer)
      return answer
    }
  }
  await ctx.addInitScript(fakePermission, 'denied')
  const page = await ctx.newPage()
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message))
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && console.log('CONSOLE', m.text()))

  const cfg = await (await fetch(BASE + '/api/health')).json()
  if (!cfg.ok) throw new Error('server not up')

  const signup = async (p, name) => {
    const u = name.toLowerCase() + Date.now().toString(36)
    await p.goto(BASE + '/sign-up')
    await p.getByLabel('Username', { exact: true }).fill(u)
    await p.getByLabel('Password', { exact: true }).fill('correct horse battery')
    await p.getByLabel('Your name (optional)').fill(name)
    await p.getByRole('button', { name: 'Create account' }).click()
    await p.getByRole('heading', { name: 'Groups', exact: true }).waitFor()
    return u
  }
  log('signed up', await signup(page, 'Ana'))
  const push = await page.evaluate(async () => (await fetch('/api/push/config')).json())
  if (!push.enabled || !push.public_key) throw new Error('push config: ' + JSON.stringify(push))
  log('push enabled on the server')

  // Notifications are offered with a card; the browser prompt only follows
  // "Turn on". "Not now" is remembered on the device.
  const offer = (p) => p.getByRole('region', { name: 'Notifications' })
  await offer(page).waitFor()
  await page.screenshot({ path: SHOTS + 'p4-00-notification-offer.png' })
  const otherCtx = await browser.newContext({ ...devices['iPhone 13'] })
  await otherCtx.addInitScript(fakePermission, 'denied')
  const other = await otherCtx.newPage()
  await signup(other, 'Ola')
  await offer(other).getByRole('button', { name: 'Not now' }).click()
  await other.reload()
  await other.getByRole('heading', { name: 'Groups', exact: true }).waitFor()
  await other.waitForTimeout(500)
  if (await offer(other).count()) throw new Error('offer shown again after Not now')
  await other.context().close()
  // Headless Chromium denies the permission request.
  await offer(page).getByRole('button', { name: 'Turn on' }).click()
  await expectText(page, 'Notifications are blocked')
  await offer(page).waitFor({ state: 'detached' })
  log('notification offer ok')

  // A trip that started two days ago (today is Day 3 of 7).
  await page.getByRole('button', { name: 'New group' }).click()
  await page.getByLabel('Group name').fill('Lisbon')
  await dlg(page).getByRole('radio', { name: 'Trip' }).click()
  await dlg(page).getByLabel('Start date').fill(iso(-2))
  await dlg(page).getByLabel('End date').fill(iso(4))
  await page.getByRole('button', { name: 'Create group' }).click()
  await page.getByRole('heading', { name: 'Lisbon', level: 1 }).waitFor()
  await expectText(page, 'Day 3 of 7')
  const groupUrl = page.url().replace(/\/expenses$/, '')
  for (const n of ['Ola', 'Marek']) {
    await page.goto(groupUrl + '/more')
    await page.getByRole('button', { name: 'Add a person' }).click()
    await page.getByLabel('Their name').fill(n)
    await page.getByRole('button', { name: 'Add person' }).click()
    await dlg(page).waitFor({ state: 'detached' })
  }
  await waitOutbox(page)
  log('trip with placeholders')

  // Expenses on trip days 3 and 2, and one booked before the trip.
  await page.goto(groupUrl + '/expenses')
  await quickAdd(page, { title: 'Dinner', amount: '48', category: 'Food' })
  await quickAdd(page, { title: 'Taxi', amount: '12', category: 'Transport', date: 'Yesterday' })
  await quickAdd(page, { title: 'Flight', amount: '90', category: 'Transport', date: iso(-5) })
  await waitOutbox(page)
  await expectText(page, 'Day 3 ·')
  await expectText(page, 'Day 2 ·')
  await expectText(page, 'Outside trip dates')
  let hero = await heroText(page)
  if (!hero.includes('$50.00') || !hero.includes('$16.67 / DAY')) throw new Error('hero: ' + hero)
  log('hero + trip-day feed ok:', hero)

  // Private budget: over budget shows in the caption.
  await page.getByRole('button', { name: 'Set a private budget' }).click()
  await dlg(page).getByLabel('Budget in USD').fill('40')
  await dlg(page).getByRole('button', { name: 'Save budget' }).click()
  await dlg(page).waitFor({ state: 'detached' })
  await expectText(page, '$10.00 over your private $40.00 budget')
  await waitOutbox(page)
  await page.screenshot({ path: SHOTS + 'p4-01-feed-light.png' })
  log('budget ok')

  // A payment is never spending.
  await page.getByRole('link', { name: 'Balances' }).click()
  await page.getByRole('button', { name: 'Record payment from Ola to You in USD' }).click()
  await dlg(page).getByRole('button', { name: 'Record payment' }).click()
  await expectText(page, 'Settlement recorded')
  await waitOutbox(page)
  await page.getByRole('link', { name: 'Expenses' }).click()
  hero = await heroText(page)
  if (!hero.includes('$50.00')) throw new Error('payment counted as spending: ' + hero)
  log('payments excluded from spending')

  // Charts and summaries.
  await page.getByRole('link', { name: 'Charts' }).click()
  await expectText(page, 'Total spent')
  const summary = (await page.getByRole('region', { name: 'By category' }).innerText()).replace(/\s+/g, ' ')
  if (!summary.includes('Transport') || !summary.includes('$102.00') || !summary.includes('68%')) throw new Error('by category: ' + summary)
  await expectText(page, 'Per day')
  await page.locator('.recharts-surface').first().waitFor()
  await page.screenshot({ path: SHOTS + 'p4-02-charts-light.png' })
  await page.screenshot({ path: SHOTS + 'p4-03-charts-light-full.png', fullPage: true })
  const perPerson = page.getByRole('region', { name: 'By person' })
  await perPerson.getByRole('button', { name: 'Show as table' }).click()
  await perPerson.getByText('Paid $150.00').waitFor()
  log('charts ok')

  // Dark mode screenshots.
  await setTheme(page, groupUrl, 'Dark')
  await page.goto(groupUrl + '/charts')
  await page.locator('.recharts-surface').first().waitFor()
  await page.waitForTimeout(600)
  await page.screenshot({ path: SHOTS + 'p4-04-charts-dark.png' })
  await page.screenshot({ path: SHOTS + 'p4-05-charts-dark-full.png', fullPage: true })
  await page.goto(groupUrl + '/expenses')
  await page.getByRole('region', { name: 'Spent by me' }).waitFor()
  await page.screenshot({ path: SHOTS + 'p4-06-feed-dark.png' })
  await page.goto(groupUrl + '/more')
  await page.getByRole('switch', { name: 'Notify me about this group' }).evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await page.screenshot({ path: SHOTS + 'p4-07-more-dark.png' })
  log('dark mode screenshots')

  // PNG summary card (always light).
  await page.getByText('Summary card').click()
  const img = dlg(page).getByRole('img', { name: 'Summary card of Lisbon' })
  await img.waitFor({ timeout: 15000 })
  const size = await img.evaluate((el) => new Promise((r) => (el.complete ? r([el.naturalWidth, el.naturalHeight]) : (el.onload = () => r([el.naturalWidth, el.naturalHeight])))))
  if (size[0] !== 1080 || size[1] !== 1350) throw new Error('card size ' + size)
  await page.screenshot({ path: SHOTS + 'p4-08-card-sheet-dark.png' })
  const [pngDl] = await Promise.all([page.waitForEvent('download'), dlg(page).getByRole('button', { name: /Save image|Share/ }).last().click()])
  if (!/^splittr-lisbon-\d{4}-\d{2}-\d{2}\.png$/.test(pngDl.suggestedFilename())) throw new Error('png name ' + pngDl.suggestedFilename())
  await pngDl.saveAs(SHOTS + 'p4-09-summary-card.png')
  await page.keyboard.press('Escape')
  await dlg(page).waitFor({ state: 'detached' })
  log('summary card ok', size)
  await setTheme(page, groupUrl, 'Light')

  // Offline: add an expense, summaries/charts update, and CSV still exports.
  await page.goto(groupUrl + '/expenses')
  await page.getByRole('region', { name: 'Spent by me' }).waitFor()
  await ctx.setOffline(true)
  await quickAdd(page, { title: 'Coffee', amount: '6', category: 'Food' })
  await expectText(page, 'Offline · 1 queued')
  hero = await heroText(page)
  if (!hero.includes('$52.00')) throw new Error('offline hero: ' + hero)
  await page.getByRole('link', { name: 'Charts' }).click()
  await expectText(page, '$156.00')
  await page.getByRole('link', { name: 'More' }).click()
  const [csvDl] = await Promise.all([page.waitForEvent('download'), page.getByText('Spreadsheet (CSV)').click()])
  const csv = fs.readFileSync(await csvDl.path(), 'utf8')
  fs.writeFileSync(SHOTS + 'p4-10-export.csv', csv)
  for (const s of ['Dinner,Food,48.00,USD', 'Coffee', 'Ana paid,Ana share', '\r\nPayments\r\n', 'Ola,Ana,']) {
    if (!csv.includes(s)) throw new Error('csv misses ' + JSON.stringify(s) + '\n' + csv)
  }
  log('offline expense + CSV export ok')
  await ctx.setOffline(false)
  await waitOutbox(page, 0, 30000)

  // Notifications: per-device switch on Account, per-group mute in More.
  await page.goto(BASE + '/account')
  const devSwitch = page.getByRole('switch', { name: 'Notifications on this device' })
  await devSwitch.waitFor()
  await page.getByRole('switch', { name: 'Notifications on this device' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: SHOTS + 'p4-11-account-notifications.png' })
  await page.goto(groupUrl + '/more')
  const mute = page.getByRole('switch', { name: 'Notify me about this group' })
  if ((await mute.getAttribute('aria-checked')) !== 'true') throw new Error('group should notify by default')
  await mute.click()
  await waitOutbox(page)
  const prefs = await page.evaluate(async (gid) => {
    const p = await (await fetch('/api/sync/pull?since=0')).json()
    return { prefs: p.member_prefs.find((x) => x.group_id === gid), member: p.members.find((m) => m.group_id === gid) }
  }, groupUrl.split('/').pop())
  if (prefs.prefs?.push_muted !== true || prefs.prefs?.personal_budget_minor !== 4000 || 'personal_budget_minor' in prefs.member) throw new Error('member prefs: ' + JSON.stringify(prefs))
  log('group mute + budget synced (private to me)')

  // Guest view gets charts without "me".
  await page.getByRole('button', { name: 'Create guest link' }).click()
  const url = await dlg(page).getByLabel('Guest link').inputValue()
  await page.keyboard.press('Escape')
  const guest = await (await browser.newContext({ ...devices['iPhone 13'] })).newPage()
  await guest.goto(url)
  await expectText(guest, 'Day 3 ·')
  await guest.getByRole('link', { name: 'Charts' }).click()
  await expectText(guest, 'Total spent')
  await expectNoText(guest, 'Spent by me')
  await expectNoText(guest, 'budget')
  await guest.screenshot({ path: SHOTS + 'p4-12-guest-charts.png' })
  log('guest charts ok')

  // Two currencies: summaries and charts keep them apart.
  await page.goto(groupUrl + '/more')
  await page.getByRole('button', { name: /Name, kind, currency/ }).click()
  await dlg(page).getByLabel('Default currency').selectOption('EUR')
  await dlg(page).getByRole('button', { name: 'Save' }).click()
  await dlg(page).waitFor({ state: 'detached' })
  await page.goto(groupUrl + '/expenses')
  await quickAdd(page, { title: 'Tram', amount: '9', category: 'Transport' })
  await waitOutbox(page)
  hero = await heroText(page)
  if (!hero.includes('€3.00') || !hero.includes('$52.00') || !hero.includes('in USD')) throw new Error('two-currency hero: ' + hero)
  await page.getByRole('link', { name: 'Charts' }).click()
  const cur = page.getByRole('radiogroup', { name: 'Currency' })
  await cur.getByRole('radio', { name: 'EUR' }).click()
  await expectText(page, '€9.00')
  await cur.getByRole('radio', { name: 'USD' }).click()
  await expectText(page, '$156.00')
  await page.screenshot({ path: SHOTS + 'p4-13-two-currencies.png' })
  log('multi-currency summaries ok')

  await browser.close()
})().catch((e) => {
  console.error('FAILED', e)
  process.exit(1)
})
