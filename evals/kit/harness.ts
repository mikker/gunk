// How each harness is run, given the skill or the MCP server, and how its transcript reads.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ToolCall } from "./score";

export type Mode = "skill" | "mcp";
export type HarnessName = "claude" | "codex" | "pi";

export type RunSetup = {
  work: string; // the empty folder the agent starts in (a real path, to write files into before the run)
  home: string; // a private folder for config the harness reads (real path)
  workIn: string; // the same two as the agent sees them, inside its sandbox (argv and env use these)
  homeIn: string;
  prompt: string;
  model: string;
  mode: Mode;
  skill: string; // SKILL.md text (`gunk --skill`)
  mcpUrl: string;
  token: string;
};

export type Invocation = { argv: string[]; env: Record<string, string> };

export type Harness = {
  modes: Mode[];
  invoke(s: RunSetup): Invocation;
  calls(transcript: string): ToolCall[];
  /** Cost in USD and a final error, when the transcript says. */
  summary(transcript: string): { costUsd: number | null; error: string | null };
};

function lines(transcript: string): Array<Record<string, unknown>> {
  return transcript.split("\n").flatMap((l) => {
    try {
      const v: unknown = JSON.parse(l);
      return v && typeof v === "object" ? [v as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });
}

function put(path: string, text: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}

// Claude Code: `claude -p`. Only project settings load (--setting-sources project), so the user's own skills,
// plugins and CLAUDE.md stay out; the skill is a project skill in .claude/skills/gunk. MCP through --mcp-config.
const claude: Harness = {
  modes: ["skill", "mcp"],
  invoke(s) {
    const argv = [
      "claude", "-p", s.prompt, "--model", s.model, "--setting-sources", "project", "--strict-mcp-config",
      "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions",
    ];
    if (s.mode === "skill") put(join(s.work, ".claude/skills/gunk/SKILL.md"), s.skill);
    else {
      put(join(s.home, "mcp.json"), JSON.stringify({
        mcpServers: { gunk: { type: "http", url: s.mcpUrl, headers: { Authorization: `Bearer ${s.token}` } } },
      }));
      argv.push("--mcp-config", join(s.homeIn, "mcp.json"));
    }
    return { argv, env: {} };
  },
  calls(t) {
    const out: ToolCall[] = [];
    for (const l of lines(t)) {
      if (l.type !== "assistant") continue;
      const content = (l.message as { content?: unknown[] } | undefined)?.content ?? [];
      for (const b of content as Array<{ type?: string; name?: string; input?: unknown }>) {
        if (b.type === "tool_use") out.push({ name: b.name ?? "", input: JSON.stringify(b.input ?? {}) });
      }
    }
    return out;
  },
  summary(t) {
    const r = lines(t).filter((l) => l.type === "result").pop();
    return {
      costUsd: typeof r?.total_cost_usd === "number" ? r.total_cost_usd : null,
      error: r?.is_error ? String(r.result ?? r.subtype ?? "error") : r ? null : "no result",
    };
  },
};

// Codex: `codex exec --json`. HOME points at a private folder so ~/.agents/skills (where a user's own gunk skill
// may live) stays out; CODEX_HOME stays the real one, for auth. The skill goes in the folder's .agents/skills.
// UNTESTED: codex wasn't logged in on the machine these evals were written on.
const codex: Harness = {
  modes: ["skill", "mcp"],
  invoke(s) {
    const argv = [
      "codex", "exec", "--json", "--skip-git-repo-check", "--ephemeral",
      "--dangerously-bypass-approvals-and-sandbox", "-C", s.workIn,
    ];
    if (s.model !== "default") argv.push("-m", s.model);
    if (s.mode === "skill") put(join(s.work, ".agents/skills/gunk/SKILL.md"), s.skill);
    else argv.push("-c", `mcp_servers.gunk.url="${s.mcpUrl}"`, "-c", `mcp_servers.gunk.bearer_token_env_var="GUNK_MCP_TOKEN"`);
    argv.push(s.prompt);
    const home = process.env.CODEX_HOME ?? join(process.env.HOME ?? "", ".codex");
    return { argv, env: { HOME: s.homeIn, CODEX_HOME: home, GUNK_MCP_TOKEN: s.token } };
  },
  calls(t) {
    const out: ToolCall[] = [];
    for (const l of lines(t)) {
      if (l.type !== "item.completed") continue;
      const it = l.item as Record<string, unknown>;
      if (it.type === "command_execution") out.push({ name: "shell", input: String(it.command ?? "") });
      else if (it.type === "mcp_tool_call") out.push({ name: `${it.server}__${it.tool}`, input: JSON.stringify(it.arguments ?? {}) });
      else if (it.type === "file_change") {
        for (const c of (it.changes as Array<{ path: string }>) ?? []) {
          out.push({ name: "file_change", input: c.path.endsWith(".html") ? `<html> ${c.path}` : c.path });
        }
      }
    }
    return out;
  },
  summary(t) {
    const failed = lines(t).find((l) => l.type === "turn.failed" || l.type === "error");
    return { costUsd: null, error: failed ? JSON.stringify(failed).slice(0, 300) : null };
  },
};

// pi: `pi -p --mode json`, with discovery off (skills, context files, extensions, prompt templates) and its config
// folder a private one (PI_CODING_AGENT_DIR), so the user's packages, settings and MCP servers stay out. The skill
// goes in with --skill. MCP: the gunk server in that folder's mcp.json, its tools `direct` (declared to the model
// like built-in tools, as Claude Code and Codex do), not pi's default `codemode`. Provider keys come from the
// environment (OPENAI_API_KEY, ANTHROPIC_API_KEY), which the sandbox passes through.
const pi: Harness = {
  modes: ["skill", "mcp"],
  invoke(s) {
    const argv = [
      "pi", "-p", "--mode", "json", "--no-session", "--no-context-files", "--no-extensions", "--no-skills",
      "--no-prompt-templates", "--no-themes", "--offline", "--model", s.model,
    ];
    if (s.mode === "skill") {
      put(join(s.home, "skills/gunk/SKILL.md"), s.skill);
      argv.push("--no-mcp", "--skill", join(s.homeIn, "skills/gunk"));
    } else {
      argv.push("-e", "builtin:mcp"); // --no-extensions turns the built-in MCP support off too
      put(join(s.home, "pi/mcp.json"), JSON.stringify({
        mcpServers: {
          gunk: { url: s.mcpUrl, headers: { Authorization: "Bearer ${GUNK_MCP_TOKEN}" }, exposure: "direct" },
        },
      }));
    }
    argv.push("--", s.prompt);
    return { argv, env: { PI_CODING_AGENT_DIR: join(s.homeIn, "pi"), PI_TELEMETRY: "0", GUNK_MCP_TOKEN: s.token } };
  },
  calls(t) {
    return lines(t)
      .filter((l) => l.type === "tool_execution_start")
      .map((l) => ({ name: String(l.toolName ?? ""), input: JSON.stringify(l.args ?? {}) }));
  },
  summary(t) {
    // Each assistant message's message_end carries its usage and cost; the last one says how the run ended.
    const msgs = lines(t)
      .filter((l) => l.type === "message_end")
      .map((l) => l.message as { role?: string; usage?: { cost?: { total?: number } }; stopReason?: string; errorMessage?: string })
      .filter((m) => m?.role === "assistant");
    const cost = msgs.reduce((sum, m) => sum + (m.usage?.cost?.total ?? 0), 0);
    const last = msgs.at(-1);
    return {
      costUsd: msgs.length ? cost : null,
      error: !last ? "no reply" : last.stopReason === "error" || last.stopReason === "aborted" ? String(last.errorMessage ?? last.stopReason) : null,
    };
  },
};

export const HARNESSES: Record<HarnessName, Harness> = { claude, codex, pi };
