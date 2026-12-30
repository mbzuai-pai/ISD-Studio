// What "@" does in the message field (docs/design/workspace-interaction.md, section 2, "@"): it follows what is typed behind it, looks
// for what has such a name, and puts what is picked into the text. The caret never leaves the field, and an answer can come late:
// each is held against what stands there when it comes.
import {
	type KeyboardEvent,
	type RefObject,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { keyOf, MentionList, nameIn } from "./MentionList";
import {
	goesOnWith,
	halfRange,
	isApart,
	type Mention,
	mentionsIn,
	type Referable,
	restOf,
	spokenOf,
	typedAt,
	wholeOf,
	wordsFor,
} from "./mentions";
import { useDelayedFlag } from "./useDelayedFlag";

export type Found = { found: readonly Referable[]; more?: boolean };
export type Refers = {
	/** What there is to pick for what was typed after "@", best first. */
	look: (typed: string) => Promise<Found>;
	/** What was picked for this message so far (`mentions.ts`). */
	picked: readonly Mention[];
	onPick: (mention: Mention) => void;
};

/** What "Attach" asks the field for: an "@", with its list. */
export const REFER = "isd:refer";
/** A sign that belongs to the word before it. */
const CLOSES = /^[.,;:!?)\]}”’»，。、；：！？）」』】]$/;

export function useReferring(
	refers: Refers | undefined,
	field: RefObject<HTMLTextAreaElement | null>,
	value: string,
) {
	const listId = useId();
	const [at, setAt] = useState<{ from: number; typed: string }>();
	const [answer, setAnswer] = useState<
		(Found & { typed: string; failed?: boolean }) | undefined
	>();
	const [active, setActive] = useState(0);
	/** What the person closed the list on. Without `typed` it is all that this "@" begins. */
	const closed = useRef<{ from: number; typed?: string }>(undefined);
	/** What Enter was pressed on before the list had come. Whoever writes on has taken that back. */
	const early = useRef<{ typed: string; key: string }>(undefined);
	/** The row that the person went to: it stays chosen as long as it is listed. */
	const chosen = useRef<string>(undefined);
	/** The last try on this, where Studio could not look. */
	const [again, setAgain] = useState<string>();
	/** Where the person began one, and did not change one that was there. */
	const begun = useRef<number>(undefined);
	/** What was picked last, for whoever listens. */
	const [said, setSaid] = useState("");

	/** The message can have gone, or be another one: then nothing of this stands there any more. */
	const typed =
		refers && at && value.startsWith(`@${at.typed}`, at.from)
			? at.typed
			: undefined;
	const isOn = typed !== undefined;
	/** The last pick, until the host has it. */
	const fresh = useRef<Mention>(undefined);
	const picked = refers?.picked;
	// biome-ignore lint/correctness/useExhaustiveDependencies: the host has it with the next list
	useEffect(() => {
		fresh.current = undefined;
	}, [picked]);
	const known = () =>
		fresh.current ? [...(picked ?? []), fresh.current] : (picked ?? []);
	const add = (one: Mention) => {
		const isThere = known().some(
			(other) =>
				other.words === one.words &&
				keyOf(other) === keyOf(one) &&
				(!other.isWritten || one.isWritten),
		);
		if (isThere) return;
		fresh.current = one;
		refers?.onPick(one);
	};
	/** Whether this is a whole name that was written. */
	const isWritten = (typed: string) =>
		known().some((one) => one.isWritten && one.words === `@${typed}`);
	const now = {
		typed,
		look: refers?.look,
		add,
		isWritten,
		pick: (_: Referable) => {},
	};
	const latest = useRef(now);
	latest.current = now;
	/** The last thing typed that nothing begins with: what only adds to it finds nothing either. */
	const [none, setNone] = useState<string>();
	const isNone = Boolean(none && typed?.startsWith(none));
	// biome-ignore lint/correctness/useExhaustiveDependencies: another try looks for the same again
	useEffect(() => {
		if (early.current?.typed !== typed) early.current = undefined;
		if (typed === undefined) {
			chosen.current = undefined;
			setNone(undefined);
			setAnswer(undefined);
			setAgain(undefined);
			return;
		}
		if (!isOn || isNone) return;
		const then = (answer: Found & { failed?: boolean }) => {
			const { typed: now, add, isWritten } = latest.current;
			const goesOn = /\s/.test(typed);
			const words = `@${typed}`;
			const text = field.current?.value ?? "";
			const stands = (words: string, one: Referable) =>
				mentionsIn(text, [{ ...one, words }]).length > 0;
			// Behind the space after a whole name nothing is offered before the next letter: most sentences just go on.
			const isBehind = isWritten(typed.trimEnd()) && typed.endsWith(" ");
			const found = isBehind
				? []
				: goesOn
					? answer.found.filter((one) => goesOnWith(typed, one))
					: answer.found;
			const rows = found.filter((one) => halfRange(typed, one) === undefined);
			const whole = wholeOf(typed, found);
			const isEmpty = rows.length === 0 && (!answer.failed || goesOn);
			// Of a stretch the half finds what the whole of it does not, and the other way round.
			const isNothing =
				isEmpty && !isBehind && typed !== "" && !typed.includes(":");
			// At once: a key that is pressed before it is drawn would find the list still on its way, and be lost.
			flushSync(() => {
				// Also where the person has gone on since: they wrote it, and it stands there. In "@RNA-0021" no "@RNA-002" does.
				if (whole && stands(words, whole)) {
					add({ ...whole, words, isWritten: true });
					if (now !== typed) setSaid(words);
				}
				if (isNothing && now?.startsWith(typed)) setNone(typed);
				else if (now === typed) {
					setAnswer({ ...answer, found, typed });
					const at = rows.findIndex((one) => keyOf(one) === chosen.current);
					setActive(Math.max(at, 0));
				}
			});
			if (now !== typed && !(isNothing && now?.startsWith(typed))) return;
			// Nothing was written since: that would have taken it back.
			const pressed = early.current?.key;
			early.current = undefined;
			// It was meant for the message.
			if (isEmpty && pressed === "Enter")
				for (const type of ["keydown", "keyup"])
					field.current?.dispatchEvent(
						new window.KeyboardEvent(type, {
							key: "Enter",
							bubbles: true,
							cancelable: true,
						}),
					);
			// One thing has this name: that was meant. Of several the person chooses.
			if (pressed && rows.length === 1 && !answer.more)
				latest.current.pick(rows[0]);
		};
		latest.current
			.look?.(typed)
			.then(then, () => then({ found: [], failed: true }));
	}, [isOn, typed, isNone, again]);

	const all = (!isNone && answer?.found) || [];
	const isHalf = (one: Referable) => halfRange(typed ?? "", one) !== undefined;
	/** What can be picked. Of a stretch that has no end yet it is only shown what is missing. */
	const found = all.filter((one) => !isHalf(one));
	const halves = all.filter(isHalf);
	/** Not yet for what stands there now. */
	const waits = isOn && answer?.typed !== typed && !isNone;
	const isSlow = useDelayedFlag(waits && !answer, 300);
	const isOpen =
		isOn && !isNone && (all.length > 0 || answer?.failed === true || isSlow);

	useEffect(() => {
		if (isOpen) setSaid("");
	}, [isOpen]);
	const go = (n: number) => {
		chosen.current = keyOf(found[n]);
		setActive(n);
	};

	const leave = () => {
		begun.current = undefined;
		setAt(undefined);
	};
	/** The person has written, or changed the text in another way, or, with nothing said, gone with the caret to another place. */
	const moved = (by?: "writing" | "deleting" | "paste" | "other") => {
		const el = field.current;
		if (!el || !refers) return;
		const now =
			el.selectionStart === el.selectionEnd
				? typedAt(el.value, el.selectionStart, known())
				: undefined;
		const all = mentionsIn(el.value, known());
		/** The reference that stands where one is typed. */
		const there = all.find(({ from }) => from === now?.from);
		// Whoever listens hears that what was written has become one, once it is behind the caret.
		const written = all.find(
			({ to, mention }) => mention.isWritten && to === el.selectionStart - 1,
		);
		if (by === "writing" && written) setSaid(written.mention.words);
		const was = closed.current;
		if (was && was.from !== now?.from) closed.current = undefined;
		else if (was && (was.typed ?? now?.typed) === now?.typed) return leave();
		// What is pasted was not typed to look for something, unless it is put behind an "@" that looks already.
		const goesOn =
			by === "writing" ||
			by === "deleting" ||
			(by === "paste" && at !== undefined && at.from === now?.from);
		if (!by && at?.typed !== now?.typed) takeBack();
		// After an undo what stands in its place is something else.
		if (by && !goesOn) offered.current = undefined;
		// With the caret in a name that stands there nothing opens: whoever wants to change it writes.
		if (!now) leave();
		// So it is with a space that is taken away behind one.
		else if (by === "deleting" && there?.to === el.selectionStart) leave();
		else if (goesOn) {
			setAt(now);
			if (now.typed !== "") offered.current = undefined;
			else if (by === "writing") {
				begun.current = now.from;
				// Else the same name a second time would be no news.
				setSaid("");
			}
			if (there) begun.current = undefined;
		} else if (at?.typed !== now.typed) leave();
	};
	const pick = (one: Referable) => {
		const el = field.current;
		if (!el || !at) return;
		const behind = el.value.slice(el.selectionStart);
		// Behind an "@" that was only now written stands nothing that belongs to it.
		const rest = begun.current === at.from ? "" : restOf(behind, known());
		const spoken = spokenOf(el.value, known());
		const words = wordsFor(one, spoken);
		add({ ...one, words });
		setSaid(words);
		offered.current = undefined;
		const after = behind.slice(rest.length);
		closed.current = { from: at.from, typed: words.slice(1) };
		leave();
		el.focus();
		el.setSelectionRange(at.from, el.value.length - after.length);
		const space = isApart(after) ? "" : " ";
		// The browser's own way to write, so that an undo takes it back like anything that was typed.
		document.execCommand("insertText", false, words + space);
		spaced.current = space ? at.from + words.length : undefined;
	};
	now.pick = pick;
	/** The space that a pick wrote, while the caret is behind it: a sign that belongs to the word before takes its place. */
	const spaced = useRef<number>(undefined);
	const closesUp = (event: InputEvent) => {
		const el = field.current;
		const at = spaced.current;
		spaced.current = undefined;
		const { inputType, data } = event;
		if (!el || at === undefined || inputType !== "insertText" || !data) return;
		if (el.selectionStart !== at + 1 || el.selectionEnd !== at + 1) return;
		if (el.value[at] !== " " || !CLOSES.test(data)) return;
		event.preventDefault();
		el.setSelectionRange(at, at + 1);
		document.execCommand("insertText", false, data);
	};
	/** The "@" that "Attach" wrote, with the space before it: it goes again where nothing is picked. */
	const offered = useRef<{ from: number; text: string }>(undefined);
<<<<<<< origin/main
	const offer = () => {
		const el = field.current;
		if (!el || !refers) return;
=======
	const offer = (typed = "") => {
		const el = field.current;
		if (!el || !refers) return;
		// The button that opened the list closes it.
		if (isOpen || waits) return close();
>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378
		el.focus();
		// What is selected stays: it was not to be replaced.
		const from = el.selectionEnd;
		el.setSelectionRange(from, from);
		const text = /(^|\s)$/.test(el.value.slice(0, from)) ? "@" : " @";
		offered.current = { from, text };
		document.execCommand("insertText", false, text);
<<<<<<< origin/main
=======
		if (typed) document.execCommand("insertText", false, typed);
>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378
	};
	const takeBack = () => {
		const el = field.current;
		const written = offered.current;
		offered.current = undefined;
		if (!el || !written) return;
		const { from, text } = written;
		const to = from + text.length;
		if (at?.from !== to - 1 || !el.value.startsWith(text, from)) return;
		if (document.activeElement !== el) {
			// The command would go to the field where the person is by now.
			el.setRangeText("", from, to);
			el.dispatchEvent(
				new InputEvent("input", {
					inputType: "deleteContentBackward",
					bubbles: true,
				}),
			);
			return;
		}
		// The caret stays where the person has gone with it.
		const { selectionStart, selectionEnd, selectionDirection } = el;
		const stays = (n: number) =>
			n <= from ? n : Math.max(from, n - text.length);
		el.setSelectionRange(from, to);
		document.execCommand("delete");
		el.setSelectionRange(
			stays(selectionStart),
			stays(selectionEnd),
			selectionDirection,
		);
	};
	// The box takes something else now, the answer to a question: the list does not come back by itself after it.
	const isReferring = refers !== undefined;
	// biome-ignore lint/correctness/useExhaustiveDependencies: only where that changes
	useEffect(() => {
		if (isReferring) return;
		takeBack();
		leave();
	}, [isReferring]);
	const heard = useRef({ closesUp, offer });
	heard.current = { closesUp, offer };
	useEffect(() => {
		const el = field.current;
		const before = (event: InputEvent) => heard.current.closesUp(event);
<<<<<<< origin/main
		const refer = () => heard.current.offer();
=======
		const refer = (event: Event) =>
			heard.current.offer((event as CustomEvent<string>).detail ?? "");
>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378
		el?.addEventListener("beforeinput", before);
		el?.addEventListener(REFER, refer);
		return () => {
			el?.removeEventListener("beforeinput", before);
			el?.removeEventListener(REFER, refer);
		};
	}, [field]);
	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.nativeEvent.isComposing || event.keyCode === 229) return;
		const { key, shiftKey, altKey, ctrlKey, metaKey } = event;
		if (!isOn || altKey || ctrlKey || metaKey || shiftKey) return;
		// The list is on its way: what it would close is closed.
		if (key === "Escape" && waits && !isOpen) {
			event.preventDefault();
			return close();
		}
		const picks = key === "Enter" || key === "Tab";
		if (waits && picks) {
			// What the list will say is on its way: an Enter that was meant for it does not send half a sentence.
			event.preventDefault();
			// Whoever types fast has seen the row that is chosen, and it is still what they are typing.
			const seen = isOpen ? found[active] : undefined;
			if (seen?.name.toLowerCase().startsWith(typed.toLowerCase())) pick(seen);
			else early.current = { typed, key };
			return;
		}
		// The first Enter was meant for the list. The second one sends.
		if (isOpen && answer?.failed && key === "Enter" && again !== typed) {
			event.preventDefault();
			setAnswer(undefined);
			setAgain(typed);
			return;
		}
		if (!isOpen || found.length === 0) return;
		const by = { ArrowDown: 1, ArrowUp: -1 }[key];
		if (by) go((active + by + found.length) % found.length);
		else if (picks) pick(found[active]);
		else return;
		event.preventDefault();
	};
	const close = () => {
		if (at) closed.current = { from: at.from };
		takeBack();
		leave();
	};
	const optionId = (n: number) => `${listId}-${n}`;
	return {
		field: refers && {
			"aria-autocomplete": "list" as const,
<<<<<<< origin/main
=======
			"data-lists": isOpen ? "" : undefined,
>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378
			"aria-controls": isOpen ? listId : undefined,
			"aria-activedescendant":
				isOpen && found.length > 0 ? optionId(active) : undefined,
			onKeyDown,
			onSelect: () => moved(),
			// A reference is one word, whatever it is made of.
			onDoubleClick: () => {
				const el = field.current;
				const all = el ? mentionsIn(el.value, known()) : [];
				const one = all.find(
					({ from, to }) =>
						el && from <= el.selectionStart && el.selectionStart < to,
				);
				if (one) el?.setSelectionRange(one.from, one.to);
			},
			onBlur: () => {
				takeBack();
				leave();
			},
		},
		moved,
		list: refers && (
			<>
				<MentionList
					id={listId}
					isOpen={isOpen}
					field={field}
					typed={typed}
					found={found}
					halves={halves}
					more={answer?.more}
					failed={answer?.failed && (again === typed ? "again" : "once")}
					active={active}
					onActive={go}
					optionId={optionId}
					onPick={pick}
					onClose={close}
				/>
				<span aria-live="polite" className="sr-only">
					{!isOpen
						? said
						: found.length > 0
							? `${found.length}${answer?.more ? " or more" : ""} to pick from`
							: halves.length > 0
								? nameIn(halves[0], typed)
								: answer?.failed
									? ""
									: "Looking…"}
				</span>
			</>
		),
	};
}
