# Local fonts

Font files loaded through `next/font/local` (`lib/fonts/local-fonts.ts`, `lib/create/fonts.ts`,
`lib/design-system/fonts.ts`, `app/[locale]/layout.tsx`). They are committed so that a build never
needs Google (or any CDN) to answer.

Each file is one variable `wght` font per family holding the glyphs of the fontsource `latin` and
`cyrillic` subsets (every locale in `messages/` is covered; `ru` needs the Cyrillic part).
Not included: latin-ext, cyrillic-ext, greek, vietnamese, devanagari and symbol blocks. To add a
script, add its name to `SUBSETS` in `build-fonts.py` and run it with `--write`.

Why one merged file: `next/font/local` writes one `@font-face` per file and cannot set a
`unicode-range` on it, so the per-script files of the npm packages cannot sit side by side in a family.
`build-fonts.py` merges them from the upstream TTF and then checks the result against those packages
(`python3 lib/fonts/build-fonts.py --check`).

Family names: every call sets `declarations: [{ prop: "font-family", value: "<Name>" }]` so the CSS
family is the real name ("Space Grotesk", "Geist Mono"), as with next/font/google. Without it next/font/local names the family after the JS variable ("spaceGrotesk") and literal references in CSS or code no longer match.

`app/[locale]/layout.tsx` imports `local-fonts.ts` (it uses `geist` and `geistMono` from it) so the `@font-face` rules of all
families are on every page (as with next/font/google); otherwise they only load on the routes that import them.

Preload: Geist and Geist Mono (the families the first render of every page uses) keep `preload: true`; the other 20 calls set
`preload: false`. The `@font-face` rule is still on every page, so a literal family name in CSS or code still resolves; the browser
fetches the file when text uses the family (with the `display: swap` fallback until it arrives) instead of at page load.
`preload` applies to every file of a call and only changes the emitted file name (no `.p` suffix). Geist and Geist Mono are declared
once, here: a second call over the same file in another module would emit a second, preloaded copy and the browser would fetch both.
To preload a family a page uses at first render, set `preload: true` on its call here (that preloads it on every page), and say why.
`next/font` calls must have literal arguments at module level, so a per-page preload cannot re-declare a family.

Upstream: [google/fonts](https://github.com/google/fonts) at commit `d50d12f162efc7bde4ce60f64b03949c56c9f317`.
Coverage reference and check: `@fontsource-variable/<package>` at the version below (OFL-1.1 /
Apache-2.0 as published; a download source only, not a dependency of this project).

| File | Upstream source | Reference package | Licence | wght | Bytes |
|---|---|---|---|---|---|
| `files/geist.woff2` | `ofl/geist/Geist[wght].ttf` | `@fontsource-variable/geist@6.0.1` | [OFL-1.1](licenses/geist-OFL.txt) | 100 900 | 44340 |
| `files/geist-mono.woff2` | `ofl/geistmono/GeistMono[wght].ttf` | `@fontsource-variable/geist-mono@6.0.1` | [OFL-1.1](licenses/geist-mono-OFL.txt) | 100 900 | 43560 |
| `files/inter.woff2` | `ofl/inter/Inter[opsz,wght].ttf` | `@fontsource-variable/inter@6.0.1` | [OFL-1.1](licenses/inter-OFL.txt) | 100 900 | 85652 |
| `files/noto-sans.woff2` | `ofl/notosans/NotoSans[wdth,wght].ttf` | `@fontsource-variable/noto-sans@6.0.1` | [OFL-1.1](licenses/noto-sans-OFL.txt) | 100 900 | 75972 |
| `files/nunito-sans.woff2` | `ofl/nunitosans/NunitoSans[YTLC,opsz,wdth,wght].ttf` | `@fontsource-variable/nunito-sans@6.0.1` | [OFL-1.1](licenses/nunito-sans-OFL.txt) | 200 1000 | 45164 |
| `files/figtree.woff2` | `ofl/figtree/Figtree[wght].ttf` | `@fontsource-variable/figtree@6.0.0` | [OFL-1.1](licenses/figtree-OFL.txt) | 300 900 | 20736 |
| `files/roboto.woff2` | `ofl/roboto/Roboto[wdth,wght].ttf` | `@fontsource-variable/roboto@6.0.1` | [OFL-1.1](licenses/roboto-OFL.txt) | 100 900 | 82000 |
| `files/raleway.woff2` | `ofl/raleway/Raleway[wght].ttf` | `@fontsource-variable/raleway@6.0.1` | [OFL-1.1](licenses/raleway-OFL.txt) | 100 900 | 84900 |
| `files/dm-sans.woff2` | `ofl/dmsans/DMSans[opsz,wght].ttf` | `@fontsource-variable/dm-sans@6.0.1` | [OFL-1.1](licenses/dm-sans-OFL.txt) | 100 1000 | 41136 |
| `files/public-sans.woff2` | `ofl/publicsans/PublicSans[wght].ttf` | `@fontsource-variable/public-sans@6.0.1` | [OFL-1.1](licenses/public-sans-OFL.txt) | 100 900 | 28260 |
| `files/outfit.woff2` | `ofl/outfit/Outfit[wght].ttf` | `@fontsource-variable/outfit@6.0.0` | [OFL-1.1](licenses/outfit-OFL.txt) | 100 900 | 35092 |
| `files/manrope.woff2` | `ofl/manrope/Manrope[wght].ttf` | `@fontsource-variable/manrope@6.0.0` | [OFL-1.1](licenses/manrope-OFL.txt) | 200 800 | 32176 |
| `files/space-grotesk.woff2` | `ofl/spacegrotesk/SpaceGrotesk[wght].ttf` | `@fontsource-variable/space-grotesk@6.0.1` | [OFL-1.1](licenses/space-grotesk-OFL.txt) | 300 700 | 29228 |
| `files/montserrat.woff2` | `ofl/montserrat/Montserrat[wght].ttf` | `@fontsource-variable/montserrat@6.0.1` | [OFL-1.1](licenses/montserrat-OFL.txt) | 100 900 | 81496 |
| `files/ibm-plex-sans.woff2` | `ofl/ibmplexsans/IBMPlexSans[wdth,wght].ttf` | `@fontsource-variable/ibm-plex-sans@6.0.1` | [OFL-1.1](licenses/ibm-plex-sans-OFL.txt) | 100 700 | 80164 |
| `files/source-sans-3.woff2` | `ofl/sourcesans3/SourceSans3[wght].ttf` | `@fontsource-variable/source-sans-3@6.0.1` | [OFL-1.1](licenses/source-sans-3-OFL.txt) | 200 900 | 70948 |
| `files/instrument-sans.woff2` | `ofl/instrumentsans/InstrumentSans[wdth,wght].ttf` | `@fontsource-variable/instrument-sans@6.0.0` | [OFL-1.1](licenses/instrument-sans-OFL.txt) | 400 700 | 38356 |
| `files/jetbrains-mono.woff2` | `ofl/jetbrainsmono/JetBrainsMono[wght].ttf` | `@fontsource-variable/jetbrains-mono@6.0.1` | [OFL-1.1](licenses/jetbrains-mono-OFL.txt) | 100 800 | 48280 |
| `files/lora.woff2` | `ofl/lora/Lora[wght].ttf` | `@fontsource-variable/lora@6.0.1` | [OFL-1.1](licenses/lora-OFL.txt) | 400 700 | 54308 |
| `files/merriweather.woff2` | `ofl/merriweather/Merriweather[opsz,wdth,wght].ttf` | `@fontsource-variable/merriweather@6.0.1` | [OFL-1.1](licenses/merriweather-OFL.txt) | 300 900 | 354972 |
| `files/roboto-slab.woff2` | `apache/robotoslab/RobotoSlab[wght].ttf` | `@fontsource-variable/roboto-slab@6.0.1` | [Apache-2.0](licenses/roboto-slab-LICENSE.txt) | 100 900 | 65684 |
| `files/playfair-display.woff2` | `ofl/playfairdisplay/PlayfairDisplay[wght].ttf` | `@fontsource-variable/playfair-display@6.0.1` | [OFL-1.1](licenses/playfair-display-OFL.txt) | 400 900 | 79744 |

Total: 22 files, 1522168 bytes.
