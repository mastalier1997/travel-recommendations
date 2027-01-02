'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import type { SavedItem } from '@/lib/types';
import { parseEntry, siteName } from '@/lib/plan/savedItems';
import { insertAt } from '@/lib/plan/reorder';
import { usePopoverPosition } from '@/lib/hooks/usePopoverPosition';
import styles from './planner.module.css';

type Props = {
  items: SavedItem[];
  onChange: (update: (items: SavedItem[]) => SavedItem[]) => void;
};

async function lookUpTitle(url: string): Promise<string | null> {
  try {
    const res = await fetch('/api/link-title', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    return res.ok ? ((await res.json()) as { title: string | null }).title : null;
  } catch {
    return null; // The name made from the address stays.
  }
}

/** The "Links & notes" tab: one field for both, newest first. */
export function SavedPanel({ items, onChange }: Props) {
  const fieldId = useId();
  const hintId = useId();
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState('');
  const [deleted, setDeleted] = useState<{ item: SavedItem; index: number } | null>(null);

  const add = (e: FormEvent) => {
    e.preventDefault();
    const entry = parseEntry(draft);
    if (!entry) return;
    const item: SavedItem = { id: crypto.randomUUID(), ...entry };
    onChange((cur) => [item, ...cur]);
    setDraft('');
    setDeleted(null);
    fieldRef.current?.focus();

    if (!item.url) return;
    void lookUpTitle(item.url).then((title) => {
      if (title) onChange((cur) => cur.map((i) => (i.id === item.id ? { ...i, title } : i)));
    });
  };

  const remove = (item: SavedItem) => {
    setDeleted({ item, index: items.indexOf(item) });
    onChange((cur) => cur.filter((i) => i.id !== item.id));
    // The button that was pressed is gone; Undo is the one thing left to say about it.
    requestAnimationFrame(() => undoRef.current?.focus());
  };

  const undo = () => {
    if (!deleted) return;
    onChange((cur) => insertAt(cur, deleted.index, deleted.item));
    setDeleted(null);
    fieldRef.current?.focus();
  };

  return (
    <>
      <h2 className="sr-only">Links and notes</h2>
      <form onSubmit={add} className={styles.savedForm}>
        <label htmlFor={fieldId} className={styles.savedLabel}>
          Add a link or note
        </label>
        <textarea
          id={fieldId}
          ref={fieldRef}
          className={styles.savedField}
          rows={2}
          maxLength={5000}
          placeholder="Paste a link, or write a note"
          aria-describedby={hintId}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <div className={styles.savedFormRow}>
          <span id={hintId} className={styles.savedHint}>
            {parseEntry(draft)?.url
              ? 'Saves as a link. Other text becomes its note.'
              : 'Links get their page title automatically.'}
          </span>
          <button type="submit" className={styles.primary}>
            Save
          </button>
        </div>
      </form>

      {deleted && (
        <div className={`${styles.undo} ${styles.savedUndo}`}>
          <p role="status">Deleted {deleted.item.title ?? 'note'}.</p>
          <button type="button" ref={undoRef} className={styles.undoBtn} onClick={undo}>
            Undo
          </button>
        </div>
      )}

      {items.length === 0 ? (
        <p className={styles.savedEmpty}>Nothing saved yet. Paste a link above to keep it with this trip.</p>
      ) : (
        <ul className={styles.savedList} role="list">
          {items.map((item) => (
            <SavedCard
              key={item.id}
              item={item}
              onText={(text) => onChange((cur) => cur.map((i) => (i.id === item.id ? { ...i, text } : i)))}
              onDelete={() => remove(item)}
            />
          ))}
        </ul>
      )}
    </>
  );
}

type CardProps = { item: SavedItem; onText: (text: string) => void; onDelete: () => void };

function SavedCard({ item, onText, onDelete }: CardProps) {
  const menuId = `saved-${useId().replace(/:/g, '')}`;
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);
  const name = item.title ?? item.text;

  usePopoverPosition(triggerRef, menuRef, { width: 216, cssControlsMobile: true });

  const closeMenu = () => {
    menuRef.current?.hidePopover();
    triggerRef.current?.focus();
  };
  const stopEditing = () => {
    setEditing(false);
    triggerRef.current?.focus();
  };
  const saveText = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const text = String(new FormData(e.currentTarget).get('text')).trim();
    if (!text && !item.url) return; // a note with no text is nothing; Delete is for that
    onText(text);
    stopEditing();
  };

  return (
    <li className={styles.card}>
      <svg className={styles.savedIcon} width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d={
            item.url
              ? 'M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1.5 1.5M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1.5-1.5'
              : 'M5 6h14M5 12h14M5 18h8'
          }
        />
      </svg>

      <div className={styles.cardBody}>
        {item.url && (
          <>
            <a href={item.url} target="_blank" rel="noopener noreferrer" className={styles.savedLink}>
              {item.title}
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
            <p className={styles.cardDesc}>{siteName(item.url)}</p>
          </>
        )}
        {editing ? (
          <form
            onSubmit={saveText}
            className={styles.savedEdit}
            onKeyDown={(e) => {
              if (e.key === 'Escape') stopEditing();
            }}
          >
            <textarea
              name="text"
              className={styles.savedField}
              rows={3}
              maxLength={5000}
              required={!item.url}
              defaultValue={item.text}
              aria-label={item.url ? `Note for ${name}` : 'Note'}
              autoFocus
            />
            <div className={styles.savedEditActions}>
              <button type="submit" className={styles.primary}>
                Save note
              </button>
              <button type="button" className={styles.ghost} onClick={stopEditing}>
                Cancel
              </button>
            </div>
          </form>
        ) : (
          item.text && <p className={styles.savedText}>{item.text}</p>
        )}
      </div>

      <button
        type="button"
        ref={triggerRef}
        className={styles.actionsTrigger}
        popoverTarget={menuId}
        aria-label={`Actions for ${name}`}
      >
        <span aria-hidden="true">⋯</span>
      </button>
      <div
        id={menuId}
        popover="auto"
        ref={menuRef}
        className={`${styles.menu} ${styles.menuSheet}`}
        aria-label={`Actions for ${name}`}
        role="group"
      >
        <button
          type="button"
          className={styles.menuItem}
          onClick={() => {
            closeMenu();
            setEditing(true);
          }}
        >
          {item.text ? 'Edit note' : 'Add note'}
        </button>
        <button
          type="button"
          className={`${styles.menuItem} ${styles.menuDanger}`}
          onClick={() => {
            closeMenu();
            onDelete();
          }}
        >
          Delete
        </button>
        <button type="button" className={styles.menuCancel} onClick={closeMenu}>
          Cancel
        </button>
      </div>
    </li>
  );
}
