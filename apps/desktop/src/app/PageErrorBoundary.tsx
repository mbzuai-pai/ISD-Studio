import { CircleExclamationPoint, RotateCw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button, CodeBlock, Section } from "@/components";

type Props = {
	/** When this changes (page, project, dataset), a failed page is tried again. */
	resetKey: string;
	/** Where to go from the failure, e.g. Projects. */
	onLeave: () => void;
	leaveLabel: string;
	children: ReactNode;
};
type State = { error: Error | null };

/**
 * Catches a render error in one page so that the shell (sidebar, top bar, palette) stays usable: the user can switch
 * page, project or dataset, or try again. Without it one bad record blanks the whole window, and the persisted hash
 * and dataset choice bring the blank window back on every reload.
 */
export class PageErrorBoundary extends Component<Props, State> {
	state: State = { error: null };

	static getDerivedStateFromError(error: Error): State {
		return { error };
	}

	componentDidCatch(error: Error, info: ErrorInfo) {
		console.error("Page failed to render", error, info.componentStack);
	}

	componentDidUpdate(previous: Props) {
		if (this.state.error && previous.resetKey !== this.props.resetKey)
			this.setState({ error: null });
	}

	render() {
		const { error } = this.state;
		if (!error) return this.props.children;
		return (
			<Section className="mx-auto mt-6 max-w-2xl">
				<div role="alert" className="grid gap-4">
					<div className="flex items-start gap-3">
						<CircleExclamationPoint
							aria-hidden
							className="mt-0.5 size-5 shrink-0 text-danger"
						/>
						<div className="grid gap-1">
							<h2 className="title-section text-base">
								This page could not be shown
							</h2>
							<p className="text-sm text-quiet">
								The rest of ISD Studio still works. Choose another page, project
								or dataset, or try again.
							</p>
						</div>
					</div>
					<CodeBlock
						label="Error"
						code={error.message || String(error)}
						maxHeight={160}
					/>
					<div className="flex flex-wrap gap-2">
						<Button onClick={() => this.setState({ error: null })}>
							<RotateCw />
							Try again
						</Button>
						<Button variant="ghost" onClick={this.props.onLeave}>
							{this.props.leaveLabel}
						</Button>
					</div>
				</div>
			</Section>
		);
	}
}
