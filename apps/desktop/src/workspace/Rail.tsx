// The rail (docs/design/design-system.md, section 4): 48 px, on the ground. It switches the sidebar's view, and holds
// Settings at its foot. Below 720 px it folds into a menu button in the top bar.
import type { ReactNode } from "react";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { isSecondClick } from "./doubleClick";
import type { View } from "./views";

export function Rail({
	views,
	current,
	open,
	onPick,
	foot,
}: {
	views: readonly View[];
	/** The view the sidebar shows (or would show). */
	current: string | null;
	/** Whether the sidebar, or its sheet, is open on it. */
	open: boolean;
	onPick: (view: View, opener: HTMLElement) => void;
	/** Settings, at the foot. */
	foot?: ReactNode;
}) {
	// F6 lands on the view the sidebar shows (or would show), else the first.
	const landing = views.find((view) => view.id === current) ?? views[0];
	return (
		<nav
			aria-label="Sidebar views"
			data-region="rail"
			className="focus-inside frame-text flex w-12 shrink-0 flex-col items-center gap-1 border-r border-line bg-ink py-2"
		>
			{views.map((view) => {
				const Icon = view.icon;
				const pressed = open && view.id === current;
				return (
					<Tooltip key={view.id} content={view.title} side="right">
						<button
							type="button"
							aria-label={view.title}
							aria-pressed={pressed}
							data-rail-view={view.id}
							data-initial-focus={view.id === landing?.id || undefined}
							onClick={(event) => {
								if (!isSecondClick(event)) onPick(view, event.currentTarget);
							}}
							className={cn(
								"relative inline-flex size-8 items-center justify-center rounded-md",
								// On, as every toggle: the well, and a bar on the button's own edge, here the one that faces the window's.
								pressed
									? "bg-ink-3 text-chalk hover:bg-ink-4 before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:bg-select forced-colors:before:bg-[Highlight]"
									: "text-quiet hover:bg-ink-3 hover:text-chalk",
							)}
						>
							{Icon && <Icon aria-hidden className="size-4" />}
						</button>
					</Tooltip>
				);
			})}
			<div className="mt-auto flex flex-col items-center gap-1">{foot}</div>
		</nav>
	);
}
