// Settings (PLAN-AUTH §4.4), its own chunk: profile, appearance, API tokens, the agent's key
// (PLAN-AGENT §1), teams, and for admins users, invites and the org. Team owners also see invites for their teams.

import { useMe } from "../lib/me";
import { linkClick } from "../lib/router";
import { pickSection, SECTION_ICONS, sections, type SectionId } from "../lib/settings";
import { Agent, OrgAgent } from "../settings/Agent";
import { Appearance } from "../settings/Appearance";
import { Invites } from "../settings/Invites";
import { Org } from "../settings/Org";
import { Profile } from "../settings/Profile";
import { Teams } from "../settings/Teams";
import { Tokens } from "../settings/Tokens";
import { Users } from "../settings/Users";
import { Icon, Logo } from "../ui/icons";
import { UserMenu } from "../ui/UserMenu";

export function Settings({ section }: { section: string | null }) {
  const me = useMe();
  if (!me) return null;
  const all = sections(me);
  const current = pickSection(all, section);

  let body;
  switch (current as SectionId) {
    case "profile":
      body = <Profile />;
      break;
    case "appearance":
      body = <Appearance />;
      break;
    case "tokens":
      body = <Tokens />;
      break;
    case "agent":
      body = <Agent />;
      break;
    case "teams":
      body = <Teams />;
      break;
    case "users":
      body = <Users />;
      break;
    case "invites":
      body = <Invites />;
      break;
    case "org":
      body = (
        <>
          <Org />
          <OrgAgent />
        </>
      );
      break;
  }

  return (
    <div class="dash settings">
      <header class="dash-bar">
        <a class="brand" href="/_/" onClick={(e) => linkClick(e, "/")}>
          <Logo />
          <span>Gunk</span>
        </a>
        <Icon name="crumb" size={14} />
        <span class="crumb crumb-here">Settings</span>
        <div class="spacer" />
        <UserMenu />
      </header>
      <div class="settings-body">
        <nav class="settings-nav" aria-label="Settings">
          {all.map((s) => (
            <a
              href={`/_/settings/${s.id}`}
              class={s.id === current ? "on" : ""}
              aria-current={s.id === current ? "page" : undefined}
              onClick={(e) => linkClick(e, `/settings/${s.id}`)}
            >
              <Icon name={SECTION_ICONS[s.id]} />
              {s.label}
            </a>
          ))}
        </nav>
        <main class="settings-main" key={current}>
          {body}
        </main>
      </div>
    </div>
  );
}
