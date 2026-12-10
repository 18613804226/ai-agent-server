import { formatProjectRulesSection } from '@repo/editor-agent';
import type {
  InlineEditRequest,
  InlineEditResult,
} from '../../shared/inline-edit.js';
import { getConfig } from '../config.js';
import { providerHasKey, resolveModel } from './model.js';

export function resolveInlineModel() {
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

/** 剥离推理标签与单个首尾 Markdown 代码围栏，保留首行缩进，并允许返回空字符串（用于删除代码场景） */
export function extractInlineCode(raw: string): string {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const normalized = withoutThink
    .replace(/\r\n/g, '\n')
    .replace(/^\n+|\n+$/g, '');
  const lines = normalized.split('\n');
  if (
    lines.length >= 2 &&
    /^\s*```[\w.-]*\s*$/.test(lines[0]) &&
    /^\s*```\s*$/.test(lines[lines.length - 1])
  ) {
    return lines.slice(1, -1).join('\n');
  }
  return normalized;
}

/** 调用当前 AI 模型生成行内代码修改或光标处插入代码 */
export async function runInlineEdit(
  roots: string[],
  req: InlineEditRequest,
  signal?: AbortSignal,
): Promise<InlineEditResult> {
  const resolved = resolveInlineModel();
  if (!resolved) {
    return {
      ok: false,
      error: '未配置可用的 AI 模型，请先在「设置 → 提供商」中配置 API Key',
    };
  }

  const rulesBlock = roots.length ? formatProjectRulesSection(roots, 4000) : '';
  const hasSelection = req.selectedCode.length > 0;

  const systemPrompt = [
    '你是一个精准的编辑器行内代码改写助手（Cursor Ctrl+K 模式）。',
    hasSelection
      ? '用户选中了一段代码并给出了修改指令，请只输出替换 <SELECTED_CODE> 后的完整代码。'
      : '用户把光标停在某处并给出了生成指令，请只输出应插入在 <PREFIX> 与 <SUFFIX> 之间的代码。',
    '严格要求：',
    '1. 只输出最终代码，不要输出任何解释、开场白、结语或注释说明。',
    '2. 不要使用 Markdown 代码围栏（```），也不要重复 <PREFIX> 或 <SUFFIX> 里已经存在的代码行。',
    '3. 严格保持原文件的语言特性与缩进风格（空格数 / Tab、引号、分号）。',
    '4. 如果指令要求删除选中代码，请输出一对空的 ``` ``` 代码围栏表示清空。',
    rulesBlock
      ? `\n【项目规则（请遵守）】\n${rulesBlock}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const userPrompt = [
    `文件：${req.path}（语言：${req.language || 'plaintext'}，目标行：${req.startLine}-${req.endLine}）`,
    `指令：${req.instruction}`,
    `<PREFIX>\n${req.prefixContext}\n</PREFIX>`,
    hasSelection
      ? `<SELECTED_CODE>\n${req.selectedCode}\n</SELECTED_CODE>`
      : '<CURSOR_HERE />',
    `<SUFFIX>\n${req.suffixContext}\n</SUFFIX>`,
  ].join('\n\n');

  try {
    const completion = await resolved.client.chat.completions.create(
      {
        model: resolved.model.id,
        temperature: 0.2,
        max_tokens: 4096,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      },
      signal ? { signal } : undefined,
    );

    const raw = completion.choices?.[0]?.message?.content ?? '';
    if (!raw && completion.choices?.[0]?.finish_reason !== 'stop') {
      return { ok: false, error: '模型未返回有效代码' };
    }
    return { ok: true, code: extractInlineCode(raw) };
  } catch (e: unknown) {
    if (
      signal?.aborted ||
      (e instanceof Error && e.name === 'AbortError')
    ) {
      return { ok: false, error: '已取消' };
    }
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
