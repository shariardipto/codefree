// SPDX-License-Identifier: Apache-2.0
// The web app's building blocks on Codefree's design system (ADR-052; packages/ui styles.css): plain elements with
// `cf-` classes, no runtime style injection, so the strict CSP holds. Text only ever goes in as React children.
import { cx } from '@codefree/ui';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { useId } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({
  variant = 'primary',
  className,
  type = 'button',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return <button type={type} data-variant={variant} className={cx('cf-button', className)} {...props} />;
}

export function Field({
  label,
  hint,
  error,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; error?: string | null }) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="cf-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        aria-describedby={hint || error ? hintId : undefined}
        aria-invalid={error ? true : undefined}
        className="cf-input"
        {...props}
      />
      {(hint || error) && (
        <p id={hintId} className={cx('cf-hint', error && 'cf-hint-error')}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

/** A centered card for one task: signing in, approving a device. */
export function Card({
  title,
  children,
  footer,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <section className="cf-card cf-card-center">
      <h1>{title}</h1>
      <div className="cf-stack">{children}</div>
      {footer && <div className="cf-card-footer">{footer}</div>}
    </section>
  );
}

export function Notice({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'warning' | 'error';
  children: ReactNode;
}) {
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className="cf-notice" data-tone={tone}>
      {children}
    </div>
  );
}

export function Badge({
  tone = 'plain',
  children,
}: {
  tone?: 'plain' | 'good' | 'warn';
  children: ReactNode;
}) {
  return (
    <span className="cf-badge" {...(tone !== 'plain' ? { 'data-tone': tone } : {})}>
      {children}
    </span>
  );
}

/** A signed-in page: its heading and sections. */
export function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="cf-page">
      <header className="cf-page-header">
        <h1>{title}</h1>
      </header>
      <div className="cf-stack-lg">{children}</div>
    </section>
  );
}

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="cf-card cf-stack" aria-label={title}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}
