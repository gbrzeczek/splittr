import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../components/ui'
import type { Category, Expense, Member } from '../../db/types'
import type { GroupDetail } from '../groups/queries'
import type { ScannedReceipt } from '../receipts/scan'
import {
  buildHistoryIndex,
  foldText,
  normalizeTitle,
  suggestCategory,
  type HistoryCategory,
  type HistoryExpense,
} from './autocategorize'
import { categoryViews } from './categories'
import { ExpenseSheet } from './ExpenseSheet'

const createExpenseMock = vi.fn(async () => 'exp-1')
const updateExpenseMock = vi.fn(async () => {})

vi.mock('../../db/mutations', async (orig) => {
  const actual = await orig<typeof import('../../db/mutations')>()
  return {
    ...actual,
    createExpense: (...args: unknown[]) => createExpenseMock(...(args as [])),
    updateExpense: (...args: unknown[]) => updateExpenseMock(...(args as [])),
  }
})

vi.mock('../../db/DataProvider', () => ({
  useData: () => ({ db: {} }),
}))

vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({
    me: { id: 'u1', username: 'alice', name: 'Alice', email: null, default_currency: 'PLN', has_password: true, created_at: 0 },
  }),
}))

vi.mock('./queries', () => ({
  useFx: () => undefined,
  useGroupLedger: () => ({ expenses: [], settlements: [], attachments: [] }),
}))

vi.mock('./categories', async (orig) => {
  const actual = await orig<typeof import('./categories')>()
  return {
    ...actual,
    useCategories: () => actual.categoryViews([]),
  }
})

vi.mock('../receipts/scan', async (orig) => {
  const actual = await orig<typeof import('../receipts/scan')>()
  return {
    ...actual,
    useOcrEnabled: () => false,
  }
})

afterEach(() => {
  cleanup()
  createExpenseMock.mockClear()
  updateExpenseMock.mockClear()
})

const BUILTINS = categoryViews([])

function makeHistExp(overrides: Partial<HistoryExpense> & { title: string; category_id: string | null }): HistoryExpense {
  return {
    group_id: 'g1',
    expense_date: '2026-12-01',
    created_at: 1_000,
    deleted_at: null,
    ...overrides,
  }
}

function makeCustomCat(id: string, name: string, groupId = 'g1', deletedAt: number | null = null): Category {
  return {
    id,
    group_id: groupId,
    name,
    icon: 'fuel',
    color: 'transport',
    version: 1,
    updated_at: 1,
    deleted_at: deletedAt,
  }
}

describe('autocategorize normalization & multilingual lexicon', () => {
  it('folds Polish and European diacritics and strips trailing numbers', () => {
    expect(foldText('Żabka Łódź')).toBe('zabka lodz')
    expect(normalizeTitle('Biedra #2')).toBe('biedra')
    expect(normalizeTitle('Uber 12.06')).toBe('uber')
    expect(normalizeTitle('7/11')).toBe('7 11')
  })

  it('classifies common Polish and English expense titles out of the box', () => {
    const cases: Array<[string, string | null]> = [
      ['taxi', 'transport'],
      ['Uber na lotnisko', 'transport'],
      ['bus', 'transport'],
      ['Lot do Rzymu', 'transport'],
      ['Paliwo Orlen', 'transport'],
      ['Sklep', 'groceries'],
      ['Biedronka', 'groceries'],
      ['biedra', 'groceries'],
      ['Żabka', 'groceries'],
      ['zabka', 'groceries'],
      ['Obiad w restauracji', 'food'],
      ['Kawa i ciastko', 'food'],
      ['Piwo w pubie', 'food'],
      ['Airbnb Kraków', 'lodging'],
      ['Opłata klimatyczna', 'lodging'],
      ['Termy Bania', 'activities'],
      ['Muzeum Narodowe', 'activities'],
      ['Czynsz', 'utilities'],
      ['Prąd Tauron', 'utilities'],
      ['Netflix', 'utilities'],
      ['eSIM Airalo', 'utilities'],
      ['Rossmann', 'shopping'],
      ['Apteka leki', 'shopping'],
      ['Decathlon buty', 'shopping'],
    ]
    for (const [title, expected] of cases) {
      expect(
        suggestCategory({ title, groupId: 'g1', groupKind: 'trip', categories: BUILTINS }),
        `expected "${title}" -> ${expected}`,
      ).toBe(expected)
    }
  })

  it('handles multi-word disambiguation cleanly', () => {
    expect(suggestCategory({ title: 'Uber Eats', groupId: 'g1', categories: BUILTINS })).toBe('food')
    expect(suggestCategory({ title: 'Bolt Food', groupId: 'g1', categories: BUILTINS })).toBe('food')
    expect(suggestCategory({ title: 'Bilet do kina', groupId: 'g1', categories: BUILTINS })).toBe('activities')
    expect(suggestCategory({ title: 'Bilet na pociąg', groupId: 'g1', categories: BUILTINS })).toBe('transport')
    expect(suggestCategory({ title: 'Museum ticket', groupId: 'g1', categories: BUILTINS })).toBe('activities')
    expect(suggestCategory({ title: 'Orlen hot dog', groupId: 'g1', categories: BUILTINS })).toBe('food')
    expect(suggestCategory({ title: 'Orlen paliwo', groupId: 'g1', categories: BUILTINS })).toBe('transport')
  })

  it('uses group kind as a gentle tie-breaker for ambiguous words like water', () => {
    expect(suggestCategory({ title: 'Woda', groupId: 'g1', groupKind: 'household', categories: BUILTINS })).toBe('utilities')
    expect(suggestCategory({ title: 'Woda', groupId: 'g1', groupKind: 'trip', categories: BUILTINS })).toBe('groceries')
  })

  it('returns null on vague or non-matching titles rather than guessing weakly', () => {
    for (const title of ['', '   ', 'Janek', 'Dla mamy', '123', 'Różne', 'Barcelona', 'Lotion']) {
      expect(suggestCategory({ title, groupId: 'g1', categories: BUILTINS }), `expected "${title}" -> null`).toBeNull()
    }
  })

  it('uses scanned receipt item names when the merchant title is opaque', () => {
    expect(
      suggestCategory({
        title: 'F.H.U. KOWALSKI SP. Z O.O.',
        itemNames: ['Chleb', 'Mleko', 'Masło'],
        groupId: 'g1',
        categories: BUILTINS,
      }),
    ).toBe('groceries')

    expect(
      suggestCategory({
        title: 'LOCAL CO. LTD',
        itemNames: ['Pizza Margherita', 'Espresso'],
        groupId: 'g1',
        categories: BUILTINS,
      }),
    ).toBe('food')
  })
})

describe('autocategorize custom categories & personal history', () => {
  it('matches active custom group category names and ignores deleted ones', () => {
    const customFuel = makeCustomCat('cat-fuel', 'Paliwo')
    const deletedBeer = makeCustomCat('cat-beer', 'Piwo', 'g1', 12345)
    const cats = categoryViews([customFuel, deletedBeer])

    expect(suggestCategory({ title: 'Paliwo Orlen', groupId: 'g1', categories: cats })).toBe('cat-fuel')
    // Deleted custom category "Piwo" must not be returned; falls back to built-in Food.
    expect(suggestCategory({ title: 'Piwo', groupId: 'g1', categories: cats })).toBe('food')
  })

  it('learns exact title overrides from same-group history (including custom categories)', () => {
    const snacks = makeCustomCat('cat-snacks', 'Przekąski')
    const cats = categoryViews([snacks])
    const history = buildHistoryIndex(
      [makeHistExp({ title: 'Żabka', category_id: 'cat-snacks' })],
      [snacks],
      'g1',
    )

    // Trailing numbers normalize to the same title.
    expect(suggestCategory({ title: 'Żabka #2', groupId: 'g1', categories: cats, history })).toBe('cat-snacks')
  })

  it('weights recent history above older conflicting choices', () => {
    const history = buildHistoryIndex(
      [
        makeHistExp({ title: 'Żabka', category_id: 'groceries', expense_date: '2025-01-01', created_at: 1 }),
        makeHistExp({ title: 'Żabka', category_id: 'food', expense_date: '2026-12-01', created_at: 2 }),
      ],
      [],
      'g1',
    )
    expect(suggestCategory({ title: 'Żabka', groupId: 'g1', categories: BUILTINS, history })).toBe('food')
  })

  it('transfers built-in and same-named custom history across groups', () => {
    const g2Custom: HistoryCategory = makeCustomCat('cat-g2-ski', 'Skiing', 'g2')
    const g1Custom = makeCustomCat('cat-g1-ski', 'Skiing', 'g1')
    const cats = categoryViews([g1Custom])
    const history = buildHistoryIndex(
      [
        makeHistExp({ group_id: 'g2', title: 'Gondolka Kotelnica', category_id: 'cat-g2-ski' }),
        makeHistExp({ group_id: 'g2', title: 'Piekarz za rogiem', category_id: 'groceries' }),
      ],
      [g2Custom, g1Custom],
      'g1',
    )

    expect(suggestCategory({ title: 'Gondolka Kotelnica', groupId: 'g1', categories: cats, history })).toBe('cat-g1-ski')
    expect(suggestCategory({ title: 'Piekarz za rogiem', groupId: 'g1', categories: cats, history })).toBe('groceries')
  })

  it('matches typos and abbreviations via fuzzy history without letting one-off cities hijack lexicon hits', () => {
    const domowe = makeCustomCat('cat-home', 'Domowe')
    const cats = categoryViews([domowe])
    const history = buildHistoryIndex(
      [
        makeHistExp({ title: 'Biedronka', category_id: 'cat-home', expense_date: '2026-12-02' }),
        makeHistExp({ title: 'Dino', category_id: 'cat-home', expense_date: '2026-12-02' }),
        makeHistExp({ title: 'Dino', category_id: 'cat-home', expense_date: '2026-12-03' }),
        makeHistExp({ title: 'Kraków hotel', category_id: 'lodging', expense_date: '2026-12-01' }),
        // Deleted expense should be completely ignored.
        makeHistExp({ title: 'Deleted shop', category_id: 'shopping', deleted_at: 999 }),
      ],
      [domowe],
      'g1',
    )

    // Typo & prefix match against history
    expect(suggestCategory({ title: 'Beidronka', groupId: 'g1', categories: cats, history })).toBe('cat-home')
    expect(suggestCategory({ title: 'Biedr', groupId: 'g1', categories: cats, history })).toBe('cat-home')

    // Repeated personal override ("Dino" 2x -> Domowe) wins over static lexicon on "Dino mleko"
    expect(suggestCategory({ title: 'Dino mleko', groupId: 'g1', categories: cats, history })).toBe('cat-home')

    // One-off city token ("Kraków") must NOT beat strong lexicon match "taxi"
    expect(suggestCategory({ title: 'Kraków taxi', groupId: 'g1', categories: cats, history })).toBe('transport')

    // Soft-deleted history is ignored
    expect(suggestCategory({ title: 'Deleted shop', groupId: 'g1', categories: cats, history })).toBeNull()
  })
})

const meMember: Member = {
  id: 'm-me',
  group_id: 'g1',
  user_id: 'u1',
  display_name: 'Alice',
  role: 'owner',
  version: 1,
  joined_at: 0,
  updated_at: 0,
  left_at: null,
  deleted_at: null,
}

const detail: GroupDetail = {
  group: {
    id: 'g1',
    name: 'Weekend',
    kind: 'trip',
    default_currency: 'PLN',
    trip_start_date: null,
    trip_end_date: null,
    photo: null,
    default_split_member_ids: [],
    guest_link_active: false,
    created_by: 'u1',
    version: 1,
    created_at: 0,
    updated_at: 0,
    deleted_at: null,
  },
  me: meMember,
  members: [meMember],
  active: [meMember],
  pending: new Set(),
  prefs: { group_id: 'g1', personal_budget_minor: null, personal_budget_currency: null, push_muted: false, version: 0, updated_at: 0 },
}

describe('ExpenseSheet autocategorization UX', () => {
  it('auto-fills category from title, updates while unedited, and freezes once user overrides', async () => {
    const onClose = vi.fn()
    render(
      <ToastProvider>
        <ExpenseSheet open onClose={onClose} detail={detail} />
      </ToastProvider>,
    )

    const titleInput = screen.getByLabelText('What was it for?')
    expect(screen.getByRole('button', { name: 'Category none' })).toBeTruthy()

    // Typing "Biedra" auto-selects Groceries.
    fireEvent.change(titleInput, { target: { value: 'Biedra' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Category Groceries' })).toBeTruthy())

    // Changing title before manual pick updates to Transport.
    fireEvent.change(titleInput, { target: { value: 'Uber na lotnisko' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Category Transport' })).toBeTruthy())

    // Clearing title resets back to none.
    fireEvent.change(titleInput, { target: { value: '' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Category none' })).toBeTruthy())

    // Type again, then manually override to Shopping.
    fireEvent.change(titleInput, { target: { value: 'Biedra' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Category Groceries' })).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'Category Groceries' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Shopping' }))
    expect(screen.getByRole('button', { name: 'Category Shopping' })).toBeTruthy()

    // Further title edits must NOT overwrite the manual choice.
    fireEvent.change(screen.getByLabelText('What was it for?'), { target: { value: 'Uber' } })
    expect(screen.getByRole('button', { name: 'Category Shopping' })).toBeTruthy()

    // Save persists the chosen category.
    fireEvent.click(screen.getByRole('button', { name: '2' }))
    fireEvent.click(screen.getByRole('button', { name: '5' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add expense' }))

    await waitFor(() => expect(createExpenseMock).toHaveBeenCalledTimes(1))
    const template = (createExpenseMock.mock.calls[0] as unknown[])[3] as { category_id: string | null }
    expect(template.category_id).toBe('shopping')
  })

  it('never silently changes category when editing an existing expense', async () => {
    const existing: Expense = {
      id: 'exp-1',
      group_id: 'g1',
      title: 'Mystery',
      notes: '',
      category_id: null,
      expense_date: '2026-12-01',
      original_amount_minor: 1000,
      original_currency: 'PLN',
      fx_rate_micros: 1_000_000,
      base_currency: 'PLN',
      base_amount_minor: 1000,
      payer_split_mode: 'even',
      expense_split_mode: 'even',
      payers: [{ member_id: 'm-me', input: 0, amount_minor: 1000 }],
      shares: [{ member_id: 'm-me', input: 0, amount_minor: 1000 }],
      items: [],
      recurring_rule_id: null,
      created_by: 'u1',
      created_at: 1,
      version: 1,
      updated_at: 1,
      deleted_at: null,
    }

    render(
      <ToastProvider>
        <ExpenseSheet open onClose={() => {}} detail={detail} editing={existing} />
      </ToastProvider>,
    )

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Biedronka' } })
    expect(screen.getByText('None')).toBeTruthy()
  })

  it('auto-fills category from a scanned receipt even when merchant name is opaque', async () => {
    const scan: ScannedReceipt = {
      title: 'F.H.U. ABC SP. Z O.O.',
      currency: 'PLN',
      total_minor: 2500,
      items: [
        { name: 'Pizza Margherita', amount_minor: 1800, item_type: 'item', quantity: 1 },
        { name: 'Espresso', amount_minor: 700, item_type: 'item', quantity: 1 },
      ],
      raw_lines: [],
    }

    render(
      <ToastProvider>
        <ExpenseSheet open onClose={() => {}} detail={detail} initialScan={scan} />
      </ToastProvider>,
    )

    await waitFor(() => expect(screen.getByText('Food')).toBeTruthy())
  })
})
