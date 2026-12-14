import { FX_RATES } from '../support/env.mjs'
import { addPlaceholder, createGroup, dialog, expect, expectSynced, quickAdd, serverState, test, typeAmount } from '../support/fixtures'

// Multi-currency: the rate is auto-filled from the server's cached ECB table
// (served here by the FX stub) and locked on the expense; after the group
// currency changes, balances are kept per currency and never converted.
test('foreign-currency expense and per-currency balances', async ({ newUser }) => {
  const { page } = await newUser('Ana')
  const group = await createGroup(page, 'Rome')
  await addPlaceholder(page, group, 'Ola')
  await page.goto(`${group}/expenses`)

  await page.getByRole('button', { name: 'Add expense' }).click()
  const sheet = dialog(page, 'New expense')
  await page.getByLabel('What was it for?').fill('Museum')
  await typeAmount(page, '20')
  await sheet.getByRole('button', { name: 'Currency USD' }).click()
  // The currency picker is a sheet of its own on top of Quick Add.
  const picker = page.getByRole('dialog').filter({ has: page.getByRole('radiogroup', { name: 'Currency' }) })
  await picker.getByRole('radio', { name: /^EUR/ }).click()
  await expect(picker.getByLabel('Exchange rate: 1 EUR in USD')).toHaveValue(String(FX_RATES.USD))
  await picker.getByRole('button', { name: 'Done' }).click()
  await expect(picker).toBeHidden()
  await sheet.getByRole('button', { name: 'Add expense' }).click()
  await expect(sheet).toBeHidden()
  await expectSynced(page)

  const museum = (await serverState(page)).expenses!.find((e) => e.title === 'Museum')!
  expect(museum).toMatchObject({
    original_amount_minor: 2000,
    original_currency: 'EUR',
    fx_rate_micros: 1_083_400,
    base_currency: 'USD',
    base_amount_minor: 2167, // 20 × 1.0834, rounded half away from zero
  })

  // Switch the group to EUR: the next expense is in EUR, Museum stays in USD.
  await page.goto(`${group}/more`)
  await page.getByRole('button', { name: /Name, kind, currency/ }).click()
  await dialog(page).getByLabel('Default currency').selectOption('EUR')
  await dialog(page).getByRole('button', { name: 'Save' }).click()
  await expect(dialog(page)).toBeHidden()
  await page.goto(`${group}/expenses`)
  await quickAdd(page, 'Tram', '9')
  await expectSynced(page)

  await page.getByRole('link', { name: 'Balances' }).click()
  await expect(page.getByRole('button', { name: 'Record payment from Ola to You in EUR' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Record payment from Ola to You in USD' })).toBeVisible()
  const main = page.getByRole('main')
  await expect(main).toContainText('€4.50')
  await expect(main).toContainText(/\$10\.8[34]/)

  const tram = (await serverState(page)).expenses!.find((e) => e.title === 'Tram')!
  expect(tram).toMatchObject({ original_currency: 'EUR', base_currency: 'EUR', base_amount_minor: 900 })
})
