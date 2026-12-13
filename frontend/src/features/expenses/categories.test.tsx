import 'fake-indexeddb/auto'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../components/ui'
import { SplittrDB } from '../../db/database'
import { createCategory } from '../../db/mutations'
import type { Category, Group } from '../../db/types'
import { uuidv7 } from '../../db/uuid'
import {
  BUILTIN_CATEGORIES,
  categoryDisplayName,
  categoryViews,
  rollupCategories,
} from './categories'
import { CategoryPicker } from './CategoryPicker'
import { ExpenseSheet } from './ExpenseSheet'
import { collectReusableCategories } from './recentCategories'

let activeDb: SplittrDB | null = null

vi.mock('../../db/DataProvider', () => ({
  useData: () => ({ db: activeDb! }),
}))

vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({
    me: { id: 'u1', username: 'alice', name: 'Alice', email: null, default_currency: 'EUR', payment_info: [], has_password: true },
  }),
}))

vi.mock('../receipts/scan', () => ({
  useOcrEnabled: () => false,
  applyScannedReceipt: (d: unknown) => d,
  scanReceiptBlob: vi.fn(),
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const mkGroup = (id: string, name: string, createdAt: number): Group => ({
  id,
  name,
  kind: 'trip',
  default_currency: 'EUR',
  trip_start_date: null,
  trip_end_date: null,
  default_split_member_ids: [],
  photo: null,
  guest_link_active: false,
  created_by: 'u1',
  created_at: createdAt,
  version: 1,
  updated_at: createdAt,
  deleted_at: null,
})

const mkCat = (o: Partial<Category> & Pick<Category, 'id' | 'group_id' | 'name'>): Category => ({
  icon: 'house',
  color: 'utilities',
  parent_id: null,
  version: 1,
  updated_at: 100,
  deleted_at: null,
  ...o,
})

describe('collectReusableCategories', () => {
  it('orders categories from recently used groups on top, deduplicates, and resolves parents', () => {
    const gCurrent = mkGroup('g-cur', 'Current', 1000)
    const gOld = mkGroup('g-old', 'Lisbon 2025', 2000)
    const gRecent = mkGroup('g-rec', 'Alps 2026', 1500)
    const gDeleted = mkGroup('g-del', 'Gone', 9999)
    gDeleted.deleted_at = 10_000

    const categories: Category[] = [
      // Current group already has "Skiing" (top-level) and "Snacks".
      mkCat({ id: 'c-cur-ski', group_id: 'g-cur', name: 'Skiing', icon: 'ticket', color: 'activities' }),
      mkCat({ id: 'c-cur-snacks', group_id: 'g-cur', name: 'Snacks', icon: 'utensils', color: 'food' }),

      // Old group has "Pets" (icon: dog) and "Parking" under transport.
      mkCat({ id: 'c-old-pets', group_id: 'g-old', name: 'Pets', icon: 'dog', color: 'other', updated_at: 2100 }),
      mkCat({ id: 'c-old-park', group_id: 'g-old', name: 'Parking', parent_id: 'transport', icon: 'square-parking', color: 'transport', updated_at: 2100 }),

      // Recent group has "Pets" (newer group wins dedupe!), "Lift pass" under custom "Skiing" (matches current group's Skiing!),
      // "Equipment" under custom "Climbing" (parent not in current group -> falls back to top-level),
      // and "Snacks" (already in current group -> excluded).
      mkCat({ id: 'c-rec-pets', group_id: 'g-rec', name: 'Pets', icon: 'heart-pulse', color: 'activities', updated_at: 5000 }),
      mkCat({ id: 'c-rec-ski', group_id: 'g-rec', name: 'Skiing', icon: 'ticket', color: 'activities', updated_at: 4000 }),
      mkCat({ id: 'c-rec-lift', group_id: 'g-rec', name: 'Lift pass', parent_id: 'c-rec-ski', icon: 'ticket', color: 'activities', updated_at: 4500 }),
      mkCat({ id: 'c-rec-climb', group_id: 'g-rec', name: 'Climbing', icon: 'ticket', color: 'activities', updated_at: 3000 }),
      mkCat({ id: 'c-rec-equip', group_id: 'g-rec', name: 'Equipment', parent_id: 'c-rec-climb', icon: 'shopping-bag', color: 'shopping', updated_at: 3500 }),
      mkCat({ id: 'c-rec-snacks', group_id: 'g-rec', name: 'snacks', icon: 'utensils', color: 'food', updated_at: 4800 }),

      // Deleted group's category must never appear.
      mkCat({ id: 'c-del-secret', group_id: 'g-del', name: 'Secret', updated_at: 9999 }),
    ]

    // Alps 2026 has the latest expense timestamp, so its categories rank first.
    const expenses = [
      { group_id: 'g-old', expense_date: '2025-06-10', created_at: 2500, updated_at: 2500, deleted_at: null },
      { group_id: 'g-rec', expense_date: '2026-02-01', created_at: 9000, updated_at: 9000, deleted_at: null },
    ]

    const res = collectReusableCategories({
      groups: [gCurrent, gOld, gRecent, gDeleted],
      expenses,
      categories,
      currentGroupId: 'g-cur',
    })

    // Alps 2026 items come before Lisbon 2025 items.
    expect(res.map((r) => `${r.source_group_name}:${r.name}`)).toEqual([
      'Alps 2026:Pets',
      'Alps 2026:Lift pass',
      'Alps 2026:Equipment',
      'Alps 2026:Climbing',
      'Lisbon 2025:Parking',
    ])

    // Pets kept the version from the more recently used group.
    expect(res[0].icon).toBe('heart-pulse')
    // Lift pass re-linked to current group's Skiing by name.
    expect(res[1].parent_id).toBe('c-cur-ski')
    expect(res[1].parent_name).toBe('Skiing')
    // Equipment fell back to top-level because Climbing isn't in current group yet.
    expect(res[2].parent_id).toBeNull()
    // Parking kept its built-in transport parent.
    expect(res[4].parent_id).toBe('transport')
    expect(res[4].parent_name).toBe('Transport')
  })
})

describe('rollupCategories & display helpers', () => {
  it('rolls subcategories up into their parent while preserving direct parent spend', () => {
    const custom = [
      mkCat({ id: 'c-park', group_id: 'g1', name: 'Parking', parent_id: 'transport', icon: 'square-parking', color: 'transport' }),
    ]
    const views = categoryViews(custom)
    const rolled = rollupCategories(
      [
        { id: 'transport:flights', total: 5000 },
        { id: 'c-park', total: 1000 },
        { id: 'transport', total: 2000 },
        { id: 'food', total: 3000 },
      ],
      views,
    )

    expect(rolled.map((r) => [r.parent.id, r.total])).toEqual([
      ['transport', 8000],
      ['food', 3000],
    ])
    expect(rolled[0].subcategories.map((s) => [s.isDirect ? 'direct' : s.cat.name, s.total])).toEqual([
      ['Flights', 5000],
      ['direct', 2000],
      ['Parking', 1000],
    ])
    // Food had no subcategory spend, so subcategories stays empty (not expandable).
    expect(rolled[1].subcategories).toEqual([])
    expect(categoryDisplayName(views, 'transport:flights')).toBe('Transport · Flights')
    expect(categoryDisplayName(views, 'transport:flights', ' / ')).toBe('Transport / Flights')
    expect(categoryDisplayName(views, 'food')).toBe('Food')
  })
})

describe('CategoryPicker', () => {
  it('supports quick tap, hold → release → tap, hold → drag → release, keyboard, + New, and reuse', () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    const onNewCategory = vi.fn()
    const onReuseCategory = vi.fn()

    const reusable = [
      {
        key: 'r1',
        name: 'Ski pass',
        icon: 'ticket',
        color: 'activities',
        parent_id: 'activities',
        parent_name: 'Activities',
        source_group_id: 'g2',
        source_group_name: 'Alps',
      },
    ]

    render(
      <CategoryPicker
        categories={BUILTIN_CATEGORIES}
        reusable={reusable}
        value={null}
        onChange={onChange}
        onNewCategory={onNewCategory}
        onReuseCategory={onReuseCategory}
      />,
    )

    // 1. Quick tap selects top-level category immediately.
    fireEvent.click(screen.getByRole('radio', { name: 'Food' }))
    expect(onChange).toHaveBeenLastCalledWith('food')

    // 2. Hold → release → tap: holding Transport opens floating popover; lifting finger keeps it open; tapping Flights selects it.
    const transportTile = screen.getByRole('radio', { name: 'Transport' })
    fireEvent.pointerDown(transportTile, { button: 0, clientX: 120, clientY: 200 })
    act(() => {
      vi.advanceTimersByTime(340)
    })
    const menu = screen.getByRole('menu', { name: 'Transport subcategories' })
    expect(menu).toBeTruthy()
    // Lift finger outside popover options -> stays open in tap mode.
    fireEvent.pointerUp(window, { clientX: 120, clientY: 200 })
    expect(screen.getByRole('menu', { name: 'Transport subcategories' })).toBeTruthy()
    // Tap Flights (commits after the 170ms iMessage-style selection pop).
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Flights' }))
    act(() => {
      vi.advanceTimersByTime(180)
    })
    expect(onChange).toHaveBeenLastCalledWith('transport:flights')
    expect(screen.queryByRole('menu', { name: 'Transport subcategories' })).toBeNull()

    // 3. Hold → drag → release: drag over Train and release selects immediately.
    fireEvent.pointerDown(transportTile, { button: 0, clientX: 120, clientY: 200 })
    act(() => {
      vi.advanceTimersByTime(340)
    })
    const menu2 = screen.getByRole('menu', { name: 'Transport subcategories' })
    const trainBtn = within(menu2).getByRole('menuitemradio', { name: 'Train' })
    trainBtn.getBoundingClientRect = () => ({ left: 100, right: 160, top: 80, bottom: 130, width: 60, height: 50, x: 100, y: 80, toJSON: () => ({}) })

    fireEvent.pointerMove(window, { clientX: 130, clientY: 105 })
    fireEvent.pointerUp(window, { clientX: 130, clientY: 105 })
    act(() => {
      vi.advanceTimersByTime(180)
    })
    expect(onChange).toHaveBeenLastCalledWith('transport:train')
    expect(screen.queryByRole('menu', { name: 'Transport subcategories' })).toBeNull()

    // 4. Keyboard ArrowDown opens popover, Escape closes it, and Add triggers new subcategory under parent.
    fireEvent.keyDown(transportTile, { key: 'ArrowDown' })
    const menu3 = screen.getByRole('menu', { name: 'Transport subcategories' })
    fireEvent.click(within(menu3).getByRole('menuitem', { name: 'Add subcategory under Transport' }))
    expect(onNewCategory).toHaveBeenLastCalledWith('transport')

    // 5. "+ New" tile creates a top-level category.
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    expect(onNewCategory).toHaveBeenLastCalledWith(null)

    // 6. "From your other groups" calls onReuseCategory in one tap.
    fireEvent.click(screen.getByRole('button', { name: /Ski pass.*Subcategory of Activities/i }))
    expect(onReuseCategory).toHaveBeenCalledWith(reusable[0])
  })
})

describe('Dexie category creation & ExpenseSheet integration', () => {
  it('queues subcategory creation locally and preserves parent_id', async () => {
    const db = new SplittrDB(`test-${uuidv7()}`)
    await db.open()
    try {
      const id = await createCategory(db, 'g1', { name: 'Ferry', icon: 'tram-front', color: 'transport', parent_id: 'transport' })
      const stored = await db.categories.get(id)
      expect(stored?.name).toBe('Ferry')
      expect(stored?.parent_id).toBe('transport')
      const outbox = await db.outbox.toArray()
      expect(outbox[0].payload.parent_id).toBe('transport')
    } finally {
      await db.delete()
    }
  })

  it('creates a new category inline from ExpenseSheet without losing the entered amount, and reuses categories from another group', async () => {
    const db = new SplittrDB(`test-${uuidv7()}`)
    await db.open()
    activeDb = db
    try {
      await db.groups.bulkPut([mkGroup('g1', 'Alps', 1000), mkGroup('g2', 'Lisbon', 2000)])
      await db.categories.put(mkCat({ id: 'c-surf', group_id: 'g2', name: 'Surfing', icon: 'ticket', color: 'activities', updated_at: 3000 }))

      const meMember = {
        id: 'm1',
        group_id: 'g1',
        user_id: 'u1',
        display_name: 'Alice',
        role: 'owner' as const,
        joined_at: 0,
        left_at: null,
        version: 1,
        updated_at: 0,
        deleted_at: null,
      }
      const detail = {
        group: mkGroup('g1', 'Alps', 1000),
        me: meMember,
        members: [meMember],
        active: [meMember],
        pending: new Set<string>(),
        prefs: { group_id: 'g1', personal_budget_minor: null, personal_budget_currency: null, push_muted: false, version: 0, updated_at: 0 },
      }
      render(
        <ToastProvider>
          <ExpenseSheet open onClose={vi.fn()} detail={detail} />
        </ToastProvider>,
      )

      // Enter €42 on the keypad, open Category picker, tap New, create "Sauna".
      fireEvent.click(screen.getByRole('button', { name: '4' }))
      fireEvent.click(screen.getByRole('button', { name: '2' }))
      fireEvent.click(screen.getByRole('button', { name: 'Category none' }))
      fireEvent.click(screen.getByRole('button', { name: 'New' }))
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Sauna' } })
      fireEvent.click(screen.getByRole('button', { name: 'Add category' }))

      // Returns to Quick Add with Sauna selected and €42 still intact.
      await waitFor(() => expect(screen.getByRole('button', { name: 'Category Sauna' })).toBeTruthy())
      expect(screen.getByLabelText(/Amount .*42/i)).toBeTruthy()

      // Open Category picker again and 1-tap reuse "Surfing" from Lisbon.
      fireEvent.click(screen.getByRole('button', { name: 'Category Sauna' }))
      const reuseBtn = await screen.findByRole('button', { name: /Surfing/i })
      fireEvent.click(reuseBtn)

      await waitFor(() => expect(screen.getByRole('button', { name: 'Category Surfing' })).toBeTruthy())

      const cats = await db.categories.where('group_id').equals('g1').toArray()
      expect(cats.map((c) => c.name).sort()).toEqual(['Sauna', 'Surfing'])
    } finally {
      cleanup()
      activeDb = null
      await db.delete()
    }
  })
})
