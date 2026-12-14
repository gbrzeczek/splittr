import { gzipSync } from 'node:zlib'
import type { Plugin } from 'vite'

// Cold opens are the app's most felt latency (SPEC §1.5, PR #12 cut the
// first-paint JS from 210 to 89 kB gzip). Everything the entry chunk imports
// statically loads before the Groups screen paints, so the build fails when
// that graph grows past the budget or pulls in a dependency meant to stay
// lazy. Raising the budget is fine when it's a decision: say why in the
// commit.

/** First-paint JavaScript budget, gzip bytes. */
export const ENTRY_GZIP_BUDGET = 100 * 1024

/** Dependencies that must only load on demand, and where they belong. */
const LAZY_ONLY: Record<string, string> = {
  '/node_modules/dexie/': 'DataRuntime (IndexedDB opens after first paint)',
  '/node_modules/recharts/': 'the Charts tab',
  '/node_modules/workbox-window/': 'service worker registration after load',
  '/node_modules/@fontsource-variable/': 'the PNG summary card',
  '/node_modules/@simplewebauthn/': 'passkey sign-in',
  '/src/db/sync.ts': 'DataRuntime',
  '/src/db/mutations.ts': 'DataRuntime',
}

interface ChunkInfo {
  type: 'chunk'
  isEntry: boolean
  imports: string[]
  moduleIds: string[]
  code: string
}

export function bundleBudget(): Plugin {
  return {
    name: 'splittr-bundle-budget',
    apply: 'build',
    generateBundle(_options, bundle) {
      const chunks = new Map<string, ChunkInfo>()
      for (const [file, out] of Object.entries(bundle)) {
        if (out.type === 'chunk') chunks.set(file, out as unknown as ChunkInfo)
      }
      const entries = [...chunks].filter(([, c]) => c.isEntry).map(([f]) => f)
      // The service worker is built separately and has its own entry.
      if (entries.length === 0) return
      const initial = new Set<string>()
      const visit = (file: string) => {
        if (initial.has(file) || !chunks.has(file)) return
        initial.add(file)
        for (const dep of chunks.get(file)!.imports) visit(dep)
      }
      entries.forEach(visit)

      let gzip = 0
      const problems: string[] = []
      for (const file of initial) {
        const chunk = chunks.get(file)!
        gzip += gzipSync(chunk.code).length
        for (const id of chunk.moduleIds) {
          for (const [needle, where] of Object.entries(LAZY_ONLY)) {
            if (id.includes(needle)) problems.push(`${file} statically includes ${id.slice(id.indexOf(needle))}, which belongs in ${where}`)
          }
        }
      }
      const kb = (n: number) => `${(n / 1024).toFixed(1)} kB`
      if (gzip > ENTRY_GZIP_BUDGET) {
        problems.push(`first-paint JS is ${kb(gzip)} gzip (${[...initial].join(', ')}), over the ${kb(ENTRY_GZIP_BUDGET)} budget in bundleBudget.ts`)
      }
      if (problems.length) this.error(`Bundle budget:\n  ${[...new Set(problems)].join('\n  ')}`)
      this.info(`first-paint JS ${kb(gzip)} gzip of ${kb(ENTRY_GZIP_BUDGET)} budget`)
    },
  }
}
