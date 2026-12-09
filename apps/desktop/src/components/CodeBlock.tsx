import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";
import { Tooltip } from "./ui/tooltip";

export type CodeBlockProps = {
	/** The text to show and copy: a setup command, a hash, a file preview. */
	code: string;
	/** A small label above the code, e.g. "Run in your terminal". */
	label?: string;
	/** Wrap long lines instead of scrolling sideways (default true). */
	wrap?: boolean;
	/** Scroll vertically past this height. */
	maxHeight?: number | string;
	/** Hide the copy button (for long previews). */
	copyable?: boolean;
	/** Accessible name of the copy button (default "Copy"). */
	copyLabel?: string;
	className?: string;
};

/** Monospace text in a dark well with a copy button. For commands, hashes, paths and file previews. */
export function CodeBlock({
	code,
	label,
	wrap = true,
	maxHeight,
	copyable = true,
	copyLabel = "Copy",
	className,
}: CodeBlockProps) {
	const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
	const pre = useRef<HTMLPreElement>(null);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);
	async function copy() {
		try {
			await navigator.clipboard.writeText(code);
			setState("copied");
		} catch {
			// Clipboard access can be refused; select the text so the user can copy it by hand.
			const range = document.createRange();
			if (pre.current) range.selectNodeContents(pre.current);
			const selection = window.getSelection();
			selection?.removeAllRanges();
			selection?.addRange(range);
			setState("failed");
		}
		clearTimeout(timer.current);
		timer.current = setTimeout(() => setState("idle"), 1800);
	}
	return (
		<div data-slot="code-block" className={cn("min-w-0", className)}>
			{label && (
				<p className="mb-1.5 text-xs font-medium text-quiet">{label}</p>
			)}
			<div className="group/code relative rounded-md border border-line bg-ink">
				<pre
					ref={pre}
					className={cn(
						"m-0 overflow-auto px-3 py-2.5 font-mono text-xs leading-relaxed text-chalk",
						wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre",
						copyable && "pr-11",
					)}
					style={{ maxHeight }}
				>
					{code}
				</pre>
				{copyable && (
					<div className="absolute right-1.5 top-1.5">
						<Tooltip
							content={
								state === "failed"
									? "Select and copy the text"
									: state === "copied"
										? "Copied"
										: copyLabel
							}
						>
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label={copyLabel}
								onClick={copy}
							>
								{state === "copied" ? (
									<Check className="text-success" />
								) : (
									<Copy />
								)}
							</Button>
						</Tooltip>
					</div>
				)}
				<span aria-live="polite" className="sr-only">
					{state === "copied"
						? "Copied"
						: state === "failed"
							? "Copy failed. The text is selected."
							: ""}
				</span>
			</div>
		</div>
	);
}
