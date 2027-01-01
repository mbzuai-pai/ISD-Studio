// A cell of which not all has room in the table, to be read as a whole.
import { useLayoutEffect, useRef, useState } from "react";
import { PopoverContent } from "@/components/ui/popover";
import { isMod } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { Marked } from "./Cell";

/** Over so much the text fades where it goes on, in pixels. */
const FADES = 28;

export function Opened({
	name,
	isCode,
	find,
	text,
	onCopy,
	onGoes,
	onClosed,
}: {
	/** Of its column. */
	name: string;
	isCode: boolean;
	find: string | undefined;
	text: string;
	onCopy: () => void;
	/** To the one below or above it. */
	onGoes: (by: 1 | -1) => void;
	onClosed: () => void;
}) {
	return (
		<PopoverContent
			aria-label={name}
			collisionPadding={8}
			onCloseAutoFocus={(event) => {
				event.preventDefault();
				onClosed();
			}}
			// Before it has its place nobody has said how wide it can be, and what was looked for is brought into sight by then.
			className="w-fit max-w-[min(28rem,var(--radix-popover-content-available-width,calc(100vw-16px)))] p-0"
		>
			<Words
				text={text}
				find={find}
				onCopy={onCopy}
				onGoes={onGoes}
				isCode={isCode}
			/>
		</PopoverContent>
	);
}

/** They are seen from where the first of what was looked for stands. Where there is more above or below them, they fade. */
function Words({
	text,
	find,
	isCode,
	onCopy,
	onGoes,
}: {
	text: string;
	find: string | undefined;
	isCode: boolean;
	onCopy: () => void;
	onGoes: (by: 1 | -1) => void;
}) {
	const words = useRef<HTMLDivElement>(null);
	const [more, setMore] = useState({ above: 0, below: 0 });
	const looks = () => {
		const at = words.current;
		if (!at) return;
		const below = at.scrollHeight - at.clientHeight - at.scrollTop;
		const next = {
			above: Math.min(Math.round(at.scrollTop), FADES),
			below: Math.min(Math.round(below), FADES),
		};
		setMore((now) =>
			now.above === next.above && now.below === next.below ? now : next,
		);
	};
	const before = useRef("");
	// biome-ignore lint/correctness/useExhaustiveDependencies: for each text anew
	useLayoutEffect(() => {
		const at = words.current;
		const mark = at?.querySelector("mark");
		// The rest of the same cell has come: whoever is reading it already stays where they are.
		const isRest =
			before.current !== "" && text.startsWith(before.current.slice(0, -1));
		before.current = text;
		// In the middle, so that one sees what stands before it.
		if (at && !(isRest && at.scrollTop > 0))
			at.scrollTop = mark
				? mark.offsetTop - (at.clientHeight - mark.offsetHeight) / 2
				: 0;
		looks();
	}, [text]);
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: it has the keyboard, to be scrolled and copied
		<div
			ref={words}
			// biome-ignore lint/a11y/noNoninteractiveTabindex: as above
			tabIndex={0}
			onScroll={looks}
			onKeyDown={(event) => {
				const at = event.currentTarget;
				const does = (what: () => void) => {
					event.preventDefault();
					event.stopPropagation();
					what();
				};
				const key = event.key.toLowerCase();
				if (isMod(event) && !event.shiftKey && !event.altKey) {
					if (key === "a") does(() => getSelection()?.selectAllChildren(at));
					// Words that are marked in it are copied as anywhere.
					if (key === "c" && getSelection()?.isCollapsed !== false)
						does(onCopy);
				} else if (at.scrollHeight <= at.clientHeight) {
					if (key === "arrowdown") does(() => onGoes(1));
					if (key === "arrowup") does(() => onGoes(-1));
				}
			}}
			className={cn(
				"wrap-anywhere relative max-h-60 select-text overflow-y-auto whitespace-pre-wrap rounded-lg p-2.5 text-sm forced-colors:mask-none!",
				isCode && "font-mono",
			)}
			style={{
				maskImage: `linear-gradient(transparent, black ${more.above}px, black calc(100% - ${more.below}px), transparent)`,
			}}
		>
			<Marked shown={text} text={text} kind="text" find={find} />
		</div>
	);
}
