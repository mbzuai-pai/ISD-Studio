import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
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
	const aside = useRef<HTMLElement>(null);
	// A hairline under the title while the configuration is scrolled, so clipped fields read as scrolled, not cut.
	const [scrolled, setScrolled] = useState(false);
	// The column's height cap assumes it sits at its sticky top. Above that point, at the top of the page, it starts
	// lower, so the cap would push its foot (and the run action) below the window. Track where it really starts.
	useLayoutEffect(() => {
		const el = aside.current;
		if (!el) return;
		let frame = 0;
		const measure = () => {
			frame = 0;
			el.style.setProperty(
				"--workbench-top",
				`${Math.round(el.getBoundingClientRect().top)}px`,
			);
		};
		const schedule = () => {
			if (!frame) frame = requestAnimationFrame(measure);
		};
		measure();
		document.addEventListener("scroll", schedule, {
			capture: true,
			passive: true,
		});
		window.addEventListener("resize", schedule);
		return () => {
			cancelAnimationFrame(frame);
			document.removeEventListener("scroll", schedule, { capture: true });
			window.removeEventListener("resize", schedule);
		};
	}, []);
	return (
		<div
			data-slot="workbench"
			className={cn("@container/workbench", className)}
		>
			<div className="grid items-start gap-6 @[60rem]/workbench:grid-cols-[360px_minmax(0,1fr)]">
				<aside
					ref={aside}
					aria-label={configTitle}
					className={cn(
						"flex min-w-0 flex-col rounded-xl border border-line bg-card",
						"@[60rem]/workbench:sticky @[60rem]/workbench:top-[calc(var(--topbar-height)+24px)]",
						// Fits between where the column starts (never above its sticky top) and 24px above the window's foot.
						"@[60rem]/workbench:max-h-[min(calc(100vh-var(--topbar-height)-48px),calc(100vh-var(--workbench-top,0px)-24px))]",
					)}
				>
					<header
						className={cn(
							"border-b px-4 pb-1 pt-3.5",
							scrolled ? "border-line" : "border-transparent",
						)}
					>
						<h3 className="title-section">{configTitle}</h3>
						{configDescription && (
							<p className="mt-0.5 text-xs text-quiet">{configDescription}</p>
						)}
					</header>
					<div
						onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}
						className="relative grid min-h-0 flex-1 content-start gap-4 overflow-y-auto px-4 pb-4 pt-3"
					>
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
