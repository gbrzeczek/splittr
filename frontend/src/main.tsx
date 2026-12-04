import '@fontsource-variable/inter'
import './styles/index.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import { App } from './App'
import { installChunkErrorRecovery } from './lib/recovery'
import { initTheme } from './lib/theme'

initTheme()
installChunkErrorRecovery()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  // New versions install in the background and wait until the PWA is closed
  // and reopened (no unconditional skipWaiting in sw.ts), so an open session
  // keeps its matching precached chunks and never loses form input.
  registerSW({ immediate: true })
}
