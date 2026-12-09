import type { Params } from "@/science";
import type { Property } from "./PropertyList";

// Backbone precision of a released head's prediction. The runtime runs a head at the precision its card declares on
// a GPU and at float32 on CPU, or at the precision the request names, and records in each result which precision it
// used (`precision`), why (`precision_source`), what the card declares (`declared_precision`) and, when the two
// differ, a sentence in `warnings`. Results from runtimes before this carry none of these fields.

/** Result fields shown in their own Provenance rows (and the warning callouts), not among the generic ones. */
export const precisionKeys = [
	"precision",
	"precision_source",
	"declared_precision",
	"warnings",
];

/**
 * The precision a released head's card declares for its input states, as the workflow listing reports it: a
 * precision name, null when the card declares none, or undefined when the listing does not say (older runtimes).
 */
export function declaredPrecision(
	listing: object | null | undefined,
): string | null | undefined {
	if (!listing || !("declared_precision" in listing)) return undefined;
	const declared = listing.declared_precision;
	return typeof declared === "string" ? declared : null;
}

const sources: Record<string, string> = {
	default: "Default for this device",
	requested: "Requested",
	fallback: "Fallback: the device cannot run the default",
};

/** One Provenance row each for the precision used, its source and the card's precision; "Unknown" when absent. */
export function precisionProperties(result: Params): Property[] {
	const reported = (key: string) =>
		Object.hasOwn(result, key) && result[key] !== undefined;
	const name = (key: string) =>
		typeof result[key] === "string" && result[key]
			? String(result[key])
			: "Unknown";
	const source = name("precision_source");
	return [
		{ label: "Backbone precision", value: name("precision") },
		{ label: "Precision source", value: sources[source] ?? source },
		{
			label: "Head card precision",
			value: !reported("declared_precision")
				? "Unknown"
				: result.declared_precision === null
					? "None declared"
					: name("declared_precision"),
		},
	];
}

/** Whether a result reports its backbone precision at all (trained-head results do not). */
export function reportsPrecision(result: Params) {
	return ["precision", "precision_source", "declared_precision"].some((key) =>
		Object.hasOwn(result, key),
	);
}

/** The result's warnings, verbatim, each once. None for a result without the list (older runtimes). */
export function resultWarnings(result: Params | null): string[] {
	const warnings = result?.warnings;
	return Array.isArray(warnings)
		? [
				...new Set(
					warnings.filter(
						(w): w is string => typeof w === "string" && w.trim() !== "",
					),
				),
			]
		: [];
}
