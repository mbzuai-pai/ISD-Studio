# Brand assets

Everything here comes from the ISD design language, `mbzuai-pai/ISD-Design` at commit
`ecffe8dedfac5844ee5a1d35f1da377a7a5af488` (3 December 2026). The app bundles them so that it works offline: nothing is
loaded from the network.

| File                                                   | Source in ISD-Design        | Change                                                                  | Licence                                                                              |
| ------------------------------------------------------ | --------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `fonts/inter-latin-400-normal.woff2`, `-500-`, `-600-` | `fonts/`                    | none                                                                    | SIL Open Font License 1.1, `fonts/OFL.txt` (Inter, © 2016 The Inter Project Authors) |
| `fonts/OFL.txt`                                        | `rsms/inter`, `LICENSE.txt` | none                                                                    | —                                                                                    |
| `marks/favicon.svg`                                    | `marks/favicon.svg`         | none                                                                    | ISD-Design (see below)                                                               |
| `RingsMark.tsx`                                        | `marks/build.py`, `rings()` | ported to TypeScript, 36 arc segments per ring instead of 72            | ISD-Design (see below)                                                               |
| `art/draft.webp` (390 × 410, 15 KB)                    | `web/art/draft-1536.webp`   | cropped to the drawing (x 700–1480, y 30–850), resized, WebP quality 82 | ISD-Design (see below)                                                               |

The token values in `src/styles/tokens.css` come from `tokens/isd.css` and `tokens/riboloop.css` at the same commit.

## Licensing question for the maintainer

ISD-Design is a private repository with no licence file. Before this ships in a release of ISD Studio (Apache-2.0,
public), a maintainer needs to confirm that the ISD marks (rings, favicon) and the "Draft" picture may be distributed
under the app's licence, or name the licence they are under. The picture was made with an image model
(`openai/gpt-image-2.6-sunburst`, per `art/draft.json` in ISD-Design); its terms of use should be checked as part of
that decision. Inter is OFL-1.1 and needs only its licence text, which is included.

## Updating

Copy new files from ISD-Design, update the commit above, and keep pictures small (the first-run picture is under
120 KB). Never link to fonts or pictures on the network: the Tauri CSP allows only `'self'`.
