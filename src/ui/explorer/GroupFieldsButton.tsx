import { CirclePlus } from 'lucide-react';
import { useEffect, useMemo, type FocusEvent } from 'react';
import { useMenuDismiss } from './ColumnMenu';
import { MartFields, type ConfigMart } from './MartFields';
import { Panel } from './MenuParts';

/**
 * The (+) at the right end of a data mart's group cell: it opens that mart's fields, the same checklist its row in the config menu opens.
 * Grey, and there only while the cell is hovered or focused; its place is kept either way, so the title does not shift.
 * The grid holds the open panel (`GroupFieldsPanel`), so unticking the mart's last column takes its cell away but not the panel.
 */
export function GroupFieldsButton({ path, title, expanded, onToggle }: { path: string; title: string; expanded: boolean; onToggle: (button: HTMLElement) => void }) {
  return (
    <button type="button" aria-label={`Add fields of ${title}`} aria-haspopup="dialog" aria-expanded={expanded} data-group-add={path}
      className="dm-ctl dm-gh-add dm-reveal" onClick={(e) => onToggle(e.currentTarget)}>
      <CirclePlus size={14} aria-hidden />
    </button>
  );
}

/**
 * The fields panel a group cell's (+) opened. It stays where it opened while the mart's cell comes and goes (a pinned panel), and closes
 * on Escape, a press or scroll outside, Tab out of it, or a window resize once its (+) is gone (there is nothing left to place it by).
 * `button` finds the mart's (+) as the page has it now (null once it is gone): a press on it toggles the panel, and a scroll of anything holding it closes the panel.
 */
export function GroupFieldsPanel({ mart, anchor, button, visible, onChange, onClose }: {
  mart: ConfigMart; anchor: HTMLElement; button: () => HTMLElement | null; visible: string[]; onChange: (cols: string[]) => void;
  /** `refocus`: give focus back to the (+), or to the grid when the (+) is gone. */
  onClose: (refocus: boolean) => void;
}) {
  const held = useMemo(() => ({ get current() { return button(); } }), [button]);
  // A field's column menu opened from the checklist is one of its panels.
  useMenuDismiss(true, held, () => onClose(false), '[data-column-menu]');
  useEffect(() => {
    const onResize = () => { if (!anchor.isConnected) onClose(false); };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [anchor, onClose]);
  // Tab out of the panel (or out of a field's menu opened from it) closes it, and focus stays where Tab put it.
  const onBlur = (e: FocusEvent) => {
    const to = e.relatedTarget as Element | null;
    if (to && !to.closest('[data-column-menu]') && !to.closest('[data-group-add]')) onClose(false);
  };
  return (
    <Panel anchor={anchor} mode="below" role="dialog" config pinned label={mart.title} onEscape={() => onClose(true)} focusSeq={1} className="dm-menu-sub">
      <div className="px-3" onBlur={onBlur}><MartFields mart={mart} visible={visible} onChange={onChange} /></div>
    </Panel>
  );
}
