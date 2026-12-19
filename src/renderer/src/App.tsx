import { HomeView } from './views/HomeView'
import { OverlayView } from './views/OverlayView'
import { ToastView } from './views/ToastView'

export function App() {
  const view = new URLSearchParams(window.location.search).get('view')
  if (view === 'overlay') return <OverlayView />
  if (view === 'toast') return <ToastView />
  return <HomeView />
}
