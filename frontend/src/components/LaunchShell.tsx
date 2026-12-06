import launchMark from 'virtual:launch-mark'

/**
 * Branded launch surface matching the static shell in index.html, used while
 * first-visit auth or a cold deep-linked lazy route chunk loads so the screen
 * never flashes solid black. The mark is the app icon, inlined at build time
 * from the same source as index.html's (see vite.config.ts).
 */
export function LaunchShell() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg" aria-hidden="true">
      <span className="block size-16 [&>svg]:block [&>svg]:size-full" dangerouslySetInnerHTML={{ __html: launchMark }} />
    </div>
  )
}
