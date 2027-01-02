// What the sidebar asks of the service, as the window reaches it (src-tauri/src/reads.rs, src-tauri/src/stream.rs).
import { openStream } from "@/stream";
import {
	findFiles,
	listFiles,
	listResources,
} from "@/workspace-protocol/client";
import type { Revision } from "@/workspace-protocol/types";
import type { ExplorerRoutes } from "./explorer";

export const explorerRoutes: ExplorerRoutes = {
	list: listResources,
	folder: (project, query) => listFiles(project, query),
	find: (project, words, limit) => findFiles(project, words, limit),
	follow: (projectId, { after, lineage }, hear) =>
		openStream(
			"events",
			{ projectId, query: { after, lineage } },
			({ event, data }) => {
				if (event === "revision") hear({ event, revision: data as Revision });
				// What else comes, as the state of the view, is for others.
				if (event === "reset" || event === "closed") hear({ event });
			},
		),
};
