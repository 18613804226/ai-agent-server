import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface MarkdownPreviewProps {
  content: string;
  className?: string;
}

/** Markdown 实时预览视图，复用欢迎页 Markdown 排版规范（GFM 表格/任务列表/代码块） */
export function MarkdownPreview({ content, className }: MarkdownPreviewProps) {
  return (
    <div className={className ? `md-preview ${className}` : 'md-preview'}>
      <div className="md-preview-inner">
        {content.trim() ? (
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
        ) : (
          <p className="md-preview-empty">暂无 Markdown 内容</p>
        )}
      </div>
    </div>
  );
}
