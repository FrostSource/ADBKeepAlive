import type { DisposableHandle, Scheduler } from "./core/interfaces";

export class NodeScheduler implements Scheduler {
  public setInterval(callback: () => void, delayMs: number): DisposableHandle {
    const handle = setInterval(callback, delayMs);
    return {
      dispose: () => {
        clearInterval(handle);
      }
    };
  }
}
