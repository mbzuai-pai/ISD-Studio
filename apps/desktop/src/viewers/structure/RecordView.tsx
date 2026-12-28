// A record with its secondary structure: the drawing, the readout line and the selection bar around one selection
// (docs/design/workspace-interaction.md, sections 1 and 13). The tracks and the 3D model join the same selection later.
import { Check, ChevronDown, Ellipsis } from "lucide-react";
import {
	type FormEvent,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { Button, growingButton } from "@/components/ui/button";
import { controlVariants } from "@/components/ui/input";
import { Tooltip } from "@/components/ui/tooltip";
import { DropdownMenu, type MenuEntry } from "@/design-system/components";
import { focusWithRing, ignoreActivationKeys } from "@/design-system/focus";
import { detectPlatform, matchesShortcut } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import {
	elementsOf,
	type SecondaryStructure,
	type StructureElement,
} from "./elements";
import { Keys } from "./Keys";
import { endsOf, gradientOf, type Track, useScale, valueAt } from "./paint";
import { everything, pressed } from "./pickKeys";
import { type Form, StructureDrawing } from "./StructureDrawing";
import {
	baseText,
	changeText,
	cursorText,
	dotBracketOf,
	factsOf,
	meanText,
	pairsText,
	partAt,
	partOf,
	partText,
	rangesText,
	type Structured,
	selectionText,
	shortText,
	structureText,
	tableOf,
	targetOf,
	valueText,
} from "./say";
import {
	cleared,
	countOf,
	isLost,
	isSame,
	joined,
	movedTo,
	NOTHING,
	type Picked,
	taken,
} from "./selection";
import { Tool } from "./Tool";

const KEYS =
	"Arrows move · Enter selects · Space adds · S takes the stem or loop · G goes to · ? shows every key";
const KEYS_SHORT = "Arrows move · Enter selects · ? shows every key";
const MOD = detectPlatform() === "mac" ? "⌘" : "Ctrl";
const HOW = `Click a base or a loop · Shift extends · ${MOD} adds · double click takes the stem or loop · drag moves the drawing`;
const HOW_ARCS = `Click a base, an arc or a loop, or drag along the line · Shift extends · ${MOD} adds`;
const HOW_SHORT = "Click a base · double click takes its stem or loop";
/** How long the button says that it has copied. */
const COPIED = 2000;
/** So many selections that are gone can be had back. */
const KEPT = 20;
/** So many steps can be gone back. */
const STEPS = 100;
/** A double click is one selection, and is said once. */
const DOUBLE = 300;
/** So long the key that led to the drawing does nothing there, in ms: it may have been pressed twice. */
const LATE = 500;

type Steps = {
	back: readonly Picked[];
	on: readonly Picked[];
	/** The last step made a run longer or shorter with Shift and a key. */
	isRun?: boolean;
};
const NO_STEPS: Steps = { back: [], on: [] };

const RESTORES = ({ ranges }: Picked) =>
	`Restore selects ${rangesText(ranges)} again`;

export type Record = SecondaryStructure & { name: string };

type RecordViewProps = { record: Record; tracks?: readonly Track[] };

/**
 * Another record, and another state of the same one, has a view of its own: its positions are other bases, and neither a selection nor
 * a place in the drawing can be taken over by number.
 */
export function RecordView(props: RecordViewProps) {
	const { name, sequence, pairs } = props.record;
	const content = useMemo(
		() => [name, sequence, pairs.join(" ")].join("\n"),
		[name, sequence, pairs],
	);
	if (sequence) return <Recorded key={content} {...props} />;
	return (
		<section aria-label={name}>
			<h2 className="text-base font-semibold">{name}</h2>
			<p className="text-quiet">This record has no sequence.</p>
		</section>
	);
}

const NONE: readonly Track[] = [];

function Recorded({ record, tracks = NONE }: RecordViewProps) {
	const { name, sequence } = record;
	const [structured] = useState(
		(): Structured => ({ name, sequence, elements: elementsOf(record) }),
	);
	const [form, setForm] = useState<Form>("drawing");
	const facts = useMemo(() => factsOf(structured), [structured]);
	const [picked, setPicked] = useState<Picked>(NOTHING);
	/** Selections that are gone, the one that went last at the end. */
	const [lost, setLost] = useState<readonly Picked[]>([]);
	const before = lost.at(-1);
	const [hovered, setHovered] = useState<{
		position?: number;
		part?: StructureElement;
	}>({});
	/** Where "Go to" led. */
	const [went, setWent] = useState<Picked>();
	const [why, setWhy] = useState<string>();
	/** The name of a track, and null for no colour. The first one until the person has chosen. */
	const [colouring, setColouring] = useState<string | null>();
	const track =
		colouring === null
			? undefined
			: (tracks.find((one) => one.name === colouring) ?? tracks[0]);
	/** What is said of a base: the colour's track, and the first one whatever the colour is. */
	const told = useMemo(
		() => [...new Set([track, tracks[0]])].filter((one) => one !== undefined),
		[track, tracks],
	);
	/** The keyboard is in use, so the cursor is shown. */
	const [isByKey, setByKey] = useState(false);
	const [isGoing, setGoing] = useState(false);
	/** What was asked for the last time: from "Stem 20" it is not far to "Stem 21". */
	const [asked, setAsked] = useState("");
	const root = useRef<HTMLElement>(null);
	/** By one of these keys; with a press of the pointer by none. */
	const goesToDrawing = (by: readonly string[] = ["Enter", " "]) => {
		const at = root.current?.querySelector<SVGElement>(
			"[data-slot=structure-drawing]",
		);
		if (!at) return;
		focusWithRing(at);
		const stage = at.parentElement;
		if (!stage) return;
		// A second press of the key that led here selects nothing. After any other key it is no second press.
		const stop = ignoreActivationKeys(stage, LATE, by);
		stage.addEventListener(
			"keydown",
			function goesOn({ key }) {
				if (by.includes(key)) return;
				stage.removeEventListener("keydown", goesOn, true);
				stop();
			},
			true,
		);
	};
	const [showsKeys, setShowsKeys] = useState(false);
	/** `?` was pressed in the drawing, and the person goes on there. */
	const cameByKey = useRef(false);

	/** Neither one base nor a stem or loop nor everything, which are selected again at one go. */
	const isBuilt = ({ ranges }: Picked) =>
		countOf(ranges) > 1 &&
		countOf(ranges) < sequence.length &&
		!partOf(structured.elements, ranges);
	/** What was selected before, step by step, and what a step back has left. */
	const [steps, setSteps] = useState<Steps>(NO_STEPS);
	const pick = (now: Picked, by?: "key" | "pointer") => {
		setWhy(undefined);
		setPicked(now);
		if (now.ranges === picked.ranges) return;
		setLost((all) => lostNow(all, picked, now));
		// A run that a held key makes longer and longer is one step.
		const isRun =
			by === "key" &&
			now.anchor !== undefined &&
			now.anchor === picked.anchor &&
			now.beside === picked.beside;
		if (isSame(now.ranges, picked.ranges)) return;
		setSteps(({ back, isRun: wasRun }) => ({
			// The drawing and what is round it both take an Escape: that is one step.
			back:
				(isRun && wasRun) || back.at(-1) === picked
					? back
					: [...back, picked].slice(-STEPS),
			on: [],
			isRun,
		}));
	};
	/** One step back, or on again after it. */
	const steppedTo = (to: Picked | undefined, now: Steps) => {
		if (!to) return;
		setWhy(undefined);
		// As a new one: it was not asked for by name again, and is only brought into sight. With nothing selected the person stays here.
		setPicked(to.ranges.length > 0 ? { ...to } : cleared(picked));
		setLost((all) => lostNow(all, picked, to));
		setSteps({ ...now, isRun: false });
	};
	const goesBack = () => {
		const { back, on } = steps;
		if (back.length === 0)
			return says("There is no earlier selection to bring back");
		steppedTo(back.at(-1), {
			back: back.slice(0, -1),
			on: [...on, picked],
		});
	};
	const goesOn = () => {
		const { back, on } = steps;
		if (on.length === 0) return says("There is no later selection");
		steppedTo(on.at(-1), { back: [...back, picked], on: on.slice(0, -1) });
	};
	/** One that was put together is worth keeping. Any other is offered again only while there is none, and once nothing is selected. */
	const lostNow = (all: readonly Picked[], was: Picked, now: Picked) => {
		const others = all.filter((one) => !isSame(one.ranges, now.ranges));
		const isGone = isLost(was, now) || countOf(now.ranges) === sequence.length;
		if (was.ranges.length === 0 || !isGone) return others.filter(isBuilt);
		const kept = others.filter(
			(one) => isBuilt(one) && !isSame(one.ranges, was.ranges),
		);
		if (isBuilt(was)) return [...kept, was].slice(-KEPT);
		return kept.length === 0 && now.ranges.length === 0 ? [was] : kept;
	};
	/** The last one that went. What is selected now goes behind all others, so that pressing again and again leads to each of them. */
	const restores = () => {
		if (!before) return;
		setWhy(undefined);
		// As a new one: it was not asked for by name again, and is only brought into sight.
		setPicked({ ...before });
		setSteps(({ back }) => ({
			back: [...back, picked].slice(-STEPS),
			on: [],
		}));
		setLost((all) => [
			...(isBuilt(picked) ? [picked] : []),
			...all.slice(0, -1).filter((one) => !isSame(one.ranges, picked.ranges)),
		]);
	};
	/** To what is selected, as if it had been asked for by name. */
	const returns = () => {
		if (picked.ranges.length === 0) return says("Nothing is selected");
		const now = { ...picked };
		setWent(now);
		setPicked(now);
		// Nothing of it has changed that would have to be told.
		last.current = { ...last.current, picked: now };
		speaks("What is selected is in view");
	};
	/** What a pointer that is down would select: shown like the selection, which it is once it is let go. */
	const [dragged, setDragged] = useState<Picked>();
	const shown = dragged ?? picked;
	const summary =
		shown.ranges.length > 0
			? selectionText(structured, shown.ranges)
			: undefined;
	const mean = meanText(shown.ranges, told[0]);
	const isThere = isByKey || picked.ranges.length > 0;
	const readout =
		why ??
		(hovered.position
			? baseText(structured, hovered.position, told)
			: hovered.part
				? partText(hovered.part)
				: isThere
					? cursorText(structured, picked.cursor, told)
					: pairsText(structured));

	// What a screen reader hears: the cursor when it moves, the selection when it changes.
	const [said, setSaid] = useState("");
	/** The same words are heard a second time only where something of them has changed: here a space at the end. */
	const speaks = useCallback(
		(text: string) => setSaid((now) => (now === text ? `${text}\u00a0` : text)),
		[],
	);
	const last = useRef({ picked, before, at: -Infinity });
	useEffect(() => {
		const was = last.current;
		if (was.picked === picked) return;
		const tells = () => {
			last.current = { picked, before, at: performance.now() };
			speaks(
				[
					changeText(structured, was.picked, picked, told),
					!isSame(was.picked.ranges, picked.ranges) &&
						meanText(picked.ranges, told[0]),
					before && was.before !== before && RESTORES(before),
				]
					.filter(Boolean)
					.join(". "),
			);
		};
		// The first of several keys is said at once, and then the last of them.
		const isAlone = performance.now() - was.at > DOUBLE;
		was.at = performance.now();
		if (isByKey && isAlone) return tells();
		const timer = setTimeout(tells, DOUBLE);
		return () => clearTimeout(timer);
	}, [picked, before, structured, told, isByKey, speaks]);

	const part =
		picked.ranges.length > 0
			? partAt(structured.elements, picked.cursor[0])
			: undefined;
	const [copied, setCopied] = useState(0);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(0), COPIED);
		return () => clearTimeout(timer);
	}, [copied]);
	const says = (text: string) => {
		setWhy(text);
		speaks(text);
	};
	const copies = async (text: string, what: string, but = "") => {
		try {
			await navigator.clipboard.writeText(text);
		} catch {
			return says(`${what} could not be copied`);
		}
		setCopied(performance.now());
		// On the button for who sees it: a notice would lie over what is pressed next.
		if (but) says(`${what} copied. ${but}`);
		else speaks(`${what} copied`);
	};
	const runs = picked.ranges.map(([from, to]) => sequence.slice(from - 1, to));
	const copiesSequence = () => copies(runs.join("\n"), "Sequence");
	const isPart = part && partOf(structured.elements, picked.ranges) === part;
	/** What a key does in the drawing. */
	const does = (key: string, shiftKey = false) => {
		const result = pressed(picked, { key, shiftKey }, facts);
		if (result && "why" in result) says(result.why);
		else if (result) pick(result.now);
	};
	const actions: MenuEntry[] = [
		{
			id: "part",
			label: `Select ${part?.name ?? "the stem or loop"}`,
			shortcut: "S",
			unavailable: isPart ? "It is what is selected" : undefined,
			onSelect: () => does("s"),
		},
		{
			id: "add-part",
			label: `Add ${part?.name ?? "the stem or loop"}`,
			shortcut: "Shift+S",
			unavailable:
				part &&
				isSame(joined([...picked.ranges, ...part.ranges]), picked.ranges)
					? "It is selected"
					: undefined,
			onSelect: () => does("s", true),
		},
		{
			id: "partners",
			label: "Add the partners",
			shortcut: "P",
			onSelect: () => does("p"),
		},
		{
			id: "return",
			label: "Go to what is selected",
			shortcut: "T",
			onSelect: returns,
		},
	];
	const copying: MenuEntry[] = [
		{
			id: "sequence",
			label: "Sequence",
			shortcut: "Mod+C",
			onSelect: copiesSequence,
		},
		{
			id: "fasta",
			label: "FASTA",
			onSelect: () =>
				copies(
					picked.ranges
						.map(([from, to], i) => `>${name}/${from}-${to}\n${runs[i]}`)
						.join("\n"),
					"FASTA",
				),
		},
		{
			id: "table",
			label: tracks.length > 0 ? "Table, with its values" : "Table",
			onSelect: () =>
				copies(tableOf(structured, picked.ranges, tracks), "Table"),
		},
		{
			id: "dot-bracket",
			label: "With its pairs, dot-bracket",
			onSelect: () => {
				const { text, cut } = dotBracketOf(structured, picked.ranges);
				return copies(
					text,
					"Dot-bracket",
					cut > 0
						? `${cut} selected ${cut === 1 ? "base is" : "bases are"} paired outside the selection, and unpaired in the copy`
						: "",
				);
			},
		},
	];
	return (
		<section
			ref={root}
			aria-label={name}
			className="@container/record flex h-full min-h-0 flex-col gap-2"
			onKeyDownCapture={(event) => {
				if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
				// The hand is still on the mouse.
				const { nativeEvent } = event;
				if (["Mod+C", "Mod+A"].some((key) => matchesShortcut(nativeEvent, key)))
					return;
				if ((event.target as Element).matches("[data-slot=structure-drawing]"))
					setByKey(true);
			}}
			onKeyDown={(event) => {
				// From wherever in the view the person is: a menu has just closed, or a button was pressed.
				const at = event.target as Element;
				// What opens over the view has keys of its own.
				if (!event.currentTarget.contains(at) || at.closest("input")) return;
				// The tip of a button goes with the same Escape.
				if (event.defaultPrevented && event.key !== "Escape") return;
				if (event.key === "?") {
					event.preventDefault();
					cameByKey.current = true;
					setShowsKeys(true);
				}
				if (matchesShortcut(event.nativeEvent, "Mod+A")) {
					event.preventDefault();
					pick(everything(picked, { sequence }));
				}
				if (matchesShortcut(event.nativeEvent, "Mod+Z")) {
					event.preventDefault();
					goesBack();
				}
				if (matchesShortcut(event.nativeEvent, "Mod+Shift+Z")) {
					event.preventDefault();
					goesOn();
				}
				if (event.key === "Escape" && picked.ranges.length > 0) {
					event.preventDefault();
					pick(cleared(picked));
					// The button that the person was on goes with the selection.
					if (at.closest("[data-slot=selection-bar]")) goesToDrawing([]);
				}
				if (
					matchesShortcut(event.nativeEvent, "Mod+C") &&
					window.getSelection()?.isCollapsed !== false
				) {
					event.preventDefault();
					if (picked.ranges.length > 0) void copiesSequence();
					else says("Nothing is selected");
				}
			}}
			onPointerDownCapture={() => setByKey(false)}
			onFocusCapture={(event) => {
				const at = event.target as Element;
				if (at.matches("[data-slot=structure-drawing]:focus-visible"))
					setByKey(true);
			}}
			onBlurCapture={({ currentTarget, relatedTarget }) => {
				// At a button of the view the person still wants to see where they are.
				if (!currentTarget.contains(relatedTarget)) setByKey(false);
			}}
		>
			<div className="flex min-h-8 items-center gap-3">
				<h2 className="mr-auto min-w-0 truncate text-base font-semibold">
					{name}{" "}
					<span className="pl-1 font-normal text-quiet">
						{sequence.length} nt
					</span>
				</h2>
				{tracks.length > 0 && (
					<DropdownMenu
						label="Colour by"
						align="end"
						entries={[
							...tracks.map(
								(one): MenuEntry => ({
									type: "radio",
									id: one.name,
									label: one.name,
									checked: one === track,
									onSelect: () => setColouring(one.name),
								}),
							),
							{
								type: "radio",
								id: "none",
								label: "No colour",
								checked: !track,
								onSelect: () => setColouring(null),
							},
						]}
					>
						<button type="button" className={growingButton({ size: "md" })}>
							<span className="font-normal text-quiet">Colour by</span>
							{track?.name ?? "none"}
							<ChevronDown aria-hidden className="size-3.5 text-quiet" />
						</button>
					</DropdownMenu>
				)}
			</div>
			<div className="grid min-h-40 flex-1">
				<StructureDrawing
					form={form}
					onForm={setForm}
					structured={structured}
					picked={shown}
					went={went}
					onPick={pick}
					onDrag={setDragged}
					onHover={(position, part) => {
						setHovered({ position, part });
						if (part) setWhy(undefined);
					}}
					onSay={says}
					onTell={speaks}
					onGoTo={() => setGoing(true)}
					onReturn={returns}
					onFormChosen={(byKey) => {
						goesToDrawing(byKey ? undefined : []);
						setByKey(byKey);
					}}
					track={track}
					// Where the person is stays to be seen while they say where to go.
					withCursor={isByKey || isGoing}
					description={[
						structureText(structured),
						track && `Coloured by ${track.name}`,
						summary ? `Selected: ${summary}` : "Nothing is selected",
						mean,
						`The cursor is on ${cursorText(structured, picked.cursor, told)}`,
						"The question mark shows every key",
					]
						.filter(Boolean)
						.join(". ")}
				/>
			</div>
			{/* In a narrow pane each of the two has two lines, whatever is in them: the drawing keeps its height. */}
			<div className="flex flex-wrap items-center gap-x-4 px-1 text-sm/7 @2xl/record:flex-nowrap">
				<p
					data-slot="readout"
					className="min-w-0 basis-full truncate @2xl/record:flex-1"
				>
					{readout}
				</p>
				{track && <Legend track={track} length={sequence.length} />}
			</div>
			<div
				data-slot="selection-bar"
				className="flex flex-wrap items-center gap-x-2 px-1 text-sm/8 @xl/record:flex-nowrap"
			>
				{isGoing ? (
					<GoTo
						structured={structured}
						was={asked}
						onDone={(target, text) => {
							setGoing(false);
							if (text) setAsked(text);
							if (target) {
								const now = target.ranges
									? taken(picked, target.ranges, target.cursor)
									: movedTo(picked, target.cursor);
								setWent(now);
								pick(now);
							}
							goesToDrawing(["Enter"]);
							setByKey(true);
						}}
					/>
				) : (
					<>
						<div className="flex min-w-0 basis-full items-center gap-1 @xl/record:flex-1">
							{/* The mean goes to a second line, which is not seen, where it would cut off what is selected. */}
							<div className="flex h-8 min-w-0 flex-1 flex-wrap overflow-hidden">
								<p data-slot="selection" className="max-w-full truncate">
									{summary ?? (
										<span className="text-quiet">
											{before ? (
												"Cleared"
											) : (
												<>
													<span className="@3xl/record:hidden">
														{isByKey ? KEYS_SHORT : HOW_SHORT}
													</span>
													<span className="hidden @3xl/record:inline">
														{isByKey ? KEYS : form === "arcs" ? HOW_ARCS : HOW}
													</span>
												</>
											)}
										</span>
									)}
								</p>
								{mean && (
									<p
										data-slot="mean"
										className="shrink-0 pl-2 whitespace-nowrap text-quiet"
									>
										{mean}
									</p>
								)}
							</div>
							{before && (
								<Tooltip content={RESTORES(before)}>
									<Button
										size="sm"
										variant="ghost"
										className="ml-auto max-w-48"
										onClick={({ detail }) => {
											restores();
											goesToDrawing(detail ? [] : undefined);
										}}
									>
										<span className="truncate">
											Restore
											<span className="sr-only @lg/record:not-sr-only">
												{" "}
												{shortText(structured, before.ranges)}
											</span>
										</span>
									</Button>
								</Tooltip>
							)}
						</div>
						<div className="ml-auto flex h-8 items-center gap-1">
							{summary && (
								<>
									<DropdownMenu label="Copy" align="end" entries={copying}>
										<Button size="sm" variant="ghost" className="min-w-21">
											{copied ? "Copied" : "Copy"}
											{copied ? (
												<Check aria-hidden />
											) : (
												<ChevronDown aria-hidden />
											)}
										</Button>
									</DropdownMenu>
									<DropdownMenu label="Selection" align="end" entries={actions}>
										<Tool label="More for the selection">
											<Ellipsis aria-hidden />
										</Tool>
									</DropdownMenu>
									<Button
										size="sm"
										variant="ghost"
										onClick={({ detail }) => {
											pick(cleared(picked));
											goesToDrawing(detail ? [] : undefined);
										}}
									>
										Clear
									</Button>
								</>
							)}
							<Button size="sm" variant="ghost" onClick={() => setGoing(true)}>
								Go to…
							</Button>
							<Keys
								isOpen={showsKeys}
								onOpenChange={setShowsKeys}
								onClosed={() => {
									if (!cameByKey.current) return false;
									cameByKey.current = false;
									goesToDrawing([]);
									return true;
								}}
							/>
						</div>
					</>
				)}
			</div>
			<p aria-live="polite" className="sr-only">
				{said}
			</p>
		</section>
	);
}

function Legend({ track, length }: { track: Track; length: number }) {
	const [from, to] = endsOf(track);
	const values = Array.from({ length }, (_, i) => valueAt(track, i + 1));
	const hasGaps = values.includes(undefined);
	const is = (what: (value: number) => boolean) =>
		values.some((value) => value !== undefined && what(value));
	const bar = useRef<HTMLSpanElement>(null);
	const scale = useScale(bar, track)?.scale;
	return (
		<p data-slot="legend" className="flex items-center gap-2 text-quiet">
			{/* Beside the readout it has room in a wide view only, and what the dots mean is in the list of the keys too. */}
			{hasGaps && (
				<span className="mr-2 flex items-center gap-1.5 @2xl/record:hidden @3xl/record:flex">
					<span
						aria-hidden
						className="size-3 rounded-full border border-outline border-dotted"
					/>
					not measured
				</span>
			)}
			{/* What is beyond an end has the colour of that end. */}
			<span className="tabular-nums">
				{is((value) => value < from) && "≤ "}
				{valueText(from)}
			</span>
			<span
				ref={bar}
				aria-hidden
				className="h-2 w-24 rounded-full border border-outline forced-color-adjust-none"
				style={{ background: scale && gradientOf(scale) }}
			/>
			<span className="tabular-nums">
				{is((value) => value > to) && "≥ "}
				{valueText(to)}
			</span>
			<span className="text-chalk">{track.name}</span>
		</p>
	);
}

/** "Go to": a position moves the cursor there, a range or a name is selected. */
function GoTo({
	structured,
	was,
	onDone,
}: {
	structured: Structured;
	was: string;
	/** Left out where the person goes nowhere. */
	onDone: (
		target?: Exclude<ReturnType<typeof targetOf>, { why: string }>,
		text?: string,
	) => void;
}) {
	const [text, setText] = useState(was);
	const [why, setWhy] = useState<string>();
	const says = useId();
	const field = useRef<HTMLInputElement>(null);
	useEffect(() => field.current?.select(), []);
	const goes = (event: FormEvent) => {
		event.preventDefault();
		if (!text.trim()) return onDone();
		const target = targetOf(text, structured);
		if ("why" in target) setWhy(target.why);
		else onDone(target, text);
	};
	const example = structured.elements.list.find(({ kind }) => kind === "stem");
	return (
		<form
			onSubmit={goes}
			className="flex min-w-0 basis-full flex-wrap items-center gap-x-2 @xl/record:flex-nowrap"
		>
			<label className="flex items-center gap-2">
				Go to
				<input
					ref={field}
					value={text}
					onChange={(event) => {
						setText(event.target.value);
						setWhy(undefined);
					}}
					onKeyDown={(event) => {
						if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
						event.preventDefault();
						event.stopPropagation();
						onDone();
					}}
					autoComplete="off"
					spellCheck={false}
					aria-invalid={why ? true : undefined}
					aria-describedby={says}
					placeholder={`10, 10–20${example ? ` or ${example.name}` : ""}`}
					className={cn(controlVariants(), "h-7 w-44 px-2")}
				/>
			</label>
			<Tool label="Go" type="submit">
				<Check aria-hidden />
			</Tool>
			<span
				id={says}
				role="status"
				className={cn(
					"min-w-0 basis-full truncate @xl/record:flex-1",
					why ? "text-danger" : "text-quiet",
				)}
			>
				{why ??
					`A position from 1 to ${structured.sequence.length}, a range, a name, or several with commas`}
			</span>
		</form>
	);
}
