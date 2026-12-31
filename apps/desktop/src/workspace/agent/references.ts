// What a message refers to, between the message box, which has it by its words (`mentions.ts`), and the service, which has it by
// where it stands in the text (ADR 0002, section 5). The record keeps the second, so a message that comes back has its references.
import type { MessageRequest } from "@/agent-bridge/types";
import {
	type Cited,
	isNameOf,
	type LooksUp,
	looksUpWith,
	type Mention,
	mentionsIn,
	type Referable,
	type Refers,
	shownKind,
} from "@/design-system/components";
import {
	completeMention,
	meantBy,
	ReadRefusal,
	readResource,
	resolveReference,
} from "@/workspace-protocol/client";
import { readRef } from "@/workspace-protocol/refs";
import type { Resolved, Resource } from "@/workspace-protocol/types";
import type { Words } from "./session";

type Attachments = NonNullable<MessageRequest["attachments"]>;

/** As many as the list shows before it says that there are others. */
const MOST = 20;
/** What a message takes along by now. */
const GOES: ReadonlySet<string> = new Set([
	"dataset",
	"record",
	"region",
	"experiment",
	"artifact",
]);

/** What the service can say of a reference by itself; it finds none of the others yet, whether they are there or not. */
const KNOWN: ReadonlySet<string> = new Set([...GOES, "pair"]);

/** A thing of the project as the list and a chip show it; undefined for a reference that this Studio cannot read. */
function referableOf({
	ref: { uri, label },
	within,
	shared,
}: Pick<Resolved, "ref"> & Partial<Pick<Resolved, "within" | "shared">>):
	| Referable
	| undefined {
	const [last, whole] = pathOf(uri);
	if (!last) return undefined;
	const [from, to] =
		last.kind === "region" || last.kind === "pair" ? last.id.split("-") : [];
	const record = [last, whole].find((one) => one?.kind === "record");
	return {
		id: uri,
		kind: shownKind(last.kind),
		name: record?.id ?? (label || last.id),
		range: from && (from === to ? from : `${from}–${to}`),
		within: within?.label ?? undefined,
		isShared: shared,
	};
}
/** What a reference leads through, from its end on. */
function pathOf(uri: string) {
	try {
		return [...readRef(uri).path].reverse();
	} catch {
		return [];
	}
}

/** What can go with a message: one with something that is not there would be refused. */
const goes = ({ ref, state }: Resolved) =>
	(state === "current" || state === "stale") &&
	GOES.has(pathOf(ref.uri)[0]?.kind ?? "");
/** What "@" finds in this project. */
export const lookIn =
	(project: number): Refers["look"] =>
	async (typed, isMeant) => {
		const ask = isMeant ? meantBy : completeMention;
		const { matches, more, near } = await ask(project, typed, MOST);
		const [found, meant] = [matches, near ?? []].map((all) =>
			all.filter(goes).flatMap((match) => referableOf(match) ?? []),
		);
		return { found, more, near: meant };
	};

/** So many are asked at a time: an answer can name hundreds, and the service has others to answer. */
const AT_ONCE = 4;
/** More of a sequence than a small card has lines for says no more. */
const LETTERS = 120;
/** What tells it from others of its kind. */
function factsOf({
	info,
	state,
	ref,
}: Resource): Pick<Cited, "within" | "bases" | "facts" | "length" | "path"> {
	const count = (n: number) => n.toLocaleString("en");
	switch (info.kind) {
		case "dataset":
			return state === "gone"
				? {}
				: {
						facts: [
							{
								value: `${count(info.record_count)} record${info.record_count === 1 ? "" : "s"}`,
							},
						],
					};
		case "record": {
			const { dataset, part, record } = info;
			const within = dataset.label ?? undefined;
			// What the service tells is what is there now, and a version that was not kept was another.
			if (state === "gone") return { within };
			// The two bases of a pair are no stretch, and its name has them.
			if (pathOf(ref.uri)[0]?.kind === "pair")
				return {
					within,
					bases: part?.length === 2 ? [part[0], part[1]] : undefined,
				};
			const letters = part ?? record.sequence;
			const shown =
				letters.length > LETTERS ? `${letters.slice(0, LETTERS)}…` : letters;
			return {
				within,
				length: part ? undefined : letters.length,
				facts: [
					{ name: "Length", value: `${count(letters.length)} nt` },
					...(part
						? [
								{
									name: part.length > 1 ? "Sequence" : "Base",
									value: shown,
									mono: true,
								},
							]
						: []),
				],
			};
		}
		case "artifact":
			return { path: info.path ?? undefined };
		default:
			return {};
	}
}

/** What the references in this project are, each asked for once at a time however often it stands there. */
export function lookUpIn(project: number): LooksUp {
	const asked = new Map<string, Promise<Cited | undefined>>();
	const waits: (() => void)[] = [];
	let free = AT_ONCE;
	const ask = async (uri: string): Promise<Cited | undefined> => {
		if (free === 0) await new Promise<void>((go) => waits.push(go));
		else free--;
		try {
			const there = await readResource(project, uri).catch((refusal) => {
				// It is not there, or its file is not: which of them is told by the other question.
				if (refusal instanceof ReadRefusal && refusal.status === 404)
					return undefined;
				throw refusal;
			});
			const match =
				there ?? (await resolveReference(project, uri)).matches.at(0);
			const it = match && referableOf(match);
			if (!it) return undefined;
			const { kind, name, range, within } = it;
			return {
				kind,
				range,
				within,
				// "9" names nothing to anyone.
				name: match.ref.label || uri.includes("/record/") ? name : undefined,
				state: match.state,
				...(there && factsOf(there)),
			};
		} finally {
			asked.delete(uri);
			const next = waits.shift();
			if (next) next();
			else free++;
		}
	};
	return looksUpWith(async (uri) => {
		if (!KNOWN.has(pathOf(uri)[0]?.kind ?? "")) return undefined;
		const answer = asked.get(uri) ?? ask(uri);
		asked.set(uri, answer);
		return answer;
	});
}

const bytesOf = (text: string) => new TextEncoder().encode(text);

/** What this text refers to, each at its place, as the service takes it. */
export const attachmentsOf = (
	text: string,
	mentions?: readonly Mention[],
): Attachments =>
	mentionsIn(text, mentions).map(({ from, to, mention }) => {
		const begins = bytesOf(text.slice(0, from)).length;
		const words = text.slice(from, to);
		return {
			type: "reference",
			// By its own words the person knows it again, where it cannot go.
			ref: { uri: mention.id, label: words.slice(1) },
			span: [begins, begins + bytesOf(words).length],
		};
	});

/** What a message from the record refers to in its text. */
export function mentionsOf(
	text: string,
	attachments: Attachments = [],
): Mention[] {
	const bytes = bytesOf(text);
	const upTo = (n: number) =>
		new TextDecoder().decode(bytes.subarray(0, n)).length;
	return attachments.flatMap((one) => {
		if (one.type !== "reference" || !one.span) return [];
		const [from, to] = one.span;
		const words = text.slice(upTo(from), upTo(to));
		const it = referableOf(one);
		// A chip takes the place of its words. Where they say anything but its name, they stay as they were written.
		if (!it || !isNameOf(words, it)) return [];
		// What it was told apart by stands in its words: "@tRNA-controls/RNA-001".
		const ends = words.toLowerCase().lastIndexOf(`/${it.name.toLowerCase()}`);
		return {
			...it,
			within: words.slice(1, Math.max(1, ends)) || undefined,
			words,
		};
	});
}

/** A message from the record, with what it refers to. */
export const wordsOf = ({
	text,
	attachments,
}: {
	text: string;
	attachments?: Attachments;
}): Words => ({ text, chips: [], mentions: mentionsOf(text, attachments) });

/** As many as the service takes with one message (`MAX_ATTACHMENTS`). */
const MOST_IN_ONE = 32;
/** Why this cannot go as one message. */
export function tooManyIn({
	text,
	mentions,
}: Pick<Words, "text" | "mentions">) {
	const n = mentionsIn(text, mentions).length;
	return n > MOST_IN_ONE
		? `A message can refer to ${MOST_IN_ONE} things at most, and this one refers to ${n}.`
		: undefined;
}

/** What words refer to, to be told from the same words that refer to something else; undefined where they refer to nothing. */
export const refersTo = ({
	text,
	mentions,
}: Pick<Words, "text" | "mentions">) =>
	attachmentsOf(text, mentions)
		.map((one) => JSON.stringify(one))
		.join() || undefined;
