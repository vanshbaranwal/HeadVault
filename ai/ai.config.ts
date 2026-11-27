import { createOpenRouter } from "@openrouter/ai-sdk-provider";

export function getAgentModal(){
    const apiKey = process.env.OPENROUTER_API_KEY?.trim();
    const modelId = process.env.OPENROUTER_DEFAULT_MODEL?.trim();

    if(!apiKey){
        throw new Error(
            "OPENROUTER_API_KEY is required. Add it to .env or your environment before starting HeadVault.",
        );
    }
    if(!modelId){
        throw new Error(
            "OPENROUTER_DEFAULT_MODEL is required. Add it to .env or your environment before starting HeadVault.",
        );
    }

    return createOpenRouter({ apiKey })(modelId);
}

