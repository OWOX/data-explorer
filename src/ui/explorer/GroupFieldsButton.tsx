import { CirclePlus } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { useMenuDismiss } from './ColumnMenu';
import { MartFields, type ConfigMart } from './MartFields';
import { Panel } from './MenuParts';

/**
 * The (+) at the right end of a data mart's group cell: it opens that mart's fields, the same checklist its row in the config menu opens.
 * Grey, and there only while the cell is hovered or focused; its place is kept either way, so the title does not shift.
 */
export function GroupFieldsButton({ mart, visible, onChange }: { mart: ConfigMart; visible: string[]; onChange: (cols: string[]) => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const holder = useRef<HTMLSpanElement>(null);
  const close = useCallback((refocus = true) => { setAnchor(null); if (refocus) button.current?.focus(); }, []);
  // A field's column menu opened from the checklist is one of its panels.
  useMenuDismiss(!!anchor, holder, () => close(false), '[data-column-menu]');
  return (
    <span ref={holder} className="inline-flex shrink-0">
      <button ref={button} type="button" aria-label={`Add fields of ${mart.title}`} aria-haspopup="dialog" aria-expanded={!!anchor} data-group-add
        className="dm-ctl dm-gh-add dm-reveal" onClick={(e) => { const a = e.currentTarget; setAnchor((cur) => (cur ? null : a)); }}>
        <CirclePlus size={14} aria-hidden />
      </button>
      {anchor && (
        <Panel anchor={anchor} mode="below" role="dialog" config pinned label={mart.title} onEscape={() => close()} focusSeq={1} className="dm-menu-sub">
          <div className="px-3"><MartFields mart={mart} visible={visible} onChange={onChange} /></div>
        </Panel>
      )}
    </span>
  );
}
