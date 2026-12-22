/** A signed-in caller whose session ends when `live` says so, for controller tests. */
export function sessionGuard(live: () => boolean | Promise<boolean>) {
  return {
    isLive: async () => live(),
    async writeWhileLive(write: () => void): Promise<boolean> {
      if (!(await live())) return false;
      write();
      return true;
    },
  };
}
