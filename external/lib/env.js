'use strict';

/**
 * Minimal .env loader (KEY=VALUE lines, # comments). Values already present
 * in process.env win, so CI secrets are never overridden by a local file.
 * No dependency is installed for this.
 */
const fs = require('fs');
const path = require('path');

function load(file) {
  const target = file || path.join(__dirname, '..', '.env');
  if (!fs.existsSync(target)) return false;
  fs.readFileSync(target, 'utf8').split(/\r?\n/).forEach((line) => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) return;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  });
  return true;
}

module.exports = { load };
