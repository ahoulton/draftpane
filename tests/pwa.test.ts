import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createInstallController, type BeforeInstallPromptEvent } from '../src/pwa';
import { loadAppInstallState, saveAppInstallState } from '../src/storage';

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
describe('createInstallController', () => {
  let registerSpy: Mock;

  beforeEach(() => {
    registerSpy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, serviceWorker: { register: registerSpy } });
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
    });
    controller.register();

    expect(controller.isInstalled).toBe(false);

    window.dispatchEvent(makeBeforeInstallPromptEvent('accepted'));
    expect(controller.canPrompt).toBe(true);
  });
});
