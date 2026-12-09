import { ChevronDown, Database, PanelLeft, Search } from "lucide-react";
import { Combobox } from "@/components/Combobox";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { Dataset, PageName, Project } from "@/science";
import { navItem } from "./nav";

export type TopBarProps = {
	page: PageName;
	project: Project | null;
	datasets: Dataset[];
	dataset: Dataset | null;
	onDataset: (dataset: Dataset) => void;
	onSearch: () => void;
	collapsed: boolean;
	onToggleSidebar: () => void;
};

function Separator() {
	return (
		<li aria-hidden className="select-none text-line-2">
			/
		</li>
	);
}

/** The 48px bar above every page: sidebar toggle, breadcrumb (project / dataset / page) and search (⌘K). */
export function TopBar({
	page,
	project,
	datasets,
	dataset,
	onDataset,
	onSearch,
	collapsed,
	onToggleSidebar,
}: TopBarProps) {
	const projectScoped = page !== "Single sequence";
	return (
		<header
			data-tauri-drag-region
			className="sticky top-0 z-30 flex h-(--topbar-height) shrink-0 items-center gap-3 border-b border-line bg-ink/90 px-4 backdrop-blur-md supports-[backdrop-filter]:bg-ink/75"
		>
			<Tooltip
				content={collapsed ? "Expand sidebar" : "Collapse sidebar"}
				side="bottom"
			>
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
					aria-pressed={!collapsed}
					onClick={onToggleSidebar}
				>
					<PanelLeft />
				</Button>
			</Tooltip>
			<nav
				aria-label="Breadcrumb"
				className="min-w-0 flex-1"
				data-tauri-drag-region
			>
				<ol
					className="m-0 flex min-w-0 list-none items-center gap-2 p-0 text-sm"
					data-tauri-drag-region
				>
					{projectScoped ? (
						<>
							<li className="min-w-0 max-w-[24ch] truncate text-quiet">
								{project?.name ?? "No project"}
							</li>
							<Separator />
							<li className="min-w-0">
								{datasets.length ? (
									<Combobox
										aria-label="Active dataset"
										options={datasets.map((d) => ({
											value: String(d.id),
											label: d.name,
											detail: `${d.record_count.toLocaleString("en-US")} records`,
										}))}
										value={dataset ? String(dataset.id) : null}
										onValueChange={(v) => {
											const d = datasets.find((x) => String(x.id) === v);
											if (d) onDataset(d);
										}}
										searchPlaceholder="Find a dataset…"
										contentClassName="w-72"
										indicator={false}
										triggerClassName={cn(
											"flex h-7 max-w-[28ch] items-center gap-1.5 rounded-md px-1.5 text-sm text-quiet outline-none transition-colors",
											"hover:bg-ink-3 hover:text-chalk focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=open]:bg-ink-3 data-[state=open]:text-chalk",
										)}
										renderValue={(o) => (
											<>
												<Database aria-hidden className="size-3.5 shrink-0" />
												<span className="min-w-0 truncate">
													{o?.label ?? "Choose dataset"}
												</span>
												<ChevronDown
													aria-hidden
													className="size-3.5 shrink-0"
												/>
											</>
										)}
									/>
								) : (
									<span className="text-quiet/70">No dataset</span>
								)}
							</li>
						</>
					) : (
						<li className="text-quiet">{navItem(page).group}</li>
					)}
					<Separator />
					<li aria-current="page" className="truncate font-medium text-chalk">
						{page}
					</li>
				</ol>
			</nav>
			<button
				type="button"
				aria-label="Search"
				aria-keyshortcuts="Meta+K Control+K"
				onClick={onSearch}
				className={cn(
					"flex h-8 shrink-0 items-center gap-2 rounded-md border border-line bg-ink-2 pl-2.5 pr-1.5 text-sm text-quiet outline-none transition-colors duration-150",
					"hover:border-line-2 hover:text-chalk focus-visible:ring-2 focus-visible:ring-ring/60",
					"w-9 justify-center px-0 sm:w-52 sm:justify-start sm:pl-2.5 sm:pr-1.5",
				)}
			>
				<Search aria-hidden className="size-4 shrink-0" />
				<span className="hidden flex-1 text-left sm:inline">Search…</span>
				<Kbd mod className="hidden sm:inline-flex">
					K
				</Kbd>
			</button>
		</header>
	);
}
