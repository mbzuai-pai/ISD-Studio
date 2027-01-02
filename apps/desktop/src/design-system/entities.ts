// The names that stand for a sign, "&mu;M" or "&plusmn; 0.2": those of HTML's list that scientists and programs write. A number
// stands for any sign ("&#8722;", "&#x3BC;"). What comes out is text, and is never read as Markdown again.
import { HIDDEN } from "./hidden";

/** Each name, and its sign after it. */
const NAMES = `
amp & lt < gt > quot " apos ' nbsp \u00a0 ensp \u2002 emsp \u2003 thinsp \u2009
Alpha Α Beta Β Gamma Γ Delta Δ Epsilon Ε Zeta Ζ Eta Η Theta Θ Iota Ι Kappa Κ Lambda Λ Mu Μ Nu Ν Xi Ξ Omicron Ο Pi Π Rho Ρ
Sigma Σ Tau Τ Upsilon Υ Phi Φ Chi Χ Psi Ψ Omega Ω
alpha α beta β gamma γ delta δ epsilon ε zeta ζ eta η theta θ iota ι kappa κ lambda λ mu μ nu ν xi ξ omicron ο pi π rho ρ
sigmaf ς sigma σ tau τ upsilon υ phi φ chi χ psi ψ omega ω
epsiv ϵ varepsilon ϵ thetasym ϑ vartheta ϑ phiv ϕ varphi ϕ piv ϖ
deg ° micro µ times × divide ÷ plusmn ± mnplus ∓ minus − middot · sdot ⋅ bull • lowast ∗ ast * prime ′ Prime ″
le ≤ ge ≥ ne ≠ equiv ≡ approx ≈ asymp ≈ sim ∼ simeq ≃ cong ≅ prop ∝ propto ∝ infin ∞ ll ≪ gg ≫
sum ∑ prod ∏ int ∫ part ∂ nabla ∇ radic √ compfn ∘ oplus ⊕ otimes ⊗ perp ⊥ parallel ∥ ang ∠ angle ∠
forall ∀ exist ∃ nexist ∄ empty ∅ emptyset ∅ isin ∈ notin ∉ ni ∋ sub ⊂ sup ⊃ sube ⊆ supe ⊇ nsub ⊄ cap ∩ cup ∪ setminus ∖
and ∧ or ∨ not ¬ there4 ∴ because ∵ lceil ⌈ rceil ⌉ lfloor ⌊ rfloor ⌋ lang ⟨ rang ⟩
aleph ℵ ell ℓ hbar ℏ angst Å ohm Ω
larr ← uarr ↑ rarr → darr ↓ harr ↔ crarr ↵ lArr ⇐ uArr ⇑ rArr ⇒ dArr ⇓ hArr ⇔ mapsto ↦ rlhar ⇌
leftarrow ← rightarrow → leftrightarrow ↔ Leftarrow ⇐ Rightarrow ⇒ Leftrightarrow ⇔
ndash – mdash — horbar ― hyphen ‐ hellip … mldr …
lsquo ‘ rsquo ’ sbquo ‚ ldquo “ rdquo ” bdquo „ laquo « raquo » lsaquo ‹ rsaquo ›
copy © reg ® trade ™ sect § para ¶ dagger † Dagger ‡ permil ‰ pertenk ‱ euro € pound £ yen ¥ cent ¢
sup1 ¹ sup2 ² sup3 ³ frac12 ½ frac13 ⅓ frac23 ⅔ frac14 ¼ frac34 ¾ frac18 ⅛ ordf ª ordm º
brvbar ¦ iexcl ¡ iquest ¿ macr ¯ acute ´ uml ¨ cedil ¸ circ ˆ tilde ˜
num # dollar $ percnt % lpar ( rpar ) lsqb [ rsqb ] lcub { rcub } verbar | vert | bsol \\ lowbar _ Hat ^
loz ◊ squ □ square □ star ☆ starf ★ check ✓ cross ✗ spades ♠ clubs ♣ hearts ♥ diams ♦
Agrave À Aacute Á Acirc Â Atilde Ã Auml Ä Aring Å AElig Æ Ccedil Ç Egrave È Eacute É Ecirc Ê Euml Ë Igrave Ì Iacute Í
Icirc Î Iuml Ï ETH Ð Ntilde Ñ Ograve Ò Oacute Ó Ocirc Ô Otilde Õ Ouml Ö Oslash Ø Ugrave Ù Uacute Ú Ucirc Û Uuml Ü Yacute Ý
THORN Þ szlig ß agrave à aacute á acirc â atilde ã auml ä aring å aelig æ ccedil ç egrave è eacute é ecirc ê euml ë igrave ì
iacute í icirc î iuml ï eth ð ntilde ñ ograve ò oacute ó ocirc ô otilde õ ouml ö oslash ø ugrave ù uacute ú ucirc û uuml ü
yacute ý thorn þ yuml ÿ
`;
const SIGNS = new Map<string, string>();
const words = NAMES.trim().split(/[ \n]+/);
for (let at = 0; at < words.length; at += 2)
	SIGNS.set(words[at], words[at + 1]);

/** "&name;", "&#123;" or "&#x1F;": the first of its parts is what stands between "&" and ";". */
export const ENTITY =
	/&(#\d{1,7}|#[xX][\da-fA-F]{1,6}|[A-Za-z][A-Za-z\d]{1,31});/y;

function numbered(name: string) {
	const hex = name[1] === "x" || name[1] === "X";
	const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
	// The halves of a pair are no signs of their own.
	const isOne =
		code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
	return isOne ? String.fromCodePoint(code) : undefined;
}

/**
 * The sign that a name stands for. None for a name that is not known here, and for a sign that would not be seen or would turn the
 * letters round: what was written stays then, and says what it is.
 */
export function signOf(name: string) {
	const sign = name.startsWith("#") ? numbered(name) : SIGNS.get(name);
	return sign && !HIDDEN.test(sign) ? sign : undefined;
}
