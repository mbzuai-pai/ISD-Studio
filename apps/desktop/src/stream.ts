import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

// The service's event streams, as the shell relays them (src-tauri/src/stream.rs). The
// window never holds the service's secret, so it cannot read a stream itself.

/** The Tauri event under which each stream the shell knows arrives. */
const channels = { events: "workspace-event" } as const;
export type StreamName = keyof typeof channels;

/**
 * One event of a stream. After `reset` the stream is over: read again and open a new one.
 * After `closed`, which the shell sends itself, it is over too, and `data.detail` says why.
 */
export type StreamEvent = {
	stream: number;
	event: string;
	id: string | null;
	data: unknown;
};

let last = 0;

/** Open a stream and hear each of its events. Returns what closes it. */
export async function openStream(
	name: StreamName,
	options: { projectId?: number; query?: Record<string, string | number> },
	hear: (event: StreamEvent) => void,
): Promise<() => Promise<void>> {
	const stream = ++last;
	// Listening comes first, so that nothing is sent before there is someone to hear it.
	const unlisten = await listen<StreamEvent>(channels[name], ({ payload }) => {
		if (payload.stream === stream) hear(payload);
	});
	try {
		await invoke("stream_open", { stream, name, ...options });
	} catch (error) {
		unlisten();
		throw error;
	}
	return async () => {
		unlisten();
		await invoke("stream_close", { stream });
	};
}
