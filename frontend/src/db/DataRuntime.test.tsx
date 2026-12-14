import 'fake-indexeddb/auto'
import { render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DataValue } from './DataContext'
import { DataRuntime } from './DataRuntime'

afterEach(() => {
  vi.unstubAllGlobals()
})

// Rendered in StrictMode (src/test/setup.ts), the runtime mounts, cleans up
// and mounts again, as it does on a sign-in switch or a hot reload. The
// database it hands out last must still be open: a reused instance closed by
// the first cleanup failed every query with DatabaseClosedError.
it('hands out a database that is still open after a remount', async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  const onReady = vi.fn<(v: DataValue | null) => void>()
  const props = { toast: vi.fn(), navigate: vi.fn(), setMe: vi.fn(), onReady, onSyncStatus: vi.fn() }
  const { rerender, unmount } = render(<DataRuntime userId="u1" {...props} />)
  await waitFor(() => expect(onReady).toHaveBeenLastCalledWith(expect.objectContaining({ db: expect.anything() })))
  const first = onReady.mock.lastCall![0]!
  await expect(first.db.outbox.count()).resolves.toBe(0)

  // Switching accounts closes the old database and opens the new one.
  rerender(<DataRuntime userId="u2" {...props} />)
  await waitFor(() => expect(onReady.mock.lastCall![0]?.db).not.toBe(first.db))
  const second = onReady.mock.lastCall![0]!
  expect(second.db.name).not.toBe(first.db.name)
  await expect(second.db.outbox.count()).resolves.toBe(0)
  expect(first.db.isOpen()).toBe(false)

  unmount()
  expect(onReady).toHaveBeenLastCalledWith(null)
})
