import {
  loadAppInstallState,
  loadOfflineReadyShown,
  saveAppInstallState,
  saveOfflineReadyShown,
  type AppInstallState,
} from './storage';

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
  /** A new service worker took over a page an older one controlled; the page runs stale code. */
  onUpdate: () => void;
  /** The first service worker took control: the app now works offline. Reported once per browser. */
  onOfflineReady: () => void;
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
      return installed || isStandaloneMode();
    },

    register(): void {
      if (registered) return;
      registered = true;

      window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.addEventListener('appinstalled', handleAppInstalled);

      const serviceWorker = navigator.serviceWorker;
      if (!serviceWorker?.register) return;
      // Without a controller at load this is a first visit (or a hard reload), so the first
      // takeover means "offline ready", not "updated"; the stored flag tells the two apart later.
      const hadController = serviceWorker.controller !== null;
      serviceWorker.addEventListener('controllerchange', () => {
        if (hadController || loadOfflineReadyShown(options.storage)) {
          options.onUpdate();
        } else {
          saveOfflineReadyShown(options.storage);
          options.onOfflineReady();
        }
      });
      void serviceWorker
        .register('/sw.js')
        .then((registration) => {
          // Long-lived tabs and app windows only check for a new version on navigation.
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') void registration.update().catch(() => {});
          });
        })
        .catch(() => {});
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
