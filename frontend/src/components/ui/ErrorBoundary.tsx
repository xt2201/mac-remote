import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  errorName: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, errorName: "" };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, errorName: error.name || "Error" };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[MacRemote] Render error:", error.name, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <main className="flex h-dvh flex-col items-center justify-center gap-3 bg-background p-6 text-center text-foreground">
          <h1 className="m-0 text-xl font-bold">Đã xảy ra lỗi giao diện</h1>
          <p className="m-0 text-sm text-muted-foreground">({this.state.errorName}) Hãy tải lại ứng dụng.</p>
          <button
            type="button"
            className="ui-btn primary"
            onClick={() => window.location.reload()}
          >
            Tải lại
          </button>
        </main>
      );
    }
    return this.props.children;
  }
}
