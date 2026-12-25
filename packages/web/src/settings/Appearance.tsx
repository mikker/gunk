// Appearance: the dashboard's accent and theme. Saved on the user, so every
// device they sign in on follows; applied the moment it's picked. Artifacts
// keep the kit's defaults, and nobody else sees it.

import { ACCENTS, type Accent, type Appearance as Look, parseAppearance, type Theme } from "@gunk/shared";
import { useRef, useState } from "preact/hooks";
import { Api } from "../lib/api";
import { applyAppearance, readCached, writeCached } from "../lib/appearance";
import { getMe, setMe, useMe } from "../lib/me";
import { Segmented, toastError } from "../ui/kit";
import { Section } from "./common";

const THEME_OPTIONS: { value: Theme; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const name = (a: Accent) => a[0]!.toUpperCase() + a.slice(1);

export function Appearance() {
  const me = useMe()!;
  const [look, setLook] = useState<Look>(() => me.user?.appearance ?? readCached());
  const seq = useRef(0);

  const choose = (next: Look) => {
    const clean = parseAppearance(next) ?? {};
    setLook(clean);
    writeCached(clean);
    applyAppearance(clean);
    // Only the last pick's answer updates the session, so a slow earlier one can't put its look back.
    const n = ++seq.current;
    Api.patchMe({ appearance: clean }).then(({ user }) => {
      const now = getMe();
      if (n === seq.current && now) setMe({ ...now, user });
    }, toastError);
  };

  return (
    <Section title="Appearance">
      <div class="set-form">
        <div class="set-row">
          <span id="accent-label">Accent</span>
          <div class="swatches" role="radiogroup" aria-labelledby="accent-label">
            {[undefined, ...ACCENTS].map((accent) => (
              <input
                type="radio"
                name="accent"
                data-accent={accent}
                aria-label={accent ? name(accent) : "Monochrome"}
                title={accent ? name(accent) : "Monochrome"}
                checked={look.accent === accent}
                onChange={() => choose({ ...look, accent })}
              />
            ))}
          </div>
        </div>
        <div class="set-row">
          <span>Theme</span>
          <Segmented label="Theme" value={look.theme ?? "system"} options={THEME_OPTIONS} onChange={(theme) => choose({ ...look, theme })} />
        </div>
      </div>
    </Section>
  );
}
