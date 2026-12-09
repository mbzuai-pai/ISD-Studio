import { Check, ChevronsUpDown, Plus, RotateCw } from "lucide-react";
import { useState } from "react";
import { Lockup, RingsMark } from "@/assets/brand/RingsMark";
import { Button } from "@/components/ui/button";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
} from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { PageName, Project } from "@/science";
import { navGroups } from "./nav";
import { noticesLabel } from "./notices";

export type RuntimeState =
	| "browser"
	| "idle"
	| "connecting"
	| "connected"
	| "error";

export type SidebarProps = {
	page: PageName;
	onNavigate: (page: PageName) => void;
	runningCount: number;
	collapsed: boolean;
	projects: Project[];
	project: Project | null;
	connected: boolean;
	onOpenProjects: () => void;
	onSelectProject: (project: Project) => void;
	onNewProject: () => void;
	runtime: RuntimeState;
	runtimeMessage?: string;
	onRetry: () => void;
	providerReady: boolean | null;
	onNotices: () => void;
};

function initials(name: string) {
	const words = name.trim().split(/\s+/).filter(Boolean);
	return (
		(
			(words[0]?.[0] ?? "") + (words[1]?.[0] ?? words[0]?.[1] ?? "")
		).toUpperCase() || "–"
	);
}

function ProjectAvatar({
	name,
	className,
}: {
	name: string | null;
	className?: string;
}) {
	return (
		<span
			aria-hidden
			className={cn(
				"grid size-7 shrink-0 place-items-center rounded-md border border-line-2 bg-ink-3 text-2xs font-semibold tracking-wide text-chalk",
				className,
			)}
		>
			{name ? initials(name) : "–"}
		</span>
	);
}

function ProjectSwitcher({
	collapsed,
	projects,
	project,
	connected,
	onOpen,
	onSelect,
	onNew,
}: {
	collapsed: boolean;
	projects: Project[];
	project: Project | null;
	connected: boolean;
	onOpen: () => void;
	onSelect: (p: Project) => void;
	onNew: () => void;
}) {
	const [open, setOpen] = useState(false);
	const trigger = (
		<PopoverTrigger asChild>
			<button
				type="button"
				aria-label={`Project: ${project?.name ?? "none"}. Switch project`}
				className={cn(
					"flex w-full items-center gap-2.5 rounded-lg text-left outline-none transition-colors duration-150",
					"hover:bg-ink-3 focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=open]:bg-ink-3",
					collapsed
						? "justify-center p-1"
						: "border border-line bg-ink-2 py-1.5 pl-1.5 pr-2",
				)}
			>
				<ProjectAvatar name={project?.name ?? null} />
				{!collapsed && (
					<>
						<span className="min-w-0 flex-1">
							<span className="block text-2xs leading-4 text-quiet">
								Project
							</span>
							<span className="block truncate text-sm font-medium leading-5 text-chalk">
								{project?.name ??
									(connected ? "No project yet" : "Open a project")}
							</span>
						</span>
						<ChevronsUpDown
							aria-hidden
							className="size-3.5 shrink-0 text-quiet"
						/>
					</>
				)}
			</button>
		</PopoverTrigger>
	);
	return (
		<Popover
			open={open}
			onOpenChange={(v) => {
				setOpen(v);
				if (v) onOpen();
			}}
		>
			{collapsed ? (
				<Tooltip content={project?.name ?? "Projects"} side="right">
					{trigger}
				</Tooltip>
			) : (
				trigger
			)}
			<PopoverContent
				className="w-64 p-0"
				side={collapsed ? "right" : "bottom"}
			>
				<Command>
					<CommandInput placeholder="Find a project…" wrapperClassName="h-10" />
					<CommandList>
						<CommandEmpty>
							{connected
								? "No projects match."
								: "Connecting to the local runtime…"}
						</CommandEmpty>
						{projects.length > 0 && (
							<CommandGroup heading="Projects">
								{projects.map((p) => (
									<CommandItem
										key={p.id}
										value={`${p.name} ${p.id}`}
										onSelect={() => {
											onSelect(p);
											setOpen(false);
										}}
									>
										<ProjectAvatar name={p.name} className="size-6" />
										<span className="min-w-0 flex-1 truncate">{p.name}</span>
										{p.id === project?.id && (
											<Check
												aria-label="Active"
												className="size-3.5 text-chalk"
											/>
										)}
									</CommandItem>
								))}
							</CommandGroup>
						)}
						{connected && (
							<>
								{projects.length > 0 && <CommandSeparator />}
								<CommandGroup>
									<CommandItem
										value="new project create"
										onSelect={() => {
											setOpen(false);
											onNew();
										}}
									>
										<Plus />
										New project
									</CommandItem>
								</CommandGroup>
							</>
						)}
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	);
}

const runtimeText: Record<RuntimeState, string> = {
	browser: "Desktop app required",
	idle: "Not started",
	connecting: "Connecting…",
	connected: "Connected",
	error: "Unavailable",
};

function RuntimeStatus({
	collapsed,
	state,
	message,
	onRetry,
}: {
	collapsed: boolean;
	state: RuntimeState;
	message?: string;
	onRetry: () => void;
}) {
	const dot = (
		<span
			className="relative grid size-2 shrink-0 place-items-center"
			aria-hidden
		>
			<span
				className={cn(
					"size-2 rounded-full",
					state === "connected" && "bg-success",
					state === "connecting" && "animate-pulse-dot bg-warning",
					state === "error" && "bg-danger",
					(state === "browser" || state === "idle") && "border border-quiet",
				)}
			/>
		</span>
	);
	if (collapsed)
		return (
			<Tooltip content={`Local runtime: ${runtimeText[state]}`} side="right">
				<button
					type="button"
					aria-label={`Local runtime: ${runtimeText[state]}${state === "error" ? ". Retry" : ""}`}
					onClick={state === "error" ? onRetry : undefined}
					className="grid size-8 place-items-center rounded-md outline-none hover:bg-ink-3 focus-visible:ring-2 focus-visible:ring-ring/60"
				>
					{dot}
				</button>
			</Tooltip>
		);
	return (
		<div
			role="status"
			className="flex min-h-7 items-center gap-2 text-xs"
			title={message}
		>
			{dot}
			<span className="text-chalk">Local runtime</span>
			<span className="truncate text-quiet">{runtimeText[state]}</span>
			{state === "error" && (
				<Button
					size="sm"
					variant="ghost"
					className="-mr-1 ml-auto h-6 px-1.5"
					onClick={onRetry}
				>
					<RotateCw />
					Retry
				</Button>
			)}
		</div>
	);
}

/**
 * The app's left column: brand, project switcher, grouped navigation, runtime status, provider, version and the
 * licences and third-party notices.
 */
export function Sidebar(props: SidebarProps) {
	const { page, onNavigate, runningCount, collapsed } = props;
	return (
		<div className="relative z-40 shrink-0 border-r border-line bg-ink">
			<nav
				aria-label="Workspace navigation"
				data-collapsed={collapsed || undefined}
				className={cn(
					"sticky top-0 flex h-screen flex-col transition-[width] duration-150 ease-out",
					collapsed ? "w-(--sidebar-rail)" : "w-(--sidebar-width)",
				)}
			>
				<div
					data-tauri-drag-region
					className={cn(
						"flex h-(--topbar-height) shrink-0 items-center",
						collapsed ? "justify-center" : "px-4",
					)}
				>
					<h1 className="m-0 flex items-center">
						{collapsed ? (
							<>
								<RingsMark size={16} />
								<span className="sr-only">ISD Studio</span>
							</>
						) : (
							<Lockup size={16} />
						)}
					</h1>
				</div>
				<div className={cn("shrink-0 pb-2 pt-3", collapsed ? "px-2" : "px-3")}>
					<ProjectSwitcher
						collapsed={collapsed}
						projects={props.projects}
						project={props.project}
						connected={props.connected}
						onOpen={props.onOpenProjects}
						onSelect={props.onSelectProject}
						onNew={props.onNewProject}
					/>
				</div>
				<div
					className={cn(
						"min-h-0 flex-1 overflow-y-auto pb-4",
						collapsed ? "px-2" : "px-3",
					)}
				>
					{navGroups.map((group) => (
						<div key={group.label} className="mt-4 first:mt-3">
							{collapsed ? (
								<div aria-hidden className="mx-auto mb-2 h-px w-5 bg-line" />
							) : (
								<p className="eyebrow mb-1 px-2">{group.label}</p>
							)}
							<ul className="m-0 grid list-none gap-0.5 p-0">
								{group.items.map(({ page: p, icon: Icon, shortcut }) => {
									const active = p === page;
									const badge =
										p === "Jobs" && runningCount > 0 ? runningCount : null;
									const button = (
										<button
											type="button"
											aria-label={p}
											aria-current={active ? "page" : undefined}
											onClick={() => onNavigate(p)}
											className={cn(
												"group/nav relative flex h-8 w-full items-center gap-2.5 rounded-md text-sm outline-none transition-colors duration-150",
												"focus-visible:ring-2 focus-visible:ring-ring/60",
												collapsed ? "justify-center" : "px-2",
												active
													? "bg-ink-3 font-medium text-chalk"
													: "text-quiet hover:bg-ink-2 hover:text-chalk",
											)}
										>
											{active && (
												<span
													aria-hidden
													className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-[linear-gradient(180deg,var(--ramp-2),var(--ramp-4))]"
												/>
											)}
											<Icon
												aria-hidden
												className={cn(
													"size-4 shrink-0",
													active
														? "text-chalk"
														: "text-quiet group-hover/nav:text-chalk",
												)}
											/>
											{!collapsed && (
												<span className="min-w-0 flex-1 truncate text-left">
													{p}
												</span>
											)}
											{badge != null &&
												(collapsed ? (
													<span
														aria-hidden
														className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-brand-2"
													/>
												) : (
													<span
														aria-hidden
														className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-primary/15 px-1 text-2xs font-medium tabular-nums text-brand-2"
													>
														{badge}
													</span>
												))}
											{!collapsed && badge == null && (
												<Kbd
													mod
													aria-hidden
													className="opacity-0 transition-opacity group-hover/nav:opacity-100 group-focus-visible/nav:opacity-100"
												>
													{shortcut}
												</Kbd>
											)}
										</button>
									);
									return (
										<li key={p}>
											{collapsed ? (
												<Tooltip
													side="right"
													content={
														badge != null ? `${p} · ${badge} running` : p
													}
													shortcut={<Kbd mod>{shortcut}</Kbd>}
												>
													{button}
												</Tooltip>
											) : (
												button
											)}
										</li>
									);
								})}
							</ul>
						</div>
					))}
				</div>
				<div
					className={cn(
						"grid shrink-0 gap-2 border-t border-line",
						collapsed ? "justify-items-center px-2 py-3" : "px-4 py-3",
					)}
				>
					<RuntimeStatus
						collapsed={collapsed}
						state={props.runtime}
						message={props.runtimeMessage}
						onRetry={props.onRetry}
					/>
					{!collapsed && (
						<div className="flex items-center justify-between gap-2">
							<Tooltip
								content={`Provider: RiboLoop${props.providerReady == null ? "" : props.providerReady ? " · Ready" : " · Not set up"}. Its colour line is the ramp used for data.`}
								side="top"
							>
								<span className="inline-flex h-6 min-w-0 items-center gap-1.5 rounded-full border border-line px-2 text-xs text-chalk">
									<span
										aria-hidden
										className="size-2 shrink-0 rounded-full bg-[linear-gradient(135deg,var(--ramp-1),var(--ramp-5))]"
									/>
									<span className="truncate">RiboLoop</span>
									{props.providerReady != null && (
										<span className="sr-only">
											{props.providerReady ? "Ready" : "Not set up"}
										</span>
									)}
								</span>
							</Tooltip>
							<span
								className="whitespace-nowrap font-mono text-2xs text-quiet"
								title="ISD Studio version"
							>
								v{__APP_VERSION__}
							</span>
						</div>
					)}
					{!collapsed && (
						<button
							type="button"
							onClick={props.onNotices}
							className="justify-self-start rounded-xs text-left text-2xs text-quiet underline decoration-transparent underline-offset-[3px] outline-none transition-colors duration-150 hover:text-chalk hover:decoration-line-2 focus-visible:ring-2 focus-visible:ring-ring/60"
						>
							{noticesLabel}
						</button>
					)}
				</div>
			</nav>
		</div>
	);
}
