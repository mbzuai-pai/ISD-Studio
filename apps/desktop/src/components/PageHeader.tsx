import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type PageHeaderProps = {
	title: ReactNode;
	/** One or two lines on what this page is for. */
	description?: ReactNode;
	/** Small uppercase label above the title, e.g. the nav group. */
	eyebrow?: ReactNode;
	/** The page's actions, right-aligned. At most one primary Button. */
	actions?: ReactNode;
	/** Badges or metadata under the description. */
	meta?: ReactNode;
	className?: string;
};

/** The top of a page: title (20px, 500), description, actions. One per page, directly inside the shell's main. */
export function PageHeader({
	title,
	description,
	eyebrow,
	actions,
	meta,
	className,
}: PageHeaderProps) {
	return (
		<header
			data-slot="page-header"
			className={cn(
				"mb-6 flex flex-wrap items-end justify-between gap-x-8 gap-y-4",
				className,
			)}
		>
			<div className="min-w-0 max-w-[72ch]">
				{eyebrow && <p className="eyebrow mb-1.5">{eyebrow}</p>}
				<h2 className="title-page">{title}</h2>
				{description && (
					<p className="mt-1 text-sm text-quiet">{description}</p>
				)}
				{meta && (
					<div className="mt-3 flex flex-wrap items-center gap-2">{meta}</div>
				)}
			</div>
			{actions && (
				<div className="flex shrink-0 flex-wrap items-center gap-2">
					{actions}
				</div>
			)}
		</header>
	);
}
