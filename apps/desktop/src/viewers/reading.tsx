// What a viewer does with a file that Studio reads for it: it waits, and says so after a moment; or it says why it was not read, and
// asks again when the person wants that.
import { TriangleAlert } from "lucide-react";
import {
	type ReactNode,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { Button } from "@/components/ui/button";
import { isCut, Tooltip } from "@/components/ui/tooltip";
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

/** While a file is read: nothing at first, or each quick answer would flash. */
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

/** Over the viewer, where a part of the file did not come. */
export const PartFails = ({
	why,
	onAgain,
}: {
	why: string;
	onAgain: () => void;
}) => (
	<div className="pointer-events-none absolute inset-x-0 bottom-4 z-40 flex justify-center px-2">
		<p className="pointer-events-auto flex items-center gap-2 rounded-lg bg-ink-2 py-1 pr-1 pl-3 shadow-pop">
			{why}
			<Button size="sm" variant="ghost" onClick={onAgain}>
				Read it again
			</Button>
		</p>
	</div>
);

/** What a person has to know of the file that they see. */
export const knownOf = ({
	state,
	notes,
}: {
	state: string;
	notes: readonly string[];
}) =>
	[
		...(state === "gone"
			? ["The version you opened is gone: this is the file as it is now."]
			: []),
		...notes,
	].join(" ");

/** It stands over the viewer in one line, which is read as a whole where that is too short. Nothing, where there is nothing. */
export const Known = ({ children }: { children: string }) =>
	children && (
		<Tooltip content={children} when={isCut}>
			<p
				// biome-ignore lint/a11y/noNoninteractiveTabindex: where it is cut short the keys read it too
				tabIndex={0}
				className="flex min-w-0 items-center gap-1.5 rounded-md px-1 text-quiet text-sm"
			>
				<TriangleAlert aria-hidden className="size-3.5 shrink-0 text-warning" />
				<span data-name className="truncate">
					{children}
				</span>
			</p>
		</Tooltip>
	);

/** The pane of a viewer with one file: it waits for it, says why it was not read, or shows it. */
export function FilePane<Answer>({
	name,
	reading,
	tries,
	onAgain,
	known,
	onTell,
	children,
}: {
	name: string;
	reading: Reading<Answer>;
	tries: number;
	onAgain: () => void;
	/** What has to be known of the file, once it has been read. */
	known: (answer: Answer) => string;
	/** For who listens. */
	onTell: (what: string) => void;
	/** The viewer, in which one element takes the keys: it has `data-takes-keys`. */
	children: (answer: Answer, onAgain: () => void) => ReactNode;
}) {
	const { state } = reading;
	const why = state === "failed" ? reading.why : undefined;
	const said = state === "read" ? known(reading.answer) : "";
	/** Whoever heard that it is being read hears that it has been. */
	const isHeard = useRef(false);
	const tells = useEffectEvent(() => {
		const isRead = state !== "reading";
		const became =
			why ?? (isHeard.current ? `${name} is shown. ${said}` : said);
		isHeard.current = !isRead;
		const news = isRead ? became : `${name} is being read`;
		if (news) onTell(news.trim());
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever something has become of the file
	useEffect(() => {
		const timer = setTimeout(() => tells(), SOON);
		return () => clearTimeout(timer);
	}, [state, why, said, tries]);

	// Whoever had the focus on what stood here before has it on what stands here now.
	const place = useRef<HTMLDivElement>(null);
	const readsAgain = () => {
		if (place.current?.contains(document.activeElement))
			place.current.focus({ preventScroll: true });
		onAgain();
	};
	useLayoutEffect(() => {
		if (state !== "reading" && document.activeElement === place.current)
			place.current
				?.querySelector<HTMLElement>(
					state === "read" ? "[data-takes-keys]" : "button",
				)
				?.focus({ preventScroll: true });
	}, [state]);
	return (
		<div
			ref={place}
			tabIndex={-1}
			className="flex h-full min-h-0 flex-col rounded-2xl bg-ink outline-none"
		>
			{state === "reading" && <Waits name={name} />}
			{state === "failed" && (
				<Fails
					isRead={false}
					tries={tries}
					why={reading.why}
					onAgain={readsAgain}
				/>
			)}
			{state === "read" && children(reading.answer, readsAgain)}
		</div>
	);
}
