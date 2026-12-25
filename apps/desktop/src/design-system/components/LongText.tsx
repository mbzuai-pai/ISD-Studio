// Text that is part of a decision and can be long: the command or the change that a request asks for, and the agent's reason
// (docs/design/workspace-interaction.md, section 4). It stands whole where there is room. Where there is none it scrolls, and a
// button says how much is missing: "14 more lines". Nothing of a command is ever left out without a word, and what of it the
// person has had in view is known: a request is not allowed while a line of its command has never been shown.
import { ArrowDown, ArrowUp } from "lucide-react";
import {
	type ReactNode,
	type Ref,
	useId,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { cn } from "@/lib/utils";
import { visiblePart } from "./answerGuard";

const lines = (n: number) => `${n} more ${n === 1 ? "line" : "lines"}`;

/** A small quiet button beside the words that it is about. */
const small =
	"inline-flex min-h-(--target-min) shrink-0 items-center gap-1 rounded-sm bg-fill-hover px-2 font-sans text-xs text-chalk hover:bg-line-2 forced-colors:border";

/** Goes on by the lines that stand. */
const page = (el: HTMLElement | null, line: number) =>
	el?.scrollBy({
		top: Math.max(1, Math.floor(el.clientHeight / line)) * line,
	});

/** The text's box in its own lines: how many there are, which of them are in sight, and how many are below. */
function measure(el: HTMLElement, line: number) {
	const style = getComputedStyle(el);
	const [above, under] = [
		Number.parseFloat(style.paddingTop),
		Number.parseFloat(style.paddingBottom),
	];
	const count = Math.max(
		1,
		Math.round((el.scrollHeight - above - under) / line),
	);
	/** Which lines stand whole between two heights in the text. */
	const between = (from: number, to: number): [number, number] => [
		Math.max(0, Math.ceil((from - above - 2) / line)),
		Math.min(count, Math.floor((to - above + 2) / line)),
	];
	const below =
		count - between(el.scrollTop, el.scrollTop + el.clientHeight)[1];
	return { above, under, count, between, below: Math.max(0, below) };
}

export type CommandHandle = {
	/** The person has it in front of them: what is in sight now has been shown. */
	view: () => void;
	/** How many lines have never been shown. */
	unseen: () => number;
	/** Brings the first lines that never were into view, as many as there is room for, and says how many are still missing. */
	showRest: () => number;
};

/** The height of a line of the command, in px, and how many stand at least while there are more. */
const COMMAND_LINE = 18;
const COMMAND_LEAST = 4;
/** So long, in ms, a line stands in sight before it has been shown: one that flies past on the way to the end has not. */
const GLIMPSE = 150;
/** The row with the button under it. */
const ROW = 28;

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
	const [cut, setCut] = useState({ any: false, below: 0 });
	/** Which lines have been in sight, for the width at which they are broken now; and that all of them have. */
	const shown = useRef({ width: 0, lines: [] as boolean[], all: false });
	/** Since when each line that is in sight has been there. */
	const since = useRef(new Map<number, number>());

	useImperativeHandle(ref, () => {
		const now = () => {
			const el = box.current;
			if (!el) return null;
			const m = measure(el, COMMAND_LINE);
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
			const top = at.el.getBoundingClientRect().top - at.el.scrollTop;
			const part = visiblePart(at.el);
			return at.between(part.top - top, part.bottom - top);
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
				at.el.scrollTop = at.above + first * COMMAND_LINE;
				// They count once they have stood there, as every line does: the answers wait for a second now.
				const [from, to] = inSight(at);
				return shown.current.lines.filter(
					(seen, i) => !seen && (i < from || i >= to),
				).length;
			},
		};
	}, []);

	useLayoutEffect(() => {
		const [el, around] = [box.current, wrap.current];
		if (!el || !around) return;
		const look = () => {
			// It gives way down to a few whole lines and the row with the button, or to what it is where that is less.
			const { above, under } = measure(el, COMMAND_LINE);
			around.style.setProperty(
				"--least",
				`${Math.min(el.scrollHeight, COMMAND_LEAST * COMMAND_LINE + above + under + ROW)}px`,
			);
			// Without the row it might fit.
			const any = el.scrollHeight > around.clientHeight + 1;
			const below = any ? measure(el, COMMAND_LINE).below : 0;
			// The button goes with the last line: focus stays with the text.
			if (!below && document.activeElement === button.current)
				el.focus({ preventScroll: true });
			setCut((was) =>
				was.any === any && was.below === below ? was : { any, below },
			);
		};
		look();
		el.addEventListener("scroll", look, { passive: true });
		const observer = new ResizeObserver(look);
		observer.observe(el);
		observer.observe(around);
		return () => {
			el.removeEventListener("scroll", look);
			observer.disconnect();
		};
	});

	const what = name.toLowerCase();
	return (
		<div
			ref={wrap}
			data-slot="request-command"
			className="mx-4 mt-1 flex min-h-(--least) shrink flex-col rounded-[10px] bg-fill font-mono text-xs/[18px] group-has-data-open/card:shrink-[10000] least:h-(--least) forced-colors:border"
		>
			{/* biome-ignore lint/a11y/useSemanticElements: it is a few words that scroll, not a set of fields */}
			<div
				ref={box}
				id={id}
				role="group"
				aria-label={name}
				dir="ltr"
				// What scrolls can be reached with the keyboard; what does not is no stop.
				tabIndex={cut.any ? 0 : undefined}
				className="focus-inside min-h-0 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words rounded-[10px] px-3 py-[9px] low:py-[3px]"
			>
				{children}
			</div>
			{cut.any && (
				// It never lies on the words, and it keeps its place when it has nothing more to say.
				<div
					className={cn(
						"flex h-7 shrink-0 items-center justify-end px-1.5 measured:hidden",
						!cut.below && "invisible",
					)}
				>
					<button
						ref={button}
						type="button"
						aria-controls={id}
						aria-label={`${lines(cut.below)} of the ${what}`}
						onClick={() => page(box.current, COMMAND_LINE)}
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

const REASON_LINE = 20;

/**
 * The agent's reason, under a line that says whose words they are and beside a rule, so that nothing in it can pass for the
 * card's own. It is the first to give way, down to one line. Its button opens it into the room that the command has beyond its
 * least, and where there is none it scrolls.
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
	const [cut, setCut] = useState({ any: false, below: 0 });
	useLayoutEffect(() => {
		const el = box.current;
		if (!el) return;
		const look = () => {
			wrap.current?.style.setProperty(
				"--least",
				`${Math.min(el.scrollHeight, REASON_LINE)}px`,
			);
			const any = el.scrollHeight > el.clientHeight + 1;
			const below = any ? measure(el, REASON_LINE).below : 0;
			if (!below && !open && document.activeElement === button.current)
				el.focus({ preventScroll: true });
			setCut((was) =>
				was.any === any && was.below === below ? was : { any, below },
			);
			// The panel has taken the room back.
			if (open && el.clientHeight < height.current + REASON_LINE - 4)
				setOpen(false);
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
	useLayoutEffect(() => {
		const el = box.current;
		if (!el) return;
		if (open && el.clientHeight < height.current + REASON_LINE - 4) {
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
			page(box.current, REASON_LINE);
		}
	}, [open, setOpen]);
	return (
		<div
			ref={wrap}
			data-slot="request-reason"
			data-open={open || undefined}
			className="mx-4 mt-1 flex min-h-[calc(var(--least)+var(--target-min))] shrink-[10000] flex-col text-sm data-open:shrink"
		>
			<div className="flex min-h-(--target-min) shrink-0 items-center gap-1.5">
				<span id={`${id}-name`} className="mr-auto text-quiet">
					In the agent's words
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
				{cut.any && cut.below > 0 && (
					<button
						ref={button}
						type="button"
						aria-expanded={open ? undefined : false}
						aria-controls={id}
						aria-label={`${lines(cut.below)} of the agent's reason`}
						onClick={() => {
							if (open) return page(box.current, REASON_LINE);
							height.current = box.current?.clientHeight ?? 0;
							pressed.current = true;
							setOpen(true);
						}}
						className={small}
					>
						{lines(cut.below)}
						<ArrowDown aria-hidden className="size-3" />
					</button>
				)}
			</div>
			{/* biome-ignore lint/a11y/useSemanticElements: it is a few words that scroll, not a set of fields */}
			<div
				ref={box}
				id={id}
				role="group"
				aria-labelledby={`${id}-name`}
				tabIndex={cut.any ? 0 : undefined}
				className="focus-inside min-h-0 overflow-y-auto overscroll-contain break-words border-line-2 border-l-2 pl-2.5 leading-5 measured:max-h-(--least)"
			>
				{children}
			</div>
		</div>
	);
}
