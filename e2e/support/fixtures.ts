import { randomBytes } from 'node:crypto'
import type { Expense, Group, Member, Settlement } from '../../frontend/src/db/types'
import { test as base, expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'

export { expect }

export const PASSWORD = 'correct horse battery staple'

/** A signed-in person with their own browser context (own cookies, IndexedDB, service worker). */
export interface User {
  name: string
  username: string
  context: BrowserContext
  page: Page
}

/** A fresh client IP per context: the server rate-limits auth per IP (see support/serve.mjs). */
function clientIp() {
  const b = randomBytes(3)
  return `10.${b[0]}.${b[1]}.${b[2]}`
}

export function uniqueName(prefix: string) {
  return `${prefix}${Date.now().toString(36)}${randomBytes(3).toString('hex')}`.toLowerCase()
}

export async function newContext(browser: Browser, contextOptions: object) {
  return browser.newContext({ ...contextOptions, extraHTTPHeaders: { 'X-E2E-Client-IP': clientIp() } })
}

/** Collects uncaught exceptions from every page of `context`. */
function watchErrors(context: BrowserContext, errors: string[]) {
  context.on('weberror', (e) => errors.push(`${e.page()?.url() ?? '?'}: ${e.error().stack ?? e.error().message}`))
}

/** Registers through the API (the UI sign-up is covered once, in core.spec.ts) and opens the app. */
export async function signUpViaApi(context: BrowserContext, name: string): Promise<User> {
  const username = uniqueName(name)
  const page = await context.newPage()
  const r = await page.request.post('/api/auth/register', {
    data: { username, password: PASSWORD, name, default_currency: 'USD' },
  })
  expect(r.ok(), await r.text()).toBe(true)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Groups', exact: true })).toBeVisible()
  return { name, username, context, page }
}

/**
 * Records every text field focused in `context` whose font size is under 16px:
 * iOS Safari zooms the page in on those (DESIGN.md §3). Every journey that
 * fills in a form checks its fields this way.
 */
async function watchSmallFields(context: BrowserContext, found: string[]) {
  await context.exposeBinding('__e2eSmallField', ({ page }, field: string) => {
    found.push(`${new URL(page.url()).pathname}: ${field}`)
  })
  await context.addInitScript(() => {
    const skip = new Set(['checkbox', 'radio', 'range', 'file', 'hidden', 'button', 'submit', 'reset', 'color'])
    document.addEventListener(
      'focusin',
      (e) => {
        const el = e.target
        if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) return
        if (el instanceof HTMLInputElement && skip.has(el.type)) return
        const size = parseFloat(getComputedStyle(el).fontSize)
        if (size >= 16) return
        const name = el.getAttribute('aria-label') ?? (el.labels?.[0]?.textContent?.trim() || el.name || el.tagName.toLowerCase())
        void (window as unknown as { __e2eSmallField: (f: string) => Promise<void> }).__e2eSmallField(`"${name}" is ${size}px`)
      },
      true,
    )
  })
}

type Fixtures = {
  /** Creates another signed-up user in a separate browser context. */
  newUser: (name: string) => Promise<User>
  /** A fresh browser context with the project's device settings and its own client IP. */
  freshContext: () => Promise<BrowserContext>
  /** Uncaught page errors; any makes the test fail. */
  pageErrors: string[]
  /** Focused fields under 16px; any makes the test fail. */
  smallFields: string[]
}

export const test = base.extend<Fixtures>({
  // The default context also gets its own client IP.
  extraHTTPHeaders: async ({}, use) => {
    await use({ 'X-E2E-Client-IP': clientIp() })
  },
  pageErrors: [
    async ({}, use) => {
      const errors: string[] = []
      await use(errors)
      expect(errors, 'uncaught errors in the app').toEqual([])
    },
    { auto: true },
  ],
  smallFields: [
    async ({}, use) => {
      const found: string[] = []
      await use(found)
      expect(found, 'focused fields under 16px (iOS zooms in on them)').toEqual([])
    },
    { auto: true },
  ],
  context: async ({ context, pageErrors, smallFields }, use) => {
    watchErrors(context, pageErrors)
    await watchSmallFields(context, smallFields)
    await use(context)
  },
  freshContext: async ({ browser, contextOptions, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, pageErrors, smallFields }, use) => {
    const made: BrowserContext[] = []
    await use(async () => {
      const c = await newContext(browser, { ...contextOptions, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor })
      watchErrors(c, pageErrors)
      await watchSmallFields(c, smallFields)
      made.push(c)
      return c
    })
    await Promise.all(made.map((c) => c.close()))
  },
  newUser: async ({ freshContext }, use) => {
    await use(async (name) => signUpViaApi(await freshContext(), name))
  },
})

/** Number of queued writes in the signed-in user's local outbox (IndexedDB). */
export async function outboxCount(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const dbs = await indexedDB.databases()
    const name = dbs.map((d) => d.name).find((n) => n?.startsWith('splittr-'))
    if (!name) return -1
    return new Promise<number>((resolve, reject) => {
      const open = indexedDB.open(name)
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const db = open.result
        const req = db.transaction('outbox', 'readonly').objectStore('outbox').count()
        req.onsuccess = () => {
          resolve(req.result)
          db.close()
        }
      }
    })
  })
}

/** Waits until every queued write has been pushed to the server. */
export async function expectSynced(page: Page, timeout = 20_000) {
  await expect.poll(() => outboxCount(page), { timeout, message: 'outbox drained' }).toBe(0)
}

interface PullResult {
  groups: Group[]
  members: Member[]
  expenses?: Expense[]
  settlements?: Settlement[]
}

/** The server's view of everything this user can see (a full pull). */
export async function serverState(page: Page) {
  const r = await page.request.get('/api/sync/pull?since=0')
  expect(r.ok()).toBe(true)
  return (await r.json()) as PullResult
}

/** Types an amount on the Quick Add keypad. */
export async function typeAmount(page: Page, digits: string) {
  const pad = page.getByRole('group', { name: 'Amount keypad' })
  for (const d of digits) {
    if (d === '.') await page.getByRole('button', { name: 'Decimal separator' }).click()
    else await pad.getByRole('button', { name: d, exact: true }).click()
  }
}

export function dialog(page: Page, name?: string | RegExp): Locator {
  return name ? page.getByRole('dialog', { name }) : page.getByRole('dialog')
}

/** Creates a group from the Groups screen and returns its base URL (/groups/:id). */
export async function createGroup(page: Page, name: string, currency?: string) {
  await page.goto('/')
  await page.getByRole('button', { name: 'New group' }).click()
  await page.getByLabel('Group name').fill(name)
  if (currency) await page.getByLabel('Default currency').selectOption(currency)
  await page.getByRole('button', { name: 'Create group' }).click()
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible()
  return new URL(page.url()).pathname.replace(/\/expenses$/, '')
}

/** Adds a placeholder member from the group's More tab. */
export async function addPlaceholder(page: Page, groupPath: string, name: string) {
  await page.goto(`${groupPath}/more`)
  await page.getByRole('button', { name: 'Add a person' }).click()
  await page.getByLabel('Their name').fill(name)
  await page.getByRole('button', { name: 'Add person' }).click()
  await expect(dialog(page)).toBeHidden()
}

/** Quick Add: title + keypad amount, everything else default. */
export async function quickAdd(page: Page, title: string, amount: string) {
  await page.getByRole('button', { name: 'Add expense' }).click()
  const sheet = dialog(page, 'New expense')
  await expect(sheet).toBeVisible()
  await page.getByLabel('What was it for?').fill(title)
  await typeAmount(page, amount)
  await sheet.getByRole('button', { name: 'Add expense' }).click()
  await expect(sheet).toBeHidden()
}

/** Waits until the service worker has precached the app shell and controls the page. */
export async function waitForServiceWorker(page: Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }))
    }
  })
}

/** A real touch swipe (touchstart → moves → touchend) across the middle of `target`. */
export async function swipe(page: Page, target: Locator, dx: number) {
  const box = await target.boundingBox()
  if (!box) throw new Error('swipe target is not visible')
  const y = box.y + box.height / 2
  const x0 = box.x + box.width / 2
  const cdp = await page.context().newCDPSession(page)
  const point = (x: number) => [{ x, y, id: 1, radiusX: 1, radiusY: 1, force: 1 }]
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(x0) })
  const steps = 8
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(x0 + (dx * i) / steps) })
  }
  // Hold before lifting, so Chromium sees no fling (a tap during a fling is
  // swallowed to stop it, as on a real phone).
  await page.waitForTimeout(150)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}

/** Taps a swipe action (e.g. "Delete Coffee") in the strip its row uncovered at the right edge. */
export async function tapRevealed(page: Page, name: string) {
  const action = page.getByRole('button', { name })
  await expect(action).toHaveAttribute('aria-hidden', 'false')
  const box = (await action.boundingBox())!
  // tap() waits for the row to stop moving and checks nothing covers the point.
  await action.tap({ position: { x: box.width - 44, y: box.height / 2 } })
}

/** Opens a dialog that ends in a share link (invite or guest) and returns the URL. */
export async function readLinkFromSheet(page: Page, label: string) {
  const field = dialog(page).getByLabel(label)
  await expect(field).toHaveValue(/^http/)
  const url = await field.inputValue()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toBeHidden()
  return url
}

/** Renames an expense through its detail sheet and the full editor. */
export async function renameExpense(page: Page, from: string, to: string) {
  await page.getByRole('button', { name: new RegExp(`^${from}\\b`) }).click()
  await dialog(page).getByRole('button', { name: 'Edit' }).click()
  await dialog(page).getByLabel('Title').fill(to)
  await dialog(page).getByRole('button', { name: 'Save' }).click()
  await expect(dialog(page)).toBeHidden()
}

export function expenseRow(page: Page, title: string) {
  return page.getByRole('button', { name: new RegExp(`^${title.replace(/[()]/g, '\\$&')}\\b`) })
}
