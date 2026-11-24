import { loadAppInstallState, saveAppInstallState, type AppInstallState } from './storage';

export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

declare global {
  interface WindowEventMap {
    beforeinstallprompt: BeforeInstallPromptEvent;
  }
}

export interface InstallController {
  readonly canPrompt: boolean;
  readonly isInstalled: boolean;
  register(): void;
  promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'>;
  dismissPrompt(): void;
}

export interface InstallControllerOptions {
  storage: Storage;
  onAvailabilityChange: () => void;
  onPromptOnLoad: () => void;
  onInstalled: () => void;
}

function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.matchMedia?.('(display-mode: standalone)').matches) return true;
  return (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function createInstallController(options: InstallControllerOptions): InstallController {
  let deferredPrompt: BeforeInstallPromptEvent | null = null;
  let installed = isStandaloneMode();
  let registered = false;

  const persistState = (state: AppInstallState): void => {
    saveAppInstallState(options.storage, state);
  };

  const markInstalled = (): void => {
    const shouldNotify = !installed || deferredPrompt !== null;
    installed = true;
    deferredPrompt = null;
    persistState('installed');
    if (shouldNotify) {
      options.onAvailabilityChange();
      options.onInstalled();
    }
  };

  const handleBeforeInstallPrompt = (event: BeforeInstallPromptEvent): void => {
    event.preventDefault();
    deferredPrompt = event;
    installed = false;
    options.onAvailabilityChange();
    if (!isStandaloneMode() && loadAppInstallState(options.storage) === null) {
      options.onPromptOnLoad();
    }
  };

  const handleAppInstalled = (): void => {
    markInstalled();
  };

  return {
    get canPrompt(): boolean {
      return deferredPrompt !== null && !isStandaloneMode();
    },

    get isInstalled(): boolean {
      return (
        installed ||
        isStandaloneMode() ||
        (deferredPrompt === null && loadAppInstallState(options.storage) === 'installed')
      );
    },

    register(): void {
      if (registered) return;
      registered = true;

      window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.addEventListener('appinstalled', handleAppInstalled);

      if (navigator.serviceWorker?.register) {
        void navigator.serviceWorker.register('/sw.js').catch(() => {});
      }
    },

    async promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
      const promptEvent = deferredPrompt;
      if (!promptEvent) return 'unavailable';

      deferredPrompt = null;
      try {
        // Call prompt() synchronously before any await to preserve Chrome's user activation.
        const promptPromise = promptEvent.prompt();
        options.onAvailabilityChange();
        await promptPromise;
        const { outcome } = await promptEvent.userChoice;
        if (outcome === 'accepted') {
          markInstalled();
        } else {
          persistState('denied_by_user');
        }
        return outcome;
      } catch {
        options.onAvailabilityChange();
        return 'unavailable';
      }
    },

    dismissPrompt(): void {
      persistState('denied_by_user');
    },
  };
}
