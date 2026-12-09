export type ConsentKey = 'learning' | 'personalization' | 'location' | 'measurement';
export type NoticeKind = 'recurring' | 'promotion' | 'price-drop' | 'household';
export type StoreRole = 'primary' | 'additional' | 'excluded';
export type Preference = {
  id: string;
  targetKind: 'family' | 'sku' | 'intent';
  targetId: string;
  attribute: 'brand' | 'package' | 'quantity' | 'diet' | 'kosher' | 'variant' | 'allergen' | 'other';
  value: string;
  kind: 'required' | 'preferred' | 'flexible';
};
export type StorePreference = { storeId: string; role: StoreRole; contextRef?: string | null };
export type Loyalty = { retailerId: string; clubId: string; membershipState: 'declared' | 'notDeclared' | 'unknown' };
export type Profile = {
  scope: string;
  revision: number;
  profile: {
    consents: Record<ConsentKey, boolean>;
    consentRevision: number;
    preferences: Preference[];
    stores: StorePreference[];
    memberships: Loyalty[];
    notifications: { kinds: NoticeKind[]; minDropCents: number };
  };
  guestPreferenceReview: Preference[];
  departmentSuggestions: { storeId: string; departments: string[]; sampleCount: number }[];
};
export type AccountAction =
  | 'consents' | 'notifications' | 'preference' | 'remove-preference' | 'stores' | 'loyalty'
  | 'reset-learning' | 'apply-recurring' | 'feedback' | 'import-guest' | 'adopt-guest-preference'
  | 'check-offers' | 'dismiss-notice' | 'department-order';
export type QueueItem = { status: 'pending' | 'conflict' | 'rejected'; operationId: string; action: string; payload: Record<string, unknown> };
export type QueueState<T> = {
  state: T | null;
  localRevision: number;
  queue: QueueItem[];
  blocked: boolean;
};
export type SourceList = { id: string; name: string; archived?: boolean; items?: unknown[] };
export type GuestRecord = { id: string; name?: string; items?: unknown[]; receipts?: unknown[]; value?: string };
export type GuestLibrarySnapshot = {
  localRevision: number;
  library: { lists: SourceList[]; drafts: GuestRecord[]; purchases: GuestRecord[]; preferences: Preference[]; activeDraftId: string | null };
};
export type MigrationSelection = { listIds: string[]; draftIds: string[]; purchaseIds: string[]; preferenceIds: string[]; activateDraft: boolean };
export type MigrationReview = {
  selection: MigrationSelection;
  retained: Record<string, number>;
  sourceRevision: number;
  targetScope: string;
  request: Record<string, unknown>;
};
export type GuestSdk = {
  read(): Promise<GuestLibrarySnapshot>;
  review(target: Profile, selection: MigrationSelection): Promise<MigrationReview>;
  pending(): Promise<{ preview: MigrationReview; attempted: boolean; ack: unknown } | null>;
  confirm(review: MigrationReview, send: (request: Record<string, unknown>) => Promise<unknown>): Promise<unknown>;
  savePrivateRecord(kind: 'preferences', row: Preference, options: { localRevision: number; operationId: string }): Promise<unknown>;
};
export type Device = {
  scope: string;
  pendingCount(): Promise<number>;
  eraseLocal(options: { confirmScope: string; discardPending?: boolean }): Promise<void>;
};
export type FirebaseBinding = {
  project: string;
  authApiKey: string;
  firestoreEmulatorHost?: string;
  authEmulatorHost?: string;
  getIdentity(): Promise<{ uid: string; idToken: string } | null>;
};
export type Identity = { name: string; uid?: string; kind: 'firebase' | 'cookie' };
export type DirectoryStore = { id: string; name?: string; city?: string; address?: string; chain_id?: string; retailer_id?: string };
export type AccountServices = {
  api: {
    read(domain: 'account' | 'lists', action: string, query?: Record<string, string>): Promise<unknown>;
    mutate(domain: 'account', action: AccountAction, body: Record<string, unknown>): Promise<unknown>;
    catalog(body: Record<string, unknown>): Promise<unknown>;
    erasePrivateData(input: { confirm: 'erase-private-shopping-data'; scope: string }): Promise<unknown>;
  };
  identity: Identity | null;
  scope: string | null;
  signIn?: (input: { account: string; password: string; register: boolean }) => Promise<void>;
  signOut?: () => Promise<void>;
  reauthenticate?: (password: string) => Promise<void>;
  firebase?: FirebaseBinding;
  getGuestLibrary(): Promise<GuestSdk>;
  getAccountDevice(scope: string): Promise<Device>;
  eraseGuestData?(): Promise<void>;
  refreshLibrary?(): Promise<void>;
  hostedFixture: boolean;
  region: string;
  setRegion?: (region: string) => void;
};
export function accountError(error: unknown): string {
  const value = error as { status?: number; code?: string };
  if (value?.code === 'last_owner_transfer_required') return 'צריך להעביר את ניהול משק הבית לחבר פעיל ולהמתין לאישורו.';
  if (value?.code === 'pending_work' || value?.code === 'review_pending_device_work') return 'יש שינויים מקומיים שעדיין ממתינים לסנכרון.';
  if (value?.code === 'identity_changed' || value?.status === 401) return 'צריך להתחבר שוב לחשבון הנכון כדי להמשיך.';
  if (value?.status === 403) return 'הפעולה דורשת גישה שאינה זמינה לחשבון הזה.';
  if (value?.status === 404) return 'הרשומה אינה זמינה או שהקישור אינו בתוקף.';
  if (value?.status === 409 || value?.code === 'local_revision_conflict') return 'המידע השתנה. יש לבדוק את הגרסה העדכנית לפני שמנסים שוב.';
  if (value?.status === 410) return 'המידע הפרטי של החשבון נמחק.';
  if (value?.status === 0 || navigator.onLine === false) return 'אין חיבור כרגע. אפשר לחזור לפעולה כשהחיבור יתחדש.';
  if (value?.status === 400) return 'צריך לבדוק את פרטי הפעולה ולנסות שוב.';
  if (value?.status === 429) return 'בוצעו יותר מדי בקשות. אפשר לנסות שוב בעוד כמה דקות.';
  if (value?.status === 507 || ['QuotaExceededError', 'InvalidStateError'].includes((error as Error)?.name)) return 'לא ניתן לשמור את הפעולה באחסון.';
  return 'לא הצלחנו להשלים את הפעולה. אפשר לנסות שוב.';
}
