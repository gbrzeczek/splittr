import { addPlaceholder, createGroup, expect, expectSynced, quickAdd, readLinkFromSheet, test } from '../support/fixtures'

// The read-only guest view works without an account and stops working as
// soon as the link is turned off.
test('guest link: read-only view, then revoked', async ({ newUser, freshContext }) => {
  const { page } = await newUser('Ana')
  const group = await createGroup(page, 'Berlin')
  await addPlaceholder(page, group, 'Ola')
  await page.goto(`${group}/expenses`)
  await quickAdd(page, 'Hostel', '80')
  await expectSynced(page)

  await page.goto(`${group}/more`)
  await page.getByRole('button', { name: 'Create guest link' }).click()
  const link = await readLinkFromSheet(page, 'Guest link')
  const token = new URL(link).pathname.split('/').pop()!

  const guest = await (await freshContext()).newPage()
  await guest.goto(link)
  await expect(guest.getByRole('heading', { name: 'Berlin', level: 1 })).toBeVisible()
  await expect(guest.getByText(/^View only/)).toBeVisible()
  await expect(guest.getByRole('main')).toContainText('Hostel')
  await expect(guest.getByRole('button', { name: 'Add expense' })).toHaveCount(0)
  await guest.getByRole('link', { name: 'Balances' }).click()
  await expect(guest.getByRole('main')).toContainText('$40.00')
  // No session cookie in this context: the guest has no account.
  expect((await guest.request.get('/api/me')).status()).toBe(401)

  await page.getByRole('button', { name: 'Turn off guest link' }).click()
  await expect(page.getByText('Guest link turned off')).toBeVisible()

  expect((await guest.request.get(`/api/guest/${token}/`)).status()).toBe(404)
  await guest.reload()
  await expect(guest.getByText('This link no longer works')).toBeVisible()
  await expect(guest.getByText('Hostel')).toHaveCount(0)
})
