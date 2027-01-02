// How the inspector says what it was told: facts that need no word before them, who did something, and since when.
import type { ShownActor, ShownSession } from "@/design-system/components";
import type { Attribution, Resource } from "@/workspace-protocol/types";
import { written } from "../agent/dates";

const number = new Intl.NumberFormat("en");
export const many = (n: number, what: string) =>
	`${number.format(n)} ${what}${n === 1 ? "" : "s"}`;

const UNITS = ["bytes", "KB", "MB", "GB", "TB"];
/** "812 bytes", "4.2 KB", "318 MB": as the system's own file lists have it, by thousands. */
export function sizeSaid(bytes: number) {
	let [n, unit] = [bytes, 0];
	while (n >= 999.5 && unit < UNITS.length - 1) {
		n /= 1000;
		unit++;
	}
	const digits = unit > 0 && n < 9.95 ? 1 : 0;
	return `${n.toFixed(digits)} ${UNITS[unit]}`;
}

/** How long it ran: "0.4 s", "12 s", "3 min 20 s", "2 h 5 min". */
export function spanSaid(ms: number) {
	const s = ms / 1000;
	if (s < 10) return `${s.toFixed(1)} s`;
	const all = Math.round(s);
	const [h, min, rest] = [
		Math.floor(all / 3600),
		Math.floor((all % 3600) / 60),
		all % 60,
	];
	return h > 0
		? `${h} h ${min} min`
		: min > 0
			? `${min} min ${rest} s`
			: `${rest} s`;
}

export const inFull = (at: string) =>
	`${written("dayInFull", at)} at ${written("time", at)}`;
/** As short as it is told apart: "08:03" today, "24 Dec" this year. */
export function inShort(at: string) {
	const now = new Date();
	const then = new Date(at);
	if (then.toDateString() === now.toDateString()) return written("time", at);
	return written(
		then.getFullYear() === now.getFullYear() ? "day" : "dayOfYear",
		at,
	);
}
export const toTheSecond = (at: string) => written("timeInFull", at);

const ENDED: Record<string, string> = {
	succeeded: "Done",
	failed: "Failed",
	cancelled: "Cancelled",
	running: "Running",
	queued: "Waiting",
};
/** What is told of it without a word that says what it is. */
export function factsOf(
	{ info }: Resource,
	size?: number | null,
): readonly string[] {
	switch (info.kind) {
		case "dataset":
			return [many(info.record_count, "record"), info.source];
		case "record": {
			const letters = info.part ?? info.record.sequence;
			return [
				`${number.format(letters.length)} nt`,
				`record ${number.format(info.position)}`,
			];
		}
		case "artifact":
			return [
				...(info.path ? [info.path] : []),
				...(size ? [sizeSaid(size)] : []),
			];
		case "job":
		case "run": {
			const { started, finished, device, status } = info;
			const ran =
				started && finished && Date.parse(finished) - Date.parse(started);
			return [
				ENDED[status] ?? status,
				...(ran ? [spanSaid(ran)] : []),
				...(device ? [device] : []),
			];
		}
		default:
			return [];
	}
}

/** Who did it, as the window shows who does things. */
export function actorOf(
	{ actor, op }: Pick<Attribution, "actor"> & Partial<Attribution>,
	sessionOf?: (id: string) => ShownSession | undefined,
): ShownActor {
	// The watcher found it, and nobody said who it was.
	if (op === "files.changed" && actor.kind !== "agent")
		return { kind: "outside" };
	switch (actor.kind) {
		case "person":
			return { kind: "user" };
		case "agent": {
			const session = actor.session ? sessionOf?.(actor.session) : undefined;
			return { kind: "agent", ...(session ?? { number: 1, started: 1 }) };
		}
		case "local":
			return { kind: "tool" };
		case "studio":
			return { kind: "studio" };
		default:
			return { kind: "unknown" };
	}
}

/** What was set for a run, or stands in the columns of a record: each with the name that it has there. */
export function fieldsOf({ info }: Resource): readonly [string, string][] {
	if (info.kind === "record") {
		const { target, group, split } = info.record;
		return Object.entries({ target, group, split }).flatMap(([name, value]) =>
			value === null || value === "" ? [] : [[name, value]],
		);
	}
	if (info.kind !== "job" && info.kind !== "run") return [];
	return Object.entries(info.parameters).flatMap(([name, value]) => {
		if (value === null || value === undefined) return [];
		return [
			[
				name.replaceAll("_", " "),
				typeof value === "string"
					? value
					: typeof value === "boolean"
						? value
							? "yes"
							: "no"
						: JSON.stringify(value),
			],
		];
	});
}
