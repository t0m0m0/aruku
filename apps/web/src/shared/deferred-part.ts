import { useEffect, useSyncExternalStore } from 'react';

export type DeferredState<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'ready'; readonly value: T };

export interface DeferredPart<T> {
  load(): Promise<T>;
  state(): DeferredState<T>;
  subscribe(listener: () => void): () => void;
}

export function deferredPart<T>(importer: () => Promise<T>): DeferredPart<T> {
  let state: DeferredState<T> = { status: 'loading' };
  let pending: Promise<T> | null = null;
  const listeners = new Set<() => void>();

  const become = (next: DeferredState<T>): void => {
    state = next;
    for (const listener of listeners) listener();
  };

  const fetchPart = async (): Promise<T> => {
    try {
      const value = await importer();
      become({ status: 'ready', value });
      return value;
    } catch (error) {
      pending = null;
      become({ status: 'failed' });
      throw error;
    }
  };

  return {
    load: () => (pending ??= fetchPart()),
    state: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function useDeferredPart<T>(part: DeferredPart<T>): DeferredState<T> {
  useEffect(() => {
    part.load().catch(() => {});
  }, [part]);

  return useSyncExternalStore(
    (listener) => part.subscribe(listener),
    () => part.state(),
  );
}
