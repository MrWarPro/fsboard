import { useEffect } from 'react';

/** Source stays in memory; canceling a shared-link navigation must preserve both it and the URL. */
export function useNavigationGuard(dirty: boolean, openHash: (hash: string) => void) {
  useEffect(() => {
    const leave = (event: BeforeUnloadEvent) => {
      if (!dirty) return;
      event.preventDefault(); event.returnValue = '';
    };
    const navigate = (event: HashChangeEvent) => {
      if (!location.hash.startsWith('#board=') && !location.hash.startsWith('#code=')) return;
      if (dirty && !window.confirm('Replace your unsaved edits with this shared snapshot? Download your workspace first to keep them.')) {
        window.history.replaceState(null, '', event.oldURL || location.pathname + location.search);
        return;
      }
      openHash(location.hash);
    };
    if (dirty) window.addEventListener('beforeunload', leave);
    window.addEventListener('hashchange', navigate);
    return () => { window.removeEventListener('beforeunload', leave); window.removeEventListener('hashchange', navigate); };
  }, [dirty, openHash]);
}
