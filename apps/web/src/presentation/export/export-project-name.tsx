import { messagesFor, projectName } from "../i18n";
import { contentLanguage } from "../text/content-language";
import type { ExportLocale } from "./export-copy";

export function ExportProjectName({
  name,
  locale,
  demo,
}: {
  name: string;
  locale: ExportLocale;
  demo?: boolean;
}) {
  const text = projectName(name, messagesFor(locale));
  return (
    <bdi
      dir="auto"
      lang={
        demo && text !== messagesFor(locale).common.untitledProject
          ? contentLanguage(text)
          : undefined
      }
    >
      {text}
    </bdi>
  );
}
