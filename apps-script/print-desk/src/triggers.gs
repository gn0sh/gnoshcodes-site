/**
 * Trigger entry points. setup() installs them; their bodies land in later tasks.
 * - tick: every 5 minutes (§11 steps 1-6): task B7.
 * - daily: 03:00 America/Chicago (§11, §11.1): task B8.
 * - onOwnerEdit: installable on-edit trigger signing Brian's UI edits (§11.2): task B7. Until then nothing is
 *   signed, so desk text stays held (fail safe).
 */

function tick() {}

function daily() {}

function onOwnerEdit(e) {}
