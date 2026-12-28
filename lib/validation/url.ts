/**
 * Shared URL normalization for human-typed website/URL fields.
 *
 * Lives in `lib/` (not `convex/lib/`) because it must be importable from
 * BOTH Convex functions (server, relative import) and client React
 * components (`@/lib/validation/url`) without pulling in any Convex or
 * Node-only APIs. It is pure string manipulation + the platform `URL`
 * constructor, which exists in both the Convex runtime and the browser.
 *
 * A human typing a website into a form almost never includes a scheme
 * ("perello.consulting", not "https://perello.consulting"). Rejecting that
 * input as "invalid" blocks real users. This normalizer adds a scheme when
 * one is missing, then delegates to `URL` for the actual validity check —
 * it never turns genuine nonsense ("hello world", "....", "") into a valid
 * URL.
 */

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * A hostname must be "localhost", or hold at least two non-empty labels (so at
 * least one dot) of which one has an alphanumeric character. One trailing dot
 * is the root of a fully-qualified name and is ignored.
 */
function assertDomain(hostname: string): void {
	if (hostname === "localhost") return;

	const labels = hostname.replace(/\.$/, "").split(".");
	const isDomain =
		labels.length >= 2 &&
		labels.every((label) => label.length > 0) &&
		/[a-z0-9]/i.test(hostname);
	if (!isDomain) {
		throw new Error(`Invalid URL: hostname "${hostname}" is not a domain`);
	}
}

/**
 * Normalize a human-typed URL/domain string into a fully-qualified http(s)
 * URL. Throws if the input cannot be turned into one, so callers can keep a
 * single try/catch around it.
 *
 * @param input - raw string as typed by a user (may be empty, whitespace,
 *   scheme-less domain, or already a full URL).
 * @returns the normalized, absolute URL string (e.g. "https://perello.consulting").
 */
export function normalizeUrl(input: string): string {
	const trimmed = input.trim();
	if (trimmed.length === 0) {
		throw new Error("URL is empty");
	}

	// Already has a scheme: only the two a website can be served on.
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			throw new Error(
				`Invalid URL: scheme "${parsed.protocol}" is not http(s)`,
			);
		}
		assertDomain(parsed.hostname);
		return parsed.toString();
	}

	// No scheme: this is the common human-typed shape ("perello.consulting").
	// Prepend https:// and validate. The prefix can turn an input that is not a
	// website into a URL that parses, so the two known cases are refused here.
	const parsed = new URL(`https://${trimmed}`);

	// "bob@acme.com" and "mailto:bob@acme.com" would become acme.com with
	// credentials.
	if (parsed.username !== "" || parsed.password !== "") {
		throw new Error("Invalid URL: an e-mail address is not a website");
	}

	// `URL` reads a bare number as an IPv4 address ("123" -> 0.0.0.123).
	if (IPV4.test(parsed.hostname) && !trimmed.includes(parsed.hostname)) {
		throw new Error(`Invalid URL: "${trimmed}" is not a domain`);
	}

	assertDomain(parsed.hostname);
	return parsed.toString();
}
