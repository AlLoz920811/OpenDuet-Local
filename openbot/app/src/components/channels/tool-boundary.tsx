import { Component, type ReactNode } from "react";
import { HideToolReceipt } from "./tool-line";
import { ToolInvocation } from "./tool-invocation";

/**
 * A component that throws must not take the conversation with it.
 *
 * Browser-authored components render in the transcript from model-supplied arguments, sometimes
 * while a tool call is still streaming. A render failure is isolated to the component card and shown
 * as a user-readable failure line; stacks stay in the developer console.
 */
export class ToolRenderBoundary extends Component<
  { name: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    // Keep stack details out of the conversation while preserving them for component authors.
    console.error(
      "[gallery] a component failed to render",
      this.props.name,
      error,
    );
  }

  render() {
    if (this.state.failed) {
      return <ToolInvocation name={this.props.name} state="failed" />;
    }
    return (
      <HideToolReceipt.Provider value>
        {this.props.children}
      </HideToolReceipt.Provider>
    );
  }
}
