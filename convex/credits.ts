/**
 * Credit System - Core Functions
 *
 * This file contains all credit-related mutations and queries.
 * @see docs/Understanding/credit-system-specification.md
 *
 * Functions:
 * 1. getUserCredits (Query) - Get user's credit balance, auto-initialize if new
 * 2. deductCredits (Mutation) - Deduct credits for AI usage
 * 3. addCredits (Mutation) - Add credits (purchase, bonus, subscription)
 * 4. hasEnoughCredits (Query) - Quick balance check
 * 5. getCreditCost (Query) - Get cost for a specific action
 * 6. getTransactionHistory (Query) - Get user's transaction history
 * 7. refundCredits (Mutation) - Refund credits on AI failure
 */

import { v } from "convex/values";
import {
	internalMutation,
	internalQuery,
	mutation,
	query,
} from "./_generated/server";
import { requireAdmin } from "./lib/auth";
import {
	CREDIT_FAILURE_CODES,
	creditFailureCodeValidator,
} from "./lib/creditFailure";

// ============================================
// 1. getUserCredits (Query)
// ============================================
/**
 * Get user's credit balance. Auto-initializes if new user.
 *
 * SECURITY: self-only — same idiom as deductCreditsPublic/refundCreditsPublic
 * below (identity.subject must equal args.clerkUserId).
 */
export const getUserCredits = query({
	args: {
		clerkUserId: v.string(),
	},
	handler: async (ctx, args) => {
		const { clerkUserId } = args;

		const identity = await ctx.auth.getUserIdentity();
		if (!identity) {
			throw new Error("Unauthorized: Authentication required");
		}
		if (identity.subject !== clerkUserId) {
			throw new Error("Unauthorized: cannot read another user's credits");
		}

		// Check if user already has credits
		const existingCredits = await ctx.db
			.query("userCredits")
			.withIndex("by_clerk_user", (q) => q.eq("clerkUserId", clerkUserId))
			.first();

		if (existingCredits) {
			return {
				balance: existingCredits.balance,
				totalPurchased: existingCredits.totalPurchased,
				totalUsed: existingCredits.totalUsed,
				totalBonusReceived: existingCredits.totalBonusReceived,
				subscriptionTier: existingCredits.subscriptionTier,
			};
		}

		// New user - return default (will be initialized on first deduction)
		const defaultCreditsConfig = await ctx.db
			.query("systemConfig")
			.withIndex("by_key", (q) => q.eq("key", "initial_credits_default"))
			.first();

		const defaultCredits =
			typeof defaultCreditsConfig?.value === "number"
				? defaultCreditsConfig.value
				: 200;

		return {
			balance: defaultCredits,
			totalPurchased: 0,
			totalUsed: 0,
			totalBonusReceived: defaultCredits,
			subscriptionTier: undefined,
			isNew: true,
		};
	},
});

// ============================================
// 2. deductCredits (Mutation)
// ============================================
/**
 * Deduct credits for AI feature usage.
 * Returns transactionId for potential refund.
 */
export const deductCredits = internalMutation({
	args: {
		clerkUserId: v.string(),
		organizationId: v.optional(v.string()),
		actionType: v.string(),
		projectId: v.optional(v.string()),
		projectName: v.optional(v.string()),
		resourceId: v.optional(v.string()),
	},
	returns: v.union(
		v.object({
			success: v.literal(true),
			transactionId: v.id("creditTransactions"),
			creditsDeducted: v.number(),
			newBalance: v.number(),
		}),
		v.object({
			success: v.literal(false),
			error: v.string(),
			code: creditFailureCodeValidator,
			required: v.optional(v.number()),
			available: v.optional(v.number()),
		}),
	),
	handler: async (ctx, args) => {
		const {
			clerkUserId,
			organizationId,
			actionType,
			projectId,
			projectName,
			resourceId,
		} = args;
		const now = Date.now();

		// 1. Get credit cost for this action
		const creditCost = await ctx.db
			.query("creditCosts")
			.withIndex("by_action_type", (q) => q.eq("actionType", actionType))
			.first();

		if (!creditCost || !creditCost.isActive) {
			return {
				success: false as const,
				error: `Unknown or inactive action type: ${actionType}`,
				code: CREDIT_FAILURE_CODES.UNKNOWN_ACTION_TYPE,
			};
		}

		const cost = creditCost.credits;

		// 2. Get or initialize user credits
		let userCredits = await ctx.db
			.query("userCredits")
			.withIndex("by_clerk_user", (q) => q.eq("clerkUserId", clerkUserId))
			.first();

		if (!userCredits) {
			// Initialize new user
			const defaultCreditsConfig = await ctx.db
				.query("systemConfig")
				.withIndex("by_key", (q) => q.eq("key", "initial_credits_default"))
				.first();

			const initialCredits =
				typeof defaultCreditsConfig?.value === "number"
					? defaultCreditsConfig.value
					: 200;

			const newUserCreditsId = await ctx.db.insert("userCredits", {
				clerkUserId,
				organizationId,
				balance: initialCredits,
				totalPurchased: 0,
				totalUsed: 0,
				totalBonusReceived: initialCredits,
				subscriptionTier: undefined,
				createdAt: now,
				updatedAt: now,
			});

			// Log initial credit grant
			await ctx.db.insert("creditTransactions", {
				clerkUserId,
				organizationId,
				type: "initial",
				amount: initialCredits,
				balanceAfter: initialCredits,
				description: "Initial credits for new user",
				timestamp: now,
			});

			userCredits = await ctx.db.get(newUserCreditsId);
		}

		if (!userCredits) {
			return {
				success: false as const,
				error: "Failed to get user credits",
				code: CREDIT_FAILURE_CODES.CREDITS_UNAVAILABLE,
			};
		}

		// 3. Check if user has enough credits
		if (userCredits.balance < cost) {
			return {
				success: false as const,
				error: "Insufficient credits",
				code: CREDIT_FAILURE_CODES.INSUFFICIENT_CREDITS,
				required: cost,
				available: userCredits.balance,
			};
		}

		// 4. Deduct credits
		const newBalance = userCredits.balance - cost;
		await ctx.db.patch(userCredits._id, {
			balance: newBalance,
			totalUsed: userCredits.totalUsed + cost,
			updatedAt: now,
		});

		// 5. Log transaction
		const transactionId = await ctx.db.insert("creditTransactions", {
			clerkUserId,
			organizationId,
			type: "usage",
			amount: -cost,
			balanceAfter: newBalance,
			projectId,
			projectName,
			actionType,
			resourceId,
			description: `${creditCost.displayName} (${cost} credits)`,
			timestamp: now,
		});

		return {
			success: true as const,
			transactionId,
			creditsDeducted: cost,
			newBalance,
		};
	},
});

// ============================================
// 3. addCredits (internalMutation — server-side only)
// ============================================
/**
 * Add credits (purchase, bonus, subscription renewal).
 * INTERNAL ONLY — must never be exposed as a public mutation.
 * All credit grants must go through server-side webhook handlers
 * (addPurchaseCredits, addMonthlyRenewalCreditsFixed) which are already
 * internalMutation. This is kept as a general-purpose internal helper.
 */
export const addCredits = internalMutation({
	args: {
		clerkUserId: v.string(),
		organizationId: v.optional(v.string()),
		amount: v.number(),
		type: v.union(
			v.literal("purchase"),
			v.literal("subscription_reset"),
			v.literal("bonus"),
		),
		description: v.string(),
		metadata: v.optional(v.any()),
	},
	handler: async (ctx, args) => {
		const { clerkUserId, organizationId, amount, type, description, metadata } =
			args;
		const now = Date.now();

		// Get or create user credits
		let userCredits = await ctx.db
			.query("userCredits")
			.withIndex("by_clerk_user", (q) => q.eq("clerkUserId", clerkUserId))
			.first();

		if (!userCredits) {
			// Initialize new user with 0, then add the credits
			const newUserCreditsId = await ctx.db.insert("userCredits", {
				clerkUserId,
				organizationId,
				balance: 0,
				totalPurchased: 0,
				totalUsed: 0,
				totalBonusReceived: 0,
				subscriptionTier: undefined,
				createdAt: now,
				updatedAt: now,
			});
			userCredits = await ctx.db.get(newUserCreditsId);
		}

		if (!userCredits) {
			return { success: false, error: "Failed to get user credits" };
		}

		// Calculate new balance
		const newBalance = userCredits.balance + amount;

		// Update totals based on type
		const updates: {
			balance: number;
			updatedAt: number;
			totalPurchased?: number;
			totalBonusReceived?: number;
			lastResetAt?: number;
		} = {
			balance: newBalance,
			updatedAt: now,
		};

		if (type === "purchase") {
			updates.totalPurchased = userCredits.totalPurchased + amount;
		} else if (type === "bonus" || type === "subscription_reset") {
			updates.totalBonusReceived = userCredits.totalBonusReceived + amount;
			if (type === "subscription_reset") {
				updates.lastResetAt = now;
			}
		}

		await ctx.db.patch(userCredits._id, updates);

		// Log transaction
		await ctx.db.insert("creditTransactions", {
			clerkUserId,
			organizationId,
			type,
			amount,
			balanceAfter: newBalance,
			description,
			metadata,
			timestamp: now,
		});

		return {
			success: true,
			newBalance,
			creditsAdded: amount,
		};
	},
});

// ============================================
// 4. hasEnoughCredits (Query)
// ============================================
/**
 * Quick check if user has enough credits for an action.
 *
 * SECURITY: self-only — same idiom as deductCreditsPublic/refundCreditsPublic.
 */
export const hasEnoughCredits = query({
	args: {
		clerkUserId: v.string(),
		actionType: v.string(),
	},
	handler: async (ctx, args) => {
		const { clerkUserId, actionType } = args;

		const identity = await ctx.auth.getUserIdentity();
		if (!identity) {
			throw new Error("Unauthorized: Authentication required");
		}
		if (identity.subject !== clerkUserId) {
			throw new Error("Unauthorized: cannot read another user's credits");
		}

		// Get credit cost
		const creditCost = await ctx.db
			.query("creditCosts")
			.withIndex("by_action_type", (q) => q.eq("actionType", actionType))
			.first();

		if (!creditCost || !creditCost.isActive) {
			return { hasEnough: false, error: `Unknown action: ${actionType}` };
		}

		const cost = creditCost.credits;

		// Get user credits
		const userCredits = await ctx.db
			.query("userCredits")
			.withIndex("by_clerk_user", (q) => q.eq("clerkUserId", clerkUserId))
			.first();

		// If no record, check against default
		if (!userCredits) {
			const defaultCreditsConfig = await ctx.db
				.query("systemConfig")
				.withIndex("by_key", (q) => q.eq("key", "initial_credits_default"))
				.first();

			const defaultCredits =
				typeof defaultCreditsConfig?.value === "number"
					? defaultCreditsConfig.value
					: 200;

			return {
				hasEnough: defaultCredits >= cost,
				balance: defaultCredits,
				required: cost,
			};
		}

		return {
			hasEnough: userCredits.balance >= cost,
			balance: userCredits.balance,
			required: cost,
		};
	},
});

// ============================================
// 5. getCreditCost (Query)
// ============================================
/**
 * Get the credit cost for a specific action (for UI display).
 *
 * PUBLIC-BY-DESIGN: intentionally callable without authentication. Safe —
 * `creditCosts` is a platform-wide pricing table (schema-level: no
 * clerkUserId/organizationId column), identical for every caller; nothing
 * user- or tenant-specific is returned. Revisit if per-organization
 * negotiated pricing is ever introduced on this table.
 */
export const getCreditCost = query({
	args: {
		actionType: v.string(),
	},
	handler: async (ctx, args) => {
		const { actionType } = args;

		const creditCost = await ctx.db
			.query("creditCosts")
			.withIndex("by_action_type", (q) => q.eq("actionType", actionType))
			.first();

		if (!creditCost) {
			return null;
		}

		return {
			actionType: creditCost.actionType,
			displayName: creditCost.displayName,
			credits: creditCost.credits,
			description: creditCost.description,
			category: creditCost.category,
			isActive: creditCost.isActive,
		};
	},
});

/**
 * Get credit costs for multiple action types in a single query.
 * Used to build creditCosts maps for model selector UIs.
 */
/**
 * PUBLIC-BY-DESIGN: intentionally callable without authentication. Safe —
 * same reasoning as `getCreditCost` above: `creditCosts` is a global,
 * org-free pricing table. Revisit under the same condition (per-org
 * negotiated pricing).
 */
export const listCreditCostsByTypes = query({
	args: { actionTypes: v.array(v.string()) },
	handler: async (ctx, { actionTypes }) => {
		const allCosts = await ctx.db.query("creditCosts").collect();
		const typesSet = new Set(actionTypes);
		return allCosts
			.filter((c) => c.isActive && typesSet.has(c.actionType))
			.map((c) => ({ actionType: c.actionType, credits: c.credits }));
	},
});

// ============================================
// 6. getTransactionHistory (Query)
// ============================================
/**
 * Get user's credit transaction history.
 *
 * SECURITY: self-only — same idiom as deductCreditsPublic/refundCreditsPublic.
 */
export const getTransactionHistory = query({
	args: {
		clerkUserId: v.string(),
		limit: v.optional(v.number()),
	},
	handler: async (ctx, args) => {
		const { clerkUserId, limit = 50 } = args;

		const identity = await ctx.auth.getUserIdentity();
		if (!identity) {
			throw new Error("Unauthorized: Authentication required");
		}
		if (identity.subject !== clerkUserId) {
			throw new Error(
				"Unauthorized: cannot read another user's transaction history",
			);
		}

		const transactions = await ctx.db
			.query("creditTransactions")
			.withIndex("by_user_and_timestamp", (q) =>
				q.eq("clerkUserId", clerkUserId),
			)
			.order("desc")
			.take(limit);

		return transactions;
	},
});

// ============================================
// 7. refundCredits (Mutation)
// ============================================
/**
 * Refund credits when an AI call fails.
 */
export const refundCredits = internalMutation({
	args: {
		transactionId: v.id("creditTransactions"),
		reason: v.string(),
	},
	handler: async (ctx, args) => {
		const { transactionId, reason } = args;
		const now = Date.now();

		// 1. Get the original transaction
		const originalTransaction = await ctx.db.get(transactionId);

		if (!originalTransaction) {
			return { success: false, error: "Transaction not found" };
		}

		// 2. Check if already refunded (idempotency check)
		const existingRefund = await ctx.db
			.query("creditTransactions")
			.withIndex("by_user_and_timestamp", (q) =>
				q.eq("clerkUserId", originalTransaction.clerkUserId),
			)
			.filter((q) => q.eq(q.field("originalTransactionId"), transactionId))
			.first();

		if (existingRefund) {
			return {
				success: true,
				refundedAmount: existingRefund.amount,
				newBalance: existingRefund.balanceAfter,
				alreadyRefunded: true,
			};
		}

		// 3. Verify it's a usage transaction (negative amount)
		if (
			originalTransaction.type !== "usage" ||
			originalTransaction.amount >= 0
		) {
			return { success: false, error: "Can only refund usage transactions" };
		}

		// 4. Calculate refund amount (make positive)
		const refundAmount = Math.abs(originalTransaction.amount);

		// 5. Get user credits
		const userCredits = await ctx.db
			.query("userCredits")
			.withIndex("by_clerk_user", (q) =>
				q.eq("clerkUserId", originalTransaction.clerkUserId),
			)
			.first();

		if (!userCredits) {
			return { success: false, error: "User credits not found" };
		}

		// 6. Add credits back
		const newBalance = userCredits.balance + refundAmount;
		await ctx.db.patch(userCredits._id, {
			balance: newBalance,
			totalUsed: userCredits.totalUsed - refundAmount,
			updatedAt: now,
		});

		// 7. Log refund transaction
		await ctx.db.insert("creditTransactions", {
			clerkUserId: originalTransaction.clerkUserId,
			organizationId: originalTransaction.organizationId,
			type: "refund",
			amount: refundAmount,
			balanceAfter: newBalance,
			projectId: originalTransaction.projectId,
			projectName: originalTransaction.projectName,
			actionType: originalTransaction.actionType,
			resourceId: originalTransaction.resourceId,
			description: `Refund: ${reason}`,
			originalTransactionId: transactionId,
			metadata: { originalTransactionId: transactionId },
			timestamp: now,
		});

		return {
			success: true,
			refundedAmount: refundAmount,
			newBalance,
		};
	},
});

/**
 * Get a transaction by ID (internal query for actions)
 */
export const getTransaction = internalQuery({
	args: { transactionId: v.id("creditTransactions") },
	handler: async (ctx, args) => {
		return await ctx.db.get(args.transactionId);
	},
});

// ============================================
// 9. addPurchaseCredits (Internal Mutation)
// ============================================
/**
 * Add credits from a one-time Polar purchase.
 * Called by order.paid webhook handler.
 *
 * Idempotency check is INSIDE this mutation (ctx.db is available here).
 * The webhook handler's RunMutationCtx does NOT have ctx.db, so checks
 * cannot be done there — they must live inside internalMutation bodies.
 */
export const addPurchaseCredits = internalMutation({
	args: {
		clerkUserId: v.string(),
		polarOrderId: v.string(),
		polarProductId: v.string(),
		creditAmount: v.number(),
	},
	handler: async (
		ctx,
		{ clerkUserId, polarOrderId, polarProductId, creditAmount },
	) => {
		const now = Date.now();

		// IDEMPOTENCY CHECK: prevent duplicate credits on webhook retry
		const existingTransaction = await ctx.db
			.query("creditTransactions")
			.withIndex("by_polar_order_id", (q) => q.eq("polarOrderId", polarOrderId))
			.first();

		if (existingTransaction) {
			console.log(
				`Order ${polarOrderId} already processed (idempotency), skipping`,
			);
			return { success: true, alreadyProcessed: true };
		}

		// Get or create user credits
		let userCredits = await ctx.db
			.query("userCredits")
			.withIndex("by_clerk_user", (q) => q.eq("clerkUserId", clerkUserId))
			.first();

		if (!userCredits) {
			const newId = await ctx.db.insert("userCredits", {
				clerkUserId,
				balance: 0,
				totalPurchased: 0,
				totalUsed: 0,
				totalBonusReceived: 0,
				subscriptionTier: undefined,
				createdAt: now,
				updatedAt: now,
			});
			userCredits = await ctx.db.get(newId);
		}

		if (!userCredits) {
			return {
				success: false,
				alreadyProcessed: false,
				reason: "failed_to_get_user_credits",
			};
		}

		const newBalance = userCredits.balance + creditAmount;

		await ctx.db.patch(userCredits._id, {
			balance: newBalance,
			totalPurchased: userCredits.totalPurchased + creditAmount,
			updatedAt: now,
		});

		await ctx.db.insert("creditTransactions", {
			clerkUserId,
			type: "purchase",
			amount: creditAmount,
			balanceAfter: newBalance,
			description: `Credit purchase: ${creditAmount} credits`,
			polarOrderId,
			metadata: { polarOrderId, polarProductId },
			timestamp: now,
		});

		return {
			success: true,
			alreadyProcessed: false,
			creditsAdded: creditAmount,
			newBalance,
		};
	},
});

// ============================================
// 10. addMonthlyRenewalCredits (Internal Mutation)
// ============================================
/**
 * Add monthly credits when a subscription renews.
 * Called by order.created webhook when billingReason === "subscription_cycle".
 *
 * Idempotency check is INSIDE this mutation (same pattern as addPurchaseCredits).
 */
export const addMonthlyRenewalCredits = internalMutation({
	args: {
		clerkUserId: v.string(),
		polarSubscriptionId: v.string(),
		polarOrderId: v.string(),
	},
	handler: async (ctx, { clerkUserId, polarSubscriptionId, polarOrderId }) => {
		const now = Date.now();

		// IDEMPOTENCY CHECK: prevent duplicate credits on webhook retry
		const existingTransaction = await ctx.db
			.query("creditTransactions")
			.withIndex("by_polar_order_id", (q) => q.eq("polarOrderId", polarOrderId))
			.first();

		if (existingTransaction) {
			console.log(
				`Renewal order ${polarOrderId} already processed (idempotency), skipping`,
			);
			return { success: false, reason: "duplicate" as const };
		}

		// Look up subscription to get the tier key
		const subscription = await ctx.db
			.query("subscriptions")
			.withIndex("by_polar_subscription_id", (q) =>
				q.eq("polarSubscriptionId", polarSubscriptionId),
			)
			.first();

		if (!subscription) {
			console.error(
				`Subscription ${polarSubscriptionId} not found for renewal ${polarOrderId}`,
			);
			return { success: false, reason: "subscription_not_found" as const };
		}

		// Get tier's monthly credit amount
		const tier = await ctx.db
			.query("subscriptionTiers")
			.withIndex("by_tier_key", (q) => q.eq("tierKey", subscription.tierKey))
			.first();

		if (!tier) {
			console.error(
				`Tier ${subscription.tierKey} not found for renewal ${polarOrderId}`,
			);
			return { success: false, reason: "tier_not_found" as const };
		}

		// Guard: tier must have a positive monthlyCredits value.
		// A credit package tier (one_time) has no monthlyCredits — failing here
		// prevents silently granting 0 credits and avoids creating an empty userCredits row.
		if (!tier.monthlyCredits) {
			console.error(
				`Tier ${subscription.tierKey} has no monthlyCredits defined — skipping renewal ${polarOrderId}`,
			);
			return {
				success: false,
				reason: "tier_has_no_monthly_credits" as const,
			};
		}

		// Get or create user credits
		let userCredits = await ctx.db
			.query("userCredits")
			.withIndex("by_clerk_user", (q) => q.eq("clerkUserId", clerkUserId))
			.first();

		if (!userCredits) {
			const newId = await ctx.db.insert("userCredits", {
				clerkUserId,
				organizationId: subscription.organizationId,
				balance: 0,
				totalPurchased: 0,
				totalUsed: 0,
				totalBonusReceived: 0,
				subscriptionTier: subscription.tierKey,
				createdAt: now,
				updatedAt: now,
			});
			userCredits = await ctx.db.get(newId);
		}

		if (!userCredits) {
			return { success: false, reason: "failed_to_get_user_credits" as const };
		}

		const monthlyCredits = tier.monthlyCredits;
		const newBalance = userCredits.balance + monthlyCredits;

		await ctx.db.patch(userCredits._id, {
			balance: newBalance,
			totalBonusReceived: userCredits.totalBonusReceived + monthlyCredits,
			lastResetAt: now,
			updatedAt: now,
		});

		await ctx.db.insert("creditTransactions", {
			clerkUserId,
			organizationId: subscription.organizationId,
			type: "subscription_reset",
			amount: monthlyCredits,
			balanceAfter: newBalance,
			description: `Monthly renewal: ${tier.displayName} (${monthlyCredits} credits)`,
			polarOrderId,
			metadata: {
				polarSubscriptionId,
				polarOrderId,
				tierKey: subscription.tierKey,
			},
			timestamp: now,
		});

		console.log(
			`Monthly renewal: ${monthlyCredits} credits added for ${clerkUserId}`,
		);
		return { success: true, creditsAdded: monthlyCredits, newBalance };
	},
});

// ============================================
// 10b. addMonthlyRenewalCreditsFixed (Internal Mutation)
// ============================================
/**
 * Add monthly credits when a subscription renews — FIXED VERSION
 * Uses polarProductId from the webhook instead of querying the empty custom subscriptions table.
 */
export const addMonthlyRenewalCreditsFixed = internalMutation({
	args: {
		clerkUserId: v.string(),
		polarSubscriptionId: v.string(),
		polarOrderId: v.string(),
		polarProductId: v.string(),
	},
	handler: async (
		ctx,
		{ clerkUserId, polarSubscriptionId, polarOrderId, polarProductId },
	) => {
		const now = Date.now();

		// Idempotency: don't grant twice for the same order
		const existingTransaction = await ctx.db
			.query("creditTransactions")
			.withIndex("by_polar_order_id", (q) => q.eq("polarOrderId", polarOrderId))
			.first();

		if (existingTransaction) {
			console.log(
				`Renewal order ${polarOrderId} already processed (idempotency), skipping`,
			);
			return { success: false, reason: "duplicate" as const };
		}

		// Look up tier directly by productId — bypasses the empty custom subscriptions table
		const tier = await ctx.db
			.query("subscriptionTiers")
			.withIndex("by_polar_product_id", (q) =>
				q.eq("polarProductId", polarProductId),
			)
			.first();

		if (!tier) {
			console.error(
				`Tier not found for productId ${polarProductId} in renewal ${polarOrderId}`,
			);
			return { success: false, reason: "tier_not_found" as const };
		}

		if (!tier.isActive) {
			console.error(
				`Tier ${tier.tierKey} is disabled (isActive: false) — refusing to grant renewal credits for ${polarOrderId}`,
			);
			return { success: false, reason: "tier_disabled" as const };
		}

		if (!tier.monthlyCredits) {
			console.error(
				`Tier ${tier.tierKey} has no monthlyCredits defined — skipping renewal ${polarOrderId}`,
			);
			return { success: false, reason: "tier_has_no_monthly_credits" as const };
		}

		let userCredits = await ctx.db
			.query("userCredits")
			.withIndex("by_clerk_user", (q) => q.eq("clerkUserId", clerkUserId))
			.first();

		if (!userCredits) {
			const newId = await ctx.db.insert("userCredits", {
				clerkUserId,
				balance: 0,
				totalPurchased: 0,
				totalUsed: 0,
				totalBonusReceived: 0,
				subscriptionTier: tier.tierKey,
				createdAt: now,
				updatedAt: now,
			});
			userCredits = await ctx.db.get(newId);
		}

		if (!userCredits) {
			return { success: false, reason: "failed_to_get_user_credits" as const };
		}

		const monthlyCredits = tier.monthlyCredits;
		const newBalance = userCredits.balance + monthlyCredits;

		await ctx.db.patch(userCredits._id, {
			balance: newBalance,
			totalBonusReceived: userCredits.totalBonusReceived + monthlyCredits,
			lastResetAt: now,
			updatedAt: now,
		});

		await ctx.db.insert("creditTransactions", {
			clerkUserId,
			type: "subscription_reset",
			amount: monthlyCredits,
			balanceAfter: newBalance,
			description: `Monthly renewal: ${tier.displayName} (${monthlyCredits} credits)`,
			polarOrderId,
			metadata: {
				polarSubscriptionId,
				polarOrderId,
				tierKey: tier.tierKey,
			},
			timestamp: now,
		});

		console.log(
			`Monthly renewal: ${monthlyCredits} credits added for ${clerkUserId} (tier: ${tier.tierKey})`,
		);
		return { success: true, creditsAdded: monthlyCredits, newBalance };
	},
});

// ============================================
// 8. initializeForSubscription (Mutation)
// ============================================
/**
 * Initialize credits for new subscription
 * Called when user first subscribes to a tier
 *
 * IMPORTANT: Only grants INITIAL credits (tier-specific)
 * Monthly recurring credits added by order.created webhook (when billing_reason = "subscription_cycle")
 *
 * Pattern from: /home/laurentperello/polar/example/
 */
export const initializeForSubscription = internalMutation({
	args: {
		clerkUserId: v.string(),
		tierKey: v.string(),
	},
	handler: async (ctx, args) => {
		const { clerkUserId, tierKey } = args;
		const now = Date.now();

		// Check if user already has credits (idempotency)
		const existingCredits = await ctx.db
			.query("userCredits")
			.withIndex("by_clerk_user", (q) => q.eq("clerkUserId", clerkUserId))
			.first();

		if (existingCredits) {
			// User already initialized - just update tier
			await ctx.db.patch(existingCredits._id, {
				subscriptionTier: tierKey,
				updatedAt: now,
			});
			return { success: true, alreadyInitialized: true };
		}

		// Look up tier credits from subscriptionTiers table
		const tier = await ctx.db
			.query("subscriptionTiers")
			.withIndex("by_tier_key", (q) => q.eq("tierKey", tierKey))
			.first();

		if (!tier) {
			return { success: false, error: `Unknown tier: ${tierKey}` };
		}

		// Create userCredits with tier's INITIAL credits
		await ctx.db.insert("userCredits", {
			clerkUserId,
			balance: tier.initialCredits,
			totalPurchased: tier.initialCredits,
			totalUsed: 0,
			totalBonusReceived: 0,
			subscriptionTier: tierKey,
			createdAt: now,
			updatedAt: now,
		});

		// Log transaction
		await ctx.db.insert("creditTransactions", {
			clerkUserId,
			type: "initial",
			amount: tier.initialCredits,
			balanceAfter: tier.initialCredits,
			description: `Subscription started: ${tier.displayName} (initial credits)`,
			timestamp: now,
		});

		return { success: true, creditsGranted: tier.initialCredits };
	},
});

// ============================================
// PUBLIC WRAPPERS (for legacy callers)
// The core deductCredits / refundCredits logic lives in internalMutation above.
// These thin public mutations provide an auth gate and re-run the same logic.
// TODO: Migrate all callers to use server-side deduction (inside their own mutation)
//       and remove these wrappers once VideoGenerator, FrameGenerator, useCredits,
//       guided step pages, and API routes are refactored.
// ============================================

export const deductCreditsPublic = mutation({
	args: {
		clerkUserId: v.string(),
		organizationId: v.optional(v.string()),
		actionType: v.string(),
		projectId: v.optional(v.string()),
		projectName: v.optional(v.string()),
		resourceId: v.optional(v.string()),
	},
	handler: async (ctx, args) => {
		const identity = await ctx.auth.getUserIdentity();
		if (!identity) throw new Error("Not authenticated");
		if (identity.subject !== args.clerkUserId) throw new Error("Unauthorized");
		const {
			clerkUserId,
			organizationId,
			actionType,
			projectId,
			projectName,
			resourceId,
		} = args;
		const now = Date.now();
		const creditCost = await ctx.db
			.query("creditCosts")
			.withIndex("by_action_type", (q) => q.eq("actionType", actionType))
			.first();
		if (!creditCost || !creditCost.isActive) {
			return {
				success: false as const,
				error: `Unknown or inactive action type: ${actionType}`,
			};
		}
		const cost = creditCost.credits;
		let userCredits = await ctx.db
			.query("userCredits")
			.withIndex("by_clerk_user", (q) => q.eq("clerkUserId", clerkUserId))
			.first();
		if (!userCredits) {
			const defaultCreditsConfig = await ctx.db
				.query("systemConfig")
				.withIndex("by_key", (q) => q.eq("key", "initial_credits_default"))
				.first();
			const initialCredits =
				typeof defaultCreditsConfig?.value === "number"
					? defaultCreditsConfig.value
					: 200;
			const newId = await ctx.db.insert("userCredits", {
				clerkUserId,
				organizationId,
				balance: initialCredits,
				totalPurchased: 0,
				totalUsed: 0,
				totalBonusReceived: initialCredits,
				subscriptionTier: undefined,
				createdAt: now,
				updatedAt: now,
			});
			await ctx.db.insert("creditTransactions", {
				clerkUserId,
				organizationId,
				type: "initial",
				amount: initialCredits,
				balanceAfter: initialCredits,
				description: "Initial credits for new user",
				timestamp: now,
			});
			userCredits = await ctx.db.get(newId);
		}
		if (!userCredits)
			return { success: false as const, error: "Failed to get user credits" };
		if (userCredits.balance < cost) {
			return {
				success: false as const,
				error: "Insufficient credits",
				required: cost,
				available: userCredits.balance,
			};
		}
		const newBalance = userCredits.balance - cost;
		await ctx.db.patch(userCredits._id, {
			balance: newBalance,
			totalUsed: userCredits.totalUsed + cost,
			updatedAt: now,
		});
		const transactionId = await ctx.db.insert("creditTransactions", {
			clerkUserId,
			organizationId,
			type: "usage",
			amount: -cost,
			balanceAfter: newBalance,
			projectId,
			projectName,
			actionType,
			resourceId,
			description: `${creditCost.displayName} (${cost} credits)`,
			timestamp: now,
		});
		return {
			success: true as const,
			transactionId,
			creditsDeducted: cost,
			newBalance,
		};
	},
});

// ============================================
// 11. recordManualTopUp (Mutation)
// ============================================
/**
 * Record a manual credit top-up initiated from the `amount-input` block on
 * `UsageCreditsTab` (docs/mcpcn-block-mapping.md §4 "amount-input", Batch 2).
 *
 * Preset amounts are never hardcoded here: the allowed set is read from
 * `systemConfig` key "manual_topup_presets" (seeded in convex/seedCredits.ts),
 * the same table this schema already uses for `initial_credits_default` and
 * for `subscriptionTiers` — a value a customer can change without a code
 * deploy. If that config row is missing or malformed, the mutation refuses
 * loudly rather than falling back to a literal tier list.
 *
 * NO PAYMENT OCCURS ON THIS PATH. This is an OPERATOR-issued credit GRANT, not
 * a purchase. Two independent locks guard it: (1) the caller MUST be an
 * admin/owner of the beneficiary's organization (`requireAdmin` with an
 * org scope) — a plain authenticated member/client is
 * refused even when the switch below is on; and (2) it is gated by
 * `systemConfig` key "manual_topup_enabled" (off by default — see
 * convex/seedCredits.ts) and refuses loudly when that row is absent or not
 * `true`, so a fork inherits a closed tap rather than an open one. The
 * beneficiary (`clerkUserId`) may differ from the operator — an operator
 * granting to another user. The transaction it writes is typed "manual_grant"
 * (never "purchase"), records the granting operator on `grantedByClerkUserId`,
 * and increments `totalBonusReceived` (never `totalPurchased`).
 */
export const recordManualTopUp = mutation({
	args: {
		clerkUserId: v.string(),
		amount: v.number(),
	},
	returns: v.object({
		success: v.literal(true),
		transactionId: v.id("creditTransactions"),
		newBalance: v.number(),
	}),
	handler: async (ctx, args) => {
		const { clerkUserId, amount } = args;

		// Operator-only, and scoped to the BENEFICIARY's organization. A credit
		// grant is an ADMIN action: the caller must be an admin/owner AND belong
		// to the same organization as the user being credited. Gating on role
		// alone let an admin of org A credit a member of org B. The beneficiary's
		// `users` row is resolved first (same shape as convex/adminHelpers.ts) so
		// there is a target organizationId to compare the caller's against; no
		// balance data is touched before authorization. When the beneficiary has
		// no `users` row, `targetOrganizationId` is `undefined` and, per the
		// requireAdmin contract, only an org-less admin passes — an org-bound
		// admin is refused. `userCredits` carries no organizationId column, so
		// the `users` row is the org source of truth.
		const beneficiary = await ctx.db
			.query("users")
			.withIndex("by_clerk_user_id", (q) => q.eq("clerkUserId", clerkUserId))
			.unique();
		const operator = await requireAdmin(ctx, {
			targetOrganizationId: beneficiary?.organizationId,
		});

		// Off by default. No payment happens on this path — it is an
		// operator grant, not a purchase — so a fork must inherit a
		// closed tap. The switch is a second lock on top of the operator
		// role check above, not a replacement for it. Refuse loudly rather
		// than silently no-op or fall back to a permissive default.
		const enabledConfig = await ctx.db
			.query("systemConfig")
			.withIndex("by_key", (q) => q.eq("key", "manual_topup_enabled"))
			.first();
		if (enabledConfig?.value !== true) {
			throw new Error(
				"Manual top-up is disabled: systemConfig row 'manual_topup_enabled' is missing or false. Set its value to true (convex/seedCredits.ts) to enable this self-service credit grant.",
			);
		}

		if (!Number.isInteger(amount) || amount <= 0) {
			throw new Error("Invalid top-up amount: must be a positive integer");
		}

		const presetsConfig = await ctx.db
			.query("systemConfig")
			.withIndex("by_key", (q) => q.eq("key", "manual_topup_presets"))
			.first();

		const presets = presetsConfig?.value;
		if (
			!Array.isArray(presets) ||
			presets.length === 0 ||
			!presets.every((p) => typeof p === "number")
		) {
			throw new Error(
				"Manual top-up is not configured: missing or invalid systemConfig row 'manual_topup_presets'",
			);
		}

		if (!presets.includes(amount)) {
			throw new Error(
				`Invalid top-up amount: ${amount} is not one of the configured presets`,
			);
		}

		const now = Date.now();

		let userCredits = await ctx.db
			.query("userCredits")
			.withIndex("by_clerk_user", (q) => q.eq("clerkUserId", clerkUserId))
			.first();

		if (!userCredits) {
			const newId = await ctx.db.insert("userCredits", {
				clerkUserId,
				balance: 0,
				totalPurchased: 0,
				totalUsed: 0,
				totalBonusReceived: 0,
				subscriptionTier: undefined,
				createdAt: now,
				updatedAt: now,
			});
			userCredits = await ctx.db.get(newId);
		}

		if (!userCredits) {
			throw new Error("Failed to get or initialize user credits");
		}

		const newBalance = userCredits.balance + amount;

		// This is a grant, not a purchase: no payment occurred on this path.
		// It increments totalBonusReceived (same field used by
		// addMonthlyRenewalCredits / addSubscriptionCredits for non-purchase
		// grants), never totalPurchased — that field is a purchase total.
		await ctx.db.patch(userCredits._id, {
			balance: newBalance,
			totalBonusReceived: userCredits.totalBonusReceived + amount,
			updatedAt: now,
		});

		const transactionId = await ctx.db.insert("creditTransactions", {
			clerkUserId,
			type: "manual_grant",
			// The operator who issued the grant — their own identity, never the
			// beneficiary's — so the audit log answers "who granted this".
			grantedByClerkUserId: operator.clerkUserId,
			amount,
			balanceAfter: newBalance,
			description: `Manual credit top-up (grant, no payment): ${amount} credits`,
			timestamp: now,
		});

		return {
			success: true as const,
			transactionId,
			newBalance,
		};
	},
});

export const refundCreditsPublic = mutation({
	args: {
		transactionId: v.id("creditTransactions"),
		reason: v.string(),
	},
	handler: async (ctx, args) => {
		const identity = await ctx.auth.getUserIdentity();
		if (!identity) throw new Error("Not authenticated");
		const { transactionId, reason } = args;
		const now = Date.now();
		const originalTransaction = await ctx.db.get(transactionId);
		if (!originalTransaction)
			return { success: false as const, error: "Transaction not found" };
		// Ownership check: only the user who owns the transaction can refund it
		if (originalTransaction.clerkUserId !== identity.subject)
			throw new Error("Unauthorized: transaction belongs to a different user");
		const existingRefund = await ctx.db
			.query("creditTransactions")
			.withIndex("by_user_and_timestamp", (q) =>
				q.eq("clerkUserId", originalTransaction.clerkUserId),
			)
			.filter((q) => q.eq(q.field("originalTransactionId"), transactionId))
			.first();
		if (existingRefund) {
			return {
				success: true as const,
				refundedAmount: existingRefund.amount,
				newBalance: existingRefund.balanceAfter,
				alreadyRefunded: true,
			};
		}
		if (
			originalTransaction.type !== "usage" ||
			originalTransaction.amount >= 0
		) {
			return {
				success: false as const,
				error: "Can only refund usage transactions",
			};
		}
		const refundAmount = Math.abs(originalTransaction.amount);
		const userCredits = await ctx.db
			.query("userCredits")
			.withIndex("by_clerk_user", (q) =>
				q.eq("clerkUserId", originalTransaction.clerkUserId),
			)
			.first();
		if (!userCredits)
			return { success: false as const, error: "User credits not found" };
		const newBalance = userCredits.balance + refundAmount;
		await ctx.db.patch(userCredits._id, {
			balance: newBalance,
			totalUsed: userCredits.totalUsed - refundAmount,
			updatedAt: now,
		});
		await ctx.db.insert("creditTransactions", {
			clerkUserId: originalTransaction.clerkUserId,
			organizationId: originalTransaction.organizationId,
			type: "refund",
			amount: refundAmount,
			balanceAfter: newBalance,
			projectId: originalTransaction.projectId,
			projectName: originalTransaction.projectName,
			actionType: originalTransaction.actionType,
			resourceId: originalTransaction.resourceId,
			description: `Refund: ${reason}`,
			originalTransactionId: transactionId,
			metadata: { originalTransactionId: transactionId },
			timestamp: now,
		});
		return { success: true as const, refundedAmount: refundAmount, newBalance };
	},
});

// ============================================
// 12. getManualTopupPresets (Query)
// ============================================
/**
 * Reads the preset amounts `recordManualTopUp` accepts, from `systemConfig`
 * key "manual_topup_presets" (docs/mcpcn-block-mapping.md §4 "amount-input",
 * Batch 2). The client (`UsageCreditsTab.tsx`) uses this to render the
 * `amount-input` block's preset buttons instead of hardcoding a tier list —
 * the mutation and this query read the exact same config row, so they can
 * never drift apart.
 *
 * PUBLIC-BY-DESIGN: intentionally callable without authentication, same
 * reasoning as `getCreditCost`/`listCreditCostsByTypes` above — this is a
 * global, org-free pricing config, not per-user data.
 */
export const getManualTopupPresets = query({
	args: {},
	returns: v.array(v.number()),
	handler: async (ctx) => {
		const presetsConfig = await ctx.db
			.query("systemConfig")
			.withIndex("by_key", (q) => q.eq("key", "manual_topup_presets"))
			.first();

		const presets = presetsConfig?.value;
		if (
			!Array.isArray(presets) ||
			presets.length === 0 ||
			!presets.every((p) => typeof p === "number")
		) {
			return [];
		}

		return presets;
	},
});

// ============================================
// 13. isManualTopupEnabled (Query)
// ============================================
/**
 * Reads `systemConfig` key "manual_topup_enabled" — the switch
 * `recordManualTopUp` itself enforces. The client (`UsageCreditsTab.tsx`)
 * uses this to decide whether to render the top-up control at all, so it
 * never offers an action the mutation will throw on.
 *
 * PUBLIC-BY-DESIGN: same reasoning as `getManualTopupPresets` — a global,
 * org-free feature switch, not per-user data.
 */
export const isManualTopupEnabled = query({
	args: {},
	returns: v.boolean(),
	handler: async (ctx) => {
		const enabledConfig = await ctx.db
			.query("systemConfig")
			.withIndex("by_key", (q) => q.eq("key", "manual_topup_enabled"))
			.first();

		return enabledConfig?.value === true;
	},
});
