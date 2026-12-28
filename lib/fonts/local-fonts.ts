import localFont from "next/font/local";

// Self-hosted font instances, shared by lib/design-system/fonts.ts and
// lib/create/fonts.ts. Each family is declared once here; the files live in
// ./files and are described in ./README.md. `next/font` calls must be
// module-level constants with literal arguments, so nothing below is computed.
//
// Weight ranges are the `wght` axis of each file (read from the file, see
// build-fonts.py --check). Families that were requested with an explicit weight
// list keep discrete faces, one @font-face per weight over the same file.
// Serif families keep the Times New Roman fallback metrics, as they had with
// next/font/google.
//
// `declarations` sets the real family name ("Space Grotesk", "Geist Mono", ...),
// the one next/font/google produced. Without it next/font/local names the family
// after the variable below ("spaceGrotesk"), and code that names a family
// literally (app/ClientProviders.tsx, app/globals.css, the waitlist and mission
// pages) would silently fall back to a system font.
//
// Preload: only Geist and Geist Mono, the families the first render of every page
// uses, keep next/font's default `preload: true`. Every other call sets
// `preload: false`: its @font-face rule is still on every page (app/[locale]/layout.tsx
// imports this module), but the browser fetches the file only when text uses the
// family. `preload` applies to every file of a call. It changes the emitted file
// name (the `.p` suffix is dropped), not the family name, the CSS variable or the
// fallback metrics. Geist and Geist Mono are declared here once and used by
// app/[locale]/layout.tsx: a second call over the same file would emit a second
// copy (preloaded, `.p`) beside this one, and the browser would fetch both.

export const geist = localFont({
	src: "./files/geist.woff2",
	weight: "100 900",
	variable: "--font-sans",
	preload: true,
	declarations: [{ prop: "font-family", value: "Geist" }],
});
export const inter = localFont({
	src: "./files/inter.woff2",
	weight: "100 900",
	variable: "--font-inter",
	preload: false,
	declarations: [{ prop: "font-family", value: "Inter" }],
});
export const notoSans = localFont({
	src: "./files/noto-sans.woff2",
	weight: "100 900",
	variable: "--font-noto-sans",
	preload: false,
	declarations: [{ prop: "font-family", value: "Noto Sans" }],
});
export const nunitoSans = localFont({
	src: "./files/nunito-sans.woff2",
	weight: "200 1000",
	variable: "--font-nunito-sans",
	preload: false,
	declarations: [{ prop: "font-family", value: "Nunito Sans" }],
});
export const figtree = localFont({
	src: "./files/figtree.woff2",
	weight: "300 900",
	variable: "--font-figtree",
	preload: false,
	declarations: [{ prop: "font-family", value: "Figtree" }],
});
export const roboto = localFont({
	src: "./files/roboto.woff2",
	weight: "100 900",
	variable: "--font-roboto",
	preload: false,
	declarations: [{ prop: "font-family", value: "Roboto" }],
});
export const raleway = localFont({
	src: "./files/raleway.woff2",
	weight: "100 900",
	variable: "--font-raleway",
	preload: false,
	declarations: [{ prop: "font-family", value: "Raleway" }],
});
export const dmSans = localFont({
	src: "./files/dm-sans.woff2",
	weight: "100 1000",
	variable: "--font-dm-sans",
	preload: false,
	declarations: [{ prop: "font-family", value: "DM Sans" }],
});
export const publicSans = localFont({
	src: "./files/public-sans.woff2",
	weight: "100 900",
	variable: "--font-public-sans",
	preload: false,
	declarations: [{ prop: "font-family", value: "Public Sans" }],
});
export const outfit = localFont({
	src: "./files/outfit.woff2",
	weight: "100 900",
	variable: "--font-outfit",
	preload: false,
	declarations: [{ prop: "font-family", value: "Outfit" }],
});
export const manrope = localFont({
	src: "./files/manrope.woff2",
	weight: "200 800",
	variable: "--font-manrope",
	preload: false,
	declarations: [{ prop: "font-family", value: "Manrope" }],
});
export const spaceGrotesk = localFont({
	src: "./files/space-grotesk.woff2",
	weight: "300 700",
	variable: "--font-space-grotesk",
	preload: false,
	declarations: [{ prop: "font-family", value: "Space Grotesk" }],
});
export const montserrat = localFont({
	src: "./files/montserrat.woff2",
	weight: "100 900",
	variable: "--font-montserrat",
	preload: false,
	declarations: [{ prop: "font-family", value: "Montserrat" }],
});
export const ibmPlexSans = localFont({
	src: [
		{ path: "./files/ibm-plex-sans.woff2", weight: "400" },
		{ path: "./files/ibm-plex-sans.woff2", weight: "500" },
		{ path: "./files/ibm-plex-sans.woff2", weight: "600" },
		{ path: "./files/ibm-plex-sans.woff2", weight: "700" },
	],
	variable: "--font-ibm-plex-sans",
	preload: false,
	declarations: [{ prop: "font-family", value: "IBM Plex Sans" }],
});
export const sourceSans3 = localFont({
	src: "./files/source-sans-3.woff2",
	weight: "200 900",
	variable: "--font-source-sans-3",
	preload: false,
	declarations: [{ prop: "font-family", value: "Source Sans 3" }],
});
export const instrumentSans = localFont({
	src: "./files/instrument-sans.woff2",
	weight: "400 700",
	variable: "--font-instrument-sans",
	preload: false,
	declarations: [{ prop: "font-family", value: "Instrument Sans" }],
});
export const jetbrainsMono = localFont({
	src: "./files/jetbrains-mono.woff2",
	weight: "100 800",
	variable: "--font-jetbrains-mono",
	preload: false,
	declarations: [{ prop: "font-family", value: "JetBrains Mono" }],
});
export const geistMono = localFont({
	src: "./files/geist-mono.woff2",
	weight: "100 900",
	variable: "--font-mono",
	preload: true,
	declarations: [{ prop: "font-family", value: "Geist Mono" }],
});
export const lora = localFont({
	src: "./files/lora.woff2",
	weight: "400 700",
	variable: "--font-lora",
	preload: false,
	declarations: [{ prop: "font-family", value: "Lora" }],
	adjustFontFallback: "Times New Roman",
});
// lib/design-system/fonts.ts asked for 400 + 700, lib/create/fonts.ts for
// 300 + 400 + 700 + 900. One shared instance carries the union of the two.
export const merriweather = localFont({
	src: [
		{ path: "./files/merriweather.woff2", weight: "300" },
		{ path: "./files/merriweather.woff2", weight: "400" },
		{ path: "./files/merriweather.woff2", weight: "700" },
		{ path: "./files/merriweather.woff2", weight: "900" },
	],
	variable: "--font-merriweather",
	preload: false,
	declarations: [{ prop: "font-family", value: "Merriweather" }],
	adjustFontFallback: "Times New Roman",
});
export const robotoSlab = localFont({
	src: "./files/roboto-slab.woff2",
	weight: "100 900",
	variable: "--font-roboto-slab",
	preload: false,
	declarations: [{ prop: "font-family", value: "Roboto Slab" }],
	adjustFontFallback: "Times New Roman",
});
export const playfairDisplay = localFont({
	src: "./files/playfair-display.woff2",
	weight: "400 900",
	variable: "--font-playfair-display",
	preload: false,
	declarations: [{ prop: "font-family", value: "Playfair Display" }],
	adjustFontFallback: "Times New Roman",
});
