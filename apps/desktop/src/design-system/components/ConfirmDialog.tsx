// Asks the person before their own consequential action, where the workspace policy requires it (docs/design/design-system.md,
// sections 6 and 8; docs/design/workspace-interaction.md, section 4): what will happen, to what, and whether it can be
// undone. The safe choice has focus when the dialog opens, and Escape, a press outside and the close are the safe choice.
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { LoaderCircle, TriangleAlert } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { cn } from "@/lib/utils";
import { focusWithRing } from "../focus";
import { usePortalContainer } from "./portal";

export type ConfirmContent = {
	/** What will happen, as a question: "Replace Figure-2 v3 with your version?". */
	title: string;
	/** To what: the thing, named as the person knows it. */
	subject?: ReactNode;
	/** What will happen, in a sentence or two. */
	consequence: ReactNode;
	/**
	 * Whether it can be undone, and how. Always said, either way: "You can undo this in History." or
	 * "This cannot be undone."
	 */
	undo: string;
	/**
	 * Whether the action can be undone. Required, so that it is never forgotten: a line that says it cannot is drawn in
	 * `--chalk` at normal weight, as strong as the sentence before it, because it is the one a person must not skip; a line
	 * that says it can stays quiet.
	 */
	undoable: boolean;
	/** The words of the action, a verb: "Replace", "Remove", "Stop job". Never "OK" or "Yes". */
	confirmLabel: string;
	/** The words of the safe choice: "Keep running", "Cancel", "Keep it". */
	cancelLabel: string;
	/** A removal or a stop, in the danger colour with its words. */
	danger?: boolean;
	/** The action is running: the confirm button shows it and neither button acts. */
	busy?: boolean;
	/** The action failed: what failed, in the service's words. The confirm button becomes Retry. */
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
	cancelRef,
	className,
}: {
	content: ConfirmContent;
	/** Inside a Radix dialog, whose title and description it names. */
	inDialog?: boolean;
	onConfirm?: () => void;
	onCancel?: () => void;
	cancelRef?: React.Ref<HTMLButtonElement>;
	className?: string;
}) {
	const { busy = false, error, danger = false } = content;
	const Title = inDialog ? DialogPrimitive.Title : "h2";
	const Description = inDialog ? DialogDescription : "div";
	return (
		<div
			data-slot="confirm-dialog"
			aria-busy={busy || undefined}
			className={cn(
				"grid w-[min(520px,100%)] gap-3 rounded-xl border border-line-2 bg-ink-2 p-4 text-chalk shadow-[var(--shadow-pop)] forced-colors:[&_svg]:text-[color:CanvasText]",
				className,
			)}
		>
			<div className="grid gap-1.5">
				<Title className="text-[15px] font-medium leading-snug">
					{content.title}
				</Title>
				<Description className="grid gap-1.5 text-sm">
					{content.subject && (
						<p className="rounded-sm border border-line bg-ink px-2 py-1 font-medium">
							{content.subject}
						</p>
					)}
					<p>{content.consequence}</p>
					<p
						data-slot="confirm-undo"
						data-undoable={content.undoable}
						className={content.undoable ? "text-quiet" : "text-chalk"}
					>
						{content.undo}
					</p>
				</Description>
			</div>
			{error && (
				<p
					role="alert"
					className="flex items-start gap-1.5 rounded-sm border border-danger px-2 py-1.5 text-sm text-danger"
				>
					<TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
					<span>{error}</span>
				</p>
			)}
			<div className="flex flex-wrap items-center justify-end gap-2">
				<button
					type="button"
					ref={cancelRef}
					aria-disabled={busy || undefined}
					onClick={busy ? undefined : onCancel}
					className={cn(button, "border border-line-2 bg-ink-3 hover:bg-ink-4")}
				>
					{content.cancelLabel}
				</button>
				<button
					type="button"
					aria-disabled={busy || undefined}
					aria-busy={busy || undefined}
					onClick={busy ? undefined : onConfirm}
					className={cn(
						button,
						danger
							? "border border-danger bg-ink-3 text-danger hover:bg-ink-4"
							: "bg-primary text-on-accent hover:bg-primary-hover active:bg-primary-press forced-colors:border",
					)}
				>
					{busy && <LoaderCircle aria-hidden className="size-4 animate-spin" />}
					{error ? "Retry" : content.confirmLabel}
				</button>
			</div>
		</div>
	);
}

export type ConfirmDialogProps = {
	open: boolean;
	/** Closing without confirming is the safe choice: Escape, a press outside, and the cancel button all call `onCancel`. */
	onCancel: () => void;
	onConfirm: () => void;
	content: ConfirmContent;
	/**
	 * Where focus goes when the dialog closes. Defaults to the element that had focus when it opened; give one when that
	 * element is about to go (a menu item that opened the dialog).
	 */
	returnFocusTo?: () => HTMLElement | null;
};

/** A modal that asks first. Focus starts on the safe choice, stays inside, and goes back to what opened the dialog. */
export function ConfirmDialog({
	open,
	onCancel,
	onConfirm,
	content,
	returnFocusTo,
}: ConfirmDialogProps) {
	const container = usePortalContainer();
	const safe = useRef<HTMLButtonElement>(null);
	const opener = useRef<HTMLElement | null>(null);
	return (
		<DialogPrimitive.Root
			open={open}
			onOpenChange={(next) => {
				if (!next && !content.busy) onCancel();
			}}
		>
			<DialogPrimitive.Portal container={container}>
				<DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-scrim data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 duration-150" />
				<DialogPrimitive.Content
					onOpenAutoFocus={(event) => {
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
						const back = returnFocusTo?.() ?? opener.current;
						if (back?.isConnected) focusWithRing(back);
					}}
					onPointerDownOutside={(event) => {
						if (content.busy) event.preventDefault();
					}}
					onEscapeKeyDown={(event) => {
						if (content.busy) event.preventDefault();
					}}
					className="fixed left-1/2 top-[20%] z-50 -translate-x-1/2 outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 duration-150"
					style={{ width: "min(520px, calc(100vw - 16px))" }}
				>
					<ConfirmPanel
						inDialog
						content={content}
						onConfirm={onConfirm}
						onCancel={onCancel}
						cancelRef={safe}
						className="w-full"
					/>
				</DialogPrimitive.Content>
			</DialogPrimitive.Portal>
		</DialogPrimitive.Root>
	);
}
