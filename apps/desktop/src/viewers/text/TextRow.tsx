// One row of a file: a line of it, or a part of one that is wrapped.
import { cn } from "@/lib/utils";
import { type Laid, letterAt, ROW, runsOf, xOf } from "./lay";
import { partOf, type Spot, type Stretch } from "./text";

export type DrawnRow = {
	line: number;
	/** Undefined until the line is here. */
	laid?: Laid;
	/** Which one of the line. */
	nth: number;
	/** From the head of the view, in pixels. */
	y: number;
};

const within = (at: number, from: number, to: number) =>
	Math.min(Math.max(at, from), to);

export function TextRow({
	row: { line, laid, nth, y },
	isNumbered,
	gutter,
	left,
	room,
	hits,
	isOnHit,
	stretch,
	caret,
	isBright,
	onOpens,
}: {
	row: DrawnRow;
	isNumbered: boolean;
	/** The width of the numbers. */
	gutter: number;
	/** So far the view was moved to the right. */
	left: number;
	/** The width for the text. */
	room: number;
	/** Where the line has what was looked for. */
	hits: readonly (readonly [number, number])[];
	/** And it is the line that somebody went to. */
	isOnHit: boolean;
	stretch: Stretch | undefined;
	caret: Spot | undefined;
	isBright: boolean;
	onOpens: () => void;
}) {
	const row = laid?.rows[nth];
	const isLast = laid && nth === laid.rows.length - 1;
	const place = { top: y, height: ROW };
	const number = isNumbered && (
		<span
			data-slot="text-number"
			className={cn(
				"absolute left-0 z-10 bg-ink text-right text-quiet",
				isBright && "text-chalk",
			)}
			style={{ width: gutter, paddingRight: 14 }}
		>
			{line + 1}
		</span>
	);
	if (!laid || !row)
		return (
			<div className="absolute inset-x-0" style={place}>
				{number}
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
	const marks = hits
		.filter(([begin, end]) => end > from && begin < to)
		.map(([begin, end]) => [within(begin, from, to), within(end, from, to)]);
	const part = stretch && partOf(stretch, line);
	const taken = part && {
		from: within(part.from, from, to),
		to: within(part.to, from, to),
		// The end of the line is a letter too.
		isOn: isLast && !laid.isShort && part.isOn,
	};
	const isIn = (at: number, [begin, end]: readonly number[]) =>
		at >= begin && at < end;
	const borders = [...marks.flat(), ...(taken ? [taken.from, taken.to] : [])];
	const box = (from: number, to: number, more = 0) => ({
		left: xIn(from),
		width: xIn(to) - xIn(from) + more,
	});
	return (
		<div data-slot="text-row" className="absolute inset-x-0" style={place}>
			{number}
			{taken && (taken.to > taken.from || taken.isOn) && (
				<i
					aria-hidden
					data-slot="text-taken"
					className="absolute inset-y-0 bg-chalk/24 forced-color-adjust-none forced-colors:bg-[Highlight]"
					style={box(taken.from, taken.to, taken.isOn ? letters.cell : 0)}
				/>
			)}
			{marks.map(([begin, end]) => (
				<i
					key={begin}
					aria-hidden
					data-slot="text-hit"
					className={cn(
						"absolute inset-y-px rounded-xs forced-colors:hidden",
						isOnHit ? "bg-warning/60" : "bg-warning/25",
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
							"rounded-xs text-center shadow-[inset_0_0_0_1px_var(--outline)] forced-colors:border",
						marks.some((mark) => isIn(from, mark)) &&
							"forced-colors:bg-[Mark] forced-colors:text-[MarkText] forced-colors:forced-color-adjust-none",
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
			{caret?.line === line && (
				<i
					aria-hidden
					data-slot="text-caret"
					className="invisible absolute inset-y-0 z-10 w-0.5 bg-chalk group-focus/text:visible in-data-pointer:invisible! forced-colors:bg-[CanvasText]"
					style={{ left: xIn(Math.min(caret.at, letters.text.length)) - 1 }}
				/>
			)}
			{isLast && laid.isShort && to === row.to && (
				<button
					type="button"
					tabIndex={-1}
					aria-label={`Show all of line ${line + 1}`}
					data-slot="text-more"
					className="absolute top-0.5 ml-1 h-3.5 rounded-sm bg-fill px-1.5 text-quiet leading-2.5 hover:text-chalk forced-colors:border"
					style={{ left: xIn(row.to) }}
					onPointerDown={(event) => event.stopPropagation()}
					onClick={onOpens}
				>
					…
				</button>
			)}
		</div>
	);
}
