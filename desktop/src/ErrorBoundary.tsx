import { Component, type ErrorInfo, type ReactNode } from "react";

/** Renders the real failure instead of a silent blank window. */
export class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[witness] render failed", error, info.componentStack);
  }

  // Errors outside the React tree (timers, IPC callbacks) never reach
  // getDerivedStateFromError — catch them at the window level too.
  private onWindowError = (e: ErrorEvent) => {
    if (e.error instanceof Error) this.setState({ error: e.error });
  };

  private onUnhandledRejection = (e: PromiseRejectionEvent) => {
    const reason = e.reason;
    this.setState({
      error: reason instanceof Error ? reason : new Error(String(reason)),
    });
  };

  componentDidMount() {
    window.addEventListener("error", this.onWindowError);
    window.addEventListener("unhandledrejection", this.onUnhandledRejection);
  }

  componentWillUnmount() {
    window.removeEventListener("error", this.onWindowError);
    window.removeEventListener("unhandledrejection", this.onUnhandledRejection);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="m-6 max-w-2xl rounded-[var(--radius-card)] border border-[var(--color-line-strong)] bg-[var(--color-elevated)] p-4 text-[var(--color-primary)]">
        <h1 className="m-0 text-[length:var(--font-size-section)] font-semibold">界面渲染失败</h1>
        <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap font-code text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
          {error.stack ?? error.message}
        </pre>
        <button
          type="button"
          onClick={() => this.setState({ error: null })}
          className="focus-ring mt-3 rounded-[var(--radius-control)] border border-[var(--color-line-strong)] px-3 py-1.5 text-[length:var(--font-size-meta)]"
        >
          重试
        </button>
      </div>
    );
  }
}
