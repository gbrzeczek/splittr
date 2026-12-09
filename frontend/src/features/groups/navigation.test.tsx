import 'fake-indexeddb/auto'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from '../../lib/router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../components/ui'
import { clearDbCache, clearPersistedGroups, dbCache, getCachedPhotoUrl } from '../../db/cache'
import { flushPersistedSnapshots, readPersistedGroup, writePersistedGroup } from '../../db/snapshots'
import { SplittrDB } from '../../db/database'
import { addGhost, createExpense, createGroup, createSettlement, setGroupDeleted } from '../../db/mutations'
import { todayISO } from '../../lib/dates'
import { uuidv7 } from '../../db/uuid'
import { GroupScreen } from './GroupScreen'
import { GroupsScreen } from './GroupsScreen'

let testDb: SplittrDB

vi.mock('../../db/DataProvider', () => ({
  useData: () => ({ db: testDb, engine: {} }),
  useOptionalData: () => ({ db: testDb, engine: {} }),
  useSyncStatus: () => ({ online: true, syncing: false, queued: 0 }),
}))

vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({
    me: { id: 'u-ana', username: 'ana', name: 'Ana', email: null, default_currency: 'EUR', has_password: true, created_at: 0 },
  }),
}))

vi.mock('../../components/InstallHelper', () => ({
  InstallHelper: () => null,
}))

vi.mock('../../components/NotificationOffer', () => ({
  NotificationOffer: () => null,
}))

const createObjectURL = vi.fn(() => `blob:photo-${createObjectURL.mock.calls.length}`)
const revokeObjectURL = vi.fn()
const origCreateObjectURL = URL.createObjectURL
const origRevokeObjectURL = URL.revokeObjectURL

beforeEach(async () => {
  clearPersistedGroups()
  testDb = new SplittrDB(`nav-test-${uuidv7()}`)
  await testDb.open()
  createObjectURL.mockClear()
  revokeObjectURL.mockClear()
  URL.createObjectURL = createObjectURL
  URL.revokeObjectURL = revokeObjectURL
})

afterEach(async () => {
  cleanup()
  clearDbCache(testDb)
  clearPersistedGroups()
  URL.createObjectURL = origCreateObjectURL
  URL.revokeObjectURL = origRevokeObjectURL
  await testDb.delete()
})

async function seedTrip() {
  const me = { id: 'u-ana', name: 'Ana' }
  await testDb.meta.put({ key: 'seq', value: 1 })
  const groupId = await createGroup(testDb, me, {
    name: 'Lisbon',
    kind: 'trip',
    default_currency: 'EUR',
    trip_start_date: '2026-06-12',
    trip_end_date: '2026-06-18',
  })
  const members = await testDb.members.where('group_id').equals(groupId).toArray()
  const ana = members[0]
  const olaId = await addGhost(testDb, groupId, 'Ola')
  await createExpense(
    testDb,
    groupId,
    'EUR',
    {
      title: 'Pastel de nata',
      notes: '',
      category_id: 'food',
      expense_date: '2026-06-13',
      original_amount_minor: 2000,
      original_currency: 'EUR',
      fx_rate_micros: 1_000_000,
      payer_split_mode: 'even',
      expense_split_mode: 'even',
      payers: [{ member_id: ana.id, input: 1 }],
      shares: [
        { member_id: ana.id, input: 1 },
        { member_id: olaId, input: 1 },
      ],
      items: [],
    },
    me.id,
  )
  await testDb.groups.update(groupId, { photo: 'hash-1' })
  await testDb.photos.put({ group_id: groupId, photo: 'hash-1', blob: new Blob(['img'], { type: 'image/jpeg' }) })
  // Clear creation cache so GroupsScreen exercises cold-start -> warm-navigation end to end.
  clearDbCache(testDb)
  return { groupId }
}

function renderApp(initial = '/') {
  return render(
    <MemoryRouter initialEntries={[initial]}>
      <ToastProvider>
        <Routes>
          <Route path="/" element={<GroupsScreen />} />
          <Route path="/groups/:groupId/*" element={<GroupScreen />} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  )
}

describe('Groups <-> Group navigation smoothness', () => {
  it('renders GroupScreen, photo, HeroCard, feed, Balances, and back to Groups synchronously on frame 1', async () => {
    const { groupId } = await seedTrip()
    const { container } = renderApp('/')

    // Wait for GroupsScreen cold load from IndexedDB.
    const groupLink = await screen.findByRole('link', { name: /Lisbon/ })
    await waitFor(() => {
      expect(groupLink.textContent).toContain('owed to you')
      expect(container.querySelector('img[src^="blob:photo-"]')).not.toBeNull()
    })
    const cachedSrc = container.querySelector('img[src^="blob:photo-"]')!.getAttribute('src')
    expect(cachedSrc).toBeTruthy()
    expect(getCachedPhotoUrl(testDb, groupId, 'hash-1')).toBe(cachedSrc)

    // Navigate Groups -> Group. Everything must appear synchronously without a blank frame.
    fireEvent.click(groupLink)

    expect(screen.getByRole('heading', { level: 1, name: 'Lisbon' })).toBeTruthy()
    expect(screen.getByLabelText('Spent by me')).toBeTruthy()
    expect(screen.getByText('Pastel de nata')).toBeTruthy()
    // Reuses the cached photo URL without flashing the quilt SVG or recreating blob URLs.
    expect(container.querySelectorAll(`img[src="${cachedSrc}"]`).length).toBe(2)
    expect(container.querySelectorAll('svg[data-group-quilt]').length).toBe(0)
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).not.toHaveBeenCalled()

    // Switch tab Expenses -> Balances synchronously without flashing "Settled up".
    fireEvent.click(screen.getByRole('link', { name: 'Balances' }))
    expect(screen.getAllByText(/owed to you/i).length).toBeGreaterThanOrEqual(2)
    expect(screen.queryByText('Everyone is settled up')).toBeNull()

    // Switch tab Balances -> Expenses synchronously.
    fireEvent.click(screen.getByRole('link', { name: 'Expenses' }))
    expect(screen.getByText('Pastel de nata')).toBeTruthy()

    // Navigate back Group -> Groups synchronously with balances and photo already painted.
    fireEvent.click(screen.getByRole('link', { name: 'Groups' }))
    const backRow = screen.getByRole('link', { name: /Lisbon/ })
    expect(backRow.textContent).toContain('owed to you')
    expect(container.querySelector(`img[src="${cachedSrc}"]`)).not.toBeNull()

    // Signing out / closing DB revokes cached blob URLs cleanly.
    clearDbCache(testDb)
    expect(revokeObjectURL).toHaveBeenCalledWith(cachedSrc)
    expect(dbCache(testDb).photos.size).toBe(0)
  })

  it('renders GroupsScreen synchronously on frame 1 of a cold relaunch using the persisted snapshot', async () => {
    await seedTrip()
    const first = renderApp('/')
    await screen.findByRole('link', { name: /Lisbon/ })
    // Backgrounding the app flushes coalesced snapshot writes.
    flushPersistedSnapshots()
    first.unmount()

    // Simulate a cold PWA relaunch: clear all in-memory caches, keeping only localStorage + IndexedDB.
    clearDbCache(testDb)
    renderApp('/')

    // The group row and its balance are painted immediately on Frame 1 before IndexedDB resolves.
    const row = screen.getByRole('link', { name: /Lisbon/ })
    expect(row.textContent).toContain('owed to you')
  })

  it('renders GroupScreen and recent expenses synchronously on Frame 1 of a cold notification deep-link', async () => {
    const { groupId } = await seedTrip()
    const first = renderApp(`/groups/${groupId}/expenses`)
    await screen.findByText('Pastel de nata')
    flushPersistedSnapshots()
    first.unmount()

    // Simulate a cold deep-link launch: clear in-memory caches while keeping localStorage + IndexedDB.
    clearDbCache(testDb)
    renderApp(`/groups/${groupId}/expenses`)

    // Header, HeroCard, and expense feed paint immediately on Frame 1 before IndexedDB resolves.
    expect(screen.getByRole('heading', { level: 1, name: 'Lisbon' })).toBeTruthy()
    expect(screen.getByLabelText('Spent by me')).toBeTruthy()
    expect(screen.getByText('Pastel de nata')).toBeTruthy()

    // A partial write (e.g. useGroup resolving before useGroupLedger) preserves the persisted ledger.
    const snap = readPersistedGroup('u-ana', groupId)!
    expect(snap.ledger?.expenses).toHaveLength(1)
    writePersistedGroup('u-ana', { ...snap.detail, pending: new Set() }, undefined, undefined)
    expect(readPersistedGroup('u-ana', groupId)?.ledger?.expenses).toHaveLength(1)
  })

  it('evicts cached group detail when the group is deleted', async () => {
    const { groupId } = await seedTrip()
    renderApp('/')

    const groupLink = await screen.findByRole('link', { name: /Lisbon/ })
    fireEvent.click(groupLink)
    expect(screen.getByRole('heading', { level: 1, name: 'Lisbon' })).toBeTruthy()

    await setGroupDeleted(testDb, groupId, true)
    await waitFor(() => {
      expect(screen.getByText('Group not available')).toBeTruthy()
    })
    expect(dbCache(testDb).groupDetail.has(`u-ana:${groupId}`)).toBe(false)
  })

  it('divides GroupsScreen into time-based sections using trip dates then last expense (ignoring payments), including on cold relaunch', async () => {
    const me = { id: 'u-ana', name: 'Ana' }
    const now = new Date()
    const today = todayISO(now)
    const nextYear = now.getFullYear() + 1
    const lastYear = now.getFullYear() - 1
    await testDb.meta.put({ key: 'seq', value: 1 })

    // 1. Trip with future dates -> Upcoming, even with an expense dated today.
    const upcomingId = await createGroup(testDb, me, {
      name: 'Alps Trip',
      kind: 'trip',
      default_currency: 'EUR',
      trip_start_date: `${nextYear}-06-10`,
      trip_end_date: `${nextYear}-06-17`,
    })
    const upcomingAna = (await testDb.members.where('group_id').equals(upcomingId).toArray())[0]
    await createExpense(
      testDb,
      upcomingId,
      'EUR',
      {
        title: 'Flights',
        notes: '',
        category_id: 'transport',
        expense_date: today,
        original_amount_minor: 10000,
        original_currency: 'EUR',
        fx_rate_micros: 1_000_000,
        payer_split_mode: 'even',
        expense_split_mode: 'even',
        payers: [{ member_id: upcomingAna.id, input: 1 }],
        shares: [{ member_id: upcomingAna.id, input: 1 }],
        items: [],
      },
      me.id,
    )

    // 2. Household with last expense in last year + a payment recorded today -> Last year (payment ignored).
    const flatId = await createGroup(testDb, me, {
      name: 'Old Flat',
      kind: 'household',
      default_currency: 'EUR',
      trip_start_date: null,
      trip_end_date: null,
    })
    const flatAna = (await testDb.members.where('group_id').equals(flatId).toArray())[0]
    const flatOla = await addGhost(testDb, flatId, 'Ola')
    await createExpense(
      testDb,
      flatId,
      'EUR',
      {
        title: 'Groceries',
        notes: '',
        category_id: 'groceries',
        expense_date: `${lastYear}-05-10`,
        original_amount_minor: 4000,
        original_currency: 'EUR',
        fx_rate_micros: 1_000_000,
        payer_split_mode: 'even',
        expense_split_mode: 'even',
        payers: [{ member_id: flatAna.id, input: 1 }],
        shares: [
          { member_id: flatAna.id, input: 1 },
          { member_id: flatOla, input: 1 },
        ],
        items: [],
      },
      me.id,
    )
    await createSettlement(testDb, flatId, {
      from_member_id: flatOla,
      to_member_id: flatAna.id,
      original_amount_minor: 2000,
      original_currency: 'EUR',
      fx_rate_micros: 1_000_000,
      base_currency: 'EUR',
      note: 'Settled late',
      settled_at: today,
    })

    clearDbCache(testDb)
    const first = renderApp('/')
    await screen.findByRole('link', { name: /Alps Trip/ })

    const liveHeadings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    expect(liveHeadings).toEqual(['Upcoming', 'Last year'])

    // Verify cold relaunch paints the exact same sections on Frame 1 from localStorage snapshot.
    flushPersistedSnapshots()
    first.unmount()
    clearDbCache(testDb)
    renderApp('/')

    const snapHeadings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    expect(snapHeadings).toEqual(['Upcoming', 'Last year'])
    expect(screen.getByRole('link', { name: /Old Flat/ })).toBeTruthy()
  })

  it('shows the floating + action menu when groups exist, hides it while a sheet is open, and uses inline EmptyState buttons when empty', async () => {
    // Empty state: inline buttons, no floating + button.
    await testDb.meta.put({ key: 'seq', value: 1 })
    const empty = renderApp('/')
    await screen.findByText('Start a group')
    expect(screen.queryByRole('button', { name: 'Add or join group' })).toBeNull()
    expect(screen.getByRole('button', { name: 'New group' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Join with link' })).toBeTruthy()
    empty.unmount()

    // Non-empty: floating + button opens popover menu with New group and Join with link.
    await seedTrip()
    renderApp('/')
    await screen.findByRole('link', { name: /Lisbon/ })
    const fab = screen.getByRole('button', { name: 'Add or join group' })
    expect(fab.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(fab)
    expect(screen.getByRole('button', { name: 'Close menu' }).getAttribute('aria-expanded')).toBe('true')
    const menu = screen.getByRole('menu', { name: 'Group actions' })
    expect(menu.getAttribute('aria-hidden')).toBe('false')
    const newItem = screen.getByRole('menuitem', { name: 'New group' })
    expect(screen.getByRole('menuitem', { name: 'Join with link' })).toBeTruthy()

    // Choosing New group closes the menu, opens the sheet, and hides the FAB while open.
    fireEvent.click(newItem)
    await screen.findByRole('dialog', { name: 'New group' })
    expect(screen.queryByRole('button', { name: 'Add or join group' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Close menu' })).toBeNull()

    // Closing the sheet restores the closed + button.
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'New group' }), { key: 'Escape' })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Add or join group' })).toBeTruthy()
    })
  })
})
