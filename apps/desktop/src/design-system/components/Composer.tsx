// The composer (docs/design/design-system.md, sections 4 and 6; docs/design/workspace-interaction.md, section 2): one floating
// card with the chips that will be sent, the message, and a row with Attach, the preset, the model, Stop while a turn runs, and
// Send. These are the card and its words and nothing else: what a message is, where it goes and which presets there are come
// from the host. The message's field is the card's child, so that an editor that holds chips can take the place of the plain one.
import {
	ArrowUp,
	ChevronDown,
	Paperclip,
	Plus,
	Shield,
	Square,
	TriangleAlert,
} from "lucide-react";
import {
	type ChangeEvent,
	createContext,
	Fragment,
	type KeyboardEvent,
	type MouseEvent,
	type ReactNode,
	type Ref,
	type RefObject,
	useContext,
	useEffect,
	useId,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { growingButton } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { formatShortcut, REQUEST_KEY } from "../shortcuts";
import { CopyButton } from "./CopyButton";
import type { BeyondLimits } from "./limitsInForce";
import { PageLink } from "./Markdown";
import { DropdownMenu, type MenuEntry, platformKeys } from "./Menu";
import { type Mention, mentionsIn } from "./mentions";
import { kindOfEdit, type MessageEdit } from "./messageEdit";
import { type PermissionListProps, PermissionPopover } from "./Permissions";
import { REFER, type Refers, useReferring } from "./useReferring";

/** A press on Send or Stop leaves the caret in the field: the person goes on writing. */
const keepCaret = (event: MouseEvent) => event.preventDefault();

const STOP_KEY = "Mod+.";

/** A round control of the card's last row, 32 px. */
const round =
	"grid size-8 shrink-0 place-items-center rounded-full forced-colors:border";
/** A control with words in the same row. */
const pill =
	"inline-flex h-8 min-w-0 items-center gap-1 rounded-full px-2 text-sm text-quiet hover:bg-fill hover:text-chalk";

/** Which keys send a message. The other one starts a new line. `Mod+Enter` always sends. */
export type SendKey = "Enter" | "Mod+Enter";

/**
 * Enter sends, Shift+Enter starts a new line, Mod+Enter always sends, and while text is composed with an input method Enter never
 * does. A field that has used the key (a list that is open on `@`) has prevented its default, and nothing is sent.
 */
export function sends(event: KeyboardEvent, sendKey: SendKey): boolean {
	if (event.key !== "Enter" || event.shiftKey || event.altKey) return false;
	if (event.defaultPrevented) return false;
	// 229: the Enter that ends a composition, which WebKit sends after the composition has ended.
	if (event.nativeEvent.isComposing || event.keyCode === 229) return false;
	return event.metaKey || event.ctrlKey || sendKey === "Enter";
}

type Sending = {
	onSend: () => void;
	/** Why nothing can be sent now: "Write a message first". Send stays where it is and can be reached; it says so when pressed. */
	unavailable?: string;
	/** What sending does now, where it is not the plain thing: "Sent when the agent is done". */
	meaning?: string;
	sendKey?: SendKey;
};

/** Of an empty message box. Whoever looks sees that it is empty: it is only heard. */
export const WRITE_FIRST = "Write a message first";

/** Send as the button and as the key: where nothing can be sent, both say why, beside the field. */
function useSending({ onSend, unavailable, sendKey = "Enter" }: Sending) {
	const [told, setTold] = useState<string | null>(null);
	const send = () => {
		if (unavailable) setTold(unavailable);
		else {
			setTold(null);
			onSend();
		}
	};
	return {
		send,
		/** It is said until the reason has gone. */
		told: unavailable && told ? unavailable : null,
		onKeyDown: (event: KeyboardEvent) => {
			if (!sends(event, sendKey)) return;
			event.preventDefault();
			send();
		},
	};
}

function SendButton({
	send,
	unavailable,
	meaning,
	describedBy,
	className,
}: {
	send: () => void;
	unavailable?: string;
	meaning?: string;
	describedBy: string;
	className?: string;
}) {
	return (
		<Tooltip
			content="Send"
			shortcut={
				(unavailable || meaning) && (
					<span className="text-quiet">{unavailable ?? meaning}</span>
				)
			}
			side="top"
		>
			<button
				type="button"
				data-slot="send"
				aria-label="Send"
				aria-disabled={unavailable ? true : undefined}
				aria-describedby={unavailable || meaning ? describedBy : undefined}
				onMouseDown={keepCaret}
				onClick={send}
				className={cn(
					round,
					"bg-primary text-primary-foreground hover:bg-primary-hover active:bg-primary-press",
					"aria-disabled:cursor-not-allowed aria-disabled:bg-fill-hover aria-disabled:text-quiet forced-colors:aria-disabled:border-[GrayText] forced-colors:aria-disabled:text-[GrayText]",
					className,
				)}
			>
				<ArrowUp aria-hidden className="size-4" strokeWidth={2.25} />
			</button>
		</Tooltip>
	);
}

/**
 * How long Stop keeps its place after the turn has ended, in ms, and longer while the pointer or focus is on it: a second press must
 * land on nothing, neither on what would come under the pointer nor, by Enter, on a message that nobody meant to send.
 */
const STOP_STAYS = 1000;

/**
 * Stop, while there is something to stop. While the turn is stopping, and for a moment after it has ended, it stands where it stood
 * and does nothing: whoever presses it twice would otherwise press the control beside it.
 */
function StopButton({
	onStop,
	stopping = false,
	className,
}: {
	onStop?: () => void;
	stopping?: boolean;
	className?: string;
}) {
	const button = useRef<HTMLButtonElement>(null);
	const there = onStop !== undefined || stopping;
	const [stays, setStays] = useState(there);
	const [over, setOver] = useState(false);
	const [focused, setFocused] = useState(false);
	useEffect(() => {
		if (there) return setStays(true);
		if (over || focused) return;
		const timer = window.setTimeout(() => setStays(false), STOP_STAYS);
		return () => window.clearTimeout(timer);
	}, [there, over, focused]);
	if (!there && !stays) return null;
	// It may have ended by itself, just before the press: nothing says that the press did it.
	const says = stopping ? "Stopping" : there ? "Stop" : "The turn has ended";
	return (
		<Tooltip
			content={stopping ? "Stopping…" : says}
			shortcut={onStop && !stopping && <Kbd>{formatShortcut(STOP_KEY)}</Kbd>}
			side="top"
		>
			<button
				ref={button}
				type="button"
				data-slot="stop"
				aria-label={says}
				aria-disabled={!onStop || stopping || undefined}
				aria-keyshortcuts={platformKeys(STOP_KEY)}
				onMouseDown={keepCaret}
				onPointerEnter={() => setOver(true)}
				onPointerLeave={() => setOver(false)}
				onFocus={() => setFocused(true)}
				onBlur={() =>
					// The window that goes to the back takes no focus from it.
					setFocused(document.activeElement === button.current)
				}
				onClick={stopping ? undefined : onStop}
				className={cn(
					round,
					"bg-fill text-chalk hover:bg-fill-hover",
					"aria-disabled:cursor-default aria-disabled:bg-fill aria-disabled:text-quiet forced-colors:aria-disabled:border-[GrayText] forced-colors:aria-disabled:text-[GrayText]",
					className,
				)}
			>
				<Square aria-hidden className="size-3 fill-current" strokeWidth={0} />
			</button>
		</Tooltip>
	);
}

export type MessageFieldProps = {
	value: string;
	/** Without an edit it is not to be told from the browser: a word that its spelling check put right. */
	onChange: (value: string, edit?: MessageEdit) => void;
	/** The field's name for assistive technology: "Message to Agent 1". */
	label: string;
	/** What the field says while it is empty: "Ask about your data… (@ to refer)", "Sent when the agent is done". */
	placeholder: string;
	/** What "@" finds, and what was picked with it. Left out, "@" is a letter like any other. */
	refers?: Refers;
	ref?: Ref<HTMLTextAreaElement>;
};

/** Where the lines of the composer stand that are about the message: whoever comes to the field hears them there. */
const SaidOfIt = createContext<string | undefined>(undefined);

/**
 * The plain message field: two lines, and more as the person writes, up to eight or to what the panel has room for
 * (`--field-lines`, which the panel sets), then it scrolls. A copy of the text gives the field its height, in every browser.
 */
export function MessageField({
	value,
	onChange,
	label,
	placeholder,
	refers,
	ref,
}: MessageFieldProps) {
	const frame = useRef<HTMLDivElement>(null);
	const field = useRef<HTMLTextAreaElement>(null);
	const copy = useRef<HTMLDivElement>(null);
	/** It lies where the field's own letters are, or the marks would be through them. */
	const follow = () => {
		if (copy.current && field.current)
			copy.current.scrollTop = field.current.scrollTop;
	};
	// A browser can tell of a scroll before the line is there that it scrolled to.
	useLayoutEffect(follow);
	const referring = useReferring(refers, field, value);
	useImperativeHandle(ref, () => field.current as HTMLTextAreaElement, []);
	const start = useRef<number | null>(null);
	useEffect(() => {
		// React's own event of this name does not come for what is deleted.
		const before = ({ target }: Event) => {
			if (target instanceof HTMLTextAreaElement)
				start.current = target.selectionStart;
		};
		const el = frame.current;
		el?.addEventListener("beforeinput", before);
		return () => el?.removeEventListener("beforeinput", before);
	}, []);
	const editOf = (event: ChangeEvent<HTMLTextAreaElement>) => {
		const { inputType } = event.nativeEvent as InputEvent;
		const to = event.target.selectionEnd;
		const began = start.current;
		start.current = null;
		const by = kindOfEdit(inputType);
		// What is dropped comes where the pointer is, and not at the selection.
		const from = inputType === "insertFromDrop" ? to : (began ?? to);
		return by && { by, from, to };
	};
	const text =
		"col-start-1 row-start-1 min-w-0 whitespace-pre-wrap break-words px-4 pt-3 pb-1 text-base/[21px] low:px-2.5 low:py-1.5";
	const lines =
		"max-h-[calc(var(--field-lines,8)*21px+16px)] low:max-h-[calc(min(3,var(--field-lines,3))*21px+12px)]";
	return (
		<div
			ref={frame}
			className={cn("grid min-h-[58px] overflow-hidden low:min-h-8", lines)}
		>
			<div
				ref={copy}
				aria-hidden
				// Its own bar takes the room that the field's does, so that both break their lines at the same words.
				// Nobody marks what is under the field: a name that is not sent yet would go along with the words around it.
				className={cn(text, lines, "invisible select-none overflow-y-auto")}
			>
				<Marked
					text={value}
					picked={refers?.picked}
					left={referring.left}
					on={referring.on}
				/>
				{/* The last line has its height before anything is written on it. */}
				{"\u200b"}
			</div>
			<textarea
				ref={field}
				data-initial-focus
				data-slot="message-field"
				rows={1}
				value={value}
				{...referring.field}
				onChange={(event) => {
					const edit = editOf(event);
					onChange(event.target.value, edit);
					if (edit?.by !== "typing")
						referring.moved(edit?.by === "paste" ? "paste" : "other");
					else
						referring.moved(
							event.target.value.length < value.length ? "deleting" : "writing",
						);
				}}
				onScroll={() => {
					follow();
					referring.scrolled();
				}}
				aria-label={label}
				aria-describedby={useContext(SaidOfIt)}
				placeholder={placeholder}
				className={cn(
					text,
					lines,
					// Its letters have no ground of their own there: that would lie over the marks.
					refers && [
						"forced-colors:text-[CanvasText] forced-colors:placeholder:text-[GrayText] forced-colors:forced-color-adjust-none",
						"forced-colors:selection:bg-[Highlight] forced-colors:selection:text-[HighlightText]",
					],
					// The card shows that the person is in it.
					"h-full w-full resize-none scroll-py-2 overflow-y-auto bg-transparent text-chalk outline-none placeholder:text-quiet",
					"low:placeholder:text-transparent low:placeholder-shown:overflow-hidden",
				)}
			/>
			{referring.list}
			{!value && placeholder && (
				// In one row what an empty field says is one line that ends in an ellipsis. Browsers cut a text area's own hint through
				// a letter, or through the middle of its second line.
				<span
					aria-hidden
					data-slot="field-hint"
					className="pointer-events-none col-start-1 row-start-1 hidden truncate px-2.5 py-1.5 text-base/[21px] text-quiet low:block"
				>
					{placeholder}
				</span>
			)}
		</div>
	);
}

/** The text with what it refers to on a ground of its own. It lies under the field, whose letters stand over it. */
function Marked({
	text,
	picked,
	left,
	on,
}: {
	text: string;
	picked?: readonly Mention[];
	/** What looks like a reference and is none. */
	left: readonly { from: number; to: number }[];
	/** The one of these that something is said of. */
	on?: number;
}) {
	let done = 0;
	const parts = [
		...mentionsIn(text, picked).map((one) => ({ ...one, isLeft: false })),
		...left.map((one) => ({ ...one, isLeft: true })),
	]
		.sort((a, b) => a.from - b.from)
		.map(({ from, to, isLeft }) => {
			const before = text.slice(done, from);
			done = to;
			return (
				<Fragment key={from}>
					{before}
					{/* No `mark`: with forced colours a browser gives that a ground of its own, on which the letters cannot be read. */}
					<span
						data-slot={isLeft ? "mention-left" : "mention"}
						data-from={from}
						data-on={(isLeft && from === on) || undefined}
						className={cn(
							"visible text-transparent",
							isLeft
								? "underline decoration-2 decoration-dashed decoration-warning underline-offset-3 data-on:rounded-[5px] data-on:bg-warning/20 forced-colors:decoration-[CanvasText] forced-colors:data-on:decoration-solid"
								: "rounded-[5px] box-decoration-clone bg-line-2 shadow-[0_0_0_2px_var(--line-2)] forced-colors:outline",
						)}
					>
						{text.slice(from, to)}
					</span>
				</Fragment>
			);
		});
	return (
		<>
			{parts}
			{text.slice(done)}
		</>
	);
}

/** Something the composer has to say about the message that is being written: "From the next turn: Ask first". */
export type ComposerLine = {
	id: string;
	text: string;
	/** Something did not work, or may not have: it is not to be overlooked. */
	wrong?: boolean;
	action?: {
		label: string;
		onSelect: () => void;
		/** What has focus once the line has gone with this, by its `data-agent-spot`. Left out, it is the message box. */
		leadsTo?: string;
	};
};

function Lines({ id, lines }: { id: string; lines?: readonly ComposerLine[] }) {
	/** The button that the person is on, and the composer it is in. */
	const on = useRef<{ button: Element; within: Element | null }>(null);
	/** Where the button that was pressed last leads to. */
	const leads = useRef<string>(undefined);
	const goes = ({ target }: { target: EventTarget }) => {
		const button = (target as Element).closest("button");
		on.current = button && {
			button,
			within: button.closest("[data-slot^=composer]:not([data-slot$=lines])"),
		};
	};
	useLayoutEffect(() => {
		if (!on.current || on.current.button.isConnected) return;
		const { within } = on.current;
		on.current = null;
		// It went with what it was about. Whoever pressed it writes next, or goes on with what it leads to.
		if (document.activeElement !== document.body) return;
		const to =
			leads.current &&
			document.querySelector<HTMLElement>(
				`[data-agent-spot~="${leads.current}"]`,
			);
		(to || within?.querySelector<HTMLElement>("[data-initial-focus]"))?.focus();
	});
	if (!lines?.length) return null;
	return (
		<ul
			id={id}
			data-slot="composer-lines"
			onFocus={goes}
			onPointerDown={goes}
			onBlur={() => {
				// Another window in front changes nothing here.
				if (document.hasFocus()) on.current = null;
			}}
			className="grid gap-1 px-4 pt-1 text-sm text-quiet low:order-last low:basis-full low:px-2.5"
		>
			{lines.map(({ id, text, wrong, action }) => (
				<li
					key={id}
					className={cn(
						"flex flex-wrap items-center gap-x-2 gap-y-1",
						wrong && "text-chalk",
					)}
				>
					{wrong ? (
						<span className="flex min-w-0 items-start gap-1.5">
							<TriangleAlert
								aria-hidden
								className="mt-0.75 size-3.5 shrink-0 text-warning forced-colors:text-[color:CanvasText]"
							/>
							<span className="min-w-0">{text}</span>
						</span>
					) : (
						text
					)}
					{action && (
						<button
							type="button"
							onClick={() => {
								leads.current = action.leadsTo;
								action.onSelect();
							}}
							className={growingButton({ size: "sm" })}
						>
							{action.label}
						</button>
					)}
				</li>
			))}
		</ul>
	);
}

/**
 * What gives way beside the limits' name: the word after their number, the model's chevron, their own, and then the model's name. The
 * chevron says that there is a menu, and that of the limits is the one to be found.
 */
const NARROWER = [
	{ short: false, tight: "", alone: false },
	{ short: true, tight: "", alone: false },
	{ short: true, tight: "model", alone: false },
	{ short: true, tight: "both", alone: false },
	{ short: true, tight: "", alone: true },
	{ short: true, tight: "both", alone: true },
] as const;

/**
 * How much the limits' button says: their name always, whole, and how many exceptions there are. It takes the first of `NARROWER`
 * in which nothing is cut, with `data-tight` and `data-alone` on the row; and says whether the model has left it, for the menu of
 * "+" holds that then. It is measured before the frame is drawn, and again when the row changes.
 */
function useFitting(control: RefObject<HTMLElement | null>) {
	const [alone, setAlone] = useState(false);
	const fit = useRef(() => {});
	fit.current = () => {
		const el = control.current;
		const row = el?.parentElement;
		if (!el || !row) return;
		const forms = [...el.querySelectorAll<HTMLElement>("[data-form]")];
		for (const way of NARROWER) {
			if (way.tight) row.dataset.tight = way.tight;
			else delete row.dataset.tight;
			row.toggleAttribute("data-alone", way.alone);
			const shown = forms[way.short ? forms.length - 1 : 0];
			for (const form of forms)
				form.toggleAttribute("data-out", form !== shown);
			if (shown.scrollWidth <= shown.clientWidth) break;
		}
		setAlone(row.hasAttribute("data-alone"));
	};
	useLayoutEffect(() => fit.current());
	useEffect(() => {
		const row = control.current?.parentElement;
		if (!row) return;
		const observer = new ResizeObserver(() => fit.current());
		observer.observe(row);
		// Stop comes and goes, and the row stays as wide as it is.
		const parts = new MutationObserver(() => fit.current());
		parts.observe(row, { childList: true });
		return () => {
			observer.disconnect();
			parts.disconnect();
		};
	}, [control]);
	return alone;
}

/** Whether the panel has made the composer one row: how it looks is CSS, and what its menu holds and is called has to be told. */
function useLow(card: RefObject<HTMLElement | null>, own: boolean) {
	const [low, setLow] = useState(own);
	useLayoutEffect(() => {
		const around = card.current?.parentElement;
		const look = () => setLow(own || around?.hasAttribute("data-low") === true);
		look();
		if (!around) return;
		const observer = new MutationObserver(look);
		observer.observe(around, { attributeFilter: ["data-low"] });
		return () => observer.disconnect();
	}, [card, own]);
	return low;
}

export type ComposerPreset = {
	/** "Work in this project". */
	label: string;
	/** What goes beyond it: "1 exception", "+1", and the sentence that says it (`limitsInForce`). */
	beyond?: BeyondLimits;
	/** The session runs with no limits: the button has the warning glyph, as the title row has. */
	noLimits?: boolean;
	entries: MenuEntry[];
	/** What "Permissions…" shows, the menu's last entry. */
	permissions?: PermissionListProps;
};

export type ComposerProps = Sending & {
	/** The card's name for assistive technology: "Message to Agent 1". */
	label: string;
	/** The chips that will be sent: a `ContextTray`. */
	tray?: ReactNode;
	/** The names of all that goes with the message, as in the strip: a low composer says how many there are. */
	attached?: readonly string[];
	/** What there is to say about the message or about the next turn. */
	lines?: readonly ComposerLine[];
	/** The message's field. */
	children: ReactNode;
	/** One that `refers` opens the list of what there is to refer to, in the message's field. */
	attach: (MenuEntry & { refers?: true })[];
	/** Nothing goes along with what is written now: "+" keeps its place, and leads nowhere. */
	attachOff?: boolean;
	preset: ComposerPreset;
	/** The model, and the runtime's label, which stands at the head of the model's menu. */
	model: { label: string; runtime: string; entries: MenuEntry[] };
	/** A turn runs, and this stops it. */
	onStop?: () => void;
	/** Stop was pressed, and the turn has not ended yet. */
	stopping?: boolean;
	/** Nothing goes out from here any more: what was written stands there, and the limits, the model and "+" say nothing any more. */
	over?: boolean;
	/**
	 * One row, in a low panel: the field, how much goes with the message, "+", the limits, Stop and Send. The chips show while the
	 * card has focus, and the menu of "+" has the model and the limits as well. Where the card is narrow the limits' name has no
	 * room in it: there the button stands only while something goes beyond them, and then the controls have a second row.
	 */
	low?: boolean;
	className?: string;
};

export function Composer({
	label,
	tray,
	attached = [],
	lines,
	children,
	attach,
	attachOff = false,
	preset,
	model,
	onStop,
	stopping,
	over = false,
	low = false,
	className,
	...sending
}: ComposerProps) {
	const reasonId = useId();
	const linesId = useId();
	const card = useRef<HTMLDivElement>(null);
	const { send, told, onKeyDown } = useSending(sending);
	const beyond = over ? undefined : preset.beyond;
	/** It has to be in sight: some commands, or all of them, run without limits. */
	const mustShow = beyond !== undefined || (!over && preset.noLimits === true);
	const PresetGlyph = preset.noLimits ? TriangleAlert : Shield;
	const presetButton = useRef<HTMLButtonElement>(null);
	const plus = useRef<HTMLButtonElement>(null);
	const alone = useFitting(presetButton);
	const oneRow = useLow(card, low);
	/** The menu of "+" has what the row has no place for. */
	const holdsAll = oneRow || alone;
	const hasPlus = !over && (holdsAll || attach.length > 0);
	/** It keeps its place, and leads nowhere. */
	const plusOff = attachOff && !holdsAll;
	/** The menu of "+" while it stands open, and what it held as it opened: that stays under the pointer when the card changes its form. */
	const [menuOfPlus, setMenuOfPlus] = useState<"all" | "attach" | "rest">();
	// It has gone with its button. With the button there again it would open by itself, over what the person is at by then.
	if (menuOfPlus && !hasPlus) setMenuOfPlus(undefined);
	const plusHolds =
		menuOfPlus ?? (!holdsAll ? "attach" : attachOff ? "rest" : "all");
	const [permissionsOpen, setPermissionsOpen] = useState(false);
	/** The list opens when the menu that leads to it has gone, and has the focus that the menu would give its button. */
	const goingOn = useRef(false);
	const field = () =>
		card.current?.querySelector<HTMLElement>("[data-initial-focus]");
	/** The entry was chosen that refers: the field takes over as soon as the menu has gone. */
	const toRefer = useRef(false);
	const attaches = attach.map((entry) => {
		const { refers, ...plain } = entry;
		if (!refers) return plain;
		const onSelect = () => {
			toRefer.current = true;
		};
		return { ...plain, onSelect };
	}) as MenuEntry[];
	const refer = (typed?: string) =>
		field()?.dispatchEvent(new CustomEvent(REFER, { detail: typed }));
	/**
	 * Where "+" opens the list itself, whoever presses it writes a name. In the menu that it opens in a small window those letters
	 * would choose a model, or limits that let the agent do more: there they are a name too.
	 */
	const referTo = (typed: string) => {
		wroteOn.current = true;
		flushSync(() => setMenuOfPlus(undefined));
		refer(typed === "@" ? "" : typed);
	};
	const wroteOn = useRef(false);
	const canRefer = !attachOff && attach.some(({ refers }) => refers);
	/** That is all there is to attach: a menu would only be one more press. */
	const refersOnly =
		plusHolds === "attach" && attach.length === 1 && attach[0].refers;
	const onCloseAutoFocus = (event: Event) => {
		if (wroteOn.current) {
			wroteOn.current = false;
			return event.preventDefault();
		}
		if (toRefer.current) {
			toRefer.current = false;
			event.preventDefault();
			refer();
			return;
		}
		if (!goingOn.current) return;
		goingOn.current = false;
		event.preventDefault();
		setPermissionsOpen(true);
	};
	const choices = preset.entries.filter(({ type }) => type === "radio");
	const facts = preset.entries.filter(({ type }) => type !== "radio");
	const limits: MenuEntry[] = [
		// The way to the list stands under the choice and over what only tells: in a low window the menu ends before that does.
		...choices,
		...(preset.permissions
			? ([
					{ type: "separator", id: "s-permissions" },
					{
						id: "permissions",
						label: "Permissions…",
						name: ["Permissions…", beyond?.words].filter(Boolean).join(", "),
						mark: beyond?.words,
						onSelect: () => {
							goingOn.current = true;
						},
					},
				] satisfies MenuEntry[])
			: []),
		...facts,
	];
	const models: MenuEntry[] = [
		{ type: "heading", id: "h-runtime", label: model.runtime },
		...model.entries,
	];
	const all: MenuEntry[] = [
		...(attach.length > 0 && plusHolds === "all"
			? ([
					// One entry says by itself what it is.
					...(attaches.length > 1
						? [{ type: "heading" as const, id: "h-attach", label: "Attach" }]
						: []),
					...attaches,
					{ type: "separator", id: "s-model" },
				] satisfies MenuEntry[])
			: []),
		...models,
		{ type: "separator", id: "s-limits" },
		// Its own button says what they are: among others they have to be told apart.
		{ type: "heading", id: "h-limits", label: "Limits of this session" },
		...limits,
	];
	return (
		// biome-ignore lint/a11y/useSemanticElements: a fieldset would head the group with a legend that nobody should see
		<div
			ref={card}
			role="group"
			aria-label={label}
			data-slot="composer"
			// A press on the card and beside its controls is a press on the message. The card can hold focus, because Safari's engine
			// gives a button none when it is pressed, and the chips of the low form show while focus is in the card.
			tabIndex={-1}
			onMouseDown={(event) => {
				const at = event.target as HTMLElement;
				if (
					!event.currentTarget.contains(at) ||
					at.closest(
						'button, a, input, textarea, [contenteditable], [role="group"] [tabindex]',
					)
				)
					return;
				event.preventDefault();
				field()?.focus();
			}}
			data-low={low || undefined}
			className={cn(
				"group/composer @container/composer floating rounded-3xl shadow-card outline-none",
				// The caret says where the person writes; the card's edge says so from further away.
				"focus-within:shadow-[0_0_0_1.5px_var(--outline),0_6px_20px_rgb(15_20_30/0.06)] forced-colors:focus-within:outline-2 forced-colors:focus-within:outline-solid",
				// What is dragged over it can be let go here.
				"data-over:shadow-[0_0_0_2px_var(--chalk)] forced-colors:data-over:outline-4 forced-colors:data-over:outline-solid",
				"low:flex low:flex-wrap low:items-end low:pr-1.5 low:pb-1.5",
				className,
			)}
		>
			{tray && (
				<div
					data-slot="composer-tray"
					className="px-3 pt-2.5 low:hidden low:basis-full low:pb-0.5 low:group-focus-within/composer:block group-data-bare/writes:hidden!"
				>
					{tray}
				</div>
			)}
			{/* biome-ignore lint/a11y/noStaticElementInteractions: the keys are the field's, which is inside */}
			<div
				data-slot="composer-field"
				onKeyDown={onKeyDown}
				className="min-w-0 low:mt-1.5 low:ml-1.5 low:flex-1"
			>
				<SaidOfIt value={lines?.length ? linesId : undefined}>
					{children}
				</SaidOfIt>
			</div>
			<Lines id={linesId} lines={lines} />
			<p
				role="status"
				className={cn(
					// Empty it is still there for assistive technology, which has to know it before it says something.
					"px-4 text-sm text-quiet empty:sr-only low:order-last low:basis-full",
					told && (told === WRITE_FIRST ? "sr-only" : "pb-1"),
				)}
			>
				{told}
			</p>
			<span id={reasonId} hidden>
				{sending.unavailable ?? sending.meaning}
			</span>
			<div className="flex items-center gap-0.5 px-2 pt-1 pb-2 low:contents">
				{attached.length > 0 && (
					// In one row the chips are not to be seen until the person is in the card: this says that there are some.
					<AttachedCount
						attached={attached}
						onClick={() => field()?.focus()}
						className={cn(
							"hidden low:mx-1 low:inline-flex low:group-focus-within/composer:not-focus:hidden",
							// It ends its row, over Send.
							mustShow && "low:@max-[560px]/composer:mr-0",
						)}
					/>
				)}
				{mustShow && (
					// From here on it is the second row of a card that is low and narrow. This is the room between the two.
					<span
						aria-hidden
						className="hidden h-1 basis-full low:@max-[560px]/composer:block"
					/>
				)}
				{hasPlus && (
					<DropdownMenu
						entries={plusHolds === "attach" ? attaches : all}
						open={menuOfPlus !== undefined}
						// One that stands open already goes on: closed under the pointer, the press on it would be one on what lies below.
						onOpenChange={(to) => {
							const opens = to && !plusOff;
							if (opens && refersOnly) refer();
							else setMenuOfPlus(opens ? plusHolds : undefined);
						}}
						label={plusHolds === "attach" ? "Attach" : ALL}
						onType={canRefer ? referTo : undefined}
						side="top"
						onCloseAutoFocus={onCloseAutoFocus}
						goesOnTo={field}
					>
						<Tooltip
							content={
								holdsAll
									? ALL
									: plusOff
										? "An answer is words alone"
										: refersOnly
											? "From the project…"
											: "Attach"
							}
							shortcut={refersOnly && !plusOff && <Kbd>@</Kbd>}
							side="top"
						>
							<button
								ref={plus}
								type="button"
								data-slot="attach"
								// It keeps the focus that it has.
								aria-disabled={plusOff || undefined}
								aria-label={holdsAll ? ALL : "Attach"}
								{...(refersOnly && { "aria-haspopup": "listbox" as const })}
								className={cn(
									round,
									"text-quiet aria-expanded:bg-fill",
									// It is what opened it, and closes it.
									refersOnly &&
										"group-has-[[data-lists]]/composer:bg-fill group-has-[[data-lists]]/composer:text-chalk",
									plusOff
										? "cursor-default opacity-40"
										: "hover:bg-fill hover:text-chalk",
								)}
							>
								<Plus aria-hidden className="size-4" />
							</button>
						</Tooltip>
					</DropdownMenu>
				)}
				{!over && (
					<DropdownMenu
						entries={limits}
						label="Limits of this session"
						side="top"
						onCloseAutoFocus={onCloseAutoFocus}
						goesOnTo={field}
					>
						<Tooltip
							content={beyond && `${preset.label}. ${beyond.says}`}
							side="top"
							// Their name alone is whole on the button.
							when={() => beyond !== undefined}
						>
							<button
								ref={presetButton}
								type="button"
								// "No limits" in the title row leads here.
								data-agent-spot="preset"
								data-slot="preset"
								aria-label={`Limits: ${[preset.label, beyond?.words].filter(Boolean).join(" · ")}`}
								aria-describedby={beyond && `${reasonId}-limits`}
								className={cn(
									pill,
									preset.noLimits && "font-medium text-warning",
									"low:shrink-0",
									// The menu of "+" has them.
									!mustShow && "low:@max-[560px]/composer:hidden",
								)}
							>
								<PresetGlyph aria-hidden className="size-4 shrink-0" />
								{beyond ? (
									<>
										<span data-form className={cn(form, "low:hidden!")}>
											{preset.label} · {beyond.words}
										</span>
										<span data-form className={cn(form, "low:inline!")}>
											{preset.label} {beyond.short}
										</span>
									</>
								) : (
									<span data-form className={form}>
										{preset.label}
									</span>
								)}
								<ChevronDown
									aria-hidden
									className="size-3 shrink-0 low:hidden in-data-[tight=both]:hidden"
								/>
							</button>
						</Tooltip>
					</DropdownMenu>
				)}
				{!over && preset.permissions && (
					<PermissionPopover
						{...preset.permissions}
						open={permissionsOpen}
						onOpenChange={setPermissionsOpen}
						anchor={() =>
							[presetButton.current, plus.current].find(
								(el) => el !== null && el.getClientRects().length > 0,
							) ?? null
						}
					/>
				)}
				{beyond && (
					<span id={`${reasonId}-limits`} hidden>
						{preset.label}. {beyond.says}
					</span>
				)}
				<span
					className={cn(
						"flex-1 low:hidden",
						mustShow && "low:@max-[560px]/composer:block",
					)}
				/>
				{!over && (
					<DropdownMenu
						entries={models}
						label="Model"
						side="top"
						align="end"
						goesOnTo={field}
					>
						<button
							type="button"
							data-slot="model"
							aria-label={`Model: ${
								// Where it has no model to name, it is called by the runtime itself.
								model.runtime.startsWith(model.label)
									? model.runtime
									: `${model.label}, ${model.runtime}`
							}`}
							className={cn(pill, "shrink-0 low:hidden in-data-alone:hidden")}
						>
							{model.label}
							<ChevronDown
								aria-hidden
								className="size-3 in-data-tight:hidden"
							/>
						</button>
					</DropdownMenu>
				)}
				<StopButton onStop={onStop} stopping={stopping} className="ml-0.5" />
				<SendButton
					send={send}
					unavailable={sending.unavailable}
					meaning={sending.meaning}
					describedBy={reasonId}
					className="ml-0.5"
				/>
			</div>
		</div>
	);
}

/** One of the forms of the limits' name, of which one shows. */
const form = "min-w-0 overflow-hidden whitespace-nowrap data-out:hidden";

/** The menu of "+" where it holds all, by what that is. */
const ALL = "Attach, model and limits";

/** How much goes with the message, where its chips are not to be seen; the names are for assistive technology. */
function AttachedCount({
	attached,
	onClick,
	className,
}: {
	attached: readonly string[];
	onClick: () => void;
	className?: string;
}) {
	const count = `${attached.length} attached`;
	return (
		<button
			type="button"
			data-slot="attached-count"
			onClick={onClick}
			aria-label={
				attached.length > 0
					? `${count}: ${attached.join(", ")}. Show them`
					: `${count}. Show the message`
			}
			className={cn(
				"inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-fill px-2.5 text-sm text-chalk hover:bg-fill-hover forced-colors:border",
				className,
			)}
		>
			<Paperclip
				aria-hidden
				className="size-3.5 text-word-2 forced-colors:text-[color:CanvasText]"
			/>
			{count}
		</button>
	);
}

export type ComposerStripProps = Sending & {
	label: string;
	/** The names of all that goes with the message, "Your view" first: "RNA-001 Stem 3". Left out where nothing can go with it. */
	attached?: readonly string[];
	/** A selection was just added: the count says so beside itself. */
	added?: boolean;
	/** Opens the agent panel, where they are. */
	onAttached: () => void;
	/** The person has come to it. */
	onFocus?: () => void;
	/** The message's field. */
	children: ReactNode;
	/** While a turn runs: its live line, and Stop. */
	live?: ReactNode;
	onStop?: () => void;
	/** Stop was pressed, and the turn has not ended yet. */
	stopping?: boolean;
	/** How the turn ended that ran while the strip was in sight: "Stopped by you · 12:40". */
	ended?: string;
	/** "Codex asks to run a command", "2 requests waiting": Show opens the agent panel at it. */
	waiting?: string;
	onShow?: () => void;
	/** What was asked, beside what became of it: the person's own words, or the first line of them. */
	asked?: string;
	/** Opens the agent panel at the turn that runs, or at how it ended. */
	onShowTurn?: () => void;
	/** What has to be read before the first message: a `FirstMessageNotice`. */
	notice?: ReactNode;
	/** What there is to say about the message or about the next turn. */
	lines?: readonly ComposerLine[];
	className?: string;
};

/** The composer in one row, at the canvas's foot, where one main region shows at a time. It is the same message as in the panel. */
export function ComposerStrip({
	label,
	attached,
	added = false,
	onAttached,
	onFocus,
	children,
	live,
	ended,
	onStop,
	stopping,
	waiting,
	asked,
	onShow,
	onShowTurn,
	notice,
	lines,
	className,
	...sending
}: ComposerStripProps) {
	const reasonId = useId();
	const linesId = useId();
	const { send, told, onKeyDown } = useSending(sending);
	return (
		// biome-ignore lint/a11y/useSemanticElements: a fieldset would head the group with a legend that nobody should see
		<div
			role="group"
			aria-label={label}
			data-slot="composer-one-row"
			onFocus={onFocus}
			className={cn("grid grid-cols-1 gap-1.5", className)}
		>
			{notice}
			{(live || waiting || ended) && (
				<div className="flex min-h-7 items-center gap-2 pl-1 text-sm">
					{/* One line: where what was asked has no room for some words beside the rest, it goes to a second one, out of sight. */}
					<div className="flex h-5 min-w-0 flex-1 flex-wrap items-center gap-x-2.5 overflow-hidden">
						<div className="min-w-0 max-w-full">
							{waiting ? (
								<p className="truncate text-agent">{waiting}</p>
							) : (
								live || (
									<p data-slot="ended" className="truncate text-chalk">
										{ended}
									</p>
								)
							)}
						</div>
						{asked && (
							<p
								data-slot="asked"
								className="h-5 min-w-[14ch] flex-1 truncate text-quiet"
							>
								“{asked}”
							</p>
						)}
					</div>
					{waiting && onShow ? (
						<Tooltip
							content="Go to the request"
							shortcut={<Kbd>{formatShortcut(REQUEST_KEY)}</Kbd>}
						>
							<button
								type="button"
								// `F6` stops here before it stops at the field.
								data-shows-request
								aria-keyshortcuts={platformKeys(REQUEST_KEY)}
								onClick={onShow}
								// Its word ends on the inset that the line starts on.
								className={cn(growingButton({ size: "sm" }), "-mr-1.5")}
							>
								Show
							</button>
						</Tooltip>
					) : (
						onShowTurn && (
							<Tooltip content={ended ? "Go to the answer" : "Go to the turn"}>
								<button
									type="button"
									onClick={onShowTurn}
									className={cn(growingButton({ size: "sm" }), "-mr-1.5")}
								>
									Show
								</button>
							</Tooltip>
						)
					)}
				</div>
			)}
			<div
				data-low
				className="group/composer floating flex items-end rounded-[22px] p-1.5 shadow-card focus-within:shadow-[0_0_0_1.5px_var(--outline)] forced-colors:focus-within:outline-2"
			>
				{attached && <AttachedCount attached={attached} onClick={onAttached} />}
				{added && (
					<span className="self-center pl-2 text-sm text-quiet">Added</span>
				)}
				{/* biome-ignore lint/a11y/noStaticElementInteractions: the keys are the field's, which is inside */}
				<div onKeyDown={onKeyDown} className="min-w-0 flex-1">
					<SaidOfIt value={lines?.length ? linesId : undefined}>
						{children}
					</SaidOfIt>
				</div>
				<StopButton onStop={onStop} stopping={stopping} className="ml-0.5" />
				<SendButton
					send={send}
					unavailable={sending.unavailable}
					meaning={sending.meaning}
					describedBy={reasonId}
					className="ml-0.5"
				/>
			</div>
			<Lines id={linesId} lines={lines} />
			<p role="status" className="px-4 text-sm text-quiet empty:sr-only">
				{told}
			</p>
			<span id={reasonId} hidden>
				{sending.unavailable ?? sending.meaning}
			</span>
		</div>
	);
}

export type FirstMessageNoticeProps = {
	/** Where the message goes, and on which credential: one sentence. */
	where: string;
	/** What the agent may do without asking: the preset's short line. */
	may: string;
	/** The strings of the preset and of the network setting, in full. Where they only repeat `may` there is nothing to open. */
	all: readonly string[];
	/** While the preset is No limits they stand open. */
	startsOpen?: boolean;
	/** The person's own settings of the runtime, when it loaded any; `onShow` opens the list. */
	own?: { text: string; onShow: () => void };
	/** The terms that hold for the sign-in, one for each case where nobody can say which it is. */
	terms?: readonly SignInTerms[];
	className?: string;
};
type ProviderPage = { label: string; href: string };
export type SignInTerms = {
	/** "ChatGPT sign-in (Plus)" */
	method: string;
	under: readonly ProviderPage[];
	/** Whether what is sent may be used for training: a sentence. */
	training: string;
	/** Where the provider says that. */
	source: ProviderPage;
};

/** Before the first message to a runtime: where it goes, and what the agent may do without asking. */
export function FirstMessageNotice({
	where,
	may,
	all,
	startsOpen = false,
	own,
	terms = [],
	className,
}: FirstMessageNoticeProps) {
	const more = all.filter((text) => text !== may);
	const id = useId();
	/** One of its parts at a time: they open in the same place. */
	const [open, setOpen] = useState<"all" | "terms" | undefined>(
		startsOpen ? "all" : undefined,
	);
	const parts = [
		...(more.length > 0
			? [{ part: "all", label: "All it can do without asking" } as const]
			: []),
		...(terms.length > 0
			? [{ part: "terms", label: "Used for training?" } as const]
			: []),
	];
	return (
		<section
			aria-label="Before your first message"
			data-slot="first-message-notice"
			className={cn(
				"rounded-[14px] bg-ink px-3.5 py-3 text-sm text-quiet forced-colors:border",
				className,
			)}
		>
			<p>
				<strong className="font-medium text-chalk">{where}</strong> {may}
			</p>
			{own && (
				<p className="mt-1">
					{own.text}{" "}
					<button
						type="button"
						onClick={own.onShow}
						className={cn(growingButton({ size: "sm" }), "ml-0.5")}
					>
						Show
					</button>
				</p>
			)}
			{parts.length > 0 && (
				<div className="mt-1 flex flex-wrap gap-x-4">
					{parts.map(({ part, label }) => (
						<button
							key={part}
							type="button"
							aria-expanded={open === part}
							aria-controls={`${id}-${part}`}
							onClick={() => setOpen(open === part ? undefined : part)}
							className="group -mx-1.5 inline-flex min-h-(--target-min) items-center gap-1.5 rounded-sm px-1.5 hover:text-chalk"
						>
							{label}
							<ChevronDown
								aria-hidden
								className="size-3 transition-transform group-aria-expanded:rotate-180"
							/>
						</button>
					))}
				</div>
			)}
			<div id={`${id}-all`} hidden={open !== "all"}>
				{more.map((text) => (
					<p key={text} className="pt-1.5 text-chalk">
						{text}
					</p>
				))}
			</div>
			<div id={`${id}-terms`} hidden={open !== "terms"}>
				{terms.length > 1 && (
					<p className="pt-1.5">Studio cannot tell which of these is yours.</p>
				)}
				{terms.map(({ method, under, training, source }) => (
					<div key={method} className="pt-1.5">
						<p className="font-medium text-chalk">{method}</p>
						<p>
							{under.map(({ label, href }, i) => (
								<span key={href}>
									{i > 0 && " · "}
									<PageLink to={href}>{label}</PageLink>
								</span>
							))}
						</p>
						<p>
							{training} <PageLink to={source.href}>{source.label}</PageLink>
						</p>
					</div>
				))}
			</div>
		</section>
	);
}

export type MissingNoticeProps = {
	/** "Codex is not signed in" */
	title: string;
	/** What to do about it, in a sentence or two. */
	says: string;
	/** What the person gives in a terminal, word for word. */
	command?: string;
	/** Where the makers of what is missing say how to get it. One whose name stands in `says` is led to from there. */
	pages?: readonly { label: string; href: string }[];
	/** When and where Studio looked last: a second look that finds the same is not to seem none. */
	looked?: string;
	/** It is being looked for again. */
	looking?: boolean;
	onLookAgain: () => void;
	className?: string;
};

/** What keeps a session from beginning, in the place of the notice before the first message, with one step to take. */
export function MissingNotice({
	title,
	says,
	command,
	pages = [],
	looked,
	looking = false,
	onLookAgain,
	className,
}: MissingNoticeProps) {
	const inSays = pages.find(({ label }) => says.includes(label));
	const [before, after] = inSays ? says.split(inSays.label, 2) : [says];
	return (
		<section
			aria-label="Before you can ask"
			data-slot="missing-notice"
			data-agent-spot="missing"
			tabIndex={-1}
			className={cn(
				"rounded-[14px] bg-ink px-3.5 py-3 text-sm text-quiet forced-colors:border",
				className,
			)}
		>
			<div className="relative">
				{/* It is said when it comes, whole, and when another look has found something else, or the same again. */}
				<div role="status">
					<p className="flex items-start gap-1.5 font-medium text-chalk">
						<TriangleAlert
							aria-hidden
							className="mt-0.5 size-3.5 shrink-0 text-warning forced-colors:text-[color:CanvasText]"
						/>
						{title}
					</p>
					<p className="mt-1">
						{before}
						{inSays && <PageLink to={inSays.href}>{inSays.label}</PageLink>}
						{after}
					</p>
					{command && (
						<p className="mt-2 rounded-md bg-fill py-1.75 pr-10 pl-2.5 forced-colors:border">
							<code className="block break-all font-mono text-xs/[18px] text-chalk select-text">
								{command}
							</code>
						</p>
					)}
				</div>
				{command && (
					// Beside what is said, for a button in there would be read as a part of it.
					<span className="absolute right-0.5 bottom-0.5">
						<CopyButton label="Copy the command" text={() => command} />
					</span>
				)}
			</div>
			<p role="status" className="mt-2 empty:sr-only">
				{looked}
			</p>
			<div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
				<button
					type="button"
					aria-disabled={looking || undefined}
					onClick={looking ? undefined : onLookAgain}
					className={growingButton({ size: "sm" })}
				>
					{looking ? "Looking…" : "Look again"}
				</button>
				{pages
					.filter((page) => page !== inSays)
					.map(({ label, href }) => (
						<PageLink key={href} to={href}>
							{label}
						</PageLink>
					))}
			</div>
		</section>
	);
}
