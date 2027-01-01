// A cell of which not all has room in the table, to be read as a whole.
import { useEffect, useRef } from "react";
import { PopoverContent } from "@/components/ui/popover";
import { isMod } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { Marked } from "./Cell";

export function Opened({
	name,
	isCode,
	find,
	text,
	isCut,
	onCopy,
	onGoes,
	onClosed,
}: {
	/** Of its column. */
	name: string;
	isCode: boolean;
	find: string | undefined;
	text: string;
	/** The rest of it is on its way. */
	isCut: boolean;
	onCopy: () => void;
	/** To the one below or above it. */
	onGoes: (by: 1 | -1) => void;
	onClosed: () => void;
}) {
	return (
		<PopoverContent
			aria-label={name}
			tabIndex={0}
			collisionPadding={8}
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
			onCloseAutoFocus={(event) => {
				event.preventDefault();
				onClosed();
			}}
			className={cn(
				"wrap-anywhere max-h-60 max-w-md select-text overflow-y-auto whitespace-pre-wrap p-2.5 text-sm",
				isCode && "font-mono",
			)}
		>
			<Words text={text} find={find} />
			{isCut && "…"}
		</PopoverContent>
	);
}

/** They are seen from where the first of what was looked for stands. */
function Words({ text, find }: { text: string; find: string | undefined }) {
	const words = useRef<HTMLSpanElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: for each text anew
	useEffect(() => {
		words.current?.querySelector("mark")?.scrollIntoView({ block: "nearest" });
	}, [text]);
	return (
		<span ref={words}>
			<Marked shown={text} text={text} kind="text" find={find} />
		</span>
	);
}
