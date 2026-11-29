// Small decisions of the app shell (app.js), kept free of the DOM so the unit tests can check them.

import * as realApi from './api.js';
import { passphraseKeys } from './crypto.js';

/**
 * Delete the account: the server wants proof of the passphrase, the same `auth` value as at login
 * (derived here from username + passphrase; the passphrase itself never leaves the device).
 * Throws the server's answer: 400 wrong_auth for a wrong passphrase (isWrongAuth), 429 when too many
 * wrong tries were made.
 * @param {{ api?: { deleteAccount: (auth: string) => Promise<any> }, keys?: (u: string, p: string) => Promise<{ auth: string }> }} deps
 * @param {string} username @param {string} passphrase
 */
export async function deleteAccountWith(deps, username, passphrase) {
  const api = deps.api || realApi;
  const keys = deps.keys || passphraseKeys;
  const k = await keys(username, passphrase);
  return api.deleteAccount(k.auth);
}

/** The server says the passphrase does not match. @param {any} e */
export const isWrongAuth = (e) => !!e && e.status === 400 && e.body?.error === 'wrong_auth';

/**
 * A new app version is ready: may the page reload now? Not while something is typed or confirmed,
 * and not while a punch is under way: a punch link waiting or running, a sync running, the punch
 * button's short lock, or records still waiting to be sent.
 * @param {{ dialogOpen: boolean, typing: boolean, linkPunch: boolean, syncing: boolean, cooldown: boolean, outbox: number }} s
 */
export function reloadBlocked(s) {
  return s.dialogOpen || s.typing || s.linkPunch || s.syncing || s.cooldown || s.outbox > 0;
}

/**
 * The service worker's controllerchange: on a page loaded without a controller, the first one is the
 * new worker taking the page (clients.claim), not a new version; every later one is an update.
 * Returns a function that says, per event, whether it is an update.
 * @param {boolean} hadController
 */
export function controllerWatch(hadController) {
  let claim = !hadController;
  return () => {
    if (claim) {
      claim = false;
      return false;
    }
    return true;
  };
}

/**
 * Punch link with «without asking» switched on: punch at once only when the page was opened directly
 * (no referrer: NFC sticker, home-screen shortcut, typed address). A link followed from a web page or
 * a mail carries a referrer, so it asks «Punch now?» like without the setting. Best effort: a page can
 * hide its referrer (rel=noreferrer, Referrer-Policy), then this cannot tell the difference.
 * @param {boolean} withoutAsking settings.linkPunch @param {string} referrer document.referrer
 */
export const linkPunchAsks = (withoutAsking, referrer) => !withoutAsking || !!referrer;

/**
 * After a punch the button rests until the next minute: two punches in one minute make a pair of
 * 0:00, and a burst of taps filled the day's twelve punches at once. Returns the start of the minute
 * (epoch ms) from which the next punch may be made, or 0 when one may be made now. Entries in the
 * future (a wrong clock) do not count.
 * @param {{ ts: number }[]} entries @param {number} now
 */
export function nextPunchFrom(entries, now) {
  const last = entries.reduce((m, e) => (e.ts <= now ? Math.max(m, e.ts) : m), 0);
  if (!last) return 0;
  const minute = Math.floor(last / 60_000);
  return minute === Math.floor(now / 60_000) ? (minute + 1) * 60_000 : 0;
}

/**
 * May the tab a punch link opened close itself now? Only after a punch was made by that link with
 * «without asking», when nothing waits to be sent and no dialog (e.g. the badge reminder) is open,
 * and the tab holds nothing but this one page.
 * @param {{ opened: boolean, linkPunch: boolean, outbox: number, dialogOpen: boolean, historyLength: number }} s
 */
export function mayCloseLinkTab(s) {
  return s.opened && s.linkPunch && s.outbox === 0 && !s.dialogOpen && s.historyLength <= 1;
}

/**
 * Which jump button belongs to the section in view: the last section whose top has reached the line
 * (a good way below the jump bar; the first one before any has). The button just tapped wins while its
 * section stands between the bar and the line, so a short section is not overtaken by the next one. At
 * the very end of the page the last sections can never reach the line: there the last visible one
 * counts, or the tapped one while it is on screen. Hidden sections come as NaN and are skipped.
 * @param {number[]} tops each section's top in the window @param {number} line @param {boolean} atEnd
 * @param {number} [picked] index of the button tapped last, if its section is on screen
 * @returns {number} index, -1 without any visible section
 */
export function jumpAt(tops, line, atEnd, picked = -1) {
  const seen = tops.map((t, i) => (Number.isFinite(t) ? i : -1)).filter((i) => i >= 0);
  if (!seen.length) return -1;
  if (picked >= 0 && Number.isFinite(tops[picked]) && (atEnd || tops[picked] <= line)) return picked;
  if (atEnd) return seen[seen.length - 1];
  let at = seen[0];
  for (const i of seen) if (tops[i] <= line) at = i;
  return at;
}
