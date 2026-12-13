export interface Debounced {
  schedule(): void;
  /** Runs the pending call immediately, if any. */
  flush(): void;
  /** Whether a call is scheduled and has not run yet. */
  readonly pending: boolean;
  cancel(): void;
}

export function debounce(fn: () => void, wait: number): Debounced {
  let timer: number | undefined;
  const run = () => {
    timer = undefined;
    fn();
  };
  return {
    schedule() {
      clearTimeout(timer);
      timer = window.setTimeout(run, wait);
    },
    flush() {
      if (timer === undefined) return;
      clearTimeout(timer);
      run();
    },
    cancel() {
      clearTimeout(timer);
      timer = undefined;
    },
    get pending() {
      return timer !== undefined;
    },
  };
}
