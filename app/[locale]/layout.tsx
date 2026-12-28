import { Analytics } from "@vercel/analytics/next";
import localFont from "next/font/local";
import { notFound } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import {
	getMessages,
	getTranslations,
	setRequestLocale,
} from "next-intl/server";
import type React from "react";
import { LitUILoader } from "@/components/LitUILoader";
import { RouteAnnouncer } from "@/components/shared/RouteAnnouncer";
import { SkipLink } from "@/components/shared/SkipLink";
import { ThemeProvider } from "@/components/theme-provider";
import { UserSyncProvider } from "@/components/UserSyncProvider";
import { routing } from "@/i18n/routing";
import { ClientProviders } from "../ClientProviders";

// Side-effect import: puts the @font-face rules of every family on every page,
// as next/font/google did. Code names families literally (Clerk appearance in
// app/ClientProviders.tsx, the waitlist and mission pages, app/globals.css);
// without this the rules only load on the routes that import the font modules.
import "@/lib/fonts/local-fonts";

const BASE_URL =
	process.env.NEXT_PUBLIC_SITE_URL || "https://vantagestarter.ai";

// SoftwareApplication JSON-LD — lives here so it's inside <html><head>, not outside <html>
const softwareApplicationSchema = {
	"@context": "https://schema.org",
	"@type": "SoftwareApplication",
	"@id": `${BASE_URL}/#software`,
	name: "VantageStarter",
	url: BASE_URL,
	applicationCategory: "DeveloperApplication",
	operatingSystem: "Web",
	description:
		"AI SaaS starter kit with Convex backend, Clerk auth, Polar billing, credit system, multi-language support, and RGAA accessibility.",
	offers: {
		"@type": "Offer",
		price: "0",
		priceCurrency: "USD",
	},
};

// Self-hosted (lib/fonts/files, see lib/fonts/README.md): the build never
// fetches a font from Google.
const geist = localFont({
	src: "../../lib/fonts/files/geist.woff2",
	weight: "100 900",
	variable: "--font-sans",
	declarations: [{ prop: "font-family", value: "Geist" }],
	display: "swap",
});

const geistMono = localFont({
	src: "../../lib/fonts/files/geist-mono.woff2",
	weight: "100 900",
	variable: "--font-mono",
	declarations: [{ prop: "font-family", value: "Geist Mono" }],
	display: "swap",
});

type Props = {
	children: React.ReactNode;
	params: Promise<{ locale: string }>;
};

export function generateStaticParams() {
	return routing.locales.map((locale) => ({ locale }));
}

export default async function LocaleLayout({ children, params }: Props) {
	const { locale } = await params;

	// Validate locale
	if (!routing.locales.includes(locale as (typeof routing.locales)[number])) {
		notFound();
	}

	// Enable static rendering
	setRequestLocale(locale);

	// Load messages for the current locale
	const messages = await getMessages();
	const t = await getTranslations({ locale, namespace: "shared" });
	const skipLinkLabel = t("skip_link");

	return (
		<html
			lang={locale}
			className={`${geist.variable} ${geistMono.variable} antialiased`}
			suppressHydrationWarning
		>
			<head>
				<script
					type="application/ld+json"
					// biome-ignore lint/security/noDangerouslySetInnerHtml: server-only static JSON-LD, no user input
					dangerouslySetInnerHTML={{
						__html: JSON.stringify(softwareApplicationSchema),
					}}
				/>
				{/* Prefetch all 7 color presets — eliminates flash on runtime preset switch */}
				<link
					rel="prefetch"
					as="style"
					href="/styles/presets/dark-electric-blue.css"
				/>
				<link rel="prefetch" as="style" href="/styles/presets/amber.css" />
				<link rel="prefetch" as="style" href="/styles/presets/mono.css" />
				<link rel="prefetch" as="style" href="/styles/presets/blue.css" />
				<link rel="prefetch" as="style" href="/styles/presets/rose.css" />
				<link rel="prefetch" as="style" href="/styles/presets/emerald.css" />
				<link rel="prefetch" as="style" href="/styles/presets/arctic.css" />
			</head>
			<body>
				<LitUILoader />
				<SkipLink label={skipLinkLabel} />
				<ThemeProvider
					attribute="class"
					defaultTheme="system"
					enableSystem
					disableTransitionOnChange
				>
					<RouteAnnouncer />
					<NextIntlClientProvider messages={messages}>
						<ClientProviders locale={locale}>
							<UserSyncProvider>{children}</UserSyncProvider>
						</ClientProviders>
					</NextIntlClientProvider>
				</ThemeProvider>
				<Analytics />
			</body>
		</html>
	);
}
