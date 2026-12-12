import { messagesFor, projectName } from "../i18n";
import type { ExportLocale } from "./export-copy";

export function ExportProjectName({ name, locale }: { name: string; locale: ExportLocale }) {
  return <bdi dir="auto">{projectName(name, messagesFor(locale))}</bdi>;
}
