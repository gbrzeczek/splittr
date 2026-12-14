import type { Locator } from '@playwright/test'
import { addPlaceholder, createGroup, dialog, expect, quickAdd, test } from '../support/fixtures'

/** Font sizes below 16px of the visible text fields in `scope` (iOS zooms in on focusing those). */
async function smallFields(scope: Locator) {
  return scope.locator('input, textarea, select').evaluateAll((els) =>
    els
      .filter((el) => {
        const type = (el as HTMLInputElement).type
        return el.getClientRects().length > 0 && !['checkbox', 'radio', 'range', 'file', 'hidden'].includes(type)
      })
      .map((el) => ({ field: el.getAttribute('aria-label') ?? el.id ?? el.tagName, size: parseFloat(getComputedStyle(el).fontSize) }))
      .filter((f) => f.size < 16),
  )
}

// iOS Safari zooms the page in when a field under 16px gets focus (DESIGN.md §3).
test('expense form fields are at least 16px', async ({ newUser }) => {
  const { page } = await newUser('Ana')
  const group = await createGroup(page, 'Porto')
  await addPlaceholder(page, group, 'Ola')
  await page.goto(`${group}/expenses`)
  await quickAdd(page, 'Lunch', '30')

  await page.getByRole('button', { name: /Lunch/ }).click()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  const sheet = dialog(page, 'Edit expense')
  await expect(sheet.getByLabel('Notes')).toBeVisible()
  expect(await smallFields(sheet)).toEqual([])

  for (const mode of ['Exact', 'Shares']) {
    await sheet.getByRole('button', { name: /^Split mode:/ }).click()
    await page.getByRole('menuitemradio', { name: mode }).click()
    await expect(sheet.getByRole('button', { name: `Split mode: ${mode}` })).toBeVisible()
    expect(await smallFields(sheet), mode).toEqual([])
  }
})
