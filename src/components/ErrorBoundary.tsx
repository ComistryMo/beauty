import { Component, createRef, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  failed: boolean;
}

export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { failed: false };
  private headingRef = createRef<HTMLHeadingElement>();

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("无界妆伴界面错误", error, info.componentStack);
    window.requestAnimationFrame(() => this.headingRef.current?.focus());
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="center-page page-frame" id="main-content">
        <div className="completion-mark error-mark" aria-hidden="true">!</div>
        <h1 ref={this.headingRef} tabIndex={-1}>界面暂时无法继续</h1>
        <p role="alert">实时会话已经停止。刷新页面后，您可以重新选择实时镜面或无相机教程。</p>
        <button className="button primary large" type="button" onClick={() => window.location.reload()}>
          安全刷新
        </button>
      </main>
    );
  }
}
