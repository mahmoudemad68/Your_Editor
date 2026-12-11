"use client";

import { CircleCheck, Clapperboard, Clock3 } from "lucide-react";
import { useEffect } from "react";
import { DEMO_LABEL } from "../contracts/workspace-mode";
import { LanguageToggle } from "./auth-screen";
import { useMessages } from "./i18n";
import { preferenceStore } from "./preferences";
import { productLabel } from "./product-label";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

/**
 * Public product introduction (Figma A/01, 38:17142). The editor picture is an illustrative CSS
 * composition labelled as demo data; it is not a screenshot of a user's media or a live result.
 */
export function WelcomeScreen({ demoEnabled }: { demoEnabled: boolean }) {
  const t = useMessages();
  useEffect(() => preferenceStore.apply(), []);
  return (
    <div className="min-h-screen bg-bg text-text-primary">
      <a
        href="#main-content"
        className="sr-only z-[60] rounded-6 bg-surface-raised px-ui-12 py-ui-8 focus:not-sr-only focus:fixed focus:start-ui-8 focus:top-ui-8"
      >
        {t.shell.skip}
      </a>
      <header className="border-b border-border-default bg-surface">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-ui-8 px-ui-16 py-ui-8 md:px-ui-32">
          <a
            href="/welcome"
            aria-current="page"
            className="inline-flex min-h-ui-36 items-center gap-ui-8 rounded-6 px-ui-4 text-lg font-semibold tracking-tight"
          >
            <Clapperboard
              aria-hidden="true"
              size={22}
              strokeWidth={1.5}
              className="text-status-info-text"
            />
            {productLabel()}
          </a>
          <nav aria-label={t.auth.welcomeLink}>
            <ul className="flex flex-wrap items-center gap-ui-8">
              <li>
                <LanguageToggle />
              </li>
              <li>
                <Button asChild variant="ghost" size="md">
                  <a href="/sign-in">{t.auth.signIn}</a>
                </Button>
              </li>
              <li>
                <Button asChild variant="secondary" size="md">
                  <a href="/sign-up">{t.auth.signUp}</a>
                </Button>
              </li>
            </ul>
          </nav>
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className="outline-none">
        <section
          aria-labelledby="welcome-title"
          className="mx-auto grid max-w-6xl items-center gap-ui-32 px-ui-16 py-ui-48 md:px-ui-32 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]"
        >
          <div className="min-w-0">
            <h1
              id="welcome-title"
              className="text-latin-heading-1 font-bold tracking-tight md:text-latin-display"
            >
              {t.welcome.title}
            </h1>
            <p className="mt-ui-16 max-w-prose text-lg text-text-secondary">{t.welcome.intro}</p>
            <ul className="mt-ui-24 flex flex-wrap gap-ui-12">
              <li>
                <Button asChild variant="primary" size="lg">
                  <a href="/sign-up">{t.welcome.createAccount}</a>
                </Button>
              </li>
              <li>
                <Button asChild variant="secondary" size="lg">
                  <a href="/sign-in">{t.auth.signIn}</a>
                </Button>
              </li>
              {demoEnabled ? (
                <li>
                  <Button asChild variant="ghost" size="lg">
                    <a href="/demo">
                      {t.welcome.exploreDemo}
                      <span className="text-text-secondary">({t.welcome.demoNote})</span>
                    </a>
                  </Button>
                </li>
              ) : null}
            </ul>
          </div>
          <EditorIllustration
            title={t.welcome.illustrationTitle}
            note={t.welcome.illustrationNote}
          />
        </section>
        <section
          aria-labelledby="capabilities-title"
          className="border-t border-border-default bg-surface"
        >
          <h2 id="capabilities-title" className="sr-only">
            {t.welcome.availableTitle} / {t.welcome.laterTitle}
          </h2>
          <div className="mx-auto grid max-w-6xl gap-ui-32 px-ui-16 py-ui-48 md:grid-cols-2 md:px-ui-32">
            <FeatureList
              title={t.welcome.availableTitle}
              items={t.welcome.available}
              tone="success"
              badge={null}
            />
            <FeatureList
              title={t.welcome.laterTitle}
              items={t.welcome.later}
              tone="neutral"
              badge={t.common.comingLater}
            />
          </div>
        </section>
      </main>
      <footer className="border-t border-border-default">
        <p className="mx-auto max-w-6xl px-ui-16 py-ui-24 text-sm text-text-secondary md:px-ui-32">
          {t.welcome.footer}
        </p>
      </footer>
    </div>
  );
}

function FeatureList({
  title,
  items,
  tone,
  badge,
}: {
  title: string;
  items: readonly (readonly string[])[];
  tone: "success" | "neutral";
  badge: string | null;
}) {
  const Icon = tone === "success" ? CircleCheck : Clock3;
  return (
    <div className="min-w-0">
      <h3 className="text-latin-heading-3 font-semibold">{title}</h3>
      <ul className="mt-ui-16 grid gap-ui-12">
        {items.map(([name, description]) => (
          <li
            key={name}
            className="flex gap-ui-12 rounded-8 border border-border-default bg-bg p-ui-12"
          >
            <Icon
              aria-hidden="true"
              size={20}
              strokeWidth={1.5}
              className={
                tone === "success"
                  ? "shrink-0 text-status-success-text"
                  : "shrink-0 text-text-secondary"
              }
            />
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-ui-8 font-semibold">
                {name}
                {badge ? <Badge tone="neutral">{badge}</Badge> : null}
              </p>
              <p className="mt-ui-4 text-sm text-text-secondary">{description}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function EditorIllustration({ title, note }: { title: string; note: string }) {
  const tracks = [
    {
      label: "V1",
      clips: [
        [0, 46],
        [50, 92],
      ],
      tone: "bg-track-video-surface border-track-video-text",
    },
    {
      label: "CC",
      clips: [
        [4, 30],
        [34, 60],
        [64, 88],
      ],
      tone: "bg-track-caption-surface border-track-caption-text",
    },
    { label: "A1", clips: [[0, 92]], tone: "bg-track-audio-surface border-track-audio-text" },
  ];
  return (
    <figure className="m-0 min-w-0 overflow-hidden rounded-12 border border-border-default bg-surface shadow-ui-lg">
      <div className="flex flex-wrap items-center gap-ui-8 border-b border-border-default bg-status-warning-surface px-ui-12 py-ui-4 text-status-warning-text">
        <span className="ui-caption rounded-4 border border-current px-ui-4 font-semibold uppercase">
          Demo
        </span>
        <span className="ui-caption font-semibold">{DEMO_LABEL}</span>
      </div>
      <div aria-hidden="true" className="grid gap-ui-12 p-ui-12">
        <div className="relative aspect-video overflow-hidden rounded-8 bg-[linear-gradient(180deg,#f1c27d_0%,#d99a5b_45%,#6b4a36_100%)]">
          <div className="absolute inset-x-0 bottom-0 h-1/2">
            {[10, 24, 38, 52, 66, 80].map((left, index) => (
              <span
                key={left}
                className="absolute bottom-0 bg-[#3a2a22]"
                style={{
                  left: `${left}%`,
                  width: "8%",
                  height: `${[60, 40, 85, 50, 70, 45][index]}%`,
                }}
              />
            ))}
          </div>
          <span className="absolute inset-x-0 bottom-ui-12 mx-auto w-fit rounded-4 bg-black/70 px-ui-8 py-ui-2 text-sm font-semibold text-white">
            Good morning from Cairo
          </span>
        </div>
        <div className="grid gap-ui-4">
          <div className="timecode flex justify-between text-text-muted">
            <span>00:00</span>
            <span>00:15</span>
            <span>00:30</span>
            <span>00:45</span>
          </div>
          {tracks.map((track) => (
            <div key={track.label} className="flex items-center gap-ui-8">
              <span className="timecode w-ui-24 shrink-0 text-text-secondary">{track.label}</span>
              <div className="relative h-ui-24 flex-1 rounded-4 bg-surface-sunken" dir="ltr">
                {track.clips.map(([start, end]) => (
                  <span
                    key={start}
                    className={`absolute inset-y-ui-2 rounded-4 border ${track.tone}`}
                    style={{ left: `${start}%`, width: `${(end ?? 0) - (start ?? 0)}%` }}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
      <figcaption className="border-t border-border-default px-ui-12 py-ui-8 text-sm text-text-secondary">
        <span className="font-semibold text-text-primary">{title}.</span> {note}
      </figcaption>
    </figure>
  );
}
