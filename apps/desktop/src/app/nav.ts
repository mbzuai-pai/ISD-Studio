import {
	Dna,
	FolderOpen,
	GraduationCap,
	ListChecks,
	type LucideIcon,
	Map as MapIcon,
	Scale,
	Target,
} from "lucide-react";
import type { PageName } from "@/science";

export type NavItem = { page: PageName; icon: LucideIcon; shortcut: number };
export type NavGroup = { label: string; items: NavItem[] };

/** Sidebar groups. The shortcut number is the page's position in `pages` (⌘/Ctrl+1–7). */
export const navGroups: NavGroup[] = [
	{
		label: "Workspace",
		items: [
			{ page: "Projects", icon: FolderOpen, shortcut: 1 },
			{ page: "Jobs", icon: ListChecks, shortcut: 6 },
		],
	},
	{
		label: "Models",
		items: [
			{ page: "Single sequence", icon: Dna, shortcut: 2 },
			{ page: "Predict", icon: Target, shortcut: 3 },
			{ page: "Train", icon: GraduationCap, shortcut: 4 },
			{ page: "Compare", icon: Scale, shortcut: 7 },
		],
	},
	{ label: "Atlas", items: [{ page: "Atlas", icon: MapIcon, shortcut: 5 }] },
];

export const navItems = navGroups.flatMap((g) =>
	g.items.map((item) => ({ ...item, group: g.label })),
);

export function navItem(page: PageName) {
	return navItems.find((i) => i.page === page) ?? navItems[0];
}

export function slug(page: PageName) {
	return page.toLowerCase().replaceAll(" ", "-");
}

/** The page that shows a job's results. */
export function jobPage(operation: string): PageName {
	if (operation === "atlas.inspect") return "Atlas";
	if (operation === "models.train_probe") return "Train";
	if (operation === "bench.compare") return "Compare";
	if (["models.predict", "models.apply_probe"].includes(operation))
		return "Predict";
	return "Jobs";
}
