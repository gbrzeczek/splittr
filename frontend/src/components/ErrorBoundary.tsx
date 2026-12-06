import { RefreshCw, TriangleAlert } from 'lucide-react'
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { isChunkLoadError, reloadApp, tryAutoReloadForChunkError } from '../lib/recovery'
import { Button } from './ui/Button'
import { EmptyState } from './ui/EmptyState'

interface Props {
  children: ReactNode
  /** When this changes (e.g. route pathname), any caught error resets. */
  resetKey?: string
  /** Override reload action (for tests). */
  onReload?: () => void
}

interface State {
  error: unknown
}

/**
 * Catches unexpected render and lazy-chunk errors so the PWA shows a clean
 * recovery screen instead of going blank.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: unknown): State {
    return { error }
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    if (isChunkLoadError(error)) {
      tryAutoReloadForChunkError(this.props.onReload ? { reload: this.props.onReload } : {})
    }
    if (import.meta.env.DEV) {
      console.error('Unhandled render error:', error, info.componentStack)
    }
  }

  componentDidUpdate(prevProps: Props) {
    if (this.state.error !== null && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null })
    }
  }

  reset = () => {
    this.setState({ error: null })
  }

  reload = () => {
    if (this.props.onReload) {
      this.props.onReload()
      return
    }
    void reloadApp()
  }

  render() {
    if (this.state.error === null) return this.props.children
    const chunk = isChunkLoadError(this.state.error)
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center pt-safe pb-safe">
        <EmptyState
          icon={chunk ? RefreshCw : TriangleAlert}
          title={chunk ? 'Splittr was updated' : 'Something went wrong'}
          subtitle={chunk ? 'Reload to finish opening the latest version.' : 'Reload the app to continue.'}
          action={
            <>
              <Button size="lg" onClick={this.reload}>
                Reload
              </Button>
              {!chunk && (
                <Button variant="ghost" size="md" onClick={this.reset}>
                  Try again
                </Button>
              )}
            </>
          }
        />
      </main>
    )
  }
}
