import {
	CircleCheck,
	CircleExclamationPoint,
	Info,
	TriangleExclamationPoint,
} from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type CalloutProps = {
	tone?: "info" | "success" | "warning" | "danger";
	title?: ReactNode;
	children?: ReactNode;
	/** A Button at the right, e.g. Retry. */
	action?: ReactNode;
	className?: string;
};

const tones = {
	info: { icon: Info, box: "border-line-2 bg-ink-3/60", glyph: "text-quiet" },
	success: {
		icon: CircleCheck,
		box: "border-success/25 bg-success/5",
		glyph: "text-success",
	},
	warning: {
		icon: TriangleExclamationPoint,
		box: "border-warning/25 bg-warning/5",
		glyph: "text-warning",
	},
	danger: {
		icon: CircleExclamationPoint,
		box: "border-danger/30 bg-danger/5",
		glyph: "text-danger",
	},
};

/**
 * A message inside a page: an error after a failed request (danger, role="alert"), a setup warning, a note. The
 * colour is always paired with its icon; the text stays chalk for contrast.
 */
export function Callout({
	tone = "info",
	title,
	children,
	action,
	className,
}: CalloutProps) {
	const { icon: Icon, box, glyph } = tones[tone];
	return (
		<div
			data-slot="callout"
			role={
				tone === "danger" ? "alert" : tone === "warning" ? "status" : undefined
			}
			className={cn(
				"flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm",
				box,
				className,
			)}
		>
			<Icon aria-hidden className={cn("mt-px size-4 shrink-0", glyph)} />
			<div className="min-w-0 flex-1 break-words text-chalk">
				{title && <p className="font-medium">{title}</p>}
				{children && (
					<div className={cn(title && "mt-0.5 text-quiet")}>{children}</div>
				)}
			</div>
			{action && <div className="-my-1 shrink-0">{action}</div>}
		</div>
	);
}
