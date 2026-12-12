#!/usr/bin/env node
// Claude Code PreToolUse hook (Bash), registered in .claude/settings.json: refuses a git command that
// writes individual files back from git or settles a conflict by taking one side -- `git checkout
// --ours|--theirs <file>`, `git checkout [<ref>] -- <file>`, `git checkout <ref> <file>`, `git checkout
// .`, `git checkout -p`, `git restore`, `git checkout-index` and `git show <ref>:<file> > <file>`
// (#8889). Agents' rules forbid all of them: a conflict is settled by editing the file so it keeps both
// intents, and a generated or record file by rerunning its generator or test after the merge. Whole-branch
// checkouts (`git checkout <branch>`, `-b`, `--detach`, `git switch`) stay allowed. The hook runs only in
// Claude Code sessions, so the owner's own shell is untouched. Any failure exits 0 silently (allow).
//
//   echo '{"tool_name":"Bash","tool_input":{"command":"git checkout --ours a.ts"}}' | node tools/claude-no-file-checkout.mjs
import { statSync } from "node:fs";
import { resolve } from "node:path";

import { deny, runHook } from "./claude-hook.mjs";

// git options before the subcommand that take a separate argument
const GIT_OPTION_WITH_ARG = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);
// git checkout options that take a separate argument
const CHECKOUT_OPTION_WITH_ARG = new Set(["-b", "-B", "--orphan", "--conflict", "--pathspec-from-file"]);

/**
 * The subcommand of one command's words, the words after it and its `-C` directory, or null when it is
 * not git.
 * @param words - One command's words.
 * @returns The subcommand, its arguments and directory, or null.
 */
function gitCommand(words) {
    if (words[0] !== "git") {
        return null;
    }
    let at = 1;
    let dir = ".";
    while (words[at]?.startsWith("-")) {
        if (words[at] === "-C" && words[at + 1]) {
            dir = resolve(dir, words[at + 1]);
        }
        at += GIT_OPTION_WITH_ARG.has(words[at]) ? 2 : 1;
    }
    return words[at] ? { name: words[at], args: words.slice(at + 1), dir } : null;
}

/**
 * Whether a path names an existing file (not a directory).
 * @param path - The path.
 * @returns True for a file.
 */
function isFile(path) {
    try {
        return statSync(path).isFile();
    } catch {
        return false;
    }
}

/**
 * Why a `git checkout` argument list writes individual files, or null for a whole-branch checkout.
 * @param args - The words after `checkout`.
 * @param dir - The directory git runs in, for telling `git checkout <file>` from `git checkout <branch>`.
 * @returns A short description, or null.
 */
function checkoutOfFiles(args, dir) {
    if (args.some((arg) => arg === "--ours" || arg === "--theirs")) {
        return "git checkout --ours/--theirs takes one side of a conflict";
    }
    if (args.includes("--") || args.some((arg) => arg.startsWith("--pathspec-from-file"))) {
        return "git checkout -- <file> writes files back from git";
    }
    if (args.some((arg) => arg === "-p" || arg === "--patch")) {
        return "git checkout --patch writes files back from git";
    }
    const positional = [];
    for (let at = 0; at < args.length; at++) {
        if (CHECKOUT_OPTION_WITH_ARG.has(args[at])) {
            at++;
        } else if (!args[at].startsWith("-")) {
            positional.push(args[at]);
        }
    }
    // `-b <new> <start>` names a start point, not a file
    const branchStart = args.some((arg) => CHECKOUT_OPTION_WITH_ARG.has(arg)) ? 1 : 0;
    if (positional.length > 1 + branchStart || positional.includes(".")) {
        return "git checkout <ref> <file> writes files back from git";
    }
    // ponytail: a lone argument that is an existing file is taken as a file, even if a branch shares its name
    if (positional.length === 1 && !branchStart && isFile(resolve(dir, positional[0]))) {
        return "git checkout <file> writes a file back from git";
    }
    return null;
}

/**
 * Whether a `git show <ref>:<path>` is redirected onto that same path.
 * @param args - The words after `show`.
 * @param segment - The whole command text, for its redirect.
 * @returns True when the blob overwrites its own file.
 */
function showOverFile(args, segment) {
    const target = />\s*(\S+)/.exec(segment)?.[1];
    if (!target) {
        return false;
    }
    const clean = target.replace(/^\.\//, "");
    return args.some((arg) => {
        const path = /^[^:\s>]*:(?:[0-3]:)?(.+)$/.exec(arg)?.[1]?.replace(/^\.\//, "");
        return (
            path !== undefined &&
            path !== "" &&
            (path === clean || path.endsWith(`/${clean}`) || clean.endsWith(`/${path}`))
        );
    });
}

/**
 * Why a Bash call writes individual files back from git, or null when it does not.
 * @param input - The hook's input: tool_name, tool_input and cwd.
 * @returns A short description, or null.
 */
export function fileCheckoutIn(input) {
    const { tool_name: tool, tool_input: args, cwd } = input ?? {};
    const command = args?.command;
    if (tool !== "Bash" || typeof command !== "string") {
        return null;
    }
    // `>` stays inside a segment so `git show a:b > b` keeps its redirect
    for (const segment of command.split(/&&|\|\||[;&|\n(){}]/)) {
        const words = segment
            .split(">")[0]
            .trim()
            .split(/\s+/)
            .map((word) => word.replaceAll(/["']/g, ""));
        while (["do", "then", "else", "!"].includes(words[0])) {
            words.shift();
        }
        const git = gitCommand(words);
        if (!git) {
            continue;
        }
        if (git.name === "checkout") {
            const why = checkoutOfFiles(git.args, resolve(cwd ?? process.cwd(), git.dir));
            if (why) {
                return why;
            }
        } else if (git.name === "restore") {
            return "git restore writes files back from git";
        } else if (git.name === "checkout-index") {
            return "git checkout-index writes files back from the index";
        } else if (git.name === "show" && showOverFile(git.args, segment)) {
            return "git show <ref>:<file> > <file> writes a file back from git";
        }
    }
    return null;
}

/**
 * The hook's stdout for one input: a PreToolUse deny, or "" to allow.
 * @param input - The hook's input.
 * @returns The JSON decision, or "".
 */
export function respond(input) {
    const why = fileCheckoutIn(input);
    if (!why) {
        return "";
    }
    return deny(
        `Refused: ${why}. Never check out, restore or take one side of individual files. Settle a ` +
            "conflict by editing the file so it keeps both intents; for a generated or record file, rerun " +
            "its generator or test after the merge. If a run rewrote a tracked file you did not mean to " +
            "change, leave it uncommitted and say so in your report. Whole-branch checkouts " +
            "(git checkout <branch>, git switch) are allowed.",
    );
}

runHook(import.meta.url, respond);
