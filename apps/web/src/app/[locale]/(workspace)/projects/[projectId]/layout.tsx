import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { isUuidV7 } from "../../../../../contracts/identifiers";

/**
 * Validates the live project identifier before anything streams, so every project route
 * (overview, editor, runs, renders, settings, media) returns a real 404 status for an identifier
 * that is not a UUIDv7, including demo identifiers. Live routes never fall back to the demo.
 */
export default async function ProjectLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  if (!isUuidV7(projectId)) notFound();
  return children;
}
