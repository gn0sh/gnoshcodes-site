/**
 * Print Desk: constants (architecture §5, §6, §8). Loaded first; every other file may use these.
 * Conventions: helpers end with "_" so they stay out of the editor's Run menu; only the entry points
 * (doGet, doPost, onOpen, setup, setupDesk, changeDeskPin, saveDeskPin, unlockGate, rotateLinkSecret, sendNow,
 * tick, daily, onOwnerEdit) are public.
 * Apps Script V8 has no Buffer, URL, TextEncoder, fetch or setTimeout: use Utilities and UrlFetchApp.
 */

const SERVICE_NAME = 'print-desk';
const API_VERSION = 1;

/** The desk's ticket page (folder picked in task F1). The fragment `#<n>.<key>` is appended (§10). */
const TICKET_PAGE_URL = 'https://gnoshcodes.com/desk-i216781j4t/ticket.html';

/** A request body longer than this is BAD_REQUEST (§6). */
const MAX_BODY_CHARS = 6000000;

const ACTIONS = ['health', 'gate.unlock', 'upload.start', 'upload.chunk', 'submit', 'ticket.get', 'ticket.reply'];

const LIMITS = {
  chunkSize: 4194304, // 16 x 256 KiB (§8.2)
  modelMaxBytes: 26214400, // 25 MiB
  photoMaxBytes: 2621440, // 2.5 MiB
  maxPhotos: 3,
  maxModels: 1,
  noteMax: 2000,
  sessionSeconds: 7200,
  minFillSeconds: 15,
  lockWaitMs: 10000,
  sessionUploadStarts: 8,
  sessionDeclaredBytes: 40 * 1024 * 1024,
  gateFailWindowMs: 15 * 60 * 1000,
  gateFailsToLock: 5,
  gateLockMs: 60 * 60 * 1000,
  lockMailEveryMs: 24 * 60 * 60 * 1000, // at most one lockout email per 24 h (§7)
  deskBodyMax: 2000, // signed desk text shown or emailed (§11.2)
  readyNoteMax: 500,
  filamentCostMax: 80,
  linkClosedDays: 60, // a ticket closed this long is TICKET_NOT_FOUND (§10, §11.1)
  mailReserve: 5, // requester mail only while the remaining quota is above this (§9)
  mailMaxAttempts: 5,
  jobBudgetMs: 4 * 60 * 1000, // tick and daily stop starting new work after 4 minutes (§11; 6 min hard cap, F2)
  jobClaimStaleMs: 7 * 60 * 1000, // a tick claim older than this belongs to a run that died (past the 6 min cap)
  digestEveryMs: 60 * 60 * 1000, // owner digest at most once an hour (§9)
  digestItemsMax: 25, // per digest section; the rest wait for the next digest
  digestExcerptChars: 300,
  purgeAfterDays: 60, // closed tickets' Drive folders are trashed 60 days after close (§11.1)
  logKeepRows: 5000,
  outboxKeepDays: 90,
  storagePauseBytes: 2 * 1024 * 1024 * 1024, // pause uploads below 2 GB free (§11, finding 4)
  storageResumeBytes: 2.5 * 1024 * 1024 * 1024, // and clear the pause at 2.5 GB free
  uploadRowKeepDays: 7, // unattached purged upload rows are deleted after 7 days (I-START, §8.1.1)
  retentionWarnDays: 300, // B10 (1-year blanking) must be live before a ticket is 365 days closed (§11.1)
  attachRetryBackoffS: 60 * 60, // a ticket whose file move failed waits an hour before the next try,
  attachRetryBackoffMaxS: 5 * 60 * 60, // and 5 hours after repeated failures (e.g. PARENT_MISMATCH), so it logs ≤ 5/day
  attachFailMemoryS: 6 * 60 * 60, // how long the failure count is kept (the cache maximum; outlives the 5 h wait)
  attachStuckAfterMs: 60 * 60 * 1000, // claimed uploads still in staging this long are listed in the digest
};

/** Sender name on every email (§9). */
const MAIL_FROM_NAME = 'gnoshcodes print desk';

/** Script Property defaults for the optional daily caps (§5.1). */
const LIMIT_DEFAULTS = {
  LIMIT_TICKETS_PER_DAY: 15,
  LIMIT_UPLOAD_MB_PER_DAY: 100,
  LIMIT_REPLIES_PER_DAY: 100,
  LIMIT_REPLIES_PER_TICKET_PER_DAY: 10,
  LIMIT_OWNER_MAILS_PER_DAY: 15,
  LIMIT_UPLOAD_STARTS_PER_DAY: 80, // 15 tickets x 4 files + 20 restarts (§5.1)
  LIMIT_PROOF_SETS_PER_DAY: 12, // sets of three AI drawings, for the whole desk (§18.2)
  LIMIT_PROOF_SETS_PER_MONTH: 120,
};

/** LIMIT_UPLOAD_STARTS_PER_DAY above this is read as this (§5.1, §8.1.1 I-START: keeps starts inside F3/F4). */
const UPLOAD_STARTS_PER_DAY_MAX = 200;

/**
 * upload.start is let through only while fewer than this many UPLOAD_URI_* properties exist (§8.1.1 I-START):
 * with at most 30 starts in flight, live keys stay <= 130 and the property store keeps room for the counters.
 */
const URI_LIVE_MAX = 100;

const FIRST_TICKET = 1101;

/**
 * Script Property names (§5.1). PRINT_DESK_PIN is set by Brian only: the only code that writes it is saveDeskPin
 * (pin.gs, the Sheet's PIN dialog), which refuses anyone but OWNER_EMAIL.
 */
const PROP = {
  PIN: 'PRINT_DESK_PIN',
  HMAC_SECRET: 'HMAC_SECRET',
  LINK_SECRET: 'LINK_SECRET',
  NEXT_TICKET: 'NEXT_TICKET',
  OWNER_EMAIL: 'OWNER_EMAIL',
  ROOT_FOLDER_ID: 'ROOT_FOLDER_ID',
  STAGING_FOLDER_ID: 'STAGING_FOLDER_ID',
  GATE_FAILS: 'GATE_FAILS',
  GATE_LOCKED_UNTIL: 'GATE_LOCKED_UNTIL',
  GATE_LOCK_MAILED_AT: 'GATE_LOCK_MAILED_AT',
  LAST_DIGEST_AT: 'LAST_DIGEST_AT',
  UPLOADS_PAUSED: 'UPLOADS_PAUSED',
  UPLOAD_URI_PREFIX: 'UPLOAD_URI_',
  DAY_COUNTERS: 'DAY_COUNTERS',
  DESK_OPEN: 'DESK_OPEN',
  OWNER_DIGEST: 'OWNER_DIGEST',
  TICK_RUNNING_AT: 'TICK_RUNNING_AT',
  DIGEST_SEEN: 'DIGEST_SEEN',
  AI_KEY: 'AI_KEY', // written only by saveAiKey (proofs_key.gs); never logged or returned
  PROOFS_OPEN: 'PROOFS_OPEN', // who may use AI ideas: blank or test, everyone, off (proofsMode_)
  PROOF_MONTH: 'PROOF_MONTH',
};

/**
 * Common PINs and passwords refused as PRINT_DESK_PIN (§7, S1 finding 7), lowercase. Repeated characters,
 * straight runs (123456, abcdef, 987654) and repeated 1-3 character blocks (121212, 123123) are caught by
 * rule in gate.gs and need no entry here.
 */
const WEAK_PINS = [
  'password', 'password1', 'password12', 'password123', 'passw0rd', 'p@ssw0rd', 'p@ssword', 'pa55word',
  'qwerty', 'qwerty1', 'qwerty12', 'qwerty123', 'qwertyui', 'qwertyuiop', 'asdfgh', 'asdfghjk', 'asdfghjkl',
  'zxcvbn', 'zxcvbnm', '1qaz2wsx', 'qazwsx', 'q1w2e3r4', '1q2w3e4r', '1q2w3e4r5t', 'q1w2e3r4t5', 'a1b2c3',
  'abc123', 'abcd1234', '123abc', 'letmein', 'letmein1', 'welcome', 'welcome1', 'iloveyou', 'monkey',
  'dragon', 'master', 'sunshine', 'princess', 'football', 'baseball', 'superman', 'batman', 'trustno1',
  'shadow', 'michael', 'jennifer', 'hunter', 'hunter2', 'freedom', 'whatever', 'starwars', 'pokemon',
  'secret', 'changeme', 'default', 'admin', 'admin123', 'administrator', 'login', 'access', 'mustang',
  'charlie', 'cheese', 'computer', 'internet', 'killer', 'soccer', 'hockey', 'ginger', 'summer', 'winter',
  'printer', 'printdesk', 'print desk', 'gnoshcodes', '3dprint', '3dprinter', 'filament',
  '112233', '11223344', '123321', '654456', '159753', '147258', '147258369', '741852', '741852963',
  '963852', '258456', '159357', '753951', '102030', '100200', '101010', '202020', '696969', '131313',
  '420420', '123654', '123789', '789456', '456789123', '1234qwer', '000001', '123qwe', 'qwe123',
  '19691969', '12341234', '11111111', '88888888', '12344321', '1234567a', 'a1234567', 'aa123456',
];

const KINDS = ['new print', 'reprint', 'fix', 'other'];
const STATUSES = ['new', 'reviewing', 'queued', 'printing', 'ready', 'done', 'waiting', 'cancelled'];
const PALETTE = [
  'black', 'white', 'gray', 'silver', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'brown',
  'gold', 'clear',
];

/**
 * Sheet tabs and their headers, in the order setup() writes them (§5.2). Code finds columns by header
 * name on every run, so columns may move but must never be renamed.
 */
const SHEET_SCHEMA = {
  tickets: [
    'ticket', 'status', 'kind', 'title', 'requester_name', 'requester_email', 'model_link', 'colors', 'color_note',
    'quantity', 'size', 'need_by', 'notes', 'files', 'folder_url', 'filament_cost', 'ready_note', 'send_new_link',
    'created_at', 'last_activity_at', 'sys_status_notified', 'sys_status_changed_at', 'sys_status_emails',
    'sys_closed_at', 'sys_files_purged_at', 'sys_link_nonce', 'sys_session_id', 'sys_owner_notified_at',
    'sys_folder_id', 'sys_email_sig', 'sys_owner_sig',
  ],
  messages: ['ticket', 'author', 'body', 'created_at', 'sys_msg_id', 'sys_emailed_at', 'sys_approved_sig'],
  uploads: [
    'upload_id', 'session_id', 'ticket', 'role', 'file_name', 'mime', 'size_declared', 'bytes_received', 'status',
    'drive_file_id', 'created_at',
  ],
  outbox: ['id', 'created_at', 'kind', 'ticket', 'ref', 'to', 'status', 'attempts', 'sent_at', 'last_error'],
  log: ['at', 'level', 'action', 'ticket', 'code', 'detail'],
};

/**
 * Every column the app writes or reads as text gets format '@' (plain text, §5.2). Sheets otherwise parses
 * typed-looking strings: "3/4" or "2026-12-20" become dates, "0042" becomes 42, "$1.40" becomes currency,
 * and a hex id could become a number. Numbers, dates and the checkbox keep their own formats.
 */
const TEXT_COLUMNS = {
  tickets: [
    'status', 'kind', 'title', 'requester_name', 'requester_email', 'model_link', 'colors', 'color_note', 'size',
    'need_by', 'notes', 'files', 'folder_url', 'filament_cost', 'ready_note', 'sys_status_notified',
    'sys_status_emails', 'sys_link_nonce', 'sys_session_id', 'sys_folder_id', 'sys_email_sig', 'sys_owner_sig',
  ],
  messages: ['author', 'body', 'sys_msg_id', 'sys_approved_sig'],
  uploads: ['upload_id', 'session_id', 'role', 'file_name', 'mime', 'status', 'drive_file_id'],
  outbox: ['id', 'kind', 'ref', 'to', 'status', 'last_error'],
  log: ['level', 'action', 'code', 'detail'],
};

/**
 * Time columns (§5.2 "Times are text"): written as ISO 8601 UTC text (cellTime_), never as Dates, into '@' cells,
 * and read with cellDate_, which also still reads Date cells written before 2026-12-04. Brian never types in them.
 */
const TIME_COLUMNS = {
  tickets: ['created_at', 'last_activity_at', 'sys_status_changed_at', 'sys_closed_at', 'sys_files_purged_at', 'sys_owner_notified_at'],
  messages: ['created_at', 'sys_emailed_at'],
  uploads: ['created_at'],
  outbox: ['created_at', 'sent_at'],
  log: ['at'],
};

/** The only fields the log writer accepts; anything else (pin, session, key, data, uri, email, body...) is dropped. */
const LOG_FIELDS = ['level', 'action', 'ticket', 'code', 'detail'];
const LOG_LEVELS = ['info', 'warn', 'error'];
const LOG_DETAIL_MAX = 500;

const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_ABOUT_URL = 'https://www.googleapis.com/drive/v3/about';
const DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';
const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE_ROOT_NAME = 'Print Desk files';
const DRIVE_STAGING_NAME = '_staging';

/** Plain-English messages, safe to show; clients branch on the code only (§6.2). */
const ERROR_MESSAGES = {
  BAD_REQUEST: "Something about that request wasn't right. Please reload the page and try again.",
  BOT_CHECK: 'Please check your request and try again in a moment.',
  PIN_WRONG: "That PIN didn't work.",
  GATE_LOCKED: 'The desk is locked for a while after too many wrong PINs. Please try again after the time shown.',
  GATE_CLOSED: 'The desk is closed right now.',
  SESSION_INVALID: 'Please enter the PIN again.',
  SESSION_EXPIRED: 'Your session ran out. Please enter the PIN again.',
  SESSION_USED: 'This session already sent a request. Please enter the PIN again to send another.',
  VALIDATION: 'Please check the marked fields.',
  FILE_TYPE: "That file type isn't accepted.",
  FILE_TOO_BIG: 'That file is too big.',
  UPLOAD_NOT_FOUND: 'That upload was lost. Please add the file again.',
  UPLOAD_FAILED: 'That upload failed. Please add the file again.',
  UPLOAD_OFFSET: 'Resuming the upload.',
  UPLOAD_INCOMPLETE: "Some files didn't finish uploading. Please add them again.",
  RATE_LIMITED: "You've reached today's limit. Please try again tomorrow.",
  TICKET_NOT_FOUND: "We couldn't find that ticket. Check the link.",
  TICKET_CLOSED: 'This ticket is closed for replies.',
  BUSY: 'The desk is busy. Please try again in a moment.',
  INTERNAL: 'Something went wrong.',
};
