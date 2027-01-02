// How the values of an array are spread: a bar for each fortieth of the way from the least to the greatest, in the colour that such a
// value has in the cells. So it is their key too, and nothing has to say so.
import { useMemo, useState } from "react";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { rgbText } from "@/pages/atlas/heat";
import { colourAt, type Scale } from "../structure/paint";
import {
	type ArraySummary,
	briefly,
	clamp,
	endText,
	kindsOf,
	meanText,
	number,
} from "./array";

const HIGH = 36;
/** And so high the colours of the scale are under the bars of a matrix. */
const STRIP = 4;
/** One that has any value in it is seen. */
const LEAST = 2;

export type Colours = {
	scale: Scale;
	from: number;
	to: number;
	/** The middle of the scale stands for nothing, and not its beginning. */
	isSigned: boolean;
	/** So much of the scale is used: its strongest colours are for the picture alone. */
	part: number;
};
export const colourOf = (
	{ scale, from, to, isSigned, part }: Colours,
	value: number,
) => {
	const share = clamp((value - from) / (to - from), 0, 1);
	const middle = isSigned ? 0.5 : 0;
	return rgbText(colourAt(scale, middle + (share - middle) * part));
};
/** All colours that the values from the one to the other have, beside each other. */
const fieldOf = (colours: Colours, from: number, to: number) => {
	const [low, high] = [Math.max(from, colours.from), Math.min(to, colours.to)];
	const between = Array.from(
		{ length: 9 },
		(_, i) => low + ((high - low) * i) / 8,
	);
	const stops = [from, ...(low < high ? between : []), to].map(
		(value) =>
			`${colourOf(colours, value)} ${(100 * (value - from)) / (to - from)}%`,
	);
	return `linear-gradient(to right, ${stops.join(", ")})`;
};

export function Summary({
	summary,
	dtype,
	size,
	colours,
	sample,
	onPlace,
}: {
	summary: ArraySummary;
	dtype: string;
	/** How many values there are. */
	size: number;
	colours?: Colours;
	/** It is of so many of the first values alone, "1,000" or "100 × 200", and why. */
	sample?: {
		of: string;
		why: string;
		/** But its ends are those of all of them: how they are spread between these nobody knows. */
		hasEnds?: boolean;
	};
	/** To a value, by its place on each axis. */
	onPlace: (at: readonly number[]) => void;
}) {
	const {
		first_nan,
		first_infinite,
		first_least,
		first_greatest,
		nan,
		infinite,
		zero,
		least,
		greatest,
		mean,
		spread,
		bins,
	} = summary;
	/** The bar that the pointer is on. */
	const [at, setAt] = useState<number>();
	const most = useMemo(() => Math.max(1, ...bins), [bins]);
	const [from, to] = [Number(least), Number(greatest)];
	const edge = (n: number) => from + ((to - from) * n) / bins.length;
	const share = (n: number) => {
		const part = (100 * n) / size;
		// "100 %" would say that there is no other.
		if (n < size && part > 99) return "> 99 %";
		return part >= 1 ? `${Math.round(part)} %` : undefined;
	};
	/** As exact as a bar is wide. */
	const near = (n: number) => {
		const digits = Math.ceil(-Math.log10((to - from) / bins.length));
		return Number(n.toFixed(clamp(digits, 0, 20))) || 0;
	};
	const isOne = least === greatest;
	/** So far apart two bars are. */
	const wide = (to - from) / bins.length;
	/** One bar has more than half of all colours in it: that of its middle would be none that most of its values have. */
	const isBroad = colours !== undefined && wide * 2 > colours.to - colours.from;
	const isCounted = !sample?.hasEnds;
	if (dtype === "bool")
		return (
			<div className="flex px-3 pt-1 pb-3 text-sm tabular-nums">
				{sample ? (
					<Tooltip content={sample.why}>
						<p className="text-quiet">
							Not counted
							<span className="sr-only">. {sample.why}</span>
						</p>
					</Tooltip>
				) : (
					<p>
						{number(size - zero)} true <Share>{share(size - zero)}</Share>
					</p>
				)}
			</div>
		);
	if (!sample && isOne && least !== null && nan + infinite === 0)
		return (
			<p className="px-3 pt-1 pb-3 text-sm tabular-nums">
				All{" "}
				{Number.isInteger(from)
					? endText(least)
					: least.replace(/\B(?=(?:\d{3})+\.)/g, ",")}
			</p>
		);
	const kinds = sample ? undefined : kindsOf(dtype, summary);
	if (kinds && kinds.length <= NAMED) return <Kinds all={kinds} />;
	const odd = [
		{ n: nan, what: "nan", first: first_nan },
		{ n: infinite, what: "inf", first: first_infinite },
		// All zeros are in the one bar already.
		{ n: isOne ? 0 : zero, what: zero === 1 ? "zero" : "zeros" },
	].filter(({ n }) => n > 0);
	return (
		<div
			data-slot="array-summary"
			className="flex flex-wrap items-end gap-x-6 gap-y-1 px-3 pt-1 pb-3 text-sm"
		>
			{least !== null && greatest !== null && (
				// Two ends with all digits of a large whole number are wider than the bars.
				<div className="grid min-w-min max-w-80 flex-1 basis-40 gap-1">
					{bins.length > 1 && (
						<div
							role="img"
							aria-label={
								isCounted
									? `Spread of the values from ${endText(least, wide)} to ${endText(greatest, wide)}, most often near ${briefly(near(edge(bins.indexOf(most) + 0.5)), wide)}`
									: `Colours from ${endText(least, wide)} to ${endText(greatest, wide)}`
							}
							className="flex items-end"
							style={{ height: HIGH + (colours ? STRIP : 0) }}
							onPointerLeave={() => setAt(undefined)}
						>
							{bins.map((n, i) => (
								<i
									// biome-ignore lint/suspicious/noArrayIndexKey: it is its place on the axis
									key={i}
									className="flex h-full min-w-0 flex-1 flex-col justify-end"
									onPointerEnter={isCounted ? () => setAt(i) : undefined}
								>
									<i
										className={cn(
											// The palest colours of the scale are nearly the ground: the edge shows how high they stand.
											"mr-px rounded-t-[1px] border-outline border-t bg-outline forced-colors:bg-[CanvasText]! forced-colors:forced-color-adjust-none",
											(n === 0 || !isCounted) && "border-t-0",
											at !== undefined && at !== i && "opacity-45",
										)}
										style={{
											height:
												isCounted && n > 0
													? Math.max((n / most) * HIGH, LEAST)
													: 0,
											backgroundColor:
												colours && !isBroad
													? colourOf(colours, edge(i + 0.5))
													: undefined,
										}}
									/>
									{/* The whole scale stands under them, also where there is no value and where there are few. */}
									{colours && (
										<i
											data-slot="array-key"
											className="forced-color-adjust-none"
											style={{
												height: STRIP,
												backgroundColor: colourOf(colours, edge(i + 0.5)),
												backgroundImage: isBroad
													? fieldOf(colours, edge(i), edge(i + 1))
													: undefined,
											}}
										/>
									)}
								</i>
							))}
						</div>
					)}
					<div className="flex justify-between gap-3 text-quiet text-xs tabular-nums">
						{at === undefined ? (
							<>
								<End at={first_least} onPlace={onPlace}>
									{endText(least, wide)}
								</End>
								{!isOne && (
									<End at={first_greatest} onPlace={onPlace}>
										{endText(greatest, wide)}
									</End>
								)}
							</>
						) : (
							<>
								<span>
									{briefly(edge(at), wide)} to {briefly(edge(at + 1), wide)}
								</span>
								<span className="text-chalk">
									{number(bins[at])} {bins[at] === 1 ? "value" : "values"}
								</span>
							</>
						)}
					</div>
				</div>
			)}
			{sample && !isCounted ? null : sample ? (
				<Tooltip content={sample.why}>
					<p className="text-quiet tabular-nums">
						Of the first {sample.of} values
						<span className="sr-only">. {sample.why}</span>
					</p>
				</Tooltip>
			) : (
				<p className="flex min-w-0 flex-wrap gap-x-4 whitespace-nowrap text-quiet tabular-nums">
					{mean !== null && spread !== null && !isOne && (
						<Tooltip content="Mean ± standard deviation">
							<span className="text-chalk">
								<span className="sr-only">Mean </span>
								{meanText(mean, spread)}
							</span>
						</Tooltip>
					)}
					{odd.map(({ n, what, first }) => {
						const words = (
							<>
								{number(n)} {what} <Share>{share(n)}</Share>
							</>
						);
						return first ? (
							<Tooltip
								key={what}
								content={`First at ${first.map(number).join(", ")}`}
							>
								<button
									type="button"
									className="-mx-1.5 -my-0.5 rounded-md px-1.5 py-0.5 text-warning hover:bg-fill"
									onClick={() => onPlace(first)}
								>
									{words}
								</button>
							</Tooltip>
						) : (
							<span key={what}>{words}</span>
						);
					})}
				</p>
			)}
		</div>
	);
}
/** The least or the greatest value, which leads to where it stands. */
const End = ({
	at,
	onPlace,
	children,
}: {
	at: readonly number[] | null;
	onPlace: (at: readonly number[]) => void;
	children: string;
}) =>
	at ? (
		<Tooltip content={`First at ${at.map(number).join(", ")}`}>
			<button
				type="button"
				className="-mx-1.5 -my-0.5 rounded-md px-1.5 py-0.5 hover:bg-fill hover:text-chalk"
				onClick={() => onPlace(at)}
			>
				{children}
			</button>
		</Tooltip>
	) : (
		<span>{children}</span>
	);

/** How much of all it is. */
const Share = ({ children }: { children: string | undefined }) =>
	children && <span className="pl-1 opacity-75">{children}</span>;

/** So wide one of them is at most, in px. */
const WIDE = 64;
/** So many kinds have room for what they are and how many there are. */
const NAMED = 12;
/** From so many on a count is told in short, "7.5M", and as it is under the pointer. */
const SHORT = 100_000;
const inShort = new Intl.NumberFormat("en-US", {
	notation: "compact",
	maximumSignificantDigits: 3,
});
/** Classes and small counts: each has its bar, as wide as its count, and no mean says anything about them. */
const Kinds = ({ all }: { all: readonly { value: string; n: number }[] }) => {
	const most = Math.max(1, ...all.map(({ n }) => n));
	const said = all.map(({ n }) => (n < SHORT ? number(n) : inShort.format(n)));
	/** What the longest of them needs. */
	const wide = 7 * Math.max(4, ...said.map((text) => text.length)) + 6;
	return (
		<dl
			data-slot="array-summary"
			className="grid items-end gap-x-1 gap-y-2 px-3 pt-1 pb-3 text-center text-xs tabular-nums"
			// All are as wide as the others, in the last row of them too.
			style={{
				gridTemplateColumns: `repeat(auto-fill, minmax(${wide}px, 1fr))`,
				maxWidth: all.length * Math.max(WIDE, wide + 4),
			}}
		>
			{all.map(({ value, n }, i) => (
				<div key={value} className="grid gap-1">
					<dt className="order-1">{value}</dt>
					<dd className="order-0 flex flex-col justify-end gap-0.5 text-quiet">
						{n < SHORT ? (
							said[i]
						) : (
							<Tooltip content={number(n)}>
								<span>
									<span aria-hidden>{said[i]}</span>
									<span className="sr-only">{number(n)}</span>
								</span>
							</Tooltip>
						)}
						<i
							aria-hidden
							className="rounded-t-[1px] bg-outline forced-colors:bg-[CanvasText]! forced-colors:forced-color-adjust-none"
							style={{ height: n && Math.max((n / most) * HIGH, LEAST) }}
						/>
					</dd>
				</div>
			))}
		</dl>
	);
};
/** Its room, while it is being computed: over the values nothing moves when it comes. */
export const SummaryWaits = ({ hasColours }: { hasColours: boolean }) => (
	<div aria-hidden className="px-3 pt-1 pb-3">
		<div
			className="w-80 max-w-full animate-late"
			style={{ height: 56 + (hasColours ? STRIP : 0) }}
		>
			<div className="h-9 animate-pulse rounded-sm bg-fill motion-reduce:animate-none" />
		</div>
	</div>
);
