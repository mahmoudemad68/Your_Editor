"use client";

import { usePreferences } from "../i18n";
import type { DemoScenarioSummary } from "../../contracts/workspace-mode";

/**
 * Scenario name in the page's language, with the native-script name (when there is one) isolated
 * in a `<bdi>` that carries its own `lang` and `dir`. Mixed Arabic and English therefore keeps the
 * authored order — native name, then the English title — and follows the surrounding direction
 * instead of the first strong character of the string.
 */
export function ScenarioTitle({
  scenario,
}: {
  scenario: Pick<DemoScenarioSummary, "title" | "nativeTitle">;
}) {
  const { language } = usePreferences();
  const native = scenario.nativeTitle;
  if (!native)
    return language === "ar" ? (
      <bdi lang="en" dir="auto">
        {scenario.title}
      </bdi>
    ) : (
      <>{scenario.title}</>
    );
  return (
    <>
      <bdi lang={native.lang} dir={native.dir}>
        {native.text}
      </bdi>{" "}
      {language === "ar" ? (
        <bdi lang="en" dir="auto">
          ({scenario.title})
        </bdi>
      ) : (
        <>({scenario.title})</>
      )}
    </>
  );
}
