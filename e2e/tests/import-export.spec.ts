import { addPlaceholder, createGroup, dialog, expect, expectSynced, serverState, test } from '../support/fixtures'

const person = (user_id: number, first_name: string, paid_share: string, owed_share: string) => ({ user_id, first_name, last_name: '', paid_share, owed_share })

/** A small Splitwise JSON export: two expenses and a payment, in EUR. */
const SPLITWISE_EXPORT = {
  format: 'splitwise-export-v1',
  current_user: { id: 1, first_name: 'Ana', last_name: '' },
  groups: [
    {
      id: 100,
      name: 'Lisbon',
      group_type: 'trip',
      members: [
        { id: 1, first_name: 'Ana', last_name: '', balance: [{ currency_code: 'EUR', amount: '40.00' }] },
        { id: 2, first_name: 'Ola', last_name: '', balance: [{ currency_code: 'EUR', amount: '-10.00' }] },
        { id: 3, first_name: 'Marek', last_name: '', balance: [{ currency_code: 'EUR', amount: '-30.00' }] },
      ],
      expenses: [
        {
          id: 1, description: 'Dinner', date: '2026-05-02T12:00:00Z', cost: '90.00', currency_code: 'EUR', payment: false, category: { name: 'Dining out' },
          users: [person(1, 'Ana', '90.00', '30.00'), person(2, 'Ola', '0.00', '30.00'), person(3, 'Marek', '0.00', '30.00')],
        },
        {
          // Spreadsheet formula injection must be neutralised in the CSV export.
          id: 2, description: '=HYPERLINK("x")', date: '2026-05-03T12:00:00Z', cost: '10.00', currency_code: 'EUR', payment: false, category: { name: 'Taxi' },
          users: [person(1, 'Ana', '0.00', '0.00'), person(2, 'Ola', '0.00', '0.00'), person(3, 'Marek', '10.00', '10.00')],
        },
        {
          id: 3, description: 'Payment', date: '2026-05-04T12:00:00Z', cost: '20.00', currency_code: 'EUR', payment: true,
          users: [person(2, 'Ola', '20.00', '0.00'), person(1, 'Ana', '0.00', '20.00')],
        },
      ],
    },
  ],
}

// Splitwise JSON import (people matched to members, new placeholders, balance
// check) and the on-device CSV export, saved as a real download.
test('import a Splitwise export, then export CSV', async ({ newUser }) => {
  const { page } = await newUser('Ana')
  const group = await createGroup(page, 'Lisbon')
  await addPlaceholder(page, group, 'Ola')

  await page.getByRole('button', { name: /Import from Splitwise/ }).click()
  const sheet = dialog(page, 'Import from Splitwise')
  await sheet.getByLabel('Splitwise export file').setInputFiles({
    name: 'lisbon_export.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(SPLITWISE_EXPORT)),
  })
  await expect(sheet.getByLabel('Ana', { exact: true })).toHaveValue((await serverState(page)).members.find((m) => m.display_name === 'Ana')!.id)
  await expect(sheet.getByText('New placeholders: Marek')).toBeVisible()
  await expect(sheet.getByText("EUR balances match Splitwise's totals")).toBeVisible()
  await sheet.getByRole('button', { name: 'Import 3 rows' }).click()
  await expect(sheet).toBeHidden()
  await expect(page.getByText('Imported 2 expenses and 1 payment')).toBeVisible()
  await expectSynced(page)

  const s = await serverState(page)
  expect(s.members.map((m) => m.display_name).sort()).toEqual(['Ana', 'Marek', 'Ola'])
  expect(s.expenses!.map((e) => [e.title, e.original_amount_minor, e.original_currency]).sort()).toEqual([
    ['=HYPERLINK("x")', 1000, 'EUR'],
    ['Dinner', 9000, 'EUR'],
  ])
  expect(s.settlements).toHaveLength(1)

  // Balances after import match Splitwise's own totals.
  await page.goto(`${group}/balances`)
  await expect(page.getByRole('button', { name: 'Record payment from Marek to You in EUR' })).toBeVisible()
  await expect(page.getByRole('main')).toContainText('€30.00')

  // CSV export: no Web Share on desktop Chromium, so it's a download.
  await page.goto(`${group}/more`)
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: /Spreadsheet \(CSV\)/ }).click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/^splittr-lisbon-.*\.csv$/)
  const csv = (await import('node:fs')).readFileSync((await file.path())!, 'utf8')
  const lines = csv.trim().split(/\r?\n/)
  expect(lines[0]).toMatch(/^Date,Title,Category,Amount,Currency,/)
  expect(csv).toContain(',Dinner,')
  expect(csv).toContain('90.00')
  // The formula is prefixed with ' so spreadsheets show it as text.
  expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
  await expect(page.getByText('Spreadsheet saved')).toBeVisible()
})
