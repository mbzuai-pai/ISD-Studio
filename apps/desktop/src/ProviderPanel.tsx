import {
	ChevronDown,
	CircleCheck,
	CircleExclamationPoint,
	LoaderCircle,
	Monitor,
	RotateCw,
	TriangleExclamationPoint,
} from "lucide-react";
import { Badge, Button, Callout, CodeBlock } from "./components";
import { cn } from "./lib/utils";
import { PropertyList } from "./pages/predict/PropertyList";
import { commandWrap } from "./pages/predict/styles";
import type { ProviderStatus } from "./prediction";

type Props = {
	provider: ProviderStatus | null;
	open: boolean;
	checking: boolean;
	running: boolean;
	error: string;
	native: boolean;
	onToggle: (open: boolean) => void;
	onRefresh: () => void;
};

function ProviderState({
	provider,
	checking,
	error,
	native,
}: Pick<Props, "provider" | "checking" | "error" | "native">) {
	if (!native)
		return (
			<Badge role="status">
				<Monitor aria-hidden />
				Desktop app required
			</Badge>
		);
	if (checking)
		return (
			<Badge role="status">
				<LoaderCircle aria-hidden className="animate-spin" />
				Checking…
			</Badge>
		);
	if (error)
		return (
			<Badge role="status" variant="danger">
				<CircleExclamationPoint aria-hidden />
				Unavailable
			</Badge>
		);
	return provider?.ready ? (
		<Badge role="status" variant="success">
			<CircleCheck aria-hidden />
			Ready
		</Badge>
	) : (
		<Badge role="status" variant="warning">
			<TriangleExclamationPoint aria-hidden />
			Setup required
		</Badge>
	);
}

/** The RiboLoop provider as a compact card: its state, and its setup (licences, command, Check again) on demand. */
export function ProviderPanel({
	provider,
	open,
	checking,
	running,
	error,
	native,
	onToggle,
	onRefresh,
}: Props) {
	return (
		<section
			className="grid min-w-0 gap-2 rounded-lg border border-line bg-ink-3/40 p-3"
			data-project="riboloop"
			aria-label="Prediction provider"
			onKeyDown={(event) => {
				if (event.key === "Escape" && open) {
					onToggle(false);
					event.currentTarget.querySelector("button")?.focus();
				}
			}}
		>
			<div className="flex min-w-0 items-start justify-between gap-3">
				<div className="min-w-0">
					<p className="eyebrow">Provider</p>
					<p className="mt-0.5 text-sm font-medium text-chalk">
						RiboLoop Alpha 10M
					</p>
					{provider?.ready && (
						<p
							className="truncate font-mono text-xs text-quiet"
							title={provider.head}
						>
							{provider.head} · depth {provider.depth} · seed {provider.seed}
						</p>
					)}
				</div>
				<ProviderState
					provider={provider}
					checking={checking}
					error={error}
					native={native}
				/>
			</div>
			<Button
				size="sm"
				variant="ghost"
				aria-expanded={open}
				aria-controls="provider-setup"
				className="-mx-1.5 justify-self-start px-1.5"
				onClick={() => onToggle(!open)}
			>
				{open ? "Hide setup" : "Provider setup"}
				<ChevronDown
					aria-hidden
					className={cn(
						"transition-transform duration-150",
						open && "rotate-180",
					)}
				/>
			</Button>
			{open && (
				<div
					id="provider-setup"
					className="grid gap-3 border-line border-t pt-3"
				>
					{!native ? (
						<p className="text-sm text-quiet">
							Open the desktop app to set up this optional provider.
						</p>
					) : (
						<>
							<p className="text-xs text-quiet">
								Setup uses uv and an internet connection. After setup,
								predictions run offline.
							</p>
							<PropertyList
								className="text-xs"
								items={[
									{
										label: "Code license",
										value: "PolyForm Noncommercial 1.0.0",
									},
									{ label: "Weights", value: "CC BY-NC 4.0" },
									...(provider
										? [
												{
													label: "Model source",
													value: provider.model,
													mono: true,
												},
											]
										: []),
								]}
							/>
							{provider?.setup_command && (
								<figure aria-label="Setup command" className="m-0">
									<CodeBlock
										label="Run in your terminal"
										code={provider.setup_command}
										copyLabel="Copy setup command"
										className={commandWrap}
									/>
								</figure>
							)}
							{error && (
								<Callout tone="danger" title="Could not reach the provider">
									{error}
								</Callout>
							)}
							<Button
								size="sm"
								className="justify-self-start"
								loading={checking}
								disabled={running}
								onClick={onRefresh}
							>
								{!checking && <RotateCw />}
								{checking ? "Checking…" : "Check again"}
							</Button>
						</>
					)}
				</div>
			)}
		</section>
	);
}
