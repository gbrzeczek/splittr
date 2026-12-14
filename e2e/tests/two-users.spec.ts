import { addPlaceholder, createGroup, dialog, expect, expectSynced, expenseRow, quickAdd, readLinkFromSheet, renameExpense, serverState, test } from '../support/fixtures'

// Two people on two devices: joining by invite link and claiming a
// placeholder, live updates over SSE, and a last-write-wins conflict whose
// overwritten version stays in the history.
test('invite, claim a placeholder, live sync and an offline conflict', async ({ newUser }) => {
  const ana = await newUser('Ana')
  const ola = await newUser('Ola')

  const group = await createGroup(ana.page, 'Porto')
  await addPlaceholder(ana.page, group, 'Ola')
  await ana.page.goto(`${group}/expenses`)
  await quickAdd(ana.page, 'Dinner', '30')
  await expectSynced(ana.page)

  await ana.page.goto(`${group}/more`)
  await ana.page.getByRole('button', { name: 'Share invite link' }).click()
  const invite = await readLinkFromSheet(ana.page, 'Invite link')

  // Ola joins as the placeholder and takes over its share of Dinner.
  await ola.page.goto(invite)
  await ola.page.getByRole('radio', { name: 'Ola' }).check()
  await ola.page.getByRole('button', { name: 'Join as Ola' }).click()
  await expect(ola.page.getByRole('heading', { name: 'Porto', level: 1 })).toBeVisible()
  await expect(expenseRow(ola.page, 'Dinner')).toBeVisible()
  await ola.page.getByRole('link', { name: 'Balances' }).click()
  await expect(ola.page.getByRole('button', { name: 'Record payment from You to Ana in USD' })).toBeVisible()
  await expect(ola.page.getByRole('main')).toContainText('$15.00')

  const members = (await serverState(ana.page)).members.filter((m) => m.left_at === null)
  expect(members).toHaveLength(2)
  expect(members.every((m) => m.user_id !== null)).toBe(true)

  // A new expense by Ana shows up on Ola's open screen without a reload.
  await ola.page.getByRole('link', { name: 'Expenses' }).click()
  await ana.page.goto(`${group}/expenses`)
  await quickAdd(ana.page, 'Museum', '20')
  await expect(expenseRow(ola.page, 'Museum')).toBeVisible()

  // Ola edits offline while Ana edits the same expense online. Ola's write
  // arrives last and wins; Ana's version is kept in the history.
  await ola.context.setOffline(true)
  await renameExpense(ola.page, 'Museum', 'Museum tickets')
  await renameExpense(ana.page, 'Museum', 'Museum (Ana)')
  await expectSynced(ana.page)
  await ola.context.setOffline(false)
  await expect(ola.page.getByText('Ana edited this while you were offline')).toBeVisible({ timeout: 30_000 })
  await expectSynced(ola.page)
  await expect(expenseRow(ana.page, 'Museum tickets')).toBeVisible()

  const museum = (await serverState(ana.page)).expenses!.find((e) => e.title === 'Museum tickets')!
  const activity = await (await ana.page.request.get(`/api/groups/${museum.group_id}/activity`)).json()
  expect(JSON.stringify(activity)).toContain('Museum (Ana)')

  // The history is visible in the app too.
  await expenseRow(ana.page, 'Museum tickets').click()
  await dialog(ana.page).getByRole('button', { name: 'History' }).click()
  await expect(dialog(ana.page).getByText('Museum (Ana)').first()).toBeVisible()
})
