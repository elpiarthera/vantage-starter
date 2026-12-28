/// <reference types="vite/client" />
/**
 * Test 10 (Task 12): deleteAccount — Subscription Cancellation + Data Cleanup
 *
 * Tests internal.users.cleanupUserData — the mutation that atomically removes
 * all Convex data for a given user when their account is deleted.
 *
 * Root issue: the original deleteAccount mutation only deleted the users record.
 * Subscriptions, userCredits, and creditTransactions were left as orphaned rows,
 * and the Polar subscription was never cancelled (billing leak).
 *
 * Tests:
 *   1-4. cleanupUserData: removes the owner's rows, leaves other users' rows,
 *        tolerates a missing subscription and missing credits.
 *   5.   deleteAccount (the real action, through the real @convex-dev/polar
 *        component): the subscription is read, never inferred from a caught
 *        error; a customer who can still be billed keeps their data when the
 *        cancellation fails. Polar and Clerk are faked at the network (fetch).
 */

import { Polar } from "@convex-dev/polar";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, components, internal } from "../../convex/_generated/api";
import polarSchema from "../../node_modules/@convex-dev/polar/dist/component/schema.js";
import {
	makeT,
	TEST_ORG_ID,
	TEST_SUB_ID,
	TEST_TIER_KEY,
	TEST_USER_ID,
} from "./polar-test-helpers";

// No public subpath export for the polar component's internal schema —
// same pattern as __tests__/convex/issueReports.test.ts (ratelimiter).
const polarModules = import.meta.glob(
	"../../node_modules/@convex-dev/polar/dist/component/**/*.js",
);

const OTHER_USER_ID = "user_other_456";
const OTHER_ORG_ID = "org_other_456";

// ── helper: seed a full user with subscription + credits + transactions ────────
async function seedFullUserData(
	t: ReturnType<typeof makeT>,
	clerkUserId = TEST_USER_ID,
	organizationId = TEST_ORG_ID,
) {
	await t.run(async (ctx) => {
		await ctx.db.insert("users", {
			clerkUserId,
			organizationId,
			email: `${clerkUserId}@test.com`,
			createdAt: Date.now(),
			updatedAt: Date.now(),
		});

		await ctx.db.insert("subscriptions", {
			clerkUserId,
			organizationId,
			tierKey: TEST_TIER_KEY,
			polarSubscriptionId: `${TEST_SUB_ID}_${clerkUserId}`,
			polarCustomerId: `cus_${clerkUserId}`,
			polarProductId: "prod_test",
			status: "active",
			currentPeriodStart: Date.now(),
			currentPeriodEnd: Date.now() + 30 * 24 * 60 * 60 * 1000,
			cancelAtPeriodEnd: false,
			plan: {
				name: "Test Tier",
				tier: "starter",
				monthlyCredits: 200,
				features: [],
			},
			createdAt: Date.now(),
			updatedAt: Date.now(),
		});

		await ctx.db.insert("userCredits", {
			clerkUserId,
			organizationId,
			balance: 200,
			totalPurchased: 200,
			totalUsed: 0,
			totalBonusReceived: 0,
			createdAt: Date.now(),
			updatedAt: Date.now(),
		});

		await ctx.db.insert("creditTransactions", {
			clerkUserId,
			type: "purchase",
			amount: 200,
			balanceAfter: 200,
			description: "Initial subscription credits",
			timestamp: Date.now(),
		});
	});
}

// ── 1. cleanupUserData deletes all 4 rows for the target user ─────────────────
describe("cleanupUserData: deletes all owned data", () => {
	it("removes subscriptions, userCredits, creditTransactions, and users row", async () => {
		const t = makeT();
		await seedFullUserData(t);

		await t.mutation(internal.users.cleanupUserData, {
			clerkUserId: TEST_USER_ID,
		});

		await t.run(async (ctx) => {
			const subs = await ctx.db
				.query("subscriptions")
				.withIndex("by_clerk_user_id", (q) => q.eq("clerkUserId", TEST_USER_ID))
				.collect();
			expect(subs).toHaveLength(0);

			const credits = await ctx.db
				.query("userCredits")
				.withIndex("by_clerk_user", (q) => q.eq("clerkUserId", TEST_USER_ID))
				.collect();
			expect(credits).toHaveLength(0);

			const txns = await ctx.db
				.query("creditTransactions")
				.withIndex("by_user", (q) => q.eq("clerkUserId", TEST_USER_ID))
				.collect();
			expect(txns).toHaveLength(0);

			const user = await ctx.db
				.query("users")
				.withIndex("by_clerk_user_id", (q) => q.eq("clerkUserId", TEST_USER_ID))
				.unique();
			expect(user).toBeNull();
		});
	});
});

// ── 2. cleanupUserData does NOT touch other users' data ───────────────────────
describe("cleanupUserData: data isolation", () => {
	it("leaves other users' subscriptions, credits, transactions, and user record intact", async () => {
		const t = makeT();
		await seedFullUserData(t, TEST_USER_ID, TEST_ORG_ID);
		await seedFullUserData(t, OTHER_USER_ID, OTHER_ORG_ID);

		await t.mutation(internal.users.cleanupUserData, {
			clerkUserId: TEST_USER_ID,
		});

		await t.run(async (ctx) => {
			// Other user's data must survive
			const subs = await ctx.db
				.query("subscriptions")
				.withIndex("by_clerk_user_id", (q) =>
					q.eq("clerkUserId", OTHER_USER_ID),
				)
				.collect();
			expect(subs).toHaveLength(1);

			const credits = await ctx.db
				.query("userCredits")
				.withIndex("by_clerk_user", (q) => q.eq("clerkUserId", OTHER_USER_ID))
				.collect();
			expect(credits).toHaveLength(1);

			const txns = await ctx.db
				.query("creditTransactions")
				.withIndex("by_user", (q) => q.eq("clerkUserId", OTHER_USER_ID))
				.collect();
			expect(txns).toHaveLength(1);

			const otherUser = await ctx.db
				.query("users")
				.withIndex("by_clerk_user_id", (q) =>
					q.eq("clerkUserId", OTHER_USER_ID),
				)
				.unique();
			expect(otherUser).not.toBeNull();
		});
	});
});

// ── 3. cleanupUserData: no error when user has no subscription ────────────────
describe("cleanupUserData: handles missing subscription gracefully", () => {
	it("does not throw when there is no subscription row for the user", async () => {
		const t = makeT();

		// Seed user + credits but NO subscription
		await t.run(async (ctx) => {
			await ctx.db.insert("users", {
				clerkUserId: TEST_USER_ID,
				organizationId: TEST_ORG_ID,
				email: `${TEST_USER_ID}@test.com`,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			});

			await ctx.db.insert("userCredits", {
				clerkUserId: TEST_USER_ID,
				organizationId: TEST_ORG_ID,
				balance: 0,
				totalPurchased: 0,
				totalUsed: 0,
				totalBonusReceived: 0,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			});
		});

		// Must complete without throwing
		await expect(
			t.mutation(internal.users.cleanupUserData, {
				clerkUserId: TEST_USER_ID,
			}),
		).resolves.toEqual({ success: true });
	});
});

// ── 4. cleanupUserData: no error when user has no credits or transactions ──────
describe("cleanupUserData: handles missing credits gracefully", () => {
	it("does not throw when there are no userCredits or creditTransactions rows", async () => {
		const t = makeT();

		// Seed user + subscription but NO credits / NO transactions
		await t.run(async (ctx) => {
			await ctx.db.insert("users", {
				clerkUserId: TEST_USER_ID,
				organizationId: TEST_ORG_ID,
				email: `${TEST_USER_ID}@test.com`,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			});

			await ctx.db.insert("subscriptions", {
				clerkUserId: TEST_USER_ID,
				organizationId: TEST_ORG_ID,
				tierKey: TEST_TIER_KEY,
				polarSubscriptionId: TEST_SUB_ID,
				polarCustomerId: "cus_test",
				polarProductId: "prod_test",
				status: "active",
				currentPeriodStart: Date.now(),
				currentPeriodEnd: Date.now() + 30 * 24 * 60 * 60 * 1000,
				cancelAtPeriodEnd: false,
				plan: {
					name: "Test Tier",
					tier: "starter",
					monthlyCredits: 200,
					features: [],
				},
				createdAt: Date.now(),
				updatedAt: Date.now(),
			});
		});

		await expect(
			t.mutation(internal.users.cleanupUserData, {
				clerkUserId: TEST_USER_ID,
			}),
		).resolves.toEqual({ success: true });
	});
});

// ── 5. deleteAccount: the real action, the real polar component ───────────────

/**
 * A Polar `Subscription` body as the API returns it (snake_case), validated
 * against `Subscription$inboundSchema` of @polar-sh/sdk 0.49.0 so the SDK
 * parses it as a success exactly like a live 200.
 */
const POLAR_SUBSCRIPTION_RESPONSE = {
	created_at: "2026-01-01T00:00:00Z",
	modified_at: null,
	id: TEST_SUB_ID,
	amount: 1000,
	currency: "usd",
	recurring_interval: "month",
	recurring_interval_count: 1,
	status: "canceled",
	current_period_start: "2026-01-01T00:00:00Z",
	current_period_end: "2026-02-01T00:00:00Z",
	current_meter_period_start: null,
	current_meter_period_end: null,
	trial_start: null,
	trial_end: null,
	cancel_at_period_end: false,
	canceled_at: "2026-01-10T00:00:00Z",
	started_at: "2026-01-01T00:00:00Z",
	ends_at: null,
	ended_at: "2026-01-10T00:00:00Z",
	pause_at_period_end: false,
	paused_at: null,
	resumes_at: null,
	customer_id: "cus_polar_1",
	product_id: "prod_polar_1",
	discount_id: null,
	checkout_id: null,
	customer_cancellation_reason: null,
	customer_cancellation_comment: null,
	metadata: {},
	customer: {
		id: "cus_polar_1",
		created_at: "2026-01-01T00:00:00Z",
		modified_at: null,
		metadata: {},
		external_id: null,
		email: "customer@test.com",
		email_verified: true,
		type: "individual",
		name: null,
		billing_name: null,
		billing_address: null,
		tax_id: null,
		organization_id: "org_polar_1",
		deleted_at: null,
		avatar_url: "https://example.com/avatar.png",
	},
	product: {
		id: "prod_polar_1",
		created_at: "2026-01-01T00:00:00Z",
		modified_at: null,
		trial_interval: null,
		trial_interval_count: null,
		name: "Test product",
		description: null,
		visibility: "public",
		recurring_interval: "month",
		recurring_interval_count: 1,
		meter_interval: null,
		meter_interval_count: null,
		is_recurring: true,
		is_archived: false,
		organization_id: "org_polar_1",
		metadata: {},
		prices: [],
		benefits: [],
		medias: [],
		attached_custom_fields: [],
	},
	discount: null,
	prices: [],
	meters: [],
	pending_update: null,
};

type NetworkCall = {
	host: "polar" | "clerk";
	method: string;
	path: string;
	body: string;
};

/** Fake Polar + Clerk at the network. Any other request fails the test loudly. */
function installNetwork(polar: "ok" | "down") {
	const calls: NetworkCall[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const req = input instanceof Request ? input : new Request(input, init);
			const url = new URL(req.url);
			const body = await req.clone().text();
			if (url.hostname === "api.clerk.com") {
				calls.push({
					host: "clerk",
					method: req.method,
					path: url.pathname,
					body,
				});
				return new Response("{}", { status: 200 });
			}
			if (url.hostname.endsWith("polar.sh")) {
				calls.push({
					host: "polar",
					method: req.method,
					path: url.pathname,
					body,
				});
				if (polar === "down") {
					return new Response("upstream unavailable", { status: 503 });
				}
				return new Response(JSON.stringify(POLAR_SUBSCRIPTION_RESPONSE), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}
			throw new Error(`unexpected network request: ${req.method} ${req.url}`);
		}),
	);
	return calls;
}

function makeDeleteT() {
	const t = makeT();
	t.registerComponent("polar", polarSchema, polarModules);
	return t;
}

type PolarSubscriptionSeed = {
	status: string;
	cancelAtPeriodEnd?: boolean;
	endedAt?: string | null;
	withProduct?: boolean;
	id?: string;
	trialEnd?: string;
};

/** Seed the polar component's own tables for the Convex user. */
async function seedPolarSubscription(
	t: ReturnType<typeof makeDeleteT>,
	seed: PolarSubscriptionSeed,
) {
	const convexUserId = await t.run(async (ctx) => {
		const user = await ctx.db
			.query("users")
			.withIndex("by_clerk_user_id", (q) => q.eq("clerkUserId", TEST_USER_ID))
			.unique();
		if (!user) throw new Error("seed: user row missing");
		return user._id as string;
	});
	await t.run(async (ctx) => {
		await ctx.runMutation(components.polar.lib.insertCustomer, {
			id: "cus_polar_1",
			userId: convexUserId,
		});
		if (seed.withProduct !== false) {
			await ctx.runMutation(components.polar.lib.createProduct, {
				product: {
					id: "prod_polar_1",
					createdAt: "2026-01-01T00:00:00.000Z",
					modifiedAt: null,
					name: "Test product",
					description: null,
					isRecurring: true,
					isArchived: false,
					organizationId: "org_polar_1",
					prices: [],
					medias: [],
				},
			});
		}
		await ctx.runMutation(components.polar.lib.createSubscription, {
			subscription: {
				id: seed.id ?? TEST_SUB_ID,
				customerId: "cus_polar_1",
				createdAt: "2026-01-01T00:00:00.000Z",
				modifiedAt: null,
				amount: 1000,
				currency: "usd",
				recurringInterval: "month",
				status: seed.status,
				currentPeriodStart: "2026-01-01T00:00:00.000Z",
				currentPeriodEnd: "2026-02-01T00:00:00.000Z",
				cancelAtPeriodEnd: seed.cancelAtPeriodEnd ?? false,
				startedAt: "2026-01-01T00:00:00.000Z",
				endedAt: seed.endedAt ?? null,
				trialEnd: seed.trialEnd,
				productId: "prod_polar_1",
				checkoutId: null,
				metadata: {},
			},
		});
	});
}

async function countRows(t: ReturnType<typeof makeDeleteT>) {
	return await t.run(async (ctx) => {
		const users = await ctx.db
			.query("users")
			.withIndex("by_clerk_user_id", (q) => q.eq("clerkUserId", TEST_USER_ID))
			.collect();
		const credits = await ctx.db
			.query("userCredits")
			.withIndex("by_clerk_user", (q) => q.eq("clerkUserId", TEST_USER_ID))
			.collect();
		return { users: users.length, credits: credits.length };
	});
}

/** The rejection of a promise, so the test can read the thrown error. */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error("expected the action to reject, it resolved");
}

/**
 * The `code` carried by a ConvexError. convex-test hands `data` back as its
 * JSON text, the Convex client as the structured value: read both.
 */
function codeOf(error: unknown): unknown {
	if (!(error instanceof ConvexError)) return undefined;
	const data: unknown = error.data;
	const value: unknown = typeof data === "string" ? JSON.parse(data) : data;
	return typeof value === "object" && value !== null && "code" in value
		? value.code
		: undefined;
}

function asOwner(t: ReturnType<typeof makeDeleteT>) {
	return t.withIdentity({
		subject: TEST_USER_ID,
		issuer: "https://clerk.test",
		tokenIdentifier: `https://clerk.test|${TEST_USER_ID}`,
	});
}

describe("deleteAccount (real action, real polar component)", () => {
	let cancelSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		vi.stubEnv("POLAR_ORGANIZATION_TOKEN", "polar_test_token");
		vi.stubEnv("POLAR_SERVER", "sandbox");
		vi.stubEnv("CLERK_SECRET_KEY", "sk_test_clerk");
		cancelSpy = vi.spyOn(Polar.prototype, "cancelSubscription");
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	// D1 — the failure that used to be read as "free user".
	it("D1: active subscription + failing cancellation: rejects, keeps the user row and credits, never calls Clerk", async () => {
		const t = makeDeleteT();
		await seedFullUserData(t);
		await seedPolarSubscription(t, { status: "active" });
		const calls = installNetwork("down");

		const error = await rejectionOf(
			asOwner(t).action(api.users.deleteAccount, {}),
		);
		expect(codeOf(error)).toBe("SUBSCRIPTION_CANCEL_FAILED");

		expect(await countRows(t)).toEqual({ users: 1, credits: 1 });
		expect(calls.filter((c) => c.host === "polar")).toHaveLength(1);
		expect(calls.filter((c) => c.host === "clerk")).toHaveLength(0);
	});

	// D2 — a free user is decided by READING the subscription, not by catching.
	it("D2: no subscription: succeeds, erases the data, and never attempts a cancellation", async () => {
		const t = makeDeleteT();
		await seedFullUserData(t);
		const calls = installNetwork("ok");

		await expect(
			asOwner(t).action(api.users.deleteAccount, {}),
		).resolves.toEqual({ success: true, clerkDeleted: true });

		expect(await countRows(t)).toEqual({ users: 0, credits: 0 });
		expect(cancelSpy).not.toHaveBeenCalled();
		expect(calls.map((c) => c.host)).toEqual(["clerk"]);
	});

	it.each([
		"active",
		"trialing",
	])("cancels a %s subscription first, then erases the data, then deletes the Clerk user", async (status) => {
		const t = makeDeleteT();
		await seedFullUserData(t);
		await seedPolarSubscription(t, { status });
		const calls = installNetwork("ok");

		await expect(
			asOwner(t).action(api.users.deleteAccount, {}),
		).resolves.toEqual({ success: true, clerkDeleted: true });

		expect(calls.map((c) => `${c.host}:${c.method}`)).toEqual([
			"polar:PATCH",
			"clerk:DELETE",
		]);
		expect(calls[0].path).toBe(`/v1/subscriptions/${TEST_SUB_ID}`);
		expect(JSON.parse(calls[0].body)).toEqual({ revoke: true });
		expect(await countRows(t)).toEqual({ users: 0, credits: 0 });
	});

	it("a subscription already set to end at period end does not block deletion and is not cancelled again", async () => {
		const t = makeDeleteT();
		await seedFullUserData(t);
		await seedPolarSubscription(t, {
			status: "active",
			cancelAtPeriodEnd: true,
		});
		const calls = installNetwork("ok");

		await expect(
			asOwner(t).action(api.users.deleteAccount, {}),
		).resolves.toEqual({ success: true, clerkDeleted: true });

		expect(calls.map((c) => c.host)).toEqual(["clerk"]);
		expect(await countRows(t)).toEqual({ users: 0, credits: 0 });
	});

	it("an ended subscription does not block deletion", async () => {
		const t = makeDeleteT();
		await seedFullUserData(t);
		await seedPolarSubscription(t, {
			status: "canceled",
			endedAt: "2026-01-15T00:00:00.000Z",
		});
		const calls = installNetwork("ok");

		await expect(
			asOwner(t).action(api.users.deleteAccount, {}),
		).resolves.toEqual({ success: true, clerkDeleted: true });

		expect(calls.map((c) => c.host)).toEqual(["clerk"]);
		expect(await countRows(t)).toEqual({ users: 0, credits: 0 });
	});

	it.each([
		"past_due",
		"unpaid",
	])("a %s subscription can still be billed and cannot be cancelled by the component: refuses before erasing anything", async (status) => {
		const t = makeDeleteT();
		await seedFullUserData(t);
		await seedPolarSubscription(t, { status });
		const calls = installNetwork("ok");

		const error = await rejectionOf(
			asOwner(t).action(api.users.deleteAccount, {}),
		);
		expect(codeOf(error)).toBe("SUBSCRIPTION_NEEDS_ATTENTION");

		expect(await countRows(t)).toEqual({ users: 1, credits: 1 });
		expect(calls).toHaveLength(0);
	});

	it("a failure while READING the subscription is not read as 'no subscription'", async () => {
		const t = makeDeleteT();
		await seedFullUserData(t);
		// The component throws "Product not found" when the product row is missing.
		await seedPolarSubscription(t, { status: "active", withProduct: false });
		const calls = installNetwork("ok");

		await expect(
			asOwner(t).action(api.users.deleteAccount, {}),
		).rejects.toThrow();

		expect(await countRows(t)).toEqual({ users: 1, credits: 1 });
		expect(calls).toHaveLength(0);
	});

	// Polar turns an expired trial into a paid plan at that moment; its webhook
	// may be late or lost, so the stored row still says "trialing". The
	// component's getCurrentSubscription hides it (null): deletion must not.
	it("a trial past its end date, not ended, may already be billing: refuses and keeps everything", async () => {
		const t = makeDeleteT();
		await seedFullUserData(t);
		await seedPolarSubscription(t, {
			status: "trialing",
			trialEnd: "2026-01-05T00:00:00.000Z",
		});
		const calls = installNetwork("ok");

		const error = await rejectionOf(
			asOwner(t).action(api.users.deleteAccount, {}),
		);

		expect(codeOf(error)).toBe("SUBSCRIPTION_CANCEL_FAILED");
		expect(await countRows(t)).toEqual({ users: 1, credits: 1 });
		expect(calls.filter((c) => c.host === "clerk")).toHaveLength(0);
	});

	// cancelSubscription reaches ONE subscription (the component's
	// getCurrentSubscription is `.unique()` on customerId + endedAt null and
	// throws on two); the other would keep charging after the erasure.
	it("two open subscriptions: refuses before cancelling or erasing anything", async () => {
		const t = makeDeleteT();
		await seedFullUserData(t);
		await seedPolarSubscription(t, { status: "active", id: "sub_a" });
		await seedPolarSubscription(t, {
			status: "active",
			cancelAtPeriodEnd: true,
			id: "sub_b",
		});
		const calls = installNetwork("ok");

		const error = await rejectionOf(
			asOwner(t).action(api.users.deleteAccount, {}),
		);

		expect(codeOf(error)).toBe("SUBSCRIPTION_NEEDS_ATTENTION");
		expect(await countRows(t)).toEqual({ users: 1, credits: 1 });
		expect(calls).toHaveLength(0);
	});
});
