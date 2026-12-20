import type { ReactNode } from "react";
import { LiveWorkspaceClient } from "../../../composition/workspace-client";

/** Every workspace route is live. There is no input here that could select the demo. */
export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return <LiveWorkspaceClient>{children}</LiveWorkspaceClient>;
}
