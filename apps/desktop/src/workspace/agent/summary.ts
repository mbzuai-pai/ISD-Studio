import { type TurnRecord, turnLines } from "@/design-system/components";
import type { Turn } from "./session";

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
							what: part.of.change ? "change" : "command",
							became: part.became,
							unlimited: part.became === "unknown",
						} as const,
					]
				: [],
		),
	];
	const read = rows.flatMap((row) => row.read ?? []);
	const asked = turn.parts.some(
		(part) => part.kind === "record" && part.became !== "revoked",
	);
	return turnLines({
		acts,
		noLimits: turn.limits === "full",
		changed: turn.parts.flatMap((part) =>
			part.kind === "artifact"
				? [{ name: part.name, from: part.from, to: part.version }]
				: [],
		),
		// The view comes last: it has no name of its own.
		read: read.sort(
			(a, b) => Number(a === "your view") - Number(b === "your view"),
		),
		to,
		worked: turn.worked ?? 72,
		waited: asked ? 40 : 0,
	});
}
