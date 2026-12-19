import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

class PanelErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="panel" role="alert" style={{ padding: "16px" }}>
        <h2>사이드 패널을 표시하는 중 오류가 발생했습니다.</h2>
        <p>{this.state.error.message}</p>
        <button type="button" onClick={() => this.setState({ error: null })}>다시 시도</button>
      </main>
    );
  }
}

createRoot(document.getElementById("root")!).render(<PanelErrorBoundary><App /></PanelErrorBoundary>);
