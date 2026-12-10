import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeRoots, type WorkspaceRootsInput } from './tools.js';

const RULE_FILE_NAMES = ['AGENTS.md', '.cursorrules'] as const;
const MAX_RULE_FILE_CHARS = 8000;
const MAX_RULE_FILE_BYTES = 256 * 1024;

export interface ProjectRuleFile {
  rootName: string;
  fileName: string;
  content: string;
}

/** 扫描每个工作区根目录下的 AGENTS.md / .cursorrules 项目规则文件 */
export function loadProjectRules(
  rootsInput: WorkspaceRootsInput,
): ProjectRuleFile[] {
  const roots = normalizeRoots(rootsInput);
  const out: ProjectRuleFile[] = [];

  for (const root of roots) {
    for (const fileName of RULE_FILE_NAMES) {
      const abs = join(root.path, fileName);
      try {
        if (!existsSync(abs)) continue;
        const st = statSync(abs);
        if (!st.isFile() || st.size === 0 || st.size > MAX_RULE_FILE_BYTES) {
          continue;
        }
        const raw = readFileSync(abs, 'utf8').trim();
        if (!raw) continue;
        const content =
          raw.length > MAX_RULE_FILE_CHARS
            ? `${raw.slice(0, MAX_RULE_FILE_CHARS)}\n…（已截断）`
            : raw;
        out.push({ rootName: root.name, fileName, content });
      } catch {
        /* 忽略不可读或权限受限的规则文件 */
      }
    }
  }

  return out;
}

/** 将已加载的项目规则格式化为可注入 System Prompt 的文本块 */
export function formatProjectRulesSection(
  rootsInput: WorkspaceRootsInput,
  maxTotalChars = 12000,
): string {
  const rules = loadProjectRules(rootsInput);
  if (!rules.length) return '';

  const chunks: string[] = [];
  let remaining = Math.max(500, maxTotalChars);

  for (const rule of rules) {
    if (remaining <= 0) break;
    const header = `--- ${rule.rootName}/${rule.fileName} ---\n`;
    if (remaining <= header.length + 32) break;
    const budget = remaining - header.length;
    const body =
      rule.content.length > budget
        ? `${rule.content.slice(0, budget)}\n…（已截断）`
        : rule.content;
    const chunk = `${header}${body}`;
    chunks.push(chunk);
    remaining -= chunk.length + 2;
  }

  return chunks.join('\n\n');
}
