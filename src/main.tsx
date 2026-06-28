const devLoaders = import.meta.glob('./dev/reactGrab.ts')

if (import.meta.env.DEV) {
  void devLoaders['./dev/reactGrab.ts']?.()
}

import { render } from 'solid-js/web'
import App from './App'
import './styles/theme.css'
import './styles/global.css'
import './styles/tailwind.css'

const root = document.getElementById('root')
if (!root) throw new Error('Opal: #root element missing from index.html')

render(() => <App />, root)
