'use strict';

const crypto = require('crypto');
const fs = require('fs-extra');
const path = require('path');

const REPO_OWNER = 'davila7';
const REPO_NAME = 'claude-code-templates';
const LOCKFILE_PATH = path.join(__dirname, '..', 'components.lock.json');

let cachedLockfile = null;

function loadLockfile() {
  if (cachedLockfile) return cachedLockfile;
  if (!fs.existsSync(LOCKFILE_PATH)) {
    throw new Error(
      `components.lock.json not found at ${LOCKFILE_PATH}. ` +
      `This package was built without a lockfile and cannot fetch components safely.`
    );
  }
  const raw = JSON.parse(fs.readFileSync(LOCKFILE_PATH, 'utf8'));
  if (!raw.ref || !raw.files) {
    throw new Error('components.lock.json is malformed: missing "ref" or "files".');
  }
  cachedLockfile = raw;
  return raw;
}

function resolvedRef() {
  const lockRef = loadLockfile().ref;
  const override = process.env.CCT_REF;
  const ref = override || lockRef;
  if (ref === 'main' || ref === 'HEAD' || ref === 'master') {
    throw new Error(
      `Refusing to fetch from a moving ref ("${ref}"). ` +
      `Use a tag or commit SHA. Set CCT_REF to override the lockfile pin.`
    );
  }
  if (override && override !== lockRef) {
    console.warn(
      `⚠️  CCT_REF=${override} overrides lockfile ref ${lockRef}. ` +
      `Checksums will still be verified but you are off the published manifest.`
    );
  }
  return ref;
}

function isOffline() {
  return process.env.CCT_OFFLINE === '1' || process.env.CCT_OFFLINE === 'true';
}

function cacheRoot() {
  const home = process.env.HOME || process.env.USERPROFILE || '';
  return path.join(home, '.cache', 'cct');
}

function cachePathFor(ref, relPath) {
  return path.join(cacheRoot(), ref, relPath);
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function entryFor(relPath) {
  const lock = loadLockfile();
  const entry = lock.files[relPath];
  if (!entry) {
    throw new Error(
      `"${relPath}" is not in components.lock.json. ` +
      `Refusing to fetch unpinned component. Regenerate the lockfile or check the path.`
    );
  }
  if (typeof entry.sha256 !== 'string' || typeof entry.size !== 'number') {
    throw new Error(`Lockfile entry for "${relPath}" is malformed.`);
  }
  return entry;
}

function verifyAgainstEntry(buf, entry, relPath) {
  if (buf.length !== entry.size) {
    throw new Error(
      `Size mismatch for "${relPath}": expected ${entry.size} bytes, got ${buf.length}.`
    );
  }
  const got = sha256(buf);
  if (got !== entry.sha256) {
    throw new Error(
      `Checksum mismatch for "${relPath}".\n` +
      `  expected: ${entry.sha256}\n` +
      `  got:      ${got}\n` +
      `Refusing to write potentially-tampered content.`
    );
  }
}

async function fetchFromNetwork(ref, relPath) {
  const url = `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${ref}/cli-tool/components/${relPath}`;
  const res = await fetch(url);
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} ${res.statusText} fetching ${relPath} at ${ref}`);
    err.status = res.status;
    err.url = url;
    throw err;
  }
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Fetch a pinned component file. Returns { buf, exec, entry, ref }.
 * Verifies size + sha256 against the lockfile before returning.
 * Honours CCT_REF (override) and CCT_OFFLINE (cache-only).
 */
async function fetchPinnedComponent(relPath) {
  const ref = resolvedRef();
  const entry = entryFor(relPath);
  const cachedAt = cachePathFor(ref, relPath);

  if (await fs.pathExists(cachedAt)) {
    const cached = await fs.readFile(cachedAt);
    try {
      verifyAgainstEntry(cached, entry, relPath);
      return { buf: cached, exec: entry.exec === true, entry, ref, fromCache: true };
    } catch (e) {
      await fs.remove(cachedAt);
    }
  }

  if (isOffline()) {
    throw new Error(
      `CCT_OFFLINE=1 and "${relPath}" is not in the cache at ${cachedAt}. ` +
      `Run once online to populate the cache.`
    );
  }

  const buf = await fetchFromNetwork(ref, relPath);
  verifyAgainstEntry(buf, entry, relPath);

  await fs.ensureDir(path.dirname(cachedAt));
  await fs.writeFile(cachedAt, buf);

  return { buf, exec: entry.exec === true, entry, ref, fromCache: false };
}

/**
 * Convenience: fetch a pinned component as text (UTF-8).
 */
async function fetchPinnedText(relPath) {
  const r = await fetchPinnedComponent(relPath);
  return { text: r.buf.toString('utf8'), exec: r.exec, ref: r.ref, fromCache: r.fromCache };
}

/**
 * Write a verified buffer to disk, applying the exec bit only if the lockfile
 * marked the entry executable. This is the single place chmod 0o755 happens.
 */
async function writeVerifiedToDisk(targetPath, fetched) {
  await fs.ensureDir(path.dirname(targetPath));
  await fs.writeFile(targetPath, fetched.buf);
  if (fetched.exec) {
    await fs.chmod(targetPath, 0o755);
  }
}

module.exports = {
  fetchPinnedComponent,
  fetchPinnedText,
  writeVerifiedToDisk,
  loadLockfile,
  resolvedRef,
  isOffline,
  REPO_OWNER,
  REPO_NAME,
};
