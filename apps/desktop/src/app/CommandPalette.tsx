import { ArrowRight, FolderOpen, Map as MapIcon, Search } from "lucide-react";
import { useEffect, useState } from "react";
import {
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandShortcut,
} from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import { type PageName, type Project, pages, type Row } from "@/science";
import { navItem } from "./nav";

export type CommandPaletteProps = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	rows: Row[];
	projects: Project[];
	activeProjectId: number | null;
	onPage: (page: PageName) => void;
	onRecord: (row: Row) => void;
	onAtlasSearch: (query: string) => void;
	onProject: (project: Project) => void;
};

/** ⌘/Ctrl+K: jump to a page, open a dataset record in Atlas, search Atlas features, or switch project. */
export function CommandPalette({
	open,
	onOpenChange,
	rows,
	projects,
	activeProjectId,
	onPage,
	onRecord,
	onAtlasSearch,
	onProject,
}: CommandPaletteProps) {
	const [query, setQuery] = useState("");
	useEffect(() => {
		if (open) setQuery("");
	}, [open]);
	const q = query.trim().toLowerCase();
	const matchingPages = pages.filter((p) => p.toLowerCase().includes(q));
	const matchingRecords = q
		? rows.filter((r) => r.id.toLowerCase().includes(q)).slice(0, 8)
		: [];
	const matchingProjects = projects.filter(
		(p) => p.id !== activeProjectId && p.name.toLowerCase().includes(q),
	);
	return (
		<CommandDialog
			open={open}
			onOpenChange={onOpenChange}
			title="Search workspace"
			commandProps={{
				shouldFilter: false,
				loop: true,
				label: "Search pages, records or Atlas features",
			}}
		>
			<CommandInput
				value={query}
				onValueChange={setQuery}
				placeholder="Search pages, records or Atlas features…"
				aria-label="Search pages, records or Atlas features"
			/>
			<CommandList className="max-h-[min(420px,60vh)]">
				<CommandEmpty>Nothing matches “{query}”.</CommandEmpty>
				{matchingPages.length > 0 && (
					<CommandGroup heading="Pages">
						{matchingPages.map((p) => {
							const { icon: Icon, shortcut } = navItem(p);
							return (
								<CommandItem
									key={p}
									value={`page:${p}`}
									onSelect={() => onPage(p)}
								>
									<Icon />
									{p}
									<CommandShortcut>
										<Kbd mod>{shortcut}</Kbd>
									</CommandShortcut>
								</CommandItem>
							);
						})}
					</CommandGroup>
				)}
				{matchingRecords.length > 0 && (
					<CommandGroup heading="Records">
						{matchingRecords.map((r) => (
							<CommandItem
								key={r.id}
								value={`record:${r.id}`}
								onSelect={() => onRecord(r)}
							>
								<MapIcon />
								<span className="min-w-0 flex-1 truncate">
									Open <span className="font-mono text-xs">{r.id}</span> in
									Atlas
								</span>
								<span className="text-xs tabular-nums text-quiet">
									{r.sequence.length} nt
								</span>
							</CommandItem>
						))}
					</CommandGroup>
				)}
				{q && (
					<CommandGroup heading="Atlas">
						<CommandItem
							value={`atlas:${q}`}
							onSelect={() => onAtlasSearch(query.trim())}
						>
							<Search />
							<span className="min-w-0 flex-1 truncate">
								Search Atlas features for “{query.trim()}”
							</span>
							<ArrowRight className="size-3.5" />
						</CommandItem>
					</CommandGroup>
				)}
				{matchingProjects.length > 0 && (
					<CommandGroup heading="Switch project">
						{matchingProjects.slice(0, 6).map((p) => (
							<CommandItem
								key={p.id}
								value={`project:${p.id}`}
								onSelect={() => onProject(p)}
							>
								<FolderOpen />
								{p.name}
							</CommandItem>
						))}
					</CommandGroup>
				)}
			</CommandList>
			<div className="flex items-center gap-4 border-t border-line px-3.5 py-2 text-2xs text-quiet">
				<span className="flex items-center gap-1.5">
					<Kbd>↑</Kbd>
					<Kbd>↓</Kbd> to move
				</span>
				<span className="flex items-center gap-1.5">
					<Kbd>↵</Kbd> to open
				</span>
				<span className="flex items-center gap-1.5">
					<Kbd>esc</Kbd> to close
				</span>
			</div>
		</CommandDialog>
	);
}
