import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { DemoWorkspaceClient } from "../../../../../composition/demo-workspace-client";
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
  const workspace = resolveDemoWorkspace(demoId);
  if (!workspace) notFound();
  return <DemoWorkspaceClient mode={workspace.mode}>{children}</DemoWorkspaceClient>;
}
