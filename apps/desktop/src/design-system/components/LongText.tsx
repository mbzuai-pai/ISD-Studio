// Text that is part of a decision and can be long: the command or the change that a request asks for, and the agent's reason
// (docs/design/workspace-interaction.md, section 4). It stands whole where there is room. Where there is none it scrolls, and a
// button at the end of what stands says how much is missing: "14 more lines". Nothing of a command is ever left out without a
// word, and what of it the person has had in view is known: a request is not allowed while a line of its command has never been
// shown.
//
// Whatever height such a box is given, whole lines stand in it: what is left over of a line is covered at its foot. The row with
// the button lies over the last line and goes with it. The box never changes its size for that: one that grows while it scrolls
// makes the words jump and swallows the next key.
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

/** A small quiet button beside the words that it is about. */
const small =
	"inline-flex min-h-(--target-min) shrink-0 items-center gap-1 rounded-sm bg-fill-hover px-2 font-sans text-xs text-chalk hover:bg-line-2 forced-colors:border";

/** The height of a line, in px, and how many stand at least while there are more, with the one that the button lies on. */
const COMMAND = { line: 18, least: 5 };
const REASON = { line: 20, least: 1 };
/** So long, in ms, a line stands in sight before it has been shown: one that flies past on the way to the end has not. */
const GLIMPSE = 150;

/**
 * What is left over under the last whole line of a box that is cut, with the room that it has below its text anyway. The pixel is for
 * a box that a browser has laid out a hair lower than its text: all of a line but that hair would be left over, and covered.
 */
const FOOT =
	"calc(var(--under) + max(0px, mod(100% - var(--above) - var(--under) + 1px, var(--line)) - 1px))";

/**
 * A box in its own lines: how many the text has, which of them stand between two heights, and how many are below what is in sight.
 * `covered` is what the row with the button takes of its foot.
 */
function measure(el: HTMLElement, line: number) {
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
	const covered =
		cut && first + stand < count
			? el.clientHeight - above - (stand - 1) * line
			: 0;
	return {
		above,
		count,
		stand,
		cut,
		covered,
		below: covered ? count - first - (stand - 1) : 0,
		/** Which lines stand whole between two heights in the text. */
		between: (from: number, to: number): [number, number] => [
			Math.max(0, Math.ceil((from - above - 2) / line)),
			Math.min(count, Math.floor((to - above + 2) / line)),
		],
	};
}

/** Goes on by the lines that stand clear of the button. */
const page = (el: HTMLElement | null, line: number) =>
	el?.scrollBy({ top: Math.max(1, measure(el, line).stand - 1) * line });

type Cut = { any: boolean; below: number };

/** Tells the layout how high the text is and how little of it may stand, and keeps an eye on what is cut. */
function useCut(
	wrap: RefObject<HTMLElement | null>,
	box: RefObject<HTMLElement | null>,
	{ line }: { line: number },
	onLook?: (cut: Cut) => void,
) {
	const [cut, setCut] = useState<Cut>({ any: false, below: 0 });
	useLayoutEffect(() => {
		const [el, around] = [box.current, wrap.current];
		if (!el || !around) return;
		const look = () => {
			tellHeights(around);
			const { cut: any, below } = measure(el, line);
			onLook?.({ any, below });
			setCut((was) =>
				was.any === any && was.below === below ? was : { any, below },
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
	className,
	children,
	...rest
}: React.ComponentProps<"div"> & { cut: Cut }) {
	return (
		// biome-ignore lint/a11y/useSemanticElements: it is a few words that scroll, not a set of fields
		<div
			ref={ref}
			role="group"
			// What scrolls can be reached with the keyboard; what does not is no stop.
			tabIndex={cut.any ? 0 : undefined}
			className={cn(
				"focus-inside absolute inset-0 overflow-y-auto overscroll-contain",
				className,
			)}
			{...rest}
		>
			<div aria-hidden className="sticky top-0 h-(--above) bg-(--ground)" />
			<div data-text className="break-words">
				{children}
			</div>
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
	/** Brings the first lines that never were into view, as many as there is room for, and says how many are still missing. */
	showRest: () => number;
};

/** The command, the path or the change that is asked for, in lines of 18 px. */
export function CommandText({
	name,
	ref,
	children,
}: {
	/** What it is, for assistive technology: "Command". */
	name: string;
	ref: Ref<CommandHandle>;
	children: ReactNode;
}) {
	const id = useId();
	const wrap = useRef<HTMLDivElement>(null);
	const box = useRef<HTMLDivElement>(null);
	const button = useRef<HTMLButtonElement>(null);
	/** Which lines have been in sight, for the width at which they are broken now; and that all of them have. */
	const shown = useRef({ width: 0, lines: [] as boolean[], all: false });
	/** Since when each line that is in sight has been there. */
	const since = useRef(new Map<number, number>());

	useImperativeHandle(ref, () => {
		const now = () => {
			const el = box.current;
			if (!el) return null;
			const m = measure(el, COMMAND.line);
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
				Math.max(part.top, box.top + at.above) - top,
				Math.min(part.bottom, box.bottom - at.covered) - top,
			);
		};
		const view = () => {
			const at = now();
			if (!at || shown.current.all) return;
			const [from, to] = inSight(at);
			const time = performance.now();
			for (const i of since.current.keys())
				if (i < from || i >= to) since.current.delete(i);
			for (let i = from; i < to; i++) {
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
				if (!at || shown.current.all || first < 0) return 0;
				at.el.scrollTop = first * COMMAND.line;
				// They count once they have stood there, as every line does: the answers wait for a second now.
				const [from, to] = inSight({
					el: at.el,
					...measure(at.el, COMMAND.line),
				});
				return shown.current.lines.filter(
					(seen, i) => !seen && (i < from || i >= to),
				).length;
			},
		};
	}, []);

	const cut = useCut(wrap, box, COMMAND, ({ below }) => {
		// The button goes with the last line: focus stays with the text.
		if (!below && document.activeElement === button.current)
			box.current?.focus({ preventScroll: true });
	});

	const what = name.toLowerCase();
	return (
		<div
			ref={wrap}
			data-slot="request-command"
			data-lines={COMMAND.least}
			style={
				{
					"--line": `${COMMAND.line}px`,
					"--ground": "var(--fill)",
				} as React.CSSProperties
			}
			className={cn(
				"[--above:9px] [--under:9px] low:[--above:6px] low:[--under:6px]",
				"relative mx-4 box-content h-(--whole) shrink rounded-[10px] bg-fill font-mono text-xs/[18px] forced-colors:border",
				// `--more` is what the panel gives it so that nothing under it is cut (`Conversation`).
				"min-h-[min(var(--whole),var(--least)+var(--more,0px))] group-has-data-open/card:shrink-[10000] least:h-(--least)",
			)}
		>
			<Box
				ref={box}
				cut={cut}
				id={id}
				aria-label={name}
				dir="ltr"
				className="whitespace-pre-wrap rounded-[10px] [&>[data-text]]:px-3"
			>
				{children}
			</Box>
			{cut.below > 0 && (
				<div
					data-slot="more-lines"
					className="absolute inset-x-0 bottom-0 flex items-center justify-end rounded-b-[10px] bg-fill px-1.5"
					style={{ height: `calc(var(--line) + ${FOOT})` }}
				>
					<button
						ref={button}
						type="button"
						aria-controls={id}
						aria-label={`${lines(cut.below)} of the ${what}`}
						onClick={() => page(box.current, COMMAND.line)}
						className={small}
					>
						{lines(cut.below)}
						<ArrowDown aria-hidden className="size-3" />
					</button>
				</div>
			)}
		</div>
	);
}

/** Whose words they are, before they begin: nothing in them can pass for Studio's own. */
export const AGENT_SAYS = "The agent says (not checked by Studio)";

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
			page(box.current, REASON.line);
		}
	}, [open, setOpen]);
	return (
		<>
			<div className="mx-4 mt-2 flex shrink-0 flex-wrap items-center gap-x-1.5 text-sm low:mt-1.5">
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
								if (open) return page(box.current, REASON.line);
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
