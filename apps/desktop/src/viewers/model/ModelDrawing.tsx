// The 3D model of a record (docs/design/workspace-interaction.md, section 13). Dragging turns it, the wheel brings it closer, and a
// click and the keys select as in every view of the record. It never turns by itself: where the selection is behind it says so.
import {
	ArrowDown,
	ArrowLeft,
	ArrowRight,
	ArrowUp,
	ChevronDown,
	Minus,
	Plus,
	TriangleAlert,
} from "lucide-react";
import {
	type KeyboardEvent,
	type PointerEvent,
	useCallback,
	useEffect,
	useEffectEvent,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { parseColour, type Rgb } from "@/design-system/colour";
import { DropdownMenu, type MenuEntry } from "@/design-system/components";
import { detectPlatform } from "@/design-system/shortcuts";
import { useTheme } from "@/design-system/theme";
import { cn } from "@/lib/utils";
import type { Range, StructureElement } from "../structure/elements";
import { Cursor, Pointed } from "../structure/Outlines";
import { type Track, usePaint } from "../structure/paint";
import { everything, pressed } from "../structure/pickKeys";
import { useChosen, usePointing } from "../structure/pointing";
import {
	begun,
	factsOf,
	partAt,
	type Sought,
	type Structured,
	type Target,
} from "../structure/say";
import {
	has,
	isSame,
	type Picked,
	picked as pickedAlone,
	positionsIn,
	stretchedTo,
	taken,
	toggled,
} from "../structure/selection";
import { Tool } from "../structure/Tool";
import {
	aimedAt,
	between,
	type Camera,
	firstTurn,
	fitted,
	frontOf,
	heldTo,
	inSight,
	onPane,
	radiusOf,
	type Size,
	shifted,
	type Turn,
	turned,
	turnTo,
	zoomed,
} from "./camera";
import { Elements } from "./Elements";
import {
	type BaseIn,
	chainsText,
	chainText,
	type Going,
	type ModelFile,
	type Note,
	nextOf,
	PAIRED,
	type Part,
	type Site,
} from "./file";
import {
	acrossOf,
	type Box,
	boxOf,
	boxOnLine,
	isInCircle,
	isOnWord,
	type Label,
	labelsOf,
	type Named,
	placedLabels,
	type Spot,
	type Wanted,
	type Way,
} from "./labels";
import { type Linked, length, less, mean, reachOf, type Vec } from "./model";
import { TOUCHING } from "./near";
import { ResidueTable } from "./ResidueTable";
import {
	atomSeen,
	middleOf,
	ribbon,
	stacksOf,
	sticks,
	TINT_COLOURS,
	trunkOf,
} from "./shape";
import { coloursOf, Stage, type Tones } from "./stage";

/** A pointer that moves less than this has clicked. */
const CLICK = 4;
/** A click takes the nearest residue this near, in pixels. */
const REACH = 6;
/** A drag across this many pixels is half a turn. */
const HALF_TURN = 420;
const STEP = Math.PI / 12;
const STEP_TEXT = "15°";
/** And so many pixels it moves with one. */
const STEPS = 60;
/** How long it takes to turn to what was asked for, in ms. */
const TURNS = 280;
/** A residue with fewer pixels than this to itself is not seen. */
const SEEN = 5;
/** Fewer pixels for an ångström than this, and a base cannot be told from the next one: what is asked for is brought closer. */
const CLOSE = 2.2;
/** So close it is brought then, if there is room for all of it. */
const CLOSER = 7;
/** A small molecule and what touches it: an atom can be told from the next one. */
const AT_SITE = 18;
/** A distance is written where it is so long, in pixels, or longer. */
const TOLD = 16;
/** The cursor is kept so far from the edge, in pixels. */
const EDGE = 48;
/** And this between the ring of the cursor and the edge. */
const FREE = 12;
/** Between the words in the corner and the edge, in pixels. */
const INSET = 8;
/** It is worth coming closer where that makes it so many times as large. */
const MORE = 1.2;

const TURN = {
	ArrowLeft: [0, 1, 0],
	ArrowRight: [0, -1, 0],
	ArrowUp: [1, 0, 0],
	ArrowDown: [-1, 0, 0],
} as const satisfies Record<string, Vec>;
const MOVES = [
	["ArrowLeft", "Turn left", ArrowLeft],
	["ArrowRight", "Turn right", ArrowRight],
	["ArrowUp", "Turn up", ArrowUp],
	["ArrowDown", "Turn down", ArrowDown],
] as const;

/** Colours as they are in effect at an element: also where the system has its own. */
function tonesAt(at: Element): Tones {
	const probe = document.createElement("span");
	// Less motion makes every change of a colour a very short one, and it would be read before it had begun.
	probe.style.setProperty("transition", "none", "important");
	at.append(probe);
	const read = (token: string): Rgb => {
		probe.style.color = `var(${token})`;
		return parseColour(getComputedStyle(probe).color).rgb;
	};
	const tones = {
		ground: read("--ground"),
		words: read("--chalk"),
		edge: read("--outline"),
		plain: read("--quiet"),
		elements: [
			...TINT_COLOURS.map(([, token]) => read(token)),
			read("--quiet"),
		],
	};
	probe.remove();
	return tones;
}

/** The system gives a drawing back that it took, or it does not: then this view takes a new one after so many ms. */
const GIVEN_BACK = 1000;
/** Taken so many times within so many ms, there is no use in asking for another. */
const TAKEN = { times: 3, within: 30_000 };

/** How a model is shown. */
export type Form = "ribbon" | "sticks" | "table";
const FORMS: Record<Form, string> = {
	ribbon: "Ribbon",
	sticks: "Sticks",
	table: "Table",
};

/** The radius of what the cursor stands round, in pixels: a base. */
const cursorAround = (scale: number) => Math.max(7, 3.4 * scale);

/** So large what is selected is shown close up, where all of the model was in view. */
const closeUp = (room: number, fit: Camera, most = CLOSER) =>
	Math.max(fit.scale, Math.min(Math.max(most, 2 * fit.scale), room));

/** What is looked at, and what is not. */
const CLOSE_TOGETHER = `From the centre of one base to that of the other. Up to ${PAIRED} Å they are taken for a pair here; hydrogen bonds are not checked.`;

/** How the model is looked at. */
export type Look = {
	turn: Turn;
	own?: Pick<Camera, "at" | "scale">;
	fits: Turn;
	withNames: boolean;
};

/** What came of being asked to go to some bases. */
const DID = {
	turned: "Turned to",
	closer: "Closer to",
} as const;

/** What can be done with what cannot be selected. */
const CENTRES = " · double click brings it to the middle";
/** So far from the middle of the pane, as a part of its size, what is selected stands at its edge. */
const ASIDE = 0.35;
/** So far from the middle of the pane, in pixels, something is looked for that a turn is about. */
const AROUND_MIDDLE = 60;

type Where = "seen" | "behind" | "outside";
/** And, where it is seen, in which copies of the record there is something of it in the pane, and in which nothing. */
const ALL_SEEN: {
	where: Where;
	here: readonly string[];
	away: readonly string[];
	/** It is at the edge of the pane. */
	isAside?: boolean;
} = { where: "seen", here: [], away: [] };
const ONE: Range = [1, 1];
/**
 * What a turn close up is about: what was asked for or zoomed to, in the middle already and as near as it is; the base that the keyboard
 * went to; or what is in the middle once it was moved. What is no base of the record keeps the middle also where a key makes it larger.
 */
type Aim = "there" | "other" | "cursor" | "middle";
type At = { x: number; y: number };
/** A word in the model, where it is written, and what it names. */
type PressedWord = { x: number; y: number; text: string; names: Named };
/** Where the model is looked at from; whether that is as large as the pane has room for, and whether all of it was asked for. */
type Stand = { camera: Camera; isWhole?: boolean; isFit?: boolean };
/** Its turn, and its place and size where it is not all of it that is seen. */
const standing = ({ camera: { turn, at, scale }, isWhole }: Stand) => ({
	turn,
	own: isWhole ? undefined : { at, scale },
});

/** What is under the pointer. */
export type Pointing = {
	position?: number;
	/** The stem or loop that it is in. */
	part?: StructureElement;
	/** The residue of the file, in words: "PSU 108 in chain A", "MG 202 in chain L · not in RNA-001". */
	place?: string;
};

export function ModelDrawing({
	structured,
	linked,
	file,
	parts,
	hidden,
	onHide,
	notes,
	form,
	onForm,
	picked,
	pointed,
	sought,
	onPick,
	chain,
	meant,
	onChain,
	site,
	spots,
	onSite,
	onAside,
	onHover,
	onSay,
	onTell,
	onGoTo,
	onLead,
	onLed,
	onReturn,
	look,
	onLook,
	onChosen,
	onStays,
	track,
	withElements,
	withCursor,
	withRow,
	description,
}: {
	structured: Structured;
	/** What of the model is shown. */
	linked: Linked;
	file: ModelFile;
	/** All that there is in the file, and which of it is hidden. */
	parts: readonly Part[];
	hidden: ReadonlySet<string>;
	onHide: (hidden: ReadonlySet<string>) => void;
	form: Form;
	onForm: (form: Form) => void;
	/** What has to be known of the selected bases in the model: which of them it lacks, and whether it makes their pairs. */
	notes: readonly Note[];
	picked: Picked;
	/** What the pointer is on in another view. */
	pointed?: Pointing;
	/** What the person asked, from outside, to be taken to. */
	sought?: Sought;
	/** The place is that of the one residue which the cursor is on now, where it is on one. */
	onPick: (now: Picked, by?: "key" | "pointer" | "double") => void;
	/** The copy of the record that the person is on, where they have chosen one. */
	chain?: string;
	/** The one that the selection is meant in: none where that is every copy. */
	meant?: string;
	/** The person is on this copy now. */
	onChain: (chain: string | undefined, how?: Going) => void;
	/** What is selected and is not the record. */
	site?: Site;
	/** Where the bases are that were selected one by one. */
	spots: readonly BaseIn[];
	/** That is selected: alone, or beside what is; with what else can be done with it here. */
	onSite: (site: Site, isBeside: boolean, more?: string) => void;
	/** In the table the person is on a row that is no base of the record, or no longer. */
	onAside: (what: string | undefined) => void;
	onHover: (now: Pointing) => void;
	/** Why a key did nothing. */
	onSay: (why: string) => void;
	/** What a key did that is seen, for who cannot see it. */
	onTell: (what: string) => void;
	onGoTo: () => void;
	/** To what a name or a note stands for, as if it had been asked for by name. */
	onLead: (to: Target) => void;
	/** What was asked for is shown in this copy alone. */
	onLed: (chain: string) => void;
	/** The other views show what is selected too. */
	onReturn: () => void;
	/** How it was looked at when it was shown the last time, and is when it goes. */
	look?: Look;
	onLook: (look: Look, isIn: boolean) => void;
	/** What the person had chosen here is gone, a menu or a button: with a key, or with the pointer. They go on in this view. */
	onChosen: (byKey: boolean) => void;
	/** Of two bases in two copies the other one was taken out: only this is selected, where it is. */
	onStays: (one: BaseIn) => void;
	track?: Track;
	/** Without a track every atom that is drawn has the colour of its element. */
	withElements: boolean;
	/** The keyboard is in use. */
	withCursor: boolean;
	/** The same in the table, where also what is no base has a row that the person is on. */
	withRow: boolean;
	description: string;
}) {
	const { sequence, elements, name } = structured;
	const { model, positions } = linked;
	const { residues, copies } = file;
	const facts = useMemo(() => factsOf(structured), [structured]);
	const middles = useMemo(() => residues.map(middleOf), [residues]);
	/** Where each residue is seen: its base, and its part of the backbone. */
	const places = useMemo(
		() => middles.map((middle, i): Vec[] => [middle, trunkOf(residues, i)]),
		[middles, residues],
	);
	const points = useMemo(
		() =>
			residues.flatMap(({ atoms }) =>
				atoms.map(({ x, y, z }): Vec => [x, y, z]),
			),
		[residues],
	);
	const centre = useMemo(() => mean(points), [points]);
	const radius = useMemo(() => radiusOf(points, centre), [points, centre]);

	const pane = useRef<HTMLDivElement>(null);
	const surface = useRef<HTMLDivElement>(null);
	const paper = useRef<HTMLDivElement>(null);
	const stage = useRef<Stage>(undefined);
	const [state, setState] = useState<"none" | "ready" | "without">("none");
	/** A drawing that was taken and is not given back is no use any more: this counts those that are new. */
	const [tries, setTries] = useState(0);
	const losses = useRef<number[]>([]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: each try has a drawing of its own
	useLayoutEffect(() => {
		// Not in the markup: one that was taken away cannot be drawn on again, and one that is left is for the next view.
		const rested = Stage.rested();
		const at = rested?.canvas ?? document.createElement("canvas");
		at.className = "size-full";
		paper.current?.append(at);
		let waits: ReturnType<typeof setTimeout> | undefined;
		const begins = (from?: Stage) => {
			try {
				stage.current = from ?? Stage.on(at);
			} catch {
				stage.current = undefined;
			}
			setState(stage.current ? "ready" : "without");
		};
		// The system takes the drawing away when it needs the memory, and gives it back.
		const goes = (event: Event) => {
			event.preventDefault();
			stage.current = undefined;
			const now = performance.now();
			losses.current = [...losses.current, now].filter(
				(then) => now - then < TAKEN.within,
			);
			if (losses.current.length >= TAKEN.times) {
				// Given up is given up: whoever reads the table by now does not lose it again.
				at.removeEventListener("webglcontextrestored", comesBack);
				return givesUp();
			}
			setState("none");
			waits = setTimeout(() => setTries((n) => n + 1), GIVEN_BACK);
		};
		const comesBack = () => {
			clearTimeout(waits);
			begins();
		};
		at.addEventListener("webglcontextlost", goes);
		at.addEventListener("webglcontextrestored", comesBack);
		begins(rested);
		return () => {
			clearTimeout(waits);
			at.removeEventListener("webglcontextlost", goes);
			at.removeEventListener("webglcontextrestored", comesBack);
			stage.current?.rests();
			stage.current = undefined;
			at.remove();
		};
	}, [tries]);

	const isTable = form === "table" || state === "without";
	const givesUp = useEffectEvent(() => {
		if (!isTable) onSay("This window cannot draw in 3D any more");
		setState("without");
	});
	// Where a table takes the place of the picture without having been chosen, the keyboard goes on in it.
	useLayoutEffect(() => {
		if (!isTable || document.activeElement !== surface.current) return;
		pane.current
			?.querySelector<HTMLElement>("[data-slot=model-table]")
			?.focus();
	}, [isTable]);
	const isDetailed = form === "sticks";
	/** What is selected is so in every copy: in the one that the person is on it has the whole outline, and in the others a thin one. */
	const main = file.mainOf(picked.ranges, meant);
	const measures = useMemo(
		() => file.measuresOf(picked.ranges, main, site, spots),
		[file, picked.ranges, main, site, spots],
	);
	/** The two bases in two copies that it is measured between: these are what is selected, and what is to be seen. */
	const ends = useMemo(
		() => (site ? undefined : file.acrossOf(picked.ranges, spots)),
		[file, picked.ranges, site, spots],
	);
	/** Where what was selected is in a copy that is hidden: what of it is seen all the same, and the rest are others of the same numbers. */
	const meantHere = useMemo(
		() =>
			file.isOutOfSight(picked.ranges, spots)
				? spots.flatMap(
						({ chain, position }) =>
							copies.find(({ id }) => id === chain)?.at.get(position) ?? [],
					)
				: undefined,
		[file, copies, picked.ranges, spots],
	);
	const near = file.closeOf(picked.ranges, main, site, spots).join(" ");
	const close = useMemo(
		() => new Set(near ? near.split(" ").map(Number) : []),
		[near],
	);
	const shape = useMemo(
		() => (isDetailed ? sticks(model) : ribbon(model, file.gaps, close)),
		[isDetailed, model, file, close],
	);

	/** With a track the record has the colours of its values, and a red atom beside it is no high one. */
	const tints = useMemo(
		() => (track ? file.otherTints(!isDetailed, close) : []),
		[track, file, isDetailed, close],
	);

	const [size, setSize] = useState<Size>();
	useLayoutEffect(() => {
		const at = pane.current;
		if (!at) return;
		const measure = () =>
			setSize({ width: at.clientWidth, height: at.clientHeight });
		measure();
		const watches = new ResizeObserver(measure);
		watches.observe(at);
		return () => watches.disconnect();
	}, []);

	// ---- Where it is looked at from ----
	const first = useMemo(
		() => firstTurn(points, stacksOf(residues)),
		[points, residues],
	);
	/** As it is turned, and as large as the pane has room for, until the person has moved it or come closer. */
	const [turn, setTurn] = useState(look?.turn ?? first);
	const [own, setOwn] = useState(look?.own);
	/** The turn in which all of it has just room: while it is turned from there it keeps its size. */
	const [fits, setFits] = useState(look?.fits ?? first);
	const fit = useMemo(
		() =>
			size && size.width > 0 && size.height > 0
				? fitted(points, fits, size, radius)
				: undefined,
		[points, fits, size, radius],
	);
	const camera = useMemo(
		(): Camera | undefined =>
			own ? { turn, ...own } : fit && { ...fit, turn },
		[own, fit, turn],
	);
	const [withNames, setWithNames] = useState(look?.withNames ?? true);
	const root = useRef<HTMLElement>(null);
	/** Under way to somewhere, and what puts it there at once. */
	const moving = useRef<{ frame: number; to: Stand; ends: () => Stand }>(
		undefined,
	);
	const leaves = useEffectEvent(() => {
		// Closed on its way it is as if it had come there.
		const to = moving.current?.to;
		onLook(
			{
				...(to ? standing(to) : { turn, own }),
				fits: to?.isFit ? to.camera.turn : fits,
				withNames,
			},
			root.current?.contains(document.activeElement) === true,
		);
	});
	// Before it is taken out of the page, and the keyboard with it.
	useLayoutEffect(() => () => leaves(), []);
	const smallest = (fit?.scale ?? 1) / 2;
	/** Where it was brought to and is not seen from yet: two turns of a wheel can come before the next picture. */
	const latest = useRef<Camera>(undefined);
	useLayoutEffect(() => {
		latest.current = undefined;
	});
	const looks = (to: Camera) => {
		latest.current = to;
		setTurn(to.turn);
		setOwn({ at: to.at, scale: to.scale });
	};
	/** Only its turn changes: it still is as large as there is room for. */
	const turnsBy = (key: keyof typeof TURN) => {
		const now = stops();
		if (!now) return;
		const from = aimed(now.camera);
		if (from !== now.camera) looks(from);
		setTurn(turned(from, TURN[key], STEP).turn);
		const [, label] = MOVES.find(([one]) => one === key) ?? [];
		// "Turned 15° left"
		onTell(`${label}`.replace("Turn", `Turned ${STEP_TEXT}`));
	};
	const movesBy = (key: keyof typeof TURN) => {
		const now = stops();
		if (!now) return;
		// To the left is a turn about the upright axis.
		const [up, side] = TURN[key];
		aim.current = "middle";
		looks(held(shifted(now.camera, -side * STEPS, -up * STEPS)));
		onTell(`Moved ${key.replace("Arrow", "").toLowerCase()}`);
	};
	/** What the next turn is about. */
	const aim = useRef<Aim>(look?.own ? "cursor" : "there");
	/** Close up it is known once a turn begins: not something far before or behind what the person looks at. */
	const aimed = (camera: Camera) => {
		const { current: about } = aim;
		if (about === "there" || about === "other" || !own || !size) return camera;
		aim.current = "there";
		const { width, height } = size;
		const near =
			about === "cursor"
				? cursorsAt().find((residue) => isOnPane(camera, middles[residue]))
				: stage.current?.at(width / 2, height / 2, AROUND_MIDDLE);
		return near === undefined ? camera : aimedAt(camera, radius, middles[near]);
	};
	/** The residues that the cursor is on: in the copy that the person is on, or in each. */
	const cursorsAt = useCallback(
		() =>
			copies.flatMap(({ id, at }) => {
				const residue = at.get(picked.cursor[0]);
				const isMeant = chain === undefined || id === chain;
				return isMeant && residue !== undefined ? [residue] : [];
			}),
		[copies, picked.cursor, chain],
	);
	/** Something of the model is always in the pane: where there is only empty ground nobody would know the way back. */
	const held = (camera: Camera) =>
		size
			? inSight(
					heldTo(camera, centre, radius),
					size,
					radius,
					middles,
					() => EDGE,
				)
			: camera;
	/** What cuts a move short finds the model where it was going to: nobody can tell where it is on its way. */
	const stops = (): Stand | undefined => {
		if (latest.current) return { camera: latest.current };
		if (!moving.current) return camera && { camera, isWhole: !own };
		cancelAnimationFrame(moving.current.frame);
		return moving.current.ends();
	};
	useEffect(
		() => () => {
			if (moving.current) cancelAnimationFrame(moving.current.frame);
		},
		[],
	);
	/** There in a short while, so that it is seen which way it went. */
	const goes = (to: Stand) => {
		aim.current = "there";
		const from = stops();
		const ends = () => {
			moving.current = undefined;
			const { turn, own } = standing(to);
			setTurn(turn);
			setOwn(own);
			if (to.isFit) setFits(to.camera.turn);
			return to;
		};
		if (!from || matchMedia("(prefers-reduced-motion: reduce)").matches)
			return ends();
		const { axis, angle } = between(from.camera.turn, to.camera.turn);
		const began = performance.now();
		const next = () => {
			const share = Math.min(1, (performance.now() - began) / TURNS);
			if (share >= 1) return ends();
			const part = 1 - (1 - share) ** 3;
			const mix = (a: number, b: number) => a + (b - a) * part;
			setTurn(turned(from.camera, axis, angle * part).turn);
			setOwn({
				at: [0, 1, 2].map((k) =>
					mix(from.camera.at[k], to.camera.at[k]),
				) as unknown as Vec,
				scale: mix(from.camera.scale, to.camera.scale),
			});
			moving.current = { frame: requestAnimationFrame(next), to, ends };
		};
		next();
	};
	/** All of it, seen from there. */
	const goesToAll = (turn: Turn) => {
		if (size)
			goes({
				camera: fitted(points, turn, size, radius),
				isWhole: true,
				isFit: true,
			});
	};
	const zoom = (
		factor: number,
		at?: { x: number; y: number },
		camera = stops()?.camera,
	) => {
		if (!camera || !size) return false;
		const next = zoomed(camera, size, factor, smallest, at);
		if (next.scale === camera.scale) return false;
		looks(held(next));
		return next.scale / (fit?.scale ?? 1);
	};
	/** With a key or a button, which say what came of it. */
	const zoomsBy = (factor: number) => {
		const now = stops()?.camera;
		// Where the person is stays where it is, as in the drawing.
		const at =
			// What was brought to the middle and is no base stays there.
			withCursor && size && aim.current !== "other"
				? cursorsIn(now).find(
						(one) =>
							one &&
							one.x > 0 &&
							one.y > 0 &&
							one.x < size.width &&
							one.y < size.height,
					)
				: undefined;
		// And from then on also while it is turned.
		if (at) aim.current = "cursor";
		const share = zoom(factor, at, now);
		if (share) onTell(`${Math.round(share * 100)} % of its size in full view`);
		else
			onSay(
				factor > 1
					? "It does not get any larger"
					: "It does not get any smaller",
			);
	};
	/** All of it as it is turned now; and where that is so already, as at first. */
	const showsAll = () => {
		const now = stops();
		if (!now) return;
		const isThere =
			now.isFit || (now.isWhole && between(now.camera.turn, fits).angle < 0.01);
		goesToAll(isThere ? first : now.camera.turn);
		onTell(`All of it is in view${isThere ? ", as at first" : ""}`);
	};

	// ---- What it looks like ----
	const theme = useTheme();
	const [tones, setTones] = useState<Tones>();
	// biome-ignore lint/correctness/useExhaustiveDependencies: the theme is why the colours are read again
	useLayoutEffect(() => {
		if (pane.current) setTones(tonesAt(pane.current));
	}, [theme]);
	const painted = usePaint(pane, track, sequence.length);
	const [under, setUnder] = useState<number>();
	const hovered = useMemo(() => {
		if (under === undefined) return pointed?.part?.ranges;
		const position = positions[under];
		return position === undefined
			? undefined
			: partAt(elements, position).ranges;
	}, [under, pointed, positions, elements]);
	const plain = useMemo(
		() => painted.map(({ fill }) => (fill ? parseColour(fill).rgb : undefined)),
		[painted],
	);
	/** The residues of what is selected and is not the record. */
	const others = useMemo(() => (site ? file.whereIs(site) : []), [site, file]);
	const colours = useMemo(() => {
		const own = new Set(
			ends ??
				meantHere ??
				copies.flatMap(({ id, at }) => (id === main ? [...at.values()] : [])),
		);
		return (
			tones &&
			coloursOf(positions, tones, {
				values: track && plain,
				withElements,
				selected: picked.ranges,
				isAlso:
					ends || meantHere || main !== undefined
						? (residue) => !own.has(residue)
						: undefined,
				hovered,
				beside: new Set(others),
				// With a track the red of an oxygen would be taken for a value; and without any colour there is none here either.
				close: track || !withElements ? undefined : close,
			})
		);
	}, [
		positions,
		plain,
		track,
		withElements,
		picked.ranges,
		copies,
		main,
		ends,
		meantHere,
		hovered,
		others,
		close,
		tones,
	]);
	/** What is to be seen of what is selected, in each copy that has something of it; what stands in the place of the bases is in one. */
	const wantedIn = useMemo(() => {
		if (ends) return [{ id: chain ?? "", own: ends }];
		const instead = site && file.insteadIn(picked.ranges, site);
		if (instead !== undefined) return [{ id: instead, own: others }];
		const all = positionsIn(picked.ranges);
		return copies.flatMap(({ id, at }) => {
			const own = all.flatMap((position) => at.get(position) ?? []);
			return own.length > 0 ? [{ id, own }] : [];
		});
	}, [ends, chain, site, file, picked.ranges, others, copies]);
	const inModel = useMemo(
		() =>
			positionsIn(picked.ranges).flatMap((position) =>
				copies.flatMap(({ at }) => at.get(position) ?? []),
			),
		[picked.ranges, copies],
	);
	/** What the person is on, or has selected, does not stand back. */
	const front = useMemo(() => {
		if (!camera || !size) return 0;
		const about = withCursor ? cursorsAt() : [...inModel, ...others];
		const at = about.map((residue) => middles[residue]);
		return frontOf(camera, size, radius, middles, at);
	}, [camera, size, radius, middles, withCursor, cursorsAt, inModel, others]);
	/** On another screen, or in a larger window of the same one, there are more points or fewer. */
	const [fineness, setFineness] = useState(devicePixelRatio);
	useEffect(() => {
		const asks = matchMedia(`(resolution: ${fineness}dppx)`);
		const changes = () => setFineness(devicePixelRatio);
		asks.addEventListener("change", changes);
		return () => asks.removeEventListener("change", changes);
	}, [fineness]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a finer screen is why it is drawn again
	useLayoutEffect(() => {
		const at = stage.current;
		if (state !== "ready" || !at || !camera || !size || !tones || !colours)
			return;
		if (isTable) return;
		at.shape(shape);
		at.paints(colours);
		at.draw({ camera, size, radius, tones, front });
	}, [
		state,
		isTable,
		shape,
		camera,
		size,
		radius,
		front,
		tones,
		colours,
		fineness,
	]);

	// ---- Whether the selection can be seen ----
	const isOnPane = useCallback(
		(camera: Camera, place: Vec) => {
			if (!size) return false;
			const { x, y } = onPane(camera, size, radius, place);
			return x > 0 && y > 0 && x < size.width && y < size.height;
		},
		[size, radius],
	);
	const [{ where, here, away, isAside }, setWhere] = useState(ALL_SEEN);
	useEffect(() => {
		if (state !== "ready" || !camera || isTable) return setWhere(ALL_SEEN);
		if (wantedIn.length === 0 && (!own || copies.length < 2))
			return setWhere(ALL_SEEN);
		// Not while it is being turned.
		const timer = setTimeout(() => {
			if (wantedIn.length === 0)
				return setWhere({
					...ALL_SEEN,
					here: copies.flatMap(({ id, at }) =>
						[...at.values()].some((i) => isOnPane(camera, middles[i]))
							? [id]
							: [],
					),
				});
			const seen = stage.current?.seen(residues.length);
			if (!seen) return;
			const isInside = (i: number) => isOnPane(camera, middles[i]);
			const inPane = wantedIn.map(({ id, own }) => ({
				id,
				own,
				is: own.filter(isInside),
			}));
			// Of the copies that are in the pane: one that is out of it takes nothing from what is seen of another, and neither does one
			// that is cut off at the edge.
			const most = inPane.filter(({ own, is }) => is.length > own.length / 2);
			const near =
				most.length > 0 ? most : inPane.filter(({ is }) => is.length > 0);
			const asked = near.flatMap(({ own }) => own);
			const visible = asked.filter((i) => seen[i] >= SEEN).length;
			if (asked.length > 0 && visible >= Math.max(1, asked.length / 4))
				return setWhere({
					isAside:
						own &&
						near.every(({ own }) => {
							const middle = mean(own.map((i) => middles[i]));
							const { x, y } = onPane(camera, size as Size, radius, middle);
							const { width, height } = size as Size;
							return (
								Math.abs(x / width - 0.5) > ASIDE ||
								Math.abs(y / height - 0.5) > ASIDE
							);
						}),
					where: "seen",
					here: near.map(({ id }) => id),
					away: inPane
						.filter((copy) => !near.includes(copy))
						.map(({ id }) => id),
				});
			const inside = near.reduce((sum, { is }) => sum + is.length, 0);
			setWhere({
				where: inside < Math.max(1, asked.length / 2) ? "outside" : "behind",
				here: [],
				away: [],
			});
		}, 150);
		return () => clearTimeout(timer);
	}, [
		state,
		camera,
		own,
		isTable,
		wantedIn,
		copies,
		residues,
		middles,
		isOnPane,
		size,
		radius,
	]);
	/** Close up the person is on this one, also while another comes into the pane as the model is turned. */
	const isOnCopy =
		own !== undefined &&
		!ends &&
		chain !== undefined &&
		picked.ranges.length > 0 &&
		here.includes(chain);
	/** Close up there may be one copy in the pane: the next one, which is out of it. */
	const nextCopy = nextOf(
		copies.map(({ id }) => id),
		isOnCopy ? [chain] : here,
		isOnCopy ? [...here, ...away].filter((id) => id !== chain) : away,
	);
	/** Close up on a selection it is known from the button which copy this is; without one somebody has to say so. */
	const seenHere =
		own &&
		!ends &&
		nextCopy === undefined &&
		here.length > 0 &&
		here.length < copies.length
			? begun(chainsText(here))
			: undefined;
	/** The middle of these residues, and how large the model can be drawn there with room for all of them. */
	const roomFor = useCallback(
		(own: readonly number[], size: Size) => {
			const middle = mean(own.map((i) => middles[i]));
			const [, wide] = reachOf(
				own.map((i) => length(less(middles[i], middle))),
			);
			const half = Math.min(size.width, size.height) / 2 - EDGE;
			return { middle, room: half / Math.max(wide + 6, 12) };
		},
		[middles],
	);
	/** All of the model is in view, and there is more to be seen of what is selected. */
	const canCome = useMemo(
		() =>
			!own &&
			size !== undefined &&
			fit !== undefined &&
			wantedIn.some(
				({ own: there }) =>
					closeUp(roomFor(there, size).room, fit) >= MORE * fit.scale,
			),
		[own, size, fit, wantedIn, roomFor],
	);
	/**
	 * Turned the least that shows these bases well, and brought closer where they could not be told apart, or where the person asks for
	 * what is selected already. It says what it did, and in which copy.
	 */
	const turnsTo = (
		{ ranges, chain: asked, isAgain }: Sought,
		/** What is to be seen in this copy: more than its own, or less. */
		wanted?: { chain?: string; residues: readonly number[] },
	) => {
		const now = stops();
		if (!now || !size || !fit) return undefined;
		const { camera } = now;
		const all = positionsIn(ranges);
		const isFar = camera.scale < CLOSE;
		const everywhere = copies.flatMap(({ id, at }) => {
			const own =
				wanted?.chain === id
					? wanted.residues
					: all.flatMap((position) => at.get(position) ?? []);
			return own.length > 0 ? [{ id, own, ...roomFor(own, size) }] : [];
		});
		const inOwn = everywhere.filter(({ id }) => id === (asked ?? chain));
		const found = inOwn.length > 0 || asked ? inOwn : everywhere;
		if (found.length === 0) return undefined;
		// Close up there is room for one copy: the one that is nearest.
		const awayOf = ({ middle }: { middle: Vec }) =>
			length(less(middle, camera.at));
		const [one] = [...found].sort((a, b) => awayOf(a) - awayOf(b));
		const turnFor = (shown: typeof found) =>
			turnTo(
				camera,
				places,
				shown.flatMap(({ own }) => own),
			);
		const { middle: target, room } = one;
		const isWhole = now.isWhole && !isFar;
		// Of what touches each other the atoms have to be told apart.
		const most = wanted ? AT_SITE : CLOSER;
		const isCloser = isAgain && closeUp(room, fit, most) >= MORE * fit.scale;
		// While all of the model is in view it stays so: it is only turned, and made smaller where it has less room then.
		if (isWhole && !isCloser) {
			const next = { ...camera, turn: turnFor(found) };
			const isIn = found.every(({ own }) =>
				own.every((i) => isOnPane(next, middles[i])),
			);
			const isTurned = between(camera.turn, next.turn).angle > 0.01;
			if (!isIn) goesToAll(next.turn);
			else if (!isAgain || isTurned) goes({ camera: next, isWhole });
			const isDone = !isIn || !isAgain || isTurned;
			return { did: isDone && DID.turned, chain: asked, isDone };
		}
		const asLarge = isFar ? CLOSER : camera.scale;
		// It needs all the room that there is, and then it is seen with all of the model.
		if (!isWhole && room <= fit.scale) {
			const isDone =
				!now.isWhole || between(camera.turn, turnFor([one])).angle > 0.01;
			goesToAll(turnFor([one]));
			return { did: isDone && DID.turned, chain: asked, isDone };
		}
		const near = isWhole
			? closeUp(room, fit, most)
			: Math.max(fit.scale, Math.min(asLarge, room));
		const next = heldTo(
			{ turn: turnFor([one]), scale: near, at: target },
			centre,
			radius,
		);
		const isDone =
			between(camera.turn, next.turn).angle > 0.01 ||
			Math.abs(next.scale / camera.scale - 1) > 0.01 ||
			length(less(next.at, camera.at)) * camera.scale > 2;
		if (isDone) goes({ camera: next });
		return {
			did: isDone && (isWhole ? DID.closer : DID.turned),
			chain: copies.length > 1 ? one.id : undefined,
			isDone,
		};
	};
	/**
	 * What is measured from a ligand is seen with it, in the copy where that is; and of two copies each has one end. What stands in the place
	 * of the bases is seen in their place, and another copy that has them is not.
	 */
	const besideThose = (ranges: readonly Range[]) => {
		const instead = site && file.insteadIn(ranges, site);
		if (instead !== undefined) return { chain: instead, residues: others };
		const measured = measures.find(({ from }) => {
			const position = positions[from.residue];
			return position !== undefined && has(ranges, position);
		});
		if (!measured || !(site || ends)) return undefined;
		const chain = file.copyOf(measured.from.residue);
		const at = copies.find(({ id }) => id === chain)?.at;
		return {
			chain,
			residues: ends ?? [
				...positionsIn(ranges).flatMap((position) => at?.get(position) ?? []),
				...others,
			],
		};
	};
	/** Closer to them; and from where they are seen already on to the next copy that has something of them. */
	const turnsOn = (
		ranges: readonly Range[],
		beside: ReturnType<typeof besideThose>,
		isAgain = true,
		asked?: string,
	) => {
		const first = turnsTo(
			{ ranges, chain: asked ?? beside?.chain, isAgain },
			beside,
		);
		const those = copies
			.filter(
				({ id, at }) =>
					(!beside || id === beside.chain) &&
					positionsIn(ranges).some((one) => at.has(one)),
			)
			.map(({ id }) => id);
		const after = those[(those.indexOf(first?.chain ?? "") + 1) % those.length];
		return first?.chain !== undefined &&
			!first.isDone &&
			after !== undefined &&
			after !== first.chain
			? turnsTo({ ranges, chain: after, isAgain: true })
			: first;
	};
	/** To what is selected, or to the base that the keyboard is on where that is nothing: only turned to it, or also closer. */
	const turnsToSelected = (isAgain = true, asked?: string) => {
		const { cursor } = picked;
		const isBase = picked.ranges.length === 0;
		if (isBase && site && others.length > 0) return comesInto(site);
		const ranges = isBase ? [cursor] : picked.ranges;
		const what = isBase
			? `${sequence[cursor[0] - 1]}${cursor[0]}`
			: "the selection";
		const beside = isBase ? undefined : besideThose(ranges);
		const now = turnsOn(ranges, beside, isAgain, asked);
		if (!now)
			return onSay(
				isBase ? file.noneText(cursor[0]) : file.nothingText(ranges),
			);
		onReturn();
		const did = now.did ? `${now.did} ${what}` : `${begun(what)} is in view`;
		// Where nothing has moved nobody sees that the key was heard.
		const tells = now.did ? onTell : onSay;
		if (now.chain === undefined) return tells(did);
		onChain(now.chain, "led");
		tells(`${did} in ${chainText(now.chain)}`);
	};

	/** Close up it goes with the cursor, but never turns for it. */
	const follows = useEffectEvent(() => {
		const camera = stops()?.camera;
		if (!own || !camera || !size || isTable) return;
		const near = cursorsAt().map((residue) => middles[residue]);
		// The whole of its ring stays in the pane, where there is room for it.
		const next = inSight(camera, size, radius, near, (scale) =>
			Math.max(EDGE, cursorAround(scale) + FREE),
		);
		if (next !== camera) goes({ camera: heldTo(next, centre, radius) });
		aim.current = "cursor";
	});
	/** In the table the person may have gone on from what the picture shows: it follows once the keyboard is in it again. */
	const wasTable = useRef(isTable);
	useEffect(() => {
		if (isTable) wasTable.current = true;
		else if (withCursor && wasTable.current) {
			wasTable.current = false;
			follows();
		}
	}, [isTable, withCursor]);
	const follower = useRef(picked.cursor);
	const answered = useRef(sought);
	useEffect(() => {
		if (follower.current === picked.cursor) return;
		follower.current = picked.cursor;
		// Where something was asked for the cursor goes there too, and is seen with it.
		if (withCursor && answered.current === sought) follows();
	}, [picked.cursor, withCursor, sought]);
	const turnsAgain = useEffectEvent((asked: Sought, isWithSite: unknown) =>
		asked.isNext
			? turnsOn(asked.ranges, besideThose(asked.ranges))
			: turnsTo(asked, isWithSite ? besideThose(asked.ranges) : undefined),
	);
	const leadsInto = useEffectEvent((site: Site) => comesTo(site));
	const leads = useEffectEvent(onLed);
	useEffect(() => {
		if (answered.current === sought) return;
		answered.current = sought;
		if (sought?.site && sought.ranges.length === 0)
			return leadsInto(sought.site);
		const now = sought && turnsAgain(sought, sought.site);
		// Close up it is one copy that is seen, whether it was asked for or not.
		if (now?.chain !== undefined && now.chain !== sought?.chain)
			leads(now.chain);
	}, [sought]);

	// ---- The pointer ----
	const drag = useRef<{
		x: number;
		y: number;
		camera: Camera;
		isMoved: boolean;
		isShift: boolean;
		/** What was written there: the name of the base that the keyboard is on goes as soon as a button is down. */
		word?: { names: Named };
	}>(undefined);
	/**
	 * The words that stood there before the last change, and when that was: a press that ends the turn of the keyboard takes its word away
	 * before it is told here.
	 */
	const gone = useRef<{ words: readonly PressedWord[]; at: number }>(undefined);
	/** Where a word was pressed the last time. */
	const wordPress = useRef<{ x: number; y: number; names: Named }>(undefined);
	/** The button went down for the second time of a double click. */
	const isSecond = useRef(false);
	/** A second press there is meant for the word too, which may have gone to another place by then. */
	const isOnPressed = ({
		clientX: x,
		clientY: y,
	}: {
		clientX: number;
		clientY: number;
	}) => {
		const { current: last } = wordPress;
		return (
			last !== undefined &&
			isSecond.current &&
			Math.hypot(x - last.x, y - last.y) < CLICK
		);
	};
	const [isDragged, setDragged] = useState(false);
	const isMod = (event: { metaKey: boolean; ctrlKey: boolean }) =>
		detectPlatform() === "mac" ? event.metaKey : event.ctrlKey;
	const pointOf = (event: { clientX: number; clientY: number }) => {
		const box = pane.current?.getBoundingClientRect();
		return {
			x: event.clientX - (box?.left ?? 0),
			y: event.clientY - (box?.top ?? 0),
		};
	};
	const residueAt = (event: { clientX: number; clientY: number }) => {
		const { x, y } = pointOf(event);
		return stage.current?.at(x, y, REACH);
	};
	/** The name that the pointer is on. */
	const [over, setOver] = useState<string>();
	const wordUnder = (event: { clientX: number; clientY: number }) => {
		const at = pointOf(event);
		return written.find((word) => isOnWord(word, at));
	};
	const presses = (names: Named, isBeside: boolean) => {
		if ("other" in names)
			return onSite(file.siteOf(names.other, names.count), isBeside, CENTRES);
		const { ranges, chain, isChain } = names;
		const cursor: Range = [ranges[0][0], ranges[0][0]];
		if (isChain && !isBeside) return onLead({ cursor, ranges, chain });
		onChain(chain, isBeside ? "beside" : undefined);
		onPick(
			taken(picked, isBeside ? [...picked.ranges, ...ranges] : ranges, cursor),
			"pointer",
		);
	};
	/** What a word tells is told. */
	const isTold = useRef(false);
	const overAtom = useRef<string>(undefined);
	const hovers = (residue: number | undefined, atom?: string) => {
		if (residue === under && atom === overAtom.current && !isTold.current)
			return;
		isTold.current = false;
		overAtom.current = atom;
		setUnder(residue);
		if (residue === undefined) return onHover({});
		const position = positions[residue];
		onHover({
			position,
			part: position === undefined ? undefined : partAt(elements, position),
			place: file.placeOf(residue, atom),
		});
	};
	/** Which atom the pointer is on, of what is drawn atom by atom and has more than one. */
	const atomAt = (
		residue: number,
		event: { clientX: number; clientY: number },
	) => {
		const { atoms, kind } = residues[residue];
		const isByAtoms =
			isDetailed ||
			close.has(residue) ||
			(kind === "other" && positions[residue] === undefined);
		if (!camera || !size || !isByAtoms || atoms.length < 2) return undefined;
		return atomSeen(atoms, pointOf(event), (place) =>
			onPane(camera, size, radius, place),
		)?.name;
	};
	const hoversAt = (event: { clientX: number; clientY: number }) => {
		const residue = residueAt(event);
		hovers(residue, residue === undefined ? undefined : atomAt(residue, event));
	};
	const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
		const at = pointOf(event);
		const word =
			gone.current && gone.current.at >= event.timeStamp
				? gone.current.words.find((one) => isOnWord(one, at))
				: wordUnder(event);
		const camera = event.button > 2 ? undefined : stops()?.camera;
		if (!camera) return;
		// Whoever looks round with the pointer after the table has gone on from there.
		wasTable.current = false;
		event.currentTarget.setPointerCapture(event.pointerId);
		drag.current = {
			x: event.clientX,
			y: event.clientY,
			camera,
			isMoved: false,
			isShift: event.shiftKey || event.button !== 0,
			word,
		};
	};
	/** Where the pointer lies over the model. */
	const rests = useRef<{ clientX: number; clientY: number }>(undefined);
	const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
		const from = drag.current;
		rests.current = { clientX: event.clientX, clientY: event.clientY };
		if (!from) {
			const word = wordUnder(event);
			setOver(word?.key);
			// A name tells of what it names, and not of what it happens to lie on.
			if (!word) return hoversAt(event);
			const { names, tells } = word;
			if (tells) {
				if (over === word.key) return;
				hovers(undefined);
				isTold.current = true;
				return onHover({ place: tells });
			}
			if ("other" in names) return hovers(names.other);
			const at = copies.find(({ id }) => id === (names.chain ?? id))?.at;
			return hovers(
				word.position === undefined ? undefined : at?.get(word.position),
			);
		}
		const right = event.clientX - from.x;
		const down = event.clientY - from.y;
		if (!from.isMoved && Math.hypot(right, down) < CLICK) return;
		from.isMoved = true;
		setDragged(true);
		setOver(undefined);
		hovers(undefined);
		if (from.isShift) {
			aim.current = "middle";
			return looks(held(shifted(from.camera, right, down)));
		}
		const camera = aimed(from.camera);
		if (camera !== from.camera) {
			from.camera = camera;
			looks(camera);
		}
		const far = Math.hypot(right, down);
		setTurn(
			turned(from.camera, [down, right, 0], (far / HALF_TURN) * Math.PI).turn,
		);
	};
	const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
		const from = drag.current;
		drag.current = undefined;
		setDragged(false);
		if (!from || from.isMoved || event.button !== 0) return;
		if (isOnPressed(event)) return;
		// The first click may have brought a name to where the second one is: that one is meant for the model as well.
		const isOnModel = isSecond.current && !wordPress.current;
		wordPress.current = undefined;
		if (from.word && !isOnModel) {
			const { clientX: x, clientY: y } = event;
			const { names } = from.word;
			wordPress.current = { x, y, names };
			return presses(from.word.names, isMod(event) || event.shiftKey);
		}
		const residue = residueAt(event);
		if (residue === undefined) return;
		const position = positions[residue];
		const isBeside = isMod(event) || event.shiftKey;
		if (position === undefined)
			return onSite(file.siteOf(residue), isBeside, CENTRES);
		// Of two bases in two copies this one is taken out, and the other stays where it is.
		const other =
			isMod(event) && ends?.includes(residue)
				? spots[1 - ends.indexOf(residue)]
				: undefined;
		if (other) return onStays(other);
		const copy = file.hasChains ? file.copyOf(residue) : undefined;
		onChain(copy, isBeside ? "beside" : undefined);
		const at: Range = [position, position];
		// Of another copy it is not what the person has selected: it is added.
		if (
			isMod(event) &&
			(ends || (main !== undefined && main !== copy)) &&
			has(picked.ranges, position)
		)
			return onPick(
				// A third one makes no distance any more.
				{ ...picked, cursor: at, ...(ends && { ranges: [...picked.ranges] }) },
				"pointer",
			);
		onPick(
			isMod(event)
				? toggled(picked, at)
				: event.shiftKey
					? stretchedTo(picked, position)
					: pickedAlone(at),
			"pointer",
		);
	};
	/** With the pointer: what it is on stays there, and is what the model turns about from then on. */
	const zoomsAt = (
		factor: number,
		event: { clientX: number; clientY: number },
	) => {
		const camera = stops()?.camera;
		const residue = factor > 1 ? residueAt(event) : undefined;
		if (!camera) return;
		wasTable.current = false;
		if (factor > 1)
			aim.current =
				residue === undefined
					? "middle"
					: positions[residue] === undefined
						? "other"
						: "there";
		zoom(
			factor,
			pointOf(event),
			residue === undefined
				? camera
				: aimedAt(camera, radius, middles[residue]),
		);
	};
	/** What is not the record is looked at in the middle, and from near. */
	const comesTo = (site: Site) => {
		const now = stops();
		const all = file.whereIs(site);
		if (!now || !size || all.length === 0) return;
		// What comes to lie under the pointer then is not what the person has asked about.
		rests.current = undefined;
		hovers(undefined);
		const { middle, room } = roomFor(all, size);
		const turn = turnTo(now.camera, places, all);
		aim.current = "other";
		const near = Math.max(now.camera.scale, Math.min(AT_SITE, room));
		// From one to another it is the way between them that is asked for: both ends are seen, however close the person was.
		const scale = site.parts ? Math.min(near, room) : near;
		if (site.parts && fit && scale <= fit.scale) return goesToAll(turn);
		goes({ camera: { turn, at: middle, scale } });
	};
	const comesInto = (site: Site) => {
		comesTo(site);
		onSay(`${file.siteText(site)} · in the middle now`);
	};
	const onWheel = useEffectEvent((event: WheelEvent) => {
		event.preventDefault();
		const lines = event.deltaMode === 1 ? 16 : 1;
		zoomsAt(
			Math.exp(
				-Math.max(-60, Math.min(60, event.deltaY * lines)) *
					(event.ctrlKey && Math.abs(event.deltaY) < 10 ? 0.01 : 0.004),
			),
			event,
		);
	});
	const pinched = useRef(1);
	const onPinch = useEffectEvent((event: Event) => {
		event.preventDefault();
		const { scale, clientX, clientY } = event as Event & {
			scale: number;
			clientX: number;
			clientY: number;
		};
		if (event.type === "gesturestart") pinched.current = 1;
		zoomsAt(scale / pinched.current, { clientX, clientY });
		pinched.current = scale;
	});
	useEffect(() => {
		const at = surface.current;
		if (!at) return;
		const wheel = (event: WheelEvent) => onWheel(event);
		const pinch = (event: Event) => onPinch(event);
		at.addEventListener("wheel", wheel, { passive: false });
		at.addEventListener("gesturestart", pinch);
		at.addEventListener("gesturechange", pinch);
		return () => {
			at.removeEventListener("wheel", wheel);
			at.removeEventListener("gesturestart", pinch);
			at.removeEventListener("gesturechange", pinch);
		};
	}, []);

	// ---- The keys ----
	const onKeyDown = (event: KeyboardEvent<HTMLElement>, key = event.key) => {
		const { altKey, ctrlKey, metaKey, shiftKey } = event;
		if (event.nativeEvent.isComposing) return;
		// A key that is held down led here, or has selected what it can.
		if (event.repeat && (key === " " || key === "Enter"))
			return event.preventDefault();
		if (altKey) {
			if (!(key in TURN) || ctrlKey || metaKey) return;
			event.preventDefault();
			const to = key as keyof typeof TURN;
			return shiftKey ? movesBy(to) : turnsBy(to);
		}
		if (isMod(event) && !shiftKey && key.toLowerCase() === "a") {
			event.preventDefault();
			return onPick(everything(picked, { sequence }), "key");
		}
		if (ctrlKey || metaKey) return;
		const looksWith: Record<string, (() => void) | undefined> = {
			"+": () => zoomsBy(1.25),
			"=": () => zoomsBy(1.25),
			"-": () => zoomsBy(0.8),
			"0": showsAll,
			t: turnsToSelected,
			T: turnsToSelected,
		};
		const does =
			key === "g" || key === "G"
				? onGoTo
				: isTable
					? undefined
					: looksWith[key];
		if (does) {
			event.preventDefault();
			return does();
		}
		const [from, to] = picked.cursor;
		const isIn = picked.ranges.some(([a, b]) => a <= from && to <= b);
		// In this copy it is not what the person has selected: it is added.
		if (key === " " && isIn && main && chain && chain !== main) {
			event.preventDefault();
			onChain(chain, "beside");
			return onTell(`Selected in ${chainsText([main, chain].sort())}`);
		}
		const result = pressed(picked, { key, shiftKey }, facts);
		if (!result) return;
		event.preventDefault();
		if ("why" in result) onSay(result.why);
		else onPick(result.now, "key");
	};

	// ---- What is written on it ----
	const placeOf = (residue: number | undefined, seenFrom = camera) =>
		residue === undefined || !seenFrom || !size
			? undefined
			: onPane(seenFrom, size, radius, middles[residue]);
	/** In every copy, or in the one that the person is on; of a run, its first base that is there. */
	const cursorsIn = (camera: Camera | undefined) =>
		copies.map(({ id, at }) => {
			if (chain !== undefined && id !== chain) return undefined;
			const [from, to] = picked.cursor;
			let position = from;
			while (position < to && !at.has(position)) position++;
			return placeOf(at.get(position), camera);
		});
	const cursors = withCursor ? cursorsIn(camera) : [];
	const isUnderRing = (box: Box, rings: typeof cursors) =>
		rings.some(
			(ring) => ring && isInCircle(box, ring, cursorAround(ring.scale)),
		);
	/** The base that the keyboard is on has its name, or nobody would know which of all it is. */
	const named =
		withCursor && picked.cursor[0] === picked.cursor[1]
			? picked.cursor[0]
			: undefined;
	/** So close there is room for the name of every base. */
	const isNear = camera !== undefined && camera.scale > 2 * CLOSE;
	/** The name of what is selected and is not the record. */
	const isOwn = useCallback(
		({ names }: Label) => "other" in names && others.includes(names.other),
		[others],
	);
	/** The bases at the end of a line that is too short for what stands on it, which would name them. */
	const untold = measures
		.filter(
			({ from, far }) =>
				positions[from.residue] !== undefined &&
				(!camera || far * camera.scale < TOLD),
		)
		.map(({ from }) => from.residue)
		.join(" ");
	const labels = useMemo(() => {
		const all = labelsOf(
			file,
			sequence,
			picked.ranges,
			withNames,
			named === undefined ? undefined : { position: named, chain },
			isNear,
			main,
			untold ? untold.split(" ").map(Number) : [],
		);
		// The name that was pressed stays under the pointer, whatever else is named then.
		return [...all.filter(isOwn), ...all.filter((one) => !isOwn(one))];
	}, [
		file,
		sequence,
		picked.ranges,
		withNames,
		named,
		chain,
		isNear,
		main,
		untold,
		isOwn,
	]);
	/** Which of its places a word leads to and which way it stands; none where something stands before all of them. */
	const [ways, setWays] = useState<
		ReadonlyMap<string, { spot: Spot; way?: Way } | undefined>
	>(new Map());
	const wordAt = (
		{ key, position, text, names, tells, isSmall }: Label,
		spot: Spot,
		{ camera, size }: { camera: Camera; size: Size },
		rings: typeof cursors,
	): Wanted & Pick<Label, "position" | "names" | "tells"> => {
		if (
			position !== undefined &&
			position === named &&
			spot.residue !== undefined
		) {
			// Its name stands beside the ring.
			const at = onPane(camera, size, radius, middles[spot.residue]);
			const from = onPane(
				camera,
				size,
				radius,
				trunkOf(residues, spot.residue),
			);
			return {
				key,
				position,
				names,
				tells,
				text,
				at,
				from,
				away: cursorAround(at.scale) + 1,
				isBeside: true,
			};
		}
		const at = onPane(camera, size, radius, spot.at);
		const alongOf = ({ along }: Spot) =>
			along && {
				from: onPane(camera, size, radius, along[0]),
				to: onPane(camera, size, radius, along[1]),
			};
		/** Beside the line that it is written at, and not along it. */
		const across = () => {
			const line = alongOf(spot);
			if (!line) return undefined;
			const { from: a, to: b } = line;
			const [right, down] = [a.y - b.y, b.x - a.x];
			const isOut =
				right * (at.x - size.width / 2) + down * (at.y - size.height / 2) > 0;
			return isOut
				? { x: at.x - right, y: at.y - down }
				: { x: at.x + right, y: at.y + down };
		};
		return {
			key,
			position,
			names,
			tells,
			text,
			at,
			from: spot.from ? onPane(camera, size, radius, spot.from) : across(),
			clearOf: alongOf(spot),
			away: spot.thick * at.scale,
			// A small molecule is all covered by its name.
			isBeside: isSmall || isUnderRing(boxOf(at, text), rings),
		};
	};
	/** The words in the corner and the buttons beside them, over which no names are written: a button would take the click. */
	const corners = useRef<HTMLDivElement>(null);
	const [corner, setTaken] = useState<readonly Box[]>([]);
	const moves = useRef<HTMLDivElement>(null);
	const [buttons, setButtons] = useState({ width: 0, height: 0 });
	useLayoutEffect(() => {
		const at = moves.current;
		// A table has none of them.
		if (at && !isTable)
			setButtons({ width: at.offsetWidth, height: at.offsetHeight });
	}, [isTable]);
	useLayoutEffect(() => {
		const at = corners.current;
		if (!at) return;
		const inside = [...at.children].filter((one) => one instanceof HTMLElement);
		const measure = () =>
			setTaken(
				inside.map((one) => ({
					x: INSET + one.offsetLeft,
					// From the lower edge of the pane, which changes on its own.
					y: one.offsetTop - at.offsetHeight - INSET,
					width: one.offsetWidth,
					height: one.offsetHeight,
				})),
			);
		measure();
		const watches = new ResizeObserver(measure);
		for (const one of [at, ...inside]) watches.observe(one);
		return () => watches.disconnect();
	}, []);
	/** These words where they stood last, until they are placed anew. */
	const wordsOf = (those: readonly Label[]) =>
		those.flatMap((label) => {
			const known = ways.has(label.key)
				? ways.get(label.key)
				: label.unless === undefined
					? { spot: label.spots[0], way: undefined }
					: undefined;
			return known && camera && size
				? [
						{
							...wordAt(label, known.spot, { camera, size }, cursors),
							way: known.way,
						},
					]
				: [];
		});
	const cornerBoxes = size
		? [
				...corner.map((box) => ({ ...box, y: size.height + box.y })),
				{ ...buttons, x: size.width - INSET - buttons.width, y: INSET },
			]
		: [];
	/** Each distance as a line between its two atoms, with its length on it where there is room: not over the name of what is selected. */
	const lines: { key: string; a: At; b: At; text: string; box?: Box }[] = [];
	const names = placedLabels(
		wordsOf(labels.filter(isOwn)),
		size,
		undefined,
		cornerBoxes,
	).map((word) => boxOf(word, word.text));
	/** What was asked for has the first choice: of what touches the readout tells the distances, too. */
	const [asked, touching] = [true, false].map((isFar) =>
		measures.filter(({ far }) => far > TOUCHING === isFar),
	);
	if (camera && size)
		for (const measure of [...asked, ...touching]) {
			const { from, to, far } = measure;
			const [a, b] = [from, to].map(({ at }) =>
				onPane(camera, size, radius, at),
			);
			const text = file.measureText(measure);
			const taken = lines.flatMap(({ box }) => box ?? []);
			// Of a line that is a dot only the readout tells how long it is, until the person comes closer.
			const box =
				far * camera.scale < TOLD
					? undefined
					: (boxOnLine(a, b, text, [...taken, ...names]) ??
						boxOnLine(a, b, text, taken));
			const key = [from, to].map(({ residue, atom }) => `${residue} ${atom}`);
			lines.push({ key: key.join(" "), a, b, text, box });
		}
	const kept = [...lines.flatMap(({ box }) => box ?? []), ...cornerBoxes];
	/** From where the model was seen when the words were placed last. */
	const settledAt = useRef<Camera>(undefined);
	const settles = useEffectEvent(() => {
		const at = stage.current;
		if (!at || !camera || !size || !tones) return;
		const isSeen = ({ at: place, seen = place, residue }: Spot) => {
			if (residue === undefined) return true;
			const { x, y } = onPane(camera, size, radius, seen);
			return at.at(x, y, 3) === residue;
		};
		const chosen = new Map<string, Spot | undefined>();
		const outOf = ({ at }: Spot) => {
			const { x, y } = onPane(camera, size, radius, at);
			return Math.hypot(x - size.width / 2, y - size.height / 2);
		};
		for (const { key, unless, position, spots } of labels) {
			// The ring of the keyboard is seen also where its base is not, and it has a name.
			if (unless === undefined)
				chosen.set(
					key,
					spots.find(isSeen) ??
						(position !== undefined && position === named
							? spots[0]
							: undefined),
				);
			else if (chosen.get(unless)) chosen.set(key, undefined);
			else
				chosen.set(
					key,
					[...spots].sort((a, b) => outOf(a) - outOf(b)).find(isSeen),
				);
		}
		const isStill = settledAt.current === camera;
		settledAt.current = camera;
		const words = labels.flatMap((label) => {
			const spot = chosen.get(label.key);
			if (!spot) return [];
			const word = wordAt(label, spot, { camera, size }, cursors);
			// The name that was pressed does not go to a better place then, away from the pointer.
			const stands = isStill && isOwn(label) && ways.get(label.key)?.way;
			return [stands ? { ...word, way: stands } : word];
		});
		const covered = at.coveredFrom({ camera, size, radius, tones });
		/** Neither on the model nor under the ring of the keyboard, which would make another number of it. */
		const costIn = (box: Box) =>
			covered(box) + (isUnderRing(box, cursors) ? 1 : 0);
		const placed = new Map(
			placedLabels(words, size, costIn, kept).map(({ key, way }) => [key, way]),
		);
		setWays(
			new Map(
				[...chosen].map(([key, spot]) => [
					key,
					spot && { spot, way: placed.get(key) },
				]),
			),
		);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever one of these has changed the words are placed anew
	useEffect(() => {
		if (state !== "ready" || isTable) return;
		// As they were, until the model stands still: words must not come and go while it is turned.
		const timer = setTimeout(() => settles(), 120);
		return () => clearTimeout(timer);
	}, [state, camera, size, corner, labels, isTable, shape]);
	const written = placedLabels(wordsOf(labels), size, undefined, kept);
	const stood = useRef<readonly PressedWord[]>(written);
	useLayoutEffect(() => {
		gone.current = { words: stood.current, at: performance.now() };
		stood.current = written;
	});
	const isLastCopy =
		parts.filter(({ key, copy }) => copy !== undefined && !hidden.has(key))
			.length === 1;
	const describedBy = useId();
	// What is hidden may have been all that was in the pane.
	const bringsBack = useEffectEvent(() => {
		if (!own || !camera || !size) return;
		if (!middles.some((middle) => isOnPane(camera, middle))) goesToAll(turn);
	});
	const had = useRef(linked);
	useEffect(() => {
		if (had.current === linked) return;
		had.current = linked;
		bringsBack();
	}, [linked]);
	const pointing = usePointing();
	/** The model has moved under a pointer that lies still; under one that the person has left for the keys there is nothing. */
	const hoversAgain = useEffectEvent(() => {
		if (!rests.current || drag.current) return;
		if (pointing.isPointing) hoversAt(rests.current);
		else hovers(undefined);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: once it stands still, seen from elsewhere
	useEffect(() => {
		if (!pointing.isPointing) return hoversAgain();
		const timer = setTimeout(() => hoversAgain(), 120);
		return () => clearTimeout(timer);
	}, [camera, shape, isDragged, pointing.isPointing]);
	const menu = useChosen(() => onChosen(!pointing.isPointing));
	return (
		<section
			ref={root}
			aria-label="3D model"
			{...pointing.handlers}
			className="group/pane @container/pane relative flex min-h-0 min-w-0 flex-col overflow-clip rounded-2xl bg-ink [--ground:var(--ink)] forced-colors:[--chalk:CanvasText] forced-colors:[--ground:Canvas] forced-colors:[--line-2:CanvasText] forced-colors:[--outline:CanvasText] forced-colors:[--quiet:CanvasText] forced-colors:[--ring:Highlight]"
		>
			<div
				className={cn(
					"flex min-h-11 items-center gap-0.5 py-1 pr-2 pl-4",
					parts.length > 1 && "@max-[26rem]/pane:pl-1.5",
				)}
			>
				<h3
					className={cn(
						"text-base font-semibold",
						// Its two menus need the room, and say what this is.
						parts.length > 1 && "@max-[26rem]/pane:sr-only",
					)}
				>
					3D
				</h3>
				<div
					className={cn(
						"mr-auto flex min-w-0 flex-wrap",
						parts.length > 1 && "@max-[26rem]/pane:[&_svg]:hidden",
					)}
				>
					<DropdownMenu
						label="Shown as"
						onCloseAutoFocus={menu.onCloseAutoFocus}
						entries={(Object.keys(FORMS) as Form[]).map((one) => ({
							type: "radio",
							id: one,
							label: FORMS[one],
							checked: one === (isTable ? "table" : form),
							unavailable:
								one !== "table" && state === "without"
									? "This window cannot draw in 3D"
									: one === "sticks"
										? file.noSticks
										: undefined,
							onSelect: () => {
								menu.chooses();
								onForm(one);
								onTell(`Shown as: ${FORMS[one]}`);
							},
						}))}
					>
						<Button
							variant="ghost"
							size="sm"
							aria-label={`Shown as: ${FORMS[isTable ? "table" : form]}`}
							className="text-quiet"
						>
							{FORMS[isTable ? "table" : form]}
							<ChevronDown aria-hidden />
						</Button>
					</DropdownMenu>
					{parts.length > 1 && (
						<DropdownMenu
							label="Parts of the file"
							onCloseAutoFocus={menu.onCloseAutoFocus}
							entries={[
								...parts.map(
									({ key, text, what, copy }): MenuEntry => ({
										type: "check",
										id: key,
										label: text,
										mark: what,
										checked: !hidden.has(key),
										staysOpen: true,
										unavailable:
											copy !== undefined && isLastCopy && !hidden.has(key)
												? `One copy of ${name} stays`
												: undefined,
										onCheckedChange: (isShown) => {
											const now = new Set(hidden);
											if (isShown) now.delete(key);
											else now.add(key);
											// The residues have other numbers then.
											hovers(undefined);
											onHide(now);
										},
									}),
								),
								{ type: "separator", id: "all or one" },
								{
									id: "only",
									label: `Only ${name}`,
									onSelect: () => {
										menu.chooses();
										onHide(
											new Set(
												parts
													.filter(({ copy }) => copy === undefined)
													.map(({ key }) => key),
											),
										);
										onTell(`Only ${name} is shown`);
									},
								},
								{
									id: "all",
									label: "Everything",
									onSelect: () => {
										menu.chooses();
										onHide(new Set());
										onTell("Everything in the file is shown");
									},
								},
							]}
						>
							<Button variant="ghost" size="sm" className="text-quiet">
								{hidden.size > 0 ? (
									<span>
										<span className="@max-[26rem]/pane:sr-only">Parts · </span>
										{hidden.size} hidden
									</span>
								) : (
									"Parts"
								)}
								<ChevronDown aria-hidden />
							</Button>
						</DropdownMenu>
					)}
				</div>
				{!isTable && (
					<>
						<Tool label="Zoom out" onClick={() => zoomsBy(0.8)}>
							<Minus aria-hidden />
						</Tool>
						<Tool label="Zoom in" onClick={() => zoomsBy(1.25)}>
							<Plus aria-hidden />
						</Tool>
						<Button variant="ghost" size="sm" onClick={showsAll}>
							Fit
						</Button>
						<Button
							variant="ghost"
							size="sm"
							aria-pressed={withNames}
							className="aria-pressed:bg-select-wash aria-pressed:text-chalk aria-pressed:shadow-[inset_0_0_0_1px_var(--outline)] forced-colors:aria-pressed:outline-1"
							onClick={() => setWithNames((on) => !on)}
						>
							Labels
						</Button>
					</>
				)}
			</div>
			<div ref={pane} className="relative min-h-0 flex-1">
				<div
					ref={surface}
					data-slot="model-drawing"
					data-where={where}
					role="application"
					aria-roledescription="3D model"
					aria-label={`${name}, 3D model`}
					aria-describedby={describedBy}
					// biome-ignore lint/a11y/noNoninteractiveTabindex: it has keys of its own, as an application has
					tabIndex={0}
					onPointerDown={onPointerDown}
					onMouseDown={({ detail }) => {
						isSecond.current = detail > 1;
					}}
					onPointerMove={onPointerMove}
					onPointerUp={onPointerUp}
					onPointerCancel={() => {
						drag.current = undefined;
						setDragged(false);
					}}
					onPointerLeave={() => {
						rests.current = undefined;
						setOver(undefined);
						hovers(undefined);
					}}
					onContextMenu={(event) => event.preventDefault()}
					onDoubleClick={(event) => {
						if (isOnPressed(event)) {
							const names = wordPress.current?.names;
							return (
								names &&
								"other" in names &&
								comesInto(file.siteOf(names.other, names.count))
							);
						}
						const residue = residueAt(event);
						if (residue === undefined) return;
						const position = positions[residue];
						if (position === undefined) return comesInto(file.siteOf(residue));
						const { ranges } = partAt(elements, position);
						if (ranges.length === 0) return;
						const isBeside = isMod(event) || event.shiftKey;
						onPick(
							taken(picked, isBeside ? [...picked.ranges, ...ranges] : ranges, [
								position,
								position,
							]),
							"double",
						);
					}}
					onKeyDown={(event) => onKeyDown(event)}
					className={cn(
						"focus-inside absolute inset-0 size-full touch-none select-none rounded-xl",
						isTable && "invisible",
						isDragged
							? "cursor-grabbing"
							: over
								? "cursor-pointer"
								: "cursor-grab",
					)}
				>
					<div ref={paper} aria-hidden className="size-full" />
				</div>
				{residues.length === 0 && !isTable && (
					<p className="pointer-events-none absolute inset-0 grid place-content-center text-quiet">
						{hidden.size > 0
							? "Every part of the file is hidden"
							: "There is nothing in this model"}
					</p>
				)}
				{isTable && (
					<ResidueTable
						structured={structured}
						file={file}
						picked={picked}
						sought={sought}
						onPick={onPick}
						chain={chain}
						meant={meant}
						onChain={onChain}
						site={site}
						onSite={onSite}
						onAside={onAside}
						onKeyDown={onKeyDown}
						onSay={onSay}
						onTell={onTell}
						track={track}
						withCursor={withRow}
						told={notes
							.filter(({ isFar }) => isFar)
							.map(({ text }) => text)
							.join("; ")}
						description={description}
					/>
				)}
				{camera && state === "ready" && !isTable && (
					<svg
						aria-hidden
						className="pointer-events-none absolute inset-0 size-full"
					>
						{size &&
							file.gaps.map(({ from, to }) => {
								const [a, b] = acrossOf(residues, from, to).map((place) =>
									onPane(camera, size, radius, place),
								);
								return (
									<line
										key={from}
										data-slot="gap"
										x1={a.x}
										y1={a.y}
										x2={b.x}
										y2={b.y}
										className="stroke-quiet"
										strokeWidth="1.5"
										strokeDasharray="2 4"
										strokeLinecap="round"
									/>
								);
							})}
						{lines.map(({ a, b }, i) => (
							<g
								// biome-ignore lint/suspicious/noArrayIndexKey: they have no other name, and nothing of their own to keep
								key={i}
								data-slot="measure"
							>
								<line
									x1={a.x}
									y1={a.y}
									x2={b.x}
									y2={b.y}
									stroke="var(--ground)"
									strokeWidth="4"
								/>
								<line
									x1={a.x}
									y1={a.y}
									x2={b.x}
									y2={b.y}
									className="stroke-chalk"
									strokeWidth="1.5"
									strokeDasharray="5 3"
								/>
							</g>
						))}
						{written.map(({ key, text, x, y, line, ...word }) => {
							const { position } = word;
							const isPicked =
								position !== undefined &&
								has(picked.ranges, position) &&
								(main === undefined ||
									("ranges" in word.names && word.names.chain === main));
							return (
								<g key={key}>
									{line && (
										<path
											d={`M${line[0].x} ${line[0].y}L${line[1].x} ${line[1].y}`}
											className={isPicked ? "stroke-chalk" : "stroke-quiet"}
										/>
									)}
									<text
										data-label={position ?? text}
										data-over={key === over || undefined}
										x={x}
										y={y + 4}
										textAnchor="middle"
										className={cn(
											"text-xs tabular-nums",
											isPicked || position === named || key === over
												? "fill-chalk"
												: "fill-quiet",
											isPicked && "font-medium",
										)}
										stroke="var(--ground)"
										strokeWidth="4"
										paintOrder="stroke"
									>
										{text}
									</text>
								</g>
							);
						})}
						{under === undefined &&
							pointed?.position !== undefined &&
							copies.map(({ id, at }, i) => {
								const place = placeOf(at.get(pointed.position ?? 0));
								return (
									place && (
										<Pointed
											// biome-ignore lint/suspicious/noArrayIndexKey: two of them can have the same name, and none ever moves
											key={`${i} ${id}`}
											at={place}
											radius={cursorAround(place.scale)}
										/>
									)
								);
							})}
						{cursors.map(
							(place, i) =>
								place && (
									<Cursor
										// biome-ignore lint/suspicious/noArrayIndexKey: two of them can have the same name, and none ever moves
										key={`${i} ${copies[i].id}`}
										at={ONE}
										bases={[place]}
										unit={1}
										radius={cursorAround(place.scale)}
									/>
								),
						)}
						{/* Over the rings: one that goes through a number makes another number of it. */}
						{lines.map(
							({ key, text, box }) =>
								box && (
									<g key={key} data-slot="measured">
										<rect {...box} rx="4" fill="var(--ground)" />
										<text
											x={box.x + box.width / 2}
											y={box.y + box.height / 2 + 4}
											textAnchor="middle"
											className="fill-chalk text-xs font-medium tabular-nums"
										>
											{text}
										</text>
									</g>
								),
						)}
					</svg>
				)}
				<p id={describedBy} className="sr-only">
					{description}
				</p>
				<div
					ref={corners}
					className="pointer-events-none absolute inset-x-2 bottom-2 flex items-end"
				>
					{/* Beside the buttons and the words it is the model that is clicked. */}
					<div
						data-slot="corner"
						className="*:pointer-events-auto flex min-h-7 max-w-full flex-wrap items-center gap-2 text-sm"
					>
						{where !== "seen" && !isTable && (
							<Button
								size="sm"
								variant="secondary"
								className="bg-ink-2 shadow-card"
								onClick={({ detail }) => {
									// Only turned to: whoever looks at all of the model goes on doing so.
									turnsToSelected(where !== "behind");
									onChosen(detail === 0);
								}}
							>
								{where === "behind"
									? "Selection is behind · Turn to it"
									: "Selection is out of sight · Go to it"}
							</Button>
						)}
						{where === "seen" && nextCopy !== undefined && !isTable && (
							<Button
								size="sm"
								variant="secondary"
								className="bg-ink-2 shadow-card"
								onClick={({ detail }) => {
									turnsToSelected(true, nextCopy);
									onChosen(detail === 0);
								}}
							>
								{`${begun(isOnCopy ? chainText(chain) : chainsText(here))} · Go to ${chainText(nextCopy)}`}
							</Button>
						)}
						{where === "seen" && (canCome || isAside) && !isTable && (
							<Button
								size="sm"
								variant="secondary"
								className="bg-ink-2 shadow-card"
								onClick={({ detail }) => {
									turnsToSelected();
									onChosen(detail === 0);
								}}
							>
								{isAside
									? "Selection is at the edge · Go to it"
									: "Zoom to selection"}
							</Button>
						)}
						{seenHere && !isTable && (
							<p
								data-slot="here"
								className="rounded-md bg-ink/85 px-2 forced-colors:bg-[Canvas]"
							>
								{seenHere}
							</p>
						)}
						{tints.length > 0 && !isTable && (
							<p
								data-slot="other-atoms"
								className="flex items-center gap-2.5 rounded-md bg-ink/85 px-2 text-quiet forced-colors:bg-[Canvas]"
							>
								Other atoms <Elements tints={tints} />
							</p>
						)}
						{/* In the table what is missing has rows of its own. */}
						{!isTable &&
							notes.map((note) => {
								const { text, isWell, isDoubt, ranges, chain } = note;
								const about = note.site;
								if (about)
									return (
										<Button
											key={text}
											size="sm"
											variant="secondary"
											data-slot="note"
											className="bg-ink-2 shadow-card"
											onClick={({ detail }) => {
												onLead({ cursor: [1, 1], ranges: [], site: about });
												onChosen(detail === 0);
											}}
										>
											{text}
										</Button>
									);
								// What is selected already is only told.
								if (ranges && !isSame(ranges, picked.ranges))
									return (
										<Tooltip key={text} content={CLOSE_TOGETHER}>
											<Button
												size="sm"
												variant="secondary"
												data-slot="note"
												className="bg-ink-2 shadow-card"
												onClick={({ detail }) => {
													const [[first]] = ranges;
													onLead({ cursor: [first, first], ranges, chain });
													onChosen(detail === 0);
												}}
											>
												{text}
											</Button>
										</Tooltip>
									);
								const line = (
									<p
										key={text}
										data-slot="note"
										className={cn(
											"rounded-md bg-ink/85 px-2 forced-colors:bg-[Canvas]",
											isWell && "text-quiet",
										)}
									>
										{isDoubt && (
											<TriangleAlert
												aria-hidden
												className="mr-1.5 mb-0.5 inline size-4 text-warning"
											/>
										)}
										{text}
									</p>
								);
								return isWell || ranges ? (
									<Tooltip key={text} content={CLOSE_TOGETHER}>
										{line}
									</Tooltip>
								) : (
									line
								);
							})}
					</div>
				</div>
				{/* Above, where they keep their place: the words at the foot come and go. */}
				<div
					ref={moves}
					hidden={isTable}
					className={cn(pointing.className, "top-2")}
				>
					{MOVES.map(([key, label, Icon]) => (
						<Tool
							key={key}
							label={label}
							onClick={() => turnsBy(key)}
							className="bg-ink-2 shadow-card"
						>
							<Icon aria-hidden />
						</Tool>
					))}
				</div>
			</div>
		</section>
	);
}
