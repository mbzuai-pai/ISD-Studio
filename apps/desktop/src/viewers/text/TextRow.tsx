// One row of a file: a line of it, or a part of one that is wrapped.
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { type Laid, letterAt, ROW, rowAt, runsOf, xOf } from "./lay";
import { partOf, type Spot, type Stretch } from "./text";
import type { Tone, Toned } from "./tones";

/** The button for the rest of a line that is cut takes so much at its end, in pixels. */
export const MORE = 28;
export type DrawnRow = {
	line: number;
	/** Undefined until the line is here. */
	laid?: Laid;
	/** Which one of the line. */
	nth: number;
	/** From the head of the view, in pixels. */
	y: number;
};

const TONES: { [tone in Tone | "none"]: string } = {
	none: "",
	quiet: "text-quiet",
	warning: "text-warning",
	danger: "text-danger",
};
const within = (at: number, from: number, to: number) =>
	Math.min(Math.max(at, from), to);

export function TextRow({
	row: { line, laid, nth, y },
	number: n,
	inFile,
	gutter,
	left,
	room,
	tones,
	hits,
	stretch,
	caret,
	isBright,
	isHere,
	onOpens,
}: {
	row: DrawnRow;
	/** Its number in the file, from 0, where that is known and stands in this row. */
	number: number | undefined;
	/** The number of its line in the file, from 0. */
	inFile: number;
	/** The width of the numbers. */
	gutter: number;
	/** So far the view was moved to the right. */
	left: number;
	/** The width for the text. */
	room: number;
	/** What is told by a colour. */
	tones: readonly Toned[];
	/** Where the line has what was looked for. */
	hits: readonly (readonly [number, number])[];
	stretch: Stretch | undefined;
	caret: Spot | undefined;
	isBright: boolean;
	/** Somebody is in this line, and has nothing selected. */
	isHere: boolean;
	onOpens: () => void;
}) {
	const row = laid?.rows[nth];
	const isLast = laid && nth === laid.rows.length - 1;
	const place = { top: y, height: ROW };
	const number = n !== undefined && (
		<span
			data-slot="text-number"
			className={cn(
				"absolute left-0 z-10 bg-ink text-right text-quiet",
				isBright && "text-chalk",
			)}
			style={{ width: gutter, paddingRight: 14 }}
		>
			{n + 1}
		</span>
	);
	if (!laid || !row)
		return (
			<div className="absolute inset-x-0" style={place}>
				{number}
				<i
					aria-hidden
					data-slot="text-awaited"
					className="absolute top-1.5 h-1.5 w-40 max-w-1/2 animate-late rounded-full bg-fill"
					style={{ left: gutter }}
				/>
			</div>
		);
	const { line: letters } = laid;
	const begins = xOf(letters, row.from);
	const xIn = (at: number) =>
		gutter + row.indent - left + xOf(letters, at) - begins;
	// Of a line that goes on far beyond the pane only what is in sight is drawn.
	const from = Math.max(row.from, letterAt(letters, begins + left - 1));
	const to = Math.min(
		row.to,
		letterAt(letters, begins + left - row.indent + room) + 2,
	);
	/** Somebody is at this place, and has nothing selected there. */
	const isOn = (begin: number) =>
		!stretch && caret?.line === line && caret.at === begin;
	const marks = hits
		.filter(([begin, end]) => end > from && begin < to)
		.map(([begin, end]) => ({
			of: [within(begin, from, to), within(end, from, to)] as const,
			isOn: isOn(begin),
		}));
	const part = stretch && partOf(stretch, line);
	const taken = part && {
		from: within(part.from, from, to),
		to: within(part.to, from, to),
		// The end of the line is a letter too.
		isOn: isLast && !laid.isShort && part.isOn,
	};
	const isIn = (
		at: number,
		[begin, end]: readonly [number, number, ...Tone[]],
	) => at >= begin && at < end;
	const toned = tones.filter(([begin, end]) => end > from && begin < to);
	const toneAt = (at: number) => {
		const tone = toned.find((tone) => isIn(at, tone))?.[2] ?? "none";
		// On the colour of a selection quiet letters would be hard to read.
		return tone === "quiet" && taken && isIn(at, [taken.from, taken.to])
			? "none"
			: tone;
	};
	const borders = [
		...marks.flatMap(({ of }) => of),
		...(taken ? [taken.from, taken.to] : []),
		...toned.map(([begin]) => begin),
		...toned.map(([, end]) => end),
	];
	const box = (from: number, to: number, more = 0) => ({
		left: xIn(from),
		width: xIn(to) - xIn(from) + more,
	});
	return (
		<div data-slot="text-row" className="absolute inset-x-0" style={place}>
			{isHere && (
				<i
					aria-hidden
					data-slot="text-here"
					className="absolute inset-y-0 bg-fill/70"
					style={{ left: gutter - 6, right: 0 }}
				/>
			)}
			{number}
			{taken && (taken.to > taken.from || taken.isOn) && (
				<i
					aria-hidden
					data-slot="text-taken"
					className="absolute inset-y-0 bg-chalk/24 forced-color-adjust-none forced-colors:bg-[Highlight]"
					style={box(taken.from, taken.to, taken.isOn ? letters.cell : 0)}
				/>
			)}
			{marks.map(({ of: [begin, end], isOn }) => (
				<i
					key={begin}
					aria-hidden
					data-slot="text-hit"
					data-on={isOn || undefined}
					className={cn(
						"absolute inset-y-px rounded-xs forced-colors:hidden",
						isOn ? "bg-found-on" : "bg-found",
					)}
					style={box(begin, end)}
				/>
			))}
			{runsOf(letters, from, to, borders).map(({ from, to, x, sign }) => (
				<span
					key={from}
					title={sign && `A character that is not seen, ${sign}`}
					className={cn(
						"absolute whitespace-pre",
						sign &&
							"top-0.5 h-3.5 rounded-xs text-center leading-3.5 shadow-[inset_0_0_0_1px_var(--outline)] forced-colors:border",
						marks.some(({ of }) => isIn(from, of))
							? "forced-colors:bg-[Mark] forced-colors:text-[MarkText] forced-colors:forced-color-adjust-none"
							: TONES[toneAt(from)],
						marks.some(({ of, isOn }) => isOn && isIn(from, of)) &&
							"forced-colors:outline-2",
						taken &&
							isIn(from, [taken.from, taken.to]) &&
							"forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none",
					)}
					style={{
						left: gutter + row.indent - left + x - begins,
						width: sign && (sign.length + 1) * letters.cell - 2,
						marginLeft: sign && 1,
					}}
				>
					{sign ?? letters.text.slice(from, to)}
				</span>
			))}
			{caret?.line === line && nth === rowAt(laid.rows, caret.at) && (
				<i
					aria-hidden
					data-slot="text-caret"
					className="invisible absolute inset-y-0 z-10 w-0.5 bg-chalk group-focus/text:visible in-data-pointer:invisible! forced-colors:bg-[CanvasText]"
					style={{ left: xIn(Math.min(caret.at, letters.text.length)) - 1 }}
				/>
			)}
			{isLast && laid.isShort && to === row.to && (
				<Tooltip content="Show the rest of the line">
					<button
						type="button"
						tabIndex={-1}
						aria-label={`Show all of line ${inFile + 1}`}
						data-slot="text-more"
						className="absolute top-0.5 ml-1 h-3.5 rounded-sm bg-fill px-1.5 text-quiet leading-2.5 hover:text-chalk forced-colors:border"
						style={{ left: xIn(row.to) }}
						onPointerDown={(event) => event.stopPropagation()}
						onClick={onOpens}
					>
						…
					</button>
				</Tooltip>
			)}
		</div>
	);
}
