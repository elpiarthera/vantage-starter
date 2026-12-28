import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { agentChat } from "./http/agent";
import { chat as aiChat } from "./http/ai";
import { polar } from "./polar";

const http = httpRouter();

/**
 * Register Polar webhook routes with custom credit allocation handlers
 *
 * Pattern from: /home/laurentperello/polar/example/convex/http.ts
 *
 * The component handles:
 * - Built-in events: subscription.created, subscription.updated, product.created, etc.
 * - Signature verification (automatic)
 * - Idempotency (timestamp-guarded upserts)
 *
 * We add custom handlers for:
 * - order.paid: Add credits from one-time purchases (AFTER payment succeeds)
 * - order.created: Add monthly credits from subscription renewals
 * - subscription.updated: Log subscription changes
 *
 * ANSWER POLICY (read before editing any handler below)
 * The component answers 202 when the handler returns and rethrows when it
 * throws, which Convex turns into HTTP 500, so Polar redelivers (10 attempts,
 * https://docs.polar.sh/integrate/webhooks/delivery). The component's own
 * write runs in its own committed mutation before the handler, and is an
 * upsert guarded by modifiedAt, so a redelivery repeats it harmlessly. So:
 *  - RETRY (throw): anything a later delivery can fix. An unexpected error, a
 *    paid product missing (or disabled) in subscriptionTiers, a one_time tier
 *    without fulfillmentKind. The grant
 *    mutations are idempotent per polarOrderId, so a redelivery never grants
 *    twice. Polar's delivery log then shows the failure and offers a redeliver
 *    button once the owner has repaired the configuration.
 *  - ACCEPT (return + console.error): an event no retry can change. A
 *    customer with no userId metadata (not created by this app), an order
 *    with no product, a tier that grants nothing by design, and a user row
 *    that no longer exists: customer.metadata.userId is our own Convex id, so
 *    the row existed and a missing one is a deleted account, never "not synced
 *    yet". Retrying it would fail ten times per deleted subscriber (the
 *    account deletion cancels the subscription, so subscription.updated
 *    always arrives after the row is gone) and Polar would disable the
 *    endpoint.
 * Polar disables an endpoint after 10 consecutive failed events: keep the
 * retry list to cases a later delivery can fix.
 */
polar.registerRoutes(http, {
	path: "/polar/events", // Default path, must match webhook URL in Polar dashboard
	events: {
		// ============================================
		// CUSTOM HANDLER: One-Time Credit Purchases
		// ============================================
		"order.paid": async (ctx, event) => {
			// Fires when user completes payment — covers both subscription creation
			// orders and one-time credit package purchases.
			// Use order.paid (not order.created) — payment is guaranteed succeeded.
			//
			// NOTE: ctx here is RunMutationCtx (runQuery + runMutation only, no ctx.db).
			// The @convex-dev/polar component stores customers with metadata: { userId: <convex_doc_id> }
			// NOT clerk_user_id. We resolve clerkUserId via internal.users.getByConvexId.

			const convexUserId = event.data.customer?.metadata?.userId as
				| string
				| undefined;
			const orderId = event.data.id;
			const productId = event.data.productId;

			if (!convexUserId) {
				console.error("Missing userId in order.paid customer metadata", {
					orderId,
				});
				return;
			}

			// Resolve Convex user → clerkUserId
			const user = await ctx.runQuery(internal.users.getByConvexId, {
				convexUserId,
			});
			if (!user) {
				// A deleted account: final, a retry cannot bring the row back.
				console.error(
					`order.paid ${orderId}: PAID order for user ${convexUserId} who has no account any more, nothing credited, refund it in Polar`,
				);
				return;
			}

			// @polar-sh/sdk 0.49: Order.productId is nullable (orders without a product).
			// Such an order cannot map to a tier, so it grants nothing.
			if (!productId) {
				console.error("order.paid: order has no productId", { orderId });
				return;
			}

			// Look up tier from subscriptionTiers (single source of truth).
			const tier = await ctx.runQuery(
				internal.subscriptionTiers.getByPolarProductId,
				{ polarProductId: productId },
			);

			if (!tier) {
				// Configuration error on a PAID order: retry, so the grant lands as
				// soon as the owner adds or re-enables the tier, and the failure
				// shows in Polar's delivery log until then.
				throw new Error(
					`order.paid ${orderId}: product ${productId} is not an active row of subscriptionTiers, paid order not credited`,
				);
			}

			// Subscriptions: grant initialCredits. Credit packages: initialCredits + bonusCredits.
			const creditAmount =
				tier.productType === "subscription"
					? tier.initialCredits
					: tier.initialCredits + (tier.bonusCredits ?? 0);

			// No try/catch: an error must reach the component so the webhook
			// answers 500 and Polar redelivers. addPurchaseCredits is idempotent
			// per polarOrderId (checked inside its own transaction).
			const result = await ctx.runMutation(
				internal.credits.addPurchaseCredits,
				{
					clerkUserId: user.clerkUserId,
					polarOrderId: orderId,
					polarProductId: productId,
					creditAmount,
				},
			);

			if (!result.success) {
				throw new Error(
					`order.paid ${orderId}: credit grant refused (${result.reason ?? "unknown"})`,
				);
			}
			if (result.alreadyProcessed) {
				console.log(`Order ${orderId} already processed (idempotency)`);
			} else {
				console.log(
					`Credits added for order ${orderId}: ${creditAmount} credits`,
				);
			}

			// Record a `purchases` row for one-time products (credit packages
			// and any other one_time SKU). It runs AFTER the grant and also
			// throws: on redelivery the grant is a no-op and only the missing row
			// is written (recordFromWebhookOrder is idempotent per order).
			if (tier.productType === "one_time") {
				const recorded = await ctx.runMutation(
					internal.purchases.recordFromWebhookOrder,
					{
						userId: user.clerkUserId,
						productKey: tier.tierKey,
						productType: tier.productType,
						fulfillmentKind: tier.fulfillmentKind,
						polarOrderId: orderId,
					},
				);
				if (!recorded.recorded) {
					// one_time tier without fulfillmentKind: a configuration error.
					throw new Error(
						`order.paid ${orderId}: purchase not recorded, set fulfillmentKind on tier ${tier.tierKey}`,
					);
				}
			}
		},

		// ============================================
		// CUSTOM HANDLER: Subscription Renewals (Monthly Credits)
		// ============================================
		"order.created": async (ctx, event) => {
			// Fires on every new order — filter to subscription renewals only.
			// Initial subscription creation credits are handled by order.paid.
			if (event.data.billingReason !== "subscription_cycle") {
				return;
			}

			// The @convex-dev/polar component stores customers with metadata: { userId: <convex_doc_id> }
			const convexUserId = event.data.customer?.metadata?.userId as
				| string
				| undefined;
			const subscriptionId = event.data.subscriptionId;
			const orderId = event.data.id;
			const productId = event.data.productId;

			if (!convexUserId || !subscriptionId || !productId) {
				console.error(
					"Missing userId, subscriptionId, or productId in order.created",
					{ orderId },
				);
				return;
			}

			// Resolve Convex user → clerkUserId
			const user = await ctx.runQuery(internal.users.getByConvexId, {
				convexUserId,
			});
			if (!user) {
				// A deleted account: final, same reason as order.paid.
				console.error(
					`order.created ${orderId}: PAID renewal for user ${convexUserId} who has no account any more, nothing credited, refund it in Polar`,
				);
				return;
			}

			// No try/catch, same reason as order.paid.
			const result = await ctx.runMutation(
				internal.credits.addMonthlyRenewalCreditsFixed,
				{
					clerkUserId: user.clerkUserId,
					polarSubscriptionId: subscriptionId,
					polarOrderId: orderId,
					polarProductId: productId,
				},
			);

			if (result.success) {
				console.log(`Monthly renewal credits added for order ${orderId}`);
				return;
			}
			if (result.reason === "duplicate") {
				console.log(`Renewal ${orderId} already processed (idempotency)`);
				return;
			}
			if (result.reason === "tier_has_no_monthly_credits") {
				// Grants nothing by design: a retry would change nothing.
				console.error(
					`order.created ${orderId}: tier for ${productId} has no monthlyCredits, nothing to grant`,
				);
				return;
			}
			// tier_not_found, tier_disabled, failed_to_get_user_credits: a paid
			// renewal that was not credited. Retry until the owner repairs it.
			throw new Error(
				`order.created ${orderId}: renewal credit grant refused (${result.reason})`,
			);
		},

		// ============================================
		// OPTIONAL: Additional logging for debugging
		// ============================================
		"subscription.created": async (_ctx, event) => {
			// The component's built-in handler stores the subscription in Convex DB.
			// Initial credits are granted by the order.paid handler.
			console.log("Subscription created:", event.data.id);
		},

		"subscription.updated": async (ctx, event) => {
			console.log(
				"Subscription updated:",
				event.data.id,
				"Status:",
				event.data.status,
			);

			// Resolve Convex user from customer metadata
			// Subscription.customer is non-optional (SubscriptionCustomer type confirmed from @polar-sh/sdk)
			const convexUserId = event.data.customer.metadata?.userId as
				| string
				| undefined;

			if (!convexUserId) {
				console.error(
					"subscription.updated: Missing userId in customer metadata",
					{ subscriptionId: event.data.id, customerId: event.data.customerId },
				);
				return;
			}

			const user = await ctx.runQuery(internal.users.getByConvexId, {
				convexUserId,
			});

			if (!user) {
				// A deleted account (the deletion cancels the subscription first):
				// nothing left to update.
				console.error(
					`subscription.updated ${event.data.id}: user ${convexUserId} has no account any more, nothing to update`,
				);
				return;
			}

			// Handle tier changes (upgrade / downgrade / trial start).
			// "trialing" is included: a user starting a trial for tier_2 fires this event
			// with status:"trialing" and the new productId — we must update the tierKey.
			if (
				["active", "trialing"].includes(event.data.status) &&
				event.data.productId
			) {
				const tier = await ctx.runQuery(
					internal.subscriptionTiers.getByPolarProductId,
					{ polarProductId: event.data.productId },
				);

				if (tier) {
					await ctx.runMutation(internal.subscriptions.updateTierByWebhook, {
						clerkUserId: user.clerkUserId,
						tierKey: tier.tierKey,
						polarSubscriptionId: event.data.id,
					});
					console.log(
						`Subscription tier updated: ${tier.tierKey} for user ${user.clerkUserId}`,
					);
				} else {
					// The paid plan would never reach the user. Retry until the
					// owner adds the tier.
					throw new Error(
						`subscription.updated ${event.data.id}: product ${event.data.productId} is not an active row of subscriptionTiers, tier not applied`,
					);
				}
			}

			if (event.data.customerCancellationReason) {
				console.log(
					"Customer cancellation reason:",
					event.data.customerCancellationReason,
				);
				console.log(
					"Customer cancellation comment:",
					event.data.customerCancellationComment,
				);
			}
		},
	},
});

// ============================================================================
// AI STREAMING ROUTES
// ============================================================================
http.route({
	path: "/ai/chat",
	method: "POST",
	handler: aiChat,
});

http.route({
	path: "/ai/chat",
	method: "OPTIONS",
	handler: aiChat,
});

// ============================================================================
// AGENT ROUTES (AI SDK v6 ToolLoopAgent)
// ============================================================================
http.route({
	path: "/ai/agent",
	method: "POST",
	handler: agentChat,
});

http.route({
	path: "/ai/agent",
	method: "OPTIONS",
	handler: agentChat,
});

export default http;
