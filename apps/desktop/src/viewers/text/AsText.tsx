import { BookOpenText, Code } from "lucide-react";
import type { Ref } from "react";
import { Tool } from "../structure/Tool";

/** Between a document and the text that it is written as: it is in the same place in both, and shows what it leads to. */
export const AsText = ({
	ref,
	isOn,
	onPress,
}: {
	ref: Ref<HTMLButtonElement>;
	isOn: boolean;
	onPress: (by: "keys" | "pointer") => void;
}) => (
	<Tool
		ref={ref}
		label={isOn ? "Show as a page" : "Show as text"}
		onClick={({ detail }) => onPress(detail ? "pointer" : "keys")}
	>
		{isOn ? <BookOpenText aria-hidden /> : <Code aria-hidden />}
	</Tool>
);
