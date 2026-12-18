import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useCallback, useMemo } from "react";

import { safeInternalReturnPath } from "@/lib/navigation-return";

import { NoteDetailPanel } from "./note-detail-panel";

export function NoteDetailPage() {
  const { noteId } = useParams<{ noteId: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const returnPath = useMemo(() => safeInternalReturnPath(
    searchParams.get("returnTo"),
    "/notes",
    ["/chat", "/assistant", "/projects", "/space", "/notes", "/tasks"],
  ), [searchParams]);

  const handleBack = useCallback(() => {
    navigate(returnPath);
  }, [navigate, returnPath]);

  const consumeSearchParam = useCallback((key: 'edit' | 'record') => {
    setSearchParams((prev) => {
      if (!prev.has(key)) return prev;
      const next = new URLSearchParams(prev);
      next.delete(key);
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  if (!noteId) {
    return null;
  }

  return (
    <div className="mx-auto flex h-full min-h-0 min-w-0 w-full flex-1 flex-col">
      <NoteDetailPanel key={noteId} noteId={noteId} onBack={handleBack}
        showBackButton
        autoFocus={searchParams.get('edit') === '1'}
        autoStartRecording={searchParams.get('record') === '1'}
        onAutoFocusConsumed={() => consumeSearchParam('edit')}
        onAutoRecordConsumed={() => consumeSearchParam('record')} />
    </div>
  );
}
