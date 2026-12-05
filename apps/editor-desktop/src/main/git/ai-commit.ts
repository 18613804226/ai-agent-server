import { resolve } from 'path';
import type { GitGenerateCommitResult } from '../../shared/git.js';
import { getConfig } from '../config.js';
import { providerHasKey, resolveModel } from '../agent/model.js';
import {
  execGit,
  formatGitError,
  readWorktreeText,
  repoRootFor,
} from './core.js';
import { gitStatus } from './status.js';

function resolveCommitModel() {
  const cfg = getConfig();
  try {
    return resolveModel(cfg.providers, cfg.selectedModel);
  } catch {
    for (const provider of cfg.providers) {
      if (providerHasKey(provider) && provider.models.length > 0) {
        return resolveModel(cfg.providers, provider.models[0].id);
      }
    }
    return null;
  }
}

function sanitizeGeneratedCommit(raw: string): string {
  let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenced = text.match(/^```(?:\w+)?\s*\n([\s\S]*?)\n```$/);
  if (fenced) text = fenced[1].trim();
  text = text.replace(/^["'`]+|["'`]+$/g, '').trim();
  return text;
}

/** 调用当前配置的 AI 模型，根据暂存区或工作区 diff 生成 Commit Message */
export async function gitGenerateCommitMessage(
  roots: string[],
): Promise<GitGenerateCommitResult> {
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { ok: false, message: '当前工作区不是 git 仓库' };

  const resolved = resolveCommitModel();
  if (!resolved) {
    return {
      ok: false,
      message: '未配置可用的 AI 模型，请先在「设置 → 提供商」中配置 API Key',
    };
  }

  try {
    const [stagedStatRes, stagedDiffRes] = await Promise.all([
      execGit(repoRoot, ['diff', '--cached', '--stat']),
      execGit(repoRoot, ['diff', '--cached', '--no-color'], {
        maxBuffer: 5 * 1024 * 1024,
      }),
    ]);

    let source: 'staged' | 'worktree' = 'staged';
    let statText = stagedStatRes.stdout.trim();
    let diffText = stagedDiffRes.stdout.trim();

    if (!statText && !diffText) {
      source = 'worktree';
      const [wtStatRes, wtDiffRes, statusRes] = await Promise.all([
        execGit(repoRoot, ['diff', '--stat']),
        execGit(repoRoot, ['diff', '--no-color'], {
          maxBuffer: 5 * 1024 * 1024,
        }),
        gitStatus(roots),
      ]);
      statText = wtStatRes.stdout.trim();
      diffText = wtDiffRes.stdout.trim();

      const untracked = statusRes.entries.filter((e) => e.untracked);
      if (untracked.length) {
        const snippets: string[] = [];
        let budget = 6000;
        for (const entry of untracked.slice(0, 15)) {
          const read = readWorktreeText(resolve(repoRoot, entry.gitPath));
          if (!read.exists || read.binary || read.tooLarge || budget <= 0) {
            snippets.push(`新文件：${entry.gitPath}`);
            continue;
          }
          const slice = read.text.slice(0, Math.min(1500, budget));
          budget -= slice.length;
          snippets.push(
            `新文件 ${entry.gitPath}:\n${slice}${
              read.text.length > slice.length ? '\n…（已截断）' : ''
            }`,
          );
        }
        const untrackedSummary = `未跟踪文件（${untracked.length} 个）：\n${snippets.join('\n\n')}`;
        diffText = diffText
          ? `${diffText}\n\n${untrackedSummary}`
          : untrackedSummary;
      }
    }

    if (!statText && !diffText) {
      return { ok: false, message: '当前没有可用于生成提交信息的改动' };
    }

    const recentLog = await execGit(
      repoRoot,
      ['log', '-n', '8', '--pretty=%s'],
      { timeout: 10_000 },
    )
      .then((r) => r.stdout.trim())
      .catch(() => '');

    const MAX_DIFF_CHARS = 12_000;
    const header = statText ? `变更摘要:\n${statText}\n\n` : '';
    const remain = Math.max(2000, MAX_DIFF_CHARS - header.length);
    const bodyDiff =
      diffText.length > remain
        ? `${diffText.slice(0, remain)}\n…（diff 已截断）`
        : diffText;

    const systemPrompt = [
      '你是一个专业的代码提交信息助手。请根据提供的 Git 变更生成清晰准确的 Commit Message。',
      '要求：',
      '1. 只输出 Commit Message 本身，不要加 Markdown 代码块、引号或任何额外解释。',
      '2. 使用 Conventional Commits 风格（如 feat / fix / refactor / style / docs / chore）。',
      '3. 语言和格式尽量延续最近提交记录；若无历史记录或历史为中文，则使用简洁中文描述（如 feat(editor): 新增分支管理与同步）。',
      '4. 首行控制在 72 字符以内；只有当改动跨多个模块时，才空一行补 2-4 条简短要点。',
    ].join('\n');

    const userPrompt = [
      `改动来源：${source === 'staged' ? '暂存区 (staged)' : '工作区 (unstaged)'}`,
      recentLog ? `最近提交记录参考：\n${recentLog}` : '',
      `${header}详细改动：\n${bodyDiff}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const completion = await resolved.client.chat.completions.create({
      model: resolved.model.id,
      temperature: 0.2,
      max_tokens: 512,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    });

    const content = completion.choices?.[0]?.message?.content ?? '';
    const commitMessage = sanitizeGeneratedCommit(content);
    if (!commitMessage) {
      return { ok: false, message: '模型未返回有效的提交信息' };
    }
    return { ok: true, commitMessage, source };
  } catch (e: unknown) {
    return {
      ok: false,
      message: formatGitError(e, '生成提交信息失败'),
    };
  }
}
