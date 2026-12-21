const devLoaders = import.meta.glob('./dev/reactGrab.ts')

if (import.meta.env.DEV) {
  void devLoaders['./dev/reactGrab.ts']?.()
}

import { render } from '@solidjs/web'
import App from './App'
import {
  disposeServiceWorkerRuntimeOnPageHide,
  registerOpalServiceWorker,
  type ServiceWorkerRuntime,
} from './pwa/runtime'
import { setInstalledServiceWorkerUpdate } from './store'
import './styles/tailwind.css'
import './styles/theme.css'
import './styles/global.css'
import '@opal/canvas-ui/styles.css'
import '@opal/core/dataview/calendar.css'
import '@opal/core/planner.css'
import '@opal/core/template-ui.css'

const root = document.getElementById('root')
if (!root) throw new Error('Opal: #root element missing from index.html')

render(() => <App />, root)

let serviceWorkerRuntime: ServiceWorkerRuntime | null = null

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener(
    'load',
    () => {
      void registerOpalServiceWorker({
        onUpdateReady: setInstalledServiceWorkerUpdate,
      })
        .then((runtime) => {
          serviceWorkerRuntime = runtime
        })
        .catch(() => {
          // Offline support is an enhancement; startup and vault access remain usable without it.
        })
    },
    { once: true },
  )

  window.addEventListener('pagehide', (event) => {
    if (!disposeServiceWorkerRuntimeOnPageHide(event, serviceWorkerRuntime)) return
    serviceWorkerRuntime = null
  })
}
