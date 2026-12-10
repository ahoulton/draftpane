/** How long a document load may run before the loading overlay appears. */
export const LOADING_DELAY_MS = 1000;

export interface LoadingHooks {
  show(): void;
  hide(): void;
}

/**
 * Shows a loading state only for loads that take longer than `delay`. Only the latest
 * load counts: starting one supersedes the previous, so an older load finishing or
 * failing can neither hide the overlay early nor show it late. Loads that end before
 * the delay never call `show`.
 */
export class LoadingIndicator {
  readonly #hooks: LoadingHooks;
  readonly #delay: number;
  #current: object | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #visible = false;

  constructor(hooks: LoadingHooks, delay = LOADING_DELAY_MS) {
    this.#hooks = hooks;
    this.#delay = delay;
  }

  get visible(): boolean {
    return this.#visible;
  }

  /**
   * Starts tracking a load and returns its `done` callback, which is safe to call more
   * than once and does nothing once a newer load (or `cancel`) has taken over. When the
   * overlay is already up, it stays up for the new load instead of flickering.
   */
  begin(): () => void {
    this.#clearTimer();
    const token = {};
    this.#current = token;
    if (!this.#visible) {
      this.#timer = setTimeout(() => {
        this.#timer = undefined;
        if (this.#current !== token || this.#visible) return;
        this.#visible = true;
        this.#hooks.show();
      }, this.#delay);
    }
    return () => {
      if (this.#current === token) this.cancel();
    };
  }

  /** Forgets any load in progress and hides the overlay. */
  cancel(): void {
    this.#current = null;
    this.#clearTimer();
    if (!this.#visible) return;
    this.#visible = false;
    this.#hooks.hide();
  }

  #clearTimer(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
