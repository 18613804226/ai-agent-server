import { useEffect, useRef, useState } from 'react';
import type {
  GitChangeEntry,
  GitCommitFile,
  GitDiffScope,
  GitStashEntry,
  GitStatusResult,
} from '../../../../shared/git';
import { GitBranchModal } from './GitBranchModal';
import { GitChangesSection } from './GitChangesSection';
import { GitCommitBox } from './GitCommitBox';
import { GitCommitHistorySection } from './GitCommitHistorySection';
import { GitConfirmModal } from './GitConfirmModal';
import { GitHeader } from './GitHeader';
import { GitStashSection } from './GitStashSection';
import type { ConfirmState } from './shared';

/**
 * 侧栏源代码管理面板（VS Code + Cursor Source Control 风格）：
 * 协调头部同步栏、提交框、变更分组、贮藏、提交历史及弹窗操作。
 */
export function GitPanel({
  enabled,
  status,
  loading,
  busy: externalBusy = false,
  activeDiffKey,
  onRefresh,
  onOpenDiff,
  onOpenCommitDiff,
  onOpenFile,
  onWorktreeChanged,
  onAfterMutation,
}: {
  enabled: boolean;
  status: GitStatusResult | null;
  loading: boolean;
  busy?: boolean;
  activeDiffKey: string | null;
  onRefresh: () => Promise<GitStatusResult | null>;
  onOpenDiff: (entry: GitChangeEntry, scope: GitDiffScope) => void;
  onOpenCommitDiff: (hash: string, file: GitCommitFile) => void;
  onOpenFile: (path: string) => void;
  onWorktreeChanged: (paths?: string[]) => Promise<void>;
  onAfterMutation: () => Promise<void>;
}) {
  const [message, setMessage] = useState('');
  const [amend, setAmend] = useState(false);
  const [acting, setActing] = useState(false);
  const [generatingAi, setGeneratingAi] = useState(false);
  const [actionError, setActionError] = useState('');
  const [infoMessage, setInfoMessage] = useState('');
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const [branchModalOpen, setBranchModalOpen] = useState(false);

  const commitInputRef = useRef<HTMLTextAreaElement>(null);
  const busy = acting || externalBusy;

  useEffect(() => {
    if (!status?.hasHead && amend) {
      setAmend(false);
    }
  }, [status?.hasHead, amend]);

  useEffect(() => {
    if (!infoMessage) return;
    const t = setTimeout(() => setInfoMessage(''), 4000);
    return () => clearTimeout(t);
  }, [infoMessage]);

  const runAction = async (fn: () => Promise<void>) => {
    if (busy) return;
    setActing(true);
    setActionError('');
    try {
      await fn();
    } catch (e: unknown) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setActing(false);
    }
  };

  const handleStage = (paths?: string[]) =>
    void runAction(async () => {
      const res = await window.electron.git.stage(paths);
      if (!res.ok) {
        setActionError(res.message || '暂存失败');
        return;
      }
      await onAfterMutation();
    });

  const handleUnstage = (paths?: string[]) =>
    void runAction(async () => {
      const res = await window.electron.git.unstage(paths);
      if (!res.ok) {
        setActionError(res.message || '取消暂存失败');
        return;
      }
      await onAfterMutation();
    });

  const executeDiscard = (entriesToDiscard: GitChangeEntry[]) =>
    void runAction(async () => {
      setConfirm(null);
      const res = await window.electron.git.discard(
        entriesToDiscard.map((e) => ({
          gitPath: e.gitPath,
          untracked: e.untracked,
        })),
      );
      if (!res.ok) {
        setActionError(res.message || '放弃更改失败');
        return;
      }
      await onWorktreeChanged(entriesToDiscard.map((e) => e.path));
    });

  const executeCommit = (stageAll = false) =>
    void runAction(async () => {
      setConfirm(null);
      const res = await window.electron.git.commit({
        message,
        amend,
        stageAll,
      });
      if (!res.ok) {
        setActionError(res.message || '提交失败');
        return;
      }
      setMessage('');
      setAmend(false);
      await onAfterMutation();
    });

  const executeUndoLastCommit = () =>
    void runAction(async () => {
      setConfirm(null);
      const res = await window.electron.git.undoLastCommit();
      if (!res.ok) {
        setActionError(res.message || '撤销提交失败');
        return;
      }
      if (!message.trim() && res.message) {
        setMessage(res.message);
      }
      await onAfterMutation();
    });

  const executeDropStash = (stash: GitStashEntry) =>
    void runAction(async () => {
      setConfirm(null);
      const res = await window.electron.git.stashDrop(stash.ref);
      if (!res.ok) {
        setActionError(res.message || '删除贮藏失败');
        return;
      }
      if (res.message) setInfoMessage(res.message);
      await onAfterMutation();
    });

  const handleRemoteOp = (
    op: () => Promise<{ ok: boolean; message?: string }>,
    fallbackError: string,
    refreshWorktree = false,
  ) =>
    void runAction(async () => {
      const res = await op();
      if (!res.ok) {
        setActionError(res.message || fallbackError);
        return;
      }
      if (res.message) setInfoMessage(res.message);
      if (refreshWorktree) await onWorktreeChanged();
      else await onAfterMutation();
    });

  const handleGenerateCommitMessage = async () => {
    if (busy || generatingAi) return;
    setGeneratingAi(true);
    setActionError('');
    try {
      const res = await window.electron.git.generateCommitMessage();
      if (!res.ok || !res.commitMessage) {
        setActionError(res.message || '生成提交信息失败');
        return;
      }
      setMessage(res.commitMessage);
      setInfoMessage(
        res.source === 'staged'
          ? '已根据暂存区改动生成提交信息'
          : '已根据工作区改动生成提交信息',
      );
      requestAnimationFrame(() => commitInputRef.current?.focus());
    } catch (e: unknown) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setGeneratingAi(false);
    }
  };

  const entries = status?.entries ?? [];
  const conflicted = entries.filter((e) => e.conflicted);
  const staged = entries.filter((e) => e.staged);
  const unstaged = entries.filter((e) => e.unstaged);

  const tryCommit = () => {
    if (busy || generatingAi) return;
    if (conflicted.length > 0) {
      setActionError('存在未解决的合并冲突，请先处理并暂存');
      return;
    }
    if (!message.trim()) {
      setActionError('请输入提交信息');
      return;
    }
    if (!amend && staged.length === 0) {
      if (unstaged.length > 0) {
        setConfirm({ kind: 'stageAllAndCommit', count: unstaged.length });
      } else {
        setActionError('没有可提交的更改');
      }
      return;
    }
    executeCommit(false);
  };

  const toggleAmend = (checked: boolean) => {
    setAmend(checked);
    setActionError('');
    if (checked && !message.trim() && status?.lastCommitSubject) {
      setMessage(status.lastCommitSubject);
    }
  };

  const branchLabel = status?.available
    ? status.branch || 'HEAD detached'
    : undefined;
  const syncBadge =
    status?.available &&
    ((status.ahead ?? 0) > 0 || (status.behind ?? 0) > 0)
      ? `${status.behind ? `↓${status.behind}` : ''}${
          status.ahead && status.behind ? ' ' : ''
        }${status.ahead ? `↑${status.ahead}` : ''}`
      : '';

  return (
    <div className="git-panel">
      <GitHeader
        enabled={enabled}
        status={status}
        loading={loading}
        busy={busy}
        branchLabel={branchLabel}
        syncBadge={syncBadge}
        onFetch={() =>
          handleRemoteOp(() => window.electron.git.fetch(), 'Fetch 失败')
        }
        onPull={() =>
          handleRemoteOp(() => window.electron.git.pull(), 'Pull 失败', true)
        }
        onPush={() =>
          handleRemoteOp(() => window.electron.git.push(), 'Push 失败')
        }
        onSync={() =>
          handleRemoteOp(() => window.electron.git.sync(), '同步失败', true)
        }
        onUndoLastCommit={() => setConfirm({ kind: 'undoLastCommit' })}
        onRefresh={() => void onRefresh()}
        onOpenBranchModal={() => {
          if (enabled && status?.available && !busy) {
            setBranchModalOpen(true);
          }
        }}
      />

      {!enabled ? (
        <div className="git-empty-state muted">还没有打开文件夹</div>
      ) : status && !status.available ? (
        <div className="git-empty-state muted">
          {status.message || '当前工作区不是 git 仓库'}
        </div>
      ) : (
        <>
          <GitCommitBox
            commitInputRef={commitInputRef}
            message={message}
            amend={amend}
            busy={busy}
            generatingAi={generatingAi}
            canAmend={Boolean(status?.hasHead)}
            hasChanges={entries.length > 0}
            conflictCount={conflicted.length}
            stagedCount={staged.length}
            unstagedCount={unstaged.length}
            branchLabel={branchLabel}
            infoMessage={infoMessage}
            actionError={actionError}
            onMessageChange={(val) => {
              setMessage(val);
              if (actionError) setActionError('');
            }}
            onToggleAmend={toggleAmend}
            onCommit={tryCommit}
            onGenerateAi={() => void handleGenerateCommitMessage()}
            onClearInfo={() => setInfoMessage('')}
            onClearError={() => setActionError('')}
          />

          <div className="git-groups-scroll">
            <GitChangesSection
              statusAvailable={Boolean(status?.available)}
              conflicted={conflicted}
              staged={staged}
              unstaged={unstaged}
              busy={busy}
              activeDiffKey={activeDiffKey}
              onOpenDiff={onOpenDiff}
              onOpenFile={onOpenFile}
              onStage={handleStage}
              onUnstage={handleUnstage}
              onRequestDiscardSingle={(entry) =>
                setConfirm({ kind: 'discardSingle', entry })
              }
              onRequestDiscardAll={(list) =>
                setConfirm({ kind: 'discardAll', entries: list })
              }
            />

            <GitStashSection
              enabled={enabled}
              status={status}
              hasChanges={entries.length > 0}
              busy={busy}
              runAction={runAction}
              onInfo={setInfoMessage}
              onError={setActionError}
              onWorktreeChanged={onWorktreeChanged}
              onRequestDrop={(stash) => setConfirm({ kind: 'dropStash', stash })}
            />

            <GitCommitHistorySection
              enabled={enabled}
              status={status}
              activeDiffKey={activeDiffKey}
              onOpenCommitDiff={onOpenCommitDiff}
              onError={setActionError}
            />
          </div>
        </>
      )}

      {branchModalOpen ? (
        <GitBranchModal
          busy={busy}
          runAction={runAction}
          onClose={() => setBranchModalOpen(false)}
          onSuccess={async (msg) => {
            setBranchModalOpen(false);
            if (msg) setInfoMessage(msg);
            await onWorktreeChanged();
          }}
        />
      ) : null}

      {confirm ? (
        <GitConfirmModal
          confirm={confirm}
          busy={busy}
          lastCommitSubject={status?.lastCommitSubject}
          onClose={() => setConfirm(null)}
          onDiscard={executeDiscard}
          onUndoLastCommit={executeUndoLastCommit}
          onStageAllAndCommit={() => executeCommit(true)}
          onDropStash={executeDropStash}
        />
      ) : null}
    </div>
  );
}
