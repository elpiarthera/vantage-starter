import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { CREDIT_FAILURE_CODES } from "../lib/creditFailure";

const JSON_HEADERS = { "Content-Type": "application/json" };

/**
 * Charge one AI call to the caller, or answer the request.
 *
 * Returns null when the credits were deducted (the route goes on), otherwise
 * the response the route must return:
 * - 402 only for a REAL lack of credits (`code` INSUFFICIENT_CREDITS from
 *   `deductCredits`, never matched on its text).
 * - 500 for every other failure (inactive action type, missing credit record,
 *   or the mutation itself throwing), with no internal detail in the body.
 *   The cause goes to the server log.
 *
 * `deductCredits` RETURNS a refusal instead of throwing, so the result must be
 * read: a route that only wraps the call in try/catch lets a caller with an
 * empty balance through without paying.
 */
export async function chargeCreditsOrRefuse(
	ctx: ActionCtx,
	args: { clerkUserId: string; actionType: string },
): Promise<Response | null> {
	let outcome: Awaited<
		ReturnType<typeof ctx.runMutation<typeof internal.credits.deductCredits>>
	>;
	try {
		outcome = await ctx.runMutation(internal.credits.deductCredits, args);
	} catch (error) {
		console.error("Credit deduction failed", {
			actionType: args.actionType,
			error,
		});
		return failureResponse();
	}

	if (outcome.success) return null;

	if (outcome.code === CREDIT_FAILURE_CODES.INSUFFICIENT_CREDITS) {
		return new Response(
			JSON.stringify({
				error: "Insufficient credits",
				required: outcome.required,
				available: outcome.available,
			}),
			{ status: 402, headers: JSON_HEADERS },
		);
	}

	console.error("Credit deduction refused", {
		actionType: args.actionType,
		code: outcome.code,
		error: outcome.error,
	});
	return failureResponse();
}

function failureResponse(): Response {
	return new Response(JSON.stringify({ error: "Credit check failed" }), {
		status: 500,
		headers: JSON_HEADERS,
	});
}
