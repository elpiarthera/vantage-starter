/// <reference types="vite/client" />
/**
 * A mission id sent by a caller is checked against the workspace it is used in.
 *
 * Two workspaces with two different owners. The outsider knows the id of the
 * owner's mission and tries to attach it to a session or an operation of their
 * own workspace: the write is refused, and a row that already holds such an id
 * never shows the mission's name. Each refusal has its allowed twin.
 */

import { type FunctionReference, getFunctionName } from "convex/server";
import { convexTest } from "convex-test";
import { beforeEach, describe, expect, it } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { claimOperation } from "../../convex/http/orchestration";
import schema from "../../convex/schema";

const modules = import.meta.glob([
	"../../convex/**/*.ts",
	"../../convex/**/*.js",
	"!../../convex/**/*.d.ts",
]);

const OWNER = "user_boundary_owner";
const OUTSIDER = "user_boundary_outsider";
const SECRET = "Acquire the competitor";
const OWN = "Outsider's own mission";
const REFUSED = /Mission not found in this workspace/;

const makeT = () => convexTest(schema, modules);

async function seedWorkspace(
	t: ReturnType<typeof makeT>,
	clerkUserId: string,
	missionName: string,
) {
	return await t.run(async (ctx) => {
		const now = Date.now();
		const stamps = { createdAt: now, updatedAt: now };
		await ctx.db.insert("users", {
			clerkUserId,
			organizationId: undefined,
			email: `${clerkUserId}@test.com`,
			...stamps,
		});
		const workspaceId = await ctx.db.insert("workspaces", {
			organizationId: "personal",
			ownerId: clerkUserId,
			name: `${clerkUserId} workspace`,
			isDefault: true,
			...stamps,
		});
		const missionId = await ctx.db.insert("missions", {
			workspaceId,
			name: missionName,
			objective: "Objective",
			successCriteria: ["Criterion"],
			status: "pending",
			priority: "medium",
			progress: 0,
			createdBy: clerkUserId,
			ownerId: clerkUserId,
			...stamps,
		});
		return { workspaceId, missionId };
	});
}

describe("a mission id is only usable in the mission's own workspace", () => {
	let t: ReturnType<typeof makeT>;
	let workspaceId: Id<"workspaces">;
	let ownMission: Id<"missions">;
	let foreignMission: Id<"missions">;
	const outsider = () => t.withIdentity({ subject: OUTSIDER });

	beforeEach(async () => {
		t = makeT();
		foreignMission = (await seedWorkspace(t, OWNER, SECRET)).missionId;
		const own = await seedWorkspace(t, OUTSIDER, OWN);
		workspaceId = own.workspaceId;
		ownMission = own.missionId;
	});

	const countRows = (table: "architectSessions" | "operations") =>
		t.run(async (ctx) => (await ctx.db.query(table).collect()).length);

	describe("sessions", () => {
		it("create refuses a foreign mission and stores nothing", async () => {
			await expect(
				outsider().mutation(api.architectSessions.create, {
					workspaceId,
					existingMissionId: foreignMission,
				}),
			).rejects.toThrow(REFUSED);
			expect(await countRows("architectSessions")).toBe(0);
		});

		it("create gives a deleted mission the same answer as a foreign one", async () => {
			await t.run(async (ctx) => await ctx.db.delete(foreignMission));
			await expect(
				outsider().mutation(api.architectSessions.create, {
					workspaceId,
					existingMissionId: foreignMission,
				}),
			).rejects.toThrow(REFUSED);
		});

		it("create accepts a mission of the same workspace", async () => {
			const sessionId = await outsider().mutation(
				api.architectSessions.create,
				{ workspaceId, existingMissionId: ownMission },
			);
			const session = await outsider().query(api.architectSessions.get, {
				sessionId,
			});
			expect(session?.title).toBe(OWN);
			expect(session?.missionContext?.missionName).toBe(OWN);
		});

		it.each([
			{ renamed: false },
			{ renamed: true },
		])("complete refuses a foreign mission and leaves the session active (renamed: $renamed)", async ({
			renamed,
		}) => {
			const sessionId = await outsider().mutation(
				api.architectSessions.create,
				{ workspaceId },
			);
			if (renamed) {
				await outsider().mutation(api.architectSessions.updateTitle, {
					sessionId,
					title: "Mine",
				});
			}
			await expect(
				outsider().mutation(api.architectSessions.complete, {
					sessionId,
					missionId: foreignMission,
				}),
			).rejects.toThrow(REFUSED);
			const stored = await t.run(async (ctx) => await ctx.db.get(sessionId));
			expect(stored?.status).toBe("active");
			expect(stored?.existingMissionId).toBeUndefined();
			expect(stored?.title).toBe(renamed ? "Mine" : undefined);
		});

		it("a row that already holds a foreign mission never shows its name", async () => {
			const sessionId = await outsider().mutation(
				api.architectSessions.create,
				{ workspaceId },
			);
			await t.run(async (ctx) => {
				await ctx.db.patch(sessionId, { existingMissionId: foreignMission });
			});

			const session = await outsider().query(api.architectSessions.get, {
				sessionId,
			});
			const list = await outsider().query(api.architectSessions.listRecent, {
				workspaceId,
			});
			expect(session?._id).toBe(sessionId);
			expect(list.sessions.map((s) => s._id)).toEqual([sessionId]);
			expect(JSON.stringify([session, list])).not.toContain(SECRET);
		});

		it.each([
			{ stored: SECRET, isTitleCustom: undefined, shown: "Plan the launch" },
			{
				stored: "My name for it",
				isTitleCustom: true,
				shown: "My name for it",
			},
		])('a session completed on a foreign mission before the check shows "$shown"', async ({
			stored,
			isTitleCustom,
			shown,
		}) => {
			const sessionId = await outsider().mutation(
				api.architectSessions.create,
				{ workspaceId },
			);
			await outsider().mutation(api.architectSessions.addMessage, {
				sessionId,
				role: "user",
				content: "Plan the launch",
			});
			// The row as `complete` used to leave it: the mission's name is copied
			// into the title, unless the user had renamed the session.
			await t.run(async (ctx) => {
				await ctx.db.patch(sessionId, {
					status: "completed",
					existingMissionId: foreignMission,
					title: stored,
					isTitleCustom,
				});
			});

			const session = await outsider().query(api.architectSessions.get, {
				sessionId,
			});
			const list = await outsider().query(api.architectSessions.listRecent, {
				workspaceId,
			});
			expect(session?.title).toBe(shown);
			expect(list.sessions.map((s) => s.title)).toEqual([shown]);
		});
	});

	describe("operations", () => {
		const operation = { name: "Step", type: "ai" as const };

		it("create refuses a foreign mission and stores nothing", async () => {
			await expect(
				outsider().mutation(api.operations.create, {
					...operation,
					workspaceId,
					missionId: foreignMission,
				}),
			).rejects.toThrow(REFUSED);
			expect(await countRows("operations")).toBe(0);
		});

		it("create accepts a mission of the same workspace, and the workspace list names it", async () => {
			await outsider().mutation(api.operations.create, {
				...operation,
				workspaceId,
				missionId: ownMission,
			});
			const list = await outsider().query(api.operations.listAll, {
				workspaceId,
			});
			expect(list.map((o) => o.missionName)).toEqual([OWN]);
		});

		it("a row that already holds a foreign mission never shows its name", async () => {
			const id = await outsider().mutation(api.operations.create, {
				...operation,
				workspaceId,
				missionId: ownMission,
			});
			await t.run(async (ctx) => {
				await ctx.db.patch(id, { missionId: foreignMission });
			});
			const list = await outsider().query(api.operations.listAll, {
				workspaceId,
			});
			expect(list.map((o) => o.missionName)).toEqual(["Unknown"]);
		});

		it("an agent reaches a mission only through an operation of its workspace", async () => {
			const agentId = await t.run(async (ctx) => {
				const now = Date.now();
				const stamps = { createdAt: now, updatedAt: now };
				const id = await ctx.db.insert("operations", {
					...operation,
					missionId: foreignMission,
					workspaceId,
					status: "pending",
					createdBy: OUTSIDER,
					...stamps,
				});
				// Only the id of an agent matters here, not its four pillars.
				const agent = "10000;agents" as Id<"agents">;
				await ctx.db.patch(id, { assignedAgentId: agent });
				return agent;
			});
			const reach = (missionId: Id<"missions">) =>
				t.query(internal.operations.agentHasMissionAccess, {
					agentId,
					missionId,
				});
			expect(await reach(foreignMission)).toBe(false);

			await outsider().mutation(api.operations.create, {
				...operation,
				workspaceId,
				missionId: ownMission,
				assignedAgentId: agentId,
			});
			expect(await reach(ownMission)).toBe(true);
		});

		it.each([
			{ whose: "foreign", status: 403 },
			{ whose: "own", status: 200 },
		])("claiming an operation of a $whose mission answers $status", async ({
			whose,
			status,
		}) => {
			const agentId = "10000;agents" as Id<"agents">;
			const operationId = await outsider().mutation(api.operations.create, {
				...operation,
				workspaceId,
				missionId: ownMission,
				assignedAgentId: agentId,
			});
			await t.run(async (ctx) => {
				if (whose === "foreign") {
					await ctx.db.patch(operationId, { missionId: foreignMission });
				}
				await ctx.db.patch(foreignMission, { brief: SECRET });
			});

			// The route is not registered in convex/http.ts yet, so the handler is
			// called directly. Only the agent's own row is stubbed.
			const stubs: Record<string, unknown> = {
				"agents:getById": { _id: agentId, isActive: true, token: "token" },
				"lib/agentComposer:composeAgentSystemPrompt": "prompt",
			};
			const ctx = {
				runQuery: async (
					ref: FunctionReference<"query", "internal">,
					args: Record<string, unknown>,
				) => stubs[getFunctionName(ref)] ?? (await t.query(ref, args)),
				runMutation: t.mutation,
			};
			const { _handler: handler } = claimOperation as unknown as {
				_handler: (c: unknown, r: Request) => Promise<Response>;
			};
			const response = await handler(
				ctx,
				new Request("https://example.test/agent/operations/claim", {
					method: "POST",
					headers: { "X-Agent-Id": agentId, "X-Agent-Token": "token" },
					body: JSON.stringify({ operationId }),
				}),
			);

			expect(response.status).toBe(status);
			expect(await response.text()).not.toContain(SECRET);
			const stored = await t.run(async (c) => await c.db.get(operationId));
			expect(stored?.status).toBe(status === 200 ? "in_progress" : "pending");
		});
	});
});
