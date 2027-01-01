// The field over the table that finds rows by what is in them, and columns by their names.
import { Search, X } from "lucide-react";
import type { RefObject } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function Finder({
	field,
	where,
	words,
	onWords,
	count,
	onEscape,
	onEnter,
	onDown,
}: {
	field: RefObject<HTMLInputElement | null>;
	/** "12,480 rows" */
	where: string;
	words: string;
	onWords: (words: string) => void;
	/** What was found, once that is known. */
	count: string | undefined;
	/** Whether it did something. */
	onEscape: () => boolean;
	/** To what was found, or to the one before. */
	onEnter: (way: 1 | -1) => void;
	/** Into the table. */
	onDown: () => void;
}) {
	return (
		<div className="relative flex w-40 shrink-0 items-center @md:w-60">
			<Search
				aria-hidden
				className="pointer-events-none absolute left-2 size-3.5 text-quiet"
			/>
			<input
				ref={field}
				type="text"
				aria-label={`Find in ${where}`}
				placeholder={`Find in ${where}`}
				spellCheck={false}
				value={words}
				onChange={({ target }) => onWords(target.value)}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing) {
						// Enter takes what is being written then, and Escape does not.
					} else if (event.key === "Escape") {
						if (onEscape()) event.stopPropagation();
					} else if (event.key === "Enter") {
						event.preventDefault();
						onEnter(event.shiftKey ? -1 : 1);
					} else if (event.key === "ArrowDown") {
						event.preventDefault();
						onDown();
					}
				}}
				className={cn(
					"h-7 w-full min-w-0 rounded-md bg-fill pr-2 pl-7 text-sm placeholder:text-quiet forced-colors:outline-1",
					words && "pr-17",
				)}
			/>
			{words && (
				<span className="absolute right-0.5 flex items-center gap-1 text-quiet text-xs tabular-nums">
					{count}
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Show all rows"
						className="size-6"
						onClick={() => {
							onWords("");
							field.current?.focus();
						}}
					>
						<X aria-hidden className="size-3.5" />
					</Button>
				</span>
			)}
		</div>
	);
}
