import type { ReactNode } from "react";

/** One component in the gallery, under its name. The tests find it by that name. */
export function Section({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}) {
	return (
		<section className="grid gap-3" aria-label={title}>
			<h3 className="eyebrow">{title}</h3>
			{children}
		</section>
	);
}

/** One state of it, under a line that says which. */
export function Row({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}) {
	return (
		<div className="grid gap-1.5">
			<div className="text-xs text-quiet">{label}</div>
			<div className="flex flex-wrap items-center gap-2">{children}</div>
		</div>
	);
}
