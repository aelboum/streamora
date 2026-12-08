// Signed updates for the app's "Update now" button. Run by the owner, in a terminal of their own.
//   node scripts/update.mjs key             creates the update key (once) and writes its public half to
//                                           src/app/update-key.ts
//   node scripts/update.mjs sign <app>...   signs dist/release (samsung), dist/release-android (android) and/or
//                                           dist/release-android-lite (lite) and writes
//                                           relay/public/updates/<app>.json, and the start-up films of those
//                                           builds as relay/public/films/<id>.json (services/film-update.ts)
// The private key stays in ~/.elitestream/update-key.json (outside the repository), encrypted with the
// owner's password (scrypt + AES-256-GCM). It is never printed.
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import nacl from 'tweetnacl';
import { openPackage, PREFIX, SHELL } from '../src/services/update-package.ts';
import { filmNames } from './build.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
// 'lite': EliteStream Lite for weak Android boxes (dist/release-android-lite, owner 2026-12-08).
export const APPS = ['samsung', 'android', 'lite'];
const hex = (b) => Buffer.from(b).toString('hex');
const SCRYPT = { N: 1 << 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

export function lockKey(seed, password) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', scryptSync(password, salt, 32, SCRYPT), iv);
  const data = Buffer.concat([c.update(seed), c.final()]);
  return { v: 1, public: hex(nacl.sign.keyPair.fromSeed(new Uint8Array(seed)).publicKey), salt: hex(salt), iv: hex(iv), tag: hex(c.getAuthTag()), data: hex(data) };
}

/** Throws on a wrong password. */
export function unlockKey(file, password) {
  const b = (s) => Buffer.from(s, 'hex');
  const d = createDecipheriv('aes-256-gcm', scryptSync(password, b(file.salt), 32, SCRYPT), b(file.iv));
  d.setAuthTag(b(file.tag));
  return nacl.sign.keyPair.fromSeed(new Uint8Array(Buffer.concat([d.update(b(file.data)), d.final()])));
}

export function makePackage({ app, version, js, css }, secretKey) {
  const payload = JSON.stringify({ v: 1, app, version, shell: SHELL, js, css })
    .replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  const sig = nacl.sign.detached(nacl.hash(new Uint8Array(Buffer.from(PREFIX + payload, 'ascii'))), secretKey);
  return { sig: hex(sig), payload };
}

function ask(question) {
  return new Promise((resolve, reject) => {
    const i = process.stdin;
    if (!i.isTTY) { reject(new Error('run this in a terminal window of your own (PowerShell)')); return; }
    process.stdout.write(question);
    let text = '';
    i.setRawMode(true);
    i.setEncoding('utf8');
    i.resume();
    const end = (fn) => { i.setRawMode(false); i.pause(); i.removeListener('data', on); process.stdout.write('\n'); fn(); };
    const on = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') { end(() => resolve(text)); return; }
        if (c === '\u0003') { end(() => reject(new Error('stopped'))); return; }
        if (c === '\b' || c === '\u007f') { text = text.slice(0, -1); } else { text += c; }
      }
    };
    i.on('data', on);
  });
}

const keyFile = join(homedir(), '.elitestream', 'update-key.json');
const publicFile = join(root, 'src', 'app', 'update-key.ts');

async function newKey() {
  if (existsSync(keyFile)) throw new Error('there is already a key: ' + keyFile + ' (nothing changed)');
  const a = await ask('Choose a password (at least 12 characters, not shown): ');
  if (a.length < 12) throw new Error('too short, nothing created');
  if (await ask('The same password again: ') !== a) throw new Error('not the same, nothing created');
  const file = lockKey(randomBytes(32), a);
  mkdirSync(join(homedir(), '.elitestream'), { recursive: true });
  writeFileSync(keyFile, JSON.stringify(file) + '\n', { flag: 'wx', mode: 0o600 });
  writeFileSync(publicFile, readFileSync(publicFile, 'utf8').replace(/UPDATE_PUBLIC_KEY = '[0-9a-f]*'/, "UPDATE_PUBLIC_KEY = '" + file.public + "'"));
  console.log('Key created: ' + keyFile);
  console.log('Copy that file to a USB drive you keep apart, and write the password down. Without both, no updates can be signed.');
}

/**
 * The start-up films of a build for the relay: { id, text } per film, text = {"b64": ...}. The build put
 * each film's SHA-512 into app.js; a film whose hash is not there would never be taken, so that stops.
 */
export function relayFilms(app, dir) {
  const js = readFileSync(join(dir, 'app.js'), 'utf8');
  return filmNames(app === 'android' || app === 'lite' ? 'android' : 'tizen').map(function (name) {
    const bytes = readFileSync(join(dir, name));
    const hash = createHash('sha512').update(bytes).digest('hex');
    if (!js.includes('"' + hash + '"')) throw new Error(join(dir, name) + ' is not the film this app.js expects: npm run build:all first');
    return { name, id: hash.slice(0, 32), text: JSON.stringify({ b64: bytes.toString('base64') }) };
  });
}

async function sign(apps) {
  if (!apps.length || apps.some((a) => APPS.indexOf(a) < 0)) throw new Error('say which: ' + APPS.join(' and/or '));
  if (!existsSync(keyFile)) throw new Error('no key yet: node scripts/update.mjs key');
  const file = JSON.parse(readFileSync(keyFile, 'utf8'));
  if (readFileSync(publicFile, 'utf8').indexOf("'" + file.public + "'") < 0) throw new Error('src/app/update-key.ts belongs to another key');
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  // Each app gets its own bundle: Samsung dist/release, Android dist/release-android (multi-device Android).
  const dirOf = (app) => join(root, 'dist', app === 'android' ? 'release-android' : app === 'lite' ? 'release-android-lite' : 'release');
  const read = (app, f) => readFileSync(join(dirOf(app), f), 'utf8');
  for (const app of apps) {
    const js = read(app, 'app.js');
    if (!js.includes('"' + version + '"') || !js.includes(file.public)) throw new Error(dirOf(app) + ' is not a build of ' + version + ' with this key: npm run build:all first');
  }
  const films = apps.map(function (app) { return relayFilms(app, dirOf(app)); });
  let keys;
  try { keys = unlockKey(file, await ask('Password (not shown): ')); } catch (e) {
    throw new Error(e.message === 'stopped' || /terminal/.test(e.message) ? e.message : 'wrong password');
  }
  const dir = join(root, 'relay', 'public', 'updates');
  mkdirSync(dir, { recursive: true });
  for (const app of apps) {
    const pkg = makePackage({ app, version, js: read(app, 'app.js'), css: read(app, 'app.css') }, keys.secretKey);
    if (!openPackage(pkg, file.public, app)) throw new Error('the signed package does not verify');
    writeFileSync(join(dir, app + '.json'), JSON.stringify(pkg));
    console.log('signed: ' + app + ' ' + version);
  }
  // Not secret and not signed themselves: app.js (signed) carries their hashes.
  const filmDir = join(root, 'relay', 'public', 'films');
  mkdirSync(filmDir, { recursive: true });
  for (const list of films) {
    for (const f of list) {
      writeFileSync(join(filmDir, f.id + '.json'), f.text);
      console.log('film: ' + f.name + ' ' + f.id);
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [what, ...rest] = process.argv.slice(2);
  const job = what === 'key' ? newKey() : what === 'sign' ? sign(rest) : Promise.reject(new Error('usage: node scripts/update.mjs key | sign samsung android lite'));
  job.catch((e) => { console.error('update: ' + e.message); process.exit(1); });
}
