import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { DemoWorkspaceClient } from "../../../../../../composition/demo-workspace-client";
import { resolveDemoWorkspace } from "../../../../../../composition/workspace-mode";

export const dynamic = "force-dynamic";

/**
 * Validates the demo project identifier before anything streams, so an unknown or production
 * identifier returns a real 404 status. The `guard` slot validates child route identifiers
 * outside the client workspace boundary, which renders a loading state on the server and so
 * would otherwise turn a nested 404 into a streamed 200.
 */
export default async function DemoProjectLayout({
  children,
  guard,
  params,
}: {
  children: ReactNode;
  guard: ReactNode;
  params: Promise<{ demoId: string }>;
}) {
  const { demoId } = await params;
  const workspace = resolveDemoWorkspace(demoId);
  if (!workspace) notFound();
  return (
    <>
      {guard}
      <DemoWorkspaceClient mode={workspace.mode}>{children}</DemoWorkspaceClient>
    </>
  );
}
