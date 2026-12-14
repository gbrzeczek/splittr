import { PASSWORD, addPlaceholder, createGroup, dialog, expect, expectSynced, quickAdd, serverState, test, uniqueName } from '../support/fixtures'

// The everyday path, start to finish, through the UI: sign up, make a group,
// add a friend without an account, Quick Add, check balances, settle up.
test('sign up, split an expense and settle up', async ({ page }) => {
  const username = uniqueName('ana')
  await page.goto('/sign-up')
  await page.getByLabel('Username', { exact: true }).fill(username)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByLabel('Your name (optional)').fill('Ana')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: 'Groups', exact: true })).toBeVisible()

  const group = await createGroup(page, 'Lisbon')
  await addPlaceholder(page, group, 'Ola')

  await page.goto(`${group}/expenses`)
  await quickAdd(page, 'Dinner', '48.10')
  await expect(page.getByRole('button', { name: /Dinner/ })).toBeVisible()
  await expectSynced(page)

  // The server recomputed and stored the same expense.
  const s = await serverState(page)
  const dinner = s.expenses?.find((e) => e.title === 'Dinner')
  expect(dinner).toMatchObject({ original_amount_minor: 4810, original_currency: 'USD', base_amount_minor: 4810, deleted_at: null })

  // Ola owes half (24.05) and the suggestion says so.
  await page.getByRole('link', { name: 'Balances' }).click()
  const settle = page.getByRole('button', { name: 'Record payment from Ola to You in USD' })
  await expect(settle).toBeVisible()
  await expect(page.getByRole('main')).toContainText('$24.05')

  await settle.click()
  await dialog(page).getByRole('button', { name: 'Record payment' }).click()
  await expect(page.getByText('Settlement recorded')).toBeVisible()
  await expect(settle).toBeHidden()
  await expectSynced(page)

  const after = await serverState(page)
  const ola = after.members.find((m) => m.display_name === 'Ola')!
  expect(after.settlements).toEqual([expect.objectContaining({ base_amount_minor: 2405, base_currency: 'USD', from_member_id: ola.id, deleted_at: null })])
})
