// A record: its sequence with its tracks, the drawing of its secondary structure and its 3D model, and the readout line and the
// selection bar around the one selection that they share (docs/design/workspace-interaction.md, sections 1 and 13).
import {
	Check,
	ChevronDown,
	CornerDownLeft,
	Ellipsis,
	Palette,
	TriangleAlert,
	X,
} from "lucide-react";
import {
	type FormEvent,
	Fragment,
	type ReactNode,
	type RefObject,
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
import { Elements } from "../model/Elements";
import {
	type BaseIn,
	chainsText,
	chainText,
	fileOf,
	type Going,
	listed,
	type Note,
	type Site,
	withoutThose,
} from "../model/file";
import {
	type Look,
	ModelDrawing,
	type Form as ModelForm,
	type Pointing,
} from "../model/ModelDrawing";
import type { Linked } from "../model/model";
import { TOUCHING } from "../model/near";
import { Divider } from "../tracks/Divider";
import {
	firstHeight,
	naturalHeight,
	openedHeight,
	rowsOf,
} from "../tracks/heights";
import { isShort } from "../tracks/Rows";
import { type Kept, TracksView } from "../tracks/TracksView";
import {
	elementsOf,
	type Range,
	type SecondaryStructure,
	unknownOf,
} from "./elements";
import { Keys } from "./Keys";
import { endsOf, gradientOf, type Track, useScale, valueAt } from "./paint";
import { everything, pressed } from "./pickKeys";
import { useChosen } from "./pointing";
import { type Form, StructureDrawing } from "./StructureDrawing";
import {
	ALONE,
	baseText,
	begun,
	changeText,
	cursorText,
	dotBracketOf,
	factsOf,
	meanText,
	partAt,
	partOf,
	partText,
	rangeIn,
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
	picked as pickedAlone,
	positionsIn,
	taken,
} from "./selection";
import { SWITCH, Tool } from "./Tool";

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

/** These add to what is selected; so does any other with Shift. */
const ADDS = [" ", "p", "P"];

/** What has the keyboard in a view. */
const VIEW =
	"[data-slot=tracks-view], [data-slot=structure-drawing], [data-slot=model-drawing], [data-slot=model-table]";
const PICTURE = "[data-slot=model-drawing]";
/** What has the keys of a view, of those that are seen. A model that is shown as a table still has its picture, out of sight. */
export const drawingsIn = (root: Element) =>
	[...root.querySelectorAll<HTMLElement>(VIEW)].filter(
		(one, _, those) =>
			one.checkVisibility({ visibilityProperty: true }) &&
			// Without motion it goes a moment later than the table has come.
			!(
				one.matches(PICTURE) &&
				those.some((other) => other.matches("[data-slot=model-table]"))
			),
	);
/** What was selected, and in which copy of the model that was. */
type Step = Picked & {
	chain?: string;
	/** What was selected with it and is not the record. */
	site?: Site;
	spots?: readonly BaseIn[];
	/** The parts of the file that were hidden then. */
	hidden?: ReadonlySet<string>;
	/** The press that took it away: one of a double click has the same number as the first. */
	clicked?: number;
};
/** With one more. What was measured is no part of the question: it changes with what is selected alone. The drawing and what is round it both take an Escape, and to go on in another copy may have been noted already: that is one. */
const withStep = (back: readonly Step[], was: Step) => {
	const last = back.at(-1);
	const isIn =
		last?.ranges === was.ranges &&
		last.chain === was.chain &&
		last.site === was.site &&
		last.hidden === was.hidden;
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
const bareOf = ({
	chain,
	site,
	spots,
	hidden,
	clicked,
	...picked
}: Step): Picked => picked;
const NO_SPOTS: readonly BaseIn[] = [];
const isSameSite = (a: Site, b: Site) =>
	a.residues.length === b.residues.length && a.residues[0] === b.residues[0];

/**
 * The copy of the record in a model that the person is on, where it has several and they have gone to one, and the one that their selection
 * is meant in: none where that is every copy. To look closer at one, or to walk to another, does not change what is selected.
 */
type On = { chain?: string; meant?: string };
/** What is said once a view has gone somewhere. */
const IN_VIEW = " is in view";

/** Not "Restore 7–8": beside a model that lacks these residues that would be to build them. */
const RESTORES = ({ ranges }: Picked) =>
	`Select again brings back ${rangesText(ranges)}`;

export type Record = {
	name: string;
	sequence: string;
	/** None where nobody has given its secondary structure, which is another thing than one without a pair. */
	pairs?: SecondaryStructure["pairs"];
};

/** Beside each other each view has at least so much room, in pixels. */
const ROOM = 320;
const GAP = 8;
const VIEWS = ["2D", "3D"] as const;
export type ViewName = (typeof VIEWS)[number];
const VIEW_NAMES = { "2D": "Secondary structure", "3D": "3D model" };
type Place = ViewName | "Tracks";
/** So much height the tracks and the views under them have at least. Where it is less than both need, one of them is shown. */
const TRACKS = 96;
const UNDER = 160;
const LOW = 360;

/** What there is to be told of a model's file, and how to go to the bases that a note tells of. */
export type InFile = {
	/** "Chains A and B are RNA-001. Chain P: protein, 6 residues" */
	summary?: string;
	/** What it lacks, and what it has beside the record. */
	facts: readonly Note[];
	/** What of the record could not be matched though it may be there. */
	unlinked: readonly Note[];
	/** With a key, whose second press then selects nothing. */
	onLead: (those: NonNullable<Note["those"]>, byKey: boolean) => void;
};

type RecordViewProps = {
	record: Record;
	tracks?: readonly Track[];
	/** Its 3D model, where there is one. */
	linked?: Linked;
	/** What stands in the place of a view that there is nothing to draw in yet: that a file is being read, or why it was not. */
	instead?: Partial<{ [view in ViewName]: ReactNode }>;
	/** Why it has no pairs, where that is known: "hairpin.dbn was not read". */
	noPairs?: string;
	/** Files that are still being read, "hairpin.pdb". */
	coming?: string;
	/** Over each view: the file that it is of. */
	title?: (view: ViewName, has: InFile) => ReactNode;
	/** The views in whose file there is something to check: it is seen of those that are closed too. */
	toCheck?: readonly ViewName[];
};

/**
 * Another record has a view of its own: its positions are other bases, and neither a selection nor a place in the drawing can be taken
 * over by number. Where only its pairs become known, or other ones, its bases are the same, and so is what is selected.
 */
export function RecordView(props: RecordViewProps) {
	const { name, sequence } = props.record;
	if (sequence) return <Recorded key={`${name}\n${sequence}`} {...props} />;
	return (
		<section aria-label={name}>
			<h2 className="text-base font-semibold">{name}</h2>
			<p className="text-quiet">This record has no sequence.</p>
		</section>
	);
}

const NONE: readonly Track[] = [];
const NOTHING_ELSE = {};

/** A track is known by its name, here and in the menu: of two with one name the second is "SHAPE (2)". */
function namedApart(tracks: readonly Track[]): readonly Track[] {
	const names = new Set<string>();
	return tracks.map((track) => {
		let name = track.name;
		for (let i = 2; names.has(name); i++) name = `${track.name} (${i})`;
		names.add(name);
		return name === track.name ? track : { ...track, name };
	});
}

function Recorded({
	record,
	tracks: given = NONE,
	linked,
	instead = NOTHING_ELSE,
	noPairs,
	coming,
	title,
	toCheck = [],
}: RecordViewProps) {
	const { name, sequence, pairs } = record;
	const tracks = useMemo(() => namedApart(given), [given]);
	const paired = pairs?.join(" ");
	// biome-ignore lint/correctness/useExhaustiveDependencies: `paired` has the pairs, which may be the same ones in another list
	const elements = useMemo(
		() => (pairs ? elementsOf({ sequence, pairs }) : unknownOf(sequence)),
		[sequence, paired],
	);
	const bare = useMemo(
		(): Structured => ({ name, sequence, elements, noPairs, coming }),
		[name, sequence, elements, noPairs, coming],
	);
	/** What a file is compared with. That another one is still being read changes nothing of it. */
	const known = useMemo(
		() => ({ name, sequence, elements }),
		[name, sequence, elements],
	);
	const file = useMemo(() => linked && fileOf(linked, known), [linked, known]);
	const isIn = useMemo(
		() => ({
			summary: file?.summary(),
			facts: file?.facts() ?? [],
			unlinked: file?.unlinkedNotes() ?? [],
		}),
		[file],
	);
	/** Parts of the file that the person has hidden. */
	const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
	const [modelForm, setModelForm] = useState<ModelForm>("ribbon");
	/** How the model was shown before the colours of the elements made sticks of it. */
	const wasForm = useRef<ModelForm>(undefined);
	const leavesElements = () => {
		if (wasForm.current && modelForm === "sticks")
			setModelForm(wasForm.current);
		wasForm.current = undefined;
	};
	const goneIn = useCallback(
		(without: ReadonlySet<string>) =>
			new Set(
				file?.parts.flatMap(({ key, residues }) =>
					without.has(key) ? residues : [],
				),
			),
		[file],
	);
	const gone = useMemo(() => goneIn(hidden), [goneIn, hidden]);
	const [seen, seenFile] = useMemo(() => {
		if (!linked || !file || hidden.size === 0) return [linked, file];
		const left = withoutThose(linked, gone);
		const { hasChains, parts, isTouched, opensOf } = file;
		const isLessCopies = parts.some(
			({ key, copy }) => copy !== undefined && hidden.has(key),
		);
		return [
			left,
			fileOf(left, known, { hasChains, isLessCopies, isTouched, opensOf }),
		];
	}, [linked, file, hidden, gone, known]);
	const structured = useMemo(
		(): Structured => ({
			...bare,
			// What is told of a base is what is shown of it.
			file: file &&
				seenFile && {
					...file.names,
					textOf: seenFile.names.textOf,
					columnsOf: seenFile.names.columnsOf,
				},
		}),
		[bare, file, seenFile],
	);
	/** In a file as large as a ribosome it takes a while to tell. */
	const contents = useMemo(() => seenFile?.contents(), [seenFile]);
	const [form, setForm] = useState<Form>("drawing");
	const facts = useMemo(() => factsOf(structured), [structured]);
	const [picked, setPicked] = useState<Picked>(NOTHING);
	/** What a pointer that is down would select: shown like the selection, which it is once it is let go. */
	const [dragged, setDragged] = useState<Picked>();
	/** Selections that are gone, the one that went last at the end. */
	const [lost, setLost] = useState<readonly Step[]>([]);
	const before = lost.at(-1);
	const [hovered, setHovered] = useState<
		Pointing & { view?: Place; track?: Track }
	>({});
	/** What the pointer is on in one view is marked in the others. */
	const pointedFor = (view: Place) =>
		hovered.view === view ? undefined : hovered;
	/** The track in whose row the keyboard is. */
	const [inRow, setRow] = useState<string>();
	const row = tracks.find(({ name }) => name === inRow);
	/** Where "Go to" led. */
	const [went, setWent] = useState<Picked>();
	const [why, setWhy] = useState<string>();
	/** The name of a track, and null for no colour. The first one until the person has chosen. */
	const [colouring, setColouring] = useState<string | null>();
	/** Without a track: by the elements, where a model shows atoms. With no track to choose from there is nothing else to colour by. */
	const [isByElement, setByElement] = useState(tracks.length === 0);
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
	const goField = useRef<HTMLInputElement>(null);
	/** Where the field is there already, whoever asks for it goes back to it. */
	const asksWhere = () => {
		if (!isGoing) return setGoing("view");
		goField.current?.focus();
		goField.current?.select();
	};
	const goButton = useRef<HTMLButtonElement>(null);
	/** What was asked for the last time: from "Stem 20" it is not far to "Stem 21". */
	const [asked, setAsked] = useState("");
	const root = useRef<HTMLElement>(null);
	const place = useRef<HTMLDivElement>(null);
	const [hasRoom, setHasRoom] = useState(true);
	/** How high the tracks and the views are together. */
	const [high, setHigh] = useState(LOW);
	const isLow = high < LOW;
	/** What is shown where there is no height for more; whether the tracks are where there is, and how high the person has made them. */
	const [alone, setAlone] = useState<Place>();
	const [hasTracks, setHasTracks] = useState(true);
	const [tracksHigh, setTracksHigh] = useState<number>();
	const keptTracks = useRef<Kept>({});
	useLayoutEffect(() => {
		const at = place.current;
		if (!at) return;
		const measure = () => {
			const hasBoth = at.clientWidth >= 2 * ROOM + GAP;
			setHasRoom(hasBoth);
			setHigh(at.clientHeight);
			if (!at.contains(document.activeElement)) return;
			// The view that stays is the one that the person is in.
			const place = document.activeElement
				?.closest("[data-view]")
				?.getAttribute("data-view") as Place | undefined;
			if (at.clientHeight < LOW && place) setAlone(place);
			const view = VIEWS.find((one) => one === place);
			if (view && !hasBoth)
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
	const drawn: readonly ViewName[] = VIEWS.filter((one) =>
		one === "2D" ? pairs : linked,
	);
	const views = VIEWS.filter((one) => drawn.includes(one) || instead[one]);
	// Where there is room for one, another one that comes later does not push it away.
	const [had, setHad] = useState(views);
	if (had.join() !== views.join()) {
		setHad(views);
		const first = wanted.find((one) => had.includes(one));
		if (!hasRoom && first && first !== wanted[0])
			setWanted([first, ...wanted.filter((one) => one !== first)]);
	}
	const isWanted = wanted.filter((one) => views.includes(one));
	const only =
		isLow && views.length > 0
			? (views.find((one) => one === alone) ??
				(alone ? "Tracks" : (isWanted[0] ?? views[0])))
			: undefined;
	const open: readonly ViewName[] = only
		? views.filter((one) => one === only)
		: // Who has closed them all sees the tracks alone.
			(isWanted.length > 0 || wanted.length === 0 ? isWanted : views).slice(
				0,
				hasRoom ? undefined : 1,
			);
	const withTracks = only ? only === "Tracks" : hasTracks || open.length === 0;
	const natural = naturalHeight(tracks.length, paired !== undefined);
	const opened = openedHeight(tracks.length, paired !== undefined);
	const mostHigh = high - GAP - UNDER;
	const atFirst = Math.min(natural, high * 0.45);
	const tracksAre = Math.min(Math.max(tracksHigh ?? atFirst, TRACKS), mostHigh);
	/** They can have more room, or have all that there is, and at first had less. */
	const canGrow = open.length > 0 && tracksAre < Math.min(opened, mostHigh);
	const isOpened =
		open.length > 0 &&
		!canGrow &&
		tracksHigh !== undefined &&
		// Where all of them were there at first there is nothing to give back.
		rowsOf(atFirst, tracks.length, paired !== undefined).many < tracks.length;
	/** The atoms of the model have the colours of their elements. */
	const withElements =
		!track && isByElement && linked !== undefined && open.includes("3D");
	/** Where the keyboard was the last time, for what leads back to it. */
	const lastView = useRef<Place>("2D");
	/** By one of these keys; with a press of the pointer by none. */
	const goesToDrawing = (by: readonly string[] = ["Enter", " "]) => {
		const all = root.current ? drawingsIn(root.current) : [];
		const isLast = (one: HTMLElement) =>
			one.closest("[data-view]")?.getAttribute("data-view") ===
			lastView.current;
		const isTracks = (one: HTMLElement) =>
			one.closest("[data-view=Tracks]") !== null;
		// Where that has been closed they go on in the other one of its kind, and in the tracks when there is none.
		const at = all.find(isLast) ?? all.find((one) => !isTracks(one)) ?? all[0];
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
	/** A colour was chosen: with the pointer the person goes on in the view, whose keys are of use then. */
	const menu = useChosen(() => {
		goesToDrawing([]);
		// Until a key is pressed they are at no base.
		setByKey(false);
	});
	/** The last thing that was used here is the keyboard, wherever in the view, also in its menus. */
	const isKeyed = useRef(false);
	const chooses = () => {
		if (!isKeyed.current) menu.chooses();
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
	/** What is selected and is not the record: a small molecule, an ion, or something of a protein. */
	const [site, setSite] = useState<Site>();
	/** Where the one or two bases are that were selected in the model, one after the other. */
	const [spots, setSpots] = useState(NO_SPOTS);
	/** The person has just come to that, and has not gone on from the base where they were before. */
	const [isOnSite, setOnSite] = useState(false);
	/** What the hand does now adds to what is selected, and takes the place of nothing. */
	const adds = useRef(false);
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
		setSite(undefined);
		setSpots(NO_SPOTS);
		setAside(undefined);
		// What was told was so of the last one.
		setWhy(undefined);
		setHovered({});
		const inNone = (all: readonly Step[]) =>
			all.map((one) => ({
				...one,
				chain: undefined,
				site: undefined,
				spots: undefined,
				hidden: undefined,
			}));
		setLost(inNone(lost));
		setSteps({ back: inNone(steps.back), on: inNone(steps.on) });
	}
	// Other pairs of the same record make another drawing: what is selected stays, and what was told, pointed at or dragged over was so of the
	// last one, whose parts may be none of this one.
	const [told2D, setTold2D] = useState({ paired, noPairs });
	if (told2D.paired !== paired || told2D.noPairs !== noPairs) {
		setTold2D({ paired, noPairs });
		setWhy(undefined);
		setHovered({});
		setDragged(undefined);
	}
	/** How the model was looked at when its view was closed. */
	const looked = useRef<Look & { of: number }>(undefined);
	/** What came with a change and is said with it. */
	const news = useRef<string[]>([]);
	/** And what has to be known before that: "Chain A is shown again". */
	const begins = useRef<string[]>([]);
	/** The keyboard was in the model when its view went. */
	const wasIn = useRef(false);
	const goesOnThere = useEffectEvent(() => {
		if (!wasIn.current) return;
		// Where no model follows on this one they have gone on elsewhere, and stay there when one comes.
		wasIn.current = false;
		// Whoever put something in its place leads them on.
		if (linked || !instead["3D"]) goesToDrawing([]);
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
	/** As it is now, to come back to. */
	const stepNow = (): Step => ({
		...picked,
		chain: meant,
		site,
		spots,
		hidden,
	});
	/** That the same bases are meant in another copy than before is a step too. */
	const goesOnIn = (now: On, isLed = false) => {
		const { meant } = isAt.current;
		isAt.current = now;
		setOn(now);
		// The same bases are meant in this copy from now on.
		if (now.meant !== undefined && now.meant !== meant)
			setSpots((all) =>
				all.every(({ chain }) => chain === meant)
					? all.map(({ position }) => ({
							chain: now.meant as string,
							position,
						}))
					: all,
			);
		if (!isSome || isLed || now.meant === meant) return;
		const was = { ...stepNow(), chain: meant, clicked: presses.current };
		setSteps(({ back }) => ({ back: withStep(back, was), on: [] }));
	};
	/** To this copy. */
	const goesIn = (now: string | undefined, how?: Going) => {
		const { meant } = isAt.current;
		if (how === "cursor") return goesOnIn({ chain: now, meant });
		// The bases beside a ligand are those of the copy that it is in, wherever the person looks.
		if (how === "led" && site) return goesOnIn({ chain: now, meant }, true);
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
	const pick = (now: Picked, by?: "key" | "pointer" | "double" | "name") => {
		setWhy(undefined);
		// Who clicks something has gone there: the bar tells what is selected then.
		if (by === "pointer" || by === "double") setGoing(false);
		setPicked(now);
		setAside(undefined);
		setOnSite(false);
		isStep.current = false;
		if (now.ranges === picked.ranges)
			// Only the cursor has moved: a run after that is a new one.
			return setSteps((all) => (all.isRun ? { ...all, isRun: false } : all));
		// Of what was selected in a copy one is taken out: the others are meant there as before.
		const left = spots.filter(({ position }) => has(now.ranges, position));
		const isLess =
			adds.current &&
			by !== "name" &&
			left.length < spots.length &&
			file?.areThose(picked.ranges, spots) &&
			isSame(joined([...now.ranges, ...picked.ranges]), picked.ranges);
		setSpots(isLess && left.length > 0 ? left : NO_SPOTS);
		const was = stepNow();
		const stays =
			by === undefined || (adds.current && by !== "name") ? site : undefined;
		setSite(stays);
		setLost((all) => lostNow(all, was, now));
		// A run that a held key makes longer and longer is one step.
		const isRun =
			by === "key" &&
			now.anchor !== undefined &&
			now.anchor === (picked.anchor ?? picked.cursor[0]) &&
			now.beside === picked.beside;
		const isAsNow = isSame(now.ranges, picked.ranges) && stays === site;
		if (isAsNow && by !== "double") return;
		const clicked = by === "key" ? undefined : presses.current;
		setSteps(({ back, isRun: wasRun }) => {
			const next = (all: readonly Step[]) => ({ back: all, on: [], isRun });
			if (isRun && wasRun) return next(back);
			if (by === "double") {
				// Its first click has taken a base, or added one that the second took out again: back is to what was there before that.
				const at = back.findIndex((one) => one.clicked === clicked);
				if (at >= 0) {
					const { ranges, chain, site } = back[at];
					const isAsWas =
						isSame(ranges, now.ranges) &&
						chain === isAt.current.meant &&
						site === stays;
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
	/** In the model it is known in which copy a base was selected, and from there to one in another copy it is measured. */
	const picksIn = (now: Picked, by?: "key" | "pointer" | "double") => {
		const { chain } = isAt.current;
		const [position, to] = now.cursor;
		pick(now, by);
		if (chain === undefined || position !== to || by === "double") return;
		if (now.ranges === picked.ranges && by === "key") return;
		const one = { chain, position };
		const [first, ...more] = spots;
		const isSecond =
			adds.current &&
			first !== undefined &&
			more.length === 0 &&
			countOf(now.ranges) <= 2 &&
			[first, one].every(({ position }) => has(now.ranges, position));
		if (isSecond) setSpots([first, one]);
		else if (countOf(now.ranges) === 1 && has(now.ranges, position))
			setSpots([one]);
	};
	/** Of two bases in two copies one is taken out: the other is what is selected, where it is. */
	const staysOn = (one: BaseIn) => {
		pick(pickedAlone([one.position, one.position]), "pointer");
		goesOnIn({ chain: one.chain, meant: one.chain }, true);
		setSpots([one]);
	};
	const goesInto = ({ chain, site, spots, ranges }: Step, without = hidden) => {
		setSite(site);
		setSpots(spots ?? NO_SPOTS);
		setOnSite(site !== undefined && ranges.length === 0);
		const id = seenOf(chain, without);
		setOn({ chain: id, meant: id });
	};
	/** "Chain P is shown again": what of the file comes or goes with a step. */
	const partsText = (now: ReadonlySet<string>) =>
		(file?.parts ?? [])
			.filter(({ key }) => hidden.has(key) !== now.has(key))
			.map(
				({ key, text }) =>
					`${text} is ${now.has(key) ? "hidden" : "shown"} again`,
			)
			.join(", ");
	/** One step back, or on again after it. */
	const steppedTo = (to: Step | undefined, now: Steps) => {
		if (!to) return;
		setWhy(undefined);
		isStep.current = true;
		// As a new one: it was not asked for by name again, and is only brought into sight. With nothing selected the person stays here.
		setPicked(to.ranges.length > 0 ? bareOf(to) : cleared(picked));
		const without = to.hidden ?? hidden;
		const comes = partsText(without);
		if (comes) {
			setHidden(without);
			setWhy(comes);
			news.current.push(comes);
		}
		goesInto(to, without);
		setLost((all) => lostNow(all, stepNow(), to));
		setSteps({ ...now, isRun: false });
	};
	const goesBack = () => {
		const { back, on } = steps;
		if (back.length === 0)
			return says("There is no earlier selection to bring back");
		steppedTo(back.at(-1), {
			back: back.slice(0, -1),
			on: [...on, stepNow()],
		});
	};
	const goesOn = () => {
		const { back, on } = steps;
		if (on.length === 0) return says("There is no later selection");
		steppedTo(on.at(-1), {
			back: [...back, stepNow()],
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
		const was = stepNow();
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
	/** What the model has turned to already, or need not: it was closed then, and is not opened for it. */
	const answered = useRef<Sought>(undefined);
	const isModelOpen = open.includes("3D");
	/** What was selected when it was asked for. */
	const soughtWith = useRef({ sought, ranges: picked.ranges });
	useEffect(() => {
		if (soughtWith.current.sought !== sought)
			soughtWith.current = { sought, ranges: picked.ranges };
		// Nor to what the person has left while it was still being read.
		const isLeft = !linked && soughtWith.current.ranges !== picked.ranges;
		if (!isModelOpen || isLeft) answered.current = sought;
	}, [isModelOpen, sought, linked, picked.ranges]);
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
		setWhy(undefined);
		brings();
		const [at] = picked.cursor;
		const isBase = picked.ranges.length === 0;
		if (isBase && site) {
			setSought({ ranges: [], site });
			return speaks(`${site.place}${IN_VIEW}`);
		}
		setSought({
			ranges: isBase ? [picked.cursor] : picked.ranges,
			isAgain: true,
			isNext: true,
		});
		speaks(
			`${isBase ? `${sequence[at - 1]}${at}` : "What is selected"}${IN_VIEW}`,
		);
	};
	/** Nothing is selected any more. */
	const clears = () => {
		const none = cleared(picked);
		pick(none);
		if (!site) return;
		setSteps(({ back }) => ({ back: withStep(back, stepNow()), on: [] }));
		setSite(undefined);
		if (isSome) return;
		drops();
		last.current = { ...last.current, picked: none, site: undefined };
		speaks(`${site.place} is not selected any more`);
	};
	/** What is told of it, as the file has it: also where it touches a copy that is hidden, which is said. */
	const siteTextIn = useCallback(
		(one: Site, without: ReadonlySet<string>) => {
			if (!file) return "";
			const gone = goneIn(without);
			const isGone = (some: Site) =>
				file.whereIs(some).every((residue) => gone.has(residue));
			if (isGone(one)) return `${one.place} · hidden`;
			// Of two that are looked at together one is hidden: nothing is measured then.
			const lost = one.parts?.filter(isGone) ?? [];
			if (lost.length > 0)
				return `${one.place} · ${listed(lost.map(({ text }) => text))} ${lost.length > 1 ? "are" : "is"} hidden`;
			const hiddenIn = file
				.copiesBeside(one)
				.filter((id) =>
					file.parts.some(({ key, copy }) => copy === id && without.has(key)),
				);
			const isAre = hiddenIn.length > 1 ? "are" : "is";
			return [
				file.siteText(one),
				hiddenIn.length > 0 && `${chainsText(hiddenIn)} ${isAre} hidden`,
			]
				.filter(Boolean)
				.join(" · ");
		},
		[file, goneIn],
	);
	/**
	 * Something that is not the record is selected, alone or beside what is: bases, or another ligand to measure from one to the other. With
	 * a second press beside them it is no more.
	 */
	const picksSite = (
		now: Site,
		isBeside: boolean,
		{ first = "", without = hidden } = {},
	) => {
		if (!file) return;
		const all = site ? (site.parts ?? [site]) : [];
		const rest = all.filter((one) => !isSameSite(one, now));
		const isOut = isBeside && rest.length < all.length;
		const next = isOut
			? rest.length > 0
				? file.siteOfAll(rest)
				: undefined
			: isBeside && site
				? file.siteOfAll([...all, now])
				: site && all.length === 1 && rest.length === 0
					? site
					: now;
		// The keys go on from the base that is nearest to it: any other is only where they were before.
		const at = isBeside ? undefined : file.besideIt(now).nearest;
		const cursor = at === undefined ? picked.cursor : ([at, at] as const);
		if (!isBeside && (isSome || at !== undefined)) {
			const none = { ...cleared(picked), cursor };
			if (isSome) pick(none);
			else setPicked(none);
			// That the bases are not selected any more goes without saying, and where the keys go on is seen with the first of them.
			drops();
			last.current = { ...last.current, picked: none, before, sought };
		}
		if (next !== site || (!isBeside && isSome))
			setSteps(({ back }) => ({
				back: withStep(back, { ...stepNow(), clicked: presses.current }),
				on: [],
			}));
		setSite(next);
		setOnSite(next !== undefined);
		if (isOut || !next) says(`${now.place} is not selected any more`);
		else {
			const text = `${first}${siteTextIn(next, without)}`;
			// A base that is selected beside it is measured to, which stands at the foot of the pane.
			const far =
				isBeside && isSome && !next.parts
					? // As the pane shows it, where a copy may be hidden.
						(seenFile?.measureNotes(
							picked.ranges,
							seenFile.mainOf(picked.ranges, meant),
							next,
							spots,
						) ?? [])
					: [];
			setWhy(text);
			speaksNow([text, ...far.map(({ text }) => text)].join(". "));
		}
		last.current = { ...last.current, site: next };
	};
	/** Beside a ligand the bases are those of the copy that it touches: whoever meant another one before means this one now. */
	const goesBeside = (own: string | undefined) => {
		const { meant } = isAt.current;
		goesOnIn({ chain: own, meant: meant && own }, true);
	};
	/** To what was asked for by name: every view goes there, and it is selected. */
	const leadsTo = ({
		ranges,
		cursor,
		chain: asked,
		site: other,
		spots: ends,
	}: Target) => {
		// What the pointer rests on is not what was asked for.
		setHovered({});
		// The bar tells what is selected now, and no longer asks where to go.
		setGoing(false);
		// Only the model has what is asked for: in its view it is seen.
		if ((other || ends) && linked && !open.includes("3D")) {
			setWanted((now) => ["3D", ...now.filter((one) => one !== "3D")]);
			setAlone("3D");
			lastView.current = "3D";
		}
		const isWithBases = other !== undefined && ranges.length > 0;
		// A base that is asked for with a ligand is that of the copy that this touches.
		const own =
			asked ?? (isWithBases ? file?.besideIt(other).chain : undefined);
		// What was hidden and is asked for now is shown again, each part of it.
		const all = new Set(other && file ? file.whereIs(other) : []);
		const chains = [own, ...(ends ?? []).map(({ chain }) => chain)];
		const back = (file?.parts ?? []).filter(
			({ key, copy, residues }) =>
				hidden.has(key) &&
				((copy !== undefined && chains.includes(copy)) ||
					residues.some((residue) => all.has(residue))),
		);
		const without =
			back.length > 0
				? new Set(
						[...hidden].filter((key) => back.every((one) => one.key !== key)),
					)
				: hidden;
		const isBack =
			back.length > 0 &&
			`${listed(back.map(({ text }, i) => (i > 0 ? text.replace(/^Chain /, "chain ") : text)))} ${back.length > 1 ? "are" : "is"} shown again`;
		if (isBack) setHidden(without);
		if (other && !isWithBases) {
			setSought({ ranges, site: other });
			return picksSite(other, false, {
				first: isBack ? `${isBack} · ` : "",
				without,
			});
		}
		const now = taken(picked, ranges, cursor);
		// To measure the same bases from something else, or in two copies, is a step as well.
		const was = stepNow();
		const isAsWas =
			ends?.length === spots.length &&
			ends.every(
				({ chain, position }, i) =>
					chain === spots[i].chain && position === spots[i].position,
			);
		const isStepOwn =
			isSame(ranges, picked.ranges) &&
			site === undefined &&
			(other !== undefined || (ends !== undefined && !isAsWas));
		/** It is what is selected already: whoever asks for it again wants to see it, and has nothing to undo. */
		const isAsIs =
			other !== undefined &&
			site !== undefined &&
			isSameSite(site, other) &&
			isSame(ranges, picked.ranges) &&
			(meant === own || (meant === undefined && !asked));
		setWent(now);
		if (other) {
			// "BNZ, 24": it is measured from the one to the other.
			if (asked) goesIn(own);
			else goesBeside(own);
			pick(now, "name");
			// Once this copy is hidden no other one is measured to in its place.
			if (own !== undefined && countOf(ranges) === 1)
				setSpots([{ chain: own, position: cursor[0] }]);
			setSite(other);
			if (isAsIs && !isBack) setSteps(steps);
			else if (isStepOwn)
				setSteps(({ back }) => ({ back: withStep(back, was), on: [] }));
			if (isBack) {
				begins.current.push(isBack);
				setWhy(`${isBack} · ${siteTextIn(other, without)}`);
			}
			return setSought({ ranges, chain: own, site: other, isAgain: true });
		}
		// Whoever is on one copy stays on it, if it has this base.
		// Beside a ligand it is the copy that this touches, and not the one where the person was before.
		const isBy = site && seenFile?.besideIt(site).chain;
		const there = seenFile?.copies.find(({ id }) => id === (isBy ?? chain));
		const leads = asked ?? (there?.at.has(cursor[0]) ? there.id : undefined);
		if (isBy && !asked) goesBeside(leads);
		else goesIn(leads, asked ? undefined : "led");
		pick(now, "name");
		// One base of one copy is where the next one, in whatever copy, is measured from.
		const alone: readonly BaseIn[] | undefined =
			asked !== undefined && countOf(ranges) === 1
				? [{ chain: asked, position: cursor[0] }]
				: undefined;
		if (ends ?? alone) setSpots(ends ?? alone ?? NO_SPOTS);
		if (isStepOwn)
			setSteps(({ back }) => ({ back: withStep(back, was), on: [] }));
		setSought({ ranges, chain: leads });
		if (!isBack) return;
		begins.current.push(isBack);
		const place = leads && file?.placeIn(leads, cursor);
		setWhy(
			`${isBack} · ${cursorText({ ...structured, place: place || undefined }, cursor, told)}`,
		);
	};
	/** From what tells of some bases to them. */
	const leadsFrom = (
		{ ranges, chain, site }: NonNullable<Note["those"]>,
		byKey: boolean,
	) => {
		const [[first]] = ranges;
		leadsTo({ cursor: [first, first], ranges, chain, site });
		goesToDrawing(byKey ? undefined : []);
	};
	const shown = dragged ?? picked;
	const summary =
		shown.ranges.length > 0
			? selectionText(structured, shown.ranges)
			: undefined;
	/** With what is not the record. */
	const selected = [site?.place, summary].filter(Boolean).join(" and ");
	/** The bases that touch it: one press away. */
	const beside = useMemo(
		() => (site && seenFile ? seenFile.besideIt(site) : undefined),
		[site, seenFile],
	);
	const touched = useMemo(
		() => (site && beside ? positionsIn(beside.ranges) : []),
		[site, beside],
	);
	/** What touches the bases that are selected, also what is hidden: of one base alone the readout tells what is shown. */
	const besideNotes = useCallback(
		(ranges: readonly Range[]): readonly Note[] => {
			if (!file || site || ranges.length === 0) return [];
			const isOne = countOf(ranges) === 1;
			const isAcross = file.isAcross(ranges, spots);
			// Of bases that are meant in one copy it is told what touches them there, also while that or the others are hidden.
			const main =
				seenFile?.isOutOfSight(ranges, spots) && !isAcross
					? spots[0].chain
					: file.mainOf(ranges, meant);
			const all = file
				.besideThem(ranges, main, spots)
				.flatMap(({ site: one, text, copy }) => {
					const isGone = file.whereIs(one).some((residue) => gone.has(residue));
					// It is in a copy that nobody sees now.
					const isIn = seenFile?.copies.some(({ id }) => id === copy);
					if (isOne && !isGone && isIn) return [];
					const hiddenIs = isGone
						? " · hidden"
						: isIn
							? ""
							: ` · ${chainText(copy)} is hidden`;
					return [{ site: one, text: `${text}${hiddenIs}` }];
				});
			const some = all.slice(0, all.length > 3 ? 2 : 3);
			const rest = all.length - some.length;
			// Of one base the line below tells in which copy something touches it.
			const free =
				isOne || isAcross || file.copies.length !== seenFile?.copies.length
					? undefined
					: file.freeOf(ranges, main);
			return [
				...some,
				...(rest > 0 ? [{ text: `${rest} more within ${TOUCHING} Å` }] : []),
				...(free ? [{ text: free, isDrawn: true }] : []),
			];
		},
		[file, seenFile, gone, site, spots, meant],
	);
	/** What the copies lack and which pairs they make: nobody asks for that of two bases that are each in a copy of its own. */
	const notesOn = useCallback(
		(ranges: readonly Range[]): readonly Note[] =>
			seenFile && !seenFile.isAcross(ranges, spots)
				? seenFile.notesOn(ranges)
				: [],
		[seenFile, spots],
	);
	const mean = meanText(shown.ranges, told[0]);
	/** The track that the person is in comes first. */
	const toldIn = (one: Track | undefined) =>
		one ? [one, ...told.filter((other) => other !== one)] : told;
	/** Selected are bases of the record, and so they are in each of its copies: that has to be known. */
	const copiesIn = useCallback(
		(ranges: readonly Range[]) =>
			(site &&
				ranges.length > 0 &&
				// Of a base in a copy that is hidden nothing is measured.
				!seenFile?.isOutOfSight(ranges, spots) &&
				seenFile?.measuredIn(
					ranges,
					seenFile.mainOf(ranges, meant),
					site,
					spots,
				)) ||
			(seenFile?.whereAre(ranges, meant, spots) ?? ""),
		[seenFile, meant, site, spots],
	);
	const copiesText = copiesIn(shown.ranges);
	const isThere = isByKey || isSome || site !== undefined;
	const here = useMemo((): Structured => {
		const place =
			chain === undefined ? undefined : file?.placeIn(chain, picked.cursor);
		return place === undefined ? structured : { ...structured, place };
	}, [structured, file, chain, picked.cursor]);
	const cursorIs = cursorText(here, picked.cursor, toldIn(row));
	/** On a ligand the person is at no base, until a key leads on from the one where they were. */
	const withCursor =
		(isByKey && !(isOnSite && site && !isSome)) || isGoing !== false;
	/** What is selected alone and is not the record is what the person looks at. */
	const siteIs = useMemo(
		() => (site && !isSome ? siteTextIn(site, hidden) : undefined),
		[site, hidden, isSome, siteTextIn],
	);
	const where =
		aside ?? (isOnSite || !isByKey ? siteIs : undefined) ?? cursorIs;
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
				? baseText(structured, hovered.position, toldIn(hovered.track))
				: hovered.part
					? // Of what is selected the same stands at the right already.
						isSame(hovered.part.ranges, shown.ranges)
						? ""
						: partText(hovered.part)
					: hovered.place
						? hovered.place
						: // What is selected the bar names. With the keyboard it is told where in it the person is.
							!isThere
							? ""
							: picked.cursor[0] !== picked.cursor[1] && !aside && !siteIs
								? // Of a run it is only told how the file counts it.
									(here.place ?? "")
								: isByKey || aside || countOf(picked.ranges) < 2
									? where
									: "");

	/** Where the line is cut the values stay: they are what is read there. */
	const values = toldIn(hovered.position ? hovered.track : row).flatMap(
		({ name }): Range[] => {
			// The last one: a track can have the name of a stem.
			const from = readout.lastIndexOf(` · ${name} `);
			const to = readout.indexOf(" · ", from + name.length + 4);
			return from > 0 ? [[from, to < 0 ? readout.length : to]] : [];
		},
	);
	const valuesAt = Math.min(...values.map(([from]) => from), readout.length);
	/** What the file calls the base comes after them. */
	const valuesEnd = Math.max(...values.map(([, to]) => to), valuesAt);
	/** They stand beside the rows too, where one looks for them: here they are for who cannot see those. */
	const isBesideRows =
		withTracks &&
		(open.length > 0 ? tracksAre : high) >=
			firstHeight(tracks.length, paired !== undefined) &&
		tracks.every((one) =>
			isShort(valueAt(one, hovered.position ?? picked.cursor[0])),
		);
	/** The line tells of the one thing that is selected already, and more than its name. */
	const isToldThere = site
		? // "MG 20" is another one than "MG 2".
			readout === selected || readout.startsWith(`${selected} `)
		: why === undefined &&
			countOf(shown.ranges) === 1 &&
			(hovered.position
				? has(shown.ranges, hovered.position)
				: !hovered.part &&
					!hovered.place &&
					readout !== "" &&
					isSame(shown.ranges, [picked.cursor]) &&
					aside === undefined);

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
		site,
		spots,
		copies: "",
		at: -Infinity,
	});
	useEffect(() => {
		const was = last.current;
		if (was.picked === picked) return;
		const tells = () => {
			const copies = copiesIn(picked.ranges);
			const isMeasuredNow = was.site !== site || was.spots !== spots;
			last.current = {
				picked,
				before,
				sought,
				site,
				spots,
				copies,
				at: performance.now(),
			};
			const isBack = isStep.current && site;
			const text = isBack
				? `${selected}, selected again`
				: isStep.current
					? stepText(here, was.picked, picked)
					: changeText(here, was.picked, picked, told);
			const main = seenFile?.mainOf(picked.ranges, meant);
			speaks(
				[
					...begins.current.splice(0),
					text,
					...(isSame(was.picked.ranges, picked.ranges)
						? [
								// A step back or on to the same bases is one to another copy.
								isStep.current && begun(copies),
								// The same base is measured to something else now, or to itself in another copy.
								...(
									(isMeasuredNow &&
										seenFile?.measureNotes(picked.ranges, main, site, spots)) ||
									[]
								).map(({ text }) => text),
							]
						: [
								meanText(picked.ranges, told[0]),
								// That all is as it should be is only written.
								...(
									seenFile?.measureNotes(picked.ranges, main, site, spots) ?? []
								).map(({ text }) => text),
								...besideNotes(picked.ranges).map(({ text }) => text),
								...notesOn(picked.ranges)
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
		site,
		spots,
		selected,
		besideNotes,
		notesOn,
		copiesIn,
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
		// What came with that is so all the same.
		speaks([...begins.current.splice(0), text].join(". "));
	};
	const says = (text: string) => {
		setWhy(text);
		speaksNow(text);
	};
	const opens = (one: Place) => {
		const isOpen = one === "Tracks" ? withTracks : open.includes(one);
		if (isOpen && open.length + (withTracks ? 1 : 0) === 1)
			// The button stays as it is, which only who sees it can tell from one that does not work.
			return speaksNow("One view stays open");
		setAlone(one);
		if (one === "Tracks") return setHasTracks(only !== undefined || !isOpen);
		const others = wanted.filter((other) => other !== one);
		if (!isOpen) return setWanted([one, ...others]);
		// Where it was the last one the tracks have its room then.
		setWanted(open.length > 1 ? others : []);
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
	const partners = positionsIn(picked.ranges).flatMap(
		(position) => structured.elements?.at(position).partner ?? [],
	);
	/** Of bases that are all unpaired the entry says so once it is chosen. */
	const hasPartners =
		partners.length > 0 && partners.every((one) => has(picked.ranges, one));
	const isPartIn =
		part && isSame(joined([...picked.ranges, ...part.ranges]), picked.ranges);
	// What is selected already is not offered.
	const ofPairs: MenuEntry[] = [
		!isPart && {
			id: "part",
			label: `Select ${part?.name ?? "the stem or loop"}`,
			shortcut: "S",
			onSelect: () => does("s"),
		},
		!isPart && {
			id: "add-part",
			label: `${isPartIn ? "Take out" : "Add"} ${part?.name ?? "the stem or loop"}`,
			shortcut: "Shift+S",
			onSelect: () => does("s", true),
		},
		!hasPartners && {
			id: "partners",
			label: "Add the partners",
			shortcut: "P",
			onSelect: () => does("p"),
		},
	].filter((one) => one !== false);
	const actions: MenuEntry[] = [
		...(pairs ? ofPairs : []),
		{
			id: "return",
			label: "Go to selection",
			shortcut: "T",
			onSelect: returns,
		},
	];
	/** What is measured in the model, as it is shown. */
	const main = seenFile?.mainOf(picked.ranges, meant);
	const isMeasured = useMemo(
		() =>
			(seenFile?.measuresOf(picked.ranges, main, site, spots) ?? []).length > 0,
		[seenFile, picked.ranges, main, site, spots],
	);
	const copiesDistances = () => {
		const text = seenFile?.distancesOf(picked.ranges, main, site, spots);
		return text ? copies(text, "Distances") : Promise.resolve();
	};
	const distances: MenuEntry[] = isMeasured
		? [
				{
					id: "distances",
					label: "Distances",
					shortcut: site ? "Mod+C" : undefined,
					onSelect: copiesDistances,
				},
			]
		: [];
	const ofBases: MenuEntry[] = [
		{
			id: "sequence",
			label: "Sequence",
			shortcut: site ? undefined : "Mod+C",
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
			label: "Table",
			onSelect: copiesTable,
		},
		...(pairs
			? [
					{
						id: "dot-bracket",
						label: "Dot-bracket",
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
				]
			: []),
	];
	const copying = [
		...(site ? distances : []),
		...(summary ? ofBases : []),
		...(site ? [] : distances),
	];
	/** What stands where a view has nothing to draw. */
	const hasSticks = withElements && modelForm === "sticks";
	const hasDoubt = (one: ViewName) =>
		toCheck.includes(one) ||
		(one === "3D" &&
			(isIn.unlinked.length > 0 || isIn.facts.some(({ isDoubt }) => isDoubt)));
	const titles = (one: ViewName) =>
		title?.(one, { ...isIn, onLead: leadsFrom });
	const standsIn = (one: ViewName) =>
		open.includes(one) &&
		!drawn.includes(one) && (
			<section
				data-view={one}
				aria-label={VIEW_NAMES[one]}
				// Who was on something in it stays here while that is gone.
				tabIndex={-1}
				className="flex min-h-0 min-w-0 flex-col rounded-2xl bg-ink [--ground:var(--ink)]"
			>
				<div className="flex min-h-11 items-center px-2">{titles(one)}</div>
				{instead[one]}
			</section>
		);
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
				isKeyed.current = true;
				adds.current = event.shiftKey || ADDS.includes(event.key);
				// The hand is still on the mouse.
				const { nativeEvent } = event;
				if (["Mod+C", "Mod+A"].some((key) => matchesShortcut(nativeEvent, key)))
					return;
				if (!(event.target as Element).matches(VIEW)) return;
				setByKey(true);
				// What the pointer rests on is not what the keys lead to.
				setHovered({});
				if (!isGoing || event.key !== "Escape") return;
				// It closes what opened last, and not the selection behind it.
				event.preventDefault();
				event.stopPropagation();
				setGoing(false);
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
					asksWhere();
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
				if (event.key === "Escape" && (isSome || site)) {
					event.preventDefault();
					clears();
					// The button that the person was on goes with the selection.
					if (at.closest("[data-slot=selection-bar]")) goesToDrawing([]);
				}
				if (
					matchesShortcut(event.nativeEvent, "Mod+C") &&
					window.getSelection()?.isCollapsed !== false
				) {
					event.preventDefault();
					// Of a ligand it is always how near it is, whatever bases are selected with it.
					if (site && isMeasured) void copiesDistances();
					else if (!isSome)
						says(
							site
								? `Nothing was copied: ${
										!seenFile?.whereIs(site).length
											? `${site.place} is hidden`
											: seenFile.isWaters(site)
												? "water is measured one by one"
												: `${site.place} is near to nothing that is shown`
									}`
								: "Nothing was copied: nothing is selected",
						);
					// From the table it is a table that is taken along.
					else if (at.closest("[data-slot=model-table]")) void copiesTable();
					else void copiesSequence();
				}
			}}
			onPointerDownCapture={(event) => {
				const isMod =
					detectPlatform() === "mac" ? event.metaKey : event.ctrlKey;
				const isBox = (event.target as Element).closest("[data-box]") !== null;
				adds.current = event.shiftKey || isMod || isBox;
				isKeyed.current = false;
				setByKey(false);
			}}
			onFocusCapture={(event) => {
				const at = event.target as Element;
				const view = at.closest("[data-view]")?.getAttribute("data-view");
				// What the line said was of the other view.
				if (at.matches(VIEW) && view !== lastView.current) setWhy(undefined);
				if (view) lastView.current = view as Place;
				if (at.matches(VIEW) && at.matches(":focus-visible")) setByKey(true);
			}}
			onBlurCapture={({ currentTarget, relatedTarget }) => {
				// At a button of the view the person still wants to see where they are.
				if (!currentTarget.contains(relatedTarget)) setByKey(false);
			}}
		>
			{/* Where the name would have next to no room the buttons go below it, all of them. */}
			<div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
				<h2 className="min-w-0 flex-[1_1_7rem] truncate text-base font-semibold">
					{name}{" "}
					<span className="pl-1 font-normal text-quiet">
						{sequence.length} nt
					</span>
				</h2>
				<div className="ml-auto flex min-w-0 max-w-full items-center gap-3">
					{tracks.length > 0 && (
						<DropdownMenu
							label="Colour by"
							align="end"
							onCloseAutoFocus={menu.onCloseAutoFocus}
							entries={[
								...tracks.map(
									(one): MenuEntry => ({
										type: "radio",
										id: one.name,
										label: one.name,
										checked: one === track,
										onSelect: () => {
											chooses();
											setColouring(one.name);
											leavesElements();
										},
									}),
								),
								...(linked
									? [
											{
												type: "radio" as const,
												id: "element",
												label: "Atoms",
												checked: withElements,
												unavailable: open.includes("3D")
													? seenFile?.noSticks
													: "Only the 3D model shows atoms",
												onSelect: () => {
													chooses();
													setColouring(null);
													setByElement(true);
													if (modelForm === "sticks") return;
													wasForm.current = modelForm;
													setModelForm("sticks");
												},
											},
										]
									: []),
								{
									type: "radio",
									id: "none",
									label: "No colour",
									checked: !track && !withElements,
									onSelect: () => {
										chooses();
										setColouring(null);
										setByElement(false);
										leavesElements();
									},
								},
							]}
						>
							<button
								type="button"
								// Where the name of the track is cut.
								title={track?.name}
								className={cn(growingButton({ size: "md" }), "min-w-0 shrink")}
							>
								<span className="sr-only">Colour by</span>
								{track ? (
									<Scale track={track} length={sequence.length} />
								) : hasSticks ? (
									<span
										data-slot="legend"
										aria-hidden
										className="flex items-center gap-2.5 font-normal"
									>
										<Elements tints={seenFile?.tints ?? []} />
									</span>
								) : (
									<Palette aria-hidden className="text-quiet" />
								)}
								<span className="truncate">
									{track?.name ?? (withElements ? "Atoms" : "No colour")}
								</span>
								<ChevronDown aria-hidden className="size-3.5 text-quiet" />
							</button>
						</DropdownMenu>
					)}
					{/* Without a track there is nothing to choose, and the colours are named all the same. */}
					{tracks.length === 0 && hasSticks && (
						<p data-slot="legend" className="flex items-center gap-2.5 text-sm">
							<Elements tints={seenFile?.tints ?? []} />
						</p>
					)}
					{/* At the edge, where they stay whatever the colours need. */}
					{views.length > 0 && (
						<fieldset
							className={cn(
								"flex shrink-0",
								// One of them, and not each for itself.
								only
									? "rounded-lg shadow-[inset_0_0_0_1px_var(--line-2)]"
									: "gap-1",
							)}
						>
							<legend className="sr-only">Views</legend>
							{(["Tracks", ...views] as const).map((one) => (
								<Button
									key={one}
									variant="ghost"
									size="sm"
									aria-pressed={
										one === "Tracks" ? withTracks : open.includes(one)
									}
									className={SWITCH}
									onClick={() => opens(one)}
								>
									{one}
									{one !== "Tracks" && !open.includes(one) && hasDoubt(one) && (
										<TriangleAlert
											aria-label="something to check"
											className="text-warning"
										/>
									)}
								</Button>
							))}
						</fieldset>
					)}
				</div>
			</div>
			<div ref={place} className="flex min-h-40 flex-1 flex-col">
				{withTracks && (
					<div
						data-view="Tracks"
						className={cn("grid min-h-0", open.length === 0 && "flex-1")}
						style={open.length > 0 ? { height: tracksAre } : undefined}
					>
						<TracksView
							structured={structured}
							tracks={tracks}
							track={track}
							picked={shown}
							went={went}
							pointed={pointedFor("Tracks")}
							onPick={(now, by) => {
								// As in the drawing, which is of all copies too.
								const isMoved = now.ranges === picked.ranges;
								goesOnIn(isMoved ? { meant: isAt.current.meant } : {});
								pick(now, by);
							}}
							onDrag={setDragged}
							onHover={(now) => {
								setHovered({ ...now, view: "Tracks" });
								if (now.position || now.part) setWhy(undefined);
							}}
							row={row}
							onRow={(now) => setRow(now?.name)}
							onMore={canGrow ? () => setTracksHigh(opened) : undefined}
							onFewer={isOpened ? () => setTracksHigh(undefined) : undefined}
							kept={keptTracks}
							onColour={(one) => {
								setColouring(one.name);
								leavesElements();
							}}
							onSay={says}
							onTell={tellsDone}
							onGoTo={asksWhere}
							onReturn={returns}
							withCursor={withCursor}
							description={[
								summary ? `Selected: ${summary}` : "Nothing is selected",
								mean,
								`The cursor is on ${where}`,
								...tracks.map((one) => `${one.name}${spanText(one)}`),
								"The question mark shows every key",
							]
								.filter(Boolean)
								.join(". ")}
						/>
					</div>
				)}
				{withTracks && open.length > 0 && (
					<Divider
						label="Height of the tracks"
						now={tracksAre}
						least={TRACKS}
						most={mostHigh}
						skips={
							tracks.length > 0
								? [TRACKS, firstHeight(tracks.length, paired !== undefined)]
								: undefined
						}
						onMoved={setTracksHigh}
						onReset={() => setTracksHigh(undefined)}
					/>
				)}
				{open.length > 0 && (
					<div
						className={cn(
							"grid min-h-0 flex-1 gap-2",
							open.length > 1 && "grid-cols-2",
						)}
					>
						{standsIn("2D")}
						{pairs && open.includes("2D") && (
							<div data-view="2D" className="grid min-h-0 min-w-0">
								<StructureDrawing
									// Other pairs are another drawing.
									key={paired}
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
									pointed={pointedFor("2D")}
									onHover={(position, part) => {
										setHovered({ position, part, view: "2D" });
										if (part) setWhy(undefined);
									}}
									onSay={says}
									onTell={tellsDone}
									onGoTo={asksWhere}
									onReturn={returns}
									onFormChosen={(byKey) => goesTo("2D", byKey)}
									track={track}
									// Where the person is stays to be seen while they say where to go.
									withCursor={withCursor}
									marks={file?.marks}
									touched={touched}
									title={titles("2D")}
									description={[
										structureText(structured),
										track && `Coloured by ${track.name}${spanText(track)}`,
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
									onForm={(now) => {
										wasForm.current = undefined;
										setModelForm(now);
									}}
									withElements={isByElement}
									structured={structured}
									linked={seen}
									file={seenFile}
									parts={file.parts}
									hidden={hidden}
									onHide={(now) => {
										setSteps(({ back }) => ({
											back: withStep(back, stepNow()),
											on: [],
										}));
										setHidden(now);
										// "Chain A is shown again" is so no more.
										setWhy(undefined);
										// What was selected in a copy stays so when that is hidden, and is not silently taken for the same bases of
										// another one. Once it is shown it is meant there again.
										const copy =
											meant ??
											(site &&
												seenFile.measuredCopy(
													picked.ranges,
													main,
													site,
													spots,
												));
										const own = file.copies.find(({ id }) => id === copy)?.at;
										const all = positionsIn(picked.ranges);
										// Of bases of which none could be matched there it is not said that they are in it, hidden or not.
										const isIn = all.some((position) => own?.has(position));
										const those =
											copy !== undefined &&
											isIn &&
											seenOf(copy, now) === undefined
												? all.map((position) => ({ chain: copy, position }))
												: spots;
										setSpots(those);
										const [first, ...more] = those;
										const isBack =
											first !== undefined &&
											seenOf(first.chain) === undefined &&
											more.every(({ chain }) => chain === first.chain);
										const back = isBack ? first.chain : undefined;
										setOn(({ chain, meant }) => ({
											chain: seenOf(chain, now),
											meant: seenOf(meant ?? back, now),
										}));
									}}
									title={titles("3D")}
									notes={[
										...seenFile.measureNotes(
											shown.ranges,
											seenFile.mainOf(shown.ranges, meant),
											site,
											spots,
										),
										...besideNotes(shown.ranges),
										...(shown.ranges.length > 0
											? notesOn(shown.ranges)
											: site
												? []
												: // How well its pairs are formed is told with the file.
													seenFile
														.notesOnAll()
														.filter(({ isDoubt }) => isDoubt)),
									]}
									picked={shown}
									pointed={pointedFor("3D")}
									sought={sought}
									answered={answered}
									onPick={(now, by) => {
										if (by === "key" && now.ranges !== picked.ranges)
											keysIn(now);
										picksIn(now, by);
									}}
									chain={chain}
									meant={meant}
									onChain={goesIn}
									site={site}
									spots={spots}
									onSite={(one, isBeside) => {
										setGoing(false);
										picksSite(one, isBeside);
									}}
									onAside={setAside}
									onHover={(now) => {
										setHovered({ ...now, view: "3D" });
										if (now.place !== undefined) setWhy(undefined);
									}}
									onSay={says}
									onTell={tellsDone}
									onGoTo={asksWhere}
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
										looked.current?.of === models.count
											? looked.current
											: undefined
									}
									onLook={(look, isIn) => {
										looked.current = { ...look, of: models.count };
										wasIn.current = isIn;
									}}
									onChosen={(byKey) => goesTo("3D", byKey)}
									onStays={staysOn}
									track={track}
									withCursor={withCursor}
									withRow={isByKey || isGoing !== false}
									description={[
										contents,
										hidden.size > 0 &&
											`Hidden: ${file.parts
												.filter(({ key }) => hidden.has(key))
												.map(({ text }) => text)
												.join(", ")}`,
										selected ? `Selected: ${selected}` : "Nothing is selected",
										copiesText && begun(copiesText),
										track && `Coloured by ${track.name}${spanText(track)}`,
										mean,
										...besideNotes(shown.ranges).map(({ text }) => text),
										...notesOn(shown.ranges).map(({ text }) => text),
										`The cursor is on ${where}`,
										"The question mark shows every key",
									]
										.filter(Boolean)
										.join(". ")}
								/>
							</div>
						)}
						{standsIn("3D")}
					</div>
				)}
			</div>
			<div
				data-slot="selection-bar"
				className={cn(
					"flex min-h-16 flex-wrap content-start items-center gap-x-4 px-1 text-sm/8 @2xl/record:min-h-8 @2xl/record:flex-nowrap",
				)}
			>
				{isGoing ? (
					<GoTo
						structured={structured}
						field={goField}
						was={asked}
						onDone={(target, text) => {
							if (!target && isGoing === "button") {
								// The button is there again only then.
								flushSync(() => setGoing(false));
								if (goButton.current) focusWithRing(goButton.current);
								return;
							}
							if (!target) setGoing(false);
							if (text) setAsked(text);
							// It may open the view that has it, in the place of the one that is there: the keyboard goes there then.
							if (target) flushSync(() => leadsTo(target));
							// Only the model has it.
							if (target?.site) lastView.current = "3D";
							goesToDrawing(["Enter"]);
							setByKey(true);
						}}
					/>
				) : (
					<>
						<div className="flex min-w-0 basis-full items-center gap-x-4 @2xl/record:flex-1">
							{/* What the person is on begins at the left, whatever is selected; what is selected stands before what can be done with it. */}
							<p
								data-slot="readout"
								// Where it is cut.
								title={readout}
								className="flex min-w-0 flex-1"
							>
								<span
									className={cn(
										"shrink-[99] truncate",
										valuesAt > 8 && "min-w-14",
									)}
								>
									{readout.slice(0, valuesAt)}
								</span>
								{valuesAt < valuesEnd && (
									<span
										className={
											isBesideRows
												? "sr-only"
												: "min-w-0 overflow-hidden text-ellipsis whitespace-pre"
										}
									>
										{readout.slice(valuesAt, valuesEnd)}
									</span>
								)}
								{valuesEnd < readout.length && (
									<span className="min-w-0 overflow-hidden text-ellipsis whitespace-pre">
										{readout.slice(valuesEnd)}
									</span>
								)}
							</p>
							{/* What has no room goes to a second row, which is not seen: first the mean. */}
							<div
								className={cn(
									"flex h-8 min-w-0 flex-wrap justify-end gap-x-3 overflow-hidden",
									readout && "max-w-3/5",
								)}
							>
								<p
									data-slot="selection"
									title={isToldThere ? undefined : selected}
									className={isToldThere ? "sr-only" : "max-w-full truncate"}
								>
									{/* The name of the record stands over the views. */}
									{selected?.split(` of ${name}`).map((text, i) => (
										// biome-ignore lint/suspicious/noArrayIndexKey: these are the parts of one text
										<Fragment key={i}>
											{i > 0 && <span className="sr-only"> of {name}</span>}
											{text}
										</Fragment>
									))}
								</p>
								{copiesText && (
									<p
										data-slot="copies"
										// The model shows where they are, unless that is hidden.
										className={
											seenFile?.isOutOfSight(shown.ranges, spots)
												? "shrink-0 whitespace-nowrap text-quiet"
												: "sr-only"
										}
									>
										{copiesText}
									</p>
								)}
								{mean && !isToldThere && (
									<p
										data-slot="mean"
										className="shrink-0 whitespace-nowrap text-quiet"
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
											"max-w-48",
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
											Select{" "}
											<span className="sr-only @lg/record:not-sr-only">
												{shortText(structured, before.ranges)}{" "}
											</span>
											again
										</span>
									</Button>
								</Tooltip>
							)}
						</div>
						<div className="ml-auto flex h-8 items-center gap-1">
							{site &&
								beside?.nearest !== undefined &&
								!isSame(beside.ranges, picked.ranges) && (
									<Button
										size="sm"
										variant="secondary"
										onClick={({ detail }) => {
											const { ranges, nearest: at, chain } = beside;
											goesIn(chain);
											pick(taken(picked, ranges, [at, at]));
											goesToDrawing(detail ? [] : undefined);
										}}
									>
										{`Select ${beside.count} nt`}
										<span className="@max-[26rem]/record:sr-only">
											within {TOUCHING} Å
										</span>
									</Button>
								)}
							{copying.length > 0 && (
								<DropdownMenu label="Copy" align="end" entries={copying}>
									<Button
										size="sm"
										variant="ghost"
										className="@min-[26rem]/record:min-w-21"
									>
										{copied ? "Copied" : "Copy"}
										{copied ? (
											<Check aria-hidden />
										) : (
											<ChevronDown aria-hidden />
										)}
									</Button>
								</DropdownMenu>
							)}
							{selected && (
								<>
									{summary && (
										<DropdownMenu
											label="Selection"
											align="end"
											entries={actions}
										>
											<Tool label="More for the selection">
												<Ellipsis aria-hidden />
											</Tool>
										</DropdownMenu>
									)}
									<Button
										size="sm"
										variant="ghost"
										onClick={({ detail }) => {
											clears();
											goesToDrawing(detail ? [] : undefined);
										}}
									>
										<X aria-hidden className="@min-[26rem]/record:hidden" />
										<span className="@max-[26rem]/record:sr-only">Clear</span>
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
								withPairs={pairs !== undefined}
								withTracks={tracks.length > 0}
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

/** ", from 0 to 2.4": the ends of the colours of a track, for who cannot see them. */
const spanText = (track: Track) =>
	`, from ${endsOf(track).map(valueText).join(" to ")}`;

/** The colours of a track, from its least value to its most: it stands where they are chosen, before the name of the track. */
function Scale({ track, length }: { track: Track; length: number }) {
	const [from, to] = endsOf(track);
	const values = Array.from({ length }, (_, i) => valueAt(track, i + 1));
	const is = (what: (value: number) => boolean) =>
		values.some((value) => value !== undefined && what(value));
	const bar = useRef<HTMLSpanElement>(null);
	const scale = useScale(bar, track)?.scale;
	return (
		<span
			data-slot="legend"
			aria-hidden
			className="flex shrink-0 items-center gap-1.5 font-normal text-quiet"
		>
			{/* What is beyond an end has the colour of that end. */}
			<span className="tabular-nums">
				{is((value) => value < from) && "≤ "}
				{valueText(from)}
			</span>
			<span
				ref={bar}
				className="h-2 w-16 rounded-full border border-outline forced-color-adjust-none @max-[26rem]/record:w-8"
				style={{ background: scale && gradientOf(scale) }}
			/>
			<span className="tabular-nums">
				{is((value) => value > to) && "≥ "}
				{valueText(to)}
			</span>
		</span>
	);
}

/** "Go to": a position, a range or a name is selected. */
function GoTo({
	structured,
	field,
	was,
	onDone,
}: {
	structured: Structured;
	field: RefObject<HTMLInputElement | null>;
	was: string;
	/** Left out where the person goes nowhere. */
	onDone: (
		target?: Exclude<ReturnType<typeof targetOf>, { why: string }>,
		text?: string,
	) => void;
}) {
	const [text, setText] = useState(was);
	const [refused, setRefused] = useState<{ why: string; of: Structured }>();
	// What could not be gone to may be there by now: "hairpin.dbn is still being read".
	const why = refused?.of === structured ? refused.why : undefined;
	const says = useId();
	const hint = useId();
	useEffect(() => field.current?.select(), [field]);
	const goes = (event: FormEvent) => {
		event.preventDefault();
		if (!text.trim()) return onDone();
		const target = targetOf(text, structured);
		if ("why" in target) setRefused({ why: target.why, of: structured });
		else onDone(target, text);
	};
	const example = structured.elements.list.find(({ kind }) => kind === "stem");
	const other = structured.file?.others?.[0];
	const range = rangeIn(structured.sequence);
	return (
		<form
			onSubmit={goes}
			// The field opens where its button was.
			className="flex min-w-0 basis-full flex-wrap items-center justify-end gap-x-2 @2xl/record:flex-nowrap"
		>
			<label className="flex items-center gap-2">
				Go to
				<input
					ref={field}
					value={text}
					onChange={(event) => {
						setText(event.target.value);
						setRefused(undefined);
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
					aria-describedby={why ? says : hint}
					placeholder={
						other
							? `${range}, ${example ? `${example.name} ` : ""}or ${other}`
							: `${range.split("–")[0]}, ${range}${example ? ` or ${example.name}` : ""}`
					}
					className={cn(controlVariants(), "h-7 w-44 px-2")}
				/>
			</label>
			<Tool label="Go" type="submit">
				<CornerDownLeft aria-hidden />
			</Tool>
			{/* Two lines of it are no higher than the row, so that nothing moves. */}
			<span
				id={says}
				role="status"
				className="-order-1 min-w-0 basis-full text-danger text-xs/4 @2xl/record:line-clamp-2 @2xl/record:flex-1 @2xl/record:text-right"
			>
				{why}
			</span>
			<span id={hint} className="sr-only">
				{`A position from 1 to ${structured.sequence.length}, a range, a name, or several with commas${structured.file?.example ? `; ${structured.file.example}` : ""}`}
			</span>
		</form>
	);
}
