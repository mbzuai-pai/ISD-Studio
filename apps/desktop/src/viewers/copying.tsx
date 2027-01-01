// What a viewer copies. A large piece takes a while, and whoever copies something else meanwhile wants that: then the one before neither
// reaches the clipboard nor says anything.
import { Check, Copy, LoaderCircle } from "lucide-react";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import { useDelayedFlag } from "@/design-system/components/useDelayedFlag";
import { SOON } from "./reading";
import { Tool } from "./structure/Tool";

/** How long the button says that it has copied, in ms. */
const COPIED = 2000;

export function useCopying() {
	const [times, setTimes] = useState(0);
	const [isBusy, setBusy] = useState(false);
	const last = useRef(0);
	/** Until what was copied before is in the clipboard. */
	const writing = useRef<Promise<void>>(undefined);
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
		last.current++;
		const mine = last.current;
		const isLast = () => last.current === mine;
		setTimes(0);
		setBusy(true);
		let write: Promise<void> | undefined;
		const made = makes().then(async (all) => {
			// What is being written already would come after this one otherwise.
			await writing.current;
			if (!isLast()) throw new Error("something else was copied.");
			writing.current = write?.catch(() => {});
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
			if (isLast()) setBusy(false);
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
	isCopied,
	isCopying,
	...props
}: { label: string; isCopied: boolean; isCopying: boolean } & Omit<
	ComponentProps<typeof Tool>,
	"children"
>) {
	return (
		<Tool
			label={isCopied ? "Copied" : isCopying ? "Copying…" : label}
			{...props}
		>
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
