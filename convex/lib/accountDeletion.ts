/**
 * What `users.deleteAccount` must do about the customer's Polar subscription.
 *
 * The input is what `polar.getCurrentSubscription` RETURNS (the component's
 * own tables), never the outcome of a cancellation attempt that was caught:
 * a Polar outage or an expired token must never read as "free user".
 *
 * `getCurrentSubscription` already leaves out subscriptions with an `endedAt`
 * and expired trials (it returns null for them). Statuses come from Polar:
 * incomplete, incomplete_expired, trialing, active, past_due, canceled, unpaid.
 */

export type BillingSubscriptionState = {
	status: string;
	cancelAtPeriodEnd: boolean;
	endedAt: string | null;
};

export type SubscriptionDeletionPlan =
	/** No subscription: nothing to cancel, deletion goes on. */
	| "none"
	/** Already ended, or already set to end at the period end: no further billing, deletion goes on. */
	| "already_ending"
	/** Active or trialing and will renew: it must be cancelled before anything is erased. */
	| "cancel"
	/** Can still be billed but the component refuses to cancel it: deletion must stop. */
	| "blocked";

export function planSubscriptionForDeletion(
	subscription: BillingSubscriptionState | null,
): SubscriptionDeletionPlan {
	if (subscription === null) return "none";
	if (subscription.endedAt !== null) return "already_ending";
	switch (subscription.status) {
		case "canceled":
		case "incomplete_expired":
			return "already_ending";
		case "active":
		case "trialing":
			return subscription.cancelAtPeriodEnd ? "already_ending" : "cancel";
		default:
			// past_due, unpaid, incomplete, and any status Polar adds later: fail closed.
			return "blocked";
	}
}
