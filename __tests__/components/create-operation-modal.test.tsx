/**
 * The operation goes to the workspace of the mission on screen. It used to go
 * to the first workspace of the user's list, which the server now refuses for
 * anyone who works in a second one.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CreateOperationModal } from "@/components/missions/create-operation-modal";
import type { Id } from "@/convex/_generated/dataModel";

const mockCreate = jest.fn().mockResolvedValue("operation_1");

jest.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
jest.mock("sonner", () => ({
	toast: { success: jest.fn(), error: jest.fn() },
}));
jest.mock("@/convex/_generated/api", () => ({
	api: {
		workspaces: { list: "workspaces.list" },
		missions: { get: "missions.get" },
		operations: { create: "operations.create" },
	},
}));
jest.mock("convex/react", () => ({
	useMutation: () => mockCreate,
	useQuery: (name: string) =>
		name === "workspaces.list"
			? [{ _id: "workspace_first" }, { _id: "workspace_second" }]
			: { _id: "mission_1", workspaceId: "workspace_second" },
}));

it("sends the mission's workspace, not the first one of the list", async () => {
	const user = userEvent.setup();
	render(<CreateOperationModal missionId={"mission_1" as Id<"missions">} />);
	await user.click(screen.getAllByRole("button")[0]);
	await user.click(screen.getAllByRole("textbox")[0]);
	await user.paste("Write the brief");
	const buttons = screen.getAllByRole("button");
	await user.click(buttons[buttons.length - 1]);

	await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
	expect(mockCreate.mock.calls[0][0]).toMatchObject({
		missionId: "mission_1",
		workspaceId: "workspace_second",
		name: "Write the brief",
	});
});
