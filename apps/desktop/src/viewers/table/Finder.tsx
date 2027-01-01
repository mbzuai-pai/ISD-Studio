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
	onEnter,
}: {
	field: RefObject<HTMLInputElement | null>;
	/** "12,480 rows" */
	where: string;
	words: string;
	onWords: (words: string) => void;
	/** What was found, once that is known. */
	count: string | undefined;
	/** To what was found. */
	onEnter: () => void;
}) {
	return (
		<div className="relative flex min-w-0 flex-1 items-center">
			<Search aria-hidden className="absolute left-2 size-3.5 text-quiet" />
			<input
				ref={field}
				type="text"
				aria-label={`Find in ${where}`}
				placeholder={`Find in ${where}`}
				spellCheck={false}
				value={words}
				onChange={({ target }) => onWords(target.value)}
				onKeyDown={(event) => {
					if (event.key === "Escape" && words) {
						event.stopPropagation();
						onWords("");
					} else if (event.key === "Enter" || event.key === "ArrowDown") {
						event.preventDefault();
						onEnter();
					}
				}}
				className={cn(
					"h-7 w-full min-w-0 rounded-md bg-fill pr-2 pl-7 text-sm placeholder:text-quiet forced-colors:outline-1",
					words && "pr-16",
				)}
			/>
			{words && (
				<span className="absolute right-0.5 flex items-center text-quiet text-xs tabular-nums">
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
