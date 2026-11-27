import type { Telegraf } from "telegraf";
import { isOwner } from "./auth.ts";
import { welcome } from "./constants.ts";
import { clip, commandArg } from "./text.ts";
import { runAgent, runAsk, runPlanSteps } from "./agent-run.ts";
import { generatePlan } from "../plan/planner.ts";
import { planKeyboard, planMessage, planSessions, refreshPlanUi, type PlanSession } from "./plan-session.ts";
import { approvalDiff, approvalSessions } from "./approval-session.ts";

function reportFailure(
    ctx: { reply: (text: string) => Promise<unknown> },
    action: string,
    error: unknown,
): void {
    console.error(error);
    const detail = error instanceof Error ? error.message : String(error);
    void ctx.reply(clip(`❌ ${action} failed.\n${detail}`, 1000)).catch(console.error);
}


export function registerHandlers(bot: Telegraf){
    bot.command("start", async(ctx) => {
        if(!isOwner(ctx.chat.id)) return;
        await ctx.reply(welcome, { parse_mode: "Markdown" });
    });

    bot.command("ask", async(ctx) => {
        if(!isOwner(ctx.chat.id)) return;
        const q = commandArg(ctx.message.text, "ask");

        if(!q)
            return ctx.reply("usage: `/ask <your question>`", {
                parse_mode: "Markdown",
            });

            await ctx.reply("🔍 researching your question...");
            void runAsk(ctx, q).catch((error) => reportFailure(ctx, "Ask", error));
    });

    bot.command("agent", async(ctx) => {
        if(!isOwner(ctx.chat.id)) return;
        const goal = commandArg(ctx.message.text, "agent");
        if(!goal) return ctx.reply("usage : `/agent <task description>`", { parse_mode: "Markdown" });
        await ctx.reply("🤖 agent is working on your task.......");
        void runAgent(ctx, ctx.chat.id, goal).catch((error) =>
            reportFailure(ctx, "Agent", error),
        );
    });

    bot.command("plan", async(ctx) => {
        if(!isOwner(ctx.chat.id)) return;
        const goal = commandArg(ctx.message.text, "plan");

        if(!goal)
            return ctx.reply("usage: `/plan <your goal>`", {
                parse_mode: "Markdown",
            });
        
        await ctx.reply("🧭 generating a plan...");

        void(async () => {
            const plan = await generatePlan(goal);
            const session: PlanSession = { plan, selected: new Set(plan.steps.map((s) => s.id)) }
            await ctx.reply(planMessage(session), planKeyboard(session));
            planSessions.set(ctx.chat.id, session);
        })().catch((error) => reportFailure(ctx, "Plan generation", error));
    });

    bot.action(/^plan_toggle:(.+)$/, async(ctx) => {
        if(!isOwner(ctx.chat!.id)) return ctx.answerCbQuery();
        const s = planSessions.get(ctx.chat!.id);
        if(!s) return ctx.answerCbQuery();

        const id = ctx.match[1]!.trim();
        if(s.selected.has(id)) s.selected.delete(id);
        else(s.selected.add(id));

        await refreshPlanUi(ctx, s);
        await ctx.answerCbQuery();
    });

    bot.action('plan_all', async(ctx) => {
        if(!isOwner(ctx.chat!.id)) return ctx.answerCbQuery();
        const s = planSessions.get(ctx.chat!.id);
        if(!s) return ctx.answerCbQuery();
        for(const step of s.plan.steps) s.selected.add(step.id);
        await refreshPlanUi(ctx, s);
        await ctx.answerCbQuery();
    });

    bot.action('plan_none', async(ctx) => {
        if(!isOwner(ctx.chat!.id)) return ctx.answerCbQuery();
        const s = planSessions.get(ctx.chat!.id);
        if(!s) return ctx.answerCbQuery();
        s.selected.clear();
        await refreshPlanUi(ctx, s);
        await ctx.answerCbQuery();
    });

    bot.action('plan_proceed', async(ctx) => {
        if(!isOwner(ctx.chat!.id)) return ctx.answerCbQuery();
        const s = planSessions.get(ctx.chat!.id);
        if(!s) return ctx.answerCbQuery();

        const steps = s.plan.steps.filter((step) => s.selected.has(step.id));
        if(steps.length === 0) return ctx.answerCbQuery("Select at least one step.");

        const { plan } = s;
        planSessions.delete(ctx.chat!.id);
        const list = steps.map((step, i) => `${i + 1}. ${step.title}`).join('\n');
        await ctx.editMessageText(`🚀 Executing ${steps.length} step(s)…\n\n${list}`);
        await ctx.answerCbQuery();

        void runPlanSteps(ctx, ctx.chat!.id, plan, steps).catch((error) =>
            reportFailure(ctx, "Plan execution", error),
        );
    });

    bot.action('approval_diff', async(ctx) => {
        if(!isOwner(ctx.chat!.id)) return ctx.answerCbQuery();
        const s = approvalSessions.get(ctx.chat!.id);
        if(!s) return ctx.answerCbQuery();
        await ctx.answerCbQuery();
        await ctx.reply(clip(approvalDiff(s.pending)));
    });

    bot.action('approval_accept', async(ctx) => {
        if(!isOwner(ctx.chat!.id)) return ctx.answerCbQuery();
        const s = approvalSessions.get(ctx.chat!.id);
        if(!s) return ctx.answerCbQuery();

        approvalSessions.delete(ctx.chat!.id);
        for(const a of s.pending) s.tracker.updateStatus(a.id, 'approved', true);
        const { errors } = s.executor.applyApprovedFromTracker();
        s.executor.clearStaging();

        if(errors.length){
            console.error(errors);
            await ctx.editMessageText(
                clip(`⚠️ Finished with ${errors.length} error(s):\n${errors.join('\n')}`),
            );
            await ctx.answerCbQuery('Completed with errors');
        } else{
            await ctx.editMessageText('✅ All changes applied.');
            await ctx.answerCbQuery('Applied!');
        }
    });

    bot.action('approval_reject', async(ctx) => {
        if(!isOwner(ctx.chat!.id)) return ctx.answerCbQuery();
        const s = approvalSessions.get(ctx.chat!.id);
        if(!s) return ctx.answerCbQuery();

        approvalSessions.delete(ctx.chat!.id);
        for(const a of s.pending) s.tracker.updateStatus(a.id, 'rejected', false);
        s.executor.clearStaging();
        await ctx.editMessageText('❌ All changes rejected. Nothing was applied.');
        await ctx.answerCbQuery('Rejected');
    });

}
