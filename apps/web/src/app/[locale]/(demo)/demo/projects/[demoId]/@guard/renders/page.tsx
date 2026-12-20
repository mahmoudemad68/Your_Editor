import { notFound } from "next/navigation";
import { isDemoId } from "../../../../../../../../contracts/identifiers";

export const dynamic = "force-dynamic";

/**
 * Rejects an invalid `?job=` outside the demo workspace's client boundary. The layout renders this
 * slot before that boundary, so the 404 is decided before the shell streams and the response
 * carries a real 404 status. The renders page repeats the check as defense in depth.
 */
export default async function DemoRendersGuard({
  searchParams,
}: {
  searchParams: Promise<{ job?: string | string[] }>;
}) {
  const { job } = await searchParams;
  if (job !== undefined && !isDemoId(job)) notFound();
  return null;
}
