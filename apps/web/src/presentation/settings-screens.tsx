"use client";

import {
  Bell,
  CircleAlert,
  Languages,
  LogOut,
  MonitorSmartphone,
  Palette,
  UserRound,
} from "lucide-react";
import type { ReactNode } from "react";
import { localizeAuthMessage, useMessages, usePreferences } from "./i18n";
import type { Language, ThemePreference } from "./preferences";
import { usePreferenceStore } from "./preferences-provider";
import { useSession } from "./session-view";
import { useSignOut } from "./shell";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Radio, RadioGroup } from "./ui/choices";

function Panel({
  id,
  icon: Icon,
  title,
  badge,
  tone = "neutral",
  children,
}: {
  id: string;
  icon: typeof Bell;
  title: string;
  badge?: string;
  tone?: "neutral" | "danger";
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className={
        tone === "danger"
          ? "rounded-12 border border-status-danger-text bg-surface p-ui-20"
          : "rounded-12 border border-border-default bg-surface p-ui-20"
      }
    >
      <h2
        id={id}
        className="flex flex-wrap items-center gap-ui-8 text-latin-heading-3 font-semibold"
      >
        <Icon aria-hidden="true" size={20} strokeWidth={1.5} />
        {title}
        {badge ? <Badge tone="neutral">{badge}</Badge> : null}
      </h2>
      <div className="mt-ui-8 grid gap-ui-12 text-sm text-text-secondary">{children}</div>
    </section>
  );
}

/** Account and session (Figma I/01–I/02). Only the identity the session API returns is shown. */
export function AccountScreen() {
  const t = useMessages();
  const session = useSession();
  const { signingOut, error, signOut } = useSignOut();
  const email = session.status === "authenticated" ? session.user.email : "";
  return (
    <main className="min-w-0 px-ui-16 py-ui-24 md:px-ui-32">
      <div className="grid max-w-3xl gap-ui-16">
        <div>
          <h1 className="text-latin-heading-1 font-bold tracking-tight">{t.account.title}</h1>
          <p className="mt-ui-4 text-text-secondary">{t.account.subtitle}</p>
        </div>
        <Panel id="account-profile" icon={UserRound} title={t.account.profile}>
          <dl className="grid gap-ui-4">
            <dt>{t.account.email}</dt>
            <dd dir="ltr" className="overflow-anywhere text-start font-semibold text-text-primary">
              {email}
            </dd>
          </dl>
          <p>
            <Badge tone="neutral">{t.common.notAvailableYet}</Badge> {t.account.profileUnavailable}
          </p>
        </Panel>
        <Panel id="account-session" icon={MonitorSmartphone} title={t.account.session}>
          <p>{t.account.sessionBody}</p>
          {error ? (
            <div
              role="alert"
              className="flex items-start gap-ui-8 rounded-8 border border-current bg-status-danger-surface p-ui-12 text-status-danger-text"
            >
              <CircleAlert
                aria-hidden="true"
                size={18}
                strokeWidth={1.5}
                className="mt-0.5 shrink-0"
              />
              <span>{localizeAuthMessage(error, t)}</span>
            </div>
          ) : null}
          <div>
            <Button
              variant="secondary"
              size="md"
              icon={<LogOut size={16} strokeWidth={1.5} />}
              loading={signingOut}
              onClick={signOut}
              aria-describedby="account-session"
            >
              {signingOut ? t.shell.signingOut : t.shell.signOut}
            </Button>
          </div>
        </Panel>
        <Panel
          id="account-other"
          icon={MonitorSmartphone}
          title={t.account.otherSessions}
          badge={t.common.notAvailableYet}
        >
          <p>{t.account.otherSessionsBody}</p>
        </Panel>
        <Panel id="account-preferences" icon={Palette} title={t.account.preferences}>
          <p>
            <a
              href="/settings"
              className="font-semibold text-text-primary underline underline-offset-2"
            >
              {t.shell.appearance}
            </a>
          </p>
        </Panel>
        <Panel
          id="account-danger"
          icon={CircleAlert}
          title={t.account.danger}
          badge={t.common.notAvailableYet}
          tone="danger"
        >
          <p>{t.account.dangerBody}</p>
        </Panel>
      </div>
    </main>
  );
}

/** Appearance, language and notifications (Figma I/03). Kept on this device only. */
export function SettingsScreen() {
  const t = useMessages();
  const preferences = usePreferences();
  const preferenceStore = usePreferenceStore();
  const themes: { value: ThemePreference; label: string }[] = [
    { value: "dark", label: t.settings.dark },
    { value: "light", label: t.settings.light },
    { value: "system", label: t.settings.system },
  ];
  const languages: { value: Language; label: string; lang: string; dir: "ltr" | "rtl" }[] = [
    { value: "en", label: t.settings.english, lang: "en", dir: "ltr" },
    { value: "ar", label: t.settings.arabic, lang: "ar", dir: "rtl" },
  ];
  return (
    <main className="min-w-0 px-ui-16 py-ui-24 md:px-ui-32">
      <div className="grid max-w-3xl gap-ui-16">
        <div>
          <h1 className="text-latin-heading-1 font-bold tracking-tight">{t.settings.title}</h1>
          <p className="mt-ui-4 text-text-secondary">{t.settings.subtitle}</p>
        </div>
        <Panel
          id="settings-appearance"
          icon={Palette}
          title={t.settings.appearance}
          badge={t.common.onThisDevice}
        >
          <RadioGroup
            label={t.settings.theme}
            name="theme"
            className="grid gap-ui-8 text-text-primary"
          >
            {themes.map((theme) => (
              <Radio
                key={theme.value}
                value={theme.value}
                label={theme.label}
                checked={preferences.theme === theme.value}
                onChange={() => preferenceStore.setTheme(theme.value)}
              />
            ))}
          </RadioGroup>
          <p>{t.settings.accountSync}</p>
          <div
            aria-hidden="true"
            className="grid gap-ui-8 rounded-8 border border-border-default bg-bg p-ui-12 sm:grid-cols-[minmax(0,1fr)_auto]"
          >
            <div className="rounded-6 bg-surface-raised p-ui-12 text-text-primary">
              <p className="font-semibold">{t.settings.previewTitle}</p>
              <p className="text-text-secondary">{t.settings.previewBody}</p>
            </div>
            <span className="self-center rounded-6 bg-action-default px-ui-12 py-ui-8 font-semibold text-text-on-accent">
              {t.common.save}
            </span>
          </div>
        </Panel>
        <Panel
          id="settings-language"
          icon={Languages}
          title={t.settings.language}
          badge={t.common.onThisDevice}
        >
          <RadioGroup
            label={t.settings.languageLabel}
            name="language"
            className="grid gap-ui-8 text-text-primary"
          >
            {languages.map((language) => (
              <Radio
                key={language.value}
                value={language.value}
                label={
                  <span lang={language.lang} dir={language.dir}>
                    {language.label}
                  </span>
                }
                checked={preferences.language === language.value}
                onChange={() => preferenceStore.setLanguage(language.value)}
              />
            ))}
          </RadioGroup>
          <p>{t.settings.languageNote}</p>
        </Panel>
        <Panel
          id="settings-notifications"
          icon={Bell}
          title={t.settings.notifications}
          badge={t.common.notAvailableYet}
        >
          <p>{t.settings.notificationsBody}</p>
        </Panel>
      </div>
    </main>
  );
}
