"use client";

import { CircleAlert, Clapperboard, Eye, EyeOff, Info } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { credentialErrors, safeReturnTo } from "./auth-validation";
import { cn } from "./cn";
import { localizeAuthMessage, useMessages } from "./i18n";
import { preferenceStore } from "./preferences";
import { sessionClient, type SessionClient } from "./session-client";
import { productLabel } from "./product-label";
import { Button } from "./ui/button";

const fieldClass =
  "ui-body mt-ui-4 block min-h-ui-44 w-full min-w-0 rounded-6 border border-border-strong bg-surface-sunken px-ui-12 text-start text-text-primary aria-invalid:border-status-danger-text";

/** Compact language switch for public pages; the choice is kept on this device. */
export function LanguageToggle() {
  const t = useMessages();
  const next = t.language === "ar" ? "en" : "ar";
  return (
    <Button
      variant="ghost"
      size="md"
      lang={next}
      dir={next === "ar" ? "rtl" : "ltr"}
      aria-label={
        next === "ar" ? "العربية — تغيير لغة الواجهة" : "English — change interface language"
      }
      onClick={() => preferenceStore.setLanguage(next)}
    >
      {next === "ar" ? "العربية" : "English"}
    </Button>
  );
}

/**
 * Shared public/auth layout (Figma A/02–A/18): brand and language switch, the form column, and
 * an illustrative still beside it on wide screens. The still is decorative CSS, never user media.
 */
export function AuthLayout({ children }: { children: ReactNode }) {
  const t = useMessages();
  useEffect(() => preferenceStore.apply(), []);
  return (
    <div className="grid min-h-screen bg-bg text-text-primary lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col">
        <header className="flex flex-wrap items-center justify-between gap-ui-8 px-ui-16 py-ui-12 md:px-ui-32">
          <a
            href="/welcome"
            className="inline-flex min-h-ui-36 items-center gap-ui-8 rounded-6 px-ui-4 text-lg font-semibold tracking-tight"
          >
            <Clapperboard
              aria-hidden="true"
              size={22}
              strokeWidth={1.5}
              className="text-status-info-text"
            />
            <span>{productLabel()}</span>
            <span className="sr-only"> — {t.auth.welcomeLink}</span>
          </a>
          <LanguageToggle />
        </header>
        <main className="flex flex-1 items-start justify-center px-ui-16 pb-ui-48 pt-ui-16 md:items-center md:px-ui-32">
          {children}
        </main>
      </div>
      <aside
        aria-label={t.auth.illustrationLabel}
        className="relative hidden min-h-full overflow-hidden border-s border-border-default bg-surface-sunken lg:block"
      >
        <AuthIllustration caption={t.auth.illustrationCaption} />
      </aside>
    </div>
  );
}

function AuthIllustration({ caption }: { caption: string }) {
  return (
    <figure className="absolute inset-0 m-0 flex flex-col justify-end">
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[linear-gradient(180deg,#f1c27d_0%,#d99a5b_38%,#8a5a3c_64%,#2b2420_100%)] opacity-90"
      />
      <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-1/2">
        {[12, 22, 30, 41, 50, 58, 67, 76, 86].map((left, index) => (
          <span
            key={left}
            className="absolute bottom-0 bg-[#3a2a22]"
            style={{
              left: `${left}%`,
              width: `${index % 3 === 0 ? 4 : 7}%`,
              height: `${[62, 38, 48, 80, 34, 56, 44, 70, 40][index]}%`,
            }}
          />
        ))}
      </div>
      <figcaption className="relative m-ui-24 w-fit rounded-8 bg-surface/90 px-ui-12 py-ui-8 text-sm text-text-primary shadow-ui-md">
        {caption}
      </figcaption>
    </figure>
  );
}

function Notice({
  tone,
  title,
  children,
}: {
  tone: "info" | "error";
  title?: string;
  children: ReactNode;
}) {
  const Icon = tone === "error" ? CircleAlert : Info;
  return (
    <div
      className={cn(
        "flex items-start gap-ui-8 rounded-8 border border-current p-ui-12 text-sm",
        tone === "error"
          ? "bg-status-danger-surface text-status-danger-text"
          : "bg-status-info-surface text-status-info-text",
      )}
    >
      <Icon aria-hidden="true" size={18} strokeWidth={1.5} className="mt-0.5 shrink-0" />
      <div className="min-w-0">
        {title ? <p className="font-semibold">{title}</p> : null}
        {children}
      </div>
    </div>
  );
}

function returnParam(): string | null {
  return typeof window === "undefined"
    ? null
    : new URLSearchParams(window.location.search).get("returnTo");
}

/**
 * The validated page a protected route sent the visitor from, or null. `/` is treated as no
 * return target: ProtectedSession also sends a first-time visitor of the dashboard there, so it is
 * not evidence that a session existed. Post-authentication navigation still uses
 * `safeReturnTo(returnParam())` unchanged; this only decides the notice and the switch links.
 */
export function returnTarget(raw: string | null): string | null {
  if (raw === null) return null;
  const target = safeReturnTo(raw);
  return new URL(target, "https://internal.invalid").pathname === "/" ? null : target;
}

export function AuthScreen({
  mode,
  client = sessionClient,
  navigate = (path) => window.location.assign(path),
}: {
  mode: "login" | "register";
  client?: SessionClient;
  navigate?: (path: string) => void;
}) {
  const t = useMessages();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const registering = mode === "register";
  const title = registering ? t.auth.signUpTitle : t.auth.signInTitle;
  const action = registering ? t.auth.signUp : t.auth.signIn;

  useEffect(() => {
    // Only a validated deep link from a protected page is evidence of an ended session.
    setTarget(returnTarget(returnParam()));
  }, []);

  function switchHref(path: "/sign-in" | "/sign-up"): string {
    return target === null ? path : `${path}?returnTo=${encodeURIComponent(target)}`;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const validation = credentialErrors(email, password);
    setErrors(validation);
    setError(null);
    if (Object.keys(validation).length) {
      document.getElementById(validation.email ? "auth-email" : "auth-password")?.focus();
      return;
    }
    setPending(true);
    const message = await client.authenticate(mode, email, password);
    setPending(false);
    if (message !== null) {
      setError(message);
      return;
    }
    navigate(safeReturnTo(returnParam()));
  }

  const exists = error !== null && registering && error === sessionMessages.exists;

  return (
    <AuthLayout>
      <section className="w-full max-w-md min-w-0" aria-labelledby="auth-title">
        <h1 id="auth-title" className="text-latin-heading-1 font-bold tracking-tight">
          {title}
        </h1>
        <p className="mt-ui-8 text-text-secondary">
          {registering ? t.auth.signUpIntro : t.auth.signInIntro}
        </p>
        {target !== null && !registering ? (
          <div className="mt-ui-16">
            <Notice tone="info" title={t.auth.expiredTitle}>
              <p>{t.auth.expiredBody}</p>
            </Notice>
          </div>
        ) : null}
        <form
          className="mt-ui-24 grid gap-ui-16"
          onSubmit={(event) => void submit(event)}
          noValidate
          aria-busy={pending}
        >
          <div>
            <label htmlFor="auth-email" className="ui-label block">
              {t.auth.email}
            </label>
            <input
              id="auth-email"
              name="email"
              type="email"
              dir="ltr"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="next"
              required
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              aria-invalid={Boolean(errors.email)}
              aria-describedby={errors.email ? "email-error" : undefined}
              className={fieldClass}
            />
            {errors.email ? (
              <p
                id="email-error"
                role="alert"
                className="ui-caption mt-ui-4 text-status-danger-text"
              >
                {t.auth.emailInvalid}
              </p>
            ) : null}
          </div>
          <div>
            <div className="flex items-end justify-between gap-ui-8">
              <label htmlFor="auth-password" className="ui-label block">
                {t.auth.password}
              </label>
              {registering ? null : (
                <a
                  href="/recovery"
                  className="ui-caption rounded-4 py-ui-4 underline underline-offset-2"
                >
                  {t.auth.forgot}
                </a>
              )}
            </div>
            <div className="relative">
              <input
                id="auth-password"
                name="password"
                type={showPassword ? "text" : "password"}
                dir="ltr"
                autoComplete={registering ? "new-password" : "current-password"}
                enterKeyHint="done"
                required
                minLength={12}
                maxLength={200}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-invalid={Boolean(errors.password)}
                aria-describedby={errors.password ? "password-error" : "password-help"}
                className={cn(fieldClass, "pe-ui-48")}
              />
              <button
                type="button"
                aria-label={t.auth.showPassword}
                aria-pressed={showPassword}
                aria-controls="auth-password"
                onClick={() => setShowPassword((value) => !value)}
                className="absolute end-ui-4 top-1/2 mt-ui-2 grid size-ui-36 -translate-y-1/2 place-items-center rounded-6 text-text-secondary hover:bg-action-neutral-hover hover:text-text-primary"
              >
                {showPassword ? (
                  <EyeOff aria-hidden="true" size={18} strokeWidth={1.5} />
                ) : (
                  <Eye aria-hidden="true" size={18} strokeWidth={1.5} />
                )}
              </button>
            </div>
            <p id="password-help" className="ui-caption mt-ui-4 text-text-secondary">
              {t.auth.passwordHelp}
            </p>
            {errors.password ? (
              <p
                id="password-error"
                role="alert"
                className="ui-caption mt-ui-4 text-status-danger-text"
              >
                {t.auth.passwordInvalid}
              </p>
            ) : null}
          </div>
          {error ? (
            <div className="grid gap-ui-8">
              <div
                role="alert"
                className="flex items-start gap-ui-8 rounded-8 border border-current bg-status-danger-surface p-ui-12 text-sm text-status-danger-text"
              >
                <CircleAlert
                  aria-hidden="true"
                  size={18}
                  strokeWidth={1.5}
                  className="mt-0.5 shrink-0"
                />
                <span className="min-w-0">{localizeAuthMessage(error, t)}</span>
              </div>
              {exists ? (
                <a
                  href={switchHref("/sign-in")}
                  className="ui-label w-fit rounded-4 py-ui-4 underline underline-offset-2"
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                    event.preventDefault();
                    navigate(event.currentTarget.pathname + event.currentTarget.search);
                  }}
                >
                  {t.auth.signInInstead}
                </a>
              ) : null}
            </div>
          ) : null}
          <Button type="submit" variant="primary" size="lg" className="w-full" loading={pending}>
            {pending ? t.auth.pending : action}
          </Button>
        </form>
        <p className="mt-ui-24 text-sm">
          <a
            className="rounded-4 py-ui-4 underline underline-offset-2"
            href={switchHref(registering ? "/sign-in" : "/sign-up")}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
              event.preventDefault();
              navigate(event.currentTarget.pathname + event.currentTarget.search);
            }}
          >
            {registering ? t.auth.toSignIn : t.auth.toSignUp}
          </a>
        </p>
      </section>
    </AuthLayout>
  );
}

const sessionMessages = {
  exists: "An account with that email already exists. Sign in instead.",
};

/** Account recovery is not supported by the API; this page says so (Figma A/11). */
export function RecoveryScreen() {
  const t = useMessages();
  return (
    <AuthLayout>
      <section className="w-full max-w-md min-w-0" aria-labelledby="recovery-title">
        <h1 id="recovery-title" className="text-latin-heading-1 font-bold tracking-tight">
          {t.auth.recoveryTitle}
        </h1>
        <div className="mt-ui-16" role="status">
          <Notice tone="info" title={t.auth.recoveryStatus}>
            <p>{t.auth.recoveryBody}</p>
          </Notice>
        </div>
        <p className="mt-ui-24">
          <Button asChild variant="secondary" size="lg">
            <a href="/sign-in">{t.auth.backToSignIn}</a>
          </Button>
        </p>
      </section>
    </AuthLayout>
  );
}
