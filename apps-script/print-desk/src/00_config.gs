/**
 * Print Desk: constants (architecture §5, §6, §8). Loaded first; every other file may use these.
 * Conventions: helpers end with "_" so they stay out of the editor's Run menu; only the entry points
 * (doGet, doPost, onOpen, setup, unlockGate, rotateLinkSecret, sendNow, tick, daily) are public.
 * Apps Script V8 has no Buffer, URL, TextEncoder, fetch or setTimeout: use Utilities and UrlFetchApp.
 */

const SERVICE_NAME = 'print-desk';
const API_VERSION = 1;

/** Set to the real desk folder when the frontend picks it (task F1). The fragment `#<n>.<key>` is appended. */
const TICKET_PAGE_URL = 'https://gnoshcodes.com/desk-SLUG/ticket.html';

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
};

/** Script Property defaults for the optional daily caps (§5.1). */
const LIMIT_DEFAULTS = {
  LIMIT_TICKETS_PER_DAY: 15,
  LIMIT_UPLOAD_MB_PER_DAY: 300,
  LIMIT_REPLIES_PER_DAY: 100,
};

const FIRST_TICKET = 1009;

/** Script Property names (§5.1). PRINT_DESK_PIN is set by Brian only; code never writes it. */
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
  DAY_COUNTERS: 'DAY_COUNTERS',
  DESK_OPEN: 'DESK_OPEN',
  OWNER_DIGEST: 'OWNER_DIGEST',
};

const KINDS = ['new print', 'reprint', 'fix', 'other'];
const STATUSES = ['new', 'reviewing', 'queued', 'printing', 'ready', 'done', 'waiting', 'cancelled'];
const PALETTE = [
  'black', 'white', 'gray', 'silver', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'brown',
  'gold', 'clear',
];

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
  RATE_LIMITED: 'The desk is busy today. Please try again tomorrow.',
  TICKET_NOT_FOUND: "We couldn't find that ticket. Check the link.",
  TICKET_CLOSED: 'This ticket is closed for replies.',
  BUSY: 'The desk is busy. Please try again in a moment.',
  INTERNAL: 'Something went wrong.',
};
