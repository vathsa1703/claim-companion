import { useEffect, useReducer, useState } from 'react';

/**
 * Loads a result that depends only on the user's choices, described by `key`.
 * Results are kept per key and looked up by the current key, so
 *  - a slow answer for an earlier choice can never be shown for the current one;
 *  - going back, or switching between two samples, does not load again.
 */
export function useResult(key, load, enabled = true) {
  const [store] = useState(() => new Map());   // key -> { data } | { error } | { loading }
  const [, redraw] = useReducer((n) => n + 1, 0);

  function start() {
    const entry = { loading: true };
    const finish = (result) => {
      if (store.get(key) === entry) { store.set(key, result); redraw(); }   // ignored if retried or cleared since
    };
    store.set(key, entry);
    redraw();
    load().then((data) => finish({ data }), (error) => finish({ error }));
  }

  useEffect(() => {
    if (enabled && !store.has(key)) start();
  }, [key, enabled]);

  const { data, error } = store.get(key) ?? {};
  return {
    data, error, loading: !data && !error, retry: start,
    peek: (otherKey) => store.get(otherKey)?.data,
    clear: () => { store.clear(); redraw(); },
  };
}
