// What a viewer copies. A large piece takes a while, and whoever copies something else meanwhile wants that: then the one before neither
// reaches the clipboard nor says anything.
import { Check, Copy, LoaderCircle } from "lucide-react";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import { useDelayedFlag } from "@/design-system/components/useDelayedFlag";
import { cn } from "@/lib/utils";
import { SOON } from "./reading";
import { Tool } from "./structure/Tool";

/** How long the button says that it has copied, in ms. */
const COPIED = 2000;

/** There is one clipboard for all viewers: which copy came last, and until when the one before is being written. */
let last = 0;
let writing: Promise<void> | undefined;
/** Words that are copied as anywhere count too. Once it listens it stays. */
const counts = () => {
	last++;
};

export function useCopying() {
	const [times, setTimes] = useState(0);
	const [isBusy, setBusy] = useState(false);
	/** The last one of this viewer. */
	const own = useRef(0);
	useEffect(() => {
		if (!times) return;
		const timer = setTimeout(() => setTimes(0), COPIED);
		return () => clearTimeout(timer);
	}, [times]);
	/**
	 * Whether it is in the clipboard: false where another copy came after it. It rejects with a sentence for a person; `makes` rejects
	 * with the end of that sentence.
	 */
	const copies = async (
		types: readonly string[],
		makes: () => Promise<{ readonly [type: string]: Blob }>,
	) => {
		last++;
		const mine = last;
		own.current = mine;
		const isLast = () => last === mine;
		document.addEventListener("copy", counts);
		setTimes(0);
		setBusy(true);
		let write: Promise<void> | undefined;
		const made = makes().then(async (all) => {
			// What is being written already would come after this one otherwise.
			await writing;
			if (!isLast()) throw new Error("something else was copied.");
			writing = write?.catch(() => {});
			return all;
		});
		const why = made.then(
			() => "the system did not take it.",
			(error: Error) => error.message,
		);
		const items = types.map((type) => {
			const item = made.then((all) => all[type]);
			// What came of it is told once, below.
			item.catch(() => {});
			return [type, item] as const;
		});
		try {
			// WebKit lets a page write only in the press itself, so the clipboard is given what is still to come.
			write = navigator.clipboard.write([
				new ClipboardItem(Object.fromEntries(items)),
			]);
			await write;
			if (isLast()) setTimes((times) => times + 1);
			return isLast();
		} catch {
			const reason = await why;
			if (!isLast()) return false;
			throw new Error(`Not copied: ${reason}`);
		} finally {
			if (own.current === mine) setBusy(false);
		}
	};
	return {
		copies,
		isCopied: times > 0,
		isCopying: useDelayedFlag(isBusy, SOON),
		/** Something else would be copied now: the button does not say that this has been. */
		forgets: () => setTimes(0),
	};
}

export function CopyTool({
	label,
	size,
	keepsSize = false,
	isCopied,
	isCopying,
	className,
	...props
}: {
	label: string;
	/** How much it is, where that is more than one thing: it stands beside the sign. */
	size?: string;
	/** Also in a narrow pane: there is no field beside it, or there is room under it. */
	keepsSize?: boolean;
	isCopied: boolean;
	isCopying: boolean;
} & Omit<ComponentProps<typeof Tool>, "children" | "size">) {
	const beside = useRef<HTMLSpanElement>(null);
	/** In a narrow pane the field needs the room: how much it is stands in the tip then. */
	const [isNarrow, setNarrow] = useState(false);
	const hasSize = size !== undefined;
	useEffect(() => {
		const at = hasSize && beside.current;
		if (!at) return;
		const watches = new ResizeObserver(() => setNarrow(at.offsetWidth === 0));
		watches.observe(at);
		return () => watches.disconnect();
	}, [hasSize]);
	return (
		<Tool
			label={isCopied ? "Copied" : isCopying ? "Copying…" : label}
			isTold={hasSize && !isCopying && !isNarrow}
			size={size ? "sm" : "icon-sm"}
			className={cn(size && "px-1.5 font-normal tabular-nums", className)}
			{...props}
		>
			{size && (
				<span
					ref={beside}
					className={cn(keepsSize ? "truncate" : "@max-md:hidden")}
				>
					{size}
				</span>
			)}
			{isCopied ? (
				<Check aria-hidden />
			) : isCopying ? (
				<LoaderCircle
					aria-hidden
					className="animate-spin motion-reduce:animate-none"
				/>
			) : (
				<Copy aria-hidden />
			)}
		</Tool>
	);
}
