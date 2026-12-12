"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ADMIN_WORKSPACE_REFRESH_EVENT } from "@/features/workspace-refresh";
import { createLatestRequestGate } from "@/lib/latest-request";

type LibraryPage<T> = { items: readonly T[]; nextCursor?: string | null };

export function useCharacterLibraryAssets<T>(
  canRead: boolean,
  readPage: (term: string, cursor?: string) => Promise<LibraryPage<T>>,
  fallbackError: string,
) {
  const [search, setSearch] = useState("");
  const term = search.trim();
  const [page, setPage] = useState<LibraryPage<T> & { term: string }>({ items: [], term: "" });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const gate = useRef(createLatestRequestGate());
  const current = useRef<((cursor?: string) => Promise<void>) | null>(null);

  // 上传、归档和生成可能跨过多次搜索。完成后刷新当前查询，离开页面后不再发起请求。
  useLayoutEffect(() => {
    if (!canRead) return;
    const requests = gate.current;
    current.current = async (cursor) => {
      const request = requests.begin();
      setLoading(true);
      setLoadError(null);
      try {
        const result = await readPage(term, cursor);
        if (!request.isCurrent()) return;
        setPage((previous) => ({
          term,
          items: cursor ? [...previous.items, ...result.items] : result.items,
          nextCursor: result.nextCursor,
        }));
      } catch (cause) {
        if (request.isCurrent()) setLoadError(cause instanceof Error ? cause.message : fallbackError);
      } finally {
        if (request.isCurrent()) setLoading(false);
      }
    };
    return () => {
      requests.invalidate();
      current.current = null;
    };
  }, [canRead, fallbackError, readPage, term]);

  const loadAssets = useCallback(async (cursor?: string) => {
    await current.current?.(cursor);
  }, []);

  useEffect(() => {
    if (!canRead) return;
    const refresh = () => void loadAssets();
    const timer = window.setTimeout(refresh, term ? 300 : 0);
    window.addEventListener(ADMIN_WORKSPACE_REFRESH_EVENT, refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(ADMIN_WORKSPACE_REFRESH_EVENT, refresh);
    };
  }, [canRead, loadAssets, readPage, term]);

  return {
    assets: page.items, search, setSearch, loadAssets, loadError,
    loading: loading || (page.term !== term && !loadError),
    nextCursor: page.term === term ? page.nextCursor : null,
  };
}
