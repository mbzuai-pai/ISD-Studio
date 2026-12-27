// "Permissions of this session…" (docs/design/workspace-interaction.md, section 4): what the agent may do without asking, each
// approval that lasts for the session with a way to take it back, and what the agent can reach in the workspace. It is a popover
// with a heading and not a menu, so that every line in it can be read with the keyboard; focus begins at the heading.
//
// The popover belongs to what opened it, which may be an entry of a menu that has gone by then: the host gives it the control that
// stands there, and focus goes back to that.
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { type ReactNode, type RefObject, useId, useRef } from "react";
import { growingButton } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { focusAfterRemoval } from "../focus";
import { AgentCommand, firstLine } from "./AgentText";
import { CommandAgain } from "./LongText";
import { standsAt, usePortalContainer } from "./portal";
import { Switch } from "./Switch";

export type SessionApproval = {
	id: string;
	/** The exact command, as the card had it; or the files, the address, the tool. */
	command: string;
	/** What it covers, in the card's words: "Exactly this command, started in the project folder, …", "This tool, with any input, …". */
	covers: string;
	/** When it was given: "14:02". */
	when: string;
	/** What tighter limits do to it: "Not in force since you chose Read only. …". */
	mark?: string;
	/** They have ended it: there is nothing to take back, and its button takes it off the list. */
	ended?: boolean;
	/** Takes effect at once. */
	onRevoke: () => void;
};

export type PermissionListProps = {
	/** The limits the session has now: their label, the strings that say all of it, and the label of those that are chosen for the next turn. */
	limits: { label: string; says: readonly string[]; next?: string };
	/** What the person has allowed for every command until the turn that runs is over, a line for each: "Use the network". */
	untilTurnEnds?: readonly string[];
	/** What the agent may do until the session closes, by an answer to something else: no button takes that back. */
	untilClosed?: readonly string[];
	approved: readonly SessionApproval[];
	/** What the agent can reach in the workspace: the view's switch and Studio's tools. */
	workspace: readonly {
		id: string;
		label: string;
		note: string;
		on: boolean;
		onChange: (on: boolean) => void;
	}[];
};

const part = "mt-3.5 border-line-2 border-t pt-3";
const head = "text-sm font-medium";

/** The list itself, under a heading that takes focus. */
export function PermissionList({
	limits,
	untilTurnEnds = [],
	untilClosed = [],
	approved,
	workspace,
	headingId,
}: PermissionListProps & { headingId?: string }) {
	const own = useId();
	const id = headingId ?? own;
	const heading = useRef<HTMLHeadingElement>(null);
	const list = useRef<HTMLUListElement>(null);
	return (
		<section
			aria-labelledby={id}
			data-slot="permission-list"
			className="text-sm"
		>
			<h2
				ref={heading}
				id={id}
				tabIndex={-1}
				data-card-heading
				className="text-base font-semibold"
			>
				Permissions of this session
			</h2>
			<div className="mt-2.5">
				<h3 className={head}>Limits: {limits.label}</h3>
				{limits.says.map((text) => (
					<p key={text} className="mt-1 text-quiet">
						{text}
					</p>
				))}
				{limits.next && (
					// After what holds now, which it does not change yet.
					<p data-slot="limits-next" className="mt-1 font-medium">
						From the next turn: {limits.next}
					</p>
				)}
			</div>
			{untilTurnEnds.length > 0 && (
				<div className={part} data-slot="until-turn-ends">
					<h3 className={head}>Until this turn ends</h3>
					<div className="mt-1.5">
						<CommandAgain name="Permissions" lines={6}>
							<AgentCommand>{untilTurnEnds.join("\n")}</AgentCommand>
						</CommandAgain>
					</div>
					<p className="mt-1 text-quiet">
						Every command can do this without asking. To end it now, stop the
						turn.
					</p>
				</div>
			)}
			<div className={part}>
				<h3 className={head}>Exceptions of this session</h3>
				{untilClosed.length > 0 && (
					<div data-slot="until-closed" className="mt-1.5 mb-3">
						<CommandAgain name="Permissions" lines={6}>
							<AgentCommand>{untilClosed.join("\n")}</AgentCommand>
						</CommandAgain>
						<p className="mt-1 text-quiet">
							You allowed this with a change to a file. It cannot be taken back
							alone: it ends when the session closes.
						</p>
					</div>
				)}
				{approved.length === 0 ? (
					untilClosed.length === 0 && (
						<p className="mt-1 text-quiet">
							Nothing. What you allow for this session is listed here.
						</p>
					)
				) : (
					<ul ref={list} className="mt-1.5 grid gap-3">
						{approved.map((one, at) => (
							<li key={one.id}>
								<CommandAgain lines={6}>
									<AgentCommand>{one.command}</AgentCommand>
								</CommandAgain>
								<div className="mt-1 flex items-start gap-2">
									<div className="min-w-0 flex-1">
										{one.mark && (
											<p data-slot="approval-mark" className="font-medium">
												{one.mark}
											</p>
										)}
										<p className="text-quiet">
											{one.covers} Allowed at {one.when}.
										</p>
									</div>
									<button
										type="button"
										data-revoke
										aria-label={`${one.ended ? "Remove from the list" : "Revoke"}: ${firstLine(one.command)}`}
										onClick={() => {
											one.onRevoke();
											// Its button goes with it: on to the next one, else the previous one, else the heading.
											requestAnimationFrame(() => {
												if (heading.current)
													focusAfterRemoval(
														[
															...(list.current?.querySelectorAll<HTMLElement>(
																"[data-revoke]",
															) ?? []),
														],
														at,
														heading.current,
													);
											});
										}}
										className={growingButton({ size: "sm" })}
									>
										{one.ended ? "Remove" : "Revoke"}
									</button>
								</div>
							</li>
						))}
					</ul>
				)}
			</div>
			{workspace.length > 0 && (
				<div className={part}>
					<h3 className={head}>Workspace access</h3>
					{workspace.map(({ id: key, label, note, on, onChange }) => (
						<div key={key} className="mt-1.5 flex items-start gap-2.5">
							<Switch label={label} on={on} onChange={onChange} />
							<div className="min-w-0 flex-1">
								<p aria-hidden>{label}</p>
								<p className="mt-0.5 text-quiet">{note}</p>
							</div>
						</div>
					))}
				</div>
			)}
			<p className={cn(part, "text-quiet")}>
				An allowed command can do more than it says. Read it before you allow
				it. Revoking does not undo what was done.
			</p>
		</section>
	);
}

/** The list in its popover, at the control that `anchor` finds: what opened it, or what stands there now. */
export function PermissionPopover({
	open,
	onOpenChange,
	anchor,
	children,
	...list
}: PermissionListProps & {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	anchor: () => HTMLElement | null;
	children?: ReactNode;
}) {
	const id = useId();
	const container = usePortalContainer();
	const at = useRef({
		getBoundingClientRect: () =>
			anchor()?.getBoundingClientRect() ?? new DOMRect(),
	});
	at.current.getBoundingClientRect = () =>
		anchor()?.getBoundingClientRect() ?? new DOMRect();
	const control = useRef(anchor);
	control.current = anchor;
	return (
		<PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
			{children}
			<PopoverPrimitive.Anchor
				virtualRef={at as RefObject<{ getBoundingClientRect(): DOMRect }>}
			/>
			<PopoverPrimitive.Portal container={container}>
				<PopoverPrimitive.Content
					ref={(el) => {
						// Whoever is in it is in the panel: a key that closes the panel takes them on, and it closes as for every way out.
						if (el) standsAt(el, () => control.current());
					}}
					aria-labelledby={id}
					data-slot="permission-popover"
					data-card
					side="top"
					align="start"
					sideOffset={6}
					collisionPadding={8}
					onOpenAutoFocus={(event) => {
						event.preventDefault();
						document.getElementById(id)?.focus({ preventScroll: true });
					}}
					onCloseAutoFocus={(event) => {
						event.preventDefault();
						// Whoever has pressed somewhere else is there.
						const now = document.activeElement;
						if (!now || now === document.body) anchor()?.focus();
					}}
					className="z-50 floating max-h-(--radix-popover-content-available-height) w-[min(380px,calc(100vw-16px))] overflow-y-auto overscroll-contain rounded-xl px-4 py-3.5 shadow-pop"
				>
					<PermissionList {...list} headingId={id} />
				</PopoverPrimitive.Content>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
	);
}
