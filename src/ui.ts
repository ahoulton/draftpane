export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id}`);
  return element as T;
}

export const MOD_KEY = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl';

export interface ConfirmOptions {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
}

/** Modal confirm built on <dialog>; Escape or Cancel resolve false. */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  const dialog = byId<HTMLDialogElement>('confirm-dialog');
  const ok = byId<HTMLButtonElement>('confirm-ok');
  byId('confirm-title').textContent = options.title;
  byId('confirm-body').textContent = options.body;
  ok.textContent = options.confirmLabel;
  ok.classList.toggle('btn-danger', options.danger === true);
  ok.classList.toggle('btn-primary', options.danger !== true);
  byId('confirm-cancel').textContent = options.cancelLabel ?? 'Cancel';
  dialog.returnValue = '';
  const { promise, resolve } = Promise.withResolvers<boolean>();
  dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
  dialog.showModal();
  ok.focus();
  return promise;
}

export interface ToastAction {
  label: string;
  run(): void;
}

export interface ToastOptions {
  /** Invoked when the user explicitly dismisses the toast. */
  onDismiss?: () => void;
}

let toastTimer: number | undefined;

/** Transient status message; replaces any message already showing. */
export function notify(message: string, action?: ToastAction, options?: ToastOptions): void {
  const toast = byId('toast');
  const text = document.createElement('span');
  text.textContent = message;
  toast.replaceChildren(text);
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-primary';
    button.textContent = action.label;
    button.addEventListener('click', () => {
      toast.hidden = true;
      action.run();
    });
    toast.append(button);
  }
  if (options?.onDismiss) {
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'toast-dismiss';
    dismiss.setAttribute('aria-label', 'Dismiss');
    dismiss.textContent = '×';
    dismiss.addEventListener('click', () => {
      clearTimeout(toastTimer);
      toast.hidden = true;
      options.onDismiss?.();
    });
    toast.append(dismiss);
  }
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toast.hidden = true), action ? 15_000 : 6_000);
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
