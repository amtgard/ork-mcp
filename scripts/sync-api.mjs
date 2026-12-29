// Brings openapi.v2.json up to date with the ORK, or with --check only says whether it is. Reads the ORK's repository:
//   npm run sync-api                                   the default branch of amtgard/ORK3
//   ORK3_REPO=owner/name ORK3_REF=branch npm run sync-api
//   ORK3_DIR=../ORK3 npm run sync-api                  a checkout on this computer
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { READ_ONLY_POSTS } from '../src/catalog.ts';

const { ORK3_DIR, ORK3_REPO = 'amtgard/ORK3', ORK3_REF = 'HEAD' } = process.env;
const check = process.argv.includes('--check');
const source = ORK3_DIR ?? `${ORK3_REPO}@${ORK3_REF}`;

async function read(path) {
  if (ORK3_DIR) return readFileSync(join(ORK3_DIR, path), 'utf8');
  const response = await fetch(`https://raw.githubusercontent.com/${ORK3_REPO}/${ORK3_REF}/${path}`);
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${path}: GitHub answered ${response.status}`);
  return response.text();
}

const document = await read('orkservice/Api/spec/openapi.v2.json');
const policy = await read('orkservice/Api/src/Policy/PolicySupport.php');
if (!document || !policy) {
  // True until API v2 is merged there, so it does not fail the scheduled check.
  console.log(`${source} has no API v2 yet. Nothing to compare with.`);
  process.exit(check ? 0 : 1);
}
JSON.parse(document);

// The document does not say which POST operations only read, so src/catalog.ts lists them.
const list = /READ_ONLY_OPERATIONS = \[(.*?)\n {4}\];/s.exec(policy)?.[1];
if (!list) throw new Error('READ_ONLY_OPERATIONS was not found in PolicySupport.php.');
const theirs = [...list.matchAll(/^\s+'(\w+)' =>/gm)].map((m) => m[1]).sort();
const ours = [...READ_ONLY_POSTS].sort();
if (theirs.join() !== ours.join()) {
  console.error(`READ_ONLY_POSTS in src/catalog.ts differs from ${source}.\n  there: ${theirs.join(', ')}\n  here:  ${ours.join(', ')}`);
  process.exitCode = 1;
}

const file = new URL('../openapi.v2.json', import.meta.url);
if (readFileSync(file, 'utf8') === document) {
  console.log(`openapi.v2.json is the one in ${source}.`);
} else if (check) {
  console.error(`openapi.v2.json differs from ${source}. Run "npm run sync-api", then the tests.`);
  process.exitCode = 1;
} else {
  writeFileSync(file, document);
  console.log(`openapi.v2.json updated from ${source}. Run the tests.`);
}
