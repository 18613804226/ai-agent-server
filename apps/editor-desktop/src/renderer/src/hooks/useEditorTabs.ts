import { useCallback, useRef, useState } from 'react';
import { cleanIpcError, isFileMissingError } from '../errors';
import { isImageFile } from '../fileIcons';
import { notifyLspSave } from '../lsp/monacoLsp';
import type { FileChange } from '../mode/types';
import type { AgentBackend, EditorTab } from './useAgentRun';

export interface TabClosePrompt {
  paths: string[];
  dirtyPaths: string[];
  index: number;
}

/** 编辑器标签：打开/关闭/保存/切换，以及未保存关闭确认 */
export function useEditorTabs({
  backend,
  setActiveDiff,
  setError,
  onInfo,
}: {
  backend: AgentBackend;
  setActiveDiff: (v: FileChange | null) => void;
  setError: (v: string) => void;
  onInfo?: (v: string) => void;
}) {
  const [editorTabs, setEditorTabs] = useState<EditorTab[]>([]);
  const [tabContextMenu, setTabContextMenu] = useState<{
    x: number;
    y: number;
    path: string;
  } | null>(null);
  const [tabClosePrompt, setTabClosePrompt] = useState<TabClosePrompt | null>(
    null,
  );
  const [tabCloseSaving, setTabCloseSaving] = useState(false);
  const [tabCloseError, setTabCloseError] = useState('');
  const [activeFile, setActiveFile] = useState('');
  const [fileContent, setFileContentState] = useState('');
  const [savedContent, setSavedContentState] = useState('');

  const openFileRequestRef = useRef(0);
  const tabClosePromptBusyRef = useRef(false);

  const setFileContent = (content: string) => {
    setFileContentState(content);
    if (activeFile) {
      setEditorTabs((tabs) =>
        tabs.map((tab) =>
          tab.path === activeFile ? { ...tab, content } : tab,
        ),
      );
    }
  };

  const setSavedContent = (content: string) => {
    setSavedContentState(content);
    if (activeFile) {
      setEditorTabs((tabs) =>
        tabs.map((tab) =>
          tab.path === activeFile ? { ...tab, savedContent: content } : tab,
        ),
      );
    }
  };

  const openFile = async (path: string, fallbackDiff?: FileChange) => {
    const requestId = ++openFileRequestRef.current;
    try {
      setActiveDiff(null);
      const existing = editorTabs.find((tab) => tab.path === path);
      if (existing && !existing.missingError) {
        setActiveFile(path);
        setFileContentState(existing.content);
        setSavedContentState(existing.savedContent);
        return;
      }

      if (isImageFile(path)) {
        if (!backend.workspace.readImage) {
          throw new Error('当前模式不支持内置图片预览');
        }
        const img = await backend.workspace.readImage(path);
        const imageTab: EditorTab = {
          path,
          content: '',
          savedContent: '',
          kind: 'image',
          imageUrl: img.dataUrl,
          imageSizeBytes: img.sizeBytes,
          imageMime: img.mime,
          missingError: undefined,
          diskConflictContent: undefined,
        };
        setEditorTabs((tabs) => {
          const has = tabs.some((tab) => tab.path === path);
          if (!has) return [...tabs, imageTab];
          return tabs.map((tab) => (tab.path === path ? imageTab : tab));
        });
        if (requestId === openFileRequestRef.current) {
          setActiveFile(path);
          setFileContentState('');
          setSavedContentState('');
        }
        return;
      }

      const content = await backend.workspace.readFile(path);
      setEditorTabs((tabs) => {
        const has = tabs.some((tab) => tab.path === path);
        if (!has)
          return [...tabs, { path, content, savedContent: content, kind: 'text' }];
        return tabs.map((tab) =>
          tab.path === path
            ? {
                path,
                content,
                savedContent: content,
                kind: 'text',
                missingError: undefined,
                diskConflictContent: undefined,
              }
            : tab,
        );
      });
      if (requestId === openFileRequestRef.current) {
        setActiveFile(path);
        setFileContentState(content);
        setSavedContentState(content);
      }
    } catch (e: unknown) {
      const { message, detail } = cleanIpcError(e);
      if (isFileMissingError(message)) {
        if (
          fallbackDiff &&
          (fallbackDiff.after !== undefined || fallbackDiff.before !== undefined)
        ) {
          if (requestId === openFileRequestRef.current) {
            setActiveDiff(fallbackDiff);
            onInfo?.(`工作区未找到 ${fallbackDiff.path}，已打开消息中的改动快照`);
          }
          return;
        }
        setEditorTabs((tabs) => {
          const has = tabs.some((tab) => tab.path === path);
          if (!has) {
            return [
              ...tabs,
              { path, content: '', savedContent: '', missingError: message },
            ];
          }
          return tabs.map((tab) =>
            tab.path === path
              ? { ...tab, content: '', savedContent: '', missingError: message }
              : tab,
          );
        });
        if (requestId === openFileRequestRef.current) {
          setActiveFile(path);
          setFileContentState('');
          setSavedContentState('');
        }
        return;
      }
      setError(detail ? `${message}\n${detail}` : message);
    }
  };

  const removeEditorTabs = (paths: string[]) => {
    const pathsToClose = new Set(paths);
    const nextTabs = editorTabs.filter((tab) => !pathsToClose.has(tab.path));
    setEditorTabs(nextTabs);
    if (!pathsToClose.has(activeFile)) return;

    const closedIndex = editorTabs.findIndex((tab) => tab.path === activeFile);
    const nextTab = nextTabs[Math.max(0, closedIndex - 1)];
    setActiveDiff(null);
    setActiveFile(nextTab?.path ?? '');
    setFileContentState(nextTab?.content ?? '');
    setSavedContentState(nextTab?.savedContent ?? '');
  };

  const requestCloseEditorTabs = (paths: string[]) => {
    const tabsToClose = editorTabs.filter((tab) => paths.includes(tab.path));
    if (!tabsToClose.length) return;

    const dirtyPaths = tabsToClose
      .filter(
        (tab) =>
          tab.kind !== 'image' &&
          !tab.missingError &&
          tab.content !== tab.savedContent,
      )
      .map((tab) => tab.path);
    if (!dirtyPaths.length) {
      removeEditorTabs(tabsToClose.map((tab) => tab.path));
      return;
    }

    setTabCloseError('');
    setTabClosePrompt({
      paths: tabsToClose.map((tab) => tab.path),
      dirtyPaths,
      index: 0,
    });
  };

  const respondToTabClosePrompt = async (
    choice: 'save' | 'discard' | 'cancel',
  ) => {
    const prompt = tabClosePrompt;
    if (!prompt || tabClosePromptBusyRef.current) return;
    if (choice === 'cancel') {
      setTabClosePrompt(null);
      setTabCloseError('');
      return;
    }

    tabClosePromptBusyRef.current = true;
    setTabCloseSaving(true);
    try {
      const path = prompt.dirtyPaths[prompt.index];
      if (choice === 'save') {
        const tab = editorTabs.find((item) => item.path === path);
        if (tab) {
          if (!backend.workspace.writeFile) {
            setTabCloseError(`当前工作区不支持保存文件：${path}`);
            return;
          }
          await backend.workspace.writeFile(path, tab.content);
          setEditorTabs((tabs) =>
            tabs.map((item) =>
              item.path === path
                ? { ...item, savedContent: item.content }
                : item,
            ),
          );
          if (activeFile === path) setSavedContentState(tab.content);
        }
      }

      if (prompt.index + 1 < prompt.dirtyPaths.length) {
        setTabClosePrompt({ ...prompt, index: prompt.index + 1 });
      } else {
        setTabClosePrompt(null);
        removeEditorTabs(prompt.paths);
      }
      setTabCloseError('');
      setError('');
    } catch (e: unknown) {
      setTabCloseError(e instanceof Error ? e.message : String(e));
    } finally {
      tabClosePromptBusyRef.current = false;
      setTabCloseSaving(false);
    }
  };

  const selectEditorTab = (path: string) => {
    openFileRequestRef.current += 1;
    const tab = editorTabs.find((item) => item.path === path);
    if (!tab) return;
    setActiveDiff(null);
    setActiveFile(path);
    setFileContentState(tab.content);
    setSavedContentState(tab.savedContent);
  };

  const activeTab = editorTabs.find((item) => item.path === activeFile);
  const dirty =
    Boolean(activeFile) &&
    activeTab?.kind !== 'image' &&
    !activeTab?.missingError &&
    fileContent !== savedContent;

  const saveCurrent = useCallback(
    async (overrideContent?: string) => {
      if (
        !activeFile ||
        activeTab?.kind === 'image' ||
        activeTab?.missingError ||
        !backend.workspace.writeFile
      )
        return;
      const contentToSave =
        overrideContent !== undefined ? overrideContent : fileContent;
      try {
        await backend.workspace.writeFile(activeFile, contentToSave);
        notifyLspSave(activeFile, contentToSave);
        if (overrideContent !== undefined) {
          setFileContentState(contentToSave);
        }
        setSavedContent(contentToSave);
        setEditorTabs((tabs) =>
          tabs.map((item) =>
            item.path === activeFile
              ? {
                  ...item,
                  content: contentToSave,
                  savedContent: contentToSave,
                  diskConflictContent: undefined,
                }
              : item,
          ),
        );
        setError('');
      } catch (e: any) {
        setError(e?.message || String(e));
      }
    },
    [
      activeFile,
      activeTab?.kind,
      activeTab?.missingError,
      fileContent,
      backend,
      setFileContentState,
      setSavedContent,
      setError,
    ],
  );

  /** 保存所有未保存（dirty）的文件 */
  const saveAllDirty = useCallback(async () => {
    if (!backend.workspace.writeFile) return;
    for (const tab of editorTabs) {
      if (
        tab.kind === 'image' ||
        tab.missingError ||
        tab.content === tab.savedContent
      )
        continue;
      try {
        await backend.workspace.writeFile(tab.path, tab.content);
        notifyLspSave(tab.path, tab.content);
        // 直接更新被保存标签的 savedContent：setSavedContent 只作用于
        // activeFile，用它会导致非活动标签的未保存圆点不消失。
        setEditorTabs((tabs) =>
          tabs.map((item) =>
            item.path === tab.path
              ? {
                  ...item,
                  savedContent: item.content,
                  diskConflictContent: undefined,
                }
              : item,
          ),
        );
        if (tab.path === activeFile) setSavedContentState(tab.content);
        setError('');
      } catch (e: any) {
        setError(e?.message || String(e));
      }
    }
  }, [editorTabs, backend, activeFile, setError]);

  /** 放弃当前未保存草稿，重新从磁盘加载最新内容 */
  const reloadTabFromDisk = useCallback(
    async (path: string) => {
      try {
        const content = await backend.workspace.readFile(path);
        setEditorTabs((tabs) =>
          tabs.map((item) =>
            item.path === path
              ? {
                  ...item,
                  content,
                  savedContent: content,
                  kind: 'text',
                  missingError: undefined,
                  diskConflictContent: undefined,
                }
              : item,
          ),
        );
        if (path === activeFile) {
          setFileContentState(content);
          setSavedContentState(content);
        }
      } catch (e: unknown) {
        const { message, detail } = cleanIpcError(e);
        setError(detail ? `${message}\n${detail}` : message);
      }
    },
    [backend, activeFile, setError],
  );

  /** 忽略外部磁盘冲突提示，继续保留当前编辑器里的修改 */
  const dismissTabDiskConflict = useCallback((path: string) => {
    setEditorTabs((tabs) =>
      tabs.map((item) =>
        item.path === path
          ? { ...item, diskConflictContent: undefined }
          : item,
      ),
    );
  }, []);

  return {
    editorTabs,
    setEditorTabs,
    tabContextMenu,
    setTabContextMenu,
    tabClosePrompt,
    setTabClosePrompt,
    tabCloseSaving,
    setTabCloseSaving,
    tabCloseError,
    setTabCloseError,
    activeFile,
    setActiveFile,
    fileContent,
    setFileContentState,
    savedContent,
    setSavedContentState,
    setFileContent,
    setSavedContent,
    openFile,
    removeEditorTabs,
    requestCloseEditorTabs,
    respondToTabClosePrompt,
    selectEditorTab,
    saveCurrent,
    saveAllDirty,
    reloadTabFromDisk,
    dismissTabDiskConflict,
    dirty,
  };
}
