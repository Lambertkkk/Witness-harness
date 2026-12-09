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

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="fatal">
        <h1>界面渲染失败</h1>
        <pre>{error.stack ?? error.message}</pre>
        <button onClick={() => this.setState({ error: null })}>重试</button>
      </div>
    );
  }
}
