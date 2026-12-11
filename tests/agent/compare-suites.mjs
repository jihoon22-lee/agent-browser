// node tests/agent/compare-suites.mjs <a>/suite.json <b>/suite.json [--json]
import { readFile } from 'node:fs/promises';
import { compareSuites, renderComparison } from './suite-lib.mjs';

const args = process.argv.slice(2), json = args.includes('--json'), files = args.filter(a => a !== '--json');
if (files.length !== 2) { console.error('Usage: node tests/agent/compare-suites.mjs a/suite.json b/suite.json [--json]'); process.exit(2); }
const [a, b] = await Promise.all(files.map(async f => JSON.parse(await readFile(f, 'utf8'))));
const cmp = compareSuites(a, b);
console.log(json ? JSON.stringify(cmp, null, 2) : renderComparison(cmp));
