// The password that visitors from the internet need.
import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { UserError } from './media.js';

const MIN_LENGTH = 10;
const STAY_SIGNED_IN = 30 * 24 * 60 * 60 * 1000;
// Counted for everyone together: a visitor's address can't be trusted to be real.
const MAX_WRONG = 20;
const WRONG_WINDOW = 10 * 60 * 1000;

const hash = promisify(scrypt);
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);

export async function openAccess(file) {
  let stored = null; // { salt, hash, secret }, all base64
  try {
    stored = JSON.parse(await readFile(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  let attempts = [];

  const sign = (expires) => createHmac('sha256', Buffer.from(stored.secret, 'base64')).update(String(expires)).digest();

  return {
    isSet: () => stored !== null,

    async setPassword(password) {
      if (typeof password !== 'string' || password.length < MIN_LENGTH || password.length > 200) {
        throw new UserError(`Use at least ${MIN_LENGTH} characters.`);
      }
      const salt = randomBytes(16);
      const next = {
        salt: salt.toString('base64'),
        hash: (await hash(password, salt, 32)).toString('base64'),
        secret: randomBytes(32).toString('base64'), // a new secret ends every existing sign-in
      };
      await writeFile(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 });
      await rename(`${file}.tmp`, file);
      stored = next;
      attempts = [];
    },

    /** @returns {Promise<{token?: string, wait?: boolean}>} a sign-in token if the password is right */
    async signIn(password) {
      if (!stored || !password) return {};
      const now = Date.now();
      attempts = attempts.filter((t) => now - t < WRONG_WINDOW);
      if (attempts.length >= MAX_WRONG) return { wait: true };
      attempts.push(now); // counted before checking, so parallel guesses can't slip through
      const used = stored;
      const given = await hash(String(password).slice(0, 200), Buffer.from(used.salt, 'base64'), 32);
      if (used !== stored || !same(given, Buffer.from(used.hash, 'base64'))) return {};
      attempts.splice(attempts.indexOf(now), 1);
      const expires = now + STAY_SIGNED_IN;
      return { token: `${expires}.${sign(expires).toString('base64url')}`, maxAge: STAY_SIGNED_IN / 1000 };
    },

    isSignedIn(token) {
      const m = /^(\d{1,16})\.([\w-]+)$/.exec(token ?? '');
      return !!stored && !!m && Number(m[1]) > Date.now() && same(Buffer.from(m[2], 'base64url'), sign(m[1]));
    },
  };
}
