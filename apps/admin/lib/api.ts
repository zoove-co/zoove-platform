// Talks to the Zoove API as an admin. The session lives in this tab only (cleared when the tab closes).

export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'https://zoove-api-pug9.onrender.com').replace(/\/$/, '');
const SESSION_KEY = 'zoove.admin.session';

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

type Session = { token: string; refreshToken: string };

function readSession(): Session | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Session>;
    return parsed.token && parsed.refreshToken ? { token: parsed.token, refreshToken: parsed.refreshToken } : null;
  } catch {
    return null;
  }
}

function writeSession(session: Session | null): void {
  try {
    if (session) sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* storage blocked: the session will not survive a reload */
  }
}

export const hasSession = (): boolean => readSession() !== null;

async function send(path: string, init: RequestInit, token: string | null, timeoutMs = 30_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = new Headers(init.headers);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    return await fetch(`${API_URL}${path}`, { ...init, headers, signal: controller.signal });
  } catch {
    throw new ApiError('NETWORK', 'Could not reach the Zoove API. Check your connection.', 0);
  } finally {
    clearTimeout(timer);
  }
}

async function toError(response: Response): Promise<ApiError> {
  try {
    const body = (await response.json()) as { error?: { code?: string; message?: string; details?: unknown } };
    return new ApiError(body.error?.code ?? 'INTERNAL', body.error?.message ?? 'Something went wrong.', response.status, body.error?.details);
  } catch {
    return new ApiError('INTERNAL', 'Something went wrong.', response.status);
  }
}

let refreshing: Promise<Session | null> | null = null;

function refreshSession(): Promise<Session | null> {
  refreshing ??= (async () => {
    const current = readSession();
    if (!current) return null;
    try {
      const response = await send('/v1/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: current.refreshToken }) }, null, 20_000);
      if (!response.ok) {
        if (response.status === 401 || response.status === 400) writeSession(null);
        return null;
      }
      const data = (await response.json()) as Session;
      writeSession({ token: data.token, refreshToken: data.refreshToken });
      return readSession();
    } catch {
      return null;
    } finally {
      setTimeout(() => (refreshing = null), 0);
    }
  })();
  return refreshing;
}

export async function api<T>(path: string, options: { method?: string; json?: unknown } = {}): Promise<T> {
  const init: RequestInit = { method: options.method ?? (options.json !== undefined ? 'POST' : 'GET') };
  if (options.json !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(options.json);
  }
  let session = readSession();
  let response = await send(path, init, session?.token ?? null);
  if (response.status === 401 && session) {
    session = await refreshSession();
    if (session) response = await send(path, init, session.token);
  }
  if (!response.ok) {
    if (response.status === 401) throw new ApiError('SESSION_EXPIRED', 'Your session has ended. Please sign in again.', 401);
    throw await toError(response);
  }
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

export async function requestCode(email: string): Promise<{ resendAfterSeconds: number }> {
  const response = await send('/v1/auth/email-otp/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, audience: 'admin' }) }, null);
  if (!response.ok) throw await toError(response);
  return (await response.json()) as { resendAfterSeconds: number };
}

export async function verifyCode(email: string, code: string): Promise<void> {
  const response = await send('/v1/auth/email-otp/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, code, audience: 'admin' }) }, null);
  if (!response.ok) throw await toError(response);
  const data = (await response.json()) as Session;
  writeSession({ token: data.token, refreshToken: data.refreshToken });
}

export async function signOut(): Promise<void> {
  const session = readSession();
  writeSession(null);
  if (!session) return;
  try {
    await send('/v1/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: session.refreshToken }) }, null, 10_000);
  } catch {
    /* already signed out here */
  }
}

// ---- Team (mirror the API) ----

export type PermissionInfo = { key: string; group: string; label: string; hint: string; soon: boolean };
export type Member = {
  id: string;
  name: string;
  email: string | null;
  jobTitle: string;
  isOwner: boolean;
  reportsTo: { id: string; name: string } | null;
  permissions: string[];
  active: boolean;
  lastLoginAt: string | null;
  invitedAt: string;
  invitedBy: string | null;
};
export type Me = Member & { catalog: PermissionInfo[] };
export type MemberInput = { name: string; jobTitle: string; reportsTo: string | null; permissions: string[]; isOwner: boolean };

export const getMe = () => api<Me>('/v1/admin/me');
export const listTeam = () => api<{ members: Member[]; permissions: PermissionInfo[] }>('/v1/admin/team');
export const addMember = (input: MemberInput & { email: string }) => api<Member>('/v1/admin/team', { method: 'POST', json: input });
export const updateMember = (id: string, patch: Partial<MemberInput> & { active?: boolean }) => api<Member>(`/v1/admin/team/${id}`, { method: 'PATCH', json: patch });

// ---- Discount codes (mirror the API) ----

export type DiscountReason = 'goodwill' | 'emergency' | 'misconduct' | 'referral' | 'promo' | 'other';
export type DiscountCode = {
  id: string;
  code: string;
  kind: 'percent' | 'flat';
  percentOff: number | null;
  flatOffPaise: number | null;
  maxDiscountPaise: number | null;
  reason: DiscountReason;
  note: string | null;
  customerEmail: string | null;
  maxRedemptions: number;
  perUserLimit: number;
  used: number;
  minOrderPaise: number;
  appliesTo: 'any' | 'session' | 'package';
  expiresAt: string | null;
  status: 'active' | 'expired' | 'used_up' | 'disabled';
  createdBy: string | null;
  createdAt: string;
};
export type NewDiscountCode = {
  code?: string;
  kind: 'percent' | 'flat';
  percentOff?: number;
  flatOffPaise?: number;
  maxDiscountPaise?: number;
  reason: DiscountReason;
  note?: string;
  customerEmail?: string;
  maxRedemptions: number;
  perUserLimit: number;
  minOrderPaise: number;
  appliesTo: 'any' | 'session' | 'package';
  expiresAt?: string;
};
export const listDiscountCodes = () => api<DiscountCode[]>('/v1/admin/discount-codes');
export const createDiscountCode = (input: NewDiscountCode) => api<DiscountCode>('/v1/admin/discount-codes', { method: 'POST', json: input });
export const disableDiscountCode = (id: string) => api<DiscountCode>(`/v1/admin/discount-codes/${id}/disable`, { method: 'POST', json: {} });

// ---- Trainer applications (mirror the API) ----

export type Status = 'submitted' | 'in_review' | 'changes_requested' | 'approved' | 'rejected';
export type Filter = 'pending' | 'changes_requested' | 'approved' | 'rejected' | 'all';

export type TrainerStatus = 'active' | 'paused' | 'suspended' | 'revoked';
export type ListItem = { trainerStatus: TrainerStatus | null; acceptingJobs: boolean | null; id: string; name: string; phone: string | null; email: string | null; status: Status; specialties: string[]; experienceYears: number | null; source: string | null; submittedAt: string | null };
export type ListResult = { items: ListItem[]; counts: Record<string, number> };

export type DocKind = 'aadhaar_front' | 'aadhaar_back' | 'pan_card' | 'selfie' | 'certificate' | 'other';

export type Detail = {
  trainerStatus: TrainerStatus | null;
  acceptingJobs: boolean | null;
  id: string;
  status: Status | 'draft';
  phone: string | null;
  source: string | null;
  form: {
    firstName: string | null;
    lastName: string | null;
    dateOfBirth: string | null;
    gender: string | null;
    email: string | null;
    addressLine: string | null;
    addressArea: string | null;
    addressCity: string;
    addressPincode: string | null;
    specialties: string[];
    experienceYears: number | null;
    languages: string[];
    bio: string | null;
    panLast4: string | null;
    aadhaarLast4: string | null;
  };
  documents: { id: string; kind: DocKind; status: 'uploaded' | 'accepted' | 'rejected'; note: string | null; mimeType: string; uploadedAt: string }[];
  reviewNote: string | null;
  submittedAt: string | null;
  events: { type: string; actor: string; payload: Record<string, unknown>; at: string }[];
};

export const listApplications = (filter: Filter, search: string) => {
  const params = new URLSearchParams({ limit: '200' });
  if (filter !== 'all') params.set('status', filter);
  if (search.trim()) params.set('search', search.trim());
  return api<ListResult>(`/v1/admin/trainer-applications?${params.toString()}`);
};
export const getApplication = (id: string) => api<Detail>(`/v1/admin/trainer-applications/${id}`);
export const documentLink = (id: string, documentId: string) => api<{ url: string; expiresInSeconds: number }>(`/v1/admin/trainer-applications/${id}/documents/${documentId}/url`);
export const setTrainerStatus = (id: string, status: TrainerStatus, reason?: string) =>
  api<unknown>(`/v1/admin/trainer-applications/${id}/trainer-status`, { method: 'POST', json: reason ? { status, reason } : { status } });
export type ProfileEdit = Partial<{ firstName: string; lastName: string; dateOfBirth: string; gender: string; addressLine: string; addressArea: string; addressPincode: string; specialties: string[]; experienceYears: number; languages: string[]; bio: string }>;
export const editTrainerProfile = (id: string, edit: ProfileEdit) => api<Detail>(`/v1/admin/trainer-applications/${id}/profile`, { method: 'PATCH', json: edit });
export const startReview = (id: string) => api<unknown>(`/v1/admin/trainer-applications/${id}/start-review`, { method: 'POST', json: {} });
export const approve = (id: string, note?: string) => api<unknown>(`/v1/admin/trainer-applications/${id}/approve`, { method: 'POST', json: note ? { note } : {} });
export const reject = (id: string, reason: string) => api<unknown>(`/v1/admin/trainer-applications/${id}/reject`, { method: 'POST', json: { reason } });
export const requestChanges = (id: string, note: string, documentIds: string[]) => api<unknown>(`/v1/admin/trainer-applications/${id}/request-changes`, { method: 'POST', json: { note, documentIds } });

export const STATUS_LABEL: Record<string, string> = {
  submitted: 'New',
  active: 'Active',
  paused: 'Paused',
  suspended: 'Suspended',
  revoked: 'Revoked',
  in_review: 'In review',
  changes_requested: 'Changes requested',
  approved: 'Approved',
  rejected: 'Rejected',
  draft: 'Draft',
};
export const KIND_LABEL: Record<string, string> = {
  aadhaar_front: 'Aadhaar front',
  aadhaar_back: 'Aadhaar back',
  pan_card: 'PAN card',
  selfie: 'Selfie',
  certificate: 'Certificate',
  other: 'Other',
};

// Specialties are stored as slugs (yoga, pilates). Show them as words.
export const nice = (slug: string): string => slug.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase());

// ---- Party requests and packages (mirror the API) ----

export type PartyStatus = 'new' | 'contacted' | 'confirmed' | 'cancelled';
export type PartyRequest = {
  id: string; occasion: string; serviceSlug: string; guests: number; startsAt: string; status: PartyStatus; createdAt: string;
  customer: string; contactPhone: string | null; note: string | null; adminNote: string | null; address: string; handledBy: string | null; handledAt: string | null;
};
export const listPartyRequests = () => api<PartyRequest[]>('/v1/admin/party-requests');
export const setPartyStatus = (id: string, status: PartyStatus, adminNote?: string) =>
  api<PartyRequest>(`/v1/admin/party-requests/${id}/status`, { method: 'POST', json: adminNote ? { status, adminNote } : { status } });

export type PackageOrder = {
  id: string; name: string; sessionsCount: number; listPricePaise: number; discountPaise: number; discountCode: string | null; totalPaise: number;
  status: 'awaiting_payment' | 'paid' | 'cancelled'; creditsLeft: number; creditsTotal: number; expiresAt: string | null; paidAt: string | null; createdAt: string;
  expired: boolean; creditsUnused: number;
  customer: string; paymentMethod: string | null; paymentReference: string | null;
};
export type AdminPackage = { id: string; name: string; sessionsCount: number; pricePaise: number; originalPricePaise: number | null; validityDays: number | null; badge: string | null; isActive: boolean };
export type PackageInput = { name: string; sessionsCount: number; pricePaise: number; originalPricePaise: number | null; validityDays: number | null; badge: string | null; isActive: boolean };
export const listPackageOrders = () => api<PackageOrder[]>('/v1/admin/package-orders');
export const markOrderPaid = (id: string, method: string, reference: string) => api<PackageOrder>(`/v1/admin/package-orders/${id}/mark-paid`, { method: 'POST', json: { method, reference } });
export const cancelOrder = (id: string) => api<PackageOrder>(`/v1/admin/package-orders/${id}/cancel`, { method: 'POST', json: {} });
export type PackageException = { id: string; reason: string; extraSessions: number; extendDays: number; expiresAt: string | null; by: string; at: string };
export const grantPackageException = (id: string, input: { extraSessions: number; extendDays: number; reason: string }) =>
  api<PackageOrder>(`/v1/admin/package-orders/${id}/exception`, { method: 'POST', json: input });
export const packageExceptions = (id: string) => api<PackageException[]>(`/v1/admin/package-orders/${id}/history`);
export const listAdminPackages = () => api<AdminPackage[]>('/v1/admin/packages');
export const savePackage = (id: string | null, input: PackageInput) => api<AdminPackage>(id ? `/v1/admin/packages/${id}` : '/v1/admin/packages', { method: 'POST', json: input });

// ---- Offerings (services, styles, prices), rewards and sessions (mirror the API) ----

export type BookingModeKey = 'instant' | 'scheduled' | 'demo';
export type PriceCell = { pricePaise: number } | null;
export type AdminFormat = { id: string; slug: string; name: string; description: string | null; sortOrder: number; isActive: boolean };
export type AdminService = {
  id: string; slug: string; name: string; tagline: string | null; durationMinMinutes: number; durationMaxMinutes: number; intensity: string | null;
  sortOrder: number; isActive: boolean; formats: AdminFormat[]; ownPrices: Record<BookingModeKey, PriceCell>;
};
export type ParticipantRule = { participant: 'duo' | 'loved_one' | 'group'; percent: number; perHead: boolean; isPlaceholder: boolean };
export type Offerings = { services: AdminService[]; defaultPrices: Record<BookingModeKey, PriceCell>; participants: ParticipantRule[] };
export type ServiceInput = { name: string; tagline: string | null; durationMinMinutes: number; durationMaxMinutes: number; intensity: string | null; sortOrder: number; isActive: boolean };
export type FormatInput = { name: string; description: string | null; sortOrder: number; isActive: boolean };
export const getOfferings = () => api<Offerings>('/v1/admin/offerings');
export const createService = (slug: string, input: ServiceInput) => api<{ id: string }>('/v1/admin/offerings/services', { method: 'POST', json: { slug, ...input } });
export const updateService = (id: string, input: ServiceInput) => api<{ id: string }>(`/v1/admin/offerings/services/${id}`, { method: 'POST', json: input });
export const createFormat = (serviceId: string, slug: string, input: FormatInput) => api<{ id: string }>(`/v1/admin/offerings/services/${serviceId}/formats`, { method: 'POST', json: { slug, ...input } });
export const updateFormat = (serviceId: string, formatId: string, input: FormatInput) => api<{ id: string }>(`/v1/admin/offerings/services/${serviceId}/formats/${formatId}`, { method: 'POST', json: input });
export const setPrice = (serviceId: string | null, mode: BookingModeKey, pricePaise: number | null) => api<Offerings>('/v1/admin/offerings/prices', { method: 'PUT', json: { serviceId, mode, pricePaise } });
export const setParticipantRule = (participant: string, percent: number, perHead: boolean) => api<Offerings>(`/v1/admin/offerings/participants/${participant}`, { method: 'PUT', json: { percent, perHead } });

export type RewardSide = 'referrer' | 'friend';
export type RewardRule = { side: RewardSide; enabled: boolean; kind: 'flat' | 'percent' | null; flatOffPaise: number | null; percentOff: number | null; maxDiscountPaise: number | null; validDays: number };
export type IssuedReward = { id: string; side: RewardSide; customer: string; code: string; worth: string; state: 'unused' | 'used' | 'expired' | 'switched_off'; createdAt: string; expiresAt: string | null; usedAt: string | null };
export type RewardsOverview = { rules: RewardRule[]; issued: IssuedReward[]; stats: { signedUp: number; booked: number; rewardsGiven: number } };
export const getRewards = () => api<RewardsOverview>('/v1/admin/rewards');
export const saveReward = (side: RewardSide, rule: Omit<RewardRule, 'side'>) => api<RewardsOverview>(`/v1/admin/rewards/${side}`, { method: 'PUT', json: rule });
export const switchOffReward = (id: string) => api<RewardsOverview>(`/v1/admin/rewards/issued/${id}/switch-off`, { method: 'POST', json: {} });

export type SessionStatus = 'matching' | 'confirmed' | 'rematching' | 'completed' | 'cancelled';
export type AdminSession = {
  id: string; sessionCode: string; status: SessionStatus; mode: string; participant: string; groupSize: number | null; serviceName: string; formatName: string;
  startsAt: string | null; whenLabel: string; startPassed: boolean; area: string | null; customerId: string; customerName: string; customerContact: string; customerPhone: string | null;
  trainerId: string | null; trainerApplicationId: string | null; trainerPhone: string | null; trainerName: string | null; trainerCancelCount: number; trainerCancelledAt: string | null; canMarkNoShow: boolean; live: boolean; startedAt: string | null; endsAt: string | null; rating: number | null; totalPaise: number; paidWithCredit: boolean; discountCode: string | null; createdAt: string;
};
export type SessionDetail = AdminSession & {
  addressLabel: string; addressLine: string; pincode: string | null; recipient: { name: string; phone: string } | null;
  events: { type: string; actor: string; payload: Record<string, unknown>; createdAt: string }[];
};
export type SessionFilter = 'needs_trainer' | 'upcoming' | 'all';
export const sessionSummary = () => api<{ needsTrainer: number; trainerCancelled: number; overdue: number }>('/v1/admin/sessions/summary');
export const listSessions = (filter: SessionFilter, q: string, customerId?: string) => api<AdminSession[]>(`/v1/admin/sessions?filter=${filter}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}${customerId ? `&customerId=${customerId}` : ''}`);
export const getSession = (id: string) => api<SessionDetail>(`/v1/admin/sessions/${id}`);
// Trainers who are free for this session (not busy at its time, did not drop it). sameDay = sessions they already have that day.
export type AvailableTrainer = { id: string; name: string; sameDay: number; acceptingJobs: boolean };
export const listAvailableTrainers = (id: string) => api<AvailableTrainer[]>(`/v1/admin/sessions/${id}/available-trainers`);
export const recordTrainerCancel = (id: string, reason: string) => api<SessionDetail>(`/v1/admin/sessions/${id}/trainer-cancel`, { method: 'POST', json: { reason } });
export const assignTrainer = (id: string, trainerId: string) => api<SessionDetail>(`/v1/admin/sessions/${id}/assign`, { method: 'POST', json: { trainerId } });
export type DispatchSettings = { alertAll: boolean };
export const getDispatchSettings = () => api<DispatchSettings>('/v1/admin/sessions/dispatch-settings');
export const saveDispatchSettings = (alertAll: boolean) => api<DispatchSettings>('/v1/admin/sessions/dispatch-settings', { method: 'PUT', json: { alertAll } });
export const completeSession = (id: string) => api<SessionDetail>(`/v1/admin/sessions/${id}/complete`, { method: 'POST', json: {} });
export const recordTrainerNoShow = (id: string, note: string) => api<SessionDetail>(`/v1/admin/sessions/${id}/no-show`, { method: 'POST', json: { note } });
export const moveSession = (id: string, startsAt: string, reason: string) => api<SessionDetail>(`/v1/admin/sessions/${id}/reschedule`, { method: 'POST', json: { startsAt, reason } });

// ---- Customers (read-only) ----
export type CustomerRow = {
  id: string; name: string | null; email: string | null; phone: string | null; status: string; joinedAt: string; lastLoginAt: string | null;
  sessionsDone: number; sessionsUpcoming: number; spentPaise: number;
};
export type CustomerDetail = CustomerRow & {
  addresses: { id: string; label: string; line1: string; line2: string | null; locality: string | null; city: string; pincode: string | null; isDefault: boolean }[];
  bookings: { id: string; sessionCode: string; serviceName: string; formatName: string; mode: string; status: string; startsAt: string | null; trainerName: string | null; trainerApplicationId: string | null; totalPaise: number; rating: number | null; createdAt: string }[];
  packages: { id: string; name: string; status: string; creditsTotal: number; creditsUsed: number; expiresAt: string | null; totalPaise: number }[];
  referralCode: string | null;
  referredBy: string | null;
  ratingsGiven: number;
};
export const listCustomers = (q: string) => api<{ customers: CustomerRow[]; total: number }>(`/v1/admin/customers${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`);
export const getCustomer = (id: string) => api<CustomerDetail>(`/v1/admin/customers/${id}`);

export type AdminArea = { id: string; slug: string; name: string; city: string; status: 'active' | 'locked'; rolloutStage: number; activatedAt: string | null; pincodes: string[]; trainerCount: number };
export const listAreas = () => api<AdminArea[]>('/v1/admin/areas');
export const createArea = (input: { name: string; city: string; pincodes: string[]; active: boolean }) => api<{ id: string }>('/v1/admin/areas', { method: 'POST', json: input });
export const renameArea = (id: string, name: string) => api<AdminArea[]>(`/v1/admin/areas/${id}`, { method: 'POST', json: { name } });
export const setAreaActive = (id: string, active: boolean) => api<AdminArea[]>(`/v1/admin/areas/${id}/status`, { method: 'PUT', json: { active } });
export const addAreaPincode = (id: string, pincode: string) => api<AdminArea[]>(`/v1/admin/areas/${id}/pincodes`, { method: 'POST', json: { pincode } });
export const removeAreaPincode = (id: string, pincode: string) => api<AdminArea[]>(`/v1/admin/areas/${id}/pincodes/${pincode}`, { method: 'DELETE' });

// ---- Tools and costs (only admin@zoove.co; the API refuses everyone else) ----

export type ToolCategory = 'hosting' | 'database' | 'email' | 'domain' | 'source_code' | 'mobile' | 'analytics' | 'messaging' | 'workspace' | 'monitoring' | 'other';
export type ToolStatus = 'active' | 'planned' | 'paused' | 'cancelled';
export type ToolCycle = 'monthly' | 'yearly' | 'one_time' | 'usage' | 'free';
export type ToolCurrency = 'USD' | 'INR';
export type ToolInput = {
  name: string; category: ToolCategory; purpose: string | null; plan: string | null; status: ToolStatus; billingCycle: ToolCycle;
  amountMinor: number | null; currency: ToolCurrency; includesGst: boolean; nextDueOn: string | null; accountEmail: string | null; dashboardUrl: string | null; notes: string | null;
};
export type Tool = ToolInput & { id: string; daysLeft: number | null; updatedAt: string };
export type ToolsSummary = {
  monthly: { currency: ToolCurrency; minor: number }[];
  activeCount: number;
  unpriced: number;
  dueSoon: { id: string; name: string; nextDueOn: string; daysLeft: number }[];
};
export type ToolsList = { items: Tool[]; summary: ToolsSummary };
export const listTools = () => api<ToolsList>('/v1/admin/subscriptions');
export const createTool = (input: ToolInput) => api<ToolsList>('/v1/admin/subscriptions', { method: 'POST', json: input });
export const updateTool = (id: string, input: ToolInput) => api<ToolsList>(`/v1/admin/subscriptions/${id}`, { method: 'PUT', json: input });
export const deleteTool = (id: string) => api<ToolsList>(`/v1/admin/subscriptions/${id}`, { method: 'DELETE' });

// "Needs attention": what the team should act on now. The server only returns the groups this admin may handle.
export type AttentionItem = { id: string; title: string; detail: string; since: string; href: string; urgent: boolean };
export type AttentionGroup = { key: string; title: string; hint: string; href: string; items: AttentionItem[] };
export type Attention = { total: number; urgent: number; groups: AttentionGroup[]; generatedAt: string };
export const getAttention = () => api<Attention>('/v1/admin/attention');

// ---- Trainer earnings and analytics ----
export type EarnPeriod = { sessions: number; earnedPaise: number; valuePaise?: number };
export type EarnSlice = { name: string; sessions: number; earnedPaise: number };
// What a trainer earns for one completed session, by kind of session (null = not set). The same for every trainer.
export type TrainerPayouts = { personal: number | null; duo: number | null; loved_one: number | null; group: number | null };
export type TrainerInsights = {
  payouts: TrainerPayouts; earningsKnown: boolean;
  periods: { today: EarnPeriod; week: EarnPeriod; month: EarnPeriod; lifetime: EarnPeriod };
  weekly: { label: string; start: string; sessions: number; earnedPaise: number }[];
  monthly: { label: string; month: string; sessions: number; earnedPaise: number }[];
  byService: EarnSlice[]; byParticipant: EarnSlice[]; byMode: EarnSlice[];
  upcoming: number; rating: { average: number | null; count: number };
};
export type TrainerSessionItem = {
  id: string; sessionCode: string; serviceName: string; formatName: string; participant: string; mode: string; status: string; startsAt: string | null; whenLabel: string; area: string | null;
  customerId: string; customerName: string; live: boolean; totalPaise: number; earnedPaise: number | null; rating: number | null;
};
export type TrainerPerformance = { insights: TrainerInsights; live: TrainerSessionItem[]; upcoming: TrainerSessionItem[]; past: TrainerSessionItem[] };
export const getTrainerPerformance = (applicationId: string) => api<TrainerPerformance>(`/v1/admin/trainers/${applicationId}/performance`);
export const getTrainerPayout = () => api<{ payouts: TrainerPayouts }>('/v1/admin/trainer-payout');
export const setTrainerPayout = (payouts: TrainerPayouts) => api<{ payouts: TrainerPayouts; filledIn: number }>('/v1/admin/trainer-payout', { method: 'PUT', json: { payouts } });

// Trainers asking to change their sign-in email or mobile number. Approving changes it right away (the email is their sign-in).
export type ContactRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';
export type TrainerContactRequest = {
  id: string; kind: 'email' | 'phone'; newValue: string; oldValue: string | null; reason: string | null; status: ContactRequestStatus; decisionNote: string | null;
  createdAt: string; decidedAt: string | null; decidedByName: string | null; applicationId: string | null; trainerName: string;
};
export const listTrainerContactRequests = (status: ContactRequestStatus | 'all') => api<{ pending: number; requests: TrainerContactRequest[] }>(`/v1/admin/trainer-contact-requests?status=${status}`);
export const approveContactRequest = (id: string, note?: string) => api<TrainerContactRequest>(`/v1/admin/trainer-contact-requests/${id}/approve`, { method: 'POST', json: note ? { note } : {} });
export const rejectContactRequest = (id: string, note: string) => api<TrainerContactRequest>(`/v1/admin/trainer-contact-requests/${id}/reject`, { method: 'POST', json: { note } });

// ---- Complaints (mirror the API) ----
export type ComplaintSide = 'customer' | 'trainer';
export type ComplaintStatus = 'open' | 'waiting_on_user' | 'resolved';
export type ComplaintStatusFilter = 'active' | ComplaintStatus | 'all';
export type ComplaintRow = {
  id: string; code: string; side: ComplaintSide; category: string; categoryLabel: string; subject: string; status: ComplaintStatus; urgent: boolean;
  personName: string; personPhone: string | null; sessionCode: string | null; assignedToId: string | null; assignedToName: string | null;
  lastMessage: { from: 'user' | 'admin' | 'system'; body: string } | null; lastMessageAt: string; createdAt: string; resolvedAt: string | null;
};
export type ComplaintMessage = { id: string; from: 'user' | 'admin' | 'system'; internal: boolean; authorName: string | null; body: string; createdAt: string };
export type ComplaintSession = {
  id: string; code: string; serviceName: string; mode: string; status: string; startsAt: string | null; startedAt: string | null; completedAt: string | null; area: string | null;
  customerName: string | null; customerPhone: string | null; trainerName: string | null; trainerPhone: string | null;
};
export type ComplaintDetail = ComplaintRow & {
  messages: ComplaintMessage[]; resolutionNote: string | null; resolvedByName: string | null;
  person: { id: string; name: string; phone: string | null; email: string | null; complaintsTotal: number; complaintsOpen: number };
  session: ComplaintSession | null;
  related: { id: string; code: string; side: ComplaintSide; status: ComplaintStatus; subject: string }[];
};
export type ComplaintLink = { id: string; code: string; side: ComplaintSide; status: ComplaintStatus; subject: string; createdAt?: string };
export const listComplaints = (o: { side?: ComplaintSide | undefined; status: ComplaintStatusFilter; q: string; mine: boolean }) => {
  const params = new URLSearchParams({ status: o.status });
  if (o.side) params.set('side', o.side);
  if (o.q.trim()) params.set('q', o.q.trim());
  if (o.mine) params.set('mine', 'true');
  return api<ComplaintRow[]>(`/v1/admin/complaints?${params.toString()}`);
};
export const complaintSummary = () => api<{ open: number; urgent: number }>('/v1/admin/complaints/summary');
export const complaintAssignees = () => api<{ id: string; name: string }[]>('/v1/admin/complaints/assignees');
export const getComplaint = (id: string) => api<ComplaintDetail>(`/v1/admin/complaints/${id}`);
export const replyToComplaint = (id: string, body: string) => api<ComplaintDetail>(`/v1/admin/complaints/${id}/reply`, { method: 'POST', json: { body } });
export const noteOnComplaint = (id: string, body: string) => api<ComplaintDetail>(`/v1/admin/complaints/${id}/note`, { method: 'POST', json: { body } });
export const assignComplaint = (id: string, assigneeId: string | null) => api<ComplaintDetail>(`/v1/admin/complaints/${id}/assign`, { method: 'POST', json: { assigneeId } });
export const resolveComplaint = (id: string, note: string) => api<ComplaintDetail>(`/v1/admin/complaints/${id}/resolve`, { method: 'POST', json: { note } });
export const reopenComplaint = (id: string) => api<ComplaintDetail>(`/v1/admin/complaints/${id}/reopen`, { method: 'POST', json: {} });
export const complaintsForSession = (bookingId: string) => api<ComplaintLink[]>(`/v1/admin/complaints/by-session/${bookingId}`);
export const complaintsForPerson = (userId: string) => api<ComplaintLink[]>(`/v1/admin/complaints/by-person/${userId}`);
