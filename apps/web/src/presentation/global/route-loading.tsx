import { Skeleton } from "../ui/surfaces";
import { StateText } from "./state-frame";

export function RouteLoading({ kind }: { kind: "list" | "detail" | "editor" }) {
  return (
    <main className="mx-auto min-h-[calc(100dvh-3.5rem)] w-full max-w-screen-2xl min-w-0 bg-bg px-ui-16 py-ui-24 text-text-primary md:px-ui-32">
      <h1 className="text-2xl font-semibold">
        <StateText name={kind} />
      </h1>
      <p role="status" className="ui-body mt-ui-8 text-text-secondary">
        <StateText name="loading" />
      </p>
      <div aria-busy="true" aria-hidden="true" className="mt-ui-24 grid gap-ui-16">
        {kind === "list" && (
          <div className="grid gap-ui-16 sm:grid-cols-2 xl:grid-cols-3">
            <Skeleton />
            <Skeleton />
            <Skeleton />
          </div>
        )}
        {kind === "detail" && (
          <>
            <Skeleton kind="text-block" className="min-h-28" />
            <Skeleton kind="list-row" />
            <Skeleton kind="list-row" />
          </>
        )}
        {kind === "editor" && (
          <>
            <div className="grid gap-ui-16 lg:grid-cols-[1fr_18rem]">
              <Skeleton kind="text-block" className="min-h-48 sm:min-h-72" />
              <Skeleton kind="text-block" className="min-h-24" />
            </div>
            <Skeleton kind="list-row" className="min-h-32" />
          </>
        )}
      </div>
    </main>
  );
}
