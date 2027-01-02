// The field over a viewer that finds rows or lines by what is in them.
import { ArrowRight, ChevronDown, ChevronUp, Search, X } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function Finder({
	field,
	where,
	words,
	onWords,
	count,
	isNothing = false,
	more,
	offer,
	most,
	clears,
	onStep,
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
	count: ReactNode;
	/** Nothing was: there is nowhere to go. */
	isNothing?: boolean;
	/** What else can be done with what was found: it stands behind the steps. */
	more?: ReactNode;
	/** Something else that the words can mean. */
	offer?: { label: string; onPress: () => void };
	/** So many letters can be looked for. */
	most?: number;
	/** What the button does that empties it. */
	clears: string;
	/** To what was found next, or before: where all stays in sight, and what was found stands somewhere in it. */
	onStep?: (way: 1 | -1) => void;
	/** Whether it did something. */
	onEscape: () => boolean;
	/** To what was found, or to the one before. */
	onEnter: (way: 1 | -1) => void;
	/** Into what is under it. */
	onDown: () => void;
}) {
	return (
		<div
			className={cn(
				"group/finder @container/finder relative flex min-w-40 flex-1 items-center",
				onStep ? "max-w-80" : "max-w-60",
			)}
		>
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
				maxLength={most}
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
					"h-7 w-full min-w-0 text-ellipsis rounded-md bg-fill pr-2 pl-7 text-sm placeholder:text-quiet forced-colors:border",
					// As the message box has it: the caret says where one is, and a bright ring would be the loudest thing here.
					"outline-none focus:shadow-[0_0_0_1.5px_var(--outline)] forced-colors:focus:border-2 forced-colors:focus:border-[Highlight]",
					words &&
						(onStep ? "pr-17 @[200px]/finder:pr-34 @xs/finder:pr-42" : "pr-17"),
				)}
			/>
			{words && (
				<span className="absolute right-0.5 flex items-center gap-1 text-quiet text-xs tabular-nums">
					{count}
					{onStep && (
						<span className="hidden @[200px]/finder:flex">
							<Step
								label="Previous"
								isOff={isNothing}
								onPress={() => onStep(-1)}
							>
								<ChevronUp aria-hidden className="size-3.5" />
							</Step>
							<Step label="Next" isOff={isNothing} onPress={() => onStep(1)}>
								<ChevronDown aria-hidden className="size-3.5" />
							</Step>
							{more}
						</span>
					)}
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={clears}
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
			{offer && (
				<div className="floating absolute top-full right-0 z-30 mt-1 hidden rounded-lg p-1 shadow-card group-focus-within/finder:block">
					<Button
						variant="ghost"
						size="sm"
						className="font-normal"
						onMouseDown={(event) => event.preventDefault()}
						onClick={offer.onPress}
					>
						<ArrowRight aria-hidden />
						{offer.label}
					</Button>
				</div>
			)}
		</div>
	);
}

const Step = ({
	label,
	isOff,
	onPress,
	children,
}: {
	label: string;
	isOff: boolean;
	onPress: () => void;
	children: ReactNode;
}) => (
	<Button
		variant="ghost"
		size="icon-sm"
		aria-label={label}
		disabled={isOff}
		className="size-6"
		// Who types goes on typing.
		onMouseDown={(event) => event.preventDefault()}
		onClick={onPress}
	>
		{children}
	</Button>
);
