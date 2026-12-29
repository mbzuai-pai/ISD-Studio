// Copy, which says at its own place what became of it (docs/design/design-system.md, section 6).
import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { copyWords } from "../markdownCopy";

/** What became of the last press on Copy, for two seconds. */
export function useCopy() {
	const [state, setState] = useState<"copied" | "failed">();
	const timer = useRef<number>(undefined);
	useEffect(() => () => window.clearTimeout(timer.current), []);
	const copy = async (text: string, html?: string) => {
		try {
			await copyWords(text, html);
			setState("copied");
		} catch {
			setState("failed");
		}
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => setState(undefined), 2000);
	};
	return [state, copy] as const;
}

export type CopyButtonProps = {
	label: string;
	/** What it copies, made when it is pressed. */
	text: () => string;
	/** The same with its form, for what can show it. */
	html?: () => string;
	/** Where its name stands. */
	side?: "top" | "bottom";
};

export function CopyButton({ label, text, html, side }: CopyButtonProps) {
	const [copied, copy] = useCopy();
	const said =
		copied && (copied === "failed" ? "Could not be copied" : "Copied");
	return (
		<>
			<Tooltip content={said ?? label} side={side}>
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={label}
					onClick={() => copy(text(), html?.())}
				>
					{copied === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
				</Button>
			</Tooltip>
			<span role="status" className="sr-only">
				{said}
			</span>
		</>
	);
}
