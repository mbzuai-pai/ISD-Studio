// A name as a field, in the place where it stands: what a row of the sidebar and the panel's header become while the person gives
// something another name (docs/design/workspace-interaction.md, section 8). Enter keeps what was written and so does going on to
// something else, Escape leaves the name as it was, and nothing that was written goes while it is not kept.
import {
	type KeyboardEvent,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { controlVariants } from "@/components/ui/input";
import { ErrorLine } from "@/design-system/components/marks";
import { useDelayedFlag } from "@/design-system/components/useDelayedFlag";
import { focusWithRing, ignoreActivationKeys } from "@/design-system/focus";
import { cn } from "@/lib/utils";

/** A name that was not kept. */
export type NotKept = {
	/** The reason, as a sentence. */
	why: string;
	/** Only the answer was lost, and nobody can tell now what became of the name. */
	isUnsure: boolean;
};

/** What can be given another name. */
export type Naming = {
	/** Its name for assistive technology: "Name of Agent 2". */
	label: string;
	was: string;
	/** What it is called when the field is left empty. */
	otherwise: string;
	/** It is called that already, so an empty field changes nothing. */
	isOtherwise: boolean;
	/** The most characters. */
	most: number;
	/** Comes back with the reason where it was not kept. */
	save: (name: string) => Promise<NotKept | undefined>;
	/** It was not kept, and the person is not in the field any more: they are told somewhere else. */
	lost: (name: string, not: NotKept) => void;
};

/** What Enter presses. */
const PRESSED = "button, a[href], summary, [role=button], [role=link]";

/** What Enter sends, and how long none does after the one that kept a name, in ms. */
const WRITTEN = "input, textarea, [contenteditable=true]";
const LATE = 600;

export function NameField({
	naming,
	onDone,
	leadsTo,
	floats = false,
	className,
}: {
	naming: Naming;
	/** It is over: the field has gone when this returns. */
	onDone: () => void;
	/** The name as it stands again then. Whoever was in the field goes on there, or where they were before it. */
	leadsTo: () => HTMLElement | null;
	/** The reason why a name was not kept lies over what is below, where the field is in a row of one height. */
	floats?: boolean;
	className?: string;
}) {
	const { label, otherwise, isOtherwise, most } = naming;
	/** What it was when the person began: another window can change it meanwhile. */
	const [was] = useState(() =>
		[...naming.was].slice(0, most).join("").trimEnd(),
	);
	const [text, setText] = useState(was);
	const [failure, setFailure] = useState<NotKept>();
	const [saves, setSaves] = useState(false);
	const isLong = useDelayedFlag(saves, 400);
	const field = useRef<HTMLInputElement>(null);
	const why = useId();
	const isOver = useRef(false);
	const isSaving = useRef(false);
	const from = useRef<HTMLElement>(null);

	/** Whether the pointer is down now, and what waits until it is up and has made its click. */
	const isDown = useRef(false);
	const waits = useRef<() => void>(undefined);
	useEffect(() => {
		const begins = ({ button, ctrlKey }: PointerEvent) => {
			isDown.current = button === 0 && !ctrlKey;
		};
		const ends = (event: Event) => {
			// The system can keep the end of a press for itself: where it moves the window, or shows a menu of its own.
			const { type, buttons } = event as PointerEvent;
			if (type === "pointermove" && buttons !== 0) return;
			// Another window came to the front, and not only another control.
			if (type === "blur" && event.target !== window) return;
			isDown.current = false;
			if (waits.current) setTimeout(waits.current);
			waits.current = undefined;
		};
		const ENDS = [
			"pointerup",
			"pointercancel",
			"pointermove",
			"keydown",
			"blur",
		];
		window.addEventListener("pointerdown", begins, true);
		for (const kind of ENDS) window.addEventListener(kind, ends, true);
		return () => {
			window.removeEventListener("pointerdown", begins, true);
			for (const kind of ENDS) window.removeEventListener(kind, ends, true);
		};
	}, []);

	useLayoutEffect(() => {
		const input = field.current;
		if (!input) return;
		const at = document.activeElement as HTMLElement | null;
		// A whole region is no place where the person was: the frame puts the focus there when it finds it lost, as it can
		// between the menu that goes and this field, on a slow machine.
		if (at !== input && at !== document.body && !at?.dataset.region)
			from.current = at;
		input.focus();
		input.select();
		// A long one is seen from its first word on, and not from where the cursor is.
		input.scrollLeft = 0;
	}, []);

	const name = text.trim();
	const isSame = name === was || (!name && isOtherwise);
	const isIn = () =>
		field.current !== null && document.activeElement === field.current;
	const over = (byEnter = false) => {
		const stays = isIn();
		isOver.current = true;
		onDone();
		if (!stays) return;
		const before = from.current?.isConnected ? from.current : null;
		// A second Enter would press what they were on, and that can be the answer to a request.
		const isPressed = byEnter && before?.matches(PRESSED);
		const to = isPressed ? leadsTo() : (before ?? leadsTo());
		if (!to) return;
		focusWithRing(to);
		if (!byEnter) return;
		if (to.matches(PRESSED)) ignoreActivationKeys(to);
		else if (to.matches(WRITTEN)) ignoreActivationKeys(to, LATE, ["Enter"]);
	};
	const keep = async () => {
		// It can have gone while it waited for the end of a press, and what was in it was kept then.
		if (isSaving.current || isOver.current || !field.current) return;
		if (isSame) return over(true);
		isSaving.current = true;
		setSaves(true);
		// Where it fails again, that is news.
		setFailure(undefined);
		const not = await naming.save(name);
		isSaving.current = false;
		setSaves(false);
		// Who has gone on would press Enter somewhere else.
		if (not && isIn()) return setFailure(not);
		if (not) naming.lost(name, not);
		if (field.current) over(true);
	};
	// Its place can go without the person leaving it: the sidebar closes, or the panel shows something else.
	const leaves = useRef(() => {});
	leaves.current = () => {
		if (!isOver.current && !isSaving.current && !isSame)
			void naming.save(name).then((not) => not && naming.lost(name, not));
	};
	useEffect(() => () => leaves.current(), []);

	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		// The Enter and the Escape of an input method are its own.
		if (event.nativeEvent.isComposing || event.keyCode === 229) return;
		if (event.key !== "Enter" && event.key !== "Escape") return;
		event.preventDefault();
		event.stopPropagation();
		if (event.key === "Enter") void keep();
		else if (!isSaving.current) over();
	};
	/** Nothing more goes in, and the person who writes on is told. */
	const isFull = !failure && text !== was && text.length >= most;
	const under = cn(
		"text-sm",
		floats
			? "floating absolute top-full left-0 z-20 mt-1 w-max max-w-80 rounded-md px-2.5 py-2 shadow-pop"
			: "px-1 py-1.5",
	);
	return (
		<span className={cn("relative block min-w-0", className)}>
			<span className="relative block">
				<input
					ref={field}
					data-slot="name-field"
					data-agent-spot={floats ? "name" : undefined}
					aria-label={label}
					aria-invalid={failure ? true : undefined}
					aria-describedby={failure ? why : undefined}
					aria-busy={saves || undefined}
					value={text}
					placeholder={otherwise}
					maxLength={most}
					readOnly={saves}
					autoComplete="off"
					spellCheck={false}
					enterKeyHint="done"
					onChange={(event) => {
						const { value } = event.target;
						// Only spaces are no name: what it is called then is seen, as in an empty field.
						setText(value.trim() ? value : "");
						setFailure(undefined);
					}}
					onKeyDown={onKeyDown}
					onBlur={(event) => {
						// Another window came to the front: the person is in the field again when they come back.
						if (document.activeElement === event.currentTarget) return;
						// What is under the reason moves up when that goes, and would move away from under the press.
						if (isDown.current) waits.current = () => void keep();
						else void keep();
					}}
					className={cn(
						controlVariants(),
						"focus-inside h-7 px-2",
						isLong && "pr-17",
					)}
				/>
				<span
					role="status"
					className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-sm text-quiet"
				>
					{isLong && "Saving…"}
				</span>
			</span>
			<span role="status" className={isFull ? cn("block", under) : "sr-only"}>
				{isFull && `A name has at most ${most} characters.`}
			</span>
			{failure && (
				<ErrorLine id={why} className={under}>
					{failure.isUnsure
						? `It may not be saved. ${failure.why} Enter tries again, Esc closes the field.`
						: `Not saved. ${failure.why} Enter tries again, Esc leaves the name as it was.`}
				</ErrorLine>
			)}
		</span>
	);
}
