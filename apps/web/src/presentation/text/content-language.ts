/** Language hint for otherwise untagged content with a clear Arabic or Latin script. */
export function contentLanguage(value: string): "en" | "ar" | undefined {
  if (/\p{Script=Arabic}/u.test(value)) return "ar";
  return /\p{Script=Latin}/u.test(value) ? "en" : undefined;
}
