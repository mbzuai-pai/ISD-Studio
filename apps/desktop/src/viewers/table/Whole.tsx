import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** All of the cell with the keys: in its place a number is rounded and a text cut short. A number that has no room here is not shown in part either. */
export function Whole({
	kind,
	isCode,
	isAway,
	isOne,
	children,
}: {
	kind: "number" | "text";
	isCode: boolean;
	/** The cell is out of sight. */
	isAway: boolean;
	/** Nothing else is taken. Otherwise it has to go first where there is little room. */
	isOne: boolean;
	children: string | undefined;
}) {
	const words = useRef<HTMLParagraphElement>(null);
	const [isLong, setLong] = useState(false);
	// As it is drawn now.
	useLayoutEffect(() => {
		const at = words.current;
		setLong(at !== null && at.scrollWidth > at.clientWidth);
	});
	return (
		<div
			data-slot="table-whole"
			className={cn(
				"relative min-w-0 flex-1 select-text whitespace-pre text-sm",
				kind === "number" && "tabular-nums",
				isCode && "font-mono",
				isAway && "text-quiet",
				!isOne && "@max-md:invisible",
			)}
		>
			{kind === "number" && isLong && (
				<i aria-hidden className="absolute not-italic">
					…
				</i>
			)}
			<p
				ref={words}
				className={cn(
					"h-5",
					kind === "text"
						? "truncate whitespace-pre"
						: isLong
							? "invisible overflow-clip"
							: "overflow-clip",
				)}
			>
				{children}
			</p>
		</div>
	);
}
