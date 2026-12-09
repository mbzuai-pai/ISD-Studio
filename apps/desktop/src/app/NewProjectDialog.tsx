import { useState } from "react";
import { Field } from "@/components/Field";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { errorText } from "@/science";

/** "New project" from the project switcher or the Projects page. */
export function NewProjectDialog({
	open,
	onOpenChange,
	onCreate,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onCreate: (name: string) => Promise<void>;
}) {
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	async function submit(e: React.FormEvent) {
		e.preventDefault();
		if (!name.trim()) return;
		setBusy(true);
		setError("");
		try {
			await onCreate(name.trim());
			setName("");
			onOpenChange(false);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	}
	return (
		<Dialog
			open={open}
			onOpenChange={(v) => {
				if (!v) setError("");
				onOpenChange(v);
			}}
		>
			<DialogContent>
				<form onSubmit={submit} className="grid gap-5">
					<DialogHeader>
						<DialogTitle>New project</DialogTitle>
						<DialogDescription>
							A project keeps datasets, trained heads and runs together, on this
							computer.
						</DialogDescription>
					</DialogHeader>
					<Field label="Project name" error={error || undefined}>
						<Input
							autoFocus
							required
							value={name}
							placeholder="e.g. Riboswitch screen"
							onChange={(e) => setName(e.target.value)}
						/>
					</Field>
					<DialogFooter>
						<Button variant="ghost" onClick={() => onOpenChange(false)}>
							Cancel
						</Button>
						<Button
							type="submit"
							variant="primary"
							loading={busy}
							disabled={!name.trim()}
						>
							Create project
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
