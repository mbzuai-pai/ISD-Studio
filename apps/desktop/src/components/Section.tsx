import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/utils";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "./ui/collapsible";

export type SectionProps = {
	title?: ReactNode;
	/** A quiet line under the title. */
	description?: ReactNode;
	/** Small uppercase label above the title. */
	eyebrow?: ReactNode;
	/** Buttons or badges at the right of the header. */
	actions?: ReactNode;
	/** No body padding: for a DataTable or a figure that runs to the edges. */
	flush?: boolean;
	/** Heading level of the title (default 3). */
	level?: 2 | 3 | 4;
	id?: string;
	className?: string;
	bodyClassName?: string;
	"aria-label"?: string;
	children?: ReactNode;
};

const panel = "min-w-0 rounded-xl border border-line bg-card";

function Heading({
	level = 3,
	children,
	id,
	className,
}: {
	level?: 2 | 3 | 4;
	children: ReactNode;
	id?: string;
	className?: string;
}) {
	const Tag = `h${level}` as "h3";
	return (
		<Tag id={id} className={cn("title-section", className)}>
			{children}
		</Tag>
	);
}

/** A panel: ink-2 on ink with a hairline, 14px radius, a header (title, description, actions) and a body. */
export function Section({
	title,
	description,
	eyebrow,
	actions,
	flush,
	level,
	id,
	className,
	bodyClassName,
	children,
	...props
}: SectionProps) {
	const hasHeader = title || description || actions || eyebrow;
	return (
		<section
			id={id}
			data-slot="section"
			aria-label={props["aria-label"]}
			className={cn(panel, className)}
		>
			{hasHeader && (
				<header
					className={cn(
						"flex items-start justify-between gap-4 px-4 pt-3.5",
						flush ? "pb-3" : "pb-0",
					)}
				>
					<div className="min-w-0">
						{eyebrow && <p className="eyebrow mb-1">{eyebrow}</p>}
						{title && <Heading level={level}>{title}</Heading>}
						{description && (
							<p className="mt-0.5 text-xs text-quiet">{description}</p>
						)}
					</div>
					{actions && (
						<div className="flex shrink-0 items-center gap-2">{actions}</div>
					)}
				</header>
			)}
			{children != null && (
				<div
					className={cn(
						flush ? "" : hasHeader ? "px-4 pb-4 pt-3" : "p-4",
						bodyClassName,
					)}
				>
					{children}
				</div>
			)}
		</section>
	);
}

export type CollapsibleSectionProps = Omit<SectionProps, "flush"> & {
	defaultOpen?: boolean;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	/** Render without the panel chrome, for a collapsible group inside another Section. */
	bare?: boolean;
};

/**
 * A Section whose body folds away behind a chevron. Replaces <details> panels. The whole header is the toggle; the
 * actions stay outside it.
 */
export function CollapsibleSection({
	title,
	description,
	eyebrow,
	actions,
	level,
	id,
	className,
	bodyClassName,
	defaultOpen = true,
	open,
	onOpenChange,
	bare,
	children,
	...props
}: CollapsibleSectionProps) {
	const [inner, setInner] = useState(defaultOpen);
	const isOpen = open ?? inner;
	const setOpen = (v: boolean) => {
		setInner(v);
		onOpenChange?.(v);
	};
	return (
		<Collapsible open={isOpen} onOpenChange={setOpen} asChild>
			<section
				id={id}
				data-slot="collapsible-section"
				aria-label={props["aria-label"]}
				className={cn(!bare && panel, className)}
			>
				<header className={cn("flex items-center gap-2", bare ? "" : "pr-3")}>
					<Heading level={level} className="min-w-0 flex-1">
						<CollapsibleTrigger
							className={cn(
								"group/trigger flex w-full min-w-0 items-start gap-2 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
								bare ? "py-1.5" : "px-4 py-3.5",
							)}
						>
							<ChevronRight
								aria-hidden
								className="mt-0.5 size-4 shrink-0 text-quiet transition-transform duration-150 group-hover/trigger:text-chalk group-data-[state=open]/trigger:rotate-90"
							/>
							<span className="min-w-0">
								{eyebrow && (
									<span className="eyebrow mb-1 block">{eyebrow}</span>
								)}
								{title && <span className="block">{title}</span>}
								{description && (
									<span className="mt-0.5 block text-xs font-normal text-quiet">
										{description}
									</span>
								)}
							</span>
						</CollapsibleTrigger>
					</Heading>
					{actions && (
						<div className="flex shrink-0 items-center gap-2">{actions}</div>
					)}
				</header>
				<CollapsibleContent>
					<div
						className={cn(
							bare ? "pb-2 pl-6 pt-1" : "px-4 pb-4 pt-0",
							bodyClassName,
						)}
					>
						{children}
					</div>
				</CollapsibleContent>
			</section>
		</Collapsible>
	);
}
