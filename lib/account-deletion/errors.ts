import { ConvexError } from "convex/values";

/**
 * Codes `users.deleteAccount` throws (inside a `ConvexError`) when it stops
 * BEFORE erasing anything because of the customer's Polar subscription.
 *
 * Convex hides the message of a plain `Error` in production, so the client
 * recognises these cases by `error.data.code`, never by text.
 */
export const DELETE_ACCOUNT_ERROR_CODES = {
	/** The subscription is active but Polar could not cancel it (outage, expired token, rejected request). */
	SUBSCRIPTION_CANCEL_FAILED: "SUBSCRIPTION_CANCEL_FAILED",
	/** The subscription can still be billed (past due, unpaid, pending) and cannot be cancelled automatically. */
	SUBSCRIPTION_NEEDS_ATTENTION: "SUBSCRIPTION_NEEDS_ATTENTION",
} as const;

export type DeleteAccountErrorCode =
	(typeof DELETE_ACCOUNT_ERROR_CODES)[keyof typeof DELETE_ACCOUNT_ERROR_CODES];

function isDeleteAccountErrorCode(
	value: unknown,
): value is DeleteAccountErrorCode {
	return Object.values<unknown>(DELETE_ACCOUNT_ERROR_CODES).includes(value);
}

/**
 * Read the deletion-refusal code off an error thrown by `deleteAccount`.
 * Returns null for any other error (network failure, Clerk failure, ...).
 */
export function getDeleteAccountErrorCode(
	error: unknown,
): DeleteAccountErrorCode | null {
	if (!(error instanceof ConvexError)) return null;
	const data: unknown = error.data;
	if (typeof data !== "object" || data === null || !("code" in data)) {
		return null;
	}
	return isDeleteAccountErrorCode(data.code) ? data.code : null;
}
