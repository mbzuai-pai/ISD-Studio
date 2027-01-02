// The arrays of a file by name, each with its shape. The keys go through them, and the one that they are on is shown.
import {
	type KeyboardEvent,
	useEffect,
	useEffectEvent,
	useId,
	useRef,
	useState,
} from "react";
import { cn } from "@/lib/utils";
import { Finder } from "../Finder";
import { type ArrayEntry, clamp, number, shapeText } from "./array";

const ROW = 30;
/** Where the shape stands under the name. */
const ROWS = 46;
/** What a letter takes, about, and what stands round a name and its shape. */
const LETTER = 7;
const AROUND = 44;
/** So long nobody has to have typed, in ms, until it is said how many were found. */
const TYPES = 500;
/** More than these are looked for by name. */
const MANY = 12;
/** So many rows beside those in sight are drawn too. */
const AHEAD = 10;

/** What is in the list: an array, or what the file says of itself. */
export const ABOUT = "\u0000about";

export function ArrayList({
	name,
	arrays,
	more,
	hasAbout,
	shown,
	isBeside,
	onShow,
	onEnter,
	onFound,
	onTell,
}: {
	/** Of the file. */
	name: string;
	arrays: readonly ArrayEntry[];
	/** So many more there are in the file. */
	more: number;
	hasAbout: boolean;
	/** The name of the one that is shown. */
	shown: string | undefined;
	/** It stands beside this list: then the keys show each that they come to, and else the one on which Enter is pressed. */
	isBeside: boolean;
	onShow: (name: string) => void;
	/** Into the one that is shown. */
	onEnter: () => void;
	/** Whether the one that is shown is among those that were found. */
	onFound: (isFound: boolean) => void;
	onTell: (what: string) => void;
}) {
	const id = useId();
	const list = useRef<HTMLDivElement>(null);
	const field = useRef<HTMLInputElement>(null);
	const [words, setWords] = useState("");
	const find = words.trim().toLowerCase().split(/\s+/);
	const found = arrays.filter(({ name }) =>
		find.every((word) => name.toLowerCase().includes(word)),
	);
	// What the file says of itself comes first: under hundreds of arrays nobody would find it.
	const isAbout = hasAbout && find.every((word) => "metadata".includes(word));
	const rows = [
		...(isAbout ? [{ name: ABOUT, shape: "" }] : []),
		...found.map((one) => ({ name: one.name, shape: shapeText(one) })),
	];
	const isFound = rows.some(({ name }) => name === shown);
	const finds = useEffectEvent(() => onFound(isFound));
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever that has changed
	useEffect(() => finds(), [isFound]);
	const [reached, setReached] = useState(shown);
	const on = isBeside ? shown : reached;
	const at = rows.findIndex(({ name }) => name === on);
	const count = words.trim() ? found.length : undefined;
	const tells = useEffectEvent(() => {
		if (count !== undefined)
			onTell(count === 1 ? "1 array" : `${number(count)} arrays`);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: for other words the same number is news too
	useEffect(() => {
		const timer = setTimeout(() => tells(), TYPES);
		return () => clearTimeout(timer);
	}, [words, count]);
	// Names of parameters are long, and with their beginnings cut all layers would look the same: where there is no room beside a name its
	// shape stands under it.
	const [isTight, setTight] = useState(false);
	const high = isTight ? ROWS : ROW;
	const longest = Math.max(
		0,
		...arrays.map((one) => one.name.length + shapeText(one).length),
	);
	const [view, setView] = useState({ top: 0, height: 600 });
	useEffect(() => {
		const box = list.current;
		if (!box) return;
		const watches = new ResizeObserver(() => {
			setView({ top: box.scrollTop, height: box.clientHeight });
			setTight(longest * LETTER + AROUND > box.clientWidth);
		});
		watches.observe(box);
		return () => watches.disconnect();
	}, [longest]);
	const reveals = (row: number) => {
		const box = list.current;
		if (box)
			box.scrollTop = clamp(
				box.scrollTop,
				// Under the last one it may say how many more there are.
				row === rows.length - 1
					? box.scrollHeight
					: (row + 1) * high - box.clientHeight,
				row * high,
			);
	};
	// The one that is shown stays in sight when the list comes, and when its rows become higher.
	const keeps = useEffectEvent(() => at > 0 && reveals(at));
	// biome-ignore lint/correctness/useExhaustiveDependencies: as above
	useEffect(() => void keeps(), [high]);
	const goes = (to: number) => {
		const next = clamp(to, 0, rows.length - 1);
		if (!rows[next]) return;
		setReached(rows[next].name);
		if (isBeside) onShow(rows[next].name);
		reveals(next);
	};
	const onKeyDown = (event: KeyboardEvent) => {
		const page = Math.max(Math.floor(view.height / high) - 1, 1);
		const to = {
			ArrowDown: at + 1,
			ArrowUp: at < 0 ? 0 : at - 1,
			PageDown: at + page,
			PageUp: at - page,
			Home: 0,
			End: rows.length - 1,
		}[event.key];
		if (to !== undefined) goes(to);
		else if (event.key === "Enter" || event.key === "ArrowRight") {
			if (isBeside) onEnter();
			else if (rows[at]) onShow(rows[at].name);
		} else return;
		event.preventDefault();
	};
	const first = Math.max(Math.floor(view.top / high) - AHEAD, 0);
	const last = Math.ceil((view.top + view.height) / high) + AHEAD;
	return (
		<div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
			{arrays.length > MANY && (
				<div className="flex min-h-11 items-center px-2 py-1 [&>*]:max-w-none">
					<Finder
						field={field}
						where={`${more > 0 ? "the first " : ""}${number(arrays.length)} arrays`}
						words={words}
						onWords={setWords}
						clears="Show all arrays"
						count={words.trim() ? number(found.length) : undefined}
						onEscape={() => {
							setWords("");
							return words !== "";
						}}
						onEnter={() => {
							if (rows[0]) onShow(rows[0].name);
						}}
						onDown={() => {
							list.current?.focus();
							if (at < 0) goes(0);
						}}
					/>
				</div>
			)}
			<div
				ref={list}
				role="listbox"
				tabIndex={0}
				aria-label={`Arrays of ${name}`}
				aria-activedescendant={at >= 0 ? `${id}-${at}` : undefined}
				onKeyDown={onKeyDown}
				onFocus={() => {
					if (at < 0 && rows[0]) setReached(rows[0].name);
				}}
				onScroll={({ currentTarget: { scrollTop, clientHeight } }) =>
					setView({ top: scrollTop, height: clientHeight })
				}
				className={cn(
					"group/list min-h-0 flex-1 overflow-y-auto px-2 pb-2 outline-none",
					arrays.length <= MANY && "pt-2",
				)}
			>
				<div className="relative" style={{ height: rows.length * high }}>
					{rows.slice(first, last).map(({ name, shape }, i) => (
						// biome-ignore lint/a11y/useKeyWithClickEvents: the list has the keys
						// biome-ignore lint/a11y/useFocusableInteractive: as above
						<div
							key={name}
							id={`${id}-${first + i}`}
							role="option"
							aria-selected={name === shown}
							aria-setsize={rows.length}
							aria-posinset={first + i + 1}
							aria-label={
								name === ABOUT
									? undefined
									: `${name}, ${shape.replaceAll("×", "by") || "one value"}`
							}
							onClick={() => onShow(name)}
							className={cn(
								"absolute inset-x-0 flex rounded-md px-2 text-sm",
								isTight ? "flex-col justify-center" : "items-center gap-3",
								name === shown
									? "bg-select-wash font-medium forced-colors:outline-1"
									: "hover:bg-fill",
								// The list has the keys, and the one that they are on the ring.
								name === on &&
									"group-focus-visible/list:shadow-[inset_0_0_0_1.5px_var(--chalk)] forced-colors:group-focus-visible/list:outline-3",
							)}
							style={{ top: (first + i) * high, height: high }}
						>
							{name === ABOUT ? (
								<span className="text-quiet">Metadata</span>
							) : (
								<>
									<Tail>{name}</Tail>
									<span
										className={cn(
											"shrink-0 font-normal text-quiet text-xs tabular-nums",
											!isTight && "ml-auto",
										)}
									>
										{shape}
									</span>
								</>
							)}
						</div>
					))}
				</div>
				{more > 0 && !words && (
					<p className="px-2 pt-2 text-quiet text-sm">
						and {number(more)} more in the file
					</p>
				)}
			</div>
		</div>
	);
}

/** Names of parameters differ at their ends: where there is no room, the beginning goes. */
export const Tail = ({ children }: { children: string }) => (
	<span dir="rtl" className="min-w-0 truncate text-left" title={children}>
		<bdi dir="ltr">{children}</bdi>
	</span>
);
