import fs from "node:fs";
import path from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import type { AgentConfig, ActionLog } from "./types.ts";
import { ActionTracker } from "./action-tracker.ts";

const TEXT_EXT = new Set([
    '.ts',
    '.tsx',
    '.js',
    '.jsx',
    '.mjs',
    '.cjs',
    '.json',
    '.md',
    '.mdx',
    '.css',
    '.html',
    '.yml',
    '.yaml',
    '.toml',
    '.txt',
    '.py',
]);


function isProbablyTextFile(filePath: string): boolean {
    const ext = path.extname(filePath).toLowerCase();
    return TEXT_EXT.has(ext) || ext === '';
};

export class ToolExecutor{

    private overlay = new Map<string, string>();
    private deleted = new Set<string>();
    private readonly norm = (rel: string) => path.posix.normalize(rel.split(path.sep).join("/")).replace(/^\.\//, "");

    constructor (
        private readonly tracker: ActionTracker,
        private readonly config: AgentConfig,
    ){}

    private resolveSafe(rel: string): string{
        const abs = path.resolve(this.config.codebasePath, rel);
        const root = path.resolve(this.config.codebasePath);
        const relCheck = path.relative(root, abs);

        if(relCheck.startsWith('..') || path.isAbsolute(relCheck)){
            throw new Error(`path escapes workspace:  ${rel}`);
        }
        return abs;
    }

    private excluded(relPath: string): boolean {
        const norm = this.norm(relPath);
        const segments = norm.split('/');
        const base = segments[segments.length - 1] ?? '';

        for(const pat of this.config.excludePatterns) {
            if(pat === '*.log' && base.endsWith('.log')) return true;
            if(pat === '.env*' && base.startsWith('.env')) return true;
            if(pat.includes('*')) continue;
            if(segments.includes(pat) || norm === pat || norm.startsWith(`${pat}/`))
                return true;
        }
        return false;
    }

    private assertNotExcluded(rel: string, op: string): void {
        if(this.excluded(rel)) {
            throw new Error(`${op}: path is excluded by policy: ${rel}`);
        }
    }

    private assertReadableSize(rel: string, size: number): void {
        if(size > this.config.maxFileSizeToRead){
            throw new Error(
                `file exceeds read limit (${this.config.maxFileSizeToRead} bytes): ${rel}`,
            );
        }
    }

    private readDiskText(rel: string): string | undefined {
        const abs = this.resolveSafe(rel);
        if(!fs.existsSync(abs)) return undefined;
        const stat = fs.statSync(abs);
        if(!stat.isFile()) return undefined;
        this.assertReadableSize(rel, stat.size);
        return fs.readFileSync(abs, "utf8");
    }

    getEffectiveText(rel: string): string | undefined {
        const key = this.norm(rel);
        if(this.deleted.has(key)) return undefined;
        if(this.overlay.has(key)){
            const text = this.overlay.get(key)!;
            this.assertReadableSize(rel, Buffer.byteLength(text, "utf8"));
            return text;
        }
        return this.readDiskText(rel);
    }

    readFile(rel: string): string {
        this.assertNotExcluded(rel, "read_file");
        const text = this.getEffectiveText(rel);
        if(text === undefined){
            throw new Error(`file not found: ${rel}`);
        }
        this.tracker.log({
            type: "code_analysis",
            path: this.norm(rel),
            details: {after : text, toolName : "read_file"},
            status: "executed",
        });
        return text;
    }

    createFile(rel: string, content: string): string {
        if(!this.config.tools.allowFileCreation)
            throw new Error("file creation disabled");
        this.assertNotExcluded(rel, "create_file");
        const key = this.norm(rel);
        const abs = this.resolveSafe(rel);
        if(fs.existsSync(abs) && !this.deleted.has(key)) {
            throw new Error(`create_file: already exists: ${rel}`);
        }
        this.deleted.delete(key);
        this.overlay.set(key, content);
        this.tracker.log({
            type: "file_create",
            path: key,
            details: { after: content },
            status: "pending",
        });
        return `staged new file: ${key}`;
    }

    modifyFile(rel: string, content: string): string {
        if(!this.config.tools.allowFileModification)
            throw new Error("file modification disabled");
        this.assertNotExcluded(rel, "modify_file");
        const before = this.getEffectiveText(rel);
        if(before ===  undefined)
            throw new Error(`modify_file: file not found: ${rel}`);
        const key = this.norm(rel);
        this.overlay.set(key, content);
        this.tracker.log({
            type: "file_modify",
            path: key,
            details: { before, after: content },
            status: "pending",
        });
        return `staged update: ${key}`;
    }

    deleteFile(rel: string): string {
        if(!this.config.tools.allowFileModification)
            throw new Error("file deletion disabled");
        this.assertNotExcluded(rel, "delete_file");
        const before = this.getEffectiveText(rel);
        if(before === undefined)
            throw new Error(`delete_file: file not found: ${rel}`);
        const key = this.norm(rel);
        this.overlay.delete(key);
        this.deleted.add(key);
        this.tracker.log({
            type: "file_delete",
            path: key,
            details: { before },
            status: "pending",
        });
        return  `staged delete: ${key}`;
    }

    createFolder(rel: string): string {
        if(!this.config.tools.allowFolderCreation)
            throw new Error("folder creation disabled");
        this.assertNotExcluded(rel, "create_folder");
        const key = this.norm(rel);
        this.tracker.log({
            type: "folder_create",
            path: key,
            details: { after: key },
            status: "pending",
        });
        return `staged folder: ${key}`;
    }

    listFiles(rel: string, recursive: boolean): string {
        this.assertNotExcluded(rel, "list_files");
        const abs = this.resolveSafe(rel);
        if(!fs.existsSync(abs))
            throw new Error(`list_files: not found: ${rel}`);

        const lines: string[] = [];
        const walk = (dir: string, prefix: string) => {
            const entries = fs.readdirSync(dir, {  withFileTypes: true });
            for(const ent of entries) {
                const full = path.join(dir, ent.name);
                const relP = path.relative(this.config.codebasePath, full);
                if(this.excluded(relP)) continue;
                if(ent.isDirectory()) {
                    lines.push(`${prefix}${ent.name}/`);
                    if(recursive) walk(full, `${prefix}${ent.name}/`);
                } else{
                    lines.push(`${prefix}${ent.name}`);
                }
            }
        };

        if(fs.statSync(abs).isDirectory()) walk(abs, "");
        else lines.push(path.relative(this.config.codebasePath, abs));

        const out = lines.sort().join("\n");
        this.tracker.log({
            type: "code_analysis",
            path: this.norm(rel),
            details: { after: out, toolName: "list_files" },
            status: "executed",
        });
        return out || "(empty)";
    }

    searchFiles(
        rootRel: string,
        globPattern: string,
        contentQuery?: string,
    ): string {
        this.assertNotExcluded(rootRel, "search_files");
        const rootAbs = this.resolveSafe(rootRel);
        if(!fs.existsSync(rootAbs))
            throw new Error(`search_files: root not found: ${rootRel}`);

        const results: string[] = [];
        const regexFromGlob = (g: string): RegExp => {
            const escaped = g
                .replace(/[.+^${}()|[\]\\]/g, "\\$&")
                .replace(/\*\*/g, "§§")
                .replace(/\*/g, "[^/\\\\]*")
                .replace(/§§/g, ".*")
                .replace(/\?/g, ".");
            return new RegExp(`^${escaped}$`, "i");
        };

        const nameRe = regexFromGlob(globPattern.replace(/\\/g, "/"));

        const matchesContent = (full: string): boolean => {
            if(!contentQuery) return true;
            if(!isProbablyTextFile(full)) return false;
            const stat = fs.statSync(full);
            if(stat.size > this.config.maxFileSizeToRead) return false;
            return fs.readFileSync(full, "utf8").includes(contentQuery);
        };

        const addIfMatch = (full: string, relP: string, name: string) => {
            if(!(nameRe.test(relP) || nameRe.test(name))) return;
            if(!matchesContent(full)) return;
            results.push(relP);
        };

        const walk = (dir: string) => {
            for(const ent of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, ent.name);
                const relP = path
                    .relative(this.config.codebasePath, full)
                    .split(path.sep)
                    .join("/");
                if(this.excluded(relP)) continue;
                if(ent.isDirectory()) walk(full);
                else addIfMatch(full, relP, ent.name);
            }
        };

        if(fs.statSync(rootAbs).isDirectory()) walk(rootAbs);
        else{
            const relP = path
                .relative(this.config.codebasePath, rootAbs)
                .split(path.sep)
                .join("/");
            if(!this.excluded(relP)) addIfMatch(rootAbs, relP, path.basename(rootAbs));
        }

        const out = [...new Set(results)].sort().join("\n");
        this.tracker.log({
            type: "code_analysis",
            path: this.norm(rootRel),
            details: { after: out || "(no matches)", toolName: "search_files" },
            status: "executed",
        });
        return out || "(no matches)";
    }

    analyzeCodeBase(rootRel: string): string {
        const rootAbs = this.resolveSafe(rootRel);
        if(!fs.existsSync(rootAbs))
            throw new Error(`analyze_codebase: not found: ${rootRel}`);

        let files = 0;
        let dirs = 0;
        const walk = (dir: string) => {
            for(const ent of fs.readdirSync(dir,{ withFileTypes: true })) {
                const full = path.join(dir, ent.name);
                const relP = path.relative(this.config.codebasePath, full);
                if(this.excluded(relP)) continue;
                if(ent.isDirectory()){
                    dirs++;
                    walk(full);
                } else{
                    files++;
                }
            }
        };
        if(fs.statSync(rootAbs).isDirectory()) walk(rootAbs);
        else files = 1;

        const summary = `files: ${files} | directories: ${dirs}`;

        this.tracker.log({
            type: "code_analysis",
            path: this.norm(rootRel),
            details: { after: summary, toolName: "analyze_codebase" },
            status: "executed",
        });
        return summary;
    }

    queueShell(command: string): string {
        if(!this.config.tools.allowShellExecution)
            throw new Error("shell execution disabled");
        if(!command.trim()) throw new Error("shell command is required");
        this.tracker.log({
            type: "tool_execute",
            path: "shell",
            details: { command, toolName: "execute_shell" },
            status: "pending",
        });
        return `shell queued: ${command}`;
    }

    skillRoots(): string[] {
        const extra =
            process.env.SKILLS_DIRS?.split(/[;]/)
                .map((s) => s.trim())
                .filter(Boolean) ?? [];
        return [
            ...extra,
            path.join(homedir(), ".cursor/skills-cursor"),
            path.join(homedir(), ".claude/skills"),
        ];
    }

    listSkills(): string {
        const lines: string[] = [];
        for(const root of this.skillRoots()) {
            if(!fs.existsSync(root)) continue;
            const walk = (dir: string) => {
                for(const ent of fs.readdirSync(dir, { withFileTypes: true })) {
                    const full = path.join(dir, ent.name);
                    if(ent.isDirectory()) walk(full);
                    else if(ent.name === "SKILL.md") lines.push(full);
                }
            };
            walk(root);
        }
        const out = lines.sort().join("\n");
        this.tracker.log({
            type: "code_analysis",
            path: "skills",
            details: { after: out || "(none)", toolName: "list_skills" },
            status: "executed",
        });
        return out || "(none)";
    }

    readSkill(skillPath: string): string {
        const abs = path.isAbsolute(skillPath)
            ? path.normalize(skillPath)
            : path.normalize(path.resolve(this.config.codebasePath, skillPath));
        const allowed = this.skillRoots().some((root) => {
            const r = path.resolve(root);
            return abs === r || abs.startsWith(r + path.sep);
        });
        if(!allowed) 
            throw new Error ("read_skill: outside skill roots");
        const stat = fs.statSync(abs);
        if(!stat.isFile()) throw new Error("read_skill: not a file");
        this.assertReadableSize(skillPath, stat.size);
        const text = fs.readFileSync(abs, "utf8");
        this.tracker.log({
            type: "code_analysis",
            path: abs,
            details: { after: text, toolName: "read_skill"},
            status: "executed",
        });
        return text;
    }

    applyApprovedFromTracker(): { errors: string[] } {
        const errors: string[] = [];
        const all = [...this.tracker.getActions()];

        for(const a of all.filter(
            (x) => x.type === "folder_create" && x.status === "approved",
        )){
            try {
                fs.mkdirSync(this.resolveSafe(a.path), { recursive: true });
            } catch (e) {
                errors.push(String(e));                
            }
        }

        const fileOps = all
            .filter(
                (a) =>
                    (a.type === "file_create" ||
                     a.type === "file_modify" ||
                     a.type === "file_delete") && 
                     a.status === "approved",
            )
            .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

        const lastByPath = new Map<string, ActionLog>();
        for(const a of fileOps) lastByPath.set(this.norm(a.path), a);

        for(const [p, a] of lastByPath){
            try {
                if(a.type === "file_delete"){
                    fs.rmSync(this.resolveSafe(p), { force: true });
                } else{
                    const target = this.resolveSafe(p);
                    fs.mkdirSync(path.dirname(target), { recursive: true });
                    fs.writeFileSync(target, a.details.after ?? "", "utf-8");
                }
            } catch (e) {
                errors.push(String(e));
            }
        }

        for(const a of all.filter(
            (x) => x.type === "tool_execute" && x.status === "approved",
        )){
            const cmd = a.details.command;
            if(!cmd) continue;
            const r = spawnSync(cmd, {
                shell: true,
                cwd: this.config.codebasePath,
                encoding: "utf8",
                maxBuffer: 16 * 1024 *1024,
                windowsHide: true,
            });
            if(r.error){
                errors.push(`shell failed: ${cmd}: ${r.error.message}`);
            } else if(r.status !== 0){
                errors.push(`shell exit ${r.status}: ${cmd}`);
            }
        }
        return { errors };
    }

    clearStaging(): void{
        this.overlay.clear();
        this.deleted.clear();
    }
}
