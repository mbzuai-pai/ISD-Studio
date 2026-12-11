import {
	CircleCheck,
	CircleX,
	Info,
	LoaderCircle,
	TriangleExclamationPoint,
} from "lucide-react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import { useTheme } from "@/design-system/theme";

/** The app's toast region. Mount once, in the shell. Call `toast()` from "sonner" anywhere. */
export function Toaster(props: ToasterProps) {
	const theme = useTheme();
	return (
		<Sonner
			theme={theme}
			position="bottom-right"
			gap={8}
			icons={{
				success: <CircleCheck className="size-4" />,
				error: <CircleX className="size-4" />,
				warning: <TriangleExclamationPoint className="size-4" />,
				info: <Info className="size-4 text-quiet" />,
				loading: <LoaderCircle className="size-4 animate-spin text-quiet" />,
			}}
			toastOptions={{ classNames: { title: "text-sm font-medium" } }}
			{...props}
		/>
	);
}

export { toast } from "sonner";
