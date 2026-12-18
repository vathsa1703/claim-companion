import { useEffect, useRef, useState } from 'react';

/**
 * Screens live in the browser history, so the browser's back button works and no router is needed.
 * Each entry remembers the screen and, from the document reading onwards, which document set it showed:
 * Back from "After fixing" returns to "As first uploaded".
 * `visit` changes on a page load or restart, so old entries lead to the start instead of rerunning a finished claim.
 */
export function useNavigation(onReturn) {
  const [screen, setScreen] = useState('payment');
  const visit = useRef(null);
  const moved = useRef(false);   // false until the user changes screen for the first time
  const handler = useRef(onReturn);
  handler.current = onReturn;

  function show(next) {
    moved.current = true;
    setScreen(next);
  }

  function begin(method) {
    visit.current = String(Date.now() + Math.random());
    window.history[method]({ screen: 'payment', visit: visit.current }, '', '#payment');
  }

  useEffect(() => {
    begin('replaceState');
    const onPop = ({ state }) => {
      if (state?.visit !== visit.current) {
        begin('replaceState');
        show('payment');
        return;
      }
      show(state.screen);
      handler.current(state);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  return {
    screen,
    moved: moved.current,
    go(next, docs) {
      window.history.pushState({ screen: next, docs, visit: visit.current }, '', '#' + next);
      show(next);
    },
    back: () => window.history.back(),
    restart() {
      begin('pushState');
      show('payment');
    },
  };
}
