import { Component, type ErrorInfo, type ReactNode } from "react";
import { resolveLocale, translate } from "../../i18n";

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
      const lang = resolveLocale("auto");
      return (
        <main className="flex h-dvh flex-col items-center justify-center gap-3 bg-background p-6 text-center text-foreground">
          <h1 className="m-0 text-xl font-bold">{translate(lang, "errTitle")}</h1>
          <p className="m-0 text-sm text-muted-foreground">
            {translate(lang, "errBody", { name: this.state.errorName })}
          </p>
          <button
            type="button"
            className="ui-btn primary"
            onClick={() => window.location.reload()}
          >
            {translate(lang, "reload")}
          </button>
        </main>
      );
    }
    return this.props.children;
  }
}
