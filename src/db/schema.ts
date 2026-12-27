import type { ColumnType, Generated, Selectable } from 'kysely';

// TypeScript view of the tables created in migrations/. Column names are camelCase here and
// snake_case in Postgres (CamelCasePlugin translates). Keep this file in step with every migration
// that changes a table.

// Set by the database, readable, never written by the app.
type CreatedAt = ColumnType<Date, never, never>;
// Defaults to now(); kept current by the set_updated_at() trigger.
type UpdatedAt = ColumnType<Date, never, never>;

export type App = 'resident' | 'guard' | 'admin';
export type MemberRole = 'owner' | 'tenant' | 'resident';
export type Household = 'owner' | 'tenant';
export type OtpChannel = 'whatsapp' | 'sms';

export type SocietiesTable = {
  id: Generated<string>;
  name: string;
  address: string | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type BlocksTable = {
  id: Generated<string>;
  societyId: string;
  name: string;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type FlatsTable = {
  id: Generated<string>;
  societyId: string;
  blockId: string | null;
  label: string;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type AccountStatus = 'active' | 'disabled';

export type UsersTable = {
  id: Generated<string>;
  name: string;
  phone: string;
  status: Generated<AccountStatus>;
  // Lets them into the guard app; their societies are their guard assignments.
  isGuard: Generated<boolean>;
  // Set when they deleted their account: anonymised, kept for the records that point to them.
  deletedAt: Date | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type MembershipsTable = {
  id: Generated<string>;
  societyId: string;
  flatId: string;
  userId: string | null;
  name: string;
  phone: string;
  role: MemberRole;
  household: Household;
  status: Generated<'active' | 'invited' | 'removed' | 'declined'>;
  invitedByMemberId: string | null;
  // Invites only: when it stops working (24 hours after it was sent, renewed on resend).
  inviteExpiresAt: Date | null;
  // Removed / declined people are archived, never deleted.
  archivedAt: Date | null;
  archivedByMemberId: string | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type GuardAssignmentsTable = {
  id: Generated<string>;
  societyId: string;
  userId: string;
  startedAt: Generated<Date>;
  endedAt: Date | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type AdminAssignmentsTable = {
  id: Generated<string>;
  societyId: string;
  userId: string;
  startedAt: Generated<Date>;
  endedAt: Date | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type DisabledFeaturesTable = {
  societyId: string;
  feature: string;
  createdAt: CreatedAt;
};

export type ComplaintCategory =
  | 'plumbing'
  | 'electrical'
  | 'lift'
  | 'cleaning'
  | 'security'
  | 'parking'
  | 'noise'
  | 'other';
export type ComplaintStatus =
  'sent' | 'acknowledged' | 'in_progress' | 'resolved';

export type ComplaintsTable = {
  id: Generated<string>;
  societyId: string;
  flatId: string;
  raisedByUserId: string;
  category: ComplaintCategory;
  area: 'flat' | 'common';
  title: string;
  details: Generated<string>;
  photoKey: string | null;
  status: Generated<ComplaintStatus>;
  confirmedAt: Date | null;
  acknowledgedByUserId: string | null;
  acknowledgedAt: Date | null;
  clientId: string;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type ComplaintEventsTable = {
  id: Generated<string>;
  complaintId: string;
  authorUserId: string;
  source: 'resident' | 'office';
  text: string | null;
  statusAfter: ComplaintStatus | null;
  proofKey: string | null;
  createdAt: CreatedAt;
};

export type StructureRequestsTable = {
  id: Generated<string>;
  societyId: string;
  requestedByUserId: string;
  kind: 'add_block' | 'add_flats' | 'other';
  block: string | null;
  floors: number | null;
  flatsPerFloor: number | null;
  note: Generated<string>;
  status: Generated<'sent' | 'done' | 'declined'>;
  response: string | null;
  resolvedAt: Date | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type OtpChallengesTable = {
  id: Generated<string>;
  app: App;
  phone: string;
  codeHash: string;
  channel: OtpChannel;
  attempts: Generated<number>;
  expiresAt: Date;
  ip: string | null;
  createdAt: CreatedAt;
};

export type EntryKind = 'guest' | 'delivery' | 'cab' | 'service';
export type NoticePriority = 'normal' | 'important';
export type EntryStatus = 'waiting' | 'approved' | 'denied';

export type GatePassesTable = {
  id: Generated<string>;
  societyId: string;
  flatId: string;
  createdByMemberId: string | null;
  name: string;
  phone: string | null;
  kind: EntryKind;
  startDay: string;
  endDay: string;
  fromMinute: number;
  toMinute: number;
  qrToken: string;
  code: string;
  usedAt: Date | null;
  // Set when the person who made it left the flat: the pass no longer works.
  cancelledAt: Date | null;
  clientId: string | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type GateEntriesTable = {
  id: Generated<string>;
  societyId: string;
  flatId: string;
  // 'visitor': added by a guard or admitted by a pass; 'resident': a member walking in (memberId
  // set; kind and name are null, always approved). Visitor queries filter type = 'visitor'.
  type: Generated<'visitor' | 'resident'>;
  memberId: string | null;
  kind: EntryKind | null;
  name: string | null;
  phone: string | null;
  vehicle: string | null;
  photoKey: string | null;
  status: Generated<EntryStatus>;
  decidedByMemberId: string | null;
  decidedAt: Date | null;
  passId: string | null;
  createdByUserId: string | null;
  clientId: string;
  arrivedAt: Generated<Date>;
  leftAt: Date | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type ResidentPassesTable = {
  id: Generated<string>;
  memberId: string;
  residentId: string;
  secret: string;
  lastCounter: Generated<string>;
  // When a code last worked; the same code may be scanned again for a few seconds.
  lastUsedAt: Date | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type VehiclesTable = {
  id: Generated<string>;
  societyId: string;
  flatId: string;
  ownerMemberId: string;
  addedByMemberId: string | null;
  type: 'car' | 'bike';
  number: string;
  // Set when the owner left the flat; the number is free to register again.
  archivedAt: Date | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type LateFeeType = 'per_day' | 'flat';

export type BillingRulesTable = {
  societyId: string;
  maintenanceOwner: number;
  maintenanceTenant: number;
  maintenanceShop: number | null;
  billDay: number;
  dueDay: number;
  graceDays: number;
  lateFeeType: LateFeeType;
  lateFeeAmount: number;
  lateFeeCap: number | null;
  startPeriod: string;
  updatedByUserId: string;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type BillsTable = {
  id: Generated<string>;
  societyId: string;
  flatId: string;
  // Short reference residents paste in the UPI payment note (set by the database).
  ref: Generated<string>;
  periodStart: string;
  periodEnd: string;
  amount: number;
  dueDate: string;
  lateFeeFrom: string;
  // For a 'flat' late fee this is the one-time fee.
  lateFeePerDay: Generated<number>;
  lateFeeType: Generated<LateFeeType>;
  lateFeeCap: number | null;
  // Fixed once the bill is paid in full.
  lateFeeCharged: number | null;
  paidAt: Date | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type AmenitiesTable = {
  id: Generated<string>;
  societyId: string;
  name: string;
  icon: string;
  pricePerDay: Generated<number>;
  details: Generated<string>;
  bookable: Generated<boolean>;
  openHours: string | null;
  state: Generated<'available' | 'closed' | 'maintenance'>;
  maintenanceUntil: string | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type BookingStatus = 'held' | 'confirmed' | 'cancelled';

export type BookingsTable = {
  id: Generated<string>;
  societyId: string;
  flatId: string;
  amenityId: string;
  memberId: string | null;
  userId: string | null;
  startDay: string;
  endDay: string;
  amount: number;
  platformFee: number;
  gst: number;
  total: number;
  status: Generated<BookingStatus>;
  holdExpiresAt: Date | null;
  refund: number | null;
  refundFee: number | null;
  cancelledByUserId: string | null;
  cancelReason: string | null;
  clientId: string;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type PaymentMethod = 'UPI' | 'Card' | 'Net banking';

export type PaymentMode = 'online' | 'upi_qr' | 'cash';

export type SocietyPaymentSettingsTable = {
  societyId: string;
  mode: Generated<'manual' | 'gateway'>;
  // The text inside the society's UPI QR (optional; see modules/dues/upi.ts).
  qrPayload: string | null;
  upiId: string | null;
  payeeName: string | null;
  note: Generated<string>;
  updatedByUserId: string;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type SocietyCountersTable = {
  societyId: string;
  name: 'receipt';
  last: number;
};

export type PaymentAllocationsTable = {
  paymentId: string;
  billId: string;
  amount: number;
};

export type PaymentEditsTable = {
  id: Generated<string>;
  paymentId: string;
  amount: number;
  paidOn: string;
  note: string;
  editedByUserId: string;
  editedAt: CreatedAt;
};

export type ClaimStatus = 'waiting' | 'approved' | 'rejected';
export type ClaimRejectReason =
  'not_received' | 'amount_differs' | 'unclear' | 'already_used' | 'other';

export type PaymentClaimsTable = {
  id: Generated<string>;
  societyId: string;
  flatId: string;
  // The bill this screenshot pays (null for screenshots sent before payments were per bill).
  billId: string | null;
  submittedByUserId: string;
  amount: number;
  paidOn: string;
  utr: string;
  screenshotKey: string;
  // SHA-256 of the screenshot file (null when storage couldn't be read).
  screenshotHash: string | null;
  status: Generated<ClaimStatus>;
  rejectReason: ClaimRejectReason | null;
  rejectNote: string | null;
  decidedByUserId: string | null;
  decidedAt: Date | null;
  paymentId: string | null;
  clientId: string;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type DueRemindersTable = {
  flatId: string;
  societyId: string;
  remindedAt: Date;
  remindedByUserId: string;
};

export type PaymentsTable = {
  id: Generated<string>;
  societyId: string;
  flatId: string;
  billId: string | null;
  bookingId: string | null;
  userId: string | null;
  amount: number;
  lateFee: Generated<number>;
  status: Generated<'pending' | 'paid' | 'failed' | 'reversed'>;
  gateway: string;
  orderId: string | null;
  gatewayRef: string | null;
  method: PaymentMethod | null;
  clientId: string | null;
  paidAt: Date | null;
  mode: Generated<PaymentMode>;
  paidOn: string | null;
  note: Generated<string>;
  recordedByUserId: string | null;
  receiptNo: number | null;
  utr: string | null;
  // Taken back after it was recorded (status 'reversed').
  reversedAt: Date | null;
  reversedByUserId: string | null;
  reverseReason: string | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type NoticesTable = {
  id: Generated<string>;
  societyId: string;
  title: string;
  body: string;
  priority: Generated<NoticePriority>;
  postedAt: Generated<Date>;
  // After this the notice is never shown.
  expireAt: Date;
  // The blocks it is for; empty = every flat of the society.
  blockIds: Generated<string[]>;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type NoticeImagesTable = {
  id: Generated<string>;
  noticeId: string;
  fileKey: string;
  position: Generated<number>;
};

export type NoticeReadsTable = {
  userId: string;
  noticeId: string;
  readAt: Generated<Date>;
};

export type SosKind = 'medical' | 'fire' | 'intruder' | 'other';

export type SosEventsTable = {
  id: Generated<string>;
  societyId: string;
  flatId: string;
  raisedByMemberId: string | null;
  raisedByUserId: string | null;
  kind: SosKind | null;
  clientId: string;
  raisedAt: Generated<Date>;
  acknowledgedByUserId: string | null;
  acknowledgedAt: Date | null;
  cancelledAt: Date | null;
  resolvedAt: Date | null;
  resolvedByUserId: string | null;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type EmergencyContactsTable = {
  id: Generated<string>;
  userId: string;
  name: string;
  phone: string;
  // Set when the user removes the contact.
  archivedAt: Date | null;
  createdAt: CreatedAt;
};

export type DevicesTable = {
  id: Generated<string>;
  userId: string;
  app: App;
  platform: 'ios' | 'android';
  pushToken: string;
  language: 'en' | 'hi' | 'gu';
  appVersion: string;
  createdAt: CreatedAt;
  updatedAt: UpdatedAt;
};

export type FeedbackTable = {
  id: Generated<string>;
  userId: string | null;
  app: App;
  kind: 'problem' | 'idea' | 'thanks';
  message: string;
  appVersion: string | null;
  platform: string | null;
  osVersion: string | null;
  device: string | null;
  societyId: string | null;
  flatId: string | null;
  createdAt: CreatedAt;
};

export type DB = {
  societies: SocietiesTable;
  blocks: BlocksTable;
  flats: FlatsTable;
  users: UsersTable;
  memberships: MembershipsTable;
  guardAssignments: GuardAssignmentsTable;
  adminAssignments: AdminAssignmentsTable;
  disabledFeatures: DisabledFeaturesTable;
  complaints: ComplaintsTable;
  structureRequests: StructureRequestsTable;
  complaintEvents: ComplaintEventsTable;
  otpChallenges: OtpChallengesTable;
  gatePasses: GatePassesTable;
  gateEntries: GateEntriesTable;
  residentPasses: ResidentPassesTable;
  vehicles: VehiclesTable;
  bills: BillsTable;
  billingRules: BillingRulesTable;
  societyPaymentSettings: SocietyPaymentSettingsTable;
  societyCounters: SocietyCountersTable;
  paymentAllocations: PaymentAllocationsTable;
  paymentEdits: PaymentEditsTable;
  paymentClaims: PaymentClaimsTable;
  dueReminders: DueRemindersTable;
  amenities: AmenitiesTable;
  bookings: BookingsTable;
  payments: PaymentsTable;
  notices: NoticesTable;
  noticeImages: NoticeImagesTable;
  noticeReads: NoticeReadsTable;
  sosEvents: SosEventsTable;
  emergencyContacts: EmergencyContactsTable;
  devices: DevicesTable;
  feedback: FeedbackTable;
};

export type User = Selectable<UsersTable>;
