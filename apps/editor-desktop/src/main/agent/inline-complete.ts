import { formatProjectRulesSection } from '@repo/editor-agent';
import type {
  InlineCompleteRequest,
  InlineCompleteResult,
} from '../../shared/inline-edit.js';
import { resolveInlineModel } from './inline-edit.js';

/** 清理推理标签、多余代码围栏与首尾重迭片段，保留补全所需的精确前导空格 */
export function extractInlineSuggestion(
  raw: string,
  prefix: string,
  suffix: string,
): string {
  let cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/\r\n/g, '\n');

  // 仅当整体被单个 Markdown 代码围栏包裹时剥离围栏（避免误删内部反引号）
  const fenced = cleaned.match(/^\s*```[\w.-]*\n([\s\S]*?)\n?```\s*$/);
  if (fenced) {
    cleaned = fenced[1];
  } else {
    cleaned = cleaned.replace(/^\n+/, '').replace(/\s+$/, (ws) => {
      // 保留换行前的尾部空白没有意义，只去掉末尾纯换行
      return ws.includes('\n') ? '' : ws;
    });
  }

  if (!cleaned) return '';

  // 若模型误重复了光标当前行的末尾前缀，截掉重叠部分
  const currentLinePrefix = prefix.split('\n').pop() ?? '';
  if (
    currentLinePrefix.trim().length >= 2 &&
    cleaned.startsWith(currentLinePrefix)
  ) {
    cleaned = cleaned.slice(currentLinePrefix.length);
  }

  // 若补全末尾和光标后继前缀完全重叠，裁掉重叠以免出现重复括号/语句
  const nextLineSuffix = (suffix.split('\n')[0] ?? '').trimEnd();
  if (nextLineSuffix.length >= 2) {
    const maxCheck = Math.min(cleaned.length, nextLineSuffix.length);
    for (let overlap = maxCheck; overlap >= 2; overlap -= 1) {
      if (cleaned.endsWith(nextLineSuffix.slice(0, overlap))) {
        cleaned = cleaned.slice(0, cleaned.length - overlap);
        break;
      }
    }
  }

  return cleaned;
}

/** 调用当前模型生成光标处灰色幽灵续写建议（FIM 模式） */
export async function runInlineComplete(
  roots: string[],
  req: InlineCompleteRequest,
  signal?: AbortSignal,
): Promise<InlineCompleteResult> {
  const resolved = resolveInlineModel();
  if (!resolved) {
    return { ok: true, suggestion: '' };
  }

  const rulesBlock = roots.length ? formatProjectRulesSection(roots, 1500) : '';
  const systemPrompt = [
    '你是一个代码编辑器自动续写引擎（Fill-In-The-Middle / Copilot Ghost Text）。',
    '根据 <PREFIX> 与 <SUFFIX> 之间的上下文，输出紧接在光标位置插入的补全文本。',
    '严格要求：',
    '1. 只输出纯代码或文本本身，严禁任何解释、前缀标签或 Markdown ``` 代码围栏。',
    '2. 不要重复 <PREFIX> 已经写完的内容，也不要重复 <SUFFIX> 开头已有的代码。',
    '3. 补全长度精简自然（通常补完当前行或 1～6 行紧接着的逻辑块即可），保持原缩进风格。',
    '4. 如果没有把握或当前位置不需要补全，返回空内容。',
    rulesBlock ? `\n【项目规则（参考）】\n${rulesBlock}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const userPrompt = [
    `文件：${req.path}（语言：${req.language || 'plaintext'}，光标：第 ${req.line} 行第 ${req.column} 列）`,
    `<PREFIX>\n${req.prefix}\n</PREFIX><CURSOR /><SUFFIX>\n${req.suffix}\n</SUFFIX>`,
  ].join('\n\n');

  try {
    const completion = await resolved.client.chat.completions.create(
      {
        model: resolved.model.id,
        temperature: 0.15,
        max_tokens: 180,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      },
      signal ? { signal } : undefined,
    );

    const raw = completion.choices?.[0]?.message?.content ?? '';
    return {
      ok: true,
      suggestion: extractInlineSuggestion(raw, req.prefix, req.suffix),
    };
  } catch (e: unknown) {
    if (
      signal?.aborted ||
      (e instanceof Error && e.name === 'AbortError')
    ) {
      return { ok: false, error: 'aborted' };
    }
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
