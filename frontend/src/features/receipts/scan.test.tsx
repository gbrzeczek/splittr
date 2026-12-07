import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { computeAmounts } from '../../db/expense'
import type { Expense } from '../../db/types'
import { buildTemplate, draftFromExpense, itemsTotalMinor, newDraft, type ItemDraft } from '../expenses/draft'
import { SplitSection } from '../expenses/SplitSection'
import { applyScannedReceipt, type ScannedReceipt } from './scan'

afterEach(cleanup)

describe('receipt scanning and itemized quantities', () => {
  it('applies a scanned receipt to a draft and computes proportional shares with quantities', () => {
    const base = newDraft({ memberIds: ['ana', 'ben'], me: 'ana', participants: ['ana', 'ben'], currency: 'EUR', date: '2026-12-01' })
    const scan: ScannedReceipt = {
      title: 'Bar Tapas',
      date: '2026-12-04',
      currency: 'USD',
      total_minor: 3600,
      items: [
        { name: 'Beer', amount_minor: 1500, item_type: 'item', quantity: 3 },
        { name: 'Salad', amount_minor: 1500, item_type: 'item', quantity: 1 },
        { name: 'Tax', amount_minor: 300, item_type: 'tax', quantity: 1 },
        { name: 'Tip', amount_minor: 600, item_type: 'tip', quantity: 1 },
        { name: 'Discount', amount_minor: 300, item_type: 'discount', quantity: 1 },
      ],
      raw_lines: [],
    }

    const drafted = applyScannedReceipt(base, scan, 'en-US')
    expect(drafted.shareMode).toBe('items')
    expect(drafted.title).toBe('Bar Tapas')
    expect(drafted.date).toBe('2026-12-04')
    expect(drafted.currency).toBe('USD')
    expect(drafted.amount).toBe('36.00')
    expect(drafted.items[0].hintQty).toBe(3)
    expect(drafted.items[0].members).toEqual({})

    // Assign 2× Beer to Ana, 1× Beer + 1× Salad to Ben.
    // Beer ($15.00): Ana $10.00 (2/3), Ben $5.00 (1/3).
    // Salad ($15.00): Ben $15.00.
    // Subtotals: Ana $10.00 (1/3), Ben $20.00 (2/3).
    // Net adjustment: +$3.00 tax + $6.00 tip - $3.00 discount = +$6.00 -> Ana +$2.00, Ben +$4.00.
    // Final: Ana $12.00, Ben $24.00.
    drafted.items[0].members = { ana: 2, ben: 1 }
    drafted.items[1].members = { ben: 1 }
    drafted.rate = '1'
    drafted.rateEdited = true

    const built = buildTemplate(drafted, ['ana', 'ben'], 'USD', 'Food', 'en-US')
    expect(built.errors).toEqual({})
    expect(built.template).toBeDefined()

    const res = computeAmounts({ ...built.template!, id: 'exp-1', base_currency: 'USD' })
    const byId = Object.fromEntries(res.shares.map((s) => [s.member_id, s.amount_minor]))
    expect(byId).toEqual({ ana: 1200, ben: 2400 })
  })

  it('preserves per-member quantities when round-tripping an existing expense', () => {
    const exp: Expense = {
      id: 'exp-1',
      group_id: 'g-1',
      title: 'Pub',
      notes: '',
      category_id: 'food',
      expense_date: '2026-12-04',
      original_amount_minor: 1800,
      original_currency: 'EUR',
      fx_rate_micros: 1_000_000,
      base_currency: 'EUR',
      base_amount_minor: 1800,
      payer_split_mode: 'even',
      payers: [{ member_id: 'ana', input: 0, amount_minor: 1800 }],
      expense_split_mode: 'items',
      shares: [
        { member_id: 'ana', input: 0, amount_minor: 1200 },
        { member_id: 'ben', input: 0, amount_minor: 600 },
      ],
      items: [
        {
          id: 'i-1',
          name: 'Beer',
          amount_minor: 1800,
          item_type: 'item',
          members: [
            { member_id: 'ana', input: 2 },
            { member_id: 'ben', input: 1 },
          ],
        },
      ],
      recurring_rule_id: null,
      created_by: 'u-1',
      created_at: 1,
      version: 1,
      updated_at: 1,
      deleted_at: null,
    }
    const d = draftFromExpense(exp, ['ana', 'ben'], 'en-US')
    expect(d.items[0].members).toEqual({ ana: 2, ben: 1 })
    const totals = itemsTotalMinor(d.items, 'EUR', 'en-US')
    expect(totals).toEqual({ itemsSum: 1800, adjustment: 0, total: 1800 })
  })

  it('supports tapping avatar chips and opening the quantity stepper', () => {
    function Harness() {
      const [items, setItems] = useState<ItemDraft[]>([
        { id: 'i-1', name: 'Beer', amount: '18.00', type: 'item', members: {} },
      ])
      return (
        <SplitSection
          title="Split"
          modes={['even', 'exact', 'percent', 'shares', 'items']}
          mode="items"
          onMode={() => {}}
          lines={{}}
          onLines={() => {}}
          people={[
            { id: 'ana', seed: 'ana', name: 'Ana (you)', ghost: false },
            { id: 'ben', seed: 'ben', name: 'Ben', ghost: false },
          ]}
          currency="EUR"
          total={1800}
          preview={null}
          items={items}
          onItems={setItems}
        />
      )
    }

    render(<Harness />)
    const anaChip = screen.getByRole('button', { name: /Ana.*hold for quantity/i })
    expect(anaChip.getAttribute('aria-pressed')).toBe('false')

    // Tap toggles Ana on (1×).
    fireEvent.click(anaChip)
    expect(anaChip.getAttribute('aria-pressed')).toBe('true')

    // Context menu (or long-press / Shift+Enter) opens the quantity stepper.
    fireEvent.contextMenu(anaChip)
    const inc = screen.getByRole('button', { name: /Increase quantity for Ana/i })
    fireEvent.click(inc)

    // Badge shows 2× on the item row and chip.
    expect(screen.getAllByText('2×').length).toBeGreaterThanOrEqual(2)
  })
})
