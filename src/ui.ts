export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id}`);
  return element as T;
}

/** Apple platforms, where `Mod` shortcuts use ⌘; label shortcuts with `shortcutLabel(keys, IS_MAC)`. */
export const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);

const RADIO_KEYS: Record<string, (index: number, count: number) => number> = {
  ArrowRight: (i, n) => (i + 1) % n,
  ArrowDown: (i, n) => (i + 1) % n,
  ArrowLeft: (i, n) => (i - 1 + n) % n,
  ArrowUp: (i, n) => (i - 1 + n) % n,
  Home: () => 0,
  End: (_i, n) => n - 1,
};

/**
 * Keyboard support for a `role="radiogroup"` of `role="radio"` buttons: only the checked option
 * is a tab stop, and arrow keys (Home/End) move to and check the next option by clicking it, so
 * the options' own click handlers stay the single place that applies a choice.
 */
export function radioGroup(group: HTMLElement): void {
  const options = (): HTMLElement[] => [...group.querySelectorAll<HTMLElement>('[role="radio"]')];
  const sync = (): void => {
    const list = options();
    const checked = list.find((o) => o.getAttribute('aria-checked') === 'true') ?? list[0];
    for (const option of list) option.tabIndex = option === checked ? 0 : -1;
  };
  sync();
  new MutationObserver(sync).observe(group, { subtree: true, attributeFilter: ['aria-checked'] });
  group.addEventListener('keydown', (event) => {
    const move = RADIO_KEYS[event.key];
    const list = options();
    const here = list.indexOf(event.target as HTMLElement);
    if (!move || here < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const next = list[move(here, list.length)];
    next?.focus();
    next?.click();
  });
}

export interface ConfirmOptions {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** A third choice between Cancel and confirm; `chooseDialog` resolves `'alternate'` for it. */
  alternateLabel?: string;
  /** The confirm choice destroys something: it is styled as danger and Cancel gets the focus. */
  danger?: boolean;
}

export type DialogChoice = 'confirm' | 'alternate' | 'cancel';

/** Modal choice built on <dialog>; Escape or Cancel resolve `'cancel'`. */
export function chooseDialog(options: ConfirmOptions): Promise<DialogChoice> {
  const dialog = byId<HTMLDialogElement>('confirm-dialog');
  const ok = byId<HTMLButtonElement>('confirm-ok');
  const cancel = byId<HTMLButtonElement>('confirm-cancel');
  const alternate = byId<HTMLButtonElement>('confirm-alternate');
  byId('confirm-title').textContent = options.title;
  byId('confirm-body').textContent = options.body;
  ok.textContent = options.confirmLabel;
  ok.classList.toggle('btn-danger', options.danger === true);
  ok.classList.toggle('btn-primary', options.danger !== true);
  cancel.textContent = options.cancelLabel ?? 'Cancel';
  alternate.textContent = options.alternateLabel ?? '';
  alternate.hidden = options.alternateLabel === undefined;
  dialog.returnValue = '';
  const { promise, resolve } = Promise.withResolvers<DialogChoice>();
  dialog.addEventListener(
    'close',
    () => resolve(dialog.returnValue === 'ok' ? 'confirm' : dialog.returnValue === 'alternate' ? 'alternate' : 'cancel'),
    { once: true },
  );
  dialog.showModal();
  // A reflexive Enter must never take the destructive choice.
  (options.danger === true ? cancel : ok).focus();
  return promise;
}

/** `chooseDialog` with two choices: resolves true only for the confirm choice. */
export async function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return (await chooseDialog(options)) === 'confirm';
}

export interface ToastAction {
  label: string;
  run(): void;
}

export interface ToastOptions {
  /** Invoked when the user explicitly dismisses the toast. */
  onDismiss?: () => void;
}

const MESSAGE_TOAST_MS = 6000;
let actionToast: HTMLElement | null = null;
let messageToast: HTMLElement | null = null;
let messageTimer: number | undefined;
let bannerTracked = false;

/**
 * Shows a toast in `#toast`, a manual popover so it sits in the top layer above open menus.
 * At most two show at once: the latest toast with an action, which stays until it is used or
 * dismissed (×), and the latest plain message, which hides after a few seconds. A new message
 * replaces only the toast of its own kind, so a plain message never hides a pending action.
 */
export function notify(message: string, action?: ToastAction, options?: ToastOptions): void {
  const stack = byId('toast');
  trackInstallBanner();
  const toast = document.createElement('div');
  toast.className = 'toast';
  const text = document.createElement('span');
  text.className = 'toast-message';
  text.textContent = message;
  toast.append(text);
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-primary btn-sm';
    button.textContent = action.label;
    button.addEventListener('click', () => {
      removeToast(toast);
      action.run();
    });
    toast.append(button);
  }
  if (action || options?.onDismiss) {
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'toast-dismiss';
    dismiss.setAttribute('aria-label', 'Dismiss');
    dismiss.textContent = '×';
    dismiss.addEventListener('click', () => {
      removeToast(toast);
      options?.onDismiss?.();
    });
    toast.append(dismiss);
  }
  if (action) {
    if (actionToast) removeToast(actionToast);
    actionToast = toast;
  } else {
    if (messageToast) removeToast(messageToast);
    messageToast = toast;
    messageTimer = window.setTimeout(() => removeToast(toast), MESSAGE_TOAST_MS);
  }
  stack.append(toast);
  // Re-showing moves the stack to the top of the top layer, above anything opened since.
  if (stack.matches(':popover-open')) stack.hidePopover();
  stack.showPopover();
  announce(action ? `${message} (${action.label} available)` : message);
}

function removeToast(toast: HTMLElement): void {
  toast.remove();
  if (toast === actionToast) actionToast = null;
  if (toast === messageToast) {
    messageToast = null;
    clearTimeout(messageTimer);
  }
  const stack = byId('toast');
  if (!stack.hasChildNodes() && stack.matches(':popover-open')) stack.hidePopover();
}

/**
 * Toasts are announced through a separate, always-rendered live region: the stack itself is
 * `display: none` until it opens, and live regions that appear with their content stay silent.
 */
function announce(message: string): void {
  const status = byId('toast-status');
  status.textContent = '';
  window.setTimeout(() => (status.textContent = message), 50);
}

/** The toast stack sits above the install banner while it shows (CSS reads its height). */
function trackInstallBanner(): void {
  const banner = document.getElementById('install-banner');
  if (bannerTracked || !banner) return;
  bannerTracked = true;
  new ResizeObserver(() => {
    if (banner.offsetHeight > 0) {
      document.documentElement.style.setProperty('--install-banner-height', `${banner.offsetHeight}px`);
    }
  }).observe(banner);
}

const relativeTime = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['second', 60],
  ['minute', 60],
  ['hour', 24],
  ['day', 30],
  ['month', 12],
];

export function timeAgo(timestamp: number, now = Date.now()): string {
  let value = Math.round((timestamp - now) / 1000);
  for (const [unit, size] of STEPS) {
    if (Math.abs(value) < size) return unit === 'second' ? 'just now' : relativeTime.format(value, unit);
    value = Math.round(value / size);
  }
  return relativeTime.format(value, 'year');
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
