"use client";

import { useId, useState } from "react";
import { useMessages } from "./i18n";
import { directionFor, type Language } from "./preferences";
import { usePreferenceStore } from "./preferences-provider";
import { Button } from "./ui/button";

type SwitchCopy = { label: string; change: string; unsaved: string; keepEditing: string };

export const switchCopy = {
  en: {
    label: "English",
    change: "English — change interface language",
    unsaved: "Save your edits before switching language.",
    keepEditing: "Keep editing",
  },
  ar: {
    label: "العربية",
    change: "العربية — تغيير لغة الواجهة",
    unsaved: "احفظ تعديلاتك قبل تغيير اللغة.",
    keepEditing: "متابعة التحرير",
  },
} satisfies Record<Language, SwitchCopy>;

export function LanguageToggle({ unsaved = false }: { unsaved?: boolean }) {
  const { language } = useMessages();
  const store = usePreferenceStore();
  const [warn, setWarn] = useState(false);
  const warning = useId();
  const next = language === "ar" ? "en" : "ar";
  const current = switchCopy[language];
  const target = switchCopy[next];
  const buttonLanguage = warn ? language : next;

  return (
    <div className="relative shrink-0">
      <Button
        variant="ghost"
        size="md"
        lang={buttonLanguage}
        dir={directionFor(buttonLanguage)}
        aria-label={warn ? undefined : target.change}
        aria-describedby={warn ? warning : undefined}
        onPointerDown={(event) => {
          // Clicking a blocked switch must leave focus and selection in the editor.
          if ((unsaved || warn) && event.isPrimary && event.button === 0) event.preventDefault();
        }}
        onClick={() => {
          if (warn) setWarn(false);
          else if (unsaved) setWarn(true);
          else store.setLanguage(next);
        }}
      >
        {warn ? current.keepEditing : target.label}
      </Button>
      {warn ? (
        <p
          id={warning}
          role="status"
          className="ui-caption absolute end-0 top-full z-30 w-max max-w-52 rounded-6 border border-border-strong bg-surface px-ui-8 py-ui-4 text-status-warning-text shadow-ui-md"
        >
          {current.unsaved}
        </p>
      ) : null}
    </div>
  );
}
