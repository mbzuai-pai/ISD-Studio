// The field that leads to a place in an array: "120, 5", or a block as in Python, or the name of a row where the file has names for them.
import { type RefObject, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { type ArrayEntry, number, type Way, wayOf } from "./array";
import type { Names } from "./names";

/** What the field shows of an array with four axes. */
const EXAMPLE = [3, 0, 12, 5];

export function GoTo({
	field,
	array: { shape },
	names,
	onWay,
	onRow,
	onLeave,
	onTell,
}: {
	field: RefObject<HTMLInputElement | null>;
	array: ArrayEntry;
	names?: Names;
	onWay: (way: Way) => void;
	/** To all of a row, or to one value in it. */
	onRow: (row: number, column?: number) => void;
	/** Into the values. */
	onLeave: () => void;
	onTell: (what: string) => void;
}) {
	const [words, setWords] = useState("");
	/** These are the name of no row, as far as was looked. */
	const [missed, setMissed] = useState<{ words: string; why: string }>();
	const asked = useRef("");
	useEffect(
		() => () => {
			asked.current = "";
		},
		[],
	);
	const way = words.trim() ? wayOf(words, shape) : undefined;
	const isPlace = way !== undefined && "at" in way;
	/** What there is on the axis that they go beyond, or on each of them where they are no place. */
	const range =
		way && "beyond" in way
			? `0–${number((shape[way.beyond] ?? 1) - 1)}`
			: shape.length < 2
				? `0–${number((shape[0] ?? 1) - 1)}`
				: shape.map((long) => `0–${long - 1}`).join(", ");
	const there =
		!words.trim() || isPlace
			? undefined
			: way || !names
				? range
				: missed?.words === words && missed.why;
	const goes = async () => {
		if (isPlace) {
			onWay(way);
			setWords("");
			return;
		}
		const nowhere = `No such place: ${range.replaceAll("–", " to ")}`;
		if (!names || !words.trim()) {
			if (there) onTell(nowhere);
			return;
		}
		// It is looked for already.
		if (asked.current === words) return;
		asked.current = words;
		// Somebody has written something else meanwhile.
		const isAsked = () => asked.current === words;
		let why =
			names.looked < names.size
				? `Not in the first ${number(names.looked)} of ${names.name}`
				: `Not in ${names.name}`;
		try {
			// Names can be numbers too, as those of genes are: one that is no place can be such a name, and then it is all of it.
			const row = await names.find(words.trim(), way !== undefined, isAsked);
			if (!isAsked()) return;
			if (row !== undefined) {
				onRow(row);
				setWords("");
				return;
			}
			// "RNA-012, 50": a row by its name, and a place in it.
			const [, name, column] = /^(.+?)\s*,\s*(\d+)$/.exec(words.trim()) ?? [];
			if (shape.length === 2 && name && Number(column) < shape[1]) {
				const row = await names.find(name, false, isAsked);
				if (!isAsked()) return;
				if (row !== undefined) {
					onRow(row, Number(column));
					setWords("");
					return;
				}
			}
		} catch (error) {
			if (!isAsked()) return;
			why = (error as Error).message;
		}
		asked.current = "";
		setMissed({ words, why });
		onTell(way ? nowhere : why);
	};
	return (
		<div className="relative flex items-center">
			<input
				ref={field}
				type="text"
				aria-label="Go to a place"
				aria-invalid={Boolean(there) || undefined}
				placeholder={
					names
						? "Go to row or name"
						: shape.length < 2 || shape.length > EXAMPLE.length
							? "Go to…"
							: shape.length === 2
								? "Go to row, column"
								: `Go to ${EXAMPLE.slice(-shape.length).join(", ")}`
				}
				spellCheck={false}
				value={words}
				onChange={({ target }) => {
					asked.current = "";
					setWords(target.value);
				}}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing) return;
					if (event.key === "Enter") void goes();
					else if (event.key === "Escape") {
						event.stopPropagation();
						setWords("");
						onLeave();
					} else if (event.key === "ArrowDown") onLeave();
					else return;
					event.preventDefault();
				}}
				className={cn(
					"h-7 w-36 rounded-md bg-fill px-2.5 text-ellipsis text-sm tabular-nums outline-hidden placeholder:text-quiet",
					"@max-md:w-28 focus:shadow-[0_0_0_1.5px_var(--outline)] forced-colors:border",
				)}
			/>
			{there && (
				<span className="pointer-events-none absolute top-full right-0 z-40 mt-1 whitespace-nowrap rounded-md bg-ink-2 px-2 py-1 text-quiet text-xs tabular-nums shadow-pop">
					{there}
				</span>
			)}
		</div>
	);
}
