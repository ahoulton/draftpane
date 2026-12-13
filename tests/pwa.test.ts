import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createInstallController, type BeforeInstallPromptEvent } from '../src/pwa';
import { loadAppInstallState, loadOfflineReadyShown, saveAppInstallState, saveOfflineReadyShown } from '../src/storage';

function freshStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
  } as Storage;
}

function makeBeforeInstallPromptEvent(outcome: 'accepted' | 'dismissed'): BeforeInstallPromptEvent {
  const event = new Event('beforeinstallprompt', { cancelable: true }) as BeforeInstallPromptEvent;
  event.prompt = vi.fn().mockResolvedValue(undefined);
  event.userChoice = Promise.resolve({ outcome });
  return event;
}
function stubServiceWorker(controller: object | null) {
  const update = vi.fn().mockResolvedValue(undefined);
  const register = vi.fn().mockResolvedValue({ update });
  const serviceWorker = Object.assign(new EventTarget(), { register, controller });
  vi.stubGlobal('navigator', { ...navigator, serviceWorker });
  return { serviceWorker, register, update };
}

describe('createInstallController', () => {
  let registerSpy: Mock;

  beforeEach(() => {
    registerSpy = stubServiceWorker(null).register;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('prompts on load when beforeinstallprompt fires and install state is unset', () => {
    const storage = freshStorage();
    const onPromptOnLoad = vi.fn();
    const controller = createInstallController({
      storage,
      onAvailabilityChange: vi.fn(),
      onPromptOnLoad,
      onInstalled: vi.fn(),
      onUpdate: vi.fn(),
      onOfflineReady: vi.fn(),
    });
    controller.register();
    expect(registerSpy).toHaveBeenCalledWith('/sw.js');

    const event = makeBeforeInstallPromptEvent('accepted');
    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(controller.canPrompt).toBe(true);
    expect(onPromptOnLoad).toHaveBeenCalledTimes(1);
  });

  it('does not prompt on load when user previously denied', () => {
    const storage = freshStorage();
    saveAppInstallState(storage, 'denied_by_user');
    const onPromptOnLoad = vi.fn();
    const controller = createInstallController({
      storage,
      onAvailabilityChange: vi.fn(),
      onPromptOnLoad,
      onInstalled: vi.fn(),
      onUpdate: vi.fn(),
      onOfflineReady: vi.fn(),
    });
    controller.register();

    window.dispatchEvent(makeBeforeInstallPromptEvent('accepted'));

    expect(controller.canPrompt).toBe(true);
    expect(onPromptOnLoad).not.toHaveBeenCalled();
  });

  it('persists denied_by_user when dismissed via banner or native prompt', async () => {
    const storage = freshStorage();
    const controller = createInstallController({
      storage,
      onAvailabilityChange: vi.fn(),
      onPromptOnLoad: vi.fn(),
      onInstalled: vi.fn(),
      onUpdate: vi.fn(),
      onOfflineReady: vi.fn(),
    });
    controller.register();

    controller.dismissPrompt();
    expect(loadAppInstallState(storage)).toBe('denied_by_user');

    window.dispatchEvent(makeBeforeInstallPromptEvent('dismissed'));
    expect(await controller.promptInstall()).toBe('dismissed');
    expect(loadAppInstallState(storage)).toBe('denied_by_user');
    expect(controller.canPrompt).toBe(false);
  });

  it('persists installed and invokes onInstalled once when accepted', async () => {
    const storage = freshStorage();
    const onInstalled = vi.fn();
    const controller = createInstallController({
      storage,
      onAvailabilityChange: vi.fn(),
      onPromptOnLoad: vi.fn(),
      onInstalled,
      onUpdate: vi.fn(),
      onOfflineReady: vi.fn(),
    });
    controller.register();

    const event = makeBeforeInstallPromptEvent('accepted');
    window.dispatchEvent(event);

    expect(await controller.promptInstall()).toBe('accepted');
    expect(event.prompt).toHaveBeenCalledTimes(1);
    expect(loadAppInstallState(storage)).toBe('installed');
    expect(controller.isInstalled).toBe(true);

    window.dispatchEvent(new Event('appinstalled'));
    expect(onInstalled).toHaveBeenCalledTimes(1);
  });

  it('does not treat stale persisted installed state as installed in a non-standalone tab', () => {
    const storage = freshStorage();
    saveAppInstallState(storage, 'installed');
    const controller = createInstallController({
      storage,
      onAvailabilityChange: vi.fn(),
      onPromptOnLoad: vi.fn(),
      onInstalled: vi.fn(),
      onUpdate: vi.fn(),
      onOfflineReady: vi.fn(),
    });
    controller.register();

    expect(controller.isInstalled).toBe(false);

    window.dispatchEvent(makeBeforeInstallPromptEvent('accepted'));
    expect(controller.canPrompt).toBe(true);
  });
});

describe('service worker updates', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function register(storage: Storage) {
    const onUpdate = vi.fn();
    const onOfflineReady = vi.fn();
    createInstallController({
      storage,
      onAvailabilityChange: vi.fn(),
      onPromptOnLoad: vi.fn(),
      onInstalled: vi.fn(),
      onUpdate,
      onOfflineReady,
    }).register();
    return { onUpdate, onOfflineReady };
  }

  it('offers a reload when a new worker replaces the one that loaded the page', () => {
    const { serviceWorker } = stubServiceWorker({});
    const { onUpdate, onOfflineReady } = register(freshStorage());

    serviceWorker.dispatchEvent(new Event('controllerchange'));

    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onOfflineReady).not.toHaveBeenCalled();
  });

  it('reports offline readiness once, not an update, when the first worker takes control', () => {
    const storage = freshStorage();
    const first = stubServiceWorker(null);
    const firstVisit = register(storage);
    first.serviceWorker.dispatchEvent(new Event('controllerchange'));

    expect(firstVisit.onOfflineReady).toHaveBeenCalledTimes(1);
    expect(firstVisit.onUpdate).not.toHaveBeenCalled();
    expect(loadOfflineReadyShown(storage)).toBe(true);

    // A later takeover in the same uncontrolled page is a real update.
    first.serviceWorker.dispatchEvent(new Event('controllerchange'));
    expect(firstVisit.onUpdate).toHaveBeenCalledTimes(1);
    expect(firstVisit.onOfflineReady).toHaveBeenCalledTimes(1);
  });

  it('treats a takeover after a hard reload as an update once offline readiness was shown', () => {
    const storage = freshStorage();
    saveOfflineReadyShown(storage);
    const { serviceWorker } = stubServiceWorker(null);
    const { onUpdate, onOfflineReady } = register(storage);

    serviceWorker.dispatchEvent(new Event('controllerchange'));

    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onOfflineReady).not.toHaveBeenCalled();
  });

  it('checks for a new version when the page becomes visible again', async () => {
    const { update } = stubServiceWorker({});
    register(freshStorage());
    await vi.waitFor(() => expect(navigator.serviceWorker.register).toHaveBeenCalled());
    await Promise.resolve();

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(update).not.toHaveBeenCalled();

    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(update).toHaveBeenCalledTimes(1);
  });
});
