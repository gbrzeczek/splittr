import { readFileSync } from 'node:fs'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import { VitePWA } from 'vite-plugin-pwa'
import { bundleBudget } from './bundleBudget.ts'

// The launch mark painted before any JS runs (index.html) and by <LaunchShell />
// comes from one source — the app icon — and the launch background from the
// --bg design token, so the static and React shells can't drift apart.
function launchShell(): Plugin {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
  const mark = () => read('./public/icons/icon.svg').replace(/>\s+</g, '><').trim()
  const bg = () => {
    const css = read('./src/styles/tokens.css')
    const values = [...css.matchAll(/--bg:\s*([^;]+);/g)].map((m) => m[1].trim())
    if (values.length < 2) throw new Error('launchShell: expected light and dark --bg tokens in tokens.css')
    return { light: values[0], dark: values[1] }
  }
  const id = 'virtual:launch-mark'
  return {
    name: 'splittr-launch-shell',
    resolveId: (source) => (source === id ? `\0${id}` : undefined),
    load: (resolved) => (resolved === `\0${id}` ? `export default ${JSON.stringify(mark())}` : undefined),
    transformIndexHtml: {
      order: 'pre',
      handler: (html) => {
        const { light, dark } = bg()
        return html
          .replace('<!--launch-mark-->', mark().replace('<svg ', '<svg class="launch-mark" '))
          .replaceAll('__LAUNCH_BG_LIGHT__', light)
          .replaceAll('__LAUNCH_BG_DARK__', dark)
      },
    },
  }
}

export default defineConfig({
  plugins: [
    launchShell(),
    bundleBudget(),
    react(),
    tailwindcss(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectRegister: false,
      registerType: 'prompt',
      manifest: {
        id: '/',
        name: 'Splittr',
        short_name: 'Splittr',
        description: 'Split expenses with friends — works offline.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        display_override: ['standalone'],
        orientation: 'portrait',
        // Relaunching (icon, shortcut, share) reuses the open window.
        launch_handler: { client_mode: ['navigate-existing', 'auto'] },
        background_color: '#F2F2F7',
        theme_color: '#F2F2F7',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        // Long-press the app icon (Android): straight into Quick Add in the last group.
        shortcuts: [
          { name: 'Add expense', short_name: 'Add', url: '/?quick-add=1', icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }] },
        ],
        // Share a receipt photo into Splittr from another app (sw.ts handles the POST).
        share_target: {
          action: '/share-target',
          method: 'POST',
          enctype: 'multipart/form-data',
          params: { files: [{ name: 'receipt', accept: ['image/*'] }] },
        },
      },
      injectManifest: {
        // App shell, styles, self-hosted Inter and icons are precached so the
        // app opens and renders offline (DESIGN.md §3). Native iOS splash PNGs
        // are cached by iOS at Add-to-Home-Screen time and excluded from SW.
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        globIgnores: ['icons/splash-*.png'],
      },
      devOptions: { enabled: false },
    }),
  ],
  server: {
    port: 5173,
    // The Go API runs on :8080. Origin is kept as-is so the server's
    // same-origin check sees http://localhost:5173 (SPLITTR_BASE_URL in dev).
    proxy: { '/api': { target: 'http://localhost:8080', changeOrigin: false } },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['src/test/setup.ts'],
  },
})
