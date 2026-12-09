import { FileText, Upload, X } from "lucide-react";
import { type DragEvent, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";
import { useFieldControl } from "./ui/field-context";

export type FileDropProps = {
	/** Comma-separated extensions, as for <input accept>, e.g. ".csv,.tsv,.fasta". */
	accept?: string;
	/** The chosen file, or null. FileDrop is controlled. */
	file: { name: string; size?: number } | null;
	/** Called with the chosen or dropped file, or null when the user removes it. */
	onFile: (file: File | null) => void;
	/** Accessible name of the file input when FileDrop is not inside a Field. */
	"aria-label"?: string;
	/** What to drop, e.g. "FASTA, CSV or TSV". */
	hint?: string;
	disabled?: boolean;
	className?: string;
};

function sizeText(bytes?: number) {
	if (bytes == null) return "";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Drag and drop a file, or browse for one. Shows the chosen file with Replace and Remove. A real <input type=file>
 * stays in the DOM, labelled by the surrounding Field, so keyboard users and tests can use it directly.
 */
export function FileDrop({
	accept,
	file,
	onFile,
	hint,
	disabled,
	className,
	...props
}: FileDropProps) {
	const field = useFieldControl();
	const generated = useId();
	const inputId = field?.id ?? `file-${generated}`;
	const input = useRef<HTMLInputElement>(null);
	const [dragging, setDragging] = useState(false);
	const [rejected, setRejected] = useState("");
	const extensions =
		accept?.split(",").map((s) => s.trim().toLowerCase()) ?? [];
	function accepts(name: string) {
		return (
			!extensions.length ||
			extensions.some((ext) => name.toLowerCase().endsWith(ext))
		);
	}
	function choose(f: File | null) {
		setRejected("");
		if (f && !accepts(f.name)) {
			setRejected(`${f.name} is not a ${hint ?? extensions.join(", ")} file.`);
			return;
		}
		onFile(f);
	}
	function drop(e: DragEvent) {
		e.preventDefault();
		setDragging(false);
		if (disabled) return;
		choose(e.dataTransfer.files?.[0] ?? null);
	}
	return (
		<div data-slot="file-drop" className={cn("min-w-0", className)}>
			<input
				ref={input}
				id={inputId}
				type="file"
				accept={accept}
				disabled={disabled}
				aria-label={field ? undefined : props["aria-label"]}
				aria-describedby={field?.describedBy}
				className="sr-only"
				tabIndex={-1}
				onChange={(e) => {
					choose(e.target.files?.[0] ?? null);
					// Allow choosing the same file again after it was removed.
					e.target.value = "";
				}}
			/>
			{file ? (
				<div className="flex items-center gap-3 rounded-lg border border-line bg-ink px-3 py-2.5">
					<span className="grid size-8 shrink-0 place-items-center rounded-md border border-line bg-ink-3 text-quiet">
						<FileText className="size-4" aria-hidden />
					</span>
					<span className="min-w-0 flex-1">
						<span className="block truncate font-mono text-xs text-chalk">
							{file.name}
						</span>
						{file.size != null && (
							<span className="block text-xs text-quiet">
								{sizeText(file.size)}
							</span>
						)}
					</span>
					<Button
						size="sm"
						variant="ghost"
						disabled={disabled}
						onClick={() => input.current?.click()}
					>
						Replace
					</Button>
					<Button
						size="icon-sm"
						variant="ghost"
						aria-label={`Remove ${file.name}`}
						disabled={disabled}
						onClick={() => choose(null)}
					>
						<X />
					</Button>
				</div>
			) : (
				// biome-ignore lint/a11y/noStaticElementInteractions: a pointer-only drop target; the browse button and the labelled file input give keyboard access
				<div
					onDragEnter={(e) => {
						e.preventDefault();
						if (!disabled) setDragging(true);
					}}
					onDragOver={(e) => e.preventDefault()}
					onDragLeave={(e) => {
						if (!e.currentTarget.contains(e.relatedTarget as Node | null))
							setDragging(false);
					}}
					onDrop={drop}
					className={cn(
						"flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-7 text-center transition-colors duration-150",
						dragging ? "border-ramp-2 bg-primary/5" : "border-line-2 bg-ink/60",
						disabled && "opacity-55",
					)}
				>
					<span
						className={cn(
							"grid size-9 place-items-center rounded-full border bg-ink-3",
							dragging
								? "border-ramp-2/60 text-ramp-1"
								: "border-line text-quiet",
						)}
					>
						<Upload className="size-4" aria-hidden />
					</span>
					<p className="text-sm text-chalk">
						{dragging ? "Drop to choose this file" : "Drop a file here, or "}
						{!dragging && (
							<button
								type="button"
								disabled={disabled}
								onClick={() => input.current?.click()}
								className="rounded-xs font-medium text-chalk underline decoration-line-2 underline-offset-[3px] outline-none hover:decoration-chalk focus-visible:ring-2 focus-visible:ring-ring/60"
							>
								browse
							</button>
						)}
					</p>
					{hint && <p className="text-xs text-quiet">{hint}</p>}
				</div>
			)}
			{rejected && (
				<p role="alert" className="mt-1.5 text-xs text-danger">
					{rejected}
				</p>
			)}
		</div>
	);
}
