// What assistive technology is told of a session without the person going there (docs/design/design-system.md, section 8): one
// polite region for all of it. A request that arrives, a message that is held, the end of a turn. What an agent writes, and the
// clock of a turn, is never in it.
//
// Nothing replaces what has not been read yet: each announcement is a line of its own in the region, and goes after a while, when
// it has been read or is out of date.
import {
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";

/** How long a line stays, in ms: longer than it takes to read three of them. */
const STAYS = 12_000;

/** The region, which the host draws once and outside of anything that can be closed, and the way to say something in it. */
export function useAnnouncer(): [
	region: ReactNode,
	say: (words: string) => void,
] {
	const [lines, setLines] = useState<{ id: number; words: string }[]>([]);
	const count = useRef(0);
	const timers = useRef(new Set<number>());
	useEffect(() => {
		const all = timers.current;
		return () => {
			for (const timer of all) window.clearTimeout(timer);
		};
	}, []);
	const say = useCallback((words: string) => {
		const id = ++count.current;
		setLines((before) => [...before, { id, words }]);
		const timer = window.setTimeout(() => {
			timers.current.delete(timer);
			setLines((before) => before.filter((line) => line.id !== id));
		}, STAYS);
		timers.current.add(timer);
	}, []);
	return [
		<div
			key="announcer"
			role="status"
			aria-live="polite"
			aria-relevant="additions"
			// A status is read as one thing by itself: with each sentence all that still stand there.
			aria-atomic="false"
			data-slot="announcer"
			className="sr-only"
		>
			{lines.map(({ id, words }) => (
				<p key={id}>{words}</p>
			))}
		</div>,
		say,
	];
}
