// The inspector (docs/design/design-system.md, section 4): what the thing in the front tab is, who changed it and when, what it
// was made from and what came of it, and the versions that it has had. Its name is the region's head, and what needs no word
// before it has none.
import {
	AtSign,
	Ellipsis,
	History,
	LoaderCircle,
	type LucideIcon,
	TriangleAlert,
} from "lucide-react";
import {
	createContext,
	type ReactNode,
	type RefObject,
	useContext,
	useEffect,
	useId,
	useMemo,
	useReducer,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { Tooltip } from "@/components/ui/tooltip";
import {
	ActorLabel,
	actorLabel,
	glyphOf,
	kindInfo,
	type MenuEntry,
	type Referable,
	type ShownSession,
	shownKind,
} from "@/design-system/components";
import { CopyButton } from "@/design-system/components/CopyButton";
import { useDelayedFlag } from "@/design-system/components/useDelayedFlag";
import { readRef } from "@/workspace-protocol/refs";
import type { Resource, ResourceRef } from "@/workspace-protocol/types";
import { sinceThen } from "../agent/sessionRows";
import {
	copiesPath,
	type ExplorerHost,
	signOf,
	useOnRefer,
} from "../explorer/ExplorerViews";
import { unpinned } from "../explorer/explorer";
import { type SidebarItem, SidebarList } from "../SidebarList";
import type { ViewRegistry } from "../views";
import {
	type FileVersion,
	type Inspections,
	pathIn,
	type Told,
} from "./inspections";
import {
	actorOf,
	factsOf,
	fieldsOf,
	inFull,
	many,
	sizeSaid,
	toTheSecond,
} from "./words";

export type InspectorHost = Pick<ExplorerHost, "onOpen" | "root"> & {
	/** Which of the project's agents this session is. */
	sessionOf?: (id: string) => ShownSession | undefined;
};
type Inspected = Told & {
	of: string;
	host: InspectorHost;
	fileNameOf: Inspections["fileNameOf"];
	nameIn: Inspections["nameIn"];
	/** What the region's menu does needs the shell, and its entries are made outside of it. */
	refers: RefObject<((one: Referable) => void) | null>;
};
const InspectorContext = createContext<Inspected | null>(null);
function useInspected() {
	const inspected = useContext(InspectorContext);
	if (!inspected) throw new Error("The inspector outside of its section");
	return inspected;
}

/** Puts the inspector beside the viewer for as long as there is something in front that it can tell of. */
export function InspectorSection({
	registry,
	inspections,
	front,
	host,
	children,
}: {
	registry: ViewRegistry;
	inspections: Inspections;
	/** What is in front: a reference, or nothing where no tab is open. */
	front: { ref: string; name: string } | undefined;
	host: InspectorHost;
	/** The shell whose inspector it is. */
	children: ReactNode;
}) {
	const { ref, name } = front ?? {};
	const told = useSyncExternalStore(inspections.subscribe, () =>
		inspections.of(ref),
	);
	useEffect(
		() => (ref === undefined ? undefined : inspections.look(ref)),
		[inspections, ref],
	);
	const refers = useRef<((one: Referable) => void) | null>(null);
	const { resource } = told;
	const title = (resource && nameOf(resource)) ?? name ?? "";
	const info = resource?.info;
	const path =
		(ref && pathIn(ref)) ?? (info?.kind === "artifact" ? info.path : undefined);
	const id = resource && unpinned(resource.ref.uri);
	const kind = info && REFERABLE.includes(info.kind) ? info.kind : undefined;
	// The message and the path name the file as it is now, which is not what is in view.
	const isEarlier = ref !== undefined && !!earlierOf(ref, told.versions);
	const { root } = host;
	const menu = useMemo(
		(): MenuEntry[] => [
			...(id && kind && !isEarlier
				? [
						{
							id: "refer",
							label: "Add to message",
							icon: AtSign,
							onSelect: () =>
								refers.current?.({
									id,
									kind: shownKind(kind),
									name: inspections.nameIn(id) ?? title,
								}),
						},
					]
				: []),
			...(path && !isEarlier ? [copiesPath(path, root)] : []),
		],
		[inspections, id, kind, title, path, root, isEarlier],
	);
	useEffect(() => {
		if (ref !== undefined)
			return registry.register({
				id: "inspector",
				region: "inspector",
				title,
				menu,
				render: () => <Body />,
			});
	}, [registry, ref, title, menu]);
	const inspected = useMemo(
		() =>
			ref === undefined
				? null
				: {
						...told,
						of: ref,
						host,
						refers,
						fileNameOf: inspections.fileNameOf,
						nameIn: inspections.nameIn,
					},
		[told, ref, host, inspections],
	);
	return <InspectorContext value={inspected}>{children}</InspectorContext>;
}

/** The version that is in front, where there is a newer one. */
const earlierOf = (ref: string, versions: readonly FileVersion[] = []) => {
	const pin = ref.split("?v=")[1];
	const at = pin
		? versions.findIndex((one) => one.ref?.uri.endsWith(`?v=${pin}`))
		: 0;
	return at > 0 ? versions[at] : undefined;
};
/** What it is called: by the person, or else by what made it. */
function nameOf({ ref, label, info }: Resource) {
	if (label) return label.text;
	if (info.kind === "record") return info.record.id;
	if (info.kind === "job" || info.kind === "run")
		return sentence(info.operation.replaceAll("_", " "));
	return "name" in info ? info.name : (ref.label ?? undefined);
}
const sentence = (words: string) =>
	words.slice(0, 1).toUpperCase() + words.slice(1);

/** What a message can name. */
const REFERABLE: readonly string[] = [
	"dataset",
	"record",
	"experiment",
	"artifact",
];

function kindSign({ uri }: ResourceRef): LucideIcon {
	try {
		return kindInfo[shownKind(readRef(uri).path.at(-1)?.kind ?? "unknown")]
			.icon;
	} catch {
		return kindInfo.unknown.icon;
	}
}

/** Where nothing is in front any more the region goes only after that: until then there is nothing to tell. */
const Body = () => useContext(InspectorContext) && <Telling />;
function Telling() {
	const {
		resource,
		versions = [],
		older = 0,
		failure,
		file: item,
		writer,
		isGone,
		refers,
		of,
	} = useInspected();
	const onRefer = useOnRefer();
	useEffect(() => {
		refers.current = onRefer;
	});
	const file = pathIn(of);
	const isSlow = useDelayedFlag(!resource && !failure && !file);
	if (file)
		return (
			<div className="flex flex-col gap-1.5 px-(--region-inset) text-base">
				{/* In the project's folder itself its place is its name, which stands over it. */}
				<Facts
					facts={[
						...(file.includes("/") ? [file] : []),
						...(item?.size ? [sizeSaid(item.size)] : []),
					]}
				/>
				{isGone ? (
					<Trouble>The file is not there any more</Trouble>
				) : (
					<Maker by={writer} at={writer?.time ?? item?.changed_at} />
				)}
			</div>
		);
	if (!resource)
		return failure ? (
			<Trouble>{failure}</Trouble>
		) : isSlow ? (
			<LoaderCircle
				role="img"
				aria-label="Loading"
				className="mx-(--region-inset) mt-1 size-4 text-quiet motion-safe:animate-spin"
			/>
		) : null;
	const { info, state } = resource;
	const earlier = earlierOf(of, versions);
	return (
		<div className="flex flex-col gap-5 pb-6">
			<div className="flex flex-col gap-1.5 px-(--region-inset) text-base">
				<Facts facts={factsOf(resource, (earlier ?? versions[0])?.size)} />
				{/* Of several versions the first says the same. */}
				{earlier ? (
					<p className="flex items-start gap-1.5 text-warning">
						<History aria-hidden className="mt-0.5 size-4 shrink-0" />
						<span>
							An earlier version, from <Since at={earlier.time} />
						</span>
					</p>
				) : (
					versions.length < 2 && <Maker {...makerOf(resource, versions[0])} />
				)}
				{state === "missing" && (
					<Trouble>The file is not there any more</Trouble>
				)}
				{"error" in info && info.error && <Trouble>{info.error}</Trouble>}
			</div>
			{info.kind === "record" && (
				<Letters letters={info.part ?? info.record.sequence} />
			)}
			<Fields resource={resource} />
			<Related resource={resource} />
			<Versions versions={versions} older={older} />
		</div>
	);
}

const Trouble = ({ children }: { children: ReactNode }) => (
	<p className="flex items-start gap-1.5 text-warning">
		<TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
		<span className="min-w-0 break-words">{children}</span>
	</p>
);

/** A path ends a line behind a “/”, where there is one. */
const Breaks = ({ text }: { text: string }) =>
	text.split(/(?<=\/)/).map((part, i) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text stand where they stand
		<span key={i}>
			{part}
			<wbr />
		</span>
	));

function Facts({ facts }: { facts: readonly string[] }) {
	if (facts.length === 0) return null;
	return (
		<p className="break-words">
			{facts.map((fact, i) => (
				<span key={fact}>
					{i > 0 && <span className="text-quiet"> · </span>}
					<Breaks text={fact} />
				</span>
			))}
		</p>
	);
}

const makerOf = ({ info }: Resource, newest?: FileVersion) => ({
	by:
		newest?.recorded_by ??
		("content_made_by" in info ? info.content_made_by : undefined) ??
		("made_by" in info ? info.made_by : undefined) ??
		("actor" in info ? { actor: info.actor } : undefined),
	at:
		newest?.time ??
		("created" in info ? info.created : undefined) ??
		("finished" in info
			? (info.finished ?? info.started ?? info.queued)
			: undefined),
});
/** Who changed it last, and when. */
function Maker({
	by,
	at,
}: {
	by?: Parameters<typeof actorOf>[0];
	at?: string | null;
}) {
	const { host } = useInspected();
	if (!by && !at) return null;
	return (
		<p className="flex flex-wrap items-center gap-x-1.5 text-quiet">
			{by && <ActorLabel actor={actorOf(by, host.sessionOf)} />}
			{by && at && " · "}
			{at && <Since at={at} />}
		</p>
	);
}

/** "12 min ago", "3 h ago", "24 Dec", with the whole of it in its tip. */
function Since({ at }: { at: string }) {
	useMinutes();
	return (
		<Tooltip content={inFull(at)} side="bottom">
			<time dateTime={at}>{ago(at)}</time>
		</Tooltip>
	);
}
function ago(at: string) {
	const since = sinceThen(Date.parse(at), Date.now());
	return /(?:min|h|d)$/.test(since) ? `${since} ago` : since;
}
/** What is a minute ago does not stay so. */
function useMinutes() {
	const [, again] = useReducer((n: number) => n + 1, 0);
	useEffect(() => {
		const timer = setInterval(again, 30_000);
		return () => clearInterval(timer);
	}, []);
}

/** So many letters are shown: the viewer has them all. */
const LETTERS = 600;
function Letters({ letters }: { letters: string }) {
	const shown = letters.slice(0, LETTERS);
	return (
		<div className="group/letters relative px-(--region-inset)">
			<p className="font-mono text-sm leading-5 break-all">
				{(shown.match(/.{1,10}/g) ?? []).map((ten, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: the letters stand where they stand
					<span key={i} className="mr-[1ch] inline-block">
						{ten}
					</span>
				))}
				{letters.length > LETTERS && <span className="text-quiet">…</span>}
			</p>
			<span className="absolute -top-1.5 right-2 rounded-md bg-ink-2 not-pointer-coarse:opacity-0 group-focus-within/letters:opacity-100 group-hover/letters:opacity-100">
				<CopyButton label="Copy the sequence" text={() => letters} />
			</span>
		</div>
	);
}

function Fields({ resource }: { resource: Resource }) {
	const fields = fieldsOf(resource);
	if (fields.length === 0) return null;
	return (
		<dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1.5 px-(--region-inset) text-base">
			{fields.map(([name, value]) => (
				<div key={name} className="contents">
					<dt className="break-words text-quiet">{name}</dt>
					<dd className="break-words tabular-nums">{value}</dd>
				</div>
			))}
		</dl>
	);
}

/** So many of a kind are listed until somebody asks for the others. */
const FIRST = 8;
/** Rows under each other as in the sidebar: one tab stop, and the arrows go through all that the inspector has. */
function Rows({
	title,
	isTold = true,
	items,
}: {
	title: string;
	/** Whether the heading is seen: where one row can only be one thing it says nothing. */
	isTold?: boolean;
	items: readonly SidebarItem[];
}) {
	const id = useId();
	const [isAll, setAll] = useState(false);
	if (items.length === 0) return null;
	const shown = isAll ? items : items.slice(0, FIRST);
	return (
		<section
			aria-labelledby={id}
			className="px-[calc(var(--region-inset)-8px)]"
		>
			<h3
				id={id}
				className={isTold ? "px-2 pb-1 text-sm text-quiet" : "sr-only"}
			>
				{title}
			</h3>
			<SidebarList
				label={title}
				items={[
					...shown,
					...(items.length > FIRST
						? [
								{
									id: "more",
									name: isAll ? "Fewer" : `${items.length - FIRST} more`,
									icon: Ellipsis,
									isQuiet: true,
									onSelect: () => setAll(!isAll),
								},
							]
						: []),
				]}
			/>
		</section>
	);
}

function Related({ resource: { info } }: { resource: Resource }) {
	const { host, fileNameOf, nameIn } = useInspected();
	const rowOf = (ref: ResourceRef): SidebarItem => {
		const label = ref.label ?? readRef(ref.uri).path.at(-1)?.id ?? ref.uri;
		const isArtifact = /\/artifact\/[^/]+$/.test(unpinned(ref.uri));
		const file = isArtifact ? fileNameOf(ref.uri) : undefined;
		const name = (isArtifact && nameIn(ref.uri)) || label;
		return {
			id: ref.uri,
			name,
			isFile: file === label,
			// A result that somebody has named is of the kind that its file's name says.
			icon: isArtifact ? signOf(file ?? name) : kindSign(ref),
			onSelect: () => host.onOpen({ ref: ref.uri, name, viewer: null }),
		};
	};
	switch (info.kind) {
		case "record":
			return (
				<Rows title="Dataset" isTold={false} items={[rowOf(info.dataset)]} />
			);
		case "artifact":
			return (
				<Rows
					title="Experiment"
					isTold={false}
					items={[rowOf(info.experiment)]}
				/>
			);
		case "experiment":
			return (
				<>
					<Rows title="From" items={[rowOf(info.dataset)]} />
					<Rows title="Results" items={info.artifacts.map(rowOf)} />
				</>
			);
		case "job":
		case "run":
			return (
				<>
					<Rows
						title="From"
						items={[...info.inputs, ...info.models].map(rowOf)}
					/>
					<Rows title="Results" items={info.outputs.map(rowOf)} />
				</>
			);
		default:
			return null;
	}
}

/** What the file was before. One that has not changed has none of it. */
function Versions({
	versions,
	older,
}: {
	versions: readonly FileVersion[];
	older: number;
}) {
	const { of, host, resource } = useInspected();
	useMinutes();
	if (versions.length < 2 || !resource) return null;
	const pin = of.split("?v=")[1];
	return (
		<div>
			<Rows
				title="Versions"
				items={versions.map(({ ref, time, recorded_by, kept, note }, i) => {
					const actor = recorded_by
						? actorOf(recorded_by, host.sessionOf)
						: ({ kind: "unknown" } as const);
					const isLatest = i === 0;
					// Those that were made in one minute are told apart by the second.
					const isClose =
						i > 0 &&
						versions.some(
							(one, other) => other !== i && inFull(one.time) === inFull(time),
						);
					const isShown = pin ? !!ref?.uri.endsWith(`?v=${pin}`) : isLatest;
					const name = nameOf(resource) ?? "";
					return {
						id: `${time} ${ref?.uri}`,
						name:
							actor.kind === "outside" ? "Outside Studio" : actorLabel(actor),
						icon: glyphOf(actor),
						value: isClose ? toTheSecond(time) : ago(time),
						stays: true,
						description: inFull(time),
						current: isShown ? ("in view" as const) : undefined,
						unavailable:
							isLatest || (kept && ref) ? undefined : (note ?? "Not kept"),
						onSelect: () =>
							host.onOpen({
								ref: isLatest || !ref ? unpinned(of) : ref.uri,
								name,
								at: isLatest ? undefined : time,
								viewer: null,
							}),
					};
				})}
			/>
			{older > 0 && (
				<p className="px-(--region-inset) pt-1 text-sm text-quiet">
					{many(older, "older version")}
				</p>
			)}
		</div>
	);
}
