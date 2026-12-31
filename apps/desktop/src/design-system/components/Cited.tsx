// The chips of things of the project in words that were written before. `Referred`: in a message of the person's. `Cite`: one that
// the agent names in its own words, `[RNA-001:35-52](isd://…)` (docs/design/workspace-interaction.md, section 3, "Prose"; ADR 0003,
// section 1). What stands there is told by `citing.ts`, and what Studio cannot tell anything of stays a link.
//
// Such a chip is a word of its sentence. It is as high as the letters of its line have room for, so no line moves; what is marked by
// hand goes through it; and while it leads nowhere it is no button to look at: a press holds its small card.
import { TriangleAlert } from "lucide-react";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { cn } from "@/lib/utils";
import { AgentText, agentWords } from "./AgentText";
import { type Cited, citing, type Known, shortened } from "./citing";
import { KindIcon, type ShownKind } from "./kinds";
import { labelOf, type Mention } from "./mentions";
import { PeekCard, type PeekContent, pathOf } from "./PeekCard";
import {
	peekAt,
	type RefState,
	refLabel,
	refName,
	refStateText,
	refUnreadable,
} from "./RefChip";

export type LooksUp = {
	/** What stands behind an address of the project's; undefined where Studio cannot tell. */
	look: (uri: string) => Promise<Cited | undefined>;
	/** What it was when it was last looked up. */
	known: Known;
	/** Calls `tell` when something has been looked up, and answers with what ends that. */
	hears: (tell: () => void) => () => void;
};
export function looksUpWith(look: LooksUp["look"]): LooksUp {
	const all = new Map<string, Cited>();
	const hearers = new Set<() => void>();
	return {
		look: async (uri) => {
			const cited = await look(uri);
			if (cited) {
				all.set(uri, cited);
				for (const tell of hearers) tell();
			}
			return cited;
		},
		known: (uri) => all.get(uri),
		hears: (tell) => {
			hearers.add(tell);
			return () => void hearers.delete(tell);
		},
	};
}
/** Around whatever shows words that name things of the project. Without it every address is a link. */
export const LooksUpContext = createContext<LooksUp | undefined>(undefined);

const hearsNothing = () => () => {};

/** `changes` is called just before what is known does. */
function useLookedUp(uri: string, changes?: () => void) {
	const looksUp = useContext(LooksUpContext);
	const [found, setFound] = useState<{ uri: string; cited: Cited }>();
	const tell = useRef(changes);
	tell.current = changes;
	useEffect(() => {
		let isOver = false;
		looksUp?.look(uri).then(
			(cited) => {
				if (isOver || !cited) return;
				tell.current?.();
				setFound({ uri, cited });
			},
			// Nobody is told: what stands there says as much as it did.
			() => {},
		);
		return () => {
			isOver = true;
		};
	}, [looksUp, uri]);
	return found?.uri === uri ? found.cited : looksUp?.known(uri);
}

const GONE = "This version was not kept.";
const MOVED = "It may have been moved or renamed outside Studio.";
/** What a chip does not say itself. */
const NOTES: Record<"agent" | "person", Partial<Record<RefState, string>>> = {
	agent: {
		gone: GONE,
		missing: MOVED,
		unresolved: "It may be a typo, or an ID that the agent made up.",
	},
	// It was there when it was picked.
	person: {
		gone: GONE,
		missing: MOVED,
		unresolved: "It is not in this project any more.",
	},
};

function WordChip({
	kind,
	label,
	name,
	is,
	state,
	isOther,
	peek,
}: {
	kind: ShownKind;
	/** As it stands there; `name` is the whole of it. */
	label: string;
	name: string;
	is?: string;
	state: RefState;
	/** It leads to another thing than it names. */
	isOther?: boolean;
	peek: PeekContent;
}) {
	const isBad = isOther || refUnreadable(state);
	const { facts, note } = peek;
	const tells =
		(facts?.length ?? 0) > 0 || note || pathOf(peek) || peek.name !== label;
	const className = cn(
		// The letters beside it begin where it ends, and its ring would lie on them.
		"focus-inside inline-block max-w-[calc(100%-0.75em)] in-[td]:max-w-full in-[th]:max-w-full cursor-default rounded-md border border-transparent bg-fill px-[5px] text-left text-sm/[18px] text-chalk whitespace-normal wrap-anywhere",
		// The edge is for what needs a second look.
		state === "stale" && !isBad && "border-outline border-dashed",
		isBad && "border-warning",
	);
	const words = (
		<>
			<KindIcon
				kind={kind}
				className="mr-1 inline size-3.5 align-[-2px] text-quiet"
			/>
			<AgentText prose>{label}</AgentText>
			{is && (
				<em className={cn("not-italic", isBad ? "text-warning" : "text-quiet")}>
					{" "}
					{/* Not seen, and in what is marked by hand: there the words would run into those of the sentence. */}
					<span className="text-[0px]">(</span>
					{isBad && (
						<TriangleAlert
							aria-hidden
							className="mr-1 ml-0.5 inline size-3.5 align-[-2px]"
						/>
					)}
					<AgentText prose>{is}</AgentText>
					<span className="text-[0px]">)</span>
				</em>
			)}
		</>
	);
	const data = { "data-slot": "ref-chip", "data-state": state };
	// Nothing to press where there is nothing more to say. Only the focus of a link that stood there can come to it.
	if (!tells)
		return (
			<span {...data} tabIndex={-1} className={className}>
				{words}
			</span>
		);
	return (
		<PeekCard
			content={peek}
			openOnActivate
			// Whoever reads on goes down.
			above
			className="w-fit max-w-[min(340px,calc(100vw-16px))]"
		>
			<button
				type="button"
				{...data}
				aria-label={agentWords(
					isOther ? `${label}, ${is}` : refName({ record: name, state }),
				)}
				className={className}
			>
				{words}
			</button>
		</PeekCard>
	);
}

/** What a message of the person's refers to, in its words. */
export function Referred({
	mention,
	peek,
}: {
	mention: Mention;
	peek?: PeekContent;
}) {
	const { id, kind, range } = mention;
	const looksUp = useContext(LooksUpContext);
	// Its own look-up can have failed, and that of another chip tell of it later.
	useSyncExternalStore(looksUp?.hears ?? hearsNothing, () =>
		looksUp?.known(id),
	);
	const now = useLookedUp(id);
	const state = now?.state ?? "current";
	const name = refLabel(labelOf(mention), range, kind);
	const note = NOTES.person[state];
	return (
		<WordChip
			kind={kind}
			label={shortened(name)}
			name={name}
			is={refStateText(state) ?? undefined}
			state={state}
			peek={
				peek ?? {
					...peekAt({
						...now,
						...mention,
						within: mention.within ?? now?.within,
					}),
					note,
					consequence: note,
				}
			}
		/>
	);
}

export function Cite({
	to,
	words,
	link,
	children,
}: {
	to: string;
	/** The agent's, as they are read. */
	words: string;
	/** What stands there until Studio knows what it is, and where it cannot tell. */
	link: ReactNode;
	/** The words as they are drawn. */
	children: ReactNode;
}) {
	const at = useRef<HTMLSpanElement>(null);
	/** The link that goes had the focus, or its card had: the chip that comes has it then, or the keyboard would begin anew. */
	const hadFocus = useRef(false);
	const cited = useLookedUp(to, () => {
		const link = at.current?.querySelector('[data-slot="prose-link"]');
		hadFocus.current =
			link != null &&
			(link === document.activeElement ||
				link.getAttribute("aria-expanded") === "true");
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: it is when this changes that the chip comes
	useLayoutEffect(() => {
		if (!hadFocus.current) return;
		hadFocus.current = false;
		at.current
			?.querySelector<HTMLElement>('[data-slot="ref-chip"]')
			?.focus({ preventScroll: true });
	}, [cited]);
	const it = cited && citing(words, to, cited);
	const around = (words = "") =>
		words && (
			<span className="whitespace-normal">
				<AgentText prose>{words}</AgentText>
			</span>
		);
	const note = cited && NOTES.agent[cited.state];
	return (
		<span ref={at} data-slot="prose-cite">
			{!it ? (
				link
			) : (
				<>
					{it.isBehind ? (
						<span className="whitespace-normal">{children} </span>
					) : (
						around(it.before)
					)}
					<WordChip
						kind={cited.kind}
						label={it.label}
						name={it.whole}
						is={it.is}
						state={cited.state}
						isOther={it.isOther}
						peek={{
							...peekAt({ ...cited, name: cited.name ?? words }),
							unmatched: cited.state === "unresolved",
							note,
							consequence: note,
						}}
					/>
					{around(it.after)}
				</>
			)}
		</span>
	);
}
