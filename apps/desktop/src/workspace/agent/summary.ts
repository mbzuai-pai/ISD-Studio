import { type TurnRecord, turnLines } from "@/design-system/components";
import type { Request, Row, Turn } from "./session";

/** More files than this are counted and not named: Review has them all. */
const NAMED = 5;

const whatOf = ({ about }: Pick<Request, "about">) => {
	switch (about?.kind) {
		case undefined:
			return "command";
		case "command":
			// What is typed into a command, or whether it may reach an address, is not whether one runs.
			return about.how === "input" || about.how === "connection"
				? "request"
				: "command";
		case "files":
		case "workspace":
			return "change";
		default:
			return "request";
	}
};

/** The turn's own record, whatever ended it: what the summary says is counted from the rows and records that stand above it. */
export function summaryOf(turn: Turn, to: string) {
	const rows = turn.parts.flatMap((part) =>
		part.kind === "group" ? part.rows : [],
	);
	const acts: TurnRecord["acts"][number][] = [
		...rows.flatMap(({ ran, state }) =>
			ran && (state === "done" || state === "failed" || state === "stopped")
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
			(part.became === "denied" ||
				part.became === "cancelled" ||
				part.became === "unknown")
				? [
						{
							what: whatOf(part.of),
							became: part.became,
							unlimited: part.became === "unknown",
						} as const,
					]
				: [],
		),
	];
	const read = rows.flatMap((row) => row.read ?? []);
	// One that was changed twice is told once, by what is left of it: a file that was made and then changed was made.
	const done = new Map<string, NonNullable<Row["files"]>[number]["did"]>();
	for (const { path, did } of rows.flatMap(({ files }) => files ?? []))
		if (did !== "Changed" || !done.has(path)) done.set(path, did);
	const files = [...done];
	return turnLines({
		acts,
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
		mayWrite: rows.some(({ mayWrite }) => mayWrite),
		reportedOnly: turn.reportedOnly,
		// The view comes last: it has no name of its own.
		read: read.sort(
			(a, b) => Number(a === "your view") - Number(b === "your view"),
		),
		to,
		worked: turn.worked,
		waited: turn.waited,
	});
}
