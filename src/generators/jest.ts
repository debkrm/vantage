import path from 'node:path';
import { TestCase } from '../engine/storage.js';
import { REDACTED, hasRedactedValue, redactedFieldNames, sanitizeTestCase } from '../engine/redaction.js';
import { isAutoMaskedEpoch, isAutoMaskedString, matchesNoiseField } from '../engine/noiseFilter.js';
import { TestGenerator, GeneratedFile, GeneratorOptions } from './base.js';

// Headers that are transport artifacts, not app behavior
const NOISE_HEADERS = new Set([
  'host', 'connection', 'accept-encoding', 'content-length',
  'cache-control', 'postman-token', 'user-agent',
]);

function filterHeaders(headers: Record<string, string>, extraNoiseHeaders: Set<string>): Record<string, string> {
  const filtered: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (!NOISE_HEADERS.has(lower) && !extraNoiseHeaders.has(lower)) {
      filtered[key] = value;
    }
  }
  return filtered;
}

function jestMatcherFor(value: unknown): string {
  if (typeof value === 'number') return 'expect.any(Number)';
  if (typeof value === 'boolean') return 'expect.any(Boolean)';
  if (Array.isArray(value)) return 'expect.any(Array)';
  if (value && typeof value === 'object') return 'expect.any(Object)';
  return 'expect.any(String)';
}

function stringifyWithNoise(obj: any, noiseFields: Set<string>, smartMasking: boolean): string {
  if (obj === null || obj === undefined) return 'null';
  if (typeof obj === 'string' && smartMasking && isAutoMaskedString(obj)) {
    return 'expect.any(String)';
  }

  const placeholderObj = JSON.parse(JSON.stringify(obj));
  const placeholders = new Map<string, string>();
  let pIndex = 0;

  function addPlaceholder(matcher: string): string {
    const pKey = `__VANTAGE_NOISE_${pIndex++}__`;
    placeholders.set(pKey, matcher);
    return pKey;
  }

  function walk(o: any, parentPath: string) {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) {
      for (let i = 0; i < o.length; i++) {
        const item = o[i];
        if (typeof item === 'string' && smartMasking && isAutoMaskedString(item)) {
          o[i] = addPlaceholder('expect.any(String)');
        } else if (item && typeof item === 'object') {
          walk(item, parentPath);
        }
      }
      return;
    }
    for (const key of Object.keys(o)) {
      const val = o[key];
      const fieldPath = parentPath ? `${parentPath}.${key}` : key;
      // The generated masking helper needs to see the placeholder, even on a noise field.
      if (val === REDACTED) continue;
      if (matchesNoiseField(fieldPath, key, noiseFields) && val !== null) {
        o[key] = addPlaceholder(jestMatcherFor(val));
      } else if (typeof val === 'string' && smartMasking && isAutoMaskedString(val)) {
        o[key] = addPlaceholder('expect.any(String)');
      } else if (smartMasking && isAutoMaskedEpoch(key, val)) {
        o[key] = addPlaceholder('expect.any(Number)');
      } else if (val && typeof val === 'object') {
        walk(val, fieldPath);
      }
    }
  }

  walk(placeholderObj, '');

  let jsonStr = JSON.stringify(placeholderObj, null, 2);

  for (const [pKey, code] of placeholders.entries()) {
    jsonStr = jsonStr.replace(`"${pKey}"`, code);
  }

  return jsonStr;
}

// Emitted into the generated file when a recorded response has redacted values.
// A live value is replaced only where the recording holds the placeholder, or
// where the recording has no such field and the name is one it redacted, so
// recorded values stay asserted and live secrets stay out of failure messages.
const MASK_HELPER = `const REDACTED = ${JSON.stringify(REDACTED)};

// Hides live values that Vantage redacted when it recorded the response.
// Such a field must still be present, but its value is not checked.
function maskRedacted(actual, expected, fields) {
  if (expected === REDACTED) return actual === undefined ? actual : REDACTED;
  if (Array.isArray(actual)) {
    return actual.map((item, i) => maskRedacted(item, Array.isArray(expected) ? expected[i] : undefined, fields));
  }
  if (actual && typeof actual === 'object') {
    const known = expected && typeof expected === 'object' ? expected : {};
    return Object.fromEntries(Object.entries(actual).map(([key, value]) => {
      if (Object.hasOwn(known, key)) return [key, maskRedacted(value, known[key], fields)];
      return [key, fields.includes(key) ? REDACTED : maskRedacted(value, undefined, fields)];
    }));
  }
  return actual;
}

`;

function generateItBlock(
  tc: TestCase,
  noiseFields: Set<string>,
  extraNoiseHeaders: Set<string>,
  smartMasking: boolean
): string {
  const method = tc.request.method.toLowerCase();
  const path = tc.request.path;
  const headers = filterHeaders(tc.request.headers || {}, extraNoiseHeaders);
  const hasBody = tc.request.body && Object.keys(tc.request.body).length > 0;

  let code = `  it('${tc.id} — ${tc.request.method} ${path}', async () => {\n`;
  code += `    const res = await request(server)\n`;
  code += `      .${method}('${path}')`;

  for (const [key, value] of Object.entries(headers)) {
    code += `\n      .set('${key}', '${value}')`;
  }

  if (hasBody) {
    code += `\n      .send(${JSON.stringify(tc.request.body)})`;
  }

  code += `;\n\n`;
  code += `    expect(res.status).toBe(${tc.response.status});\n`;

  if (tc.response.body !== null && tc.response.body !== undefined && tc.response.status !== 204) {
    const expectedStr = stringifyWithNoise(tc.response.body, noiseFields, smartMasking).split('\n').join('\n    ');
    if (hasRedactedValue(tc.response.body)) {
      const fields = JSON.stringify(redactedFieldNames(tc.response.body));
      code += `    const expected = ${expectedStr};\n`;
      code += `    expect(maskRedacted(res.body, expected, ${fields})).toEqual(expected);\n`;
    } else {
      code += `    expect(res.body).toEqual(${expectedStr});\n`;
    }
  }

  code += `  });\n`;
  return code;
}

function appSpecifier(entry: string, outputDir: string): string {
  const relative = path.relative(outputDir, entry).split(path.sep).join('/');
  // Different Windows drives have no relative path. A local filename needs "./".
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('../')) return relative;
  return `./${relative}`;
}

export const jestGenerator: TestGenerator = {
  generate(testCases: TestCase[], options: GeneratorOptions): GeneratedFile[] {
    // Exports must never carry raw secrets, including from legacy recordings.
    testCases = testCases.map(tc => sanitizeTestCase(tc, options.redactionConfig));
    const appEntry = JSON.stringify(options.appEntry
      ? appSpecifier(options.appEntry, options.outputDir ?? '.')
      : '../../src/app');
    const noiseFields = new Set(options.noiseConfig?.body_fields || []);
    const extraNoiseHeaders = new Set((options.noiseConfig?.headers || []).map(h => h.toLowerCase()));
    const smartMasking = options.noiseConfig?.smart_masking !== false;

    let code = `const request = require('supertest');\n`;

    const containers = options.containerConfigs || [];
    const hasMongo = containers.some(c => c.type === 'mongodb');
    
    if (hasMongo) {
      code += `const { MongoDBContainer } = require('@testcontainers/mongodb');\n`;
      code += `const mongoose = require('mongoose');\n`;
      code += `let mongoContainer;\n`;
    }

    if (testCases.some(tc => hasRedactedValue(tc.response.body))) code += MASK_HELPER;

    code += `let app;\n`;
    code += `let server;\n\n`;
    code += `describe('Vantage API Tests (sequential)', () => {\n`;

    if (hasMongo) {
      code += `  beforeAll(async () => {\n`;
      code += `    mongoContainer = await new MongoDBContainer("mongo:6.0").start();\n`;
      const mongoConfig = containers.find(c => c.type === 'mongodb')!;
      code += `    process.env.${mongoConfig.env_var} = mongoContainer.getConnectionString() + "/?directConnection=true";\n`;
      code += `    app = require(${appEntry});\n`;
      code += `    server = app.default || app;\n`;
      code += `  }, 60000);\n\n`;

      code += `  afterAll(async () => {\n`;
      code += `    await mongoose.disconnect();\n`;
      code += `    if (mongoContainer) await mongoContainer.stop();\n`;
      code += `  });\n\n`;
    } else {
      code += `  beforeAll(() => {\n`;
      code += `    app = require(${appEntry});\n`;
      code += `    server = app.default || app;\n`;
      code += `  });\n\n`;
    }

    for (const tc of testCases) {
      code += generateItBlock(tc, noiseFields, extraNoiseHeaders, smartMasking);
      code += `\n`;
    }

    code += `});\n`;

    const baseName = options.testSetName || 'vantage-tests';

    return [{
      filename: `${baseName}.test.cjs`,
      content: code,
    }];
  },
};
