// SPDX-License-Identifier: Apache-2.0
// Codefree's components (ADR-052), styled by styles.css. Every control is reachable and usable from the keyboard:
// tabs move with the arrow keys, dialogs and popovers close with Escape, the palette lists with the arrow keys.
import {
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';

export const cx = (...names: Array<string | false | null | undefined>) => names.filter(Boolean).join(' ');

// ---------------------------------------------------------------------------------------------------------------
// Layout

export interface NavItem {
  href: string;
  label: string;
  current?: boolean;
}

/** The frame around every screen: a sidebar of links, and the page. */
export function AppShell({
  brand,
  nav,
  footer,
  children,
}: {
  brand: ReactNode;
  nav: readonly NavItem[];
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="cf cf-shell">
      <nav aria-label="Main" className="cf-sidebar">
        <div style={{ fontWeight: 600, padding: '0 0.5rem 0.75rem' }}>{brand}</div>
        {nav.map((item) => (
          <a key={item.href} href={item.href} {...(item.current ? { 'aria-current': 'page' as const } : {})}>
            {item.label}
          </a>
        ))}
        {footer && <div style={{ marginTop: 'auto' }}>{footer}</div>}
      </nav>
      <main className="cf-main">{children}</main>
    </div>
  );
}

export function PageHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  return (
    <header className="cf-page-header">
      <h1>{title}</h1>
      {actions && <div style={{ display: 'flex', gap: '0.5rem' }}>{actions}</div>}
    </header>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Controls

export function Button({
  variant = 'secondary',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger' }) {
  return <button type="button" {...props} data-variant={variant} className={cx('cf-button', className)} />;
}

/** A button with only an icon: its label says what it does. */
export function IconButton({
  label,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      {...props}
      aria-label={label}
      title={label}
      className="cf-button cf-icon-button"
      data-variant="ghost"
    >
      {children}
    </button>
  );
}

export function Input({
  label,
  hint,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }) {
  const id = useId();
  return (
    <div className="cf-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="cf-input"
        {...(hint ? { 'aria-describedby': `${id}-hint` } : {})}
        {...props}
      />
      {hint && (
        <span id={`${id}-hint`} className="cf-muted" style={{ fontSize: 'var(--cf-text-xs)' }}>
          {hint}
        </span>
      )}
    </div>
  );
}

export function Select({
  label,
  options,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & {
  label: string;
  options: ReadonlyArray<{ value: string; label: string }>;
}) {
  const id = useId();
  return (
    <div className="cf-field">
      <label htmlFor={id}>{label}</label>
      <select id={id} className="cf-select" {...props}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function Switch({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <span className="cf-switch">
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      />
      <label htmlFor={id}>{label}</label>
    </span>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Tabs: the arrow keys, Home and End move between them (the WAI tabs pattern).

export function Tabs({
  label,
  tabs,
  selected,
  onSelect,
  children,
}: {
  label: string;
  tabs: ReadonlyArray<{ id: string; label: string }>;
  selected: string;
  onSelect: (id: string) => void;
  children: ReactNode;
}) {
  const base = useId();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const move = (to: number) => {
    const n = (to + tabs.length) % tabs.length;
    const tab = tabs[n];
    if (!tab) return;
    onSelect(tab.id);
    refs.current[n]?.focus();
  };
  const at = Math.max(
    0,
    tabs.findIndex((t) => t.id === selected),
  );
  return (
    <div className="cf-tabs">
      <div role="tablist" aria-label={label}>
        {tabs.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${base}-${t.id}`}
            aria-selected={t.id === selected}
            aria-controls={`${base}-panel`}
            tabIndex={t.id === selected ? 0 : -1}
            onClick={() => onSelect(t.id)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') move(at + 1);
              else if (e.key === 'ArrowLeft') move(at - 1);
              else if (e.key === 'Home') move(0);
              else if (e.key === 'End') move(tabs.length - 1);
              else return;
              e.preventDefault();
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-${selected}`}>
        {children}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Table with sorting: each sortable header is a button, and aria-sort says the order.

export interface Column<T> {
  key: string;
  label: string;
  render: (row: T) => ReactNode;
  /** A value to sort by; columns without one don't sort. */
  sort?: (row: T) => number | string;
}

export function Table<T>({
  caption,
  columns,
  rows,
  rowKey,
  initialSort,
}: {
  caption: string;
  columns: ReadonlyArray<Column<T>>;
  rows: readonly T[];
  rowKey: (row: T) => string;
  initialSort?: { key: string; direction: 'ascending' | 'descending' };
}) {
  const [sort, setSort] = useState(initialSort);
  const sorted = useMemo(() => {
    const column = columns.find((c) => c.key === sort?.key);
    if (!column?.sort || !sort) return rows;
    const by = column.sort;
    const sign = sort.direction === 'ascending' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const x = by(a);
      const y = by(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sign;
    });
  }, [rows, columns, sort]);
  return (
    <table className="cf-table">
      <caption className="cf-muted" style={{ textAlign: 'left', paddingBottom: '0.5rem' }}>
        {caption}
      </caption>
      <thead>
        <tr>
          {columns.map((c) => (
            <th
              key={c.key}
              scope="col"
              {...(c.sort ? { 'aria-sort': sort?.key === c.key ? sort.direction : ('none' as const) } : {})}
            >
              {c.sort ? (
                <button
                  type="button"
                  onClick={() =>
                    setSort({
                      key: c.key,
                      direction:
                        sort?.key === c.key && sort.direction === 'ascending' ? 'descending' : 'ascending',
                    })
                  }
                >
                  {c.label}
                </button>
              ) : (
                c.label
              )}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sorted.map((row) => (
          <tr key={rowKey(row)}>
            {columns.map((c) => (
              <td key={c.key}>{c.render(row)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function List({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul className="cf-list" aria-label={label}>
      {children}
    </ul>
  );
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="cf-card" {...(title ? { 'aria-label': title } : {})}>
      {title && <h2>{title}</h2>}
      {children}
    </section>
  );
}

export function Badge({ tone, children }: { tone?: 'good' | 'warn' | 'bad'; children: ReactNode }) {
  return (
    <span className="cf-badge" {...(tone ? { 'data-tone': tone } : {})}>
      {children}
    </span>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="cf-empty">
      <p style={{ fontWeight: 600, margin: 0, color: 'var(--cf-text)' }}>{title}</p>
      {children && <div style={{ marginTop: '0.5rem' }}>{children}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Overlays

/** A modal dialog on the native <dialog>: focus stays inside, and Escape closes it. */
export function Dialog({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal?.();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog ref={ref} className="cf-dialog" aria-labelledby={titleId} onClose={onClose}>
      <h2 id={titleId} style={{ fontSize: 'var(--cf-text-lg)', marginTop: 0 }}>
        {title}
      </h2>
      {children}
    </dialog>
  );
}

/** A button that opens a panel; Escape or a click outside closes it. */
export function Popover({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <span className="cf-popover" ref={root}>
      <Button aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {label}
      </Button>
      {open && (
        <dialog open id={id} className="cf-popover-panel" aria-label={label}>
          {children}
        </dialog>
      )}
    </span>
  );
}

/** A short description shown while the control is hovered or focused (styles.css shows it). */
export function Tooltip({ text, children }: { text: string; children: ReactNode }) {
  const id = useId();
  return (
    <span className="cf-popover cf-tooltip" aria-describedby={id}>
      {children}
      <span id={id} role="tooltip" className="cf-tooltip-panel">
        {text}
      </span>
    </span>
  );
}

export interface ToastMessage {
  id: number;
  text: string;
}

/** Toasts: a polite live region, each message gone after a few seconds. */
export function useToasts(timeoutMs = 4000) {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const next = useRef(1);
  const show = useCallback(
    (text: string) => {
      const id = next.current++;
      setToasts((list) => [...list, { id, text }]);
      setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), timeoutMs);
    },
    [timeoutMs],
  );
  const region = (
    <div className="cf-toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="cf-toast">
          {t.text}
        </div>
      ))}
    </div>
  );
  return { show, region };
}

// ---------------------------------------------------------------------------------------------------------------
// Charts: SVG, labelled for screen readers, in the accent color.

export interface Point {
  label: string;
  value: number;
}

export function BarChart({
  title,
  points,
  height = 120,
}: {
  title: string;
  points: readonly Point[];
  height?: number;
}) {
  const width = Math.max(points.length * 28, 120);
  const max = Math.max(1, ...points.map((p) => p.value));
  return (
    <svg
      className="cf-chart"
      role="img"
      aria-label={title}
      viewBox={`0 0 ${width} ${height + 16}`}
      width={width}
    >
      <title>{title}</title>
      {points.map((p, i) => {
        const h = Math.round((p.value / max) * height);
        return (
          <g key={p.label}>
            <rect x={i * 28 + 4} y={height - h} width={20} height={h} rx={2} fill="currentColor" />
            <text x={i * 28 + 14} y={height + 12} textAnchor="middle">
              {p.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

const pathOf = (points: readonly Point[], width: number, height: number) => {
  const max = Math.max(1, ...points.map((p) => p.value));
  const step = points.length > 1 ? width / (points.length - 1) : 0;
  return points
    .map(
      (p, i) =>
        `${i === 0 ? 'M' : 'L'}${(i * step).toFixed(1)},${(height - (p.value / max) * height).toFixed(1)}`,
    )
    .join(' ');
};

export function LineChart({
  title,
  points,
  width = 320,
  height = 120,
}: {
  title: string;
  points: readonly Point[];
  width?: number;
  height?: number;
}) {
  return (
    <svg className="cf-chart" role="img" aria-label={title} viewBox={`0 0 ${width} ${height}`} width={width}>
      <title>{title}</title>
      <line className="cf-grid" x1={0} y1={height - 0.5} x2={width} y2={height - 0.5} />
      <path d={pathOf(points, width, height - 2)} fill="none" stroke="currentColor" strokeWidth={2} />
    </svg>
  );
}

export function Sparkline({ title, values }: { title: string; values: readonly number[] }) {
  const points = values.map((value, i) => ({ label: String(i), value }));
  return (
    <svg className="cf-chart" role="img" aria-label={title} viewBox="0 0 80 20" width={80} height={20}>
      <title>{title}</title>
      <path d={pathOf(points, 80, 18)} fill="none" stroke="currentColor" strokeWidth={1.5} />
    </svg>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Command palette: Ctrl+K (or ⌘K) opens it, the arrow keys pick, Enter runs, Escape closes.

export interface Command {
  id: string;
  label: string;
  run: () => void;
}

export function CommandPalette({
  commands,
  label = 'Command palette',
}: {
  commands: readonly Command[];
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const ref = useRef<HTMLDialogElement>(null);
  const listId = useId();
  const shown = commands
    .filter((c) => c.label.toLowerCase().includes(query.trim().toLowerCase()))
    .slice(0, 30);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setQuery('');
      setAt(0);
      dialog.showModal?.();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);
  const run = (command: Command | undefined) => {
    if (!command) return;
    setOpen(false);
    command.run();
  };
  return (
    <dialog ref={ref} className="cf-dialog cf-palette" aria-label={label} onClose={() => setOpen(false)}>
      <input
        aria-label="Search commands"
        role="combobox"
        aria-expanded
        aria-controls={listId}
        aria-activedescendant={shown[at] ? `${listId}-${shown[at].id}` : undefined}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setAt(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setAt((n) => Math.min(n + 1, shown.length - 1));
          else if (e.key === 'ArrowUp') setAt((n) => Math.max(n - 1, 0));
          else if (e.key === 'Enter') run(shown[at]);
          else return;
          e.preventDefault();
        }}
      />
      <div role="listbox" id={listId} aria-label="Commands">
        {shown.map((c, i) => (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the combobox above handles the keys for its options.
          <div
            key={c.id}
            id={`${listId}-${c.id}`}
            role="option"
            tabIndex={-1}
            aria-selected={i === at}
            onMouseEnter={() => setAt(i)}
            onClick={() => run(c)}
          >
            {c.label}
          </div>
        ))}
      </div>
    </dialog>
  );
}
