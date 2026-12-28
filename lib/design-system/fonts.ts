"use client";

// Font instances — declared once in lib/fonts/local-fonts.ts (self-hosted
// next/font/local), shared across the design system
import {
	dmSans,
	figtree,
	geist,
	geistMono,
	ibmPlexSans,
	instrumentSans,
	inter,
	jetbrainsMono,
	lora,
	manrope,
	merriweather,
	montserrat,
	notoSans,
	nunitoSans,
	outfit,
	publicSans,
	raleway,
	roboto,
	sourceSans3,
	spaceGrotesk,
} from "@/lib/fonts/local-fonts";

export type FontOption = {
	name: string;
	value: string;
	type: "sans" | "serif" | "mono";
	font: { style: { fontFamily: string } };
};

export const FONTS: readonly FontOption[] = [
	{ name: "Geist", value: "geist", type: "sans", font: geist },
	{ name: "Inter", value: "inter", type: "sans", font: inter },
	{ name: "Noto Sans", value: "noto-sans", type: "sans", font: notoSans },
	{ name: "Nunito Sans", value: "nunito-sans", type: "sans", font: nunitoSans },
	{ name: "Figtree", value: "figtree", type: "sans", font: figtree },
	{ name: "Roboto", value: "roboto", type: "sans", font: roboto },
	{ name: "Raleway", value: "raleway", type: "sans", font: raleway },
	{ name: "DM Sans", value: "dm-sans", type: "sans", font: dmSans },
	{ name: "Public Sans", value: "public-sans", type: "sans", font: publicSans },
	{ name: "Outfit", value: "outfit", type: "sans", font: outfit },
	{ name: "Manrope", value: "manrope", type: "sans", font: manrope },
	{
		name: "Space Grotesk",
		value: "space-grotesk",
		type: "sans",
		font: spaceGrotesk,
	},
	{ name: "Montserrat", value: "montserrat", type: "sans", font: montserrat },
	{
		name: "IBM Plex Sans",
		value: "ibm-plex-sans",
		type: "sans",
		font: ibmPlexSans,
	},
	{
		name: "Source Sans 3",
		value: "source-sans-3",
		type: "sans",
		font: sourceSans3,
	},
	{
		name: "Instrument Sans",
		value: "instrument-sans",
		type: "sans",
		font: instrumentSans,
	},
	{ name: "Geist Mono", value: "geist-mono", type: "mono", font: geistMono },
	{
		name: "JetBrains Mono",
		value: "jetbrains-mono",
		type: "mono",
		font: jetbrainsMono,
	},
	{ name: "Lora", value: "lora", type: "serif", font: lora },
	{
		name: "Merriweather",
		value: "merriweather",
		type: "serif",
		font: merriweather,
	},
];

export const FONT_HEADING_OPTIONS: readonly (
	| FontOption
	| { name: string; value: "inherit"; type: "default"; font: null }
)[] = [
	{ name: "Inherit", value: "inherit", type: "default", font: null },
	...FONTS,
];
