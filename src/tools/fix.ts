// The edits the Fixer can make. Each one is fixed code; the agent only picks a finding and, for links and
// scripts, proposes a replacement that is checked here before anything is written.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "../types.ts";
import { tail } from "./exec.ts";
import type { RunCommand } from "./exec.ts";
import { readPackageJson, updateType } from "./npm.ts";
import { headLink, isPublicUrl, readmeName } from "./readme.ts";

/** A proposal that breaks a rule. Nothing was changed, and another proposal may be tried. */
export class RefusedFix extends Error {}

export interface EditContext {
  dir: string;
  run: RunCommand;
  fetchFn?: typeof fetch;
}

type Data = { [key: string]: Json };

const PACKAGE_NAME = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;
const STABLE = /^\d+\.\d+\.\d+$/;

function isNewer(from: string, to: string): boolean {
  const a = from.split(/[.-]/).map(Number);
  const b = to.split(".").map(Number);
  const i = b.findIndex((part, at) => part !== a[at]);
  return i !== -1 && (b[i] as number) > (a[i] as number);
}

/** The version a safe bump goes to, or undefined. In 0.x a minor release may break, so only patches count. */
export function safeTarget(data: Data): string | undefined {
  const { current, wanted, latest } = data;
  if (typeof current !== "string") return undefined;
  return [latest, wanted].find((to): to is string => {
    if (typeof to !== "string" || !STABLE.test(to) || !isNewer(current, to)) return false;
    const type = updateType(current, to);
    return type === "patch" || (type === "minor" && !current.startsWith("0."));
  });
}

interface Declared {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

/** npm's save flags that keep the range style the repo already uses. */
function saveFlags(range: string): string[] {
  const style = /^([~^]?)\d+(\.\d+){0,2}$/.exec(range)?.[1];
  if (style === undefined) throw new RefusedFix(`the version range ${range} is not a simple one`);
  return style === "" ? ["--save-exact"] : [`--save-prefix=${style}`];
}

export async function bumpPackage(ctx: EditContext, data: Data): Promise<string> {
  const name = String(data.package);
  const target = safeTarget(data);
  if (!target || !PACKAGE_NAME.test(name)) throw new RefusedFix("not a patch or minor update");
  const pkg = readPackageJson(ctx.dir) as Declared | undefined;
  const range = pkg?.dependencies?.[name] ?? pkg?.devDependencies?.[name];
  if (range === undefined) throw new RefusedFix(`${name} is not a direct dependency`);
  const lock = existsSync(join(ctx.dir, "package-lock.json")) ? [] : ["--no-package-lock"];
  const args = ["install", `${name}@${target}`, ...saveFlags(range), ...lock, "--no-audit", "--no-fund"];
  const result = await ctx.run("npm", args, { cwd: ctx.dir, timeoutMs: 600_000 });
  if (result.code !== 0) throw new Error(`npm install failed: ${tail(result, 300)}`);
  return `${name} ${String(data.current)} → ${target}`;
}

function editReadme(dir: string, edit: (text: string) => string): void {
  const path = join(dir, readmeName(dir) ?? "README.md");
  const before = readFileSync(path, "utf8");
  const after = edit(before);
  if (after === before) throw new RefusedFix("the text to replace is not in the README");
  writeFileSync(path, after);
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const bareHost = (url: string) => new URL(url).hostname.replace(/^www\./, "");

/** Well-known moves that need no judgement. They are only used if the new address answers. */
export function guessLinks(url: string): string[] {
  const guesses = [url.replace(/^http:/, "https:"), url.replace(/\/(blob|tree)\/master\//, "/$1/main/")];
  return guesses.filter((guess) => guess !== url);
}

export async function replaceLink(ctx: EditContext, data: Data, replacement: string): Promise<string> {
  const url = String(data.url);
  if (!isPublicUrl(replacement) || !replacement.startsWith("https://") || /[\s<>"'`]/.test(replacement)) {
    throw new RefusedFix("the replacement must be a public https URL");
  }
  if (replacement === url || bareHost(replacement) !== bareHost(url)) {
    throw new RefusedFix("the replacement must be another page on the same site");
  }
  if (new URL(replacement).pathname === "/") throw new RefusedFix("a home page does not replace a specific page");
  const { state, detail } = await headLink(replacement, ctx.fetchFn ?? fetch);
  if (state !== "alive") throw new RefusedFix(`the replacement does not work (${detail})`);
  // The lookahead keeps a longer URL that merely starts with this one untouched.
  const exact = new RegExp(`${escapeRegExp(url)}(?![\\w/%?#=&-]|\\.\\w)`, "g");
  editReadme(ctx.dir, (text) => text.replace(exact, () => replacement));
  return `${url} → ${replacement}`;
}

const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Scripts whose name is a variant of the missing one, such as type-check for typecheck. */
export function relatedScripts(dir: string, missing: string): string[] {
  const a = plain(missing);
  return Object.keys(readPackageJson(dir)?.scripts ?? {}).filter((name) => {
    const b = plain(name);
    return Math.min(a.length, b.length) >= 3 && (a.includes(b) || b.includes(a));
  });
}

export function renameScript(ctx: EditContext, data: Data, replacement: string): string {
  const missing = String(data.name);
  if (!relatedScripts(ctx.dir, missing).includes(replacement)) {
    throw new RefusedFix(`${replacement} is not a script with a name close to ${missing}`);
  }
  const command = new RegExp(`\\b((?:npm|pnpm|yarn) run )${escapeRegExp(missing)}(?![\\w:-]|\\.\\w)`, "g");
  editReadme(ctx.dir, (text) => text.replace(command, (_all, start: string) => start + replacement));
  return `README: npm run ${missing} → npm run ${replacement}`;
}

export function addEnvExample(ctx: EditContext, data: Data): string {
  const path = join(ctx.dir, ".env.example");
  if (!existsSync(path)) throw new RefusedFix("there is no .env.example to add it to");
  const text = readFileSync(path, "utf8");
  const gap = text === "" || text.endsWith("\n") ? "" : "\n";
  writeFileSync(path, `${text}${gap}${String(data.name)}=\n`);
  return `.env.example: added ${String(data.name)}`;
}

export function documentEnv(ctx: EditContext, data: Data): string {
  const line = `- \`${String(data.name)}\`: see \`.env.example\``;
  editReadme(ctx.dir, (text) => {
    const heading = /^#+ .*environment variables.*$/im.exec(text);
    if (!heading) return `${text.trimEnd()}\n\n## Environment variables\n\n${line}\n`;
    const bodyStart = heading.index + heading[0].length;
    const next = text.slice(bodyStart).search(/^#+ /m);
    const end = next === -1 ? text.length : bodyStart + next;
    const section = text.slice(0, end).trimEnd();
    const join = /\n- [^\n]*$/.test(section) ? "\n" : "\n\n";
    const rest = text.slice(end);
    return `${section}${join}${line}\n${rest ? `\n${rest}` : ""}`;
  });
  return `README: listed ${String(data.name)}`;
}
