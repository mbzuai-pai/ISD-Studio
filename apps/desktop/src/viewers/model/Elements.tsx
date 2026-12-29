/** The colours of the elements, each with its name. */
export const Elements = ({
	tints,
}: {
	/** "N" and the token of its colour. */
	tints: readonly (readonly [string, string])[];
}) =>
	tints.map(([element, token]) => (
		<span key={element} className="flex items-center gap-1.5">
			<span
				aria-hidden
				className="size-2.5 rounded-full forced-color-adjust-none"
				style={{ background: `var(${token})` }}
			/>
			{element}
		</span>
	));
