import { isDemoModeEnabled } from "../../../composition/workspace-mode";
import { productLabel } from "../../../presentation/product-label";

export const dynamic = "force-dynamic";

export const metadata = { title: "Welcome to EditAgent" };

/** Public entry. The product introduction is being built; it makes no product claims yet. */
export default function WelcomePage() {
  const demo = isDemoModeEnabled();
  return (
    <main className="min-h-screen bg-ink px-4 py-12 text-paper md:px-8">
      <div className="mx-auto max-w-2xl">
        <h1 className="text-3xl font-semibold tracking-tight">{productLabel()}</h1>
        <p className="mt-3 text-muted">
          Edit videos in a workspace that keeps every change reviewable. This introduction page is
          being built.
        </p>
        <ul className="mt-8 flex flex-wrap gap-3">
          <li>
            <a
              href="/sign-in"
              className="inline-flex min-h-11 items-center rounded-md bg-accent px-4 font-medium text-accent-ink"
            >
              Sign in
            </a>
          </li>
          <li>
            <a
              href="/sign-up"
              className="inline-flex min-h-11 items-center rounded-md border border-line px-4 font-medium"
            >
              Create an account
            </a>
          </li>
          {demo ? (
            <li>
              <a
                href="/demo"
                className="inline-flex min-h-11 items-center rounded-md border border-line px-4 font-medium"
              >
                Explore the demo (sample data)
              </a>
            </li>
          ) : null}
        </ul>
      </div>
    </main>
  );
}
