// The notice (docs/design/design-system.md, section 4): what stops the workspace has one place, a line under the title row across
// the canvas and the agent panel, with the warning glyph, what still works and one action. It pushes what is under it down once,
// when it comes, and never lies over anything: each region leaves its room under its own first row (`NoticeRoom`).
import { TriangleAlert } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type Notice = {
	/** What stopped, and what still works. */
	text: string;
	action?: { label: string; onSelect: () => void };
};

export function ShellNotice({
	notice,
	over,
	onHeight,
}: {
	notice?: Notice | null;
	/** It lies in the room that the regions leave for it; else, below 868 px, it is a row of the window. */
	over: boolean;
	/** How high it is now: a narrow window breaks its line. */
	onHeight: (height: number) => void;
}) {
	const ref = useRef<HTMLDivElement>(null);
	const tell = useRef(onHeight);
	tell.current = onHeight;
	useLayoutEffect(() => {
		tell.current(ref.current?.offsetHeight ?? 0);
	});
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		const observer = new ResizeObserver(() => tell.current(el.offsetHeight));
		observer.observe(el);
		return () => observer.disconnect();
	}, []);
	return (
		// It is there before it has something to say, so that a screen reader says what comes into it.
		<div
			ref={ref}
			role="status"
			data-slot="shell-notice"
			className={cn(
				"shrink-0 px-(--row-inset)",
				over && "absolute inset-x-0 top-(--title-row-height) z-10",
			)}
		>
			{notice && (
				<div className="mb-1.5 flex min-h-9 items-center gap-2.5 rounded-md bg-ink-3 px-2 py-1 text-base forced-colors:border">
					<TriangleAlert
						aria-hidden
						className="size-4 shrink-0 self-start text-warning not-forced-colors:mt-1.5 forced-colors:text-[color:CanvasText]"
					/>
					<p className="min-w-0 flex-1">
						{notice.text}{" "}
						{notice.action && (
							<button
								type="button"
								onClick={notice.action.onSelect}
								className={cn(buttonVariants({ variant: "link" }), "min-h-6")}
							>
								{notice.action.label}
							</button>
						)}
					</p>
				</div>
			)}
		</div>
	);
}
