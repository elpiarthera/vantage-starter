/// <reference types="vite/client" />
/**
 * A paid Polar order always ends in credits or in a visible failure.
 *
 * Every request goes through the app's real router: a Standard Webhooks signed
 * POST to /polar/events via `t.fetch`, verified by the installed
 * `validateEvent`, handled by the real callbacks in convex/http.ts and the real
 * grant mutations. A failed delivery is the handler throwing; convex-test lets
 * that rejection reach the caller, the Convex runtime turns it into HTTP 500.
 * `deliver()` maps a rejection to status 500 and keeps the message, so each
 * test also checks that it failed for the intended reason.
 *
 * Fault injection (only for "a grant that throws once"): the grant mutation's
 * handler is wrapped so that it runs for real, writes its rows, then throws.
 * convex-test must roll that transaction back; the tests assert it did.
 */

import { createHmac } from "node:crypto";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as credits from "../../convex/credits";
import * as purchases from "../../convex/purchases";
import schema from "../../convex/schema";
// No public subpath export for the polar component's schema; same approach as
// __tests__/convex/global-rate-limit-guard.test.ts (ratelimiter).
import polarSchema from "../../node_modules/@convex-dev/polar/dist/component/schema.js";
import {
	modules,
	seedTier,
	seedUserAndGetConvexId,
} from "./polar-test-helpers";

const WEBHOOK_SECRET = "test-webhook-secret-paid-order-credits";
process.env.POLAR_WEBHOOK_SECRET = WEBHOOK_SECRET;

const polarModules = import.meta.glob(
	"../../node_modules/@convex-dev/polar/dist/component/**/*.js",
);

const CLERK_ID = "user_paid_order_credits";
const PACK_PRODUCT = "d3b0791a-f692-4564-8690-6f85bc9d435b";
const PLAN_PRODUCT = "11111111-2222-4333-8444-555555555555";
const ISO = "2026-01-01T00:00:00Z";

type T = ReturnType<typeof makeT>;

function makeT() {
	const t = convexTest(schema, modules);
	t.registerComponent("polar", polarSchema, polarModules);
	return t;
}

function customer(convexUserId: string | null) {
	return {
		id: "cus_test_123",
		created_at: ISO,
		modified_at: null,
		metadata: convexUserId ? { userId: convexUserId } : {},
		external_id: null,
		email: "buyer@example.com",
		email_verified: true,
		type: "individual",
		name: null,
		billing_name: null,
		billing_address: null,
		tax_id: null,
		organization_id: "org_polar_1",
		deleted_at: null,
		avatar_url: null,
	};
}

function orderBody(
	type: "order.paid" | "order.created",
	o: {
		convexUserId: string | null;
		orderId: string;
		productId: string | null;
		billingReason?: string;
		subscriptionId?: string | null;
	},
): string {
	return JSON.stringify({
		type,
		timestamp: ISO,
		data: {
			id: o.orderId,
			created_at: ISO,
			modified_at: null,
			status: "paid",
			paid: true,
			subtotal_amount: 2500,
			discount_amount: 0,
			net_amount: 2500,
			tax_amount: 0,
			total_amount: 2500,
			applied_balance_amount: 0,
			due_amount: 0,
			refunded_amount: 0,
			refunded_tax_amount: 0,
			currency: "usd",
			billing_reason: o.billingReason ?? "purchase",
			billing_name: null,
			billing_address: null,
			invoice_number: null,
			is_invoice_generated: false,
			receipt_number: null,
			customer_id: "cus_test_123",
			product_id: o.productId,
			discount_id: null,
			subscription_id: o.subscriptionId ?? null,
			checkout_id: null,
			metadata: {},
			platform_fee_amount: 0,
			platform_fee_currency: null,
			customer: customer(o.convexUserId),
			product: null,
			discount: null,
			subscription: null,
			items: [],
			description: "Order",
			refundable_amount: 2500,
			refundable_tax_amount: 0,
		},
	});
}

function subscriptionUpdatedBody(
	convexUserId: string,
	productId: string,
	status = "active",
): string {
	return JSON.stringify({
		type: "subscription.updated",
		timestamp: ISO,
		data: {
			created_at: ISO,
			modified_at: ISO,
			id: "sub_paid_order_credits",
			amount: 2500,
			currency: "usd",
			recurring_interval: "month",
			recurring_interval_count: 1,
			status,
			current_period_start: ISO,
			current_period_end: "2026-02-01T00:00:00Z",
			current_meter_period_start: null,
			current_meter_period_end: null,
			trial_start: null,
			trial_end: null,
			cancel_at_period_end: false,
			canceled_at: null,
			started_at: ISO,
			ends_at: null,
			ended_at: null,
			pause_at_period_end: false,
			paused_at: null,
			resumes_at: null,
			customer_id: "cus_test_123",
			product_id: productId,
			discount_id: null,
			checkout_id: null,
			customer_cancellation_reason: null,
			customer_cancellation_comment: null,
			metadata: {},
			customer: customer(convexUserId),
			product: {
				id: productId,
				created_at: ISO,
				modified_at: null,
				trial_interval: null,
				trial_interval_count: null,
				name: "Plan",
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
		},
	});
}

/** Standard Webhooks signing, as `validateEvent` in @polar-sh/sdk verifies it. */
function signedInit(body: string): RequestInit {
	const id = `msg_${Math.random().toString(36).slice(2)}`;
	const timestamp = String(Math.floor(Date.now() / 1000));
	const signature = createHmac("sha256", Buffer.from(WEBHOOK_SECRET, "utf-8"))
		.update(`${id}.${timestamp}.${body}`)
		.digest("base64");
	return {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"webhook-id": id,
			"webhook-timestamp": timestamp,
			"webhook-signature": `v1,${signature}`,
		},
		body,
	};
}

async function deliver(
	t: T,
	body: string,
): Promise<{ status: number; error?: string }> {
	try {
		const res = await t.fetch("/polar/events", signedInit(body));
		return { status: res.status };
	} catch (error) {
		return {
			status: 500,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

const transactions = (t: T) =>
	t.run(async (ctx) => await ctx.db.query("creditTransactions").collect());
const purchaseRows = (t: T) =>
	t.run(async (ctx) => await ctx.db.query("purchases").collect());
const balance = (t: T) =>
	t.run(async (ctx) => {
		const row = await ctx.db
			.query("userCredits")
			.withIndex("by_clerk_user", (q) => q.eq("clerkUserId", CLERK_ID))
			.first();
		return row?.balance ?? 0;
	});

/** Delete the user row but keep its id: a deleted account, as after PR #134. */
async function deleteUser(t: T) {
	await t.run(async (ctx) => {
		const user = await ctx.db
			.query("users")
			.withIndex("by_clerk_user_id", (q) => q.eq("clerkUserId", CLERK_ID))
			.first();
		if (user) await ctx.db.delete(user._id);
	});
}

/** The messages of every console.error call since `setup()`. */
const errorLogs = () =>
	vi.mocked(console.error).mock.calls.map((c) => c.map(String).join(" "));

type Handler = (ctx: unknown, args: unknown) => Promise<unknown>;
function hasHandler(f: unknown): f is { _handler: Handler } {
	return typeof f === "function" && "_handler" in f;
}

const restorers: Array<() => void> = [];
/** Wrap a registered function: run it (rows written), then throw `times` times. */
function failAfterWrite(fn: unknown, times = 1) {
	if (!hasHandler(fn)) throw new Error("not a registered Convex function");
	const original = fn._handler;
	let left = times;
	fn._handler = async (ctx, args) => {
		const result = await original(ctx, args);
		if (left > 0) {
			left -= 1;
			throw new Error("injected failure after write");
		}
		return result;
	};
	restorers.push(() => {
		fn._handler = original;
	});
}

afterEach(() => {
	while (restorers.length) restorers.pop()?.();
	vi.restoreAllMocks();
});

async function setup(
	tier: Parameters<typeof seedTier>[1] = {
		tierKey: "credits_starter",
		polarProductId: PACK_PRODUCT,
		productType: "one_time",
		initialCredits: 25,
		bonusCredits: 5,
		fulfillmentKind: "digital",
	},
) {
	const t = makeT();
	const convexUserId = await seedUserAndGetConvexId(t, {
		clerkUserId: CLERK_ID,
	});
	await seedTier(t, tier);
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "log").mockImplementation(() => {});
	return { t, convexUserId };
}

const paid = (convexUserId: string | null, orderId: string, p = PACK_PRODUCT) =>
	orderBody("order.paid", { convexUserId, orderId, productId: p });

describe("order.paid", () => {
	it("a grant that throws once: 500, nothing kept, the redelivery grants exactly once", async () => {
		const { t, convexUserId } = await setup();
		failAfterWrite(credits.addPurchaseCredits);
		const body = paid(convexUserId, "ord_grant_once");

		const first = await deliver(t, body);
		expect(first.status).toBe(500);
		expect(first.error).toContain("injected failure after write");
		expect(await transactions(t)).toHaveLength(0);
		expect(await balance(t)).toBe(0);

		const second = await deliver(t, body);
		expect(second.status).toBe(202);
		expect(await transactions(t)).toHaveLength(1);
		expect(await balance(t)).toBe(30);
		expect(await purchaseRows(t)).toHaveLength(1);
	});

	it("the purchases row failing once: 500, the redelivery writes the row without granting twice", async () => {
		const { t, convexUserId } = await setup();
		failAfterWrite(purchases.recordFromWebhookOrder);
		const body = paid(convexUserId, "ord_purchase_once");

		const first = await deliver(t, body);
		expect(first.status).toBe(500);
		expect(first.error).toContain("injected failure after write");
		expect(await balance(t)).toBe(30);
		expect(await purchaseRows(t)).toHaveLength(0);

		const second = await deliver(t, body);
		expect(second.status).toBe(202);
		expect(await balance(t)).toBe(30);
		expect(await transactions(t)).toHaveLength(1);
		expect(await purchaseRows(t)).toHaveLength(1);
	});

	it("the same successful event twice: credits once, one purchases row", async () => {
		const { t, convexUserId } = await setup();
		const body = paid(convexUserId, "ord_twice");

		expect((await deliver(t, body)).status).toBe(202);
		expect((await deliver(t, body)).status).toBe(202);

		expect(await transactions(t)).toHaveLength(1);
		expect(await balance(t)).toBe(30);
		expect(await purchaseRows(t)).toHaveLength(1);
	});

	it("two deliveries at the same moment: credits once, one purchases row", async () => {
		const { t, convexUserId } = await setup();
		const body = paid(convexUserId, "ord_concurrent");

		const [a, b] = await Promise.all([deliver(t, body), deliver(t, body)]);

		expect([a.status, b.status]).toEqual([202, 202]);
		expect(await transactions(t)).toHaveLength(1);
		expect(await balance(t)).toBe(30);
		expect(await purchaseRows(t)).toHaveLength(1);
	});

	it("deleted user: 202, nothing granted, one error log naming the order and the user and asking for a refund", async () => {
		const { t, convexUserId } = await setup();
		await deleteUser(t);

		const res = await deliver(t, paid(convexUserId, "ord_no_user"));

		expect(res).toEqual({ status: 202 });
		expect(await transactions(t)).toHaveLength(0);
		expect(await purchaseRows(t)).toHaveLength(0);
		const logs = errorLogs();
		expect(logs).toHaveLength(1);
		expect(logs[0]).toContain("ord_no_user");
		expect(logs[0]).toContain(convexUserId);
		expect(logs[0]).toContain("refund");
	});

	it("paid product missing from subscriptionTiers: 500, then credited once the tier exists", async () => {
		const { t, convexUserId } = await setup();
		const body = paid(convexUserId, "ord_unknown_product", "unknown-product");

		const first = await deliver(t, body);
		expect(first.status).toBe(500);
		expect(first.error).toContain("not an active row of subscriptionTiers");
		expect(await transactions(t)).toHaveLength(0);

		await seedTier(t, {
			tierKey: "credits_late",
			polarProductId: "unknown-product",
			productType: "one_time",
			initialCredits: 10,
			bonusCredits: 0,
			fulfillmentKind: "digital",
		});
		expect((await deliver(t, body)).status).toBe(202);
		expect(await balance(t)).toBe(10);
		expect(await transactions(t)).toHaveLength(1);
	});

	it("paid product whose tier is disabled: 500, nothing granted", async () => {
		const { t, convexUserId } = await setup();
		await t.run(async (ctx) => {
			const tier = await ctx.db
				.query("subscriptionTiers")
				.withIndex("by_polar_product_id", (q) =>
					q.eq("polarProductId", PACK_PRODUCT),
				)
				.first();
			if (tier) await ctx.db.patch(tier._id, { isActive: false });
		});

		const res = await deliver(t, paid(convexUserId, "ord_disabled"));

		expect(res.status).toBe(500);
		expect(await transactions(t)).toHaveLength(0);
	});

	it("order without a product: 202, nothing granted (grants nothing by nature)", async () => {
		const { t, convexUserId } = await setup();
		const body = orderBody("order.paid", {
			convexUserId,
			orderId: "ord_no_product",
			productId: null,
		});

		expect((await deliver(t, body)).status).toBe(202);
		expect(await transactions(t)).toHaveLength(0);
	});

	it("customer without userId metadata: 202, nothing granted (not one of our users)", async () => {
		const { t } = await setup();

		const res = await deliver(t, paid(null, "ord_no_metadata"));

		expect(res.status).toBe(202);
		expect(await transactions(t)).toHaveLength(0);
	});

	it("one_time tier without fulfillmentKind: 500 after the grant, fixed config + redelivery records the row, credits stay once", async () => {
		const { t, convexUserId } = await setup({
			tierKey: "credits_starter",
			polarProductId: PACK_PRODUCT,
			productType: "one_time",
			initialCredits: 25,
			bonusCredits: 5,
		});
		const body = paid(convexUserId, "ord_no_fulfillment");

		const first = await deliver(t, body);
		expect(first.status).toBe(500);
		expect(first.error).toContain("set fulfillmentKind");
		expect(await balance(t)).toBe(30);
		expect(await purchaseRows(t)).toHaveLength(0);

		await t.run(async (ctx) => {
			const tier = await ctx.db
				.query("subscriptionTiers")
				.withIndex("by_polar_product_id", (q) =>
					q.eq("polarProductId", PACK_PRODUCT),
				)
				.first();
			if (tier) await ctx.db.patch(tier._id, { fulfillmentKind: "digital" });
		});
		expect((await deliver(t, body)).status).toBe(202);
		expect(await purchaseRows(t)).toHaveLength(1);
		expect(await balance(t)).toBe(30);
		expect(await transactions(t)).toHaveLength(1);
	});

	it("subscription product: grants initialCredits, writes no purchases row, 202", async () => {
		const { t, convexUserId } = await setup({
			tierKey: "tier_1",
			polarProductId: PLAN_PRODUCT,
			productType: "subscription",
			initialCredits: 200,
			monthlyCredits: 1000,
		});

		const res = await deliver(t, paid(convexUserId, "ord_plan", PLAN_PRODUCT));

		expect(res.status).toBe(202);
		expect(await balance(t)).toBe(200);
		expect(await purchaseRows(t)).toHaveLength(0);
	});
});

describe("order.created (subscription renewal)", () => {
	const renewal = (
		convexUserId: string | null,
		orderId: string,
		p = PLAN_PRODUCT,
	) =>
		orderBody("order.created", {
			convexUserId,
			orderId,
			productId: p,
			billingReason: "subscription_cycle",
			subscriptionId: "sub_renewal_1",
		});
	const planTier = {
		tierKey: "tier_1",
		polarProductId: PLAN_PRODUCT,
		productType: "subscription" as const,
		initialCredits: 200,
		monthlyCredits: 1000,
	};

	it("a grant that throws once: 500, nothing kept, the redelivery grants exactly once", async () => {
		const { t, convexUserId } = await setup(planTier);
		failAfterWrite(credits.addMonthlyRenewalCreditsFixed);
		const body = renewal(convexUserId, "ord_renew_once");

		const first = await deliver(t, body);
		expect(first.status).toBe(500);
		expect(first.error).toContain("injected failure after write");
		expect(await transactions(t)).toHaveLength(0);
		expect(await balance(t)).toBe(0);

		expect((await deliver(t, body)).status).toBe(202);
		expect(await transactions(t)).toHaveLength(1);
		expect(await balance(t)).toBe(1000);
	});

	it("the same renewal twice: credited once", async () => {
		const { t, convexUserId } = await setup(planTier);
		const body = renewal(convexUserId, "ord_renew_twice");

		expect((await deliver(t, body)).status).toBe(202);
		expect((await deliver(t, body)).status).toBe(202);

		expect(await transactions(t)).toHaveLength(1);
		expect(await balance(t)).toBe(1000);
	});

	it("two renewal deliveries at the same moment: credited once", async () => {
		const { t, convexUserId } = await setup(planTier);
		const body = renewal(convexUserId, "ord_renew_concurrent");

		const [a, b] = await Promise.all([deliver(t, body), deliver(t, body)]);

		expect([a.status, b.status]).toEqual([202, 202]);
		expect(await transactions(t)).toHaveLength(1);
		expect(await balance(t)).toBe(1000);
	});

	it("product missing from subscriptionTiers: 500, nothing granted", async () => {
		const { t, convexUserId } = await setup(planTier);

		const res = await deliver(
			t,
			renewal(convexUserId, "ord_renew_unknown", "unknown-product"),
		);

		expect(res.status).toBe(500);
		expect(res.error).toContain("tier_not_found");
		expect(await transactions(t)).toHaveLength(0);
	});

	it("tier disabled: 500, nothing granted", async () => {
		const { t, convexUserId } = await setup(planTier);
		await t.run(async (ctx) => {
			const tier = await ctx.db
				.query("subscriptionTiers")
				.withIndex("by_polar_product_id", (q) =>
					q.eq("polarProductId", PLAN_PRODUCT),
				)
				.first();
			if (tier) await ctx.db.patch(tier._id, { isActive: false });
		});

		// A disabled tier is hidden by getByPolarProductId; the mutation itself
		// answers tier_disabled or tier_not_found, both are retried.
		const res = await deliver(t, renewal(convexUserId, "ord_renew_disabled"));

		expect(res.status).toBe(500);
		expect(await transactions(t)).toHaveLength(0);
	});

	it("tier with no monthlyCredits: 202, nothing granted (grants nothing by design)", async () => {
		const { t, convexUserId } = await setup({ ...planTier, monthlyCredits: 0 });

		const res = await deliver(t, renewal(convexUserId, "ord_renew_zero"));

		expect(res.status).toBe(202);
		expect(await transactions(t)).toHaveLength(0);
	});

	it("deleted user: 202, nothing granted, one error log naming the order and the user and asking for a refund", async () => {
		const { t, convexUserId } = await setup(planTier);
		await deleteUser(t);

		const res = await deliver(t, renewal(convexUserId, "ord_renew_no_user"));

		expect(res).toEqual({ status: 202 });
		expect(await transactions(t)).toHaveLength(0);
		const logs = errorLogs();
		expect(logs).toHaveLength(1);
		expect(logs[0]).toContain("ord_renew_no_user");
		expect(logs[0]).toContain(convexUserId);
		expect(logs[0]).toContain("refund");
	});

	it("customer without userId metadata: 202, nothing granted", async () => {
		const { t } = await setup(planTier);

		const res = await deliver(t, renewal(null, "ord_renew_no_metadata"));

		expect(res.status).toBe(202);
		expect(await transactions(t)).toHaveLength(0);
	});

	it("an order that is not a renewal: 202, nothing granted here", async () => {
		const { t, convexUserId } = await setup(planTier);
		const body = orderBody("order.created", {
			convexUserId,
			orderId: "ord_created_purchase",
			productId: PLAN_PRODUCT,
			billingReason: "purchase",
		});

		expect((await deliver(t, body)).status).toBe(202);
		expect(await transactions(t)).toHaveLength(0);
	});
});

describe("subscription.updated (tier change)", () => {
	const planTier = {
		tierKey: "tier_2",
		polarProductId: PLAN_PRODUCT,
		productType: "subscription" as const,
		initialCredits: 200,
		monthlyCredits: 1000,
	};

	it("known product: 202 and the tier is applied", async () => {
		const { t, convexUserId } = await setup(planTier);

		const res = await deliver(
			t,
			subscriptionUpdatedBody(convexUserId, PLAN_PRODUCT),
		);

		expect(res.error).toBeUndefined();
		expect(res.status).toBe(202);
		const row = await t.run(async (ctx) =>
			ctx.db
				.query("userCredits")
				.withIndex("by_clerk_user", (q) => q.eq("clerkUserId", CLERK_ID))
				.first(),
		);
		expect(row?.subscriptionTier).toBe("tier_2");
	});

	it("product missing from subscriptionTiers: 500, tier not applied", async () => {
		const { t, convexUserId } = await setup(planTier);

		const res = await deliver(
			t,
			subscriptionUpdatedBody(convexUserId, "unknown-product"),
		);

		expect(res.status).toBe(500);
		expect(res.error).toContain("not an active row of subscriptionTiers");
	});

	it("deleted user, status canceled (as after account deletion): 202, one error log, no credits row created", async () => {
		const { t, convexUserId } = await setup(planTier);
		await deleteUser(t);

		const res = await deliver(
			t,
			subscriptionUpdatedBody(convexUserId, PLAN_PRODUCT, "canceled"),
		);

		expect(res).toEqual({ status: 202 });
		expect(errorLogs()).toHaveLength(1);
		expect(errorLogs()[0]).toContain(convexUserId);
		const rows = await t.run(async (ctx) =>
			ctx.db.query("userCredits").collect(),
		);
		expect(rows).toHaveLength(0);
	});
});
