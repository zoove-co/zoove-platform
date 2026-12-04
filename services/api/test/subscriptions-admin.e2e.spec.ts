import type { NestExpressApplication } from '@nestjs/platform-express';
import { Pool } from 'pg';
import request from 'supertest';

import { EmailProvider, type EmailMessage } from '../src/email/email.provider';
import { monthlyMinor, summarise, type Tool } from '../src/subscriptions-admin/subscriptions-admin.service';
import { CODE, startApp } from './helpers';

const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

class MemoryEmail extends EmailProvider {
  sent: EmailMessage[] = [];
  send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }
}

const FOUNDER = 'admin@zoove.co';
const OTHER_OWNER = 'other-owner-subs@zoove.test';

const body = (over: Record<string, unknown> = {}) => ({
  name: 'Test tool one',
  category: 'hosting',
  purpose: 'Used in a test',
  plan: 'Pro',
  status: 'active',
  billingCycle: 'monthly',
  amountMinor: 2500,
  currency: 'USD',
  includesGst: false,
  nextDueOn: null,
  accountEmail: null,
  dashboardUrl: 'https://example.com/billing',
  notes: null,
  ...over,
});

suite('admin subscriptions (owner-only)', () => {
  let app: NestExpressApplication;
  let pool: Pool;
  const http = () => request(app.getHttpServer());
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  let founderToken: string;
  let otherToken: string;
  let founderId: string;
  let toolId: string;

  const cleanup = async () => {
    await pool.query(`delete from tool_subscriptions where name like 'Test tool%'`);
  };

  const signIn = async (email: string, makeOwner: boolean): Promise<{ id: string; token: string }> => {
    await pool.query(`delete from otp_challenges where email = $1`, [email]);
    await pool.query(`delete from admin_profiles where user_id in (select id from users where verified_email = $1)`, [email]);
    await pool.query(`delete from users where verified_email = $1`, [email]);
    const user = await pool.query<{ id: string }>(`insert into users (id, verified_email, full_name) values (gen_random_uuid(), $1, 'Test admin') returning id`, [email]);
    const id = user.rows[0]!.id;
    await pool.query(`insert into user_roles (user_id, role) values ($1, 'admin')`, [id]);
    await pool.query(`insert into admin_profiles (user_id, display_name, job_title, is_owner) values ($1, 'Test admin', 'Owner', $2)`, [id, makeOwner]);
    await http().post('/v1/auth/email-otp/request').send({ email, audience: 'admin' }).expect(200);
    const token = (await http().post('/v1/auth/email-otp/verify').send({ email, code: CODE, audience: 'admin' }).expect(200)).body.token as string;
    return { id, token };
  };

  beforeAll(async () => {
    ({ app, pool } = await startApp(url as string, (builder) => builder.overrideProvider(EmailProvider).useValue(new MemoryEmail())));
    await cleanup();
    const founder = await signIn(FOUNDER, true);
    founderId = founder.id;
    founderToken = founder.token;
    otherToken = (await signIn(OTHER_OWNER, true)).token;
    // Other test files empty the users table with "cascade", which also empties this one, so this file adds its own rows.
    await pool.query(
      `insert into tool_subscriptions (name, category, status, billing_cycle, amount_minor, currency) values
         ('Test tool seeded active', 'hosting', 'active', 'monthly', 2500, 'USD'),
         ('Test tool seeded planned', 'monitoring', 'planned', 'monthly', null, 'USD')`,
    );
  });

  afterAll(async () => {
    await cleanup();
    await pool.query(`delete from audit_log where entity_type = 'tool_subscription' and actor_user_id = $1`, [founderId]);
    await app.close();
    await pool.end();
  });

  it('needs a sign-in', async () => {
    await http().get('/v1/admin/subscriptions').expect(401);
  });

  it('keeps every other admin out, even an owner of the team', async () => {
    await http().get('/v1/admin/subscriptions').set(as(otherToken)).expect(403);
    await http().post('/v1/admin/subscriptions').set(as(otherToken)).send(body()).expect(403);
    await http().put('/v1/admin/subscriptions/3d9a2f6e-6b4a-4c7e-8d44-1a2b3c4d5e6f').set(as(otherToken)).send(body()).expect(403);
    await http().delete('/v1/admin/subscriptions/3d9a2f6e-6b4a-4c7e-8d44-1a2b3c4d5e6f').set(as(otherToken)).expect(403);
  });

  it('shows the list and a summary to admin@zoove.co', async () => {
    const res = await http().get('/v1/admin/subscriptions').set(as(founderToken)).expect(200);
    const names = (res.body.items as Tool[]).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['Test tool seeded active', 'Test tool seeded planned']));
    expect(res.body.summary.activeCount).toBeGreaterThan(0);
    expect(Array.isArray(res.body.summary.monthly)).toBe(true);
    // Active tools come before planned ones.
    const firstPlanned = (res.body.items as Tool[]).findIndex((t) => t.status === 'planned');
    const lastActive = (res.body.items as Tool[]).map((t) => t.status).lastIndexOf('active');
    expect(lastActive).toBeLessThan(firstPlanned);
  });

  it('adds a tool and writes the audit log', async () => {
    const res = await http().post('/v1/admin/subscriptions').set(as(founderToken)).send(body()).expect(201);
    const created = (res.body.items as Tool[]).find((t) => t.name === 'Test tool one');
    expect(created).toMatchObject({ category: 'hosting', amountMinor: 2500, currency: 'USD', status: 'active' });
    toolId = created!.id;
    const audit = await pool.query(`select action, actor_user_id from audit_log where entity_type = 'tool_subscription' and entity_id = $1`, [toolId]);
    expect(audit.rows).toEqual([{ action: 'subscription.created', actor_user_id: founderId }]);
  });

  it('does not allow the same name twice, in any capital letters', async () => {
    const res = await http().post('/v1/admin/subscriptions').set(as(founderToken)).send(body({ name: 'TEST TOOL ONE' })).expect(400);
    expect(res.body.error.code).toBe('INVALID_REQUEST');
    expect(res.body.error.message).toContain('already on the list');
  });

  it('turns blank boxes into nothing and rejects bad values', async () => {
    await http().post('/v1/admin/subscriptions').set(as(founderToken)).send(body({ name: 'Test tool blank', purpose: '   ', notes: '', amountMinor: null })).expect(201);
    const row = await pool.query(`select purpose, notes, amount_minor from tool_subscriptions where name = 'Test tool blank'`);
    expect(row.rows[0]).toEqual({ purpose: null, notes: null, amount_minor: null });
    await http().post('/v1/admin/subscriptions').set(as(founderToken)).send(body({ name: 'Test tool bad a', amountMinor: -5 })).expect(400);
    await http().post('/v1/admin/subscriptions').set(as(founderToken)).send(body({ name: 'Test tool bad b', amountMinor: 12.5 })).expect(400);
    await http().post('/v1/admin/subscriptions').set(as(founderToken)).send(body({ name: 'Test tool bad c', currency: 'EUR' })).expect(400);
    await http().post('/v1/admin/subscriptions').set(as(founderToken)).send(body({ name: 'Test tool bad d', category: 'cars' })).expect(400);
    await http().post('/v1/admin/subscriptions').set(as(founderToken)).send(body({ name: 'Test tool bad e', nextDueOn: '31-12-2026' })).expect(400);
    await http().post('/v1/admin/subscriptions').set(as(founderToken)).send(body({ name: 'Test tool bad f', dashboardUrl: 'http://example.com' })).expect(400);
    await http().post('/v1/admin/subscriptions').set(as(founderToken)).send(body({ name: 'Test tool bad g', dashboardUrl: 'javascript:alert(1)' })).expect(400);
    await http().post('/v1/admin/subscriptions').set(as(founderToken)).send(body({ name: 'T' })).expect(400);
  });

  it('edits a tool, keeps its own name free to save again, and logs it', async () => {
    const res = await http()
      .put(`/v1/admin/subscriptions/${toolId}`)
      .set(as(founderToken))
      .send(body({ plan: 'Team', amountMinor: 4000, nextDueOn: '2031-12-24' }))
      .expect(200);
    const edited = (res.body.items as Tool[]).find((t) => t.id === toolId);
    expect(edited).toMatchObject({ plan: 'Team', amountMinor: 4000, nextDueOn: '2031-12-24' });
    const audit = await pool.query(`select count(*)::int as n from audit_log where entity_type = 'tool_subscription' and entity_id = $1 and action = 'subscription.updated'`, [toolId]);
    expect(audit.rows[0].n).toBe(1);
  });

  it('will not rename a tool to one that is already on the list', async () => {
    await http().put(`/v1/admin/subscriptions/${toolId}`).set(as(founderToken)).send(body({ name: 'test TOOL seeded active' })).expect(400);
  });

  it('says not found for an unknown tool and rejects a malformed id', async () => {
    await http().put('/v1/admin/subscriptions/3d9a2f6e-6b4a-4c7e-8d44-1a2b3c4d5e6f').set(as(founderToken)).send(body({ name: 'Test tool nope' })).expect(404);
    await http().delete('/v1/admin/subscriptions/3d9a2f6e-6b4a-4c7e-8d44-1a2b3c4d5e6f').set(as(founderToken)).expect(404);
    await http().delete('/v1/admin/subscriptions/not-an-id').set(as(founderToken)).expect(400);
  });

  it('counts a tool due soon and one already overdue', async () => {
    const soon = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const late = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
    const far = new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10);
    await http().post('/v1/admin/subscriptions').set(as(founderToken)).send(body({ name: 'Test tool soon', nextDueOn: soon })).expect(201);
    await http().post('/v1/admin/subscriptions').set(as(founderToken)).send(body({ name: 'Test tool late', nextDueOn: late })).expect(201);
    await http().post('/v1/admin/subscriptions').set(as(founderToken)).send(body({ name: 'Test tool far', nextDueOn: far })).expect(201);
    const res = await http().get('/v1/admin/subscriptions').set(as(founderToken)).expect(200);
    const due = (res.body.summary.dueSoon as { name: string; daysLeft: number }[]).filter((d) => d.name.startsWith('Test tool'));
    expect(due.map((d) => d.name)).toEqual(['Test tool late', 'Test tool soon']);
    expect(due[0]!.daysLeft).toBeLessThan(0);
  });

  it('deletes a tool and logs who removed it', async () => {
    await http().delete(`/v1/admin/subscriptions/${toolId}`).set(as(founderToken)).expect(200);
    const gone = await pool.query(`select 1 from tool_subscriptions where id = $1`, [toolId]);
    expect(gone.rowCount).toBe(0);
    const audit = await pool.query(`select action, before from audit_log where entity_type = 'tool_subscription' and entity_id = $1 and action = 'subscription.deleted'`, [toolId]);
    expect(audit.rows[0]).toMatchObject({ action: 'subscription.deleted', before: { name: 'Test tool one' } });
  });

  it('stops working when the email is changed, because it reads the database each time', async () => {
    await pool.query(`update users set verified_email = 'someone-else@zoove.test' where id = $1`, [founderId]);
    await http().get('/v1/admin/subscriptions').set(as(founderToken)).expect(403);
    await pool.query(`update users set verified_email = $2 where id = $1`, [founderId, FOUNDER]);
    await http().get('/v1/admin/subscriptions').set(as(founderToken)).expect(200);
  });
});

describe('monthly cost maths', () => {
  const t = (over: Partial<Tool>): Tool => ({
    id: 'x', name: 'x', category: 'other', purpose: null, plan: null, status: 'active', billingCycle: 'monthly', amountMinor: 1000, currency: 'USD',
    includesGst: false, nextDueOn: null, daysLeft: null, accountEmail: null, dashboardUrl: null, notes: null, updatedAt: '2026-12-01T00:00:00.000Z', ...over,
  });

  it('turns a yearly amount into a twelfth and ignores one-time, free and unpriced tools', () => {
    expect(monthlyMinor(t({ billingCycle: 'yearly', amountMinor: 120000 }))).toBe(10000);
    expect(monthlyMinor(t({ billingCycle: 'one_time' }))).toBe(0);
    expect(monthlyMinor(t({ billingCycle: 'free' }))).toBe(0);
    expect(monthlyMinor(t({ amountMinor: null }))).toBe(0);
    expect(monthlyMinor(t({ status: 'planned' }))).toBe(0);
    expect(monthlyMinor(t({ status: 'cancelled' }))).toBe(0);
  });

  it('keeps each currency apart and counts what has no amount yet', () => {
    const s = summarise([
      t({ amountMinor: 2500 }),
      t({ amountMinor: 700 }),
      t({ currency: 'INR', billingCycle: 'yearly', amountMinor: 215000 }),
      t({ amountMinor: null }),
      t({ billingCycle: 'free', amountMinor: null }),
      t({ status: 'planned', amountMinor: null }),
    ]);
    expect(s.monthly).toEqual([{ currency: 'INR', minor: 17917 }, { currency: 'USD', minor: 3200 }]);
    expect(s.activeCount).toBe(5);
    expect(s.unpriced).toBe(1);
  });
});
