import { v } from "convex/values";

/**
 * Why `internal.credits.deductCredits` refused. A caller decides on this code,
 * never on the `error` text (which is for logs and humans).
 *
 * Only INSUFFICIENT_CREDITS is the caller's fault (answer 402). The other two
 * are failures of the credit system itself (answer 500).
 */
export const CREDIT_FAILURE_CODES = {
	INSUFFICIENT_CREDITS: "INSUFFICIENT_CREDITS",
	UNKNOWN_ACTION_TYPE: "UNKNOWN_ACTION_TYPE",
	CREDITS_UNAVAILABLE: "CREDITS_UNAVAILABLE",
} as const;

export const creditFailureCodeValidator = v.union(
	v.literal(CREDIT_FAILURE_CODES.INSUFFICIENT_CREDITS),
	v.literal(CREDIT_FAILURE_CODES.UNKNOWN_ACTION_TYPE),
	v.literal(CREDIT_FAILURE_CODES.CREDITS_UNAVAILABLE),
);
