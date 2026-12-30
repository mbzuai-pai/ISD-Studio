// What a message refers to, between the message box, which has it by its words (`mentions.ts`), and the service, which has it by
// where it stands in the text (ADR 0002, section 5). The record keeps the second, so a message that comes back has its references.
import type { MessageRequest } from "@/agent-bridge/types";
import {
	isNameOf,
	type Mention,
	mentionsIn,
	type Referable,
	type Refers,
	shownKind,
} from "@/design-system/components";
import { completeMention } from "@/workspace-protocol/client";
import { readRef } from "@/workspace-protocol/refs";
import type { Resolved } from "@/workspace-protocol/types";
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

/** A thing of the project as the list and a chip show it; undefined for a reference that this Studio cannot read. */
function referableOf({
	ref: { uri, label },
	within,
	shared,
}: Pick<Resolved, "ref" | "within" | "shared">): Referable | undefined {
	const [last, whole] = pathOf(uri);
	if (!last) return undefined;
	const [from, to] = last.kind === "region" ? last.id.split("-") : [];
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

/** What "@" finds in this project. */
export const lookIn =
	(project: number): Refers["look"] =>
	async (typed) => {
		const { matches, more } = await completeMention(project, typed, MOST);
		return {
			// A message with something that is not there would be refused.
			found: matches
				.filter(
					({ ref, state }) =>
						(state === "current" || state === "stale") &&
						GOES.has(pathOf(ref.uri)[0]?.kind ?? ""),
				)
				.flatMap((match) => referableOf(match) ?? []),
			more,
		};
	};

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
