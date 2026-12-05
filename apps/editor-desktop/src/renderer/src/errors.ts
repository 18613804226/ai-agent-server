export interface AppToast {
  id: string;
  message: string;
  detail?: string;
  kind: 'error' | 'warn' | 'info';
}

const IPC_PREFIX_RE = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i;

/** 剥离 Electron IPC 包装的英文技术前缀，同时保留原始详情便于展开排查 */
export function cleanIpcError(err: unknown): {
  message: string;
  detail?: string;
} {
  const raw = (err instanceof Error ? err.message : String(err ?? '')).trim();
  if (!raw) return { message: '操作失败' };

  const stripped = raw.replace(IPC_PREFIX_RE, '').trim();
  let message = stripped || raw;

  if (/^二进制文件，无法读取：/.test(message)) {
    message = message.replace(/^二进制文件，无法读取：/, '无法预览二进制文件：');
  }

  return {
    message,
    detail: raw !== message ? raw : undefined,
  };
}

/** 是否为文件不存在 / 已被移动错误 */
export function isFileMissingError(message: string): boolean {
  return /文件不存在|ENOENT|no such file/i.test(message);
}
