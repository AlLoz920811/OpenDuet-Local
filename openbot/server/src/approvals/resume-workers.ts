import { repeatAfterEach } from "../work/loop";

/** Independent conversations can continue while another waits for its model. */
export function startApprovalWorkers(tick: () => Promise<void>) {
  let active = 0;
  let stopped = false;
  function wake() {
    if (stopped) return;
    const slots = 2 - active;
    for (let slot = 0; slot < slots; slot++) {
      active++;
      void Promise.resolve()
        .then(tick)
        .catch((error) => console.error("approval-worker", error))
        .finally(() => {
          active--;
        });
    }
  }
  const fallback = repeatAfterEach(async () => wake(), 1000);
  return {
    wake,
    stop() {
      stopped = true;
      fallback.stop();
    },
  };
}
