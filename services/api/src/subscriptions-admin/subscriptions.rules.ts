// Tools and subscriptions: who may see the page, and what a row may hold.

// Only this sign-in may see or change the list, even an owner of the admin team cannot. It holds payment details of the
// company, so it is kept to the founders' shared account. Change it here.
export const SUBSCRIPTIONS_OWNER_EMAIL = 'admin@zoove.co';

export const CATEGORIES = ['hosting', 'database', 'email', 'domain', 'source_code', 'mobile', 'analytics', 'messaging', 'workspace', 'monitoring', 'other'] as const;
export const STATUSES = ['active', 'planned', 'paused', 'cancelled'] as const;
export const CYCLES = ['monthly', 'yearly', 'one_time', 'usage', 'free'] as const;
export const CURRENCIES = ['USD', 'INR'] as const;

// "Due soon" on the page and in the summary.
export const DUE_SOON_DAYS = 30;
