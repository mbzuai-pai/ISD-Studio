import { createContext, useContext } from "react";

/** Ids a Field hands to the control inside it, so label, hint and error are wired without props. */
export type FieldControl = {
	id: string;
	describedBy?: string;
	invalid: boolean;
	required?: boolean;
};

export const FieldContext = createContext<FieldControl | null>(null);

/** The surrounding Field's ids, or null outside a Field. */
export function useFieldControl() {
	return useContext(FieldContext);
}

/** Merge a control's own props with the surrounding Field's ids. Explicit props win. */
export function fieldProps(
	field: FieldControl | null,
	props: {
		id?: string;
		"aria-describedby"?: string;
		"aria-invalid"?: boolean | "true" | "false" | "grammar" | "spelling";
		required?: boolean;
	},
) {
	return {
		id: props.id ?? field?.id,
		"aria-describedby": props["aria-describedby"] ?? field?.describedBy,
		"aria-invalid": props["aria-invalid"] ?? (field?.invalid || undefined),
		required: props.required ?? field?.required,
	};
}
