import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ActionTracker } from "../modes/agent/action-tracker.ts";
import { ToolExecutor } from "../modes/agent/tool-executor.ts";
import { defaultAgentConfig } from "../modes/agent/types.ts";

const temporaryRoots: string[] = [];

function createExecutor(maxFileSizeToRead = 1024 * 1024) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "headvault-test-"));
    temporaryRoots.push(root);
    const config = defaultAgentConfig();
    config.codebasePath = root;
    config.maxFileSizeToRead = maxFileSizeToRead;
    return { root, config, executor: new ToolExecutor(new ActionTracker(), config) };
}

afterEach(() => {
    for(const root of temporaryRoots.splice(0)){
        fs.rmSync(root, { recursive: true, force: true });
    }
});

describe("ToolExecutor", () => {
    test("readFile returns the staged version of a modified file", () => {
        const { root, executor } = createExecutor();
        fs.writeFileSync(path.join(root, "file.txt"), "before");

        executor.modifyFile("file.txt", "after");

        expect(executor.readFile("file.txt")).toBe("after");
    });

    test("folder creation respects allowFolderCreation", () => {
        const { config, executor } = createExecutor();
        config.tools.allowFileCreation = true;
        config.tools.allowFolderCreation = false;

        expect(() => executor.createFolder("blocked")).toThrow("folder creation disabled");
    });

    test("readFile enforces the configured byte limit", () => {
        const { root, executor } = createExecutor(4);
        fs.writeFileSync(path.join(root, "large.txt"), "12345");

        expect(() => executor.readFile("large.txt")).toThrow("file exceeds read limit");
    });

    test("content search skips files above the configured byte limit", () => {
        const { root, executor } = createExecutor(16);
        fs.writeFileSync(path.join(root, "small.txt"), "needle");
        fs.writeFileSync(path.join(root, "large.txt"), `needle-${"x".repeat(32)}`);

        expect(executor.searchFiles(".", "*.txt", "needle")).toBe("small.txt");
    });

    test("workspace traversal is rejected", () => {
        const { executor } = createExecutor();
        expect(() => executor.readFile("../outside.txt")).toThrow("path escapes workspace");
    });
});
