// A line can end on each side of a chip or a link, and "(" or a full stop would stand alone then: they stand with it.
/** The signs that stand with the word before them. */
export const WITH_BEFORE = /^[\p{Pe}\p{Pf}.,;:!?…%"'，。、；：！？]+/u;
/** Those that stand with the one after them. */
export const WITH_AFTER = /[\p{Ps}\p{Pi}"']+$/u;
