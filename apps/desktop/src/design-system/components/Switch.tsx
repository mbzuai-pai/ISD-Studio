// A switch: on takes effect at once (docs/design/design-system.md, section 5). Its name says what is on; the words beside it may
// change with it, and it stands before them, so that it never moves.
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export type SwitchProps = {
	/** What is on while it is on: "Agent sees your view". */
	label: string;
	on: boolean;
	onChange: (on: boolean) => void;
	// What a tooltip gives to the control it belongs to passes through.
} & Omit<ComponentProps<"button">, "onChange">;

export function Switch({
	label,
	on,
	onChange,
	onClick,
	className,
	...rest
}: SwitchProps) {
	return (
		<button
			{...rest}
			type="button"
			role="switch"
			aria-checked={on}
			aria-label={label}
			onClick={(event) => {
				onClick?.(event);
				onChange(!on);
			}}
			className={cn(
				"group inline-flex h-6 w-8 shrink-0 items-center justify-center rounded-sm",
				className,
			)}
		>
			<span
				aria-hidden
				className={cn(
					"flex h-4 w-7 items-center rounded-full p-0.5 transition-[background-color] forced-colors:border",
					on ? "bg-primary" : "bg-outline",
				)}
			>
				<span
					className={cn(
						"size-3 rounded-full bg-primary-foreground transition-transform forced-colors:bg-[CanvasText]",
						on && "translate-x-3",
					)}
				/>
			</span>
		</button>
	);
}
