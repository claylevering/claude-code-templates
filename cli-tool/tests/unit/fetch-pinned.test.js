/**
 * Unit tests for fetch-pinned.js — the integrity-checked component fetcher.
 *
 * These tests run fully offline. Network is mocked via global.fetch.
 */

const path = require('path');
const fs = require('fs-extra');
const crypto = require('crypto');
const os = require('os');

const FETCH_PINNED_PATH = require.resolve('../../src/fetch-pinned');
const LOCKFILE_PATH = path.resolve(__dirname, '..', '..', 'components.lock.json');

const CONTENT_HOOK = '{"hooks":{}}\n';
const CONTENT_SCRIPT = '#!/bin/bash\necho hello\n';

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function freshHelper() {
  delete require.cache[FETCH_PINNED_PATH];
  return require('../../src/fetch-pinned');
}

describe('fetch-pinned', () => {
  let originalLockfile;
  let originalFetch;
  let originalCacheDir;
  let tmpHome;

  beforeAll(() => {
    originalLockfile = fs.existsSync(LOCKFILE_PATH) ? fs.readFileSync(LOCKFILE_PATH) : null;
  });

  beforeEach(() => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cct-test-'));
    originalCacheDir = process.env.HOME;
    process.env.HOME = tmpHome;
    originalFetch = global.fetch;
    delete process.env.CCT_REF;
    delete process.env.CCT_OFFLINE;

    const lockfile = {
      schema: 1,
      repo: 'davila7/claude-code-templates',
      ref: 'a283518af1e95ba749b0217bf3f9a32e78885fa7',
      generatedAt: new Date().toISOString(),
      fileCount: 2,
      files: {
        'hooks/security/safe.json': {
          sha256: sha256(Buffer.from(CONTENT_HOOK)),
          size: Buffer.byteLength(CONTENT_HOOK),
        },
        'hooks/security/safe.sh': {
          sha256: sha256(Buffer.from(CONTENT_SCRIPT)),
          size: Buffer.byteLength(CONTENT_SCRIPT),
          exec: true,
        },
      },
    };
    fs.writeFileSync(LOCKFILE_PATH, JSON.stringify(lockfile, null, 2));
  });

  afterEach(() => {
    if (originalLockfile === null) {
      try { fs.unlinkSync(LOCKFILE_PATH); } catch (e) {}
    } else {
      fs.writeFileSync(LOCKFILE_PATH, originalLockfile);
    }
    process.env.HOME = originalCacheDir;
    global.fetch = originalFetch;
    fs.removeSync(tmpHome);
  });

  test('rejects an unpinned relPath', async () => {
    const helper = freshHelper();
    global.fetch = jest.fn(); // should not be called
    await expect(helper.fetchPinnedComponent('hooks/anything-else.json'))
      .rejects.toThrow(/not in components\.lock\.json/);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('refuses CCT_REF=main', async () => {
    process.env.CCT_REF = 'main';
    const helper = freshHelper();
    await expect(helper.fetchPinnedComponent('hooks/security/safe.json'))
      .rejects.toThrow(/Refusing to fetch from a moving ref/);
  });

  test('happy path: fetch verifies sha and returns buffer', async () => {
    const helper = freshHelper();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new TextEncoder().encode(CONTENT_HOOK).buffer,
    });
    const r = await helper.fetchPinnedComponent('hooks/security/safe.json');
    expect(r.buf.toString('utf8')).toBe(CONTENT_HOOK);
    expect(r.exec).toBe(false);
    expect(r.fromCache).toBe(false);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  test('rejects on sha mismatch', async () => {
    const helper = freshHelper();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new TextEncoder().encode('TAMPERED12345').buffer,
    });
    await expect(helper.fetchPinnedComponent('hooks/security/safe.json'))
      .rejects.toThrow(/Checksum mismatch/);
  });

  test('rejects on size mismatch', async () => {
    const helper = freshHelper();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new TextEncoder().encode(CONTENT_HOOK + 'extra').buffer,
    });
    await expect(helper.fetchPinnedComponent('hooks/security/safe.json'))
      .rejects.toThrow(/Size mismatch/);
  });

  test('honours exec flag from lockfile', async () => {
    const helper = freshHelper();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new TextEncoder().encode(CONTENT_SCRIPT).buffer,
    });
    const r = await helper.fetchPinnedComponent('hooks/security/safe.sh');
    expect(r.exec).toBe(true);
  });

  test('writeVerifiedToDisk only chmods when exec=true', async () => {
    const helper = freshHelper();
    const target = path.join(tmpHome, 'safe.sh');
    await helper.writeVerifiedToDisk(target, {
      buf: Buffer.from(CONTENT_SCRIPT),
      exec: true,
    });
    const mode = fs.statSync(target).mode & 0o777;
    expect(mode & 0o111).not.toBe(0); // some exec bit set

    const target2 = path.join(tmpHome, 'safe.json');
    await helper.writeVerifiedToDisk(target2, {
      buf: Buffer.from(CONTENT_HOOK),
      exec: false,
    });
    const mode2 = fs.statSync(target2).mode & 0o777;
    expect(mode2 & 0o111).toBe(0); // no exec bit
  });

  test('CCT_OFFLINE=1 with no cache fails fast (no network)', async () => {
    process.env.CCT_OFFLINE = '1';
    const helper = freshHelper();
    global.fetch = jest.fn();
    await expect(helper.fetchPinnedComponent('hooks/security/safe.json'))
      .rejects.toThrow(/CCT_OFFLINE=1/);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('cache hit on second call (single network fetch)', async () => {
    const helper = freshHelper();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new TextEncoder().encode(CONTENT_HOOK).buffer,
    });
    const a = await helper.fetchPinnedComponent('hooks/security/safe.json');
    const b = await helper.fetchPinnedComponent('hooks/security/safe.json');
    expect(a.fromCache).toBe(false);
    expect(b.fromCache).toBe(true);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});
