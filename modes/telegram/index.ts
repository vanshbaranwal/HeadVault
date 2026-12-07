import { Telegraf } from "telegraf";
import chalk from "chalk";
import { welcome } from "./constants.ts";
import { registerHandlers } from "./handlers.ts";

export async function runTelegramMode(){
    const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
    const ownerId = process.env.TELEGRAM_OWNER_ID?.trim();

    if(!token){
        throw new Error("TELEGRAM_BOT_TOKEN is required before starting Telegram mode.");
    }
    if(!ownerId){
        throw new Error("TELEGRAM_OWNER_ID is required before starting Telegram mode.");
    }

    const bot = new Telegraf(token);
    registerHandlers(bot); 

    await bot.telegram.sendMessage(ownerId, welcome, {parse_mode: "Markdown"});
    console.log(chalk.green("sent welcome message to telegram.\n"));

    let stopRequested = false;
    const stop = (signal: "SIGINT" | "SIGTERM") => {
        stopRequested = true;
        try {
            bot.stop(signal);
        } catch {
            // The signal may arrive while Telegram is still connecting.
        }
    };
    const stopOnSigint = () => stop("SIGINT");
    const stopOnSigterm = () => stop("SIGTERM");
    process.once("SIGINT", stopOnSigint);
    process.once("SIGTERM", stopOnSigterm);

    try {
        await bot.launch(() => {
            console.log(chalk.green("telegram bot is running. press ctrl+c to stop.\n"));
        });
    } catch(error) {
        // Telegraf tries to rewrite a read-only Bun network error while its
        // long-poll request is being aborted. An error after our own stop
        // signal is an expected shutdown; unrelated launch errors still fail.
        if(!stopRequested) throw error;
        console.log(chalk.dim("telegram bot stopped.\n"));
    } finally {
        process.removeListener("SIGINT", stopOnSigint);
        process.removeListener("SIGTERM", stopOnSigterm);
    }
}
