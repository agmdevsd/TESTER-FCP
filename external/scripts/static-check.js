#!/usr/bin/env node
'use strict';

/**
 * Static validation of the framework (no NetSuite needed):
 *  1. JavaScript syntax of every framework and runner file (node --check).
 *  2. SuiteScript headers: every framework module declares @NApiVersion 2.1 and
 *     makes exactly one define() call; entry scripts declare the right
 *     @NScriptType and return their entry points.
 *  3. Forbidden constructs in SuiteScript files: eval, new Function, Function(),
 *     N/query with runSuiteQL on request values, require() of request values.
 *  4. SDF XML well-formedness (balanced tags) and scriptfile paths that exist.
 *  5. No credential-looking values in committed files.
 * Exit 1 on any problem.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const FW = path.join(ROOT, 'src', 'FileCabinet', 'SuiteScripts', 'SD_DynamicFCP_Testing');
const OBJECTS = path.join(ROOT, 'src', 'Objects');
const problems = [];

function walk(dir, re, skip) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return skip && skip.test(d.name) ? [] : walk(p, re, skip);
    return re.test(d.name) ? [p] : [];
  });
}
const rel = (p) => path.relative(ROOT, p);

const fwFiles = walk(FW, /\.js$/);
const extFiles = walk(path.join(ROOT, 'external'), /\.js$/, /^(node_modules|reports)$/);

// 1. syntax
fwFiles.concat(extFiles).forEach((f) => {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); } catch (e) { problems.push(rel(f) + ': syntax error\n' + String(e.stderr)); }
});

// 2 + 3. SuiteScript conventions
const ENTRY = {
  Restlet: ['get', 'post'],
  ScheduledScript: ['execute'],
  MapReduceScript: ['getInputData', 'map', 'reduce', 'summarize']
};
fwFiles.forEach((f) => {
  const src = fs.readFileSync(f, 'utf8');
  if (!/@NApiVersion 2\.1/.test(src)) problems.push(rel(f) + ': missing @NApiVersion 2.1');
  const defines = (src.match(/(^|[^.\w])define\(/g) || []).length;
  if (defines !== 1) problems.push(rel(f) + ': expected exactly one define() call, found ' + defines);
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  if (/\beval\s*\(/.test(code)) problems.push(rel(f) + ': eval() is not allowed');
  if (/\bnew\s+Function\s*\(|[^.\w]Function\s*\(/.test(code)) problems.push(rel(f) + ': Function() is not allowed');
  if (/runSuiteQL|N\/query/.test(code)) problems.push(rel(f) + ': SuiteQL / N/query is not used by the framework (no caller-supplied queries)');
  if (/\brequire\s*\(\s*[^'"\[]/.test(code)) problems.push(rel(f) + ': dynamic require() is not allowed');
  const type = (src.match(/@NScriptType\s+(\w+)/) || [])[1];
  if (type) {
    if (!ENTRY[type]) problems.push(rel(f) + ': unexpected script type ' + type);
    else ENTRY[type].forEach((ep) => { if (!new RegExp('\\b' + ep + '\\s*:').test(src)) problems.push(rel(f) + ': entry point ' + ep + ' not returned'); });
  }
});

// 4. SDF XML
walk(OBJECTS, /\.xml$/).concat([path.join(ROOT, 'src', 'manifest.xml'), path.join(ROOT, 'src', 'deploy.xml')]).forEach((f) => {
  const xml = fs.readFileSync(f, 'utf8').replace(/<\?xml[^>]*\?>/, '').replace(/<!--[\s\S]*?-->/g, '');
  const stack = [];
  const re = /<(\/?)([A-Za-z_][\w.-]*)([^>]*?)(\/?)>/g;
  let m;
  while ((m = re.exec(xml))) {
    if (m[4] === '/') continue;
    if (m[1] === '/') {
      const open = stack.pop();
      if (open !== m[2]) { problems.push(rel(f) + ': </' + m[2] + '> closes <' + open + '>'); break; }
    } else stack.push(m[2]);
  }
  if (stack.length) problems.push(rel(f) + ': unclosed <' + stack.join('>, <') + '>');
  const sf = xml.match(/<scriptfile>\[(.+?)\]<\/scriptfile>/);
  if (sf) {
    const local = path.join(ROOT, 'src', 'FileCabinet', sf[1]);
    if (!fs.existsSync(local)) problems.push(rel(f) + ': scriptfile not found ' + sf[1]);
  }
  const id = (xml.match(/scriptid="([^"]+)"/) || [])[1];
  if (id && path.basename(f, '.xml') !== id) problems.push(rel(f) + ': file name does not match scriptid ' + id);
});

// 5. secrets
const SECRET = /(consumer_?secret|token_?secret|password|client_secret)\s*[:=]\s*['"]?[A-Za-z0-9+/]{16,}/i;
walk(ROOT, /\.(js|json|xml|yml|md|env\.example)$/, /^(node_modules|reports|\.git)$/).forEach((f) => {
  if (/package-lock\.json$/.test(f)) return;
  // Lines marked "public-test-vector" hold published example values (e.g. the RFC 5849 / Twitter signing example).
  const lines = fs.readFileSync(f, 'utf8').split('\n').filter((l) => !/public-test-vector/.test(l));
  if (lines.some((l) => SECRET.test(l))) problems.push(rel(f) + ': looks like it contains a credential');
});

if (problems.length) {
  console.error('Static check failed (' + problems.length + '):\n  ' + problems.join('\n  '));
  process.exit(1);
}
console.log('Static check passed: ' + fwFiles.length + ' SuiteScript files, ' + extFiles.length + ' runner files, ' + walk(OBJECTS, /\.xml$/).length + ' SDF objects.');
