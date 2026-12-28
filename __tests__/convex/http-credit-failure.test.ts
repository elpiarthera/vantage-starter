/// <reference types="vite/client" />
/**
 * D3 — the two AI HTTP routes (POST /ai/chat, POST /ai/agent) answer 402 only
 * for a real lack of credits. Any other failure of the credit step answers 500
 * with no internal detail, and never lets the request through for free.
 *
 * `internal.credits.deductCredits` does not throw for a refusal: it RETURNS
 * `{ success: false, ... }`. Both routes used to ignore that return value and
 * answered 402 "Insufficient credits" (with `String(err)`) only when the
 * mutation THREW — i.e. for every infrastructure failure and never for the
 * real lack of credits, which streamed for free.
 *
 * The real routes run through the real router (`convex/http.ts`) and the real
 * `deductCredits` mutation; nothing is mocked.
 */

import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import schema from "../../convex/schema";
// No public subpath export for the ratelimiter component's internal schema —
// same pattern as __tests__/convex/issueReports.test.ts.
import ratelimiterSchema from "../../node_modules/@convex-dev/ratelimiter/dist/esm/component/schema.js";

const modules = import.meta.glob([
	"../../convex/**/*.ts",
	"../../convex/**/*.js",
	"!../../convex/**/*.d.ts",
]);

const ratelimiterModules = import.meta.glob(
	"../../node_modules/@convex-dev/ratelimiter/dist/esm/component/**/*.js",
);

const USER_ID = "user_http_credit_test";

function makeT() {
	const t = convexTest(schema, modules);
	t.registerComponent("ratelimiter", ratelimiterSchema, ratelimiterModules);
	return t;
}

async function seedChatCost(t: ReturnType<typeof makeT>, isActive: boolean) {
	await t.run(async (ctx) => {
		await ctx.db.insert("creditCosts", {
			actionType: "chat_message",
			displayName: "Chat message",
			credits: 5,
			description: "One chat turn",
			category: "chat",
			isActive,
			updatedAt: Date.now(),
		});
	});
}

async function seedBalance(t: ReturnType<typeof makeT>, balance: number) {
	await t.run(async (ctx) => {
		await ctx.db.insert("userCredits", {
			clerkUserId: USER_ID,
			balance,
			totalPurchased: balance,
			totalUsed: 0,
			totalBonusReceived: 0,
			createdAt: Date.now(),
			updatedAt: Date.now(),
		});
	});
}

function post(t: ReturnType<typeof makeT>, path: string) {
	return t
		.withIdentity({ subject: USER_ID, issuer: "https://clerk.test" })
		.fetch(path, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				messages: [{ role: "user", content: "hello" }],
			}),
		});
}

async function balanceOf(t: ReturnType<typeof makeT>) {
	return await t.run(async (ctx) => {
		const row = await ctx.db
			.query("userCredits")
			.withIndex("by_clerk_user", (q) => q.eq("clerkUserId", USER_ID))
			.first();
		return row?.balance ?? null;
	});
}

describe.each([
	{ name: "POST /ai/chat", path: "/ai/chat" },
	{ name: "POST /ai/agent", path: "/ai/agent" },
])("$name credit failures", ({ path }) => {
	it("D3: a real lack of credits answers 402", async () => {
		const t = makeT();
		await seedChatCost(t, true);
		await seedBalance(t, 1); // cost is 5

		const res = await post(t, path);

		expect(res.status).toBe(402);
		expect(await res.json()).toMatchObject({ error: "Insufficient credits" });
		expect(await balanceOf(t)).toBe(1);
	});

	it("D3: any other credit failure answers 500 without internal detail", async () => {
		const t = makeT();
		// The action type exists but is switched off: deductCredits answers
		// "Unknown or inactive action type: chat_message". Not a lack of credits.
		await seedChatCost(t, false);
		await seedBalance(t, 1000);

		const res = await post(t, path);
		const text = await res.text();

		expect(res.status).toBe(500);
		expect(text).not.toMatch(/Insufficient credits/i);
		expect(text).not.toMatch(/chat_message/);
		expect(text).not.toMatch(/inactive/i);
		expect(await balanceOf(t)).toBe(1000);
	});
});
