"use client";

import { createContext, useContext, type ReactNode } from "react";

/**
 * Where the live editor may point people who want to try AI editing: the demo entry, or null
 * when the server has not enabled the demo (its routes would 404). Only a server component that
 * read the trusted workspace-mode flag provides a value; the default is no link.
 */
const DemoLink = createContext<string | null>(null);

export function DemoLinkProvider({ href, children }: { href: string | null; children: ReactNode }) {
  return <DemoLink.Provider value={href}>{children}</DemoLink.Provider>;
}

export function useDemoLink(): string | null {
  return useContext(DemoLink);
}
