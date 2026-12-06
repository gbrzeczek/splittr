/**
 * Branded launch surface matching the static shell in index.html, used while
 * first-visit auth or a cold deep-linked lazy route chunk loads so the screen
 * never flashes solid black.
 */
export function LaunchShell() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg" aria-hidden="true">
      <svg className="size-16 rounded-lg" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg">
        <rect width="512" height="512" rx="112" fill="#007AFF" />
        <g transform="rotate(-35 256 256)">
          <path d="M106 244a150 150 0 0 1 300 0z" fill="#FFFFFF" />
          <path d="M406 268a150 150 0 0 1-300 0z" fill="#FFFFFF" fillOpacity="0.62" />
        </g>
      </svg>
    </div>
  )
}
