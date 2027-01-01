import { cn } from "@/lib/utils";

/** All of the cell with the keys: in its place a number is rounded and a text cut short. A number that has no room here is not shown in part either. */
export function Whole({
	kind,
	isCode,
	children,
}: {
	kind: "number" | "text";
	isCode: boolean;
	children: string | undefined;
}) {
	return (
		<div
			data-slot="table-whole"
			className={cn(
				"h-5 min-w-0 flex-1 select-text overflow-clip whitespace-pre text-sm",
				kind === "number" && "flex flex-wrap tabular-nums",
				isCode && "font-mono",
			)}
		>
			{kind === "number" ? (
				<>
					{/* Behind it what has no room goes to a second line, which is not seen. */}
					<i aria-hidden className="h-5 w-px" />
					<span className="h-5">{children}</span>
				</>
			) : (
				<p className="truncate">{children}</p>
			)}
		</div>
	);
}
