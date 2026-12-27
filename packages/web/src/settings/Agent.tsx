// Settings → Agent (PLAN-AGENT §1): your own model key, and for admins the
// organization's (which members without a key of their own run on) and the
// switch that turns the agent off. The server never sends a key back, only its
// last four characters.

import type { AgentKeyInput, AgentKeyStatus, AgentKeyView, AgentModelOption, AgentSettingsView } from "@gunk/shared";
import { useState } from "preact/hooks";
import { Api } from "../lib/api";
import { useMe } from "../lib/me";
import { Button, confirmDialog, Select } from "../ui/kit";
import { Section, useAction, useLoad } from "./common";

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
  // What the org's settings change about your own status.
  const refresh = async () => setStatus(await Api.agentKey());
  return (
    <>
      <Section title="Agent">
        {!s.enabled && !me.admin && <div class="callout">Your organization has turned the agent off.</div>}
        <div class="set-form">
          <div class="set-row">
            <span>Runs on</span>
            <span class="set-value" data-testid="agent-active">
              {runsOn(s)}
            </span>
          </div>
        </div>
      </Section>
      <Section title="Your key">
        <KeyForm
          label="Your key"
          info={s}
          models={s.models}
          defaultModel={s.defaultModel}
          endpoint={false}
          save={async (input) => setStatus(await Api.putAgentKey(input))}
          remove={async () => setStatus(await Api.deleteAgentKey())}
          removeNote={s.orgKeyShared ? "Your agent will run on the organization's key." : "Your agent stops until you add a key again."}
        />
      </Section>
      {me.admin && <OrgAgent onChange={refresh} />}
    </>
  );
}

function runsOn(s: AgentKeyStatus): string {
  if (!s.enabled) return "Nothing: the agent is off";
  if (s.active === "user") return "Your key";
  if (s.active === "org") return "The organization's key";
  return "Nothing yet. Add a key below.";
}

/** For admins: the organization's key, and the agent on or off for everyone. */
function OrgAgent({ onChange }: { onChange: () => Promise<void> }) {
  const { data } = useLoad(() => Api.agentSettings(), null as AgentSettingsView | null);
  const [view, setView] = useState<AgentSettingsView | null>(null);
  // The switch as clicked, until the server answers.
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, run] = useAction();
  const v = view ?? data;
  if (!v) return null;
  const saved = async (next: AgentSettingsView) => {
    setView(next);
    await onChange();
  };
  return (
    <Section title="Organization key">
      <p class="muted set-note">Members without a key of their own use this one.</p>
      <KeyForm
        label="Organization key"
        info={v.orgKey}
        models={v.models}
        defaultModel={v.defaultModel}
        endpoint
        save={async (input) => saved(await Api.putOrgAgentKey(input))}
        remove={async () => saved(await Api.deleteOrgAgentKey())}
        removeNote="Members without a key of their own lose the agent."
      />
      <div class="set-form">
        <label class="set-row set-check">
          <span />
          <input
            type="checkbox"
            class="switch"
            checked={enabled ?? v.enabled}
            disabled={busy}
            onChange={(e) => {
              const on = e.currentTarget.checked;
              setEnabled(on);
              void run(async () => saved(await Api.patchAgentSettings({ enabled: on })), on ? "Agent on" : "Agent off").then(() => setEnabled(null));
            }}
          />
          Agent on for everyone
        </label>
      </div>
    </Section>
  );
}

/** A stored key (…last4, its model and endpoint) with Change and Remove; or the form to set one. */
function KeyForm({ label, info, models, defaultModel, endpoint, save, remove, removeNote }: {
  label: string;
  info: AgentKeyView;
  models: AgentModelOption[];
  defaultModel: string;
  /** Whether the key may name its own endpoint (the org's); a member's goes to Anthropic. */
  endpoint: boolean;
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
            This key is for another endpoint, which the agent no longer uses. Add an Anthropic key.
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
      endpoint={endpoint}
      modelName={modelName}
      busy={busy}
      onCancel={info.set ? () => setEditing(false) : undefined}
      onSave={(input) =>
        void run(() => save(input), "Saved").then((ok) => ok && setEditing(false))
      }
    />
  );
}

function EditKey({ label, info, models, endpoint, modelName, busy, onCancel, onSave }: {
  label: string;
  info: AgentKeyView;
  models: AgentModelOption[];
  endpoint: boolean;
  modelName: (id: string | null) => string;
  busy: boolean;
  onCancel?: () => void;
  onSave: (input: Partial<AgentKeyInput>) => void;
}) {
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState(info.model ?? "");
  const [baseUrl, setBaseUrl] = useState(endpoint ? (info.baseUrl ?? "") : "");
  // A key may be kept only while the endpoint stays the same (the server refuses to send it elsewhere), and the
  // server can still read it.
  const keepKey = info.set && info.readable && info.endpointAllowed && baseUrl.trim() === (info.baseUrl ?? "");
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
      {endpoint && (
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
