// Text that is part of a decision and can be long: the command or the change that a request asks for, and the agent's reason
// (docs/design/workspace-interaction.md, section 4). It stands whole where there is room. Where there is none it scrolls, and a
// button at the end of what stands says how much is missing: "14 more lines". Nothing of a command is ever left out without a
// word, wherever it stands: above what is in sight a button says so too, "12 lines above", and Permissions and the record of an
// answer have the same box. What of it the person has had in view is known on the card: a request is not allowed while a line of
// its command has never been shown.
//
// Whatever height such a box is given, whole lines stand in it: what is left over of a line is covered at its foot. The row with
// a button lies over the last line or the first and goes with it. The box never changes its size for that: one that grows while it
// scrolls makes the words jump and swallows the next key.
import { ArrowDown, ArrowUp } from "lucide-react";
import {
	type ReactNode,
	type Ref,
	type RefObject,
	useId,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { cn } from "@/lib/utils";
import { visiblePart } from "./answerGuard";
import { tellHeights } from "./panelFit";

const lines = (n: number) => `${n} more ${n === 1 ? "line" : "lines"}`;
const linesAbove = (n: number) => `${n} ${n === 1 ? "line" : "lines"} above`;

/** A small quiet button beside the words that it is about. */
export const small =
	"inline-flex min-h-(--target-min) shrink-0 items-center gap-1 rounded-sm bg-fill-hover px-2 font-sans text-xs text-chalk hover:bg-line-2 forced-colors:border";

/**
 * The height of a line, in px, and how many stand at least while there are more, with those that the buttons lie on. `above` is
 * whether it says how many are above: the reason can be one line high, and is the agent's words about the command only.
 */
type Text = { line: number; least: number; above: boolean };
const COMMAND: Text = { line: 18, least: 5, above: true };
const REASON: Text = { line: 20, least: 1, above: false };
const SENTENCE: Text = { line: 20, least: 1, above: false };
/** So long, in ms, a line stands in sight before it has been shown: one that flies past on the way to the end has not. */
const GLIMPSE = 150;
/** So close together, in px, it is looked whether something lies over a line. */
const HIT = 24;

/**
 * What is left over under the last whole line of a box that is cut, with the room that it has below its text anyway. The pixel is for
 * a box that a browser has laid out a hair lower than its text: all of a line but that hair would be left over, and covered.
 */
const FOOT =
	"calc(var(--under) + max(0px, mod(100% - var(--above) - var(--under) + 1px, var(--line)) - 1px))";

/**
 * A box in its own lines: how many the text has, which of them stand between two heights, and how many are above and below what is
 * in sight. `over` and `covered` are what the rows with the buttons take of its head and of its foot.
 */
function measure(el: HTMLElement, { line, above: tells }: Text) {
	const style = getComputedStyle(el);
	const [above, under] = ["--above", "--under"].map((name) =>
		Number.parseFloat(style.getPropertyValue(name)),
	);
	const text = el.querySelector<HTMLElement>("[data-text]");
	const count = Math.max(1, Math.round((text?.offsetHeight ?? 0) / line));
	/** So many lines stand whole in it. */
	const stand = Math.max(
		1,
		Math.floor((el.clientHeight - above - under + 1) / line),
	);
	const cut = count > stand;
	const first = Math.round(el.scrollTop / line);
	// A row over its foot that stays there has a line of room of its own under the text.
	const row = el.hasAttribute("data-row");
	const goesOn = cut && first + stand - (row ? 1 : 0) < count;
	const began = tells && cut && first > 0;
	return {
		above,
		count,
		stand,
		cut,
		over: began ? line : 0,
		covered: goesOn ? el.clientHeight - above - (stand - 1) * line : 0,
		/** How many are not in sight, with the one under the row that says so. */
		missing: {
			above: began ? first + 1 : 0,
			below: goesOn ? count - first - (stand - 1) : 0,
		},
		/** Which lines stand whole between two heights in the text. */
		between: (from: number, to: number): [number, number] => [
			Math.max(0, Math.ceil((from - above - 2) / line)),
			Math.min(count, Math.floor((to - above + 2) / line)),
		],
	};
}

/** Goes on, or back, by so many lines that none is jumped over: those that stand clear of a button at either end. */
const page = (el: HTMLElement | null, text: Text, way: 1 | -1 = 1) =>
	el?.scrollBy({
		top:
			way *
			text.line *
			Math.max(1, measure(el, text).stand - (text.above ? 2 : 1)),
	});

type Cut = { any: boolean; above: number; below: number };

/** Tells the layout how high the text is and how little of it may stand, and keeps an eye on what is cut. */
function useCut(
	wrap: RefObject<HTMLElement | null>,
	box: RefObject<HTMLElement | null>,
	text: Text,
	onLook?: (cut: Cut) => void,
) {
	const [cut, setCut] = useState<Cut>({ any: false, above: 0, below: 0 });
	useLayoutEffect(() => {
		const [el, around] = [box.current, wrap.current];
		if (!el || !around) return;
		const look = () => {
			tellHeights(around);
			const { cut: any, missing } = measure(el, text);
			const now = { any, ...missing };
			onLook?.(now);
			setCut((was) =>
				was.any === any && was.above === now.above && was.below === now.below
					? was
					: now,
			);
		};
		look();
		el.addEventListener("scroll", look, { passive: true });
		const observer = new ResizeObserver(look);
		observer.observe(el);
		return () => {
			el.removeEventListener("scroll", look);
			observer.disconnect();
		};
	});
	return cut;
}

/** The scrolling box in its place, with the text in it. The covers at its ends keep a line from being cut through its letters. */
function Box({
	ref,
	cut,
	row = false,
	className,
	children,
	...rest
}: React.ComponentProps<"div"> & {
	cut: Cut;
	/** The row over its foot stays, also at the end of the text: that ends above it. */
	row?: boolean;
}) {
	return (
		// biome-ignore lint/a11y/useSemanticElements: it is a few words that scroll, not a set of fields
		<div
			ref={ref}
			role="group"
			// What scrolls can be reached with the keyboard; what does not is no stop.
			tabIndex={cut.any ? 0 : undefined}
			data-row={row || undefined}
			className={cn(
				"focus-inside absolute inset-0 overflow-y-auto",
				cut.any && "overscroll-contain",
				className,
			)}
			{...rest}
		>
			<div aria-hidden className="sticky top-0 h-(--above) bg-(--ground)" />
			<div data-text className="break-words">
				{children}
			</div>
			{row && <div aria-hidden className="h-(--line)" />}
			<div
				aria-hidden
				className="sticky bottom-0 bg-(--ground)"
				style={{ height: FOOT }}
			/>
		</div>
	);
}

export type CommandHandle = {
	/** The person has it in front of them: what is in sight now has been shown. */
	view: () => void;
	/** How many lines have never been shown. */
	unseen: () => number;
	/**
	 * Brings the first lines that never were into view, as many as there is room for, and says how many are still missing; and
	 * whether something lies over others that stand there.
	 */
	showRest: () => { left: number; covered: boolean };
	/** Its first line is in sight again. What has been shown stays shown. */
	toStart: () => void;
};

/** A command in lines of 18 px, and how much of it is above and below what is in sight. */
function CommandBox({
	name,
	box,
	beside,
	plain = false,
	className,
	style,
	children,
	...rest
}: {
	/** What it is, for assistive technology: "Command". */
	name: string;
	box: RefObject<HTMLDivElement | null>;
	/** What else is told in the row of the lower button, at its left. */
	beside?: ReactNode;
	/** They are words to be read, and no code: they stand on the card itself, as large as its other words. */
	plain?: boolean;
	children: ReactNode;
} & Omit<React.ComponentProps<"div">, "ref">) {
	const id = useId();
	const wrap = useRef<HTMLDivElement>(null);
	const up = useRef<HTMLButtonElement>(null);
	const down = useRef<HTMLButtonElement>(null);
	const cut = useCut(wrap, box, COMMAND, ({ above, below }) => {
		// A button goes with the line at its end: focus stays with the text.
		const at = document.activeElement;
		if (
			at &&
			((!above && at === up.current) || (!below && at === down.current))
		)
			box.current?.focus({ preventScroll: true });
	});
	const what = name.toLowerCase();
	const row =
		"absolute inset-x-0 flex items-center justify-end bg-(--ground) px-1.5";
	const stays = cut.any && Boolean(beside);
	return (
		<div
			ref={wrap}
			data-lines={COMMAND.least}
			data-cut={cut.any || undefined}
			style={
				{
					"--line": `${COMMAND.line}px`,
					"--ground": plain ? "var(--comp)" : "var(--fill)",
					...style,
				} as React.CSSProperties
			}
			className={cn(
				"relative box-content h-(--whole) text-chalk",
				plain
					? "[--above:0px] [--under:6px] text-base/[18px] font-medium"
					: "[--above:9px] [--under:9px] rounded-[10px] bg-fill font-mono text-xs/[18px] forced-colors:border",
				className,
			)}
			{...rest}
		>
			<Box
				ref={box}
				cut={cut}
				row={stays}
				id={id}
				aria-label={name}
				dir="ltr"
				className={cn(
					"whitespace-pre-wrap",
					!plain && "rounded-[10px] [&>[data-text]]:px-3",
				)}
			>
				{children}
			</Box>
			{cut.above > 0 && (
				<div
					data-slot="lines-above"
					className={cn(row, "top-0 rounded-t-[10px]")}
					style={{ height: "calc(var(--above) + var(--line))" }}
				>
					<button
						ref={up}
						type="button"
						aria-controls={id}
						aria-label={`${linesAbove(cut.above)} in the ${what}`}
						onClick={() => page(box.current, COMMAND, -1)}
						className={small}
					>
						{linesAbove(cut.above)}
						<ArrowUp aria-hidden className="size-3" />
					</button>
				</div>
			)}
			{(cut.below > 0 || stays) && (
				<div
					data-slot="more-lines"
					className={cn(row, "bottom-0 gap-2 rounded-b-[10px]")}
					style={{ height: `calc(var(--line) + ${FOOT})` }}
				>
					{stays && <span className="mr-auto flex min-w-0">{beside}</span>}
					{cut.below > 0 && (
						<button
							ref={down}
							type="button"
							aria-controls={id}
							aria-label={`${lines(cut.below)} of the ${what}`}
							onClick={() => page(box.current, COMMAND)}
							className={small}
						>
							{lines(cut.below)}
							<ArrowDown aria-hidden className="size-3" />
						</button>
					)}
				</div>
			)}
		</div>
	);
}

/** A command where it is told once more, in Permissions and in the record of an answer: the same box, up to so many lines high. */
export function CommandAgain({
	name = "Command",
	lines: most,
	className,
	children,
}: {
	name?: string;
	lines: number;
	className?: string;
	children: ReactNode;
}) {
	const box = useRef<HTMLDivElement>(null);
	return (
		<CommandBox
			name={name}
			box={box}
			data-slot="command-again"
			style={{ "--most": most } as React.CSSProperties}
			className={cn(
				"max-h-[calc(var(--above)+var(--under)+var(--most)*var(--line))]",
				className,
			)}
		>
			{children}
		</CommandBox>
	);
}

/** Which lines of a text the person has had in sight: of one in a box of its own, or of one that goes along with the card. */
function useShown(
	ref: Ref<CommandHandle>,
	box: RefObject<HTMLDivElement | null>,
	text: Text,
	goesAlong = false,
) {
	/** Which lines have been in sight, for the width at which they are broken now; and that all of them have. */
	const shown = useRef({ width: 0, lines: [] as boolean[], all: false });
	/** Since when each line that is in sight has been there. */
	const since = useRef(new Map<number, number>());

	useImperativeHandle(ref, () => {
		const now = () => {
			const el = box.current;
			if (!el) return null;
			const m = measure(el, text);
			const was = shown.current;
			// At another width the lines are other lines.
			if (
				!was.all &&
				(was.width !== el.clientWidth || was.lines.length !== m.count)
			) {
				shown.current = {
					width: el.clientWidth,
					lines: Array(m.count).fill(false),
					all: false,
				};
				since.current.clear();
			}
			return { el, ...m };
		};
		/** The lines that stand in sight. */
		const inSight = (at: NonNullable<ReturnType<typeof now>>) => {
			const box = at.el.getBoundingClientRect();
			const top = box.top - at.el.scrollTop;
			const part = visiblePart(at.el);
			return at.between(
				Math.max(part.top, box.top + at.above + at.over) - top,
				Math.min(part.bottom, box.bottom - at.covered) - top,
			);
		};
		/**
		 * Whether nothing from outside the card lies over a line, as a toast can, nor another text of the card. What else the card
		 * itself lays there, its buttons, is counted by where it stands.
		 */
		const clear = (
			{ el, above }: NonNullable<ReturnType<typeof now>>,
			line: number,
		) => {
			const box = el.getBoundingClientRect();
			const y = box.top - el.scrollTop + above + (line + 0.5) * text.line;
			const card = el.closest("[data-card]");
			for (let x = box.left + HIT / 2; x < box.right; x += HIT) {
				const on = document.elementFromPoint(x, y);
				if (!on || !card?.contains(on)) return false;
				const part = on.closest("[data-part], [data-slot=request-says]");
				if (part && !part.contains(el)) return false;
			}
			return true;
		};
		const view = () => {
			const at = now();
			if (!at || shown.current.all) return;
			const [from, to] = inSight(at);
			const time = performance.now();
			for (let i = 0; i < at.count; i++) {
				if (i < from || i >= to || !clear(at, i)) {
					since.current.delete(i);
					continue;
				}
				const came = since.current.get(i) ?? time;
				since.current.set(i, came);
				if (time - came >= GLIMPSE) shown.current.lines[i] = true;
			}
			shown.current.all = shown.current.lines.every(Boolean);
		};
		return {
			view,
			unseen: () => {
				now();
				return shown.current.all
					? 0
					: shown.current.lines.filter((seen) => !seen).length;
			},
			showRest: () => {
				const at = now();
				const first = shown.current.lines.indexOf(false);
				if (!at || shown.current.all || first < 0)
					return { left: 0, covered: false };
				const { el } = at;
				// Clear of the row that says how many are above.
				if (!goesAlong) el.scrollTop = (first - 1) * text.line;
				const look = () => {
					const then = { el, ...measure(el, text) };
					return { then, part: inSight(then) };
				};
				const last = goesAlong ? shown.current.lines.lastIndexOf(false) : first;
				const card = el.closest("[data-card-body]");
				const { part } = look();
				// In a low window the card is cut as well.
				if (card && !(first >= part[0] && last < part[1]))
					card.scrollTop +=
						el.getBoundingClientRect().top -
						card.getBoundingClientRect().top +
						at.above -
						el.scrollTop +
						first * text.line;
				// They count once they have stood there, as every line does: the answers wait for a second now.
				const {
					then,
					part: [from, to],
				} = look();
				let left = 0;
				let covered = false;
				for (const [i, seen] of shown.current.lines.entries()) {
					if (seen) continue;
					const there = i >= from && i < to;
					if (there && clear(then, i)) continue;
					left++;
					covered ||= there;
				}
				return { left, covered };
			},
			toStart: () => {
				if (box.current) box.current.scrollTop = 0;
			},
		};
	}, [box, text, goesAlong]);
}

/** Studio's own sentence on what is asked, which counts as the command does: nobody allows what they have not seen. */
export function AskedText({
	id,
	ref,
	children,
}: {
	id: string;
	ref: Ref<CommandHandle>;
	children: ReactNode;
}) {
	const box = useRef<HTMLDivElement>(null);
	useShown(ref, box, SENTENCE, true);
	return (
		<div
			ref={box}
			className="mt-1 [--above:0px] [--under:0px]"
			data-slot="request-says"
		>
			<p id={id} data-text className="text-sm/5">
				{children}
			</p>
		</div>
	);
}

/** The command, the path or the change that a request asks for. */
export function CommandText({
	id,
	name,
	ref,
	beside,
	plain,
	children,
}: {
	id?: string;
	name: string;
	ref: Ref<CommandHandle>;
	beside?: ReactNode;
	plain?: boolean;
	children: ReactNode;
}) {
	const box = useRef<HTMLDivElement>(null);
	useShown(ref, box, COMMAND);
	return (
		<CommandBox
			name={name}
			box={box}
			data-slot="request-command"
			data-part={name}
			id={id}
			beside={beside}
			plain={plain}
			className={cn(
				"mx-4 shrink",
				!plain && "low:[--above:6px] low:[--under:6px]",
				// `--more` is what the panel gives it so that nothing under it is cut (`Conversation`).
				"min-h-[min(var(--whole),var(--least)+var(--more,0px))] group-has-data-open/card:shrink-[10000] least:h-(--least)",
			)}
		>
			{children}
		</CommandBox>
	);
}

/** Whose words they are, before they begin: nothing in them can pass for Studio's own. */
export const AGENT_SAYS = "The agent says";

/**
 * The agent's reason, in the second ink, under a line of Studio's that says whose words they are and beside a rule. It is the first
 * to give way, down to one line. The button at its end opens it into the room that the command has beyond its least, and where
 * there is none it scrolls.
 */
export function ReasonText({
	open,
	onOpenChange: setOpen,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	children: ReactNode;
}) {
	const id = useId();
	const wrap = useRef<HTMLDivElement>(null);
	const box = useRef<HTMLDivElement>(null);
	const button = useRef<HTMLButtonElement>(null);
	/** How high it was before it was opened. */
	const height = useRef(0);
	/** It was opened, and there was no room for it. */
	const noRoom = useRef(false);
	const less = useRef<HTMLButtonElement>(null);
	/** Its button was pressed: the one that takes its place has focus then. */
	const pressed = useRef(false);
	const grew = (el: HTMLElement) =>
		el.clientHeight >= height.current + REASON.line - 4;
	const cut = useCut(wrap, box, REASON, ({ below }) => {
		const el = box.current;
		if (!el) return;
		if (!below && !open && document.activeElement === button.current)
			el.focus({ preventScroll: true });
		// The panel has taken the room back.
		if (open && !grew(el)) setOpen(false);
	});
	useLayoutEffect(() => {
		const el = box.current;
		if (!el) return;
		if (open && el.clientHeight < height.current + REASON.line - 4) {
			noRoom.current = true;
			setOpen(false);
			return;
		}
		if (pressed.current)
			(open ? less : button).current?.focus({ preventScroll: true });
		pressed.current = false;
		if (!open && noRoom.current) {
			// It scrolls instead, once it is as it was.
			noRoom.current = false;
			page(box.current, REASON);
		}
	}, [open, setOpen]);
	return (
		<>
			<div
				data-part-begins
				className="mx-4 mt-2 flex shrink-0 flex-wrap items-center gap-x-1.5 text-sm low:mt-1.5"
			>
				<span id={`${id}-name`} className="mr-auto leading-6">
					{AGENT_SAYS}
				</span>
				{open && (
					<button
						type="button"
						aria-expanded
						aria-controls={id}
						aria-label="Less of the agent's reason"
						ref={less}
						onClick={() => {
							box.current?.scrollTo({ top: 0 });
							pressed.current = true;
							setOpen(false);
						}}
						className={small}
					>
						Less
						<ArrowUp aria-hidden className="size-3" />
					</button>
				)}
			</div>
			<div
				ref={wrap}
				data-slot="request-reason"
				data-part="The agent says"
				data-open={open || undefined}
				data-lines={REASON.least}
				style={
					{
						"--line": `${REASON.line}px`,
						"--ground": "var(--comp)",
						"--above": "0px",
						"--under": "4px",
					} as React.CSSProperties
				}
				className="relative mx-4 h-(--whole) min-h-(--least) shrink-[10000] text-sm data-open:shrink measured:h-(--least)"
			>
				<Box
					ref={box}
					cut={cut}
					id={id}
					aria-labelledby={`${id}-name`}
					className="border-line-2 border-l-2 pl-2.5 text-quiet leading-5"
				>
					{children}
				</Box>
				{cut.below > 0 && (
					<div
						data-slot="more-lines"
						className="pointer-events-none absolute right-0 bottom-0 flex items-start bg-[linear-gradient(to_right,transparent,var(--ground)_36px)] pl-10 forced-colors:bg-[Canvas]"
						style={{ height: `calc(var(--line) + ${FOOT})` }}
					>
						<button
							ref={button}
							type="button"
							aria-expanded={open ? undefined : false}
							aria-controls={id}
							aria-label={`${lines(cut.below)} of the agent's reason`}
							onClick={() => {
								if (open) return page(box.current, REASON);
								height.current = box.current?.clientHeight ?? 0;
								pressed.current = true;
								setOpen(true);
							}}
							className={cn(small, "pointer-events-auto")}
						>
							{lines(cut.below)}
							<ArrowDown aria-hidden className="size-3" />
						</button>
					</div>
				)}
			</div>
		</>
	);
}
