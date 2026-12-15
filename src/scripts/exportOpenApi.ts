// npm run openapi:export [-- <path>]
// Writes the OpenAPI document to openapi.json (or the given path) for the Flutter and
// dashboard teams. Importing the app registers every route; nothing is started or connected.
import { writeFileSync } from 'fs';
import { resolve } from 'path';
import '../app';
import { buildOpenApiDocument } from '../shared/openapi';

const out = resolve(process.argv[2] ?? 'openapi.json');
const doc = buildOpenApiDocument();
writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
// eslint-disable-next-line no-console
console.log(`OpenAPI ${doc.openapi}: ${Object.keys(doc.paths ?? {}).length} paths -> ${out}`);
// A module imported by the app may hold a lazy client open; this script is done.
process.exit(0);
