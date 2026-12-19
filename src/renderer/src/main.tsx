import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'

const view = new URLSearchParams(window.location.search).get('view') ?? 'home'
document.body.dataset.view = view

const container = document.getElementById('root')
if (container) {
  createRoot(container).render(<App />)
}
