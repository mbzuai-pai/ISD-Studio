// Keeps the sessions that are open in this window alive, each with its draft, its requests and what the person has under way, while
// the panel shows one of them. It draws nothing: `useShownSession` is what the panel draws.
import {
	memo,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { offerOf } from "./offers";
import type { AgentSession, Missing } from "./session";
import type { Opened, Sessions } from "./sessions";
import { type LiveSessionProps, useLiveSession } from "./useLiveSession";

type Project = {
	sessions: Sessions;
	/** The project's folder. */
	folder: string;
	/** The project lets its sessions have No limits. */
	fullAllowed: boolean;
	/** What "@" finds in the project (`references.ts`), where its messages take references along. */
	look?: LiveSessionProps["look"];
	/** Tells assistive technology. */
	say: (words: string) => void;
};

/** The runtime of new sessions, until there is another one to choose. */
const FIRST = "codex";

export function AgentSessions({
	sessions,
	folder,
	fullAllowed,
	look,
	say,
}: Project) {
	const { opened } = useSyncExternalStore(sessions.subscribe, sessions.get);
	useEffect(() => {
		void sessions.load();
		void sessions.look();
	}, [sessions]);
	// What is missing the person puts right somewhere else, and comes back.
	useEffect(() => {
		const back = () => {
			const { offers, shown, opened } = sessions.get();
			void sessions.load();
			// Another window can have chosen something for one of them, and no event tells of that.
			for (const { live } of opened) live.check();
			const one = opened.find(({ key }) => key === shown);
			// One that has begun, or that is closed, needs a runtime that can start.
			const starts = ["new", "over"].includes(one?.live.get().link ?? "");
			const { all, failure } = offers;
			if (starts && (failure || all?.some(({ missing }) => missing)))
				void sessions.look(true);
		};
		window.addEventListener("focus", back);
		return () => window.removeEventListener("focus", back);
	}, [sessions]);
	return opened.map((one) => (
		<Host
			key={one.key}
			one={one}
			sessions={sessions}
			folder={folder}
			fullAllowed={fullAllowed}
			look={look}
			say={say}
		/>
	));
}

const Host = memo(function Host({
	one,
	sessions,
	folder,
	fullAllowed,
	look,
	say,
}: Project & { one: Opened }) {
	const { key, live } = one;
	const { id } = live;
	const { subscribe } = sessions;
	const offers = useSyncExternalStore(subscribe, () => sessions.get().offers);
	const listed = useSyncExternalStore(subscribe, () => sessions.get().listed);
	const name = useSyncExternalStore(subscribe, () => sessions.nameOf(key));
	const row = listed?.find(({ session_id }) => session_id === id);
	const provider = one.provider ?? row?.provider ?? FIRST;
	const offer = useMemo(
		() => offerOf(offers.all, provider),
		[offers, provider],
	);
	const isShown = useCallback(
		() => sessions.get().shown === key,
		[sessions, key],
	);

	useEffect(() => {
		live.open();
		return live.close;
	}, [live]);
	useEffect(() => () => sessions.gone(key), [sessions, key]);
	const { link } = useSyncExternalStore(live.subscribe, live.get);
	// It may not be in the project any more, and the list says whether it is.
	useEffect(() => {
		if (link === "lost") void sessions.load();
	}, [sessions, link]);
	const session = useLiveSession({
		live,
		routes: sessions.routes,
		name,
		folder,
		runtime: offer,
		can: offer.can,
		fullAllowed,
		start: one.start,
		begin: useCallback(
			(request, what) => sessions.begin(one, provider, request, what),
			[sessions, one, provider],
		),
		giveUp: sessions.giveUp,
		reopen: useCallback(
			(request) => sessions.resume(live.id ?? "", request),
			[sessions, live],
		),
		startNew: useCallback(
			(words, mentions) => {
				// It has to be drawn before it can be given the words.
				flushSync(sessions.startNew);
				sessions.write(words, mentions);
			},
			[sessions],
		),
		look,
		say: useCallback(
			(words) => say(isShown() ? words : `${name}: ${words}`),
			[say, isShown, name],
		),
	});
	// It is in the list from the first message on, and under its new ID where it was opened again as another one.
	const said = session.turns.filter(({ starts }) => !starts).length;
	/** With each turn the list has it as used at another time, and it stands first there. */
	// biome-ignore lint/correctness/useExhaustiveDependencies: when it was used changes with the turns and their ends
	useEffect(() => {
		if (id && said > 0) sessions.changed();
	}, [sessions, id, said, session.busy]);
	const { looking, failure, all, at } = offers;
	/** The person has asked for another look: only then is it told that there was one, for it may have found the same. */
	const [asked, setAsked] = useState(false);
	const missing = useMemo((): Missing | undefined => {
		const again = {
			looking,
			lookAgain: () => {
				setAsked(true);
				void sessions.look(true);
			},
		};
		const when = at ? new Date(at).toLocaleTimeString("en-GB") : "";
		const cannot = `${failure} If that does not change in a minute, quit Studio and open it again.`;
		if (offer.missing)
			return {
				...offer.missing,
				...again,
				looked: failure
					? `Studio could not look again at ${when}: ${cannot}`
					: asked
						? offer.missing.looked(when)
						: undefined,
			};
		if (failure && !all)
			return {
				title: `Studio could not look for ${offer.name}`,
				says: cannot,
				waits: `Studio has not found ${offer.name} yet`,
				looked: `Studio tried at ${when}.`,
				...again,
			};
		return undefined;
	}, [sessions, offer, looking, failure, all, at, asked]);
	const isNew = id === undefined;
	/** The person has asked what there is to do before a closed session can go on. */
	const [helps, setHelps] = useState(false);
	const stops = link === "over" && !session.isRead && offer.missing && missing;
	const wasMissing = useRef(false);
	useEffect(() => {
		const was = wasMissing.current;
		wasMissing.current = missing !== undefined;
		if (!missing) setHelps(false);
		if (was && !missing && isShown() && (isNew || link === "over"))
			say(`${offer.name} is ready`);
	}, [missing, isShown, isNew, link, say, offer.name]);
	useLayoutEffect(() => {
		sessions.draws(key, {
			...session,
			...(isNew &&
				session.first && {
					missing,
					unavailable:
						session.unavailable ??
						missing?.waits ??
						(all ? undefined : `Studio is looking for ${offer.name}`),
				}),
			...(stops && {
				missing: helps ? missing : undefined,
				unavailable: missing.waits,
				lines: helps
					? session.lines
					: [
							...session.lines,
							{
								id: "missing",
								text: `${missing.waits}. You can read this session, and go on in it after that.`,
								action: {
									label: "What to do",
									leadsTo: "missing",
									onSelect: () => setHelps(true),
								},
							},
						],
			}),
		});
	});
	return null;
});

/**
 * The session that the panel shows, as it draws it; nothing until its host has been there once. Whoever makes the shell does not
 * read it: a letter would draw the whole window.
 */
export function useShownSession(sessions: Sessions): AgentSession | undefined {
	return useSyncExternalStore(sessions.subscribe, () =>
		sessions.drawn(sessions.get().shown),
	);
}
