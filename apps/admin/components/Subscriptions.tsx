'use client';

import { useCallback, useEffect, useState } from 'react';

import {
  ApiError, createTool, deleteTool, listTools, updateTool,
  type Tool, type ToolCategory, type ToolCurrency, type ToolCycle, type ToolInput, type ToolsList, type ToolStatus,
} from '@/lib/api';
import { Shell } from './Shell';
import { Banner, Field, PageLoader, Spinner } from './ui';

const CATEGORIES: { value: ToolCategory; label: string }[] = [
  { value: 'hosting', label: 'Hosting' },
  { value: 'database', label: 'Database' },
  { value: 'email', label: 'Email' },
  { value: 'domain', label: 'Domain' },
  { value: 'source_code', label: 'Code' },
  { value: 'mobile', label: 'Mobile apps' },
  { value: 'analytics', label: 'Analytics' },
  { value: 'messaging', label: 'Messaging' },
  { value: 'workspace', label: 'Team tools' },
  { value: 'monitoring', label: 'Monitoring' },
  { value: 'other', label: 'Other' },
];
const STATUSES: { value: ToolStatus; label: string }[] = [
  { value: 'active', label: 'In use' },
  { value: 'planned', label: 'Planned, not paid yet' },
  { value: 'paused', label: 'Paused' },
  { value: 'cancelled', label: 'Cancelled' },
];
const CYCLES: { value: ToolCycle; label: string }[] = [
  { value: 'monthly', label: 'Every month' },
  { value: 'yearly', label: 'Every year' },
  { value: 'usage', label: 'Changes with use (enter a typical month)' },
  { value: 'one_time', label: 'One time' },
  { value: 'free', label: 'Free' },
];
const categoryLabel = (c: ToolCategory) => CATEGORIES.find((x) => x.value === c)?.label ?? c;
const statusLabel = (s: ToolStatus) => ({ active: 'In use', planned: 'Planned', paused: 'Paused', cancelled: 'Cancelled' })[s];
const cycleLabel = (c: ToolCycle) => ({ monthly: 'a month', yearly: 'a year', usage: 'a month, varies', one_time: 'one time', free: 'free' })[c];

// Money is stored in cents or paise.
export function money(minor: number, currency: ToolCurrency): string {
  const major = minor / 100;
  return currency === 'USD'
    ? `$${major.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : `₹${major.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(major) ? 0 : 2, maximumFractionDigits: 2 })}`;
}

function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function dueText(daysLeft: number): string {
  if (daysLeft < 0) return `${-daysLeft} day${daysLeft === -1 ? '' : 's'} overdue`;
  if (daysLeft === 0) return 'today';
  return `in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`;
}

type Form = {
  id: string | null; name: string; category: ToolCategory; purpose: string; plan: string; status: ToolStatus; billingCycle: ToolCycle;
  amount: string; currency: ToolCurrency; includesGst: boolean; nextDueOn: string; accountEmail: string; dashboardUrl: string; notes: string;
};
const blank: Form = {
  id: null, name: '', category: 'other', purpose: '', plan: '', status: 'active', billingCycle: 'monthly', amount: '', currency: 'USD', includesGst: false,
  nextDueOn: '', accountEmail: '', dashboardUrl: '', notes: '',
};
const toForm = (t: Tool): Form => ({
  id: t.id, name: t.name, category: t.category, purpose: t.purpose ?? '', plan: t.plan ?? '', status: t.status, billingCycle: t.billingCycle,
  amount: t.amountMinor === null ? '' : (t.amountMinor / 100).toFixed(2).replace(/\.00$/, ''), currency: t.currency, includesGst: t.includesGst,
  nextDueOn: t.nextDueOn ?? '', accountEmail: t.accountEmail ?? '', dashboardUrl: t.dashboardUrl ?? '', notes: t.notes ?? '',
});

// Returns the data to send, or the first thing wrong with the form.
function toInput(f: Form): ToolInput | string {
  if (f.name.trim().length < 2) return 'Enter the name of the tool.';
  const amountText = f.amount.trim().replace(/,/g, '');
  let amountMinor: number | null = null;
  if (amountText !== '') {
    if (!/^\d+(\.\d{1,2})?$/.test(amountText)) return 'The amount is a number such as 25 or 25.50.';
    amountMinor = Math.round(Number(amountText) * 100);
  }
  if (f.dashboardUrl.trim() !== '' && !f.dashboardUrl.trim().startsWith('https://')) return 'The link must start with https://';
  return {
    name: f.name.trim(), category: f.category, purpose: f.purpose.trim() || null, plan: f.plan.trim() || null, status: f.status, billingCycle: f.billingCycle,
    amountMinor: f.billingCycle === 'free' ? null : amountMinor, currency: f.currency, includesGst: f.includesGst, nextDueOn: f.nextDueOn || null,
    accountEmail: f.accountEmail.trim() || null, dashboardUrl: f.dashboardUrl.trim() || null, notes: f.notes.trim() || null,
  };
}

export function Subscriptions({ signOut, expired }: { signOut: () => void; expired: () => void }) {
  const [data, setData] = useState<ToolsList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [remove, setRemove] = useState<Tool | null>(null);

  const handle = useCallback((err: unknown): string => {
    if (err instanceof ApiError && err.code === 'SESSION_EXPIRED') { expired(); return ''; }
    if (err instanceof ApiError && err.code === 'FORBIDDEN') { setDenied(true); return ''; }
    return err instanceof ApiError ? err.message : 'Something went wrong. Please try again.';
  }, [expired]);

  const load = useCallback(async () => {
    try { setData(await listTools()); setError(null); } catch (err) { const text = handle(err); if (text) setError(text); }
  }, [handle]);
  useEffect(() => { void load(); }, [load]);

  async function run(message: string, work: () => Promise<ToolsList>): Promise<boolean> {
    setBusy(true); setError(null); setSaved(null);
    try {
      setData(await work());
      setSaved(message);
      return true;
    } catch (err) {
      const text = handle(err);
      if (text) { setError(text); setFormError(text); }
      return false;
    } finally { setBusy(false); }
  }

  const store = async () => {
    if (!form) return;
    setFormError(null);
    const input = toInput(form);
    if (typeof input === 'string') return setFormError(input);
    const id = form.id;
    if (await run(id ? `${input.name} updated` : `${input.name} added`, () => (id ? updateTool(id, input) : createTool(input)))) setForm(null);
  };

  if (denied) {
    return (
      <Shell signOut={signOut}>
        <div className="pagehead"><div><h1>Tools &amp; costs</h1></div></div>
        <Banner tone="bad">Only admin@zoove.co can open this page.</Banner>
      </Shell>
    );
  }

  const items = data?.items ?? [];
  const summary = data?.summary;
  const planned = items.filter((t) => t.status === 'planned').length;

  return (
    <Shell signOut={signOut}>
      <div className="pagehead">
        <div>
          <h1>Tools &amp; costs</h1>
          <p>The services Zoove pays for to run, what each is for and when it is next due. Only admin@zoove.co can see this page. Never write a password or a card number here: only where to find the account.</p>
        </div>
        <button className="btn" type="button" onClick={() => { setFormError(null); setForm({ ...blank }); }}>Add a tool</button>
      </div>
      {error ? <Banner tone="bad">{error}</Banner> : null}
      {saved && !error ? <Banner tone="good">{saved}.</Banner> : null}
      {!data && !error ? <PageLoader /> : null}

      {data && summary ? (
        <>
          <div className="costs">
            <div className="panel cost">
              <div className="label">Costs each month</div>
              {summary.monthly.length === 0 ? <div className="num">–</div> : summary.monthly.map((m) => <div key={m.currency} className="num">{money(m.minor, m.currency)}</div>)}
              <div className="sub">Tools in use only. A yearly amount counts as a twelfth. Dollars and rupees are not added together.</div>
            </div>
            <div className="panel cost">
              <div className="label">Tools in use</div>
              <div className="num">{summary.activeCount}</div>
              <div className="sub">{planned === 0 ? 'None planned' : `${planned} more planned, not paid yet`}</div>
            </div>
            <div className="panel cost">
              <div className="label">No amount written down</div>
              <div className="num">{summary.unpriced}</div>
              <div className="sub">{summary.unpriced === 0 ? 'Every tool in use has an amount.' : 'The monthly total is higher than shown. Add the amounts from the invoices.'}</div>
            </div>
            <div className="panel cost">
              <div className="label">Due in 30 days</div>
              <div className="num">{summary.dueSoon.length}</div>
              <div className="sub">
                {summary.dueSoon.length === 0 ? 'Nothing is due soon.' : summary.dueSoon.map((d) => `${d.name} ${dueText(d.daysLeft)}`).join(' · ')}
              </div>
            </div>
          </div>

          <section className="panel tablewrap">
            <table className="list static">
              <thead>
                <tr><th>Tool</th><th>Plan</th><th>Cost</th><th>Next due</th><th className="hide-sm">Account</th><th /></tr>
              </thead>
              <tbody>
                {items.map((t) => (
                  <tr key={t.id} style={t.status === 'cancelled' || t.status === 'paused' ? { opacity: 0.65 } : undefined}>
                    <td>
                      <div className="toolname">
                        {t.dashboardUrl ? <a href={t.dashboardUrl} target="_blank" rel="noreferrer noopener">{t.name}</a> : t.name}{' '}
                        <span className={`pill ${t.status === 'active' ? 'approved' : t.status}`}>{statusLabel(t.status)}</span>
                      </div>
                      <div className="muted small">{categoryLabel(t.category)}{t.purpose ? ` · ${t.purpose}` : ''}</div>
                      {t.notes ? <div className="muted small">{t.notes}</div> : null}
                    </td>
                    <td>{t.plan ?? <span className="muted">–</span>}</td>
                    <td>
                      {t.billingCycle === 'free' ? 'Free' : t.amountMinor === null ? <span className="muted">Not written down</span> : (
                        <>
                          <span style={{ whiteSpace: 'nowrap' }}>{money(t.amountMinor, t.currency)} <span className="muted small">{cycleLabel(t.billingCycle)}</span></span>
                          {t.includesGst ? <div className="muted small">includes GST</div> : null}
                        </>
                      )}
                    </td>
                    <td>
                      {t.nextDueOn && t.daysLeft !== null ? (
                        <>
                          {formatDate(t.nextDueOn)}
                          {t.status === 'active' && t.daysLeft <= 30 ? <div><span className={`pill ${t.daysLeft < 0 ? 'late' : 'soon'}`}>{dueText(t.daysLeft)}</span></div> : null}
                        </>
                      ) : <span className="muted">–</span>}
                    </td>
                    <td className="hide-sm">{t.accountEmail ?? <span className="muted">–</span>}</td>
                    <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                      <button className="btn ghost" type="button" disabled={busy} onClick={() => { setFormError(null); setForm(toForm(t)); }}>Edit</button>{' '}
                      <button className="btn ghost" type="button" disabled={busy} onClick={() => setRemove(t)}>Remove</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <p className="muted small" style={{ marginTop: 12 }}>Amounts are what the last invoice or a note from the founders said. Change them here whenever an invoice arrives. Every change is recorded in the audit log.</p>
        </>
      ) : null}

      {form ? (
        <div className="modal" role="dialog" aria-modal="true">
          <div className="sheet wide">
            <h2>{form.id ? 'Edit tool' : 'Add a tool'}</h2>
            <div className="fields">
              <Field label="Name"><input value={form.name} maxLength={60} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="Kind">
                <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value as ToolCategory })}>
                  {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                </select>
              </Field>
              <Field label="What it is used for" wide><input className="full" value={form.purpose} maxLength={200} onChange={(e) => setForm({ ...form, purpose: e.target.value })} /></Field>
              <Field label="Plan" hint="For example Pro."><input value={form.plan} maxLength={80} onChange={(e) => setForm({ ...form, plan: e.target.value })} /></Field>
              <Field label="Status">
                <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as ToolStatus })}>
                  {STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
              </Field>
              <Field label="Billed">
                <select value={form.billingCycle} onChange={(e) => setForm({ ...form, billingCycle: e.target.value as ToolCycle })}>
                  {CYCLES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                </select>
              </Field>
              <Field label="Amount" hint="As on the invoice, such as 25 or 40.70. Leave empty if not known yet.">
                <input inputMode="decimal" value={form.billingCycle === 'free' ? '' : form.amount} disabled={form.billingCycle === 'free'} maxLength={14} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
              </Field>
              <Field label="Currency">
                <select value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value as ToolCurrency })}>
                  <option value="USD">US dollars ($)</option>
                  <option value="INR">Indian rupees (₹)</option>
                </select>
              </Field>
              <Field label="Does the amount include GST?">
                <select value={form.includesGst ? 'yes' : 'no'} onChange={(e) => setForm({ ...form, includesGst: e.target.value === 'yes' })}>
                  <option value="no">No, or not sure</option>
                  <option value="yes">Yes, GST is in the amount</option>
                </select>
              </Field>
              <Field label="Next due on"><input type="date" value={form.nextDueOn} onChange={(e) => setForm({ ...form, nextDueOn: e.target.value })} /></Field>
              <Field label="Sign-in used" hint="Which email owns the account. Never a password."><input type="email" value={form.accountEmail} maxLength={120} onChange={(e) => setForm({ ...form, accountEmail: e.target.value })} /></Field>
              <Field label="Billing page link" hint="Starts with https://"><input value={form.dashboardUrl} maxLength={300} onChange={(e) => setForm({ ...form, dashboardUrl: e.target.value })} /></Field>
              <Field label="Notes" wide><textarea className="full" value={form.notes} maxLength={600} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
            </div>
            {formError ? <Banner tone="bad">{formError}</Banner> : null}
            <div className="actions">
              <button className="btn ghost" type="button" disabled={busy} onClick={() => setForm(null)}>Cancel</button>
              <button className="btn" type="button" disabled={busy} onClick={() => void store()}>{busy ? <Spinner /> : null} Save</button>
            </div>
          </div>
        </div>
      ) : null}

      {remove ? (
        <div className="modal" role="dialog" aria-modal="true">
          <div className="sheet">
            <h2>Remove {remove.name}?</h2>
            <p className="muted">This only removes it from this list. It does not cancel anything with {remove.name}. If you stopped using it, choose Cancelled in Edit instead, so the history stays.</p>
            <div className="actions">
              <button className="btn ghost" type="button" disabled={busy} onClick={() => setRemove(null)}>Keep it</button>
              <button className="btn" type="button" disabled={busy} onClick={async () => { if (await run(`${remove.name} removed`, () => deleteTool(remove.id))) setRemove(null); }}>Remove</button>
            </div>
          </div>
        </div>
      ) : null}
    </Shell>
  );
}
