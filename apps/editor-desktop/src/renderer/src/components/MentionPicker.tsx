export interface MentionOption {
  value: string;
  label: string;
  description?: string;
  kind: 'context' | 'file';
}

export function MentionPicker({
  results,
  active,
  onSelect,
  onHover,
}: {
  results: MentionOption[];
  active: number;
  onSelect: (option: MentionOption) => void;
  onHover: (index: number) => void;
}) {
  return (
    <div className="mention-picker" role="listbox" aria-label="@ 上下文与文件引用">
      {results.map((item, i) => (
        <button
          key={`${item.kind}:${item.value}`}
          type="button"
          role="option"
          aria-selected={i === active}
          className={`mention-picker-item${i === active ? ' active' : ''}${
            item.kind === 'context' ? ' is-context' : ''
          }`}
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect(item);
          }}
          onMouseEnter={() => onHover(i)}
        >
          {item.kind === 'context' ? (
            <span className="mention-picker-context-row">
              <span className="mention-picker-badge">{item.label}</span>
              {item.description ? (
                <span className="mention-picker-desc">{item.description}</span>
              ) : null}
            </span>
          ) : (
            <span className="mention-picker-path">{item.label}</span>
          )}
        </button>
      ))}
      {!results.length ? (
        <div className="muted small mention-empty">没有匹配的文件或上下文</div>
      ) : null}
    </div>
  );
}
