import { CirclePlus } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, type FocusEvent, type KeyboardEvent } from 'react';
import { useMenuDismiss } from './ColumnMenu';
import { MartFields, type ConfigMart } from './MartFields';
import { Panel } from './MenuParts';

/**
 * The (+) at the right end of a data mart's group cell: it opens that mart's fields, the same checklist its row in the config menu opens.
 * Grey, and there only while the cell is hovered or focused; its place is kept either way, so the title does not shift.
 * The grid holds the open panel (`GroupFieldsPanel`), so unticking the mart's last column takes its cell away but not the panel.
 */
export function GroupFieldsButton({ path, title, expanded, onToggle, onMount }: { path: string; title: string; expanded: boolean; onToggle: (button: HTMLElement) => void; /** The (+) of an open panel came back (its mart got a column again): the panel is placed by it from now on. */ onMount: (button: HTMLElement) => void }) {
  const el = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { if (expanded && el.current) onMount(el.current); }, [expanded, onMount]);
  return (
    <button ref={el} type="button" aria-label={`Add fields of ${title}`} aria-haspopup="dialog" aria-expanded={expanded} data-group-add={path}
      className="dm-ctl dm-gh-add dm-reveal" onClick={(e) => onToggle(e.currentTarget)}>
      <CirclePlus size={14} aria-hidden />
    </button>
  );
}

/**
 * The fields panel a group cell's (+) opened. It stays where it opened while the mart's cell comes and goes (a pinned panel), and closes
 * on Escape, a press or scroll outside, Tab out of it, or a window resize while its (+) is gone (there is nothing left to place it by).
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
  // Tab past the panel's last control, or Shift+Tab before its first, closes it and gives focus back to the (+): nothing may follow the
  // panel on the page, and focus would leave it open behind. A field's menu opened from the panel keeps its own Tab.
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Tab' || e.defaultPrevented) return;
    const panel = e.currentTarget.closest<HTMLElement>('[data-column-menu]');
    const t = e.target as HTMLElement;
    if (!panel || t.closest('[data-column-menu]') !== panel) return;
    const stops = [...panel.querySelectorAll<HTMLElement>('input, select, textarea, button, [tabindex="0"]')].filter((n) => !(n as HTMLButtonElement).disabled && n.tabIndex >= 0);
    // A control that is not a Tab stop (a field's menu icon, reached with Arrow Right) counts where it sits.
    const before = stops.filter((n) => n !== t && t.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_PRECEDING).length;
    const after = stops.filter((n) => n !== t && t.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING).length;
    if (e.shiftKey ? before === 0 : after === 0) {
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
    }
  };
  // Focus moved out by other means (a click is an outside press, handled above) closes it too, and stays where it went.
  const onBlur = (e: FocusEvent) => {
    const to = e.relatedTarget as Element | null;
    if (to && !to.closest('[data-column-menu]') && !to.closest('[data-group-add]')) onClose(false);
  };
  return (
    <Panel anchor={anchor} mode="below" role="dialog" config pinned label={mart.title} onEscape={() => onClose(true)} focusSeq={1} className="dm-menu-sub">
      <div className="px-3" onKeyDown={onKeyDown} onBlur={onBlur}><MartFields mart={mart} visible={visible} onChange={onChange} /></div>
    </Panel>
  );
}
