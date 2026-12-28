/// <reference types="vite/client" />
/**
 * Queries that answer "nothing" to a signed-out caller must not answer
 * "nothing" when reading the caller FAILS.
 *
 * Each query below is asserted in both directions: signed out it keeps its
 * empty answer, and a failure of the user lookup propagates. The failure is
 * real, not a mock: two users rows share one clerkUserId, so `.unique()` throws.
 */

import { convexTest } from "convex-test";
import { beforeEach, describe, expect, it } from "vitest";
import { api } from "../../convex/_generated/api";
import schema from "../../convex/schema";

const modules = import.meta.glob([
	"../../convex/**/*.ts",
	"../../convex/**/*.js",
	"!../../convex/**/*.d.ts",
]);

const CALLER = "user_duplicated";

type T = ReturnType<typeof convexTest<(typeof schema)["tables"]>>;
type Caller = Pick<T, "query">;
type Ids = Awaited<ReturnType<typeof seed>>;

async function seed(t: T) {
	return await t.run(async (ctx) => {
		const stamps = { createdAt: 1, updatedAt: 1 };
		for (const suffix of ["a", "b"]) {
			await ctx.db.insert("users", {
				clerkUserId: CALLER,
				email: `${suffix}@test.com`,
				...stamps,
			});
		}
		const workspaceId = await ctx.db.insert("workspaces", {
			organizationId: "personal",
			ownerId: CALLER,
			name: "Workspace",
			isDefault: true,
			...stamps,
		});
		const owned = { workspaceId, createdBy: CALLER, ...stamps };
		const projectId = await ctx.db.insert("projects", {
			name: "Project",
			...owned,
		});
		const chatId = await ctx.db.insert("chats", { title: "Chat", ...owned });
		const described = { name: "N", icon: "i", description: "d", ...owned };
		const roleId = await ctx.db.insert("customRoles", {
			category: "c",
			expertise: [],
			systemPrompt: "p",
			...described,
		});
		const personaId = await ctx.db.insert("customPersonas", {
			traits: [],
			communicationStyle: "s",
			decisionMaking: "m",
			systemPromptModifier: "p",
			...described,
		});
		const frameworkId = await ctx.db.insert("customFrameworks", {
			methodology: "m",
			bestFor: [],
			steps: [],
			systemPromptModifier: "p",
			...described,
		});
		return { workspaceId, projectId, chatId, roleId, personaId, frameworkId };
	});
}

const NO_CHATS = { chats: [], hasMore: false };

const CASES: [string, (c: Caller, ids: Ids) => Promise<unknown>, unknown][] = [
	["chats.list", (c) => c.query(api.chats.list, {}), NO_CHATS],
	[
		"chats.getForCurrentWorkspace",
		(c) => c.query(api.chats.getForCurrentWorkspace, {}),
		[],
	],
	[
		"chats.getByWorkspace",
		(c, { workspaceId }) => c.query(api.chats.getByWorkspace, { workspaceId }),
		[],
	],
	[
		"chats.getById",
		(c, { chatId }) => c.query(api.chats.getById, { id: chatId }),
		null,
	],
	["chats.listRecent", (c) => c.query(api.chats.listRecent, {}), []],
	[
		"chats.listByProject",
		(c, { projectId }) => c.query(api.chats.listByProject, { projectId }),
		NO_CHATS,
	],
	["projects.list", (c) => c.query(api.projects.list, {}), []],
	[
		"projects.get",
		(c, { projectId }) => c.query(api.projects.get, { id: projectId }),
		null,
	],
	["customRoles.list", (c) => c.query(api.customRoles.list, {}), []],
	[
		"customRoles.get",
		(c, { roleId }) => c.query(api.customRoles.get, { id: roleId }),
		null,
	],
	["customPersonas.list", (c) => c.query(api.customPersonas.list, {}), []],
	[
		"customPersonas.get",
		(c, { personaId }) => c.query(api.customPersonas.get, { id: personaId }),
		null,
	],
	["customFrameworks.list", (c) => c.query(api.customFrameworks.list, {}), []],
	[
		"customFrameworks.get",
		(c, { frameworkId }) =>
			c.query(api.customFrameworks.get, { id: frameworkId }),
		null,
	],
];

describe("a failed user lookup is not a signed-out caller", () => {
	let t: T;
	let ids: Ids;

	beforeEach(async () => {
		t = convexTest(schema, modules);
		ids = await seed(t);
	});

	it.each(CASES)("%s: signed out, it answers empty", async (_, run, empty) => {
		expect(await run(t, ids)).toEqual(empty);
	});

	it.each(CASES)("%s: a failure propagates", async (_, run) => {
		const caller = t.withIdentity({ subject: CALLER });
		await expect(run(caller, ids)).rejects.toThrow(/unique/i);
	});
});
