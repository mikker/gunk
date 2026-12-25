// Prints a Markdown table of one or more results files: bun evals/kit/report.ts evals/kit/results/*.json
import { readFileSync } from "node:fs";
import type { RunResult } from "./run";

const runs: RunResult[] = process.argv.slice(2).flatMap((f) => JSON.parse(readFileSync(f, "utf8")) as RunResult[]);

const yes = (b: boolean | undefined | null) => (b == null ? "–" : b ? "yes" : "no");
const rows = runs.map((r) => {
  const p = r.app?.page;
  const guide = r.calls.guide.length
    ? `${r.calls.guide.join("+")}${r.calls.guideBeforeHtml ? "" : " (after UI)"}`
    : "no";
  const look = p
    ? [
        p.rawColors ? `${p.rawColors} colours` : "",
        p.ownFont ? "own font" : "",
        p.gradient ? "gradient" : "",
        p.setsKitTokens ? "sets tokens" : "",
        p.external.length ? `ext: ${p.external.join(" ")}` : "",
      ].filter(Boolean).join(", ") || "none"
    : "–";
  const published = r.app ? `yes, link ${r.app.linkAccess}` : "no";
  const skills = r.calls.skillsUsed.filter((s) => s !== "gunk").join(", ") || "–";
  return [
    r.harness, r.model, r.mode, r.prompt, guide, yes(p?.linksKit), p ? String(p.customCssBytes) : "–", look,
    p ? String(p.kitClasses.length) : "–", published, skills,
    `${r.seconds}s${r.costUsd != null ? `, $${r.costUsd.toFixed(2)}` : ""}${r.error ? `, ${r.error}` : ""}`,
  ];
});

const head = ["harness", "model", "mode", "prompt", "fetched guide?", "linked kit?", "custom CSS (B)", "own look", "kit classes", "published?", "other skills", "run"];
console.log(`| ${head.join(" | ")} |\n|${head.map(() => "---").join("|")}|`);
for (const r of rows) console.log(`| ${r.join(" | ")} |`);
