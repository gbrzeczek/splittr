import './styles/index.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { installBadgeClearing } from './lib/badge'
import { installPressFeedback } from './lib/press'
import { installChunkErrorRecovery } from './lib/recovery'
import { initTheme } from './lib/theme'
import { installZoomLock } from './lib/zoomLock'

initTheme()
installChunkErrorRecovery()
installPressFeedback()
installZoomLock()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  // Defer workbox-window loading and SW registration/update checks until after
  // initial page load so cold opens aren't delayed. New versions install in the
  // background and wait until relaunch (no unconditional skipWaiting in sw.ts).
  const register = () => {
    void import('virtual:pwa-register').then(({ registerSW }) => registerSW({ immediate: true }))
    installBadgeClearing()
  }
  if (document.readyState === 'complete') {
    window.setTimeout(register, 0)
  } else {
    window.addEventListener('load', register, { once: true })
  }
}
