import { loadWebConfig } from "../infrastructure/config";

/**
 * The page may load fonts from this site and from object storage, and from nowhere else. Font
 * previews use signed storage URLs. No other resource type has a rule here.
 */
export function contentSecurityPolicy(storageOrigin: string | undefined): string {
  return ["font-src 'self'", storageOrigin].filter(Boolean).join(" ");
}

export function pageSecurityHeaders(): Record<string, string> {
  return {
    "Content-Security-Policy": contentSecurityPolicy(loadWebConfig().storageOrigin),
  };
}
