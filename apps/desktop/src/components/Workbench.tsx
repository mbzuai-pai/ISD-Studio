import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type WorkbenchProps = {
	/** The configuration column: Fields and CollapsibleSections. Scrolls on its own. */
	config: ReactNode;
	/** Accessible name and visible title of the configuration column, e.g. "Prediction setup". */
	configTitle: string;
	/** A quiet line under the title, e.g. "qa.csv · 32 records". */
	configDescription?: ReactNode;
	/** The run action pinned at the foot of the configuration column: the view's one primary Button. */
	action?: ReactNode;
	/** A note under the action, e.g. why it is disabled. */
	actionNote?: ReactNode;
	/** The results column: RunStatus, then results Sections or an EmptyState. */
	children: ReactNode;
	className?: string;
};

/**
 * The run layout shared by Predict, Train and Atlas: a sticky 360px configuration column with the primary action
 * pinned at its foot, and a results column. Below about 960px of content width the columns stack.
 */
export function Workbench({
	config,
	configTitle,
	configDescription,
	action,
	actionNote,
	children,
	className,
}: WorkbenchProps) {
	return (
		<div
			data-slot="workbench"
			className={cn("@container/workbench", className)}
		>
			<div className="grid items-start gap-6 @[60rem]/workbench:grid-cols-[360px_minmax(0,1fr)]">
				<aside
					aria-label={configTitle}
					className={cn(
						"flex min-w-0 flex-col rounded-xl border border-line bg-card",
						"@[60rem]/workbench:sticky @[60rem]/workbench:top-[calc(var(--topbar-height)+24px)]",
						"@[60rem]/workbench:max-h-[calc(100vh-var(--topbar-height)-48px)]",
					)}
				>
					<header className="px-4 pb-1 pt-3.5">
						<h3 className="title-section">{configTitle}</h3>
						{configDescription && (
							<p className="mt-0.5 text-xs text-quiet">{configDescription}</p>
						)}
					</header>
					<div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto px-4 pb-4 pt-3">
						{config}
					</div>
					{action && (
						<footer className="grid gap-2 rounded-b-xl border-t border-line bg-card px-4 py-3.5 [&_[data-slot=button]]:w-full">
							{action}
							{actionNote && (
								<p className="text-center text-xs text-quiet">{actionNote}</p>
							)}
						</footer>
					)}
				</aside>
				<div className="grid min-w-0 content-start gap-4">{children}</div>
			</div>
		</div>
	);
}
