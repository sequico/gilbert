/* ------------------------------------------------------------------ */
/* JMAP core (RFC 8620)                                                */
/* ------------------------------------------------------------------ */

import type {
  Id,
  Invocation,
  MethodResponses,
  SetError,
  SetResponse,
} from "@gilbert/shared/jmap";
import type { WeekdayKey } from "@gilbert/shared/weekdays";

export type UTCDate = string; // "2024-01-01T10:00:00Z"
type LocalDate = string; // "2024-01-01T10:00:00"

export interface Account {
  name: string;
  isPersonal: boolean;
  isReadOnly: boolean;
  accountCapabilities: Record<string, unknown>;
}

export interface JmapSession {
  capabilities: Record<string, unknown>;
  accounts: Record<Id, Account>;
  primaryAccounts: Record<string, Id>;
  username: string;
  apiUrl: string;
  downloadUrl: string;
  uploadUrl: string;
  eventSourceUrl: string;
  state: string;
  gilbert?: {
    appName: string;
    /** Where this instance's source can be had, for the AGPL's sake. */
    sourceUrl?: string;
    imageProxy: boolean;
    maxUploadBytes: number;
    sessionId: string;
    loginName: string;
    remember: boolean;
    /** Stalwart-admin state resolved at sign-in (ADR 0001): enables the admin surface. */
    isAdmin: boolean;
    /**
     * ADR 0015: whether this session may administer at all — the installation
     * offers administration and this device was marked as the person's own. The
     * server refuses `x:` methods beyond the account's own when it is false, so
     * the menu follows it rather than the other way round.
     */
    administration?: boolean;
    /**
     * ADR 0015: an administrator signed in on a device not marked as their own.
     * The menu says why rather than losing the entry without a word.
     */
    administrationNeedsOwnDevice?: boolean;
    /**
     * ADR 0001: the account must change its password before any data route
     * will serve it. Enforcement is server-side; this only tells the client
     * which screen to show.
     */
    mustChangePassword?: boolean;
    /**
     * ADR 0005: an administrator has taken this account's identity over, and
     * the product offers the person no Identity & signatures section at all.
     */
    identityLocked?: boolean;
    /**
     * ADR 0024: Stalwart's id for the installation's own account, where the
     * global checklist and the registry live. No member's session is a member
     * of it, so a `StateChange` naming that account cannot be recognised from
     * the session's own accounts — this is the fact that turns it into a read.
     * Absent when the installation has no account to name, and the surfaces
     * that follow it then follow none.
     */
    installationAccount?: string;
    /**
    /** Locale configured for the account in Stalwart, if the server exposes it. */
    userLocale?: string | null;
    /** What the upstream server was willing to say about itself. */
    server?: {
      /** "oss" | "community" | "enterprise". Stalwart publishes no version. */
      edition?: string | null;
    };
  };
}

/*
 * The protocol shapes, declared once: the server builds a call for every one it
 * makes upstream and this client builds one for every call it makes through the
 * proxy, so the tuple's three positions and a `/set` answer's fields are shared
 * vocabulary rather than either tier's own. `@gilbert/shared/jmap` owns them.
 */
export type { Id, Invocation, MethodResponses, SetError, SetResponse };

export interface JmapResponse {
  methodResponses: Invocation[];
  sessionState: string;
  createdIds?: Record<string, Id>;
}

export interface MethodError {
  type: string;
  description?: string;
  [k: string]: unknown;
}

export interface GetResponse<T> {
  accountId: Id;
  state: string;
  list: T[];
  notFound: Id[];
}

export interface QueryResponse {
  accountId: Id;
  queryState: string;
  canCalculateChanges: boolean;
  position: number;
  ids: Id[];
  total?: number;
  limit?: number;
}

export interface ChangesResponse {
  accountId: Id;
  oldState: string;
  newState: string;
  hasMoreChanges: boolean;
  created: Id[];
  updated: Id[];
  destroyed: Id[];
}

export interface StateChange {
  "@type": "StateChange";
  changed: Record<Id, Record<string, string>>;
}

/* ------------------------------------------------------------------ */
/* Mail (RFC 8621)                                                     */
/* ------------------------------------------------------------------ */

export type MailboxRole =
  | "inbox"
  | "archive"
  | "drafts"
  | "sent"
  | "trash"
  | "junk"
  | "important"
  | "all"
  | "flagged"
  | "subscribed"
  | null;

interface MailboxRights {
  mayReadItems: boolean;
  mayAddItems: boolean;
  mayRemoveItems: boolean;
  maySetSeen: boolean;
  maySetKeywords: boolean;
  mayCreateChild: boolean;
  mayRename: boolean;
  mayDelete: boolean;
  maySubmit: boolean;
}

export interface Mailbox {
  id: Id;
  name: string;
  parentId: Id | null;
  role: MailboxRole;
  sortOrder: number;
  totalEmails: number;
  unreadEmails: number;
  totalThreads: number;
  unreadThreads: number;
  myRights: MailboxRights;
  isSubscribed: boolean;
  shareWith?: Record<Id, Partial<MailboxRights>> | null;
}

export interface EmailAddress {
  name: string | null;
  email: string;
}

interface EmailHeader {
  name: string;
  value: string;
}

export interface EmailBodyPart {
  partId: string | null;
  blobId: Id | null;
  size: number;
  headers?: EmailHeader[];
  name: string | null;
  type: string;
  charset: string | null;
  disposition: string | null;
  cid: string | null;
  language?: string[] | null;
  location?: string | null;
  subParts?: EmailBodyPart[] | null;
}

interface EmailBodyValue {
  value: string;
  isEncodingProblem: boolean;
  isTruncated: boolean;
}

export interface Email {
  id: Id;
  blobId: Id;
  threadId: Id;
  mailboxIds: Record<Id, boolean>;
  keywords: Record<string, boolean>;
  size: number;
  receivedAt: UTCDate;
  messageId?: string[] | null;
  inReplyTo?: string[] | null;
  references?: string[] | null;
  sender?: EmailAddress[] | null;
  from?: EmailAddress[] | null;
  to?: EmailAddress[] | null;
  cc?: EmailAddress[] | null;
  bcc?: EmailAddress[] | null;
  replyTo?: EmailAddress[] | null;
  subject?: string | null;
  sentAt?: string | null;
  hasAttachment?: boolean;
  preview?: string;
  bodyStructure?: EmailBodyPart;
  bodyValues?: Record<string, EmailBodyValue>;
  textBody?: EmailBodyPart[];
  htmlBody?: EmailBodyPart[];
  attachments?: EmailBodyPart[];
  headers?: EmailHeader[];
  // convenience header fetches
  /*
   * The form on each of these is not a preference: Stalwart 1.0 checks a header
   * property's requested form against the header's own kind and answers
   * `invalidArguments` otherwise (`is_allowed_form`, `email/get.rs`).
   * `List-Unsubscribe` is an RFC 2369 header, and RFC 8621 §4.1.2.3 allows the
   * Text form only for headers outside RFC 5322 and RFC 2369 — so 1.0 refuses
   * `:asText` and answers the list as **URLs**, which is also the shape a reader
   * wants. `Return-Path` and `Received` admit raw alone; `:asText` on any of them
   * fails the whole `Email/get`.
   */
  "header:List-Unsubscribe:asURLs"?: string[] | null;
  "header:List-Unsubscribe-Post:asText"?: string | null;
  "header:List-Id:asText"?: string | null;
  "header:Disposition-Notification-To:asAddresses"?: EmailAddress[] | null;
  "header:X-Priority:asText"?: string | null;
  "header:Importance:asText"?: string | null;
  "header:Auto-Submitted:asText"?: string | null;
  /** Bulk/list mail marks itself here; read receipts for it only confirm the address. */
  "header:Precedence:asText"?: string | null;
  "header:Return-Path:asRaw"?: string | null;
  "header:Authentication-Results:asText"?: string | null;
  "header:Received:asRaw:all"?: string[] | null;
  "header:X-Spam-Status:asText"?: string | null;
  "header:X-Spam-Result:asText"?: string | null;
  /** What the spam filter's own model said, when AI classification is on (lib/spamScore). */
  "header:X-Spam-LLM:asText"?: string | null;
}

/**
 * The message headers a full read asks for, once.
 *
 * The interface above declares every header the app reads; this is the subset a
 * full `Email/get` must request, because the rest arrive on a message that
 * carries them anyway. `mail.ts`'s `FULL_PROPS` spreads it rather than spelling
 * the names a second time, and `satisfies` refuses a name the type does not
 * have.
 */
export const EMAIL_FULL_HEADER_PROPS = [
  "header:List-Unsubscribe:asURLs",
  "header:List-Unsubscribe-Post:asText",
  "header:List-Id:asText",
  "header:Disposition-Notification-To:asAddresses",
  "header:X-Priority:asText",
  "header:Importance:asText",
  "header:Auto-Submitted:asText",
  "header:Precedence:asText",
  "header:Authentication-Results:asText",
] as const satisfies ReadonlyArray<keyof Email>;

export interface Thread {
  id: Id;
  emailIds: Id[];
}

/*
 * The identity object, declared once. It is not this file's to declare: the
 * administration writes it through the routes beside the server's own copy,
 * this session reads it back through `Identity/get`, and one object that two
 * tiers write has one shape. `@gilbert/shared/identityViews` owns it and this
 * re-exports it, because a field added on one side and forgotten on the other
 * compiles on both and arrives as `undefined` on one.
 */
export type { Identity } from "@gilbert/shared/identityViews";

export interface EmailSubmission {
  id: Id;
  identityId: Id;
  emailId: Id;
  threadId: Id;
  envelope: {
    mailFrom: { email: string; parameters?: Record<string, unknown> | null };
    rcptTo: { email: string }[];
  } | null;
  sendAt: UTCDate;
  undoStatus: "pending" | "final" | "canceled";
  /**
   * Per recipient. `smtpReply` is the SMTP reply string (`250 2.1.5 Queued`,
   * or a synthetic reply for a non-SMTP outcome) since Stalwart 1.3.
   */
  deliveryStatus: Record<
    string,
    { smtpReply: string; delivered: string; displayed: string }
  > | null;
}

export interface VacationResponse {
  id: "singleton";
  isEnabled: boolean;
  fromDate: UTCDate | null;
  toDate: UTCDate | null;
  subject: string | null;
  textBody: string | null;
  htmlBody: string | null;
}

export interface SearchSnippet {
  emailId: Id;
  subject: string | null;
  preview: string | null;
}

interface EmailFilterCondition {
  inMailbox?: Id;
  inMailboxOtherThan?: Id[];
  before?: UTCDate;
  after?: UTCDate;
  minSize?: number;
  maxSize?: number;
  allInThreadHaveKeyword?: string;
  someInThreadHaveKeyword?: string;
  noneInThreadHaveKeyword?: string;
  hasKeyword?: string;
  notKeyword?: string;
  hasAttachment?: boolean;
  text?: string;
  from?: string;
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  body?: string;
  header?: string[];
}

interface FilterOperator<T> {
  operator: "AND" | "OR" | "NOT";
  conditions: Array<T | FilterOperator<T>>;
}

export type EmailFilter = EmailFilterCondition | FilterOperator<EmailFilterCondition>;

export interface Comparator {
  property: string;
  isAscending?: boolean;
  collation?: string;
  keyword?: string;
}

/* ------------------------------------------------------------------ */
/* Quota (RFC 9425)                                                    */
/* ------------------------------------------------------------------ */

export interface Quota {
  id: Id;
  resourceType: "count" | "octets";
  used: number;
  hardLimit: number;
  scope: "account" | "domain" | "global";
  name: string;
  types: string[];
  warnLimit?: number | null;
  softLimit?: number | null;
  description?: string | null;
}

/* ------------------------------------------------------------------ */
/* Sieve (RFC 9661)                                                    */
/* ------------------------------------------------------------------ */

export interface SieveScript {
  id: Id;
  name: string;
  blobId: Id;
  isActive: boolean;
}

/* ------------------------------------------------------------------ */
/* Principals (RFC 9670)                                               */
/* ------------------------------------------------------------------ */

export interface Principal {
  id: Id;
  type: "individual" | "group" | "resource" | "location" | "other";
  name: string;
  description: string | null;
  email: string | null;
  timeZone: string | null;
  capabilities?: Record<string, unknown>;
  accounts?: Record<Id, Account> | null;
}

export interface BusyPeriod {
  utcStart: UTCDate;
  utcEnd: UTCDate;
  busyStatus: "confirmed" | "tentative" | "unavailable";
  event: JSCalendarEvent | null;
}

/* ------------------------------------------------------------------ */
/* Contacts (RFC 9610 / JSContact RFC 9553)                            */
/* ------------------------------------------------------------------ */

interface AddressBookRights {
  mayRead: boolean;
  mayWrite: boolean;
  mayShare: boolean;
  mayDelete: boolean;
}

export interface AddressBook {
  id: Id;
  name: string;
  description: string | null;
  sortOrder: number;
  isDefault: boolean;
  isSubscribed: boolean;
  shareWith: Record<Id, AddressBookRights> | null;
  myRights: AddressBookRights;
}

interface JSContactNameComponent {
  "@type"?: "NameComponent";
  kind:
    | "title"
    | "given"
    | "given2"
    | "surname"
    | "surname2"
    | "credential"
    | "generation"
    | "separator";
  value: string;
}

export interface JSContactName {
  "@type"?: "Name";
  components?: JSContactNameComponent[];
  isOrdered?: boolean;
  full?: string;
  defaultSeparator?: string;
  sortAs?: Record<string, string>;
}

export interface JSContactEmail {
  "@type"?: "EmailAddress";
  address: string;
  contexts?: Record<string, boolean>;
  pref?: number;
  label?: string;
}

export interface JSContactPhone {
  "@type"?: "Phone";
  number: string;
  features?: Record<string, boolean>;
  contexts?: Record<string, boolean>;
  pref?: number;
  label?: string;
}

export interface JSContactAddressComponent {
  "@type"?: "AddressComponent";
  kind: string;
  value: string;
}

export interface JSContactAddress {
  "@type"?: "Address";
  components?: JSContactAddressComponent[];
  isOrdered?: boolean;
  countryCode?: string;
  coordinates?: string;
  timeZone?: string;
  contexts?: Record<string, boolean>;
  full?: string;
  defaultSeparator?: string;
  pref?: number;
}

interface JSContactOrganization {
  "@type"?: "Organization";
  name?: string;
  units?: { "@type"?: "OrgUnit"; name: string }[];
  sortAs?: string;
  contexts?: Record<string, boolean>;
}

interface JSContactTitle {
  "@type"?: "Title";
  name: string;
  kind?: "title" | "role";
  organizationId?: string;
}

interface JSContactAnniversary {
  "@type"?: "Anniversary";
  kind: "birth" | "death" | "wedding" | string;
  date: {
    "@type"?: "PartialDate" | "Timestamp";
    year?: number;
    month?: number;
    day?: number;
    utc?: string;
  };
  place?: JSContactAddress;
}

interface JSContactNote {
  "@type"?: "Note";
  note: string;
  created?: string;
  author?: { name?: string; uri?: string };
}

interface JSContactOnlineService {
  "@type"?: "OnlineService";
  service?: string;
  uri?: string;
  user?: string;
  contexts?: Record<string, boolean>;
  pref?: number;
  label?: string;
}

export interface JSContactMedia {
  "@type"?: "Media";
  kind: "photo" | "sound" | "logo";
  uri?: string;
  blobId?: Id;
  mediaType?: string;
  contexts?: Record<string, boolean>;
  pref?: number;
  label?: string;
}

interface JSContactRelation {
  "@type"?: "Relation";
  relation?: Record<string, boolean>;
}

export interface ContactCard {
  id: Id;
  addressBookIds: Record<Id, boolean>;
  "@type"?: "Card";
  version?: "1.0";
  uid: string;
  kind?: "individual" | "group" | "org" | "location" | "device" | "application";
  created?: UTCDate;
  updated?: UTCDate;
  language?: string;
  prodId?: string;
  members?: Record<string, boolean>;
  name?: JSContactName;
  nicknames?: Record<
    string,
    {
      "@type"?: "Nickname";
      name: string;
      contexts?: Record<string, boolean>;
      pref?: number;
    }
  >;
  organizations?: Record<string, JSContactOrganization>;
  titles?: Record<string, JSContactTitle>;
  emails?: Record<string, JSContactEmail>;
  phones?: Record<string, JSContactPhone>;
  addresses?: Record<string, JSContactAddress>;
  onlineServices?: Record<string, JSContactOnlineService>;
  anniversaries?: Record<string, JSContactAnniversary>;
  notes?: Record<string, JSContactNote>;
  keywords?: Record<string, boolean>;
  media?: Record<string, JSContactMedia>;
  relatedTo?: Record<string, JSContactRelation>;
  links?: Record<
    string,
    { "@type"?: "Link"; uri: string; kind?: string; label?: string }
  >;
  preferredLanguages?: Record<
    string,
    {
      "@type"?: "LanguagePref";
      language: string;
      pref?: number;
      contexts?: Record<string, boolean>;
    }
  >;
  speakToAs?: {
    "@type"?: "SpeakToAs";
    grammaticalGender?: string;
    pronouns?: Record<string, { pronouns: string }>;
  };
  calendars?: Record<string, { "@type"?: "Calendar"; kind?: string; uri: string }>;
  schedulingAddresses?: Record<string, { "@type"?: "SchedulingAddress"; uri: string }>;
  personalInfo?: Record<
    string,
    { "@type"?: "PersonalInfo"; kind: string; value: string; level?: string }
  >;
}

/* ------------------------------------------------------------------ */
/* Calendars (draft-ietf-jmap-calendars / JSCalendar RFC 8984)         */
/* ------------------------------------------------------------------ */

interface CalendarRights {
  mayReadFreeBusy: boolean;
  mayReadItems: boolean;
  mayWriteAll: boolean;
  mayWriteOwn: boolean;
  mayUpdatePrivate: boolean;
  mayRSVP: boolean;
  mayShare: boolean;
  mayDelete: boolean;
}

export interface Calendar {
  id: Id;
  name: string;
  description: string | null;
  color: string | null;
  sortOrder: number;
  isSubscribed: boolean;
  isVisible: boolean;
  isDefault: boolean;
  includeInAvailability: "all" | "attending" | "none";
  defaultAlertsWithTime: Record<string, JSCalendarAlert> | null;
  defaultAlertsWithoutTime: Record<string, JSCalendarAlert> | null;
  timeZone: string | null;
  shareWith: Record<Id, CalendarRights> | null;
  myRights: CalendarRights;
}

export interface JSCalendarAlert {
  "@type"?: "Alert";
  trigger:
    | { "@type"?: "OffsetTrigger"; offset: string; relativeTo?: "start" | "end" }
    | { "@type"?: "AbsoluteTrigger"; when: UTCDate };
  acknowledged?: UTCDate;
  action?: "display" | "email";
  relatedTo?: Record<string, JSContactRelation>;
}

export interface JSCalendarNDay {
  "@type"?: "NDay";
  day: WeekdayKey;
  nthOfPeriod?: number;
}

export interface JSCalendarRecurrenceRule {
  "@type"?: "RecurrenceRule";
  frequency:
    | "yearly"
    | "monthly"
    | "weekly"
    | "daily"
    | "hourly"
    | "minutely"
    | "secondly";
  interval?: number;
  rscale?: string;
  skip?: string;
  firstDayOfWeek?: string;
  byDay?: JSCalendarNDay[];
  byMonthDay?: number[];
  byMonth?: string[];
  byYearDay?: number[];
  byWeekNo?: number[];
  byHour?: number[];
  byMinute?: number[];
  bySecond?: number[];
  bySetPosition?: number[];
  count?: number;
  until?: LocalDate;
}

export interface JSCalendarParticipant {
  "@type"?: "Participant";
  name?: string;
  email?: string;
  description?: string;
  sendTo?: Record<string, string>;
  /** Where Stalwart 0.16 keeps the address, in place of `sendTo` / `email`. */
  calendarAddress?: string;
  kind?: "individual" | "group" | "location" | "resource";
  roles: Record<string, boolean>;
  locationId?: string;
  language?: string;
  participationStatus?:
    | "needs-action"
    | "accepted"
    | "declined"
    | "tentative"
    | "delegated";
  participationComment?: string;
  expectReply?: boolean;
  scheduleAgent?: "server" | "client" | "none";
  scheduleForceSend?: boolean;
  scheduleSequence?: number;
  scheduleStatus?: string[];
  scheduleUpdated?: UTCDate;
  sentBy?: string;
  invitedBy?: string;
  delegatedTo?: Record<string, boolean>;
  delegatedFrom?: Record<string, boolean>;
  memberOf?: Record<string, boolean>;
  links?: Record<string, unknown>;
  progress?: string;
  percentComplete?: number;
}

interface JSCalendarLocation {
  "@type"?: "Location";
  name?: string;
  description?: string;
  locationTypes?: Record<string, boolean>;
  relativeTo?: "start" | "end";
  timeZone?: string;
  coordinates?: string;
  links?: Record<string, unknown>;
}

interface JSCalendarVirtualLocation {
  "@type"?: "VirtualLocation";
  name?: string;
  description?: string;
  uri: string;
  features?: Record<string, boolean>;
}

export interface JSCalendarEvent {
  "@type"?: "Event";
  uid: string;
  relatedTo?: Record<string, JSContactRelation>;
  prodId?: string;
  created?: UTCDate;
  updated?: UTCDate;
  sequence?: number;
  method?: string;
  title?: string;
  description?: string;
  descriptionContentType?: string;
  showWithoutTime?: boolean;
  locations?: Record<string, JSCalendarLocation>;
  virtualLocations?: Record<string, JSCalendarVirtualLocation>;
  links?: Record<
    string,
    {
      "@type"?: "Link";
      href: string;
      contentType?: string;
      size?: number;
      rel?: string;
      display?: string;
      title?: string;
    }
  >;
  locale?: string;
  keywords?: Record<string, boolean>;
  categories?: Record<string, boolean>;
  color?: string;
  recurrenceId?: LocalDate;
  recurrenceIdTimeZone?: string;
  recurrenceRules?: JSCalendarRecurrenceRule[];
  /** Stalwart 0.16 stores a single rule under this name instead of the array above. */
  recurrenceRule?: JSCalendarRecurrenceRule;
  excludedRecurrenceRules?: JSCalendarRecurrenceRule[];
  recurrenceOverrides?: Record<LocalDate, Record<string, unknown> | null>;
  excluded?: boolean;
  priority?: number;
  freeBusyStatus?: "free" | "busy";
  privacy?: "public" | "private" | "secret";
  replyTo?: Record<string, string>;
  /** Where Stalwart 0.16 keeps the organizer, in place of `replyTo`. */
  organizerCalendarAddress?: string;
  sentBy?: string;
  participants?: Record<string, JSCalendarParticipant>;
  requestStatus?: string;
  useDefaultAlerts?: boolean;
  alerts?: Record<string, JSCalendarAlert>;
  localizations?: Record<string, Record<string, unknown>>;
  timeZone?: string | null;
  start: LocalDate;
  duration?: string;
  status?: "confirmed" | "cancelled" | "tentative";
}

export interface CalendarEvent extends JSCalendarEvent {
  id: Id;
  baseEventId?: Id | null;
  calendarIds: Record<Id, boolean>;
  isDraft?: boolean;
  isOrigin?: boolean;
  utcStart?: UTCDate;
  utcEnd?: UTCDate;
  mayInviteSelf?: boolean;
  mayInviteOthers?: boolean;
  hideAttendees?: boolean;
}

export interface ParticipantIdentity {
  id: Id;
  name: string;
  calendarAddress: string;
  sendTo: Record<string, string>;
  isDefault: boolean;
}

export interface CalendarEventNotification {
  id: Id;
  created: UTCDate;
  changedBy: {
    name: string;
    email: string | null;
    principalId: Id | null;
    calendarAddress?: string | null;
  };
  comment: string | null;
  type: "created" | "updated" | "destroyed";
  calendarEventId: Id;
  isDraft?: boolean;
  event: JSCalendarEvent;
  eventPatch?: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Files (draft-ietf-jmap-filenode)                                    */
/* ------------------------------------------------------------------ */

export interface FilesRights {
  mayRead: boolean;
  mayAddChildren: boolean;
  mayRename: boolean;
  mayDelete: boolean;
  mayModifyContent: boolean;
  mayShare: boolean;
}

export interface FileNode {
  id: Id;
  parentId: Id | null;
  nodeType: "file" | "directory" | "symlink";
  blobId: Id | null;
  target?: string[] | null;
  size: number | null;
  name: string;
  type: string | null;
  created: UTCDate;
  modified: UTCDate | null;
  accessed?: UTCDate | null;
  changed?: UTCDate;
  executable?: boolean;
  isSubscribed?: boolean;
  /**
   * The caller's rights on this node. Answered on directories only: Stalwart
   * 1.0 skips the property on a file, whose rights are its container's (the
   * ACLs are inherited from the ancestors) — read them through `nodeRights`.
   */
  myRights?: FilesRights;
  shareWith?: Record<Id, FilesRights> | null;
  role?: string | null;
}

/* ------------------------------------------------------------------ */
/* Blob (RFC 9404)                                                     */
/* ------------------------------------------------------------------ */

export interface UploadResponse {
  accountId: Id;
  blobId: Id;
  type: string;
  size: number;
}
