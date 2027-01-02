import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { preloadParts } from '../src/preload-parts';

describe('画面が出たあとの先読み（#568）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('呼んだ時点では取りに行かず、手が空いてから全部取る', async () => {
    const a = { load: vi.fn(async () => 'a') };
    const b = { load: vi.fn(async () => 'b') };

    preloadParts([a, b]);
    expect(a.load).not.toHaveBeenCalled();

    await vi.runAllTimersAsync();
    expect(a.load).toHaveBeenCalledTimes(1);
    expect(b.load).toHaveBeenCalledTimes(1);
  });

  it('先読みの失敗は画面へ出さず、ほかの部品の先読みも止めない', async () => {
    const broken = { load: vi.fn(async () => Promise.reject(new TypeError('gone'))) };
    const next = { load: vi.fn(async () => 'b') };

    preloadParts([broken, next]);
    await vi.runAllTimersAsync();

    expect(next.load).toHaveBeenCalledTimes(1);
  });
});
