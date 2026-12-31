// The list behind "@" in the message field (docs/design/workspace-interaction.md, section 2, "@"). It stands on the message box and
// the caret stays in the text: what is typed goes on narrowing it, the arrows go through it, Enter and Tab pick, Escape leaves what
// is typed as text. A name that nothing has closes it, and the text shows it (`MentionLeft.tsx`).
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { type RefObject, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { KeepsPlace } from "./KeepsPlace";
import { KindIcon, kindInfo } from "./kinds";
import { ErrorLine } from "./marks";
import { apartBy, halfRange, type Referable } from "./mentions";
import { usePortalContainer } from "./portal";

/** "RNA-012:35–52", and while the end is still being typed "RNA-012:35–…". */
export function nameIn(one: Referable, typed: string) {
	if (one.range) return `${one.name}:${one.range}`;
	const half = halfRange(typed, one)
		?.slice(1)
		.replace(/-|\.\./, "–");
	return half === undefined ? one.name : `${one.name}:${half}…`;
}

/** What tells one row from another. */
export const keyOf = ({ id, range }: Referable) => `${id} ${range ?? ""}`;

export function MentionList({
	id,
	isOpen,
	field,
	typed = "",
	found,
	halves,
	more,
	failed,
	active,
	onActive,
	optionId,
	onPick,
	onClose,
}: {
	found: readonly Referable[];
	more?: boolean;
	id: string;
	isOpen: boolean;
	field: RefObject<HTMLTextAreaElement | null>;
	typed?: string;
	halves: readonly Referable[];
	failed?: false | "once" | "again";
	active: number;
	onActive: (n: number) => void;
	optionId: (n: number) => string;
	onPick: (one: Referable) => void;
	onClose: () => void;
}) {
	const container = usePortalContainer();
	const box = () =>
		(
			field.current?.closest("[data-slot=composer], [data-low]") ??
			field.current
		)?.getBoundingClientRect() ?? new DOMRect();
	const anchor = useRef({ getBoundingClientRect: box });
	anchor.current.getBoundingClientRect = box;
	const list = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (!isOpen) return;
		const rows = list.current;
		rows?.children[active]?.scrollIntoView({ block: "nearest" });
		// Under the last one can stand that there are more.
		if (active > 0 && active === (rows?.children.length ?? 0) - 1)
			rows?.nextElementSibling?.scrollIntoView({ block: "nearest" });
	}, [isOpen, active]);
	return (
		<PopoverPrimitive.Root open={isOpen}>
			<PopoverPrimitive.Anchor
				virtualRef={anchor as RefObject<{ getBoundingClientRect(): DOMRect }>}
			/>
			<PopoverPrimitive.Portal container={container}>
				<PopoverPrimitive.Content
					// It holds the list, and is no dialog: the focus stays in the field.
					role="presentation"
					data-slot="mention-list"
					side="top"
					align="start"
					sideOffset={6}
					collisionPadding={8}
					// The caret stays where it is.
					onOpenAutoFocus={(event) => event.preventDefault()}
					onCloseAutoFocus={(event) => event.preventDefault()}
					onMouseDown={(event) => event.preventDefault()}
					onEscapeKeyDown={onClose}
					onInteractOutside={(event) => {
						if (!field.current?.contains(event.target as Node)) onClose();
					}}
					className={cn(
						// Of the eighth row the half is seen: that shows that the list goes on.
						"z-50 floating max-h-[min(248px,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width)",
						"overflow-y-auto overscroll-contain rounded-xl p-1.5 text-base shadow-pop outline-none",
					)}
				>
					<KeepsPlace />
					<div ref={list} id={id} role="listbox" aria-label="Refer to">
						{found.map((one, n) => (
							// biome-ignore lint/a11y/useKeyWithClickEvents: the keys are the field's, which has the focus
							<div
								key={keyOf(one)}
								id={optionId(n)}
								role="option"
								tabIndex={-1}
								aria-selected={n === active}
								aria-label={[
									nameIn(one, typed),
									kindInfo[one.kind].word,
									one.isShared && apartBy(one),
								]
									.filter(Boolean)
									.join(", ")}
								onPointerMove={() => n !== active && onActive(n)}
								onClick={() => onPick(one)}
								className={cn(
									"flex min-h-8 cursor-default items-center gap-2 rounded-md px-2",
									"aria-selected:bg-fill forced-colors:aria-selected:outline forced-colors:aria-selected:-outline-offset-1",
								)}
							>
								<KindIcon
									kind={one.kind}
									className="size-4 shrink-0 text-quiet"
								/>
								<span className="min-w-0 truncate">{nameIn(one, typed)}</span>
								{one.isShared && (
									// Beside its name: at the end of the row two readers took it for the heading of the rows below.
									<span className="min-w-0 shrink-[4] truncate text-sm text-quiet">
										{apartBy(one)}
									</span>
								)}
							</div>
						))}
						{halves.map((one) => (
							<div
								key={keyOf(one)}
								role="option"
								tabIndex={-1}
								aria-selected={false}
								aria-disabled
								className="flex min-h-8 items-center gap-2 px-2 text-quiet"
							>
								<KindIcon kind={one.kind} />
								<span className="min-w-0 truncate">{nameIn(one, typed)}</span>
							</div>
						))}
					</div>
					{more && (
						<p className="px-2 py-1.5 text-sm text-quiet">
							Type to find the others.
						</p>
					)}
					{failed && (
						<ErrorLine className="px-2 py-1.5 text-sm">
							Studio could not look for names. Enter{" "}
							{failed === "once" ? "tries again" : "sends this as text"}.
						</ErrorLine>
					)}
					{found.length + halves.length === 0 && !failed && (
						<p className="px-2 py-1.5 text-sm text-quiet">Looking…</p>
					)}
				</PopoverPrimitive.Content>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
	);
}
