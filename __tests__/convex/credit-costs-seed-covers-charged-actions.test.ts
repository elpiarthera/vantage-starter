/// <reference types="vite/client" />
/**
 * Every action the code charges for has an active price after the seed runs.
 *
 * The charged action types are DERIVED from the source of `app/` and `convex/`:
 * each call site that passes `api.credits.deductCredits`, `deductCreditsPublic`
 * or `hasEnoughCredits` (and the internal twins) to a runner carries an
 * `actionType`, either a literal or a constant of the same file. Nothing here
 * is a typed list of names. A fresh installation runs the real seed, and a
 * charged action without an active row means every request for it is refused.
 *
 * The finder fails loudly rather than returning nothing: no charged action
 * found, or one whose name it cannot resolve, is an error that names the file.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { internal } from "../../convex/_generated/api";
import schema from "../../convex/schema";

const modules = import.meta.glob([
	"../../convex/**/*.ts",
	"../../convex/**/*.js",
	"!../../convex/**/*.d.ts",
]);

const ROOT = path.resolve(__dirname, "../..");
const SCANNED_DIRS = ["app", "convex"];
const SKIPPED_DIRS = new Set(["node_modules", "_generated", ".next"]);
const SOURCE_FILE = /\.(ts|tsx)$/;
const TEST_FILE = /\.(test|spec)\.(ts|tsx)$/;
const CHARGE_REFERENCE =
	/\.credits\.(deductCredits|deductCreditsPublic|hasEnoughCredits)\b/g;

type ChargedAction = { file: string; reference: string; actionType: string };

/** Remove comments while leaving string contents alone. */
function stripComments(source: string): string {
	let out = "";
	let i = 0;
	while (i < source.length) {
		const ch = source[i];
		const next = source[i + 1];
		if (ch === "/" && next === "/") {
			while (i < source.length && source[i] !== "\n") i++;
		} else if (ch === "/" && next === "*") {
			const end = source.indexOf("*/", i + 2);
			i = end === -1 ? source.length : end + 2;
		} else if (ch === '"' || ch === "'" || ch === "`") {
			const quote = ch;
			out += ch;
			i++;
			while (i < source.length && source[i] !== quote) {
				if (source[i] === "\\") {
					out += source[i];
					i++;
				}
				out += source[i] ?? "";
				i++;
			}
			out += quote;
			i++;
		} else {
			out += ch;
			i++;
		}
	}
	return out;
}

/** The text of the call that encloses `index`, from its `(` to its `)`. */
function enclosingCall(source: string, index: number): string | null {
	let depth = 0;
	let start = -1;
	for (let i = index - 1; i >= 0; i--) {
		if (source[i] === ")") depth++;
		else if (source[i] === "(") {
			if (depth === 0) {
				start = i;
				break;
			}
			depth--;
		}
	}
	if (start === -1) return null;
	depth = 0;
	for (let i = start; i < source.length; i++) {
		if (source[i] === "(") depth++;
		else if (source[i] === ")") {
			depth--;
			if (depth === 0) return source.slice(start, i + 1);
		}
	}
	return null;
}

/** Every action type a source text charges for, or an error naming what it could not read. */
function chargedActionsIn(file: string, raw: string): ChargedAction[] {
	const source = stripComments(raw);
	const found: ChargedAction[] = [];
	for (const match of source.matchAll(CHARGE_REFERENCE)) {
		const reference = match[1];
		const call = enclosingCall(source, match.index ?? 0);
		const expression = call
			?.match(/\bactionType\s*:\s*([^,}\n]+)/)?.[1]
			?.trim();
		if (!expression) {
			throw new Error(
				`${file}: ${reference} is referenced but no actionType could be read from its call`,
			);
		}
		const literal = expression.match(/^(["'`])([^"'`$\\]+)\1$/);
		if (literal) {
			found.push({ file, reference, actionType: literal[2] });
			continue;
		}
		if (/^[A-Za-z_$][\w$]*$/.test(expression)) {
			const declaration = new RegExp(
				`\\bconst\\s+${expression}\\s*(?::[^=]+)?=\\s*(["'\`])([^"'\`$\\\\]+)\\1`,
			);
			const resolved = source.match(declaration);
			if (resolved) {
				found.push({ file, reference, actionType: resolved[2] });
				continue;
			}
		}
		throw new Error(
			`${file}: ${reference} is charged with actionType \`${expression}\`, which is neither a literal nor a string constant of the file`,
		);
	}
	return found;
}

function sourceFiles(dir: string): string[] {
	const files: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.isDirectory()) {
			if (!SKIPPED_DIRS.has(entry.name)) {
				files.push(...sourceFiles(path.join(dir, entry.name)));
			}
		} else if (SOURCE_FILE.test(entry.name) && !TEST_FILE.test(entry.name)) {
			files.push(path.join(dir, entry.name));
		}
	}
	return files;
}

function chargedActionsInRepository(): ChargedAction[] {
	const found: ChargedAction[] = [];
	for (const dir of SCANNED_DIRS) {
		for (const file of sourceFiles(path.join(ROOT, dir))) {
			found.push(
				...chargedActionsIn(
					path.relative(ROOT, file),
					readFileSync(file, "utf-8"),
				),
			);
		}
	}
	if (found.length === 0) {
		throw new Error(
			"No charged action found in app/ or convex/: the finder is blind, not the code clean",
		);
	}
	return found;
}

describe("charged action finder", () => {
	it("reads literals and constants, ignores comments", () => {
		const found = chargedActionsIn(
			"sample.ts",
			`const COST = "x_const";
			// internal.credits.deductCredits is mentioned here { actionType: nope }
			await run(internal.credits.deductCredits, { actionType: COST });
			await fetchMutation(api.credits.deductCreditsPublic, { actionType: "x_lit" });`,
		);
		expect(found.map((f) => f.actionType)).toEqual(["x_const", "x_lit"]);
	});

	it("fails loudly on a name it cannot resolve", () => {
		expect(() =>
			chargedActionsIn(
				"sample.ts",
				"run(api.credits.deductCreditsPublic, { actionType: args.kind });",
			),
		).toThrow(/sample\.ts.*args\.kind/);
	});
});

describe("credit price seed", () => {
	it("gives every charged action an active price", async () => {
		const charged = chargedActionsInRepository();
		const t = convexTest(schema, modules);
		await t.mutation(internal.seed.seedCreditCosts.seedCreditCosts, {});
		const rows = await t.run(async (ctx) =>
			ctx.db.query("creditCosts").take(500),
		);
		const active = new Map(
			rows.filter((r) => r.isActive).map((r) => [r.actionType, r.credits]),
		);

		const unpriced = charged.filter((c) => !active.has(c.actionType));
		expect(
			unpriced.map((c) => `${c.actionType} (${c.reference} in ${c.file})`),
		).toEqual([]);
		for (const c of charged) {
			expect(active.get(c.actionType), c.actionType).toBeGreaterThan(0);
		}
	});
});
