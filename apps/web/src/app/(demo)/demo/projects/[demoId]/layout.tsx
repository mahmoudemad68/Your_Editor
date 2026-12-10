import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { resolveDemoWorkspace } from "../../../../../composition/workspace-mode";

export const dynamic = "force-dynamic";

/**
 * Validates the demo project identifier before anything streams, so an unknown or production
 * identifier returns a real 404 status.
 */
export default async function DemoProjectLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ demoId: string }>;
}) {
  const { demoId } = await params;
  if (!resolveDemoWorkspace(demoId)) notFound();
  return children;
}
