// What a viewer does with a file that Studio reads for it: it waits, and says so after a moment; or it says why it was not read, and
// asks again when the person wants that.
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** What is read sooner is not said to be read, in ms. */
export const SOON = 300;
/** So long a person waits without wondering, in ms. */
const LONG = 8000;

export type Reading<Answer> =
	| { state: "reading" }
	| { state: "read"; answer: Answer }
	| { state: "failed"; why: string };
const READING = { state: "reading" } as const;

/** What has come of a file, by its reference, and how to ask for it again. `read` rejects with an error whose message is a sentence for a person. */
export function useFile<Answer>(
	ref: string | undefined,
	/** What it is read for: another answer may come for another one. */
	of: string,
	read: (ref: string, of: string) => Promise<Answer>,
) {
	/** How often this one was asked for again. */
	const [asked, setAsked] = useState<{
		ref?: string;
		of?: string;
		again: number;
	}>({ again: 0 });
	const again = asked.ref === ref && asked.of === of ? asked.again : 0;
	const key = ref && [ref, of, again].join("\n");
	const [found, setFound] = useState<{
		key?: string;
		reading: Reading<Answer>;
	}>({ reading: READING });
	// biome-ignore lint/correctness/useExhaustiveDependencies: `key` has the reference, what it is read for and how often it was asked for
	useEffect(() => {
		if (!ref) return;
		let isWanted = true;
		const comes = (reading: Reading<Answer>) => {
			// Something else is asked for by now.
			if (isWanted) setFound({ key, reading });
		};
		read(ref, of).then(
			(answer) => comes({ state: "read", answer }),
			(error: unknown) =>
				comes({
					state: "failed",
					why:
						(error instanceof Error ? error.message : String(error)) ||
						"No reason was given.",
				}),
		);
		return () => {
			isWanted = false;
		};
	}, [key, read]);
	return {
		reading: found.key === key ? found.reading : READING,
		tries: again + 1,
		again: () => setAsked({ ref, of, again: again + 1 }),
	};
}

export function Waits({ name }: { name: string }) {
	const [passed, setPassed] = useState<0 | 1 | 2>(0);
	useEffect(() => {
		const timers = [
			setTimeout(() => setPassed(1), SOON),
			setTimeout(() => setPassed(2), LONG),
		];
		return () => timers.forEach(clearTimeout);
	}, []);
	return (
		<div className="grid flex-1 place-content-center p-6 text-center text-sm">
			<p className="text-quiet">
				{passed > 0 && `Reading ${name}…`}
				{passed > 1 && (
					<span className="block pt-1">A large file can take a minute.</span>
				)}
			</p>
		</div>
	);
}

export function Fails({
	isRead,
	hint,
	tries,
	why,
	onAgain,
}: {
	/** The file is whole, and still it cannot be drawn. */
	isRead: boolean;
	/** What helps. */
	hint?: string;
	tries: number;
	why: string;
	onAgain: () => void;
}) {
	return (
		<div className="grid min-h-0 flex-1 content-center justify-items-center gap-3 overflow-y-auto p-6 text-center text-sm">
			<div className="grid max-w-prose gap-1">
				{/* The name of the file stands over it, and the reason says that it was not read. */}
				{isRead && <p>Not drawn</p>}
				<p className={cn(isRead && "text-quiet")}>{why}</p>
				{hint && <p className="text-quiet">{hint}</p>}
				{/* It can fail as fast as before: then the number shows that something was done. */}
				{tries > 1 && <p className="text-quiet">Tried {tries} times</p>}
			</div>
			<Button
				size="sm"
				variant="secondary"
				data-slot="again"
				className="bg-ink-2 shadow-card"
				onClick={onAgain}
			>
				Read it again
			</Button>
		</div>
	);
}
