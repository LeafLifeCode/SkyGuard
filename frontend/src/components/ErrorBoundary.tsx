import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  title?: string;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message = error instanceof Error ? error.message : String(error);
    return { hasError: true, message };
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, message: '' });
  };

  override render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="sg-error-boundary" role="alert">
          <AlertTriangle size={28} strokeWidth={1.75} aria-hidden="true" />
          <h3>{this.props.title ?? 'Something went wrong'}</h3>
          <p className="sg-muted">
            {this.state.message || 'An unexpected rendering error occurred.'}
          </p>
          <button type="button" className="sg-btn sg-btn--primary" onClick={this.handleReset}>
            <RefreshCw size={14} aria-hidden="true" />
            <span>Retry View</span>
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
