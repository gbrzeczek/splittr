// Vitest setup for every test file.
import { configure } from '@testing-library/react'

// Render like main.tsx does, in <StrictMode>: effects mount, clean up and
// mount again, so an effect that can't survive its own cleanup fails here
// (as DataRuntime's reused Dexie instance did with DatabaseClosedError).
configure({ reactStrictMode: true })
