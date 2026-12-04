import '@fontsource-variable/inter'
import './styles/index.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import { App } from './App'
import { initTheme } from './lib/theme'

initTheme()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  // A new version activates in the background (skipWaiting + clientsClaim in
  // sw.ts) and is picked up on the next launch. Never force a reload: it
  // would throw away whatever the user is typing.
  registerSW({ immediate: true, onNeedReload: () => {} })
}
