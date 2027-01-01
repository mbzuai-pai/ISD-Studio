import {
	namedOf,
	type ToldBefore,
	type TurnRecord,
	turnLines,
} from "@/design-system/components";
import {
	type Asker,
	foldersOpened,
	grantedIn,
	reachedIn,
	typedTimes,
	unknownTimes,
} from "./card";
import type { Request, Row, Turn } from "./session";

/** More files than this are counted and not named: Review has them all. */
const NAMED = 5;

const whatOf = ({ about }: Pick<Request, "about">, became: string) => {
	switch (about?.kind) {
		case undefined:
			return "command";
		case "command":
			// Any other is about one that runs, or has run: it asks for something more.
			return about.how === "start" ? "command" : "request";
		case "files":
		case "workspace":
			return "change";
		case "job":
			// That the person kept it is no news of the job.
			return about.does === "run"
				? "job"
				: became === "denied"
					? "request"
					: "cancel";
		case "question":
			return "question";
		default:
			return "request";
	}
};

export const rowsOf = (turn: Turn) =>
	turn.parts.flatMap((part) => (part.kind === "group" ? part.rows : []));
/** It ran, and no limits held it. One that was denied, or that waits, did not run. */
const ranFree = ({ ran, state }: Row) =>
	ran === "without" &&
	["done", "failed", "stopped", "left", "lost"].includes(state);
/** What was told before of what is in this turn. That something ran though nobody had said yes is told in full each time. */
const knownIn = (turn: Turn, before: ToldBefore): Required<ToldBefore> => {
	const unasked = rowsOf(turn).filter((row) => row.unasked);
	return {
		unlimited: before.unlimited === true && !unasked.some(ranFree),
		tools: (before.tools ?? []).filter(
			(tool) => !unasked.some(({ text }) => text === tool),
		),
	};
};
/** Studio's own tools, by the name that no other server can have, and what the two that do something do. */
const OWN = new Map<string, "run" | "cancel" | undefined>([
	["isd: jobs_submit", "run"],
	["isd: jobs_cancel", "cancel"],
	["isd: jobs_status", undefined],
	["isd: jobs_result", undefined],
	["isd: jobs_logs", undefined],
	["isd: jobs_list", undefined],
	["isd: workspace_describe", undefined],
	["isd: workspace_command", undefined],
	["isd: workspace_changes", undefined],
	["isd: workspace_state", undefined],
	["isd: workspace_resolve", undefined],
	["isd: workspace_get", undefined],
	["isd: workspace_list", undefined],
]);
/** The tools that it used, whose doings nobody but they can tell: first those that no card has named, for a card names only some. */
function toolsOf(turn: Turn, known: readonly string[]) {
	const used = rowsOf(turn).flatMap(({ doing, mayWrite, state, text }) =>
		doing === "Using" && mayWrite && state !== "running" ? [text] : [],
	);
	const jobs = [
		...(turn.asks ?? []),
		...turn.parts.flatMap((part) =>
			part.kind === "record" && part.of.about?.kind === "job"
				? [part.of.about.does]
				: [],
		),
	];
	// What Studio asked about a job has a card, and then a record that says what came of it. With a grant it does not ask, nor about a session's own job.
	const isTold = (tool: string) => {
		const does = OWN.get(tool);
		return (
			OWN.has(tool) &&
			(!does ||
				used.filter((one) => one === tool).length <=
					jobs.filter((one) => one === does).length)
		);
	};
	return [...new Set(used)]
		.filter((tool) => !isTold(tool))
		.sort((a, b) => Number(known.includes(a)) - Number(known.includes(b)));
}

/** For each turn, what those before it have told in full: the same card after every turn is read by nobody. */
export function toldBefore(turns: readonly Turn[]): ToldBefore[] {
	/** Whether they had any limits to run without. */
	const free = new Set<boolean>();
	const tools = new Set<string>();
	return turns.map((turn) => {
		const isNone = turn.limits === "full";
		const before = { unlimited: free.has(isNone), tools: [...tools] };
		if (turn.ended) {
			// What was told of one that nobody had let run is about that one.
			const rows = rowsOf(turn);
			if (rows.some((row) => ranFree(row) && !row.unasked)) free.add(isNone);
			for (const one of namedOf(toolsOf(turn, knownIn(turn, before).tools)))
				if (!rows.some(({ text, unasked }) => unasked && text === one))
					tools.add(one);
		}
		return before;
	});
}

/**
 * What Studio found changed in the folder and the runtime did not tell of, or told otherwise: what is gone is looked for first, then
 * what was written over.
 */
export function foundBeside(turn: Turn) {
	const places = ({ isGone, isNew }: { isGone: boolean; isNew?: boolean }) =>
		isGone ? 0 : isNew ? 2 : 1;
	/** Whether each was there or gone at the end, as the runtime told it, and whether its line says that it came with this turn. */
	const told = new Map<string, { isGone: boolean; came: boolean }>();
	// A runtime writes its system's own paths, and Studio "/".
	const at = (path: string) => path.replaceAll("\\", "/");
	for (const { path, was, did } of rowsOf(turn).flatMap(
		({ files }) => files ?? [],
	)) {
		if (was) told.set(at(was), { isGone: true, came: false });
		const came = did === "Created" || did === "Moved";
		told.set(at(path), {
			isGone: did === "Deleted",
			came: did === "Changed" ? told.get(at(path))?.came === true : came,
		});
	}
	return (turn.folder?.files ?? [])
		.filter(({ path, isGone, isNew }) => {
			const one = told.get(at(path));
			// "Created" where there was one before: that one was written over.
			return one?.isGone !== isGone || (one.came && !isGone && isNew === false);
		})
		.sort((a, b) => places(a) - places(b));
}

/** Studio names a hundred, what is gone before the rest: only where nothing else is among them can more be gone. */
export const isMoreGone = ({ folder }: Turn) =>
	folder !== undefined &&
	folder.more > 0 &&
	folder.files.every(({ isGone }) => isGone);

/** The turn's own record, whatever ended it: what the summary says is counted from the rows and records that stand above it. */
export function summaryOf(
	turn: Turn,
	to: string,
	by: Pick<Asker, "folder"> & Partial<Pick<Asker, "runtime">>,
	before: ToldBefore = {},
) {
	const rows = rowsOf(turn);
	const known = knownIn(turn, before);
	const acts: TurnRecord["acts"][number][] = [
		...rows.flatMap(({ ran, state }) =>
			ran && state !== "running" && state !== "waiting" && state !== "cancelled"
				? [
						{
							what: "command",
							became: state,
							unlimited: ran === "without",
						} as const,
					]
				: [],
		),
		...turn.parts.flatMap((part) =>
			part.kind === "record" &&
			!part.ranAnyway &&
			(part.became === "denied" ||
				part.became === "cancelled" ||
				part.became === "unknown")
				? [
						{
							what: whatOf(part.of, part.became),
							became: part.became,
							unlimited: part.became === "unknown",
						} as const,
					]
				: [],
		),
	];
	const jobsThat = (what: "run" | "cancel") =>
		turn.parts.filter(
			(part) =>
				part.kind === "record" &&
				part.became === "allowed" &&
				part.of.about?.kind === "job" &&
				part.of.about.does === what,
		).length;
	const read = rows.flatMap((row) => row.read ?? []);
	const granted = grantedIn(turn, by);
	// One that was changed twice is told once, by what is left of it: a file that was made and then changed was made.
	const done = new Map<string, NonNullable<Row["files"]>[number]["did"]>();
	for (const { path, did } of rows.flatMap(({ files }) => files ?? []))
		if (did !== "Changed" || !done.has(path)) done.set(path, did);
	const files = [...done];
	return turnLines({
		acts,
		jobs: { submitted: jobsThat("run"), cancelled: jobsThat("cancel") },
		groups: turn.parts.filter(({ kind }) => kind === "group").length,
		noLimits: turn.limits === "full",
		changed: [
			...turn.parts.flatMap((part) =>
				part.kind === "artifact"
					? [{ name: part.name, from: part.from, to: part.version }]
					: [],
			),
			...files.slice(0, NAMED).map(([name, did]) => ({ name, did })),
		],
		more: Math.max(0, files.length - NAMED),
		found: turn.folder && {
			...turn.folder,
			isMoreGone: isMoreGone(turn),
			files: foundBeside(turn).map(({ path, ...is }) => ({
				name: path,
				...is,
			})),
		},
		granted: granted.map((one) =>
			one.replace(/^[A-Z]/, (first) => first.toLowerCase()),
		),
		opened: foldersOpened([turn], by),
		reached: reachedIn(turn),
		typed: typedTimes(turn),
		unknown: unknownTimes(turn),
		tools: toolsOf(turn, known.tools),
		before: known,
		mayWrite:
			turn.unheard ||
			rows.some(
				({ mayWrite, ran, doing }) =>
					mayWrite &&
					ran !== "without" &&
					doing !== "Using" &&
					!(ran && granted.length > 0),
			),
		runtime: by.runtime?.name,
		reportedOnly: turn.reportedOnly,
		// The view comes last: it has no name of its own.
		read: read.sort(
			(a, b) => Number(a === "your view") - Number(b === "your view"),
		),
		to,
		worked: turn.worked,
		waited: turn.waited,
		cutShort: turn.state !== "done" && !turn.byAnswer,
	});
}
