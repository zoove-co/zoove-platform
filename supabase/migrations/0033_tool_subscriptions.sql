-- The tools and services Zoove pays for to run (hosting, database, email, domain...). Kept in the database so the team can see what
-- each one is for, what it costs and when it is next due. Only the owner account (admin@zoove.co) can see or change it: that check is in the API.
create table tool_subscriptions (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 2 and 60),
  category text not null check (category in (
    'hosting', 'database', 'email', 'domain', 'source_code', 'mobile', 'analytics', 'messaging', 'workspace', 'monitoring', 'other'
  )),
  -- What we use it for, in one line.
  purpose text check (purpose is null or length(purpose) <= 200),
  plan text check (plan is null or length(plan) <= 80),
  -- planned = not paid for yet, active = in use, paused and cancelled are kept for the record.
  status text not null default 'active' check (status in ('active', 'planned', 'paused', 'cancelled')),
  -- usage = the amount changes each month, so the amount is a typical month.
  billing_cycle text not null default 'monthly' check (billing_cycle in ('monthly', 'yearly', 'one_time', 'usage', 'free')),
  -- Smallest unit (cents or paise). Empty when we have not written it down yet.
  amount_minor integer check (amount_minor is null or (amount_minor >= 0 and amount_minor <= 1000000000)),
  currency text not null default 'USD' check (currency in ('USD', 'INR')),
  includes_gst boolean not null default false,
  next_due_on date,
  -- Which sign-in owns the account, so the team knows where to look. Never a password.
  account_email text check (account_email is null or length(account_email) <= 120),
  dashboard_url text check (dashboard_url is null or (length(dashboard_url) <= 300 and dashboard_url like 'https://%')),
  notes text check (notes is null or length(notes) <= 600),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index tool_subscriptions_name_key on tool_subscriptions (lower(name));
create index tool_subscriptions_created_by_idx on tool_subscriptions (created_by) where created_by is not null;
create trigger tool_subscriptions_set_updated_at before update on tool_subscriptions
  for each row execute function set_updated_at();
alter table tool_subscriptions enable row level security;

-- What we already know. Amounts are written down only where a real invoice or a note from the founders gave one.
insert into tool_subscriptions (name, category, purpose, plan, status, billing_cycle, amount_minor, currency, includes_gst, next_due_on, account_email, dashboard_url, notes) values
  ('Supabase', 'database', 'Database and trainer ID documents (zoove-prod). A second project, zoove-dev, also runs.', 'Pro', 'active', 'monthly', 4070, 'USD', true, '2026-12-24', null, 'https://supabase.com/dashboard',
   'Invoice of 24 Nov 2026: Pro plan $25.00 + server time $9.49 (two projects, minus the $10 credit) + 18% GST $6.21 = $40.70. Pausing zoove-dev would save about $11.20 a month.'),
  ('Render', 'hosting', 'Runs the API.', 'Paid web service', 'active', 'monthly', 700, 'USD', false, null, null, 'https://dashboard.render.com/billing',
   'Invoices: Oct 2026 $2.05, Nov 2026 $6.36, Dec 2026 projected $7.00. The Nov invoice was still unpaid on 4 Dec 2026: pay it and fix the card, or service can be stopped.'),
  ('Vercel', 'hosting', 'Hosting for the admin panel and the public pages.', null, 'active', 'monthly', null, 'USD', false, null, null, 'https://vercel.com/dashboard', 'Plan and amount not written down yet.'),
  ('Resend', 'email', 'Every email the platform sends, such as sign-in codes and alerts.', null, 'active', 'monthly', null, 'USD', false, null, null, 'https://resend.com/settings/billing', 'Plan and amount not written down yet.'),
  ('Expo (EAS)', 'mobile', 'App builds, instant updates and phone push for both apps.', null, 'active', 'monthly', null, 'USD', false, null, null, 'https://expo.dev/accounts', 'Plan and amount not written down yet.'),
  ('Google Workspace', 'workspace', 'Team email such as admin@zoove.co.', null, 'active', 'monthly', null, 'INR', false, null, null, 'https://admin.google.com', 'See Billing, then Subscriptions, in the Google Admin Console for the plan and price.'),
  ('Domain zoove.co', 'domain', 'The zoove.co address.', null, 'active', 'yearly', 215000, 'INR', false, null, null, null, 'Noted at purchase as about Rs 2,150 a year. Check the renewal date and where it is registered.'),
  ('GitHub', 'source_code', 'The code for the API, the admin panel and both apps.', null, 'active', 'monthly', null, 'USD', false, null, null, null, 'Plan and amount not written down yet.'),
  ('Firebase', 'mobile', 'Phone push credentials for the Android apps.', null, 'active', 'monthly', null, 'USD', false, null, null, 'https://console.firebase.google.com', 'Plan and amount not written down yet.'),
  ('MSG91', 'messaging', 'SMS for mobile-number sign-in. Coded and switched off.', null, 'planned', 'usage', null, 'INR', false, null, null, null, 'Not switched on yet.'),
  ('CleverTap', 'analytics', 'Marketing journeys and retention. Our side is built.', null, 'planned', 'monthly', null, 'USD', false, null, null, null, 'Not switched on yet.'),
  ('Sentry', 'monitoring', 'Crash and error reports from the API and both apps.', null, 'planned', 'monthly', null, 'USD', false, null, null, 'https://sentry.io', 'Not switched on until the key is added.'),
  ('Apple Developer Program', 'mobile', 'Needed to publish the iPhone apps.', null, 'planned', 'yearly', null, 'USD', false, null, null, null, 'Not set up yet.')
on conflict do nothing;
