// Markdown and HTML for the morning report. Text from repos and models is escaped in both.
import { FIXED_COLUMNS, HUMAN_COLUMNS, REPO_COLUMNS } from "./report.ts";
import type { RepoSection, ReportPage, Row } from "./report.ts";

const NOTHING_FIXED = "Nothing was fixed tonight.";
const NOTHING_OPEN = "Nothing needs you today.";
const NOTHING_WRONG = "Nothing: every step finished on the first try.";
const VERIFIED = "Each change was made on a throwaway branch and kept only after npm test passed. Tests do not prove that README wording is right.";

function md(text: string): string {
  return text.replace(/\s+/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/[\\|[\]`*]/g, "\\$&");
}

function mdTable(columns: string[], rows: Row[]): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [line(columns), line(columns.map(() => "---")), ...rows.map((row) => line(row.cells.map(md)))].join("\n");
}

function mdRepo(repo: RepoSection): string {
  const parts = [`### ${md(repo.repo)}`, `${md(repo.subtitle)}.${repo.note ? ` ${md(repo.note)}` : ""}`, mdTable(REPO_COLUMNS, repo.rows)];
  if (repo.apply) parts.push(`Apply the fixes, in your clone: \`${repo.apply}\``);
  if (repo.pullRequest) parts.push(`Draft PR: ${repo.pullRequest}`);
  return parts.join("\n\n");
}

export function renderMarkdown(page: ReportPage): string {
  const parts = [
    `# Morning report, ${page.date}`,
    page.tldr.map(({ label, text }) => `- **${label}:** ${md(text)}`).join("\n"),
    ...(page.passes.length > 0 ? ["## Across the night", page.passes.map((line) => `- ${md(line)}`).join("\n")] : []),
    "## What was checked",
    ...page.repos.map(mdRepo),
    "## Fixed and verified",
    page.fixed.length > 0 ? `${mdTable(FIXED_COLUMNS, page.fixed)}\n\n${VERIFIED}` : NOTHING_FIXED,
    "## Needs a human",
    page.human.length > 0 ? mdTable(HUMAN_COLUMNS, page.human) : NOTHING_OPEN,
    "## What went wrong in the night",
    page.wrong.length > 0 ? page.wrong.map((line) => `- ${md(line)}`).join("\n") : NOTHING_WRONG,
    `Night Watch, ${page.subtitle}. Full log: \`log.jsonl\`, raw findings: \`findings/\`.`,
  ];
  return `${parts.join("\n\n")}\n`;
}

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const html = (text: string) => text.replace(/[&<>"']/g, (char) => ENTITIES[char] as string);

function htmlTable(columns: string[], rows: Row[], patchLinks = false): string {
  const cell = (text: string, i: number) => {
    const link = patchLinks && i === columns.length - 1;
    return `<td>${link ? `<a href="${html(encodeURI(text))}">${html(text.split("/").at(-1) ?? text)}</a>` : html(text)}</td>`;
  };
  const body = rows.map((row) => `<tr class="${row.tone}">${row.cells.map(cell).join("")}</tr>`).join("\n");
  const head = columns.map((column) => `<th scope="col">${html(column)}</th>`).join("");
  return `<div class="scroll"><table><thead><tr>${head}</tr></thead><tbody>\n${body}\n</tbody></table></div>`;
}

function htmlRepo(repo: RepoSection): string {
  const pr = repo.pullRequest;
  return `<section class="repo">
<h3>${html(repo.repo)} <small>${html(repo.subtitle)}</small></h3>
${repo.note ? `<p>${html(repo.note)}</p>` : ""}
${htmlTable(REPO_COLUMNS, repo.rows)}
${repo.apply ? `<p class="apply">Apply the fixes, in your clone: <code>${html(repo.apply)}</code></p>` : ""}
${pr?.startsWith("https://") ? `<p><a href="${html(pr)}">Draft pull request</a></p>` : ""}
</section>`;
}

const CSS = `
:root { color-scheme: light dark; --bg: #fbfaf7; --ink: #1f2430; --dim: #666c7a; --line: #dddcd5; --card: #fff;
  --good: #1d7a4c; --warn: #9a6200; --bad: #b3261e; --link: #2456a6; }
@media (prefers-color-scheme: dark) { :root { --bg: #14171f; --ink: #e6e7ea; --dim: #9aa1b0; --line: #2d3240; --card: #1b1f2a;
  --good: #63c896; --warn: #e2ad55; --bad: #f28b82; --link: #8ab4f8; } }
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 880px; padding: 32px 20px; background: var(--bg); color: var(--ink);
  font: 15px/1.5 system-ui, sans-serif; }
h1 { font-size: 26px; margin: 0; } h2 { font-size: 18px; margin: 32px 0 8px; } h3 { font-size: 16px; margin: 20px 0 4px; }
p { margin: 4px 0 8px; } small, footer, .sub, .apply { color: var(--dim); font-weight: 400; } a { color: var(--link); }
.tldr { margin: 18px 0; padding: 14px 18px; background: var(--card); border: 1px solid var(--line); border-radius: 8px; }
.tldr p { margin: 3px 0; }
.scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th { text-align: left; color: var(--dim); font-weight: 500; }
th, td { padding: 6px 12px 6px 0; border-bottom: 1px solid var(--line); vertical-align: top; overflow-wrap: break-word; }
td:first-child { white-space: nowrap; font-weight: 600; }
.good td:first-child { color: var(--good); } .warn td:first-child { color: var(--warn); } .bad td:first-child { color: var(--bad); }
code { font-size: 13px; overflow-wrap: anywhere; } ul { margin: 4px 0; padding-left: 20px; } footer { margin-top: 28px; font-size: 13px; }
@media print { body { padding: 0; font-size: 12px; } table { font-size: 11px; } h2 { margin-top: 16px; } .repo { break-inside: avoid; } }
`;

const htmlList = (lines: string[]) => `<ul>\n${lines.map((line) => `<li>${html(line)}</li>`).join("\n")}\n</ul>`;

export function renderHtml(page: ReportPage): string {
  const passes = page.passes.length > 0 ? `<h2>Across the night</h2>\n${htmlList(page.passes)}` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Morning report, ${html(page.date)}</title>
<style>${CSS}</style>
</head>
<body>
<h1>Morning report</h1>
<p class="sub">${html(page.date)}</p>
<div class="tldr">
${page.tldr.map(({ label, text }) => `<p><strong>${html(label)}:</strong> ${html(text)}</p>`).join("\n")}
</div>
${passes}
<h2>What was checked</h2>
${page.repos.map(htmlRepo).join("\n")}
<h2>Fixed and verified</h2>
${page.fixed.length > 0 ? `${htmlTable(FIXED_COLUMNS, page.fixed, true)}\n<p class="sub">${VERIFIED}</p>` : `<p>${NOTHING_FIXED}</p>`}
<h2>Needs a human</h2>
${page.human.length > 0 ? htmlTable(HUMAN_COLUMNS, page.human) : `<p>${NOTHING_OPEN}</p>`}
<h2>What went wrong in the night</h2>
${page.wrong.length > 0 ? htmlList(page.wrong) : `<p>${NOTHING_WRONG}</p>`}
<footer>Night Watch, ${html(page.subtitle)}. <a href="log.jsonl">Full log</a></footer>
</body>
</html>
`;
}
