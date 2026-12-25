// The agent's model keys (PLAN-AGENT §1): your own in Settings → Agent, and for
// admins the organization's, with the agent's switches and the monthly budget,
// in Settings → Organization. The server never sends a key back, only its last
// four characters.

import type { AgentKeyInput, AgentKeyStatus, AgentKeyView, AgentModelOption, AgentSecretUse, AgentSettingsView } from "@gunk/shared";
import { useState } from "preact/hooks";
import { Api } from "../lib/api";
import { parseList } from "../lib/settings";
import { useMe } from "../lib/me";
import { Button, confirmDialog, Select } from "../ui/kit";
import { Section, useAction, useLoad } from "./common";

/** Settings → Agent: what your agent runs on, and your own key. */
export function Agent() {
  const { data } = useLoad(() => Api.agentKey(), null as AgentKeyStatus | null);
  const [status, setStatus] = useState<AgentKeyStatus | null>(null);
  const me = useMe()!;
  const s = status ?? data;
  if (!s) return <p class="muted">Loading…</p>;
  if (!s.available) {
    return (
      <Section title="Agent">
        {me.admin ? (
          <div class="callout">
            Keys can't be stored until the server has an <code>AGENT_KEY_SECRET</code>.
          </div>
        ) : (
          <p class="muted">The agent isn't set up on this server.</p>
        )}
      </Section>
    );
  }
  return (
    <>
      <Section title="Agent">
        {!s.enabled && <div class="callout">Your organization has turned the agent off.</div>}
        <div class="set-form">
          <div class="set-row">
            <span>Runs on</span>
            <span class="set-value" data-testid="agent-active">
              {runsOn(s)}
            </span>
          </div>
          {s.budget && (
            <div class="set-row">
              <span>This month</span>
              <span class="set-value" data-testid="agent-budget">
                {usd(s.budget.spentUsd)} of {usd(s.budget.limitUsd)}
              </span>
            </div>
          )}
        </div>
      </Section>
      <Section title="Your key">
        <KeyForm
          label="Your key"
          info={s}
          models={s.models}
          defaultModel={s.defaultModel}
          endpoints={s.baseUrlHosts}
          save={async (input) => setStatus(await Api.putAgentKey(input))}
          remove={async () => setStatus(await Api.deleteAgentKey())}
          removeNote={s.orgKeyShared ? "Your agent will run on the organization's key." : "Your agent stops until you add a key again."}
        />
      </Section>
    </>
  );
}

function runsOn(s: AgentKeyStatus): string {
  if (!s.enabled) return "Nothing";
  if (s.active === "user") return "Your key";
  if (s.active === "org") return "The organization's key";
  if (s.orgKeyShared && s.budget && s.budget.spentUsd >= s.budget.limitUsd) return "Nothing: this month's limit is reached";
  return "Nothing yet. Add a key below.";
}

const usd = (n: number) => `$${n.toFixed(2)}`;

/** Settings → Organization, for admins: the agent's switches, the budget, and the org's key. */
export function OrgAgent() {
  const { data } = useLoad(() => Api.agentSettings(), null as AgentSettingsView | null);
  const [view, setView] = useState<AgentSettingsView | null>(null);
  const v = view ?? data;
  if (!v) return null;
  if (!v.available) {
    return (
      <Section title="Agent">
        <div class="callout">
          Keys can't be stored until the server has an <code>AGENT_KEY_SECRET</code>.
        </div>
      </Section>
    );
  }
  return (
    <>
      <AgentSwitches view={v} onSaved={setView} />
      <Section title="Organization key">
        <KeyForm
          label="Organization key"
          info={v.orgKey}
          models={v.models}
          defaultModel={v.defaultModel}
          endpoints={null}
          save={async (input) => setView(await Api.putOrgAgentKey(input))}
          remove={async () => setView(await Api.deleteOrgAgentKey())}
          removeNote="Members without a key of their own lose the agent."
        />
      </Section>
    </>
  );
}

function AgentSwitches({ view, onSaved }: { view: AgentSettingsView; onSaved: (v: AgentSettingsView) => void }) {
  const [enabled, setEnabled] = useState(view.enabled);
  const [orgKeyForAll, setOrgKeyForAll] = useState(view.orgKeyForAll);
  const [budget, setBudget] = useState(view.monthlyBudgetUsd === null ? "" : String(view.monthlyBudgetUsd));
  const [hosts, setHosts] = useState(view.baseUrlHosts.join(", "));
  const [busy, run] = useAction();
  const budgetUsd = budget.trim() === "" ? null : Number(budget);
  const hostList = parseList(hosts);
  const changed =
    enabled !== view.enabled ||
    orgKeyForAll !== view.orgKeyForAll ||
    budgetUsd !== view.monthlyBudgetUsd ||
    hostList.join(",") !== view.baseUrlHosts.join(",");

  const save = (e: Event) => {
    e.preventDefault();
    void run(async () => {
      const v = await Api.patchAgentSettings({ enabled, orgKeyForAll, monthlyBudgetUsd: budgetUsd, baseUrlHosts: hostList });
      setHosts(v.baseUrlHosts.join(", "));
      onSaved(v);
    }, "Saved");
  };

  return (
    <Section title="Agent">
      <form class="set-form" onSubmit={save}>
        <label class="set-row set-check">
          <span />
          <input type="checkbox" class="switch" checked={enabled} onChange={(e) => setEnabled(e.currentTarget.checked)} />
          On for everyone
        </label>
        <label class="set-row set-check">
          <span />
          <input type="checkbox" class="switch" checked={orgKeyForAll} disabled={!enabled} onChange={(e) => setOrgKeyForAll(e.currentTarget.checked)} />
          Members without a key use the organization's
        </label>
        <div class="set-row">
          <span />
          <p class="muted set-note">
            {orgKeyForAll
              ? "They run on the organization's key, so the organization pays for what they use. Set a monthly limit per member to cap it."
              : "Only members with a key of their own have the agent."}
          </p>
        </div>
        {orgKeyForAll && (
          <label class="set-row">
            <span>Monthly limit</span>
            <input
              class="set-money"
              type="number"
              min="0.01"
              step="0.01"
              inputMode="decimal"
              placeholder="None"
              value={budget}
              disabled={!enabled}
              onInput={(e) => setBudget(e.currentTarget.value)}
            />
            <span class="muted">USD per member</span>
          </label>
        )}
        <label class="set-row">
          <span>Endpoints</span>
          <input value={hosts} spellcheck={false} placeholder="None" disabled={!enabled} onInput={(e) => setHosts(e.currentTarget.value)} />
        </label>
        <div class="set-row">
          <span />
          <p class="muted set-note">Hosts members' own keys may use besides Anthropic's, such as a proxy: proxy.example.com</p>
        </div>
        <div class="set-actions">
          <Button type="submit" variant="primary" disabled={busy || !changed}>
            Save
          </Button>
        </div>
      </form>
      <Secrets secrets={view.secrets} />
    </Section>
  );
}

/**
 * Which secret of AGENT_KEY_SECRET seals how many keys: shown once there's a choice to make (a rotation under
 * way, or keys under a secret no longer set), so an old secret is dropped only when it seals none.
 */
function Secrets({ secrets }: { secrets: AgentSecretUse[] }) {
  if (secrets.length < 2) return null;
  return (
    <div class="set-form" data-testid="agent-secrets">
      <div class="set-row set-top">
        <span>Encryption</span>
        <ul class="set-plain">
          {secrets.map((x) => (
            <li key={x.id}>
              {x.position === null ? "A removed secret" : x.position === 1 ? "Secret 1 (new keys)" : `Secret ${x.position}`}
              <span class="muted">
                {" · "}
                {x.keys === 1 ? "1 key" : `${x.keys} keys`}
                {x.position === null && x.keys > 0 ? ", unreadable until entered again" : ""}
                {x.position !== null && x.position > 1 && x.keys === 0 ? ", safe to remove" : ""}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div class="set-row">
        <span />
        <p class="muted set-note">
          Secrets in <code>AGENT_KEY_SECRET</code>, in order. A key moves to secret 1 when it's next used.
        </p>
      </div>
    </div>
  );
}

/** A stored key (…last4, its model and endpoint) with Change and Remove; or the form to set one. */
function KeyForm({ label, info, models, defaultModel, endpoints, save, remove, removeNote }: {
  label: string;
  info: AgentKeyView;
  models: AgentModelOption[];
  defaultModel: string;
  /** Hosts the key may use besides Anthropic's; null: any (the org's key). */
  endpoints: string[] | null;
  save: (input: Partial<AgentKeyInput>) => Promise<void>;
  remove: () => Promise<void>;
  removeNote: string;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, run] = useAction();
  const modelName = (id: string | null) => models.find((m) => m.id === (id ?? defaultModel))?.name ?? id ?? defaultModel;

  if (info.set && !editing) {
    const removeKey = async () => {
      const ok = await confirmDialog({ title: `Remove ${label.toLowerCase()}?`, body: removeNote, confirm: "Remove", danger: true });
      if (ok) await run(remove, "Key removed");
    };
    return (
      <div class="set-form">
        {!info.readable ? (
          <div class="callout" data-testid="agent-key-unreadable">
            This key can't be read: the server's <code>AGENT_KEY_SECRET</code> changed since it was saved. Enter it again.
          </div>
        ) : !info.endpointAllowed ? (
          <div class="callout" data-testid="agent-key-endpoint">
            Your organization doesn't allow this endpoint. Change it to Anthropic's{endpoints?.length ? " or an allowed one" : ""}, with the key again.
          </div>
        ) : null}
        <div class="set-row">
          <span>Key</span>
          <code class="set-value set-secret" data-testid="agent-key-last4">
            …{info.last4}
          </code>
          <Button disabled={busy} onClick={() => setEditing(true)}>
            Change
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => void removeKey()}>
            Remove
          </Button>
        </div>
        <div class="set-row">
          <span>Model</span>
          <span class="set-value">{info.model ? modelName(info.model) : `Default (${modelName(null)})`}</span>
        </div>
        {info.baseUrl && (
          <div class="set-row">
            <span>Endpoint</span>
            <span class="set-value set-secret">{info.baseUrl}</span>
          </div>
        )}
      </div>
    );
  }
  return (
    <EditKey
      label={label}
      info={info}
      models={models}
      endpoints={endpoints}
      modelName={modelName}
      busy={busy}
      onCancel={info.set ? () => setEditing(false) : undefined}
      onSave={(input) =>
        void run(() => save(input), "Saved").then((ok) => ok && setEditing(false))
      }
    />
  );
}

function EditKey({ label, info, models, endpoints, modelName, busy, onCancel, onSave }: {
  label: string;
  info: AgentKeyView;
  models: AgentModelOption[];
  endpoints: string[] | null;
  modelName: (id: string | null) => string;
  busy: boolean;
  onCancel?: () => void;
  onSave: (input: Partial<AgentKeyInput>) => void;
}) {
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState(info.model ?? "");
  const [baseUrl, setBaseUrl] = useState(info.baseUrl ?? "");
  // A key may be kept only while the endpoint stays the same (the server refuses to send it elsewhere), and the
  // server can still read it.
  const keepKey = info.set && info.readable && info.endpointAllowed && baseUrl.trim() === (info.baseUrl ?? "");
  // A member's key goes to Anthropic unless the org allows other hosts.
  const showEndpoint = endpoints === null || endpoints.length > 0 || info.baseUrl !== null;
  const ready = apiKey.trim() !== "" || keepKey;

  const submit = (e: Event) => {
    e.preventDefault();
    onSave({ ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}), baseUrl: baseUrl.trim() || null, model: model || null });
  };

  return (
    <form class="set-form" onSubmit={submit}>
      <label class="set-row">
        <span>Key</span>
        <input
          type="password"
          aria-label={label}
          autoComplete="off"
          spellcheck={false}
          placeholder={keepKey ? `Unchanged (…${info.last4})` : "sk-ant-…"}
          value={apiKey}
          onInput={(e) => setApiKey(e.currentTarget.value)}
        />
      </label>
      <div class="set-row">
        <span>Model</span>
        <Select
          label="Model"
          value={model}
          onChange={setModel}
          options={[{ value: "", label: `Default (${modelName(null)})` }, ...models.map((m) => ({ value: m.id, label: m.name }))]}
        />
      </div>
      {showEndpoint && (
        <label class="set-row">
          <span>Endpoint</span>
          <input
            type="url"
            aria-label="Endpoint"
            spellcheck={false}
            placeholder="https://api.anthropic.com"
            value={baseUrl}
            onInput={(e) => setBaseUrl(e.currentTarget.value)}
          />
        </label>
      )}
      {showEndpoint && endpoints !== null && (
        <div class="set-row">
          <span />
          <p class="muted set-note">
            {endpoints.length ? `Anthropic's, or a URL on ${endpoints.join(", ")}.` : "Only Anthropic's: leave it empty."}
          </p>
        </div>
      )}
      <div class="set-actions">
        <Button type="submit" variant="primary" disabled={busy || !ready}>
          Save
        </Button>
        {onCancel && (
          <Button disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
