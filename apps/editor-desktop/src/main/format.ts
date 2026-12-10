import { spawn } from 'child_process';
import { extname } from 'path';
import type {
  FormatDocumentRequest,
  FormatDocumentResult,
} from '../shared/inline-edit.js';

function runGofmt(content: string): Promise<FormatDocumentResult> {
  return new Promise((resolve) => {
    const child = spawn('gofmt', [], { windowsHide: true });
    let stdout = '';
    let settled = false;

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });

    child.on('error', () => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, unsupported: true });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      if (code === 0) {
        resolve({
          ok: true,
          formatted: stdout,
          changed: stdout !== content,
        });
      } else {
        resolve({ ok: false, unsupported: true });
      }
    });

    child.stdin.end(content, 'utf8');
  });
}

/** 使用 Prettier（或 .go 下的 gofmt）格式化工作区文件内容；不支持的语言返回 unsupported 供前端回退 Monaco */
export async function formatWorkspaceContent(
  targetPath: string,
  req: FormatDocumentRequest,
): Promise<FormatDocumentResult> {
  const ext = extname(req.path || targetPath || '').toLowerCase();
  if (ext === '.go') {
    return runGofmt(req.content);
  }

  const resolvedFile = targetPath || req.path || 'untitled.txt';

  try {
    const prettier = await import('prettier');
    const info = await prettier.getFileInfo(resolvedFile, {
      resolveConfig: true,
    });
    if (info.ignored || !info.inferredParser) {
      return { ok: false, unsupported: true };
    }

    const resolvedConfig =
      (await prettier
        .resolveConfig(resolvedFile, { editorconfig: true })
        .catch(() => null)) ?? {};

    const formatted = await prettier.format(req.content, {
      ...resolvedConfig,
      filepath: resolvedFile,
      tabWidth: resolvedConfig.tabWidth ?? req.tabSize ?? 2,
    });

    return {
      ok: true,
      formatted,
      changed: formatted !== req.content,
    };
  } catch (e: unknown) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
