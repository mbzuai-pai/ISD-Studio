// A record with its secondary structure: the drawing, the readout line and the selection bar around one selection
// (docs/design/workspace-interaction.md, sections 1 and 13). A 3D model joins the same selection; the tracks will.
import { Check, ChevronDown, Ellipsis } from "lucide-react";
import {
	type FormEvent,
	useCallback,
	useEffect,
	useEffectEvent,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { Button, growingButton } from "@/components/ui/button";
import { controlVariants } from "@/components/ui/input";
import { Tooltip } from "@/components/ui/tooltip";
import { DropdownMenu, type MenuEntry } from "@/design-system/components";
import { focusWithRing, ignoreActivationKeys } from "@/design-system/focus";
import { detectPlatform, matchesShortcut } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import {
	begun,
	chainText,
	fileOf,
	type Going,
	withoutThose,
} from "../model/file";
import {
	type Look,
	ModelDrawing,
	type Form as ModelForm,
	type Pointing,
} from "../model/ModelDrawing";
import type { Linked } from "../model/model";
import { elementsOf, type SecondaryStructure } from "./elements";
import { Keys } from "./Keys";
import { endsOf, gradientOf, type Track, useScale, valueAt } from "./paint";
import { everything, pressed } from "./pickKeys";
import { type Form, StructureDrawing } from "./StructureDrawing";
import {
	ALONE,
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
	type Sought,
	type Structured,
	selectionText,
	shortText,
	stepText,
	structureText,
	type Target,
	tableOf,
	targetOf,
	valueText,
} from "./say";
import {
	cleared,
	countOf,
	has,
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
const HOW_BOTH = `Click a base · Shift extends · ${MOD} adds · double click takes the stem or loop · drag moves the drawing and turns the model`;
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

/** What has the keyboard in a view. */
const VIEW =
	"[data-slot=structure-drawing], [data-slot=model-drawing], [data-slot=model-table]";
/** What was selected, and in which copy of the model that was. */
type Step = Picked & {
	chain?: string;
	/** The press that took it away: one of a double click has the same number as the first. */
	clicked?: number;
};
/** With one more. The drawing and what is round it both take an Escape, and to go on in another copy may have been noted already: that is one. */
const withStep = (back: readonly Step[], was: Step) => {
	const last = back.at(-1);
	const isIn = last?.ranges === was.ranges && last.chain === was.chain;
	return isIn ? back : [...back, was].slice(-STEPS);
};
type Steps = {
	back: readonly Step[];
	on: readonly Step[];
	/** The last step made a run longer or shorter with Shift and a key. */
	isRun?: boolean;
};
const NO_STEPS: Steps = { back: [], on: [] };
/** What was selected then, as a new one. */
const bareOf = ({ chain, clicked, ...picked }: Step): Picked => picked;

/**
 * The copy of the record in a model that the person is on, where it has several and they have gone to one, and the one that their selection
 * is meant in: none where that is every copy. To look closer at one, or to walk to another, does not change what is selected.
 */
type On = { chain?: string; meant?: string };
/** What is said once a view has gone somewhere. */
const IN_VIEW = " is in view";

const ALREADY = "Already selected";
const RESTORES = ({ ranges }: Picked) =>
	`Restore selects ${rangesText(ranges)} again`;

export type Record = SecondaryStructure & { name: string };

/** Beside each other each view has at least so much room, in pixels. */
const ROOM = 320;
const GAP = 8;
const VIEWS = ["2D", "3D"] as const;
type ViewName = (typeof VIEWS)[number];

type RecordViewProps = {
	record: Record;
	tracks?: readonly Track[];
	/** Its 3D model, where there is one. */
	linked?: Linked;
};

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

function Recorded({ record, tracks = NONE, linked }: RecordViewProps) {
	const { name, sequence } = record;
	const [bare] = useState(
		(): Structured => ({ name, sequence, elements: elementsOf(record) }),
	);
	const file = useMemo(() => linked && fileOf(linked, bare), [linked, bare]);
	/** Parts of the file that the person has hidden. */
	const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
	const [modelForm, setModelForm] = useState<ModelForm>("ribbon");
	const [seen, seenFile] = useMemo(() => {
		if (!linked || !file || hidden.size === 0) return [linked, file];
		const gone = file.parts.flatMap(({ key, residues }) =>
			hidden.has(key) ? residues : [],
		);
		const left = withoutThose(linked, new Set(gone));
		const { hasChains, parts } = file;
		const isLessCopies = parts.some(
			({ key, copy }) => copy !== undefined && hidden.has(key),
		);
		return [left, fileOf(left, bare, { hasChains, isLessCopies })];
	}, [linked, file, hidden, bare]);
	const structured = useMemo(
		(): Structured => ({
			...bare,
			// What is told of a base is what is shown of it.
			file: file &&
				seenFile && {
					...file.names,
					textOf: seenFile.names.textOf,
					columns: seenFile.names.columns,
				},
		}),
		[bare, file, seenFile],
	);
	const [form, setForm] = useState<Form>("drawing");
	const facts = useMemo(() => factsOf(structured), [structured]);
	const [picked, setPicked] = useState<Picked>(NOTHING);
	/** Selections that are gone, the one that went last at the end. */
	const [lost, setLost] = useState<readonly Step[]>([]);
	const before = lost.at(-1);
	const [hovered, setHovered] = useState<Pointing & { view?: ViewName }>({});
	/** What the pointer is on in one view is marked in the other. */
	const pointedFrom = (view: ViewName) =>
		hovered.view === view ? hovered : undefined;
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
	/** From its button, with the keyboard, or from a view. */
	const [isGoing, setGoing] = useState<"button" | "view" | false>(false);
	const goButton = useRef<HTMLButtonElement>(null);
	/** What was asked for the last time: from "Stem 20" it is not far to "Stem 21". */
	const [asked, setAsked] = useState("");
	const root = useRef<HTMLElement>(null);
	const views = useRef<HTMLDivElement>(null);
	const [hasRoom, setHasRoom] = useState(true);
	useLayoutEffect(() => {
		const at = views.current;
		if (!at) return;
		const measure = () => {
			const hasBoth = at.clientWidth >= 2 * ROOM + GAP;
			setHasRoom(hasBoth);
			if (hasBoth || !at.contains(document.activeElement)) return;
			// The view that stays is the one that the person is in.
			const view = VIEWS.find(
				(one) =>
					document.activeElement
						?.closest("[data-view]")
						?.getAttribute("data-view") === one,
			);
			if (view)
				setWanted((now) =>
					now[0] === view ? now : [view, ...now.filter((one) => one !== view)],
				);
		};
		measure();
		const watches = new ResizeObserver(measure);
		watches.observe(at);
		return () => watches.disconnect();
	}, []);
	/** What the person wants to see, the last one first: where there is room for one, it is that one. */
	const [wanted, setWanted] = useState<readonly ViewName[]>(["2D", "3D"]);
	const open: readonly ViewName[] = !linked
		? ["2D"]
		: hasRoom
			? wanted
			: wanted.slice(0, 1);
	/** Where the keyboard was the last time, for what leads back to it. */
	const lastView = useRef<ViewName>("2D");
	/** By one of these keys; with a press of the pointer by none. */
	const goesToDrawing = (by: readonly string[] = ["Enter", " "]) => {
		// A model that is shown as a table still has its picture, out of sight.
		const all = [
			...(root.current?.querySelectorAll<HTMLElement>(VIEW) ?? []),
		].filter((one) => one.checkVisibility({ visibilityProperty: true }));
		const isLast = (one: HTMLElement) =>
			one.closest("[data-view]")?.getAttribute("data-view") ===
			lastView.current;
		const at = all.find(isLast) ?? all[0];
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
	/** Something was chosen in the menu of this view. */
	const goesTo = (view: ViewName, byKey: boolean) => {
		lastView.current = view;
		goesToDrawing(byKey ? undefined : []);
		setByKey(byKey);
	};
	const [showsKeys, setShowsKeys] = useState(false);
	/** `?` was pressed here, and the person goes on here. */
	const cameFrom = useRef<HTMLElement>(null);

	/** Neither one base nor a stem or loop nor everything, which are selected again at one go. */
	const isBuilt = ({ ranges }: Picked) =>
		countOf(ranges) > 1 &&
		countOf(ranges) < sequence.length &&
		!partOf(structured.elements, ranges);
	const [{ chain, meant }, setOn] = useState<On>({});
	/** What was selected before, step by step, and what a step back has left. */
	const [steps, setSteps] = useState<Steps>(NO_STEPS);
	/** A row of the table that is no base of the record, for as long as the person is on it. */
	const [aside, setAside] = useState<string>();
	// Another model of the same record has other places, chains and parts: nothing of the view of the last one holds for it.
	const [models, setModels] = useState({ linked, count: 0 });
	if (models.linked !== linked) {
		setModels({ linked, count: models.count + 1 });
		setHidden(new Set());
		setOn({});
		setAside(undefined);
		const inNone = (all: readonly Step[]) =>
			all.map((one) => ({ ...one, chain: undefined }));
		setLost(inNone(lost));
		setSteps({ back: inNone(steps.back), on: inNone(steps.on) });
	}
	/** How the model was looked at when its view was closed. */
	const looked = useRef<Look & { of: number }>(undefined);
	/** What came with a change and is said with it. */
	const news = useRef<string[]>([]);
	/** The keyboard was in the model when its view went. */
	const wasIn = useRef(false);
	const goesOnThere = useEffectEvent(() => {
		if (!wasIn.current) return;
		// Where no model follows on this one they have gone on elsewhere, and stay there when one comes.
		wasIn.current = false;
		goesToDrawing([]);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: another model has a view of its own, and the person goes on in it
	useLayoutEffect(() => goesOnThere(), [models.count]);
	const isStep = useRef(false);
	const isSome = picked.ranges.length > 0;
	/** The same as the state, also for what one key or click does after another. */
	const isAt = useRef<On>({ chain, meant });
	useLayoutEffect(() => {
		isAt.current = { chain, meant };
	}, [chain, meant]);
	/** How often the button of the mouse went down, where the second press of a double click does not count. */
	const presses = useRef(0);
	/** That the same bases are meant in another copy than before is a step too. */
	const goesOnIn = (now: On, isLed = false) => {
		const { meant } = isAt.current;
		isAt.current = now;
		setOn(now);
		if (!isSome || isLed || now.meant === meant) return;
		const was = { ...picked, chain: meant, clicked: presses.current };
		setSteps(({ back }) => ({ back: withStep(back, was), on: [] }));
	};
	/** To this copy. */
	const goesIn = (now: string | undefined, how?: Going) => {
		const { meant } = isAt.current;
		if (how === "cursor") return goesOnIn({ chain: now, meant });
		// What is added from another copy makes it a selection of all of them; and one of all stays so where only one is looked at.
		const isOfAll =
			isSome &&
			((how === "beside" && now !== meant) ||
				(how === "led" && meant === undefined));
		goesOnIn({ chain: now, meant: isOfAll ? undefined : now }, how === "led");
	};
	/** Selected with a key, where the cursor is. */
	const keysIn = ({ ranges, cursor }: Picked) => {
		const { chain, meant } = isAt.current;
		const both = joined([...ranges, ...picked.ranges]);
		const isMore = isSome && isSame(both, ranges);
		const isLess = isSame(both, picked.ranges) && !has(ranges, cursor[0]);
		if (isLess || (isMore && meant === chain)) return;
		goesOnIn({ chain, meant: isMore ? undefined : chain });
	};
	const pick = (now: Picked, by?: "key" | "pointer" | "double") => {
		setWhy(undefined);
		setPicked(now);
		setAside(undefined);
		isStep.current = false;
		if (now.ranges === picked.ranges)
			// Only the cursor has moved: a run after that is a new one.
			return setSteps((all) => (all.isRun ? { ...all, isRun: false } : all));
		const was: Step = { ...picked, chain: meant };
		setLost((all) => lostNow(all, was, now));
		// A run that a held key makes longer and longer is one step.
		const isRun =
			by === "key" &&
			now.anchor !== undefined &&
			now.anchor === (picked.anchor ?? picked.cursor[0]) &&
			now.beside === picked.beside;
		const isAsNow = isSame(now.ranges, picked.ranges);
		if (isAsNow && by !== "double") return;
		const clicked = by === "key" ? undefined : presses.current;
		setSteps(({ back, isRun: wasRun }) => {
			const next = (all: readonly Step[]) => ({ back: all, on: [], isRun });
			if (isRun && wasRun) return next(back);
			if (by === "double") {
				// Its first click has taken a base, or added one that the second took out again: back is to what was there before that.
				const at = back.findIndex((one) => one.clicked === clicked);
				if (at >= 0) {
					const { ranges, chain } = back[at];
					const isAsWas =
						isSame(ranges, now.ranges) && chain === isAt.current.meant;
					return next(back.slice(0, isAsWas ? at : at + 1));
				}
				// A part of one base that is selected: its first click has changed nothing either.
				if (isAsNow) return next(back);
			}
			return next(withStep(back, { ...was, clicked }));
		});
	};
	/** A copy that is hidden is none that the person could be on. */
	const seenOf = (id: string | undefined, without = hidden) => {
		const part = file?.parts.find(({ copy }) => copy === id);
		return part && !without.has(part.key) ? id : undefined;
	};
	const goesInto = ({ chain }: Step) => {
		const id = seenOf(chain);
		setOn({ chain: id, meant: id });
	};
	/** One step back, or on again after it. */
	const steppedTo = (to: Step | undefined, now: Steps) => {
		if (!to) return;
		setWhy(undefined);
		isStep.current = true;
		// As a new one: it was not asked for by name again, and is only brought into sight. With nothing selected the person stays here.
		setPicked(to.ranges.length > 0 ? bareOf(to) : cleared(picked));
		goesInto(to);
		setLost((all) => lostNow(all, { ...picked, chain: meant }, to));
		setSteps({ ...now, isRun: false });
	};
	const goesBack = () => {
		const { back, on } = steps;
		if (back.length === 0)
			return says("There is no earlier selection to bring back");
		steppedTo(back.at(-1), {
			back: back.slice(0, -1),
			on: [...on, { ...picked, chain: meant }],
		});
	};
	const goesOn = () => {
		const { back, on } = steps;
		if (on.length === 0) return says("There is no later selection");
		steppedTo(on.at(-1), {
			back: [...back, { ...picked, chain: meant }],
			on: on.slice(0, -1),
		});
	};
	/**
	 * One that was put together is worth keeping. A stem or a loop is offered again once nothing or one base is selected in its place, as
	 * after a click that went astray, and until something else is.
	 */
	const lostNow = (all: readonly Step[], was: Step, now: Picked) => {
		const others = all.filter((one) => !isSame(one.ranges, now.ranges));
		const isLittle = countOf(now.ranges) < 2;
		if (isLittle && countOf(was.ranges) < 2) return others;
		const isGone = isLost(was, now) || countOf(now.ranges) === sequence.length;
		if (was.ranges.length === 0 || !isGone) return others.filter(isBuilt);
		const kept = others.filter(
			(one) => isBuilt(one) && !isSame(one.ranges, was.ranges),
		);
		// It is what the person wants back, but for everything where there is something better.
		const isWanted =
			isLittle && (kept.length === 0 || countOf(was.ranges) < sequence.length);
		return isBuilt(was) || isWanted ? [...kept, was].slice(-KEPT) : kept;
	};
	/** The last one that went. What is selected now goes behind all others, so that pressing again and again leads to each of them. */
	const restores = () => {
		if (!before) return;
		setWhy(undefined);
		isStep.current = false;
		// As a new one: it was not asked for by name again, and is only brought into sight.
		setPicked(bareOf(before));
		goesInto(before);
		const was: Step = { ...picked, chain: meant };
		setSteps(({ back }) => ({
			back: [...back, was].slice(-STEPS),
			on: [],
		}));
		setLost((all) => [
			...(isBuilt(picked) ? [was] : []),
			...all.slice(0, -1).filter((one) => !isSame(one.ranges, picked.ranges)),
		]);
	};
	/** What the model was asked to turn to. */
	const [sought, setSought] = useState<Sought>();
	/** The drawing goes to what is selected, as if it had been asked for by name. */
	const brings = () => {
		// Without a selection to where the person is.
		const now =
			picked.ranges.length > 0
				? { ...picked }
				: movedTo(picked, [...picked.cursor]);
		setWent(now);
		setPicked(now);
		// Nothing of it has changed that would have to be told.
		drops();
		last.current = { ...last.current, picked: now };
	};
	/** Every view goes there. */
	const returns = () => {
		brings();
		const [at] = picked.cursor;
		const isBase = picked.ranges.length === 0;
		setSought({
			ranges: isBase ? [picked.cursor] : picked.ranges,
			isAgain: true,
		});
		speaks(
			`${isBase ? `${sequence[at - 1]}${at}` : "What is selected"}${IN_VIEW}`,
		);
	};
	/** To what was asked for by name: every view goes there, and it is selected. */
	const leadsTo = ({ ranges, cursor, chain: asked }: Target) => {
		// Whoever is on one copy stays on it, if it has this base.
		const own = seenFile?.copies.find(({ id }) => id === chain);
		const leads = asked ?? (own?.at.has(cursor[0]) ? own.id : undefined);
		const now = taken(picked, ranges, cursor);
		setWent(now);
		goesIn(leads, asked ? undefined : "led");
		pick(now);
		setSought({ ranges, chain: leads });
		const part = file?.parts.find(({ copy }) => copy === leads);
		if (leads === undefined || !part || !hidden.has(part.key)) return;
		const isBack = `${part.text} is shown again`;
		news.current.push(isBack);
		const there = { ...structured, place: file?.placeIn(leads, cursor) };
		setWhy(`${isBack} · ${cursorText(there, cursor, told)}`);
		setHidden(new Set([...hidden].filter((key) => key !== part.key)));
	};
	/** What a pointer that is down would select: shown like the selection, which it is once it is let go. */
	const [dragged, setDragged] = useState<Picked>();
	const shown = dragged ?? picked;
	const summary =
		shown.ranges.length > 0
			? selectionText(structured, shown.ranges)
			: undefined;
	const mean = meanText(shown.ranges, told[0]);
	/** Selected are bases of the record, and so they are in each of its copies: that has to be known. */
	const copiesText = seenFile?.whereAre(shown.ranges, meant);
	const isThere = isByKey || picked.ranges.length > 0;
	const here = useMemo((): Structured => {
		const place =
			chain === undefined ? undefined : file?.placeIn(chain, picked.cursor);
		return place === undefined ? structured : { ...structured, place };
	}, [structured, file, chain, picked.cursor]);
	const where = aside ?? cursorText(here, picked.cursor, told);
	/** After a click on a stem or a chain nobody sees where in it the cursor is. */
	const whole = isByKey
		? undefined
		: partOf(structured.elements, picked.ranges);
	const isAll = !isByKey && countOf(picked.ranges) === sequence.length;
	const readout =
		why ??
		(hovered.position && hovered.place !== undefined
			? // One residue of the file, and not all that it has for this base.
				baseText(
					{ ...structured, place: hovered.place },
					hovered.position,
					told,
				)
			: hovered.position
				? baseText(structured, hovered.position, told)
				: hovered.part
					? partText(hovered.part)
					: hovered.place
						? hovered.place
						: whole
							? partText(whole)
							: isThere && !isAll
								? where
								: pairsText(structured));

	// What a screen reader hears: the cursor when it moves, the selection when it changes.
	const [said, setSaid] = useState("");
	/** The same words are heard a second time only where something of them has changed: here a space at the end. */
	const speaks = useCallback(
		(text: string) => setSaid((now) => (now === text ? `${text}\u00a0` : text)),
		[],
	);
	/** What is still to be said, when the keys rest. */
	const waits = useRef<ReturnType<typeof setTimeout>>(undefined);
	const drops = useCallback(() => {
		clearTimeout(waits.current);
		waits.current = undefined;
	}, []);
	const last = useRef({
		picked,
		before,
		sought,
		copies: "",
		at: -Infinity,
	});
	useEffect(() => {
		const was = last.current;
		if (was.picked === picked) return;
		const tells = () => {
			const copies = seenFile?.whereAre(picked.ranges, meant) ?? "";
			last.current = { picked, before, sought, copies, at: performance.now() };
			const text = isStep.current
				? stepText(here, was.picked, picked)
				: changeText(here, was.picked, picked, told);
			speaks(
				[
					text,
					...(isSame(was.picked.ranges, picked.ranges)
						? // A step back or on to the same bases is one to another copy.
							[isStep.current && begun(copies)]
						: [
								meanText(picked.ranges, told[0]),
								// That all is as it should be is only written.
								...(seenFile?.notesOn(picked.ranges) ?? [])
									.filter(({ isWell }) => !isWell)
									.map(({ text }) => text),
								// Whoever went to one copy may think that it is this one alone.
								(meant !== undefined || was.copies !== copies) &&
									// Of a single base it is said already where it is.
									!text.endsWith(ALONE) &&
									begun(copies),
							]),
					...news.current.splice(0),
					// A step back or on brings what it takes away back itself.
					!isStep.current &&
						before &&
						was.before !== before &&
						RESTORES(before),
				]
					.filter(Boolean)
					.join(". "),
			);
		};
		// The first of several keys is said at once, and then the last of them.
		const isAlone = performance.now() - was.at > DOUBLE;
		was.at = performance.now();
		// Where the view goes somewhere it is not known yet which copy will be seen.
		const isLed = was.sought !== sought && (seenFile?.copies.length ?? 0) > 1;
		if (isByKey && isAlone && !isLed) return tells();
		waits.current = setTimeout(() => {
			waits.current = undefined;
			tells();
		}, DOUBLE);
		return drops;
	}, [
		picked,
		before,
		here,
		meant,
		seenFile,
		told,
		isByKey,
		sought,
		speaks,
		drops,
	]);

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
	/** This is newer than what was still to be said, which would take its place. */
	const speaksNow = (text: string) => {
		if (waits.current !== undefined) {
			drops();
			last.current = { ...last.current, picked, before, sought };
		}
		speaks(text);
	};
	const says = (text: string) => {
		setWhy(text);
		speaksNow(text);
	};
	const opens = (one: ViewName) => {
		const others = wanted.filter((other) => other !== one);
		if (!open.includes(one)) return setWanted([one, ...others]);
		if (others.length === 0 || !hasRoom) return says("One view stays open");
		setWanted(others);
	};
	/** Something was done: what the line said before is no longer so. */
	const tellsDone = (text: string) => {
		setWhy(undefined);
		speaksNow(text);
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
		else tellsDone(`${what} copied`);
	};
	const runs = picked.ranges.map(([from, to]) => sequence.slice(from - 1, to));
	const copiesSequence = () => copies(runs.join("\n"), "Sequence");
	const copiesTable = () =>
		copies(tableOf(structured, picked.ranges, tracks), "Table");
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
			unavailable: isPart ? ALREADY : undefined,
			onSelect: () => does("s"),
		},
		{
			id: "add-part",
			label: `Add ${part?.name ?? "the stem or loop"}`,
			shortcut: "Shift+S",
			unavailable:
				part &&
				isSame(joined([...picked.ranges, ...part.ranges]), picked.ranges)
					? ALREADY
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
			label: "Table for a spreadsheet",
			onSelect: copiesTable,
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
			onMouseDownCapture={({ detail }) => {
				// What is a double click is for the system to say.
				if (detail < 2) presses.current += 1;
			}}
			onKeyDownCapture={(event) => {
				if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
				// The hand is still on the mouse.
				const { nativeEvent } = event;
				if (["Mod+C", "Mod+A"].some((key) => matchesShortcut(nativeEvent, key)))
					return;
				if ((event.target as Element).matches(VIEW)) setByKey(true);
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
					cameFrom.current = at as HTMLElement;
					setShowsKeys(true);
				}
				// Also from a button of the view.
				if (matchesShortcut(event.nativeEvent, "G")) {
					event.preventDefault();
					setGoing("view");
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
					if (picked.ranges.length === 0) says("Nothing is selected");
					// From the table it is a table that is taken along.
					else if (at.closest("[data-slot=model-table]")) void copiesTable();
					else void copiesSequence();
				}
			}}
			onPointerDownCapture={() => setByKey(false)}
			onFocusCapture={(event) => {
				const at = event.target as Element;
				const view = at.closest("[data-view]")?.getAttribute("data-view");
				// What the line said was of the other view.
				if (at.matches(VIEW) && view !== lastView.current) setWhy(undefined);
				if (view) lastView.current = view as ViewName;
				if (at.matches(VIEW) && at.matches(":focus-visible")) setByKey(true);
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
				{linked && (
					<fieldset className="flex gap-1">
						<legend className="sr-only">Views</legend>
						{VIEWS.map((one) => (
							<Button
								key={one}
								variant="ghost"
								size="sm"
								aria-pressed={open.includes(one)}
								className="aria-pressed:bg-select-wash aria-pressed:text-chalk aria-pressed:shadow-[inset_0_0_0_1px_var(--outline)] forced-colors:aria-pressed:outline-1"
								onClick={() => opens(one)}
							>
								{one}
							</Button>
						))}
					</fieldset>
				)}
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
			<div
				ref={views}
				className={cn(
					"grid min-h-40 flex-1 gap-2",
					open.length > 1 && "grid-cols-2",
				)}
			>
				{open.includes("2D") && (
					<div data-view="2D" className="grid min-h-0 min-w-0">
						<StructureDrawing
							form={form}
							onForm={setForm}
							structured={structured}
							picked={shown}
							went={went}
							onPick={(now, by) => {
								// The drawing is of all copies, and so is what is selected there.
								const isMoved = now.ranges === picked.ranges;
								goesOnIn(isMoved ? { meant: isAt.current.meant } : {});
								pick(now, by);
							}}
							onDrag={setDragged}
							pointed={pointedFrom("3D")}
							onHover={(position, part) => {
								setHovered({ position, part, view: "2D" });
								if (part) setWhy(undefined);
							}}
							onSay={says}
							onTell={tellsDone}
							onGoTo={() => setGoing("view")}
							onReturn={returns}
							onFormChosen={(byKey) => goesTo("2D", byKey)}
							track={track}
							// Where the person is stays to be seen while they say where to go.
							withCursor={isByKey || isGoing !== false}
							description={[
								structureText(structured),
								track && `Coloured by ${track.name}`,
								summary ? `Selected: ${summary}` : "Nothing is selected",
								mean,
								`The cursor is on ${where}`,
								"The question mark shows every key",
							]
								.filter(Boolean)
								.join(". ")}
						/>
					</div>
				)}
				{file && seen && seenFile && open.includes("3D") && (
					<div data-view="3D" className="grid min-h-0 min-w-0">
						<ModelDrawing
							key={models.count}
							form={modelForm}
							onForm={setModelForm}
							structured={structured}
							linked={seen}
							file={seenFile}
							parts={file.parts}
							hidden={hidden}
							onHide={(now) => {
								setHidden(now);
								// "Chain A is shown again" is so no more.
								setWhy(undefined);
								setOn(({ chain, meant }) => ({
									chain: seenOf(chain, now),
									meant: seenOf(meant, now),
								}));
							}}
							notes={
								shown.ranges.length > 0
									? seenFile.notesOn(shown.ranges)
									: seenFile.notesOnAll()
							}
							picked={shown}
							pointed={pointedFrom("2D")}
							sought={sought}
							onPick={(now, by) => {
								if (by === "key" && now.ranges !== picked.ranges) keysIn(now);
								pick(now, by);
							}}
							chain={chain}
							meant={meant}
							onChain={goesIn}
							onAside={setAside}
							onHover={(now) => {
								setHovered({ ...now, view: "3D" });
								if (now.place !== undefined) setWhy(undefined);
							}}
							onSay={says}
							onTell={tellsDone}
							onGoTo={() => setGoing("view")}
							onLead={leadsTo}
							onLed={(now) => {
								goesIn(now, "led");
								const what = begun(chainText(now));
								// With a change it is said with that; else at once, behind what came into view.
								if (last.current.picked !== picked)
									news.current.push(`${what}${IN_VIEW}`);
								else
									setSaid((was) =>
										was.trimEnd().endsWith(IN_VIEW)
											? `${was.trimEnd()} in ${chainText(now)}`
											: `${what}${IN_VIEW}`,
									);
							}}
							onReturn={brings}
							look={
								looked.current?.of === models.count ? looked.current : undefined
							}
							onLook={(look, isIn) => {
								looked.current = { ...look, of: models.count };
								wasIn.current = isIn;
							}}
							onChosen={(byKey) => goesTo("3D", byKey)}
							track={track}
							withCursor={isByKey || isGoing !== false}
							description={[
								seenFile.contents(),
								hidden.size > 0 &&
									`Hidden: ${file.parts
										.filter(({ key }) => hidden.has(key))
										.map(({ text }) => text)
										.join(", ")}`,
								summary ? `Selected: ${summary}` : "Nothing is selected",
								copiesText && begun(copiesText),
								mean,
								...seenFile.notesOn(shown.ranges).map(({ text }) => text),
								`The cursor is on ${where}`,
								"The question mark shows every key",
							]
								.filter(Boolean)
								.join(". ")}
						/>
					</div>
				)}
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
							if (!target && isGoing === "button") {
								// The button is there again only then.
								flushSync(() => setGoing(false));
								if (goButton.current) focusWithRing(goButton.current);
								return;
							}
							setGoing(false);
							if (text) setAsked(text);
							if (target) leadsTo(target);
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
														{isByKey
															? KEYS
															: open.includes("3D")
																? HOW_BOTH
																: form === "arcs"
																	? HOW_ARCS
																	: HOW}
													</span>
												</>
											)}
										</span>
									)}
								</p>
								{copiesText && (
									<p
										data-slot="copies"
										className="shrink-0 pl-2 whitespace-nowrap text-quiet"
									>
										{copiesText}
									</p>
								)}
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
										className={cn(
											"ml-auto max-w-48",
											// The first click of a double click offers it, and the second takes that back.
											!isBuilt(before) &&
												"animate-in fade-in-0 fill-mode-backwards delay-300 duration-75",
										)}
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
							<Button
								ref={goButton}
								size="sm"
								variant="ghost"
								onClick={({ detail }) =>
									// With the pointer it is no place where anyone was.
									setGoing(detail === 0 ? "button" : "view")
								}
							>
								Go to…
							</Button>
							<Keys
								withModel={linked !== undefined}
								isOpen={showsKeys}
								onOpenChange={setShowsKeys}
								onClosed={() => {
									const from = cameFrom.current;
									cameFrom.current = null;
									if (!from) return false;
									if (from.isConnected && !from.matches(VIEW))
										focusWithRing(from);
									else goesToDrawing([]);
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

/** "Go to": a position, a range or a name is selected. */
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
					`A position from 1 to ${structured.sequence.length}, a range, a name, or several with commas${structured.file?.example ? `; ${structured.file.example}` : ""}`}
			</span>
		</form>
	);
}
