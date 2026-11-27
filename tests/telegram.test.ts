import { describe, expect, test } from "bun:test";
import { approvalSummary } from "../modes/telegram/approval-session.ts";
import { planKeyboard, type PlanSession } from "../modes/telegram/plan-session.ts";
import { replyText } from "../modes/telegram/text.ts";
import type { ActionLog } from "../modes/agent/types.ts";

describe("Telegram helpers", () => {
    test("plan callbacks do not add whitespace to the step id", () => {
        const session: PlanSession = {
            plan: {
                goal: "Fix the project",
                steps: [{ id: "step-1", title: "Compile", description: "Run TypeScript" }],
            },
            selected: new Set(["step-1"]),
        };

        const keyboard = planKeyboard(session).reply_markup.inline_keyboard;
        const button = keyboard[0]?.[0];
        expect(button && "callback_data" in button ? button.callback_data : undefined)
            .toBe("plan_toggle:step-1");
    });

    test("AI responses are sent as plain text", async () => {
        const calls: Array<{ text: string; options?: object }> = [];
        const ctx = {
            reply: async (text: string, options?: object) => {
                calls.push({ text, options });
            },
        };

        await replyText(ctx, "unescaped * model _ output");

        expect(calls).toEqual([{ text: "unescaped * model _ output", options: undefined }]);
    });

    test("approval summaries warn that shell commands are not sandboxed", () => {
        const action: ActionLog = {
            id: "action_0",
            timestamp: new Date(),
            type: "tool_execute",
            path: "shell",
            details: { command: "bun test" },
            status: "pending",
        };

        expect(approvalSummary([action])).toContain("run with your user permissions");
    });
});
