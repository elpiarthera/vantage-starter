import { describe, expect, it } from "vitest";
import { normalizeUrl } from "../../lib/validation/url";

describe("normalizeUrl — accepted", () => {
	it.each([
		["perello.consulting", "https://perello.consulting/"],
		["  perello.consulting  ", "https://perello.consulting/"],
		["www.acme.co.uk/about?x=1", "https://www.acme.co.uk/about?x=1"],
		["https://perello.consulting", "https://perello.consulting/"],
		["http://perello.consulting", "http://perello.consulting/"],
		["HTTPS://Perello.Consulting", "https://perello.consulting/"],
		["perello.consulting.", "https://perello.consulting./"],
		["localhost:3000", "https://localhost:3000/"],
		["http://localhost:3000", "http://localhost:3000/"],
		["192.168.1.10", "https://192.168.1.10/"],
	])("%s -> %s", (input, expected) => {
		expect(normalizeUrl(input)).toBe(expected);
	});
});

describe("normalizeUrl — refused: the hostname is not a domain", () => {
	it.each([
		"hello",
		"a",
		"a.",
		"..a..",
		"a..b",
		"https://hello",
		"....",
		"-",
		"",
		"   ",
		"hello world",
	])("%j", (input) => {
		expect(() => normalizeUrl(input)).toThrow();
	});
});

describe("normalizeUrl — refused: the scheme is not http or https", () => {
	it.each([
		"javascript://perello.consulting",
		"file://perello.consulting",
		"data://perello.consulting",
		"ftp://perello.consulting",
		"javascript://x",
		"file://y",
	])("%s", (input) => {
		expect(() => normalizeUrl(input)).toThrow();
	});
});

describe("normalizeUrl — refused: https:// would launder it into another URL", () => {
	it.each(["mailto:x@acme.com", "bob@acme.com"])(
		"%s is an address, not a website",
		(input) => {
			expect(() => normalizeUrl(input)).toThrow();
		},
	);

	it.each(["123", "1.2"])("%s is a number, not an IPv4 address", (input) => {
		expect(() => normalizeUrl(input)).toThrow();
	});
});
