import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { deferredPart, useDeferredPart, type DeferredPart } from '../../src/shared/deferred-part';

function Probe({ part }: { part: DeferredPart<string> }) {
  const state = useDeferredPart(part);
  return <p>{state.status === 'ready' ? state.value : state.status}</p>;
}

describe('あとから読み込む部品（#568）', () => {
  it('読み込みが済むまでは loading、済めば中身が届く', async () => {
    const part = deferredPart(async () => '中身');

    render(<Probe part={part} />);
    expect(screen.getByText('loading')).toBeDefined();

    await act(() => part.load());
    expect(screen.getByText('中身')).toBeDefined();
  });

  it('先に読み込んであれば、最初の描画から中身が出る', async () => {
    const part = deferredPart(async () => '中身');
    await part.load();

    render(<Probe part={part} />);

    expect(screen.getByText('中身')).toBeDefined();
  });

  it('何度頼んでも取りに行くのは1回だけ', async () => {
    const importer = vi.fn(async () => '中身');
    const part = deferredPart(importer);

    await Promise.all([part.load(), part.load()]);
    await part.load();

    expect(importer).toHaveBeenCalledTimes(1);
  });

  it('取れなければ failed になり、次に表示したときに取り直す', async () => {
    const importer = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
      .mockResolvedValue('中身');
    const part = deferredPart(importer);

    const first = render(<Probe part={part} />);
    expect(await screen.findByText('failed')).toBeDefined();
    first.unmount();

    render(<Probe part={part} />);
    expect(await screen.findByText('中身')).toBeDefined();
  });
});
