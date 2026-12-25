// Asks the person before their own consequential action, where the workspace policy requires it (docs/design/design-system.md,
// sections 6 and 8; docs/design/workspace-interaction.md, section 4): what each choice does, to what, and whether it can be
// undone. Both outcomes are written, the one of the acting button and the one of the safe choice, so that the person never
// has to guess what "Keep" leaves. The acting button is never the filled accent: an ordinary button when the action can be
// undone, the danger outline when it cannot. The safe choice has focus when the dialog opens, with its ring also when the mouse
// opened it, and Escape, a press outside and the close are the safe choice. While the action runs the safe button reads "Close"
// and stays usable: closing the window does not stop what was asked for, and a line says so in those words ("What you asked for
// still happens."; "does not cancel what was started" was read as "the job keeps running"). The dialog is an `alertdialog`: it interrupts, and its message is read on
// opening. It is as tall as its room: in a short window its text scrolls and its buttons stay in sight.
// Working is announced once (the acting button takes the host's word, "Stopping…" and is `aria-busy`, and a polite status
// says it, outside everything that is busy, or assistive technology may hold the announcement back until it has stopped); a press outside while it works does nothing and moves no focus; a failure puts focus on "Close", the safe
// button, and the alert reads the message. One optional third action, an ordinary button, serves the case of a tab with
// unsaved edits ("Save and close").
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { LoaderCircle, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { focusWithRing } from "../focus";
import { KindIcon, type ShownKind } from "./kinds";
import { usePortalContainer } from "./portal";

export type ConfirmSubject = {
	kind: ShownKind;
	name: string;
	detail?: string;
};

export type ConfirmContent = {
	/** What will happen, as a question: "Remove notes.md from this project?". */
	title: string;
	/**
	 * To what: the thing, named as the person knows it. Drawn as a row (its kind's icon, the name, a quieter detail) on the
	 * dialog's own ground between two hairlines, not as a well: a well reads as a field to type into. The name wraps and is never
	 * cut with an ellipsis: it is the thing the person is about to act on. Several (the tabs with unsaved edits that a close would
	 * lose) are rows of one list between the same two hairlines.
	 */
	subject?: ConfirmSubject | ConfirmSubject[];
	/** What the acting button does, in a sentence or two: "notes.md leaves the project. Its file stays in the project folder.". */
	consequence: ReactNode;
	/** What the safe choice does, so that it is not left to guess: "Nothing changes.". Required. */
	safeConsequence: ReactNode;
	/**
	 * Whether it can be undone, and how. Always said, either way, and always in `--chalk` at normal weight, as strong as the
	 * sentence before it: "You can bring it back from History." or "This cannot be undone.".
	 */
	undo: string;
	/**
	 * Whether the action can be undone. Required, so that it is never forgotten. It decides the acting button: an ordinary
	 * button when it can be undone, the danger outline when it cannot.
	 */
	undoable: boolean;
	/** The words of the action, a verb: "Remove", "Restore as version 4", "Stop job". Never "OK" or "Yes". */
	confirmLabel: string;
	/** The words of the safe choice: "Keep running", "Keep it", "Keep version 3". */
	cancelLabel: string;
	/**
	 * One optional third action, for the case of a tab with unsaved edits only: an ordinary button between the two, with what
	 * it does. It closes the dialog and calls `onExtra`; it has no working state of its own.
	 */
	extra?: { label: string; consequence: ReactNode };
	/** The acting button's words while it works, in the host's words: "Stopping…". Defaults to `confirmLabel`. */
	workingLabel?: string;
	/** The action is running: the safe button reads "Close" and stays usable, and `busyNote` says that closing the window changes nothing. */
	busy?: boolean;
	/** The line shown while it runs. Defaults to "You can close this window. What you asked for still happens.". */
	busyNote?: string;
	/**
	 * The action failed: what is known and where to look, in the service's words ("Studio did not hear back from Job 14. It may
	 * still be running. Its row in Jobs shows its state."). The buttons become "Close" and "Try again".
	 */
	error?: string;
};

function DialogDescription(props: React.ComponentProps<"div">) {
	return (
		<DialogPrimitive.Description asChild>
			<div {...props} />
		</DialogPrimitive.Description>
	);
}

const button =
	"inline-flex min-h-(--control-min-height-sm) items-center justify-center gap-1.5 rounded-md px-3 text-sm font-medium";

/** The dialog's face, without the modal around it, so that a gallery can show every state at once. */
export function ConfirmPanel({
	content,
	inDialog = false,
	onConfirm,
	onCancel,
	onExtra,
	cancelRef,
	className,
}: {
	content: ConfirmContent;
	/** Inside a Radix dialog, whose title and description it names. */
	inDialog?: boolean;
	onConfirm?: () => void;
	onCancel?: () => void;
	onExtra?: () => void;
	cancelRef?: React.Ref<HTMLButtonElement>;
	className?: string;
}) {
	const { busy = false, error } = content;
	// An action that cannot be undone is the danger outline; one that can is an ordinary button, never the filled accent.
	const danger = !content.undoable;
	const safeLabel = busy || error ? "Close" : content.cancelLabel;
	const actLabel = error
		? "Try again"
		: busy
			? (content.workingLabel ?? content.confirmLabel)
			: content.confirmLabel;
	const Title = inDialog ? DialogPrimitive.Title : "h2";
	const Description = inDialog ? DialogDescription : "div";
	return (
		<div
			data-slot="confirm-dialog"
			className={cn(
				"flex w-[min(520px,100%)] flex-col gap-3 rounded-xl border border-line-2 bg-ink-2 p-4 text-chalk shadow-[var(--shadow-pop)] [overflow-wrap:anywhere] forced-colors:[&_svg]:text-[color:CanvasText]",
				className,
			)}
		>
			{/* What is read scrolls when the window is short; the buttons below stay where they are. */}
			<div
				data-slot="confirm-body"
				className="grid min-h-0 gap-2 overflow-y-auto overscroll-contain"
			>
				<Title className="text-base font-medium leading-snug">
					{content.title}
				</Title>
				<Description className="grid gap-2 text-sm">
					{content.subject && (
						<div
							data-slot="confirm-subject"
							className="grid min-w-0 gap-1 border-y border-line py-1.5 font-medium"
						>
							{[content.subject].flat().map((subject) => (
								<div
									key={`${subject.kind}-${subject.name}`}
									className="flex min-w-0 items-start gap-2"
								>
									<KindIcon kind={subject.kind} className="mt-0.5 text-quiet" />
									<span className="min-w-0">{subject.name}</span>
									{subject.detail && (
										<span className="shrink-0 font-normal text-quiet">
											{subject.detail}
										</span>
									)}
								</div>
							))}
						</div>
					)}
					<dl className="grid gap-2">
						<div data-slot="confirm-act" className="grid gap-0.5">
							<dt className="font-medium">{content.confirmLabel}</dt>
							<dd className="grid gap-0.5">
								<span>{content.consequence}</span>
								<span
									data-slot="confirm-undo"
									data-undoable={content.undoable}
									className="text-chalk"
								>
									{content.undo}
								</span>
							</dd>
						</div>
						{!busy && !error && content.extra && (
							<div data-slot="confirm-extra" className="grid gap-0.5">
								<dt className="font-medium">{content.extra.label}</dt>
								<dd>{content.extra.consequence}</dd>
							</div>
						)}
						{!busy && !error && (
							<div data-slot="confirm-safe" className="grid gap-0.5">
								<dt className="font-medium">{content.cancelLabel}</dt>
								<dd>{content.safeConsequence}</dd>
							</div>
						)}
					</dl>
					{busy && (
						<p data-slot="confirm-busy">
							{content.busyNote ??
								"You can close this window. What you asked for still happens."}
						</p>
					)}
				</Description>
			</div>
			{/* The one polite announcement that it is working: the region is always there, so that a change in it is read. */}
			<span role="status" className="sr-only" data-slot="confirm-status">
				{busy ? (content.workingLabel ?? "Working…") : ""}
			</span>
			{error && (
				<p
					role="alert"
					className="flex items-start gap-1.5 rounded-sm border border-danger px-2 py-1.5 text-sm text-danger"
				>
					<TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
					<span>{error}</span>
				</p>
			)}
			<div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
				<button
					type="button"
					ref={cancelRef}
					onClick={onCancel}
					className={cn(button, "border border-line-2 bg-ink-3 hover:bg-ink-4")}
				>
					{safeLabel}
				</button>
				{content.extra && !busy && !error && (
					<button
						type="button"
						onClick={onExtra}
						className={cn(
							button,
							"border border-line-2 bg-ink-3 hover:bg-ink-4",
						)}
					>
						{content.extra.label}
					</button>
				)}
				<button
					type="button"
					aria-disabled={busy || undefined}
					aria-busy={busy || undefined}
					onClick={busy ? undefined : onConfirm}
					className={cn(
						button,
						"border bg-ink-3 hover:bg-ink-4",
						danger ? "border-danger text-danger" : "border-line-2",
						// Working: the button does nothing now, and under forced colours it takes the system's disabled colour for its
						// words and its border (the fill is dropped there, so the border is what is left of it).
						"forced-colors:aria-disabled:border-[color:GrayText] forced-colors:aria-disabled:text-[color:GrayText]",
					)}
				>
					{busy && <LoaderCircle aria-hidden className="size-4 animate-spin" />}
					{actLabel}
				</button>
			</div>
		</div>
	);
}

export type ConfirmDialogProps = {
	open: boolean;
	/**
	 * Closing without confirming is the safe choice: Escape, a press outside, and the cancel button all call `onCancel`. While
	 * the action runs they still close the dialog, and closing does not cancel what was started: the host lets it run.
	 */
	onCancel: () => void;
	onConfirm: () => void;
	/** The third action, when the content has one: the dialog closes and the host acts. */
	onExtra?: () => void;
	content: ConfirmContent;
	/**
	 * Where focus goes when the dialog closes. After "cancelled" (Escape, a press outside, the safe button) it defaults to the
	 * element that had focus when the dialog opened, as the dialog pattern asks; give one when that element is about to go (a
	 * menu item that opened the dialog). After "confirmed" (the action or the third action) it is where the document sends focus
	 * after Enter: a heading or a line that records the result and does nothing on Enter, never the button that opened the
	 * dialog, where a second Enter would ask again; or, when the action removed one of a set (a row, a tab, a chip), the next of
	 * the set. The host gives it; without one focus goes back to the opener.
	 */
	returnFocusTo?: (how: "confirmed" | "cancelled") => HTMLElement | null;
};

/** A modal that asks first. Focus starts on the safe choice, stays inside, and goes back to what opened the dialog. */
export function ConfirmDialog({
	open,
	onCancel,
	onConfirm,
	onExtra,
	content,
	returnFocusTo,
}: ConfirmDialogProps) {
	const container = usePortalContainer();
	const safe = useRef<HTMLButtonElement>(null);
	const opener = useRef<HTMLElement | null>(null);
	const how = useRef<"confirmed" | "cancelled">("cancelled");
	// A failure puts focus on "Close", the safe button, whatever had it while the action worked.
	const failed = Boolean(content.error);
	useEffect(() => {
		if (open && failed && safe.current) focusWithRing(safe.current);
	}, [open, failed]);
	return (
		<DialogPrimitive.Root
			open={open}
			onOpenChange={(next) => {
				if (!next) {
					how.current = "cancelled";
					onCancel();
				}
			}}
		>
			<DialogPrimitive.Portal container={container}>
				<DialogPrimitive.Overlay
					// A press on the scrim moves no focus: while the action works it does nothing at all.
					onMouseDown={(event) => event.preventDefault()}
					className="fixed inset-0 z-50 bg-scrim data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 duration-(--motion-duration)"
				/>
				<DialogPrimitive.Content
					role="alertdialog"
					aria-modal
					onPointerDownOutside={(event) => {
						if (content.busy) event.preventDefault();
					}}
					onOpenAutoFocus={(event) => {
						how.current = "cancelled";
						// The safe choice, never the action. What had focus until now is where focus goes back to.
						event.preventDefault();
						opener.current =
							document.activeElement instanceof HTMLElement
								? document.activeElement
								: null;
						if (safe.current) focusWithRing(safe.current);
					}}
					onCloseAutoFocus={(event) => {
						// Radix returns focus only to its own trigger; this dialog has none, so it does it itself.
						event.preventDefault();
						const target = returnFocusTo?.(how.current) ?? null;
						// The host's target, else what opened the dialog. The host gives, after "confirmed", a line that records
						// the result and does nothing on Enter, or, after the removal of one of a set, the next of the set.
						const back = target?.isConnected ? target : opener.current;
						if (back?.isConnected) focusWithRing(back);
					}}
					// 20% from the top in a tall window; in a short one it moves up and is as tall as its room, 8 px from each edge.
					className="fixed left-1/2 top-(--confirm-top) z-50 flex max-h-[calc(100dvh-var(--confirm-top)-8px)] -translate-x-1/2 flex-col outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 duration-(--motion-duration)"
					style={
						{
							width: "min(520px, calc(100vw - 16px))",
							"--confirm-top": "min(20dvh, max(8px, calc(100dvh - 440px)))",
						} as React.CSSProperties
					}
				>
					<ConfirmPanel
						inDialog
						content={content}
						onConfirm={() => {
							how.current = "confirmed";
							onConfirm();
						}}
						onCancel={() => {
							how.current = "cancelled";
							onCancel();
						}}
						onExtra={() => {
							how.current = "confirmed";
							onExtra?.();
						}}
						cancelRef={safe}
						className="min-h-0 w-full"
					/>
				</DialogPrimitive.Content>
			</DialogPrimitive.Portal>
		</DialogPrimitive.Root>
	);
}
