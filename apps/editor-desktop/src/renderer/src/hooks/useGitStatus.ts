import { useCallback, useEffect, useState } from 'react';
import type { GitStatusResult } from '../../../shared/git';

/** 轮询/响应工作区 Git 状态，供 Activity Bar 角标与 Git 面板共享 */
export function useGitStatus({
  enabled,
  refreshKey,
}: {
  enabled: boolean;
  refreshKey: unknown;
}) {
  const [status, setStatus] = useState<GitStatusResult | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async (): Promise<GitStatusResult | null> => {
    if (!enabled) {
      setStatus(null);
      return null;
    }
    setLoading(true);
    try {
      const next = await window.electron.git.status();
      setStatus(next);
      return next;
    } catch (e: unknown) {
      const failed: GitStatusResult = {
        available: false,
        entries: [],
        message: e instanceof Error ? e.message : String(e),
      };
      setStatus(failed);
      return failed;
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);

  useEffect(() => {
    if (!enabled) return;
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    const unsubscribe = window.electron.git.onChanged(() => void refresh());
    return () => {
      window.removeEventListener('focus', onFocus);
      unsubscribe();
    };
  }, [enabled, refresh]);

  const changeCount = status?.available ? status.entries.length : 0;

  return { status, loading, refresh, changeCount };
}
