import { Injectable } from '@nestjs/common';

import { DomainError } from '../common/domain-error';
import { DatabaseService } from '../database/database.service';
import { DUE_SOON_DAYS, type CATEGORIES, type CURRENCIES, type CYCLES, type STATUSES } from './subscriptions.rules';

export type ToolInput = {
  name: string;
  category: (typeof CATEGORIES)[number];
  purpose: string | null;
  plan: string | null;
  status: (typeof STATUSES)[number];
  billingCycle: (typeof CYCLES)[number];
  amountMinor: number | null;
  currency: (typeof CURRENCIES)[number];
  includesGst: boolean;
  nextDueOn: string | null;
  accountEmail: string | null;
  dashboardUrl: string | null;
  notes: string | null;
};

export type Tool = ToolInput & { id: string; daysLeft: number | null; updatedAt: string };

export type ToolsSummary = {
  // What the active tools cost in a typical month, per currency, in cents or paise. A yearly amount counts as a twelfth.
  monthly: { currency: 'USD' | 'INR'; minor: number }[];
  activeCount: number;
  // Active tools with no amount written down yet, so the total is known to be low.
  unpriced: number;
  // Active tools due within 30 days, or already past their due date (daysLeft below zero).
  dueSoon: { id: string; name: string; nextDueOn: string; daysLeft: number }[];
};

type Row = {
  id: string; name: string; category: Tool['category']; purpose: string | null; plan: string | null; status: Tool['status']; billing_cycle: Tool['billingCycle'];
  amount_minor: number | null; currency: Tool['currency']; includes_gst: boolean; next_due_on: string | null; days_left: number | null;
  account_email: string | null; dashboard_url: string | null; notes: string | null; updated_at: Date;
};

const COLUMNS = `id, name, category, purpose, plan, status, billing_cycle, amount_minor, currency, includes_gst,
  to_char(next_due_on, 'YYYY-MM-DD') as next_due_on,
  (next_due_on - (now() at time zone 'Asia/Kolkata')::date)::int as days_left,
  account_email, dashboard_url, notes, updated_at`;

const toTool = (r: Row): Tool => ({
  id: r.id, name: r.name, category: r.category, purpose: r.purpose, plan: r.plan, status: r.status, billingCycle: r.billing_cycle,
  amountMinor: r.amount_minor, currency: r.currency, includesGst: r.includes_gst, nextDueOn: r.next_due_on, daysLeft: r.days_left,
  accountEmail: r.account_email, dashboardUrl: r.dashboard_url, notes: r.notes, updatedAt: r.updated_at.toISOString(),
});

// What one tool costs in a typical month. Free, one-time and unpriced tools add nothing.
export function monthlyMinor(tool: Pick<Tool, 'status' | 'billingCycle' | 'amountMinor'>): number {
  if (tool.status !== 'active' || tool.amountMinor === null) return 0;
  if (tool.billingCycle === 'yearly') return Math.round(tool.amountMinor / 12);
  return tool.billingCycle === 'monthly' || tool.billingCycle === 'usage' ? tool.amountMinor : 0;
}

export function summarise(tools: Tool[]): ToolsSummary {
  const active = tools.filter((t) => t.status === 'active');
  const totals = new Map<'USD' | 'INR', number>();
  for (const t of active) totals.set(t.currency, (totals.get(t.currency) ?? 0) + monthlyMinor(t));
  return {
    monthly: [...totals].map(([currency, minor]) => ({ currency, minor })).sort((a, b) => a.currency.localeCompare(b.currency)),
    activeCount: active.length,
    unpriced: active.filter((t) => t.billingCycle !== 'free' && t.amountMinor === null).length,
    dueSoon: active
      .filter((t): t is Tool & { nextDueOn: string; daysLeft: number } => t.nextDueOn !== null && t.daysLeft !== null && t.daysLeft <= DUE_SOON_DAYS)
      .map((t) => ({ id: t.id, name: t.name, nextDueOn: t.nextDueOn, daysLeft: t.daysLeft }))
      .sort((a, b) => a.daysLeft - b.daysLeft),
  };
}

// The company's tools and what they cost. Every change is written to the audit log. Nothing here ever holds a password or a card number.
@Injectable()
export class SubscriptionsAdminService {
  constructor(private readonly db: DatabaseService) {}

  async list(): Promise<{ items: Tool[]; summary: ToolsSummary }> {
    const res = await this.db.query<Row>(
      `select ${COLUMNS} from tool_subscriptions
        order by case status when 'active' then 0 when 'planned' then 1 when 'paused' then 2 else 3 end, lower(name)`,
    );
    const items = res.rows.map(toTool);
    return { items, summary: summarise(items) };
  }

  async create(adminId: string, input: ToolInput): Promise<void> {
    await this.db.tx(async (client) => {
      await this.assertNameFree(client, input.name, null);
      const ins = await client.query<{ id: string }>(
        `insert into tool_subscriptions (name, category, purpose, plan, status, billing_cycle, amount_minor, currency, includes_gst, next_due_on, account_email, dashboard_url, notes, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) returning id`,
        [input.name, input.category, input.purpose, input.plan, input.status, input.billingCycle, input.amountMinor, input.currency, input.includesGst, input.nextDueOn, input.accountEmail, input.dashboardUrl, input.notes, adminId],
      );
      await client.query(`insert into audit_log (actor_user_id, action, entity_type, entity_id, after) values ($1, 'subscription.created', 'tool_subscription', $2, $3)`, [adminId, ins.rows[0]!.id, JSON.stringify(input)]);
    });
  }

  async update(adminId: string, id: string, input: ToolInput): Promise<void> {
    await this.db.tx(async (client) => {
      await this.assertNameFree(client, input.name, id);
      const upd = await client.query(
        `update tool_subscriptions set name = $2, category = $3, purpose = $4, plan = $5, status = $6, billing_cycle = $7, amount_minor = $8, currency = $9,
                includes_gst = $10, next_due_on = $11, account_email = $12, dashboard_url = $13, notes = $14
          where id = $1 returning id`,
        [id, input.name, input.category, input.purpose, input.plan, input.status, input.billingCycle, input.amountMinor, input.currency, input.includesGst, input.nextDueOn, input.accountEmail, input.dashboardUrl, input.notes],
      );
      if (!upd.rows[0]) throw new DomainError('NOT_FOUND', 'We could not find that tool.');
      await client.query(`insert into audit_log (actor_user_id, action, entity_type, entity_id, after) values ($1, 'subscription.updated', 'tool_subscription', $2, $3)`, [adminId, id, JSON.stringify(input)]);
    });
  }

  async remove(adminId: string, id: string): Promise<void> {
    await this.db.tx(async (client) => {
      const del = await client.query<{ name: string }>(`delete from tool_subscriptions where id = $1 returning name`, [id]);
      if (!del.rows[0]) throw new DomainError('NOT_FOUND', 'We could not find that tool.');
      await client.query(`insert into audit_log (actor_user_id, action, entity_type, entity_id, before) values ($1, 'subscription.deleted', 'tool_subscription', $2, $3)`, [adminId, id, JSON.stringify({ name: del.rows[0].name })]);
    });
  }

  private async assertNameFree(client: import('pg').PoolClient, name: string, ownId: string | null): Promise<void> {
    const taken = await client.query<{ id: string }>(`select id from tool_subscriptions where lower(name) = lower($1)`, [name]);
    if (taken.rows.some((r) => r.id !== ownId)) throw new DomainError('INVALID_REQUEST', `"${name}" is already on the list. Edit that one instead.`);
  }
}
