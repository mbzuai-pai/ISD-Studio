// Of an array with more axes than a pane has, the places on those before the last two: the two that are left are the rows and the
// columns. It stands right over the values, and under all that is told of the whole array.
import { type KeyboardEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { cn } from "@/lib/utils";
import { type ArrayEntry, clamp, number } from "./array";

export const Axes = ({
	array: { shape },
	at,
	onAt,
}: {
	array: ArrayEntry;
	at: readonly number[];
	onAt: (at: readonly number[]) => void;
}) => (
	<div className="flex min-w-0 flex-wrap items-center gap-1.5 px-3 pb-2 text-sm tabular-nums">
		{shape.slice(0, -2).map((length, axis) => (
			<Axis
				// biome-ignore lint/suspicious/noArrayIndexKey: an axis is its place
				key={axis}
				label={`Place on axis ${axis}`}
				length={length}
				at={at[axis]}
				onAt={(to) => onAt(at.map((one, i) => (i === axis ? to : one)))}
			/>
		))}
	</div>
);

function Axis({
	label,
	length,
	at,
	onAt,
}: {
	label: string;
	length: number;
	at: number;
	onAt: (at: number) => void;
}) {
	/** While somebody types: it need not be a place yet. */
	const [words, setWords] = useState<string>();
	/** Where it was before that. */
	const was = useRef(at);
	const last = length - 1;
	const isBeyond = words !== undefined && Number(words) > last;
	const goes = (to: number) => {
		setWords(undefined);
		onAt(clamp(to, 0, last));
	};
	/** It is at that place: what is written next is another one. */
	const settles = (field: HTMLInputElement) => {
		flushSync(() => setWords(undefined));
		field.select();
	};
	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		const { key } = event;
		const by = { ArrowUp: 1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[key];
		if (by) goes(at + by);
		else if (key === "Enter") settles(event.currentTarget);
		else if (key === "Escape" && words !== undefined) goes(was.current);
		else return;
		event.preventDefault();
		event.stopPropagation();
	};
	return (
		<span className="flex items-center rounded-md bg-fill pr-1.5 focus-within:shadow-[0_0_0_1.5px_var(--outline)] forced-colors:border">
			<input
				role="spinbutton"
				inputMode="numeric"
				aria-label={label}
				aria-valuenow={at}
				aria-valuemin={0}
				aria-valuemax={last}
				aria-invalid={isBeyond || undefined}
				value={words ?? String(at)}
				style={{ width: `calc(${String(last).length}ch + 14px)` }}
				className={cn(
					"h-7 bg-transparent pr-0.5 pl-1.5 text-right outline-hidden",
					isBeyond && "text-danger",
				)}
				onFocus={({ target }) => target.select()}
				onClick={({ currentTarget }) => settles(currentTarget)}
				onChange={({ target }) => {
					const now = target.value.replace(/\D/g, "");
					if (words === undefined) was.current = at;
					setWords(now);
					// "1" on the way to "16" is a place, and where there is no 16 nobody meant it.
					if (now) onAt(Number(now) <= last ? Number(now) : was.current);
				}}
				onBlur={() => setWords(undefined)}
				onKeyDown={onKeyDown}
			/>
			{/* From where to where they are counted: "5 of 12" would pass for the fifth one. */}
			<span aria-hidden className="pl-1 text-quiet">
				0–{number(last)}
			</span>
			<span role="status" className="sr-only">
				{isBeyond && `From 0 to ${number(last)}`}
			</span>
		</span>
	);
}
