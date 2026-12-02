import type { MailState } from "./types";

/**
 * The mail store with no account in it.
 *
 * One definition for the two places that need it: the store's own first state,
 * and the account switch that clears the account it leaves behind. A field
 * added to `MailState` and forgotten in one of them is a value from the old
 * account read against the new one.
 */
export const EMPTY_MAIL_STATE = {
  mailboxes: {},
  mailboxState: null,
  mailboxesLoaded: false,
  emails: {},
  fullIds: {},
  emailState: null,
  threads: {},
  identities: [],
  identitiesByAccount: {},
  assignmentByAccount: {},
  quotas: [],
  quotaAccountId: null,
  vacation: null,
  vacationError: null,
  list: null,
  selected: {},
  labelCounts: {},
  selectedAll: false,
  anchorId: null,
  loadingThreads: {},
  lastSeenInboxEmailIds: null,
  lastThreadEmailIds: [],
  openThreadId: null,
} satisfies Partial<MailState>;
