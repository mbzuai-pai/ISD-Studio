// Data, Results and Files: the sections of the sidebar that list what a project holds (docs/design/design-system.md, section 4).
// `explorer.ts` keeps what they list; here it becomes rows.
import {
	Box,
	ChartLine,
	CircleAlert,
	Copy,
	Dna,
	Ellipsis,
	File,
	FileCode2,
	FileSymlink,
	FileText,
	Folder as FolderIcon,
	FolderOpen,
	Grid3x3,
	Image,
	type LucideIcon,
	Plus,
	Spline,
	Table2,
} from "lucide-react";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { toast } from "@/components/ui/sonner";
import {
	addToMessage,
	type MenuEntry,
	type Referable,
} from "@/design-system/components";
import { copyWords } from "@/design-system/markdownCopy";
import { useShell } from "../context";
import { hasWords } from "../matching";
import type { Found, FoundEntry, PaletteEntry } from "../Palette";
import { type SidebarItem, SidebarList } from "../SidebarList";
import type { ViewRegistry } from "../views";
import {
	type Explorer,
	type ExplorerNow,
	type Folder,
	type FolderItem,
	inRoot,
	isHidden,
	type News,
	namesOf,
	orderOf,
	pathOf,
	pathOfResult,
	resultsByRef,
	type Unseen,
	unpinned,
	type Viewer,
} from "./explorer";

/** What somebody opens from here. */
export type Opened = {
	ref: string;
	name: string;
	/** Left out for what is no file, and where the file is of is not known here. */
	path?: string;
	/** When this version was made, where it is not the newest: what shows it says so. */
	at?: string;
	viewer: FolderItem["viewer"];
};
export type ExplorerHost = {
	/** What the front tab shows, without a version. */
	front?: string;
	/** Where the project's folder is, for a path that other programs take. */
	root?: string;
	onOpen: (what: Opened) => void;
	/** Tells somebody who does not see it. */
	say?: (words: string) => void;
	/** Brings a dataset into the project. */
	onAdd?: () => void;
	/** What else can be done with it. */
	menuOf?: (what: Opened) => readonly MenuEntry[];
};

const number = new Intl.NumberFormat("en");
const many = (n: number, what: string) =>
	`${number.format(n)} ${what}${n === 1 ? "" : "s"}`;
const NO_RESULTS: ExplorerNow["results"] & object = [];
/** So many results are listed until somebody asks for the others. */
const NEWEST = 5;

const SIGNS: Record<Viewer, LucideIcon> = {
	table: Table2,
	text: FileCode2,
	document: FileText,
	figure: Image,
	arrays: Grid3x3,
	structure: Box,
	sequences: Dna,
};
const OF_SUFFIX: readonly [RegExp, LucideIcon][] = [
	[/\.(?:csv|tsv)$/i, Table2],
	[/\.(?:png|jpe?g|svg)$/i, Image],
	[/\.(?:pdb|ent|cif|mmcif)$/i, Box],
	[/\.(?:dbn|ct|bpseq)$/i, Spline],
	[/\.(?:npy|npz|safetensors)$/i, Grid3x3],
	[/\.(?:fa|fasta|fna|faa|ffn|frn|afa)$/i, Dna],
	[/\.(?:md|markdown)$/i, FileText],
	[/\.(?:vl|vega|plotly)\.json$/i, ChartLine],
];
export const signOf = (name: string, viewer?: FolderItem["viewer"]) =>
	OF_SUFFIX.find(([suffix]) => suffix.test(name))?.[1] ??
	SIGNS[viewer as Viewer] ??
	File;

const useNow = (explorer: Explorer) =>
	useSyncExternalStore(explorer.subscribe, explorer.get);

type Part = {
	explorer: Explorer;
	host: ExplorerHost;
	/** What each result is called, by its reference. */
	names: ReadonlyMap<string, string>;
	/** Its name goes into the message that is being written. */
	onRefer: (one: Referable) => void;
	/** The canvas has something in front that was not there: the person goes to it. */
	onOpened: () => void;
};
/**
 * What became of something, at the end of its row. The name gives way to it: it is never cut off. What is in view has no word, for
 * the viewer says it, unless it is gone.
 */
const became = (unseen: Unseen | undefined, isInView = false) =>
	unseen &&
	(!isInView || unseen.word === "removed") && {
		value: unseen.word,
		byAgent: unseen.byAgent,
		stays: true,
		isState: true,
	};
const opening = (
	{ explorer, host, names, onRefer, onOpened }: Part,
	what: Opened,
	/** As what a message can name it. */
	as?: Referable["kind"],
): Pick<
	SidebarItem,
	"current" | "onSelect" | "onRefer" | "referable" | "menu"
> => {
	const referable = as && {
		id: unpinned(what.ref),
		kind: as,
		// Two of one name would be one in the message.
		name: names.get(unpinned(what.ref)) ?? what.name,
	};
	return {
		current: host.front === unpinned(what.ref) ? "in view" : undefined,
		onSelect: () => {
			explorer.seen(what.path ?? unpinned(what.ref));
			host.onOpen(what);
			onOpened();
		},
		onRefer: referable && (() => onRefer(referable)),
		referable,
		menu: [
			...(what.path === undefined ? [] : [copiesPath(what.path, host.root)]),
			...(host.menuOf?.(what) ?? []),
		],
	};
};

export const copiesPath = (path: string, root?: string): MenuEntry => ({
	id: "path",
	label: "Copy path",
	icon: Copy,
	onSelect: () =>
		void copyWords(root ? inRoot(path, root) : path).then(
			() => toast("Path copied"),
			() => toast("The path could not be copied"),
		),
});

/** Nothing came: what is wrong, and a press asks once more. */
const fails = (id: string, why: string, onAgain: () => void): SidebarItem => ({
	id,
	name: why,
	icon: CircleAlert,
	onSelect: onAgain,
});

function Datasets() {
	const part = usePart();
	const { datasets, failure } = useNow(part.explorer);
	return (
		<SidebarList
			label="Data"
			items={[
				// What was read stays under it, and is as old as the last time that the service answered.
				...(failure ? [fails("failure", failure, part.explorer.again)] : []),
				...(datasets ?? []).map(
					({ ref, name, record_count: count }): SidebarItem => ({
						id: ref.uri,
						name: ref.label ?? name,
						icon: Table2,
						value: number.format(count),
						description: many(count, "record"),
						...opening(
							part,
							{ ref: unpinned(ref.uri), name: ref.label ?? name, viewer: null },
							"dataset",
						),
					}),
				),
				...(datasets?.length === 0 && part.host.onAdd
					? [
							{
								id: "add",
								name: "Add data…",
								icon: Plus,
								isQuiet: true,
								onSelect: part.host.onAdd,
							},
						]
					: []),
			]}
		/>
	);
}

function Results() {
	const part = usePart();
	const { results = NO_RESULTS, unseen } = useNow(part.explorer);
	const [isAll, setAll] = useState(false);
	const shown = isAll ? results : results.slice(0, NEWEST);
	return (
		<SidebarList
			label="Results"
			items={[
				...shown.map((one): SidebarItem => {
					const { ref, state } = one;
					const uri = unpinned(ref.uri);
					const name = part.names.get(uri) ?? one.name;
					const path = pathOfResult(one);
					const isGone = state === "missing" || state === "gone";
					const what =
						unseen.get(uri) ??
						(path === undefined ? undefined : unseen.get(path));
					return {
						id: uri,
						name,
						icon: signOf(one.name),
						isDim: isGone,
						isFile: (ref.label ?? one.name) === one.name,
						...(isGone && what?.word !== "removed"
							? { value: "missing", stays: true, isState: true }
							: became(what, part.host.front === uri)),
						...opening(
							part,
							{ ref: uri, name, path, viewer: null },
							isGone ? undefined : "artifact",
						),
					};
				}),
				...(results.length > NEWEST
					? [
							{
								id: "more",
								name: isAll
									? "Fewer"
									: `${number.format(results.length - shown.length)} more`,
								icon: Ellipsis,
								isQuiet: true,
								onSelect: () => setAll(!isAll),
							},
						]
					: []),
			]}
		/>
	);
}

/** Whether it is listed, or would be: nothing is told of what nobody can find there. */
const isListed = (path: string, { showsHidden }: ExplorerNow) =>
	showsHidden || !isHidden(path);
/** What changed in a folder that is folded, but for what is in view. */
function changedIn(path: string, now: ExplorerNow, inView?: string) {
	let n = 0;
	for (const [one, { word }] of now.unseen)
		if (
			one.startsWith(`${path}/`) &&
			isListed(one, now) &&
			(one !== inView || word === "removed")
		)
			n++;
	return n;
}
/** What all of them are, or nothing where they differ. */
const oneOf = <T,>(all: readonly T[]) =>
	new Set(all).size === 1 ? all[0] : undefined;
/** So many that are gone have a row each: more of them have one together. */
const GONE = 3;
type Line = {
	name: string;
	isFolder: boolean;
	/** What it stands behind, where that is known. */
	after?: string;
	rows: readonly SidebarItem[];
};
/** In the order that the service has them in. */
const isBefore = (a: Line, b: Line) =>
	a.isFolder === b.isFolder ? orderOf(a.name) < orderOf(b.name) : a.isFolder;
/** What was removed from a folder and nobody has seen yet: it stands where it stood, until it is pressed. */
function goneFrom(
	folder: string,
	level: number,
	{ explorer }: Part,
	now: ExplorerNow,
): Line[] {
	const { unseen, folders } = now;
	const { items, next }: Partial<Folder> = folders[folder] ?? {};
	if (!items) return [];
	const there = new Set(
		items
			.map(({ name }) => name)
			.filter((name) => unseen.get(pathOf(folder, name))?.word !== "removed"),
	);
	/** The paths by what of them stood in this folder. */
	const gone = new Map<string, string[]>();
	for (const [path, { word }] of unseen) {
		if (word !== "removed" || (folder && !path.startsWith(`${folder}/`)))
			continue;
		if (!isListed(path, now)) continue;
		const [name, deeper] = path
			.slice(folder ? folder.length + 1 : 0)
			.split("/");
		// What is in a folder that is there stands in that one, and one of the next page may be there.
		if (there.has(name) || (deeper !== undefined && next)) continue;
		gone.set(name, [...(gone.get(name) ?? []), path]);
	}
	const line = (
		name: string,
		paths: readonly string[],
		icon: LucideIcon,
	): Line => ({
		name,
		isFolder: icon === FolderIcon,
		after: unseen.get(paths[0])?.after,
		rows: [
			{
				id: `/${pathOf(folder, name)}`,
				name,
				icon,
				level,
				isDim: true,
				isQuiet: true,
				isFile: true,
				...became({
					word: "removed",
					byAgent: oneOf(paths.map((path) => unseen.get(path)?.byAgent)),
				}),
				description: "Press to take it off the list",
				onSelect: () => explorer.seen(...paths),
			},
		],
	});
	const all = [...gone.values()].flat();
	if (gone.size > GONE) return [line(many(all.length, "file"), all, File)];
	return [...gone].map(([name, paths]) =>
		line(
			name,
			paths,
			paths[0] === pathOf(folder, name) ? signOf(name) : FolderIcon,
		),
	);
}
function filesIn(
	folder: string,
	level: number,
	part: Part,
	now: ExplorerNow,
): SidebarItem[] {
	const { explorer } = part;
	const { items, total, next, failure } = now.folders[folder] ?? {};
	const { front } = part.host;
	const inView = front && part.explorer.pathOf(front);
	// What was removed is none of them from the moment that it is known, and not only once the folder has been read again.
	const shown = (items ?? []).filter(
		({ name, hidden }) =>
			(now.showsHidden || !hidden) &&
			now.unseen.get(pathOf(folder, name))?.word !== "removed",
	);
	const rowsOf = (item: FolderItem): SidebarItem[] => {
		const path = pathOf(folder, item.name);
		const row = { id: `/${path}`, name: item.name, level };
		if (item.kind === "folder") {
			const isOpen = now.open.has(path);
			const changed = isOpen ? 0 : changedIn(path, now, inView);
			return [
				{
					...row,
					icon: isOpen ? FolderOpen : FolderIcon,
					expanded: isOpen,
					isBusy: isOpen && !now.folders[path],
					isState: changed > 0,
					stays: changed > 0,
					value: changed ? `${number.format(changed)} changed` : undefined,
					onSelect: () => explorer.toggle(path),
					menu: [copiesPath(path, part.host.root)],
				},
				...(isOpen ? filesIn(path, level + 1, part, now) : []),
			];
		}
		const opens = item.kind === "file" ? (item.artifact ?? item.ref) : null;
		return [
			{
				...row,
				icon:
					item.kind === "link" ? FileSymlink : signOf(item.name, item.viewer),
				isDim: !opens,
				isFile: true,
				...became(
					now.unseen.get(path),
					!!opens && part.host.front === unpinned(opens.uri),
				),
				...(opens
					? opening(
							part,
							{
								ref: unpinned(opens.uri),
								name: item.name,
								path,
								viewer: item.viewer,
							},
							item.artifact ? "artifact" : undefined,
						)
					: {
							onSelect: () => {},
							unavailable: cannotOpen(item),
							menu: [copiesPath(path, part.host.root)],
						}),
			},
		];
	};
	const lines = shown.map(
		(item): Line => ({
			name: item.name,
			isFolder: item.kind === "folder",
			rows: rowsOf(item),
		}),
	);
	for (const gone of goneFrom(folder, level, part, now)) {
		// The first of the files stood behind the last folder, and folders have come since.
		const after = lines.findIndex(
			({ name, isFolder }) => name === gone.after && isFolder === gone.isFolder,
		);
		const at =
			after < 0 ? lines.findIndex((line) => isBefore(gone, line)) : after + 1;
		lines.splice(at < 0 ? lines.length : at, 0, gone);
	}
	// A list says to nobody who hears it how far in something is, or how much there is of it.
	const all = next ? (total ?? 0) : lines.length;
	const where = folder
		? ` in ${folder.slice(folder.lastIndexOf("/") + 1)}`
		: "";
	const rows = lines.flatMap(({ rows: [first, ...inside] }, i) => [
		{
			...first,
			description: [
				`${number.format(i + 1)} of ${number.format(all)}${where}`,
				first.description,
			]
				.filter(Boolean)
				.join(". "),
		},
		...inside,
	]);
	// Where the service says nothing at all, that is told once, and in a folder of which nothing is known.
	if (failure && !(now.failure && (items || !folder)))
		rows.push({
			...fails(`${folder}//failure`, failure, () => explorer.again()),
			level,
		});
	else if (next)
		rows.push({
			id: `${folder}//more`,
			name: `${number.format((total ?? 0) - (items?.length ?? 0))} more`,
			icon: Ellipsis,
			isQuiet: true,
			level,
			onSelect: () => void explorer.more(folder),
		});
	return rows;
}
const cannotOpen = ({ kind }: FolderItem) =>
	kind === "link"
		? "A link: Studio opens only what is in the project itself"
		: kind === "other"
			? "Not a file that can be read"
			: "Studio cannot name this file: its name has signs that are no letters";

function Files() {
	const part = usePart();
	const now = useNow(part.explorer);
	return (
		<SidebarList
			label="Files"
			items={filesIn("", 0, part, now)}
			shows={now.shows === undefined ? undefined : `/${now.shows}`}
			onShown={part.explorer.shown}
		/>
	);
}

/** Puts something into the message that is being written, and leads there. */
export function useOnRefer() {
	const { openAgentAt } = useShell();
	return (one: Referable) => {
		// The message box is drawn first, where the panel was closed.
		flushSync(() => openAgentAt("composer"));
		addToMessage(one);
	};
}

const ExplorerContext = createContext<Pick<Part, "explorer" | "host"> | null>(
	null,
);
function usePart(): Part {
	const part = useContext(ExplorerContext);
	const onRefer = useOnRefer();
	const { resourceOpened: onOpened } = useShell();
	if (!part) throw new Error("A section of the explorer outside of it");
	const { results } = useNow(part.explorer);
	const names = namesOf(results);
	return { ...part, names, onRefer, onOpened };
}

/** "top_hits.csv and rep1.csv changed, 3 files new, by an agent" */
function newsSaid(what: readonly News[]) {
	const parts = (["changed", "removed", "new"] as const).flatMap((word) => {
		const names = what.filter((one) => one.word === word);
		if (names.length === 0) return [];
		const those =
			names.length > 2
				? many(names.length, "file")
				: names.map(({ name }) => name).join(" and ");
		return [`${those} ${word}`];
	});
	const who = oneOf(what.map(({ byAgent }) => byAgent));
	return [
		...parts,
		...(who === undefined ? [] : [who ? "by an agent" : "outside Studio"]),
	].join(", ");
}

/** Puts the three sections into the sidebar, and keeps what they list as it is for as long as it is there. */
export function ExplorerSections({
	registry,
	explorer,
	host,
	children,
}: {
	registry: ViewRegistry;
	explorer: Explorer;
	host: ExplorerHost;
	/** The shell whose sidebar it is. */
	children: ReactNode;
}) {
	const { datasets, results, folders, failure, showsHidden, unseen } =
		useNow(explorer);
	// A heading comes with what stands under it: none is there for nothing.
	const hasData = !!datasets?.length || !!failure || !!(datasets && host.onAdd);
	const hasResults = !!results?.length;
	const hasFiles =
		!!folders[""]?.items?.length ||
		!!folders[""]?.failure ||
		[...unseen].some(
			([path, { word }]) =>
				word === "removed" && (showsHidden || !isHidden(path)),
		);
	useEffect(() => explorer.start(), [explorer]);
	const { say, front } = host;
	// Whoever comes to it has seen it, so that it is missed when it goes, and whoever leaves it has seen what became of it meanwhile.
	useEffect(() => {
		if (front === undefined) return;
		explorer.inView(front);
		return () => explorer.inView(front);
	}, [explorer, front]);
	useEffect(
		() => say && explorer.onNews((what) => say(newsSaid(what))),
		[explorer, say],
	);
	const wasAway = useRef(false);
	useEffect(() => {
		if (failure) say?.(failure);
		else if (wasAway.current) say?.("Studio's service answers again");
		wasAway.current = !!failure;
	}, [failure, say]);
	useEffect(() => {
		if (hasData)
			return registry.register({
				id: "data",
				region: "sidebar",
				title: "Data",
				order: 1,
				render: () => <Datasets />,
			});
	}, [registry, hasData]);
	useEffect(() => {
		if (hasResults)
			return registry.register({
				id: "results",
				region: "sidebar",
				title: "Results",
				order: 2,
				render: () => <Results />,
			});
	}, [registry, hasResults]);
	useEffect(() => {
		if (hasFiles)
			return registry.register({
				id: "files",
				region: "sidebar",
				title: "Files",
				order: 3,
				menu: [
					{
						type: "check",
						id: "hidden",
						label: "Show hidden files",
						checked: showsHidden,
						onCheckedChange: explorer.showHidden,
					},
				],
				render: () => <Files />,
			});
	}, [registry, explorer, hasFiles, showsHidden]);
	const part = useMemo(() => ({ explorer, host }), [explorer, host]);
	return <ExplorerContext value={part}>{children}</ExplorerContext>;
}

/** So many files are offered for some words. */
const OFFERED = 20;
/** What the palette offers of a project: its data and its results, and while somebody types, its files. */
export function useExplorerSearch(
	explorer: Explorer | undefined,
	host: ExplorerHost,
) {
	const now = useSyncExternalStore(
		explorer?.subscribe ?? nothing,
		explorer ? explorer.get : none,
	);
	const { datasets = [], results = NO_RESULTS } = now ?? {};
	const names = namesOf(results);
	const open = (what: Opened) => {
		explorer?.seen(what.path ?? unpinned(what.ref));
		host.onOpen(what);
	};
	const { root } = host;
	const palette: PaletteEntry[] = [
		...datasets.map(({ ref, name, record_count: count }) => ({
			id: ref.uri,
			group: "Data",
			label: ref.label ?? name,
			icon: Table2,
			value: many(count, "record"),
			onSelect: () =>
				open({
					ref: unpinned(ref.uri),
					name: ref.label ?? name,
					viewer: null,
				}),
			opens: true,
		})),
		...results.map((one) => {
			const ref = unpinned(one.ref.uri);
			const name = names.get(ref) ?? one.name;
			return {
				id: ref,
				group: "Results",
				label: name,
				icon: signOf(one.name),
				value:
					one.state === "missing" || one.state === "gone"
						? "missing"
						: undefined,
				onSelect: () =>
					open({ ref, name, path: pathOfResult(one), viewer: null }),
				opens: true,
			};
		}),
	];
	const onFind =
		explorer &&
		(async (words: string): Promise<Found> => {
			// A whole path, as another program has it, finds its file here too.
			const isWhole = !!root && words.startsWith(root);
			const { items, whole, total } = await explorer.find(
				isWhole
					? words.slice(root.length).replaceAll("\\", "/").replace(/^\/+/, "")
					: words,
				OFFERED,
			);
			const entries = items.flatMap(({ folder, ...item }): FoundEntry[] => {
				const { name, ref: file, viewer, artifact } = item;
				const uri = (artifact ?? file)?.uri;
				// What these words find among the results stands there already.
				const result =
					artifact && resultsByRef(results).get(unpinned(artifact.uri));
				if (
					!uri ||
					(result && hasWords(names.get(unpinned(result.ref.uri)) ?? "", words))
				)
					return [];
				const ref = unpinned(uri);
				const path = pathOf(folder, name);
				return [
					{
						id: ref,
						group: "Files",
						label: name,
						isFile: true,
						also: folder || undefined,
						path: isWhole ? words : path,
						icon: signOf(name, viewer),
						onSelect: () => {
							open({ ref, name, path, viewer });
							explorer.show(path, item);
						},
						opens: true,
					},
				];
			});
			return {
				entries,
				total: items.length < total ? total : undefined,
				note: whole ? undefined : "Not every folder was looked through",
			};
		});
	return { palette, onFind };
}
const nothing = () => () => {};
const none = () => undefined;
