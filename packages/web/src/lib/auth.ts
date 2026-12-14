// Pure helpers for the sign-in pages (Login, Invite).

import { LIMITS } from "@goop/shared";

/** Where "Continue with GitHub" goes: a top-level navigation, so the trusted CSP is untouched. */
export function githubUrl(opts: { returnTo: string; mode?: "login" | "link"; invite?: string }): string {
  const q = new URLSearchParams({ return: opts.returnTo });
  if (opts.mode) q.set("mode", opts.mode);
  if (opts.invite) q.set("invite", opts.invite);
  return `/api/auth/github?${q}`;
}

/** `?error=` from the GitHub callback. */
export function loginError(code: string | null): string | null {
  switch (code) {
    case null:
    case "":
      return null;
    case "not_invited":
      return "That GitHub account isn't invited here. Ask an admin for an invite link.";
    case "disabled":
      return "This account is disabled.";
    case "state":
      return "GitHub sign-in was interrupted. Try again.";
    default:
      return "Couldn't sign in with GitHub. Try again.";
  }
}

/** The invite code from `location.hash`. */
export function inviteCode(hash: string): string | null {
  const raw = hash.replace(/^#/, "");
  let code: string;
  try {
    code = decodeURIComponent(raw).trim();
  } catch {
    // A stray "%": use it as it is (the server says whether it's a code).
    code = raw.trim();
  }
  return code || null;
}

/** "Too short" style problems with a new password, or null. */
export function passwordProblem(pw: string): string | null {
  if (pw.length < LIMITS.passwordMin) return `At least ${LIMITS.passwordMin} characters.`;
  if (pw.length > LIMITS.passwordMax) return `At most ${LIMITS.passwordMax} characters.`;
  return null;
}
