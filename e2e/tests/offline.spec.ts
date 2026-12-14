import { addPlaceholder, createGroup, dialog, expect, expectSynced, expenseRow, outboxCount, quickAdd, serverState, swipe, tapRevealed, test, waitForServiceWorker } from '../support/fixtures'

// Offline-first (AGENTS.md invariant 1): writes made with no network are
// queued locally, survive a reload (the service worker serves the app shell),
// and reach the server once the connection is back.
test('add, edit and delete offline, reload, then sync', async ({ newUser }) => {
  const { page, context } = await newUser('Ana')
  const group = await createGroup(page, 'Flat')
  await addPlaceholder(page, group, 'Ola')
  await page.goto(`${group}/expenses`)
  await quickAdd(page, 'Taxi', '10')
  await expectSynced(page)
  await waitForServiceWorker(page)

  await context.setOffline(true)
  const status = page.getByRole('status').filter({ hasText: 'Offline' })

  // Add: shown at once, marked as waiting to sync.
  await quickAdd(page, 'Groceries', '12.50')
  await quickAdd(page, 'Coffee', '4')
  const row = (title: string) => expenseRow(page, title)
  await expect(row('Groceries').getByRole('img', { name: 'Waiting to sync' })).toBeVisible()
  await expect(status).toHaveText('Offline · 2 queued')

  // Edit an expense that is already on the server.
  await row('Taxi').click()
  await dialog(page).getByRole('button', { name: 'Edit' }).click()
  await dialog(page).getByLabel('Title').fill('Taxi home')
  await dialog(page).getByRole('button', { name: 'Save' }).click()
  await expect(row('Taxi home')).toBeVisible()
  await expect(dialog(page)).toBeHidden()

  // Swipe to delete, Undo, then delete for real.
  await swipe(page, row('Coffee'), -150)
  await tapRevealed(page, 'Delete Coffee')
  await expect(row('Coffee')).toBeHidden()
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(row('Coffee')).toBeVisible()
  await swipe(page, row('Coffee'), -150)
  await tapRevealed(page, 'Delete Coffee')
  await expect(row('Coffee')).toBeHidden()

  const queued = await outboxCount(page)
  expect(queued).toBeGreaterThan(0)

  // Reload with no network: the shell comes from the service worker and the
  // data and queue from IndexedDB.
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Flat', level: 1 })).toBeVisible()
  await expect(row('Taxi home')).toBeVisible()
  await expect(row('Groceries').getByRole('img', { name: 'Waiting to sync' })).toBeVisible()
  await expect(row('Coffee')).toBeHidden()
  expect(await outboxCount(page)).toBe(queued)

  await context.setOffline(false)
  await expectSynced(page, 30_000)
  await expect(row('Groceries').getByRole('img', { name: 'Waiting to sync' })).toBeHidden()

  const s = await serverState(page)
  const byTitle = Object.fromEntries((s.expenses ?? []).map((e) => [e.title, e]))
  expect(Object.keys(byTitle).sort()).toEqual(['Coffee', 'Groceries', 'Taxi home'])
  expect(byTitle['Taxi home']).toMatchObject({ base_amount_minor: 1000, deleted_at: null })
  expect(byTitle['Groceries']).toMatchObject({ base_amount_minor: 1250, deleted_at: null })
  expect(byTitle['Coffee'].deleted_at).not.toBeNull()
})
