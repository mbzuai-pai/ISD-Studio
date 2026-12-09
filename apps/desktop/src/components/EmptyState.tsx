import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type EmptyStateProps = {
	/** A picture (e.g. <InkPicture />) or an icon. Icons are drawn inside a hairline ring. */
	illustration?: ReactNode;
	icon?: ReactNode;
	title: ReactNode;
	/** One line that says what will appear here and how to get it. */
	description?: ReactNode;
	/** The way forward: usually one Button, or a small inline form. */
	action?: ReactNode;
	/** `page` for a first-run screen, `panel` inside a Section, `inline` for a table body. */
	size?: "page" | "panel" | "inline";
	className?: string;
};

/** What to show when there is nothing yet: a picture or an icon, a title, one line and an action. */
export function EmptyState({
	illustration,
	icon,
	title,
	description,
	action,
	size = "panel",
	className,
}: EmptyStateProps) {
	return (
		<div
			data-slot="empty-state"
			className={cn(
				"flex flex-col items-center justify-center text-center",
				size === "page" && "gap-4 py-12",
				size === "panel" && "gap-3 px-6 py-10",
				size === "inline" && "gap-2 px-4 py-8",
				className,
			)}
		>
			{illustration && (
				<div className="mb-1 [&_img]:mx-auto">{illustration}</div>
			)}
			{icon && !illustration && (
				<div className="relative mb-1 grid size-11 place-items-center text-quiet [&_svg]:size-5">
					<span
						aria-hidden
						className="absolute inset-0 rounded-full border border-line"
					/>
					<span
						aria-hidden
						className="absolute inset-[5px] rounded-full border border-line/60 bg-ink-3"
					/>
					<span className="relative">{icon}</span>
				</div>
			)}
			<div className="grid max-w-[44ch] gap-1">
				<p
					className={cn(
						"font-medium text-chalk",
						size === "page" ? "text-xl tracking-[-0.02em]" : "text-sm",
					)}
				>
					{title}
				</p>
				{description && <p className="text-sm text-quiet">{description}</p>}
			</div>
			{action && (
				<div className="mt-2 flex flex-wrap items-center justify-center gap-2">
					{action}
				</div>
			)}
		</div>
	);
}
