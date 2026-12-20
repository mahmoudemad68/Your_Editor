import type { ReactNode } from "react";
import { Clapperboard, CircleAlert, FolderClosed } from "lucide-react";
import type { Language } from "../../contracts/locale";
import { RestoreDocumentLanguage } from "./restore-document-language";
import { productLabel } from "../product-label";
import { globalCopy } from "./copy";

type BilingualKey = {
  [Key in keyof typeof globalCopy.en]: (typeof globalCopy.en)[Key] extends string ? Key : never;
}[keyof typeof globalCopy.en];

/** Both translations are present in server HTML. The document language selects the visible copy. */
export function StateText({ name }: { name: BilingualKey }) {
  return (
    <>
      <span lang="en" className="[html:lang(ar)_&]:hidden">
        {globalCopy.en[name]}
      </span>
      <span lang="ar" className="hidden [html:lang(ar)_&]:inline">
        {globalCopy.ar[name]}
      </span>
    </>
  );
}

export const stateLink =
  "ui-label inline-flex min-h-ui-44 items-center justify-center rounded-6 border border-border-strong px-ui-16 text-text-primary hover:bg-action-neutral-hover";

export function StateFrame({
  title,
  message,
  children,
  headingRef,
  danger = false,
  showHeader = true,
}: {
  title: ReactNode;
  message: ReactNode;
  children?: ReactNode;
  headingRef?: React.Ref<HTMLHeadingElement>;
  danger?: boolean;
  showHeader?: boolean;
}) {
  const Icon = danger ? CircleAlert : FolderClosed;
  return (
    <div className={showHeader ? "min-h-dvh bg-bg text-text-primary" : "bg-bg text-text-primary"}>
      {showHeader && (
        <header className="flex min-h-ui-56 items-center gap-ui-8 border-b border-border-default bg-surface px-ui-16">
          <Clapperboard aria-hidden="true" size={22} className="text-status-info-text" />
          <span className="font-semibold">{productLabel()}</span>
        </header>
      )}
      <main
        id="main-content"
        tabIndex={-1}
        className="grid min-h-[calc(100dvh-3.5rem)] place-items-center p-ui-16"
      >
        <section className="grid w-full max-w-[38rem] gap-ui-16 rounded-12 border border-border-default bg-surface p-ui-20 sm:p-ui-32">
          <Icon aria-hidden="true" size={28} className="text-text-secondary" />
          <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold">
            {title}
          </h1>
          <p className="ui-body text-text-secondary">{message}</p>
          {children && <div className="flex flex-wrap gap-ui-8">{children}</div>}
        </section>
      </main>
    </div>
  );
}

export function UnavailablePage({
  demo = false,
  language,
  showHeader = true,
}: {
  demo?: boolean;
  language?: Language;
  showHeader?: boolean;
}) {
  const stateText = (name: BilingualKey) =>
    language ? globalCopy[language][name] : <StateText name={name} />;
  return (
    <StateFrame
      title={stateText("unavailable")}
      message={stateText("unavailableBody")}
      showHeader={showHeader}
    >
      {language ? null : <RestoreDocumentLanguage />}
      <a className={stateLink} href={demo ? "/demo" : "/"}>
        {stateText(demo ? "scenarios" : "projects")}
      </a>
    </StateFrame>
  );
}
