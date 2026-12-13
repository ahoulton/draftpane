import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOADING_DELAY_MS, LoadingIndicator } from '../src/loading';

function setup() {
  const show = vi.fn();
  const relabel = vi.fn();
  const hide = vi.fn();
  const loading = new LoadingIndicator({ show, relabel, hide });
  return { loading, show, relabel, hide };
}

describe('LoadingIndicator', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits a second before showing', () => {
    expect(LOADING_DELAY_MS).toBe(1000);
    const { loading, show } = setup();
    loading.begin();
    vi.advanceTimersByTime(LOADING_DELAY_MS - 1);
    expect(show).not.toHaveBeenCalled();
    expect(loading.visible).toBe(false);
    vi.advanceTimersByTime(1);
    expect(show).toHaveBeenCalledTimes(1);
    expect(loading.visible).toBe(true);
  });

  it('never shows a load that finishes just under the delay', () => {
    const { loading, show, hide } = setup();
    const done = loading.begin();
    vi.advanceTimersByTime(LOADING_DELAY_MS - 1);
    done();
    vi.advanceTimersByTime(LOADING_DELAY_MS * 5);
    expect(show).not.toHaveBeenCalled();
    expect(hide).not.toHaveBeenCalled();
  });

  it('hides once a slow load finishes', () => {
    const { loading, show, hide } = setup();
    const done = loading.begin();
    vi.advanceTimersByTime(LOADING_DELAY_MS);
    done();
    expect(show).toHaveBeenCalledTimes(1);
    expect(hide).toHaveBeenCalledTimes(1);
    expect(loading.visible).toBe(false);
  });

  it('treats done as idempotent', () => {
    const { loading, hide } = setup();
    const done = loading.begin();
    vi.advanceTimersByTime(LOADING_DELAY_MS);
    done();
    done();
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it('ignores a superseded load finishing while the newer one is still running', () => {
    const { loading, show, hide } = setup();
    const first = loading.begin();
    vi.advanceTimersByTime(LOADING_DELAY_MS / 2);
    const second = loading.begin();
    first();
    vi.advanceTimersByTime(LOADING_DELAY_MS);
    expect(show).toHaveBeenCalledTimes(1);
    first();
    expect(hide).not.toHaveBeenCalled();
    second();
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it('times a newer load from its own start, not from the superseded one', () => {
    const { loading, show } = setup();
    loading.begin();
    vi.advanceTimersByTime(LOADING_DELAY_MS - 100);
    const second = loading.begin();
    vi.advanceTimersByTime(200);
    expect(show).not.toHaveBeenCalled();
    second();
    vi.advanceTimersByTime(LOADING_DELAY_MS * 5);
    expect(show).not.toHaveBeenCalled();
  });

  it('keeps the overlay up without flicker when a new load starts while it shows', () => {
    const { loading, show, relabel, hide } = setup();
    const first = loading.begin('a.md');
    vi.advanceTimersByTime(LOADING_DELAY_MS);
    expect(show).toHaveBeenCalledWith('a.md');
    const second = loading.begin('b.md');
    expect(relabel).toHaveBeenCalledWith('b.md');
    first();
    vi.advanceTimersByTime(LOADING_DELAY_MS * 2);
    expect(show).toHaveBeenCalledTimes(1);
    expect(hide).not.toHaveBeenCalled();
    expect(loading.visible).toBe(true);
    second();
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it('names the load that is still current when the overlay appears', () => {
    const { loading, show, relabel } = setup();
    loading.begin('slow.md');
    vi.advanceTimersByTime(LOADING_DELAY_MS / 2);
    loading.begin('newer.md');
    vi.advanceTimersByTime(LOADING_DELAY_MS);
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith('newer.md');
    expect(relabel).not.toHaveBeenCalled();
  });

  it('cancel hides the overlay and disarms pending and stale loads', () => {
    const { loading, show, hide } = setup();
    const first = loading.begin();
    vi.advanceTimersByTime(LOADING_DELAY_MS);
    loading.cancel();
    expect(hide).toHaveBeenCalledTimes(1);
    first();
    expect(hide).toHaveBeenCalledTimes(1);

    const second = loading.begin();
    loading.cancel();
    vi.advanceTimersByTime(LOADING_DELAY_MS * 2);
    expect(show).toHaveBeenCalledTimes(1);
    second();
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it('does nothing when cancelled with no load running', () => {
    const { loading, show, hide } = setup();
    loading.cancel();
    expect(show).not.toHaveBeenCalled();
    expect(hide).not.toHaveBeenCalled();
  });
});
