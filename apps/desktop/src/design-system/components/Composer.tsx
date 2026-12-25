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
	type KeyboardEvent,
	type MouseEvent,
	type ReactNode,
	type Ref,
	useId,
	useState,
} from "react";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Kbd } from "@/components/ui/kbd";
import { isCut, Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { formatShortcut } from "../shortcuts";
import { DropdownMenu, type MenuEntry, platformKeys } from "./Menu";

/** A press on Send or Stop leaves the caret in the field: the person goes on writing. */
const keepCaret = (event: MouseEvent) => event.preventDefault();

const STOP_KEY = "Mod+.";

/** A round control of the card's last row, 32 px. */
const round =
	"grid size-8 shrink-0 place-items-center rounded-full forced-colors:border";
/** A control with words in the same row. */
const pill =
	"inline-flex h-8 min-w-0 items-center gap-1.25 rounded-full px-2.25 text-sm text-quiet hover:bg-fill hover:text-chalk";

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
	/** What sending does now, where it is not the plain thing: "Will be held until this turn ends". */
	meaning?: string;
	sendKey?: SendKey;
};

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

function StopButton({
	onStop,
	className,
}: {
	onStop: () => void;
	className?: string;
}) {
	return (
		<Tooltip
			content="Stop"
			shortcut={<Kbd>{formatShortcut(STOP_KEY)}</Kbd>}
			side="top"
		>
			<button
				type="button"
				data-slot="stop"
				aria-label="Stop"
				aria-keyshortcuts={platformKeys(STOP_KEY)}
				onMouseDown={keepCaret}
				onClick={onStop}
				className={cn(
					round,
					"bg-fill text-chalk hover:bg-fill-hover",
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
	onChange: (value: string) => void;
	/** The field's name for assistive technology: "Message to Agent 1". */
	label: string;
	/** What the field says while it is empty: "Ask about your data… (@ to refer)", "Will be held until this turn ends". */
	placeholder: string;
	ref?: Ref<HTMLTextAreaElement>;
};

/**
 * The plain message field: two lines, and more as the person writes, up to eight or to what the panel has room for
 * (`--field-lines`, which the panel sets), then it scrolls. A copy of the text gives the field its height, in every browser.
 */
export function MessageField({
	value,
	onChange,
	label,
	placeholder,
	ref,
}: MessageFieldProps) {
	const text =
		"col-start-1 row-start-1 min-w-0 whitespace-pre-wrap break-words px-4 pt-3 pb-1 text-base/[21px] low:px-2.5 low:py-1.5";
	const lines =
		"max-h-[calc(var(--field-lines,8)*21px+16px)] low:max-h-[calc(min(3,var(--field-lines,3))*21px+12px)]";
	return (
		<div className={cn("grid min-h-[58px] overflow-hidden low:min-h-8", lines)}>
			<div aria-hidden className={cn(text, lines, "invisible overflow-hidden")}>
				{/* The last line has its height before anything is written on it. */}
				{`${value}​`}
			</div>
			<textarea
				ref={ref}
				data-initial-focus
				data-slot="message-field"
				rows={1}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				aria-label={label}
				placeholder={placeholder}
				className={cn(
					text,
					lines,
					// The card shows that the person is in it.
					"h-full w-full resize-none overflow-y-auto bg-transparent text-chalk outline-none placeholder:text-quiet",
				)}
			/>
		</div>
	);
}

export type ComposerPreset = {
	/** "Work in this project". */
	label: string;
	/** What goes beyond it: "network on", "1 command without limits". */
	beyond?: string;
	/** The session runs with no limits: the button has the warning glyph, as the title row has. */
	noLimits?: boolean;
	entries: MenuEntry[];
};

export type ComposerProps = Sending & {
	/** The card's name for assistive technology: "Message to Agent 1". */
	label: string;
	/** The chips that will be sent: a `ContextTray`. */
	tray?: ReactNode;
	/** The message's field. */
	children: ReactNode;
	attach: MenuEntry[];
	preset: ComposerPreset;
	/** The model, and the runtime's label, which stands at the head of the model's menu. */
	model: { label: string; runtime: string; entries: MenuEntry[] };
	/** A turn runs, and this stops it. */
	onStop?: () => void;
	/** One row, in a low panel: the field, the preset's shield, Stop and Send. The chips show while the card has focus. */
	low?: boolean;
	className?: string;
};

export function Composer({
	label,
	tray,
	children,
	attach,
	preset,
	model,
	onStop,
	low = false,
	className,
	...sending
}: ComposerProps) {
	const reasonId = useId();
	const { send, told, onKeyDown } = useSending(sending);
	const presetWords = [preset.label, preset.beyond].filter(Boolean).join(" · ");
	const PresetGlyph = preset.noLimits ? TriangleAlert : Shield;
	return (
		// biome-ignore lint/a11y/useSemanticElements: a fieldset would head the group with a legend that nobody should see
		<div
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
				event.currentTarget
					.querySelector<HTMLElement>("[data-initial-focus]")
					?.focus();
			}}
			data-low={low || undefined}
			className={cn(
				"group/composer floating rounded-3xl shadow-card outline-none",
				// The caret says where the person writes; the card's edge says so from further away.
				"focus-within:shadow-[0_0_0_1.5px_var(--outline),0_6px_20px_rgb(15_20_30/0.06)] forced-colors:focus-within:outline-2 forced-colors:focus-within:outline-solid",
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
				{children}
			</div>
			<p
				role="status"
				className={cn(
					// Empty it is still there for assistive technology, which has to know it before it says something.
					"px-4 text-sm text-quiet empty:sr-only low:order-last low:basis-full",
					told && "pb-1",
				)}
			>
				{told}
			</p>
			<span id={reasonId} hidden>
				{sending.unavailable ?? sending.meaning}
			</span>
			<div className="flex items-center gap-0.5 px-2 pt-1 pb-2 low:contents">
				<DropdownMenu entries={attach} label="Attach" side="top">
					<Tooltip content="Attach" side="top">
						<button
							type="button"
							data-slot="attach"
							aria-label="Attach"
							className={cn(
								round,
								"text-quiet hover:bg-fill hover:text-chalk aria-expanded:bg-fill low:hidden",
							)}
						>
							<Plus aria-hidden className="size-4" />
						</button>
					</Tooltip>
				</DropdownMenu>
				<DropdownMenu entries={preset.entries} label="Preset" side="top">
					<Tooltip
						content={`Preset: ${presetWords}`}
						side="top"
						when={(trigger) =>
							trigger.closest("[data-low]") !== null || isCut(trigger)
						}
					>
						<button
							type="button"
							// "No limits" in the title row leads here.
							data-agent-spot="preset"
							data-slot="preset"
							aria-label={`Preset: ${presetWords}`}
							className={cn(
								pill,
								preset.noLimits && "font-medium text-warning",
								"low:w-8 low:shrink-0 low:justify-center low:px-0",
							)}
						>
							<PresetGlyph aria-hidden className="size-4 shrink-0" />
							<span data-name className="truncate low:hidden">
								{presetWords}
							</span>
						</button>
					</Tooltip>
				</DropdownMenu>
				<span className="flex-1 low:hidden" />
				<DropdownMenu
					entries={[
						{ type: "heading", id: "runtime", label: model.runtime },
						...model.entries,
					]}
					label="Model"
					side="top"
					align="end"
				>
					<button
						type="button"
						data-slot="model"
						aria-label={`Model: ${model.label}, ${model.runtime}`}
						className={cn(pill, "shrink-0 low:hidden")}
					>
						{model.label}
						<ChevronDown aria-hidden className="size-3" />
					</button>
				</DropdownMenu>
				{onStop && <StopButton onStop={onStop} className="ml-1" />}
				<SendButton
					send={send}
					unavailable={sending.unavailable}
					meaning={sending.meaning}
					describedBy={reasonId}
					className="ml-1"
				/>
			</div>
		</div>
	);
}

export type ComposerStripProps = Sending & {
	label: string;
	/** The names of all that goes with the message, "Your view" first: "RNA-001 Stem 3". */
	attached: readonly string[];
	/** A selection was just added: the count says so beside itself. */
	added?: boolean;
	/** Opens the agent panel, where they are. */
	onAttached: () => void;
	/** The message's field. */
	children: ReactNode;
	/** While a turn runs: its live line, and Stop. */
	live?: ReactNode;
	onStop?: () => void;
	/** "1 request waiting": Show opens the agent panel at it. */
	waiting?: string;
	onShow?: () => void;
	/** What has to be read before the first message: a `FirstMessageNotice`. */
	notice?: ReactNode;
	className?: string;
};

/** The composer in one row, at the canvas's foot, where one main region shows at a time. It is the same message as in the panel. */
export function ComposerStrip({
	label,
	attached,
	added = false,
	onAttached,
	children,
	live,
	onStop,
	waiting,
	onShow,
	notice,
	className,
	...sending
}: ComposerStripProps) {
	const reasonId = useId();
	const { send, told, onKeyDown } = useSending(sending);
	const count = `${attached.length} attached`;
	return (
		// biome-ignore lint/a11y/useSemanticElements: a fieldset would head the group with a legend that nobody should see
		<div
			role="group"
			aria-label={label}
			data-slot="composer-one-row"
			className={cn("grid gap-1.5", className)}
		>
			{notice}
			{(live || waiting) && (
				<div className="flex min-h-7 items-center gap-2 pl-1 text-sm">
					<div className="min-w-0 flex-1">
						{waiting ? <span className="text-agent">{waiting}</span> : live}
					</div>
					{waiting && onShow && (
						<button
							type="button"
							onClick={onShow}
							className="min-h-7 rounded-sm px-1 text-chalk underline decoration-outline underline-offset-[3px] hover:decoration-chalk"
						>
							Show
						</button>
					)}
				</div>
			)}
			<div
				data-low
				className="group/composer floating flex items-end rounded-[22px] p-1.5 shadow-card focus-within:shadow-[0_0_0_1.5px_var(--outline)] forced-colors:focus-within:outline-2"
			>
				<button
					type="button"
					data-slot="attached-count"
					onClick={onAttached}
					aria-label={
						attached.length > 0
							? `${count}: ${attached.join(", ")}. Show them`
							: `${count}. Show the message`
					}
					className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-fill px-2.5 text-sm text-chalk hover:bg-fill-hover forced-colors:border"
				>
					<Paperclip
						aria-hidden
						className="size-3.5 text-word-2 forced-colors:text-[color:CanvasText]"
					/>
					{count}
				</button>
				{added && (
					<span className="self-center pl-2 text-sm text-quiet">Added</span>
				)}
				{/* biome-ignore lint/a11y/noStaticElementInteractions: the keys are the field's, which is inside */}
				<div onKeyDown={onKeyDown} className="min-w-0 flex-1">
					{children}
				</div>
				{onStop && <StopButton onStop={onStop} className="ml-1" />}
				<SendButton
					send={send}
					unavailable={sending.unavailable}
					meaning={sending.meaning}
					describedBy={reasonId}
					className="ml-1"
				/>
			</div>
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
	className?: string;
};

/** Before the first message to a runtime: where it goes, and what the agent may do without asking. */
export function FirstMessageNotice({
	where,
	may,
	all,
	startsOpen = false,
	own,
	className,
}: FirstMessageNoticeProps) {
	const more = all.filter((text) => text !== may);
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
						className="min-h-(--target-min) rounded-xs text-chalk underline decoration-outline underline-offset-[3px] hover:decoration-chalk"
					>
						Show
					</button>
				</p>
			)}
			{more.length > 0 && (
				<Collapsible defaultOpen={startsOpen}>
					<CollapsibleTrigger className="group -mx-1.5 mt-1 inline-flex min-h-(--target-min) items-center gap-1.5 rounded-sm px-1.5 hover:text-chalk">
						All it can do without asking
						<ChevronDown
							aria-hidden
							className="size-3 transition-transform group-data-[state=open]:rotate-180"
						/>
					</CollapsibleTrigger>
					<CollapsibleContent>
						{more.map((text) => (
							<p key={text} className="pt-1.5 text-chalk">
								{text}
							</p>
						))}
					</CollapsibleContent>
				</Collapsible>
			)}
		</section>
	);
}
