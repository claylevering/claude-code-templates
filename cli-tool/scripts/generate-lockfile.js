#!/usr/bin/env node
'use strict';

/**
 * Walk cli-tool/components/ and emit components.lock.json with sha256 + size
 * for every file. Marks .sh and .py files as exec:true (the historical
 * behavior was to chmod those 0o755 after fetching).
 *
 * Usage:
 *   node cli-tool/scripts/generate-lockfile.js [--ref <sha-or-tag>]
 *
 * If --ref is omitted, uses `git rev-parse HEAD` of the working tree.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const COMPONENTS_DIR = path.join(REPO_ROOT, 'cli-tool', 'components');
const LOCKFILE_OUT = path.join(REPO_ROOT, 'cli-tool', 'components.lock.json');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--ref') out.ref = argv[++i];
  }
  return out;
}

function resolveRef(explicit) {
  if (explicit) return explicit;
  try {
    return execSync('git rev-parse HEAD', { cwd: REPO_ROOT }).toString().trim();
  } catch (e) {
    throw new Error('Could not resolve git HEAD; pass --ref <sha> explicitly.');
  }
}

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(full);
    } else if (entry.isFile()) {
      yield full;
    }
  }
}

function isExec(relPath) {
  return relPath.endsWith('.sh') || relPath.endsWith('.py');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const ref = resolveRef(args.ref);

  if (!fs.existsSync(COMPONENTS_DIR)) {
    throw new Error(`components dir not found: ${COMPONENTS_DIR}`);
  }

  const files = {};
  let count = 0;
  for (const abs of walk(COMPONENTS_DIR)) {
    const rel = path.relative(COMPONENTS_DIR, abs).split(path.sep).join('/');
    const buf = fs.readFileSync(abs);
    const entry = {
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      size: buf.length,
    };
    if (isExec(rel)) entry.exec = true;
    files[rel] = entry;
    count++;
  }

  const sortedFiles = {};
  for (const k of Object.keys(files).sort()) sortedFiles[k] = files[k];

  const lockfile = {
    schema: 1,
    repo: 'davila7/claude-code-templates',
    ref,
    generatedAt: new Date().toISOString(),
    fileCount: count,
    files: sortedFiles,
  };

  fs.writeFileSync(LOCKFILE_OUT, JSON.stringify(lockfile, null, 2) + '\n');
  console.log(`Wrote ${LOCKFILE_OUT}`);
  console.log(`  ref:   ${ref}`);
  console.log(`  files: ${count}`);
}

main();
