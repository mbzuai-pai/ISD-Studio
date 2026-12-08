import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

function Workspace() {
	const [status, setStatus] = useState("Connecting to local runtime…");
	useEffect(() => {
		if (isTauri()) {
			invoke("connect_runtime").then(
				() => setStatus("Local runtime connected"),
				(error: unknown) => setStatus(`Runtime unavailable: ${String(error)}`),
			);
		}
	}, []);
	return (
		<main>
			<h1>ISD Studio</h1>
			{isTauri() && <p role="status">{status}</p>}
		</main>
	);
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing application root");
createRoot(root).render(<Workspace />);
