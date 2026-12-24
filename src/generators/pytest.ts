import { TestCase } from '../engine/storage.js';
import { sanitizeTestCase } from '../engine/redaction.js';
import { isAutoMaskedString, matchesNoiseField } from '../engine/noiseFilter.js';
import { TestGenerator, GeneratedFile, GeneratorOptions } from './base.js';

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

function toPythonDict(obj: any, indent: number = 4): string {
  const json = JSON.stringify(obj, null, indent);
  return json
    .replace(/: true/g, ': True')
    .replace(/: false/g, ': False')
    .replace(/: null/g, ': None');
}

function pythonMatcherFor(value: unknown): string {
  if (typeof value === 'number') return 'ANY_NUM';
  if (typeof value === 'boolean') return 'ANY_BOOL';
  if (Array.isArray(value)) return 'ANY_LIST';
  if (value && typeof value === 'object') return 'ANY_DICT';
  return 'ANY_STR';
}

function toPythonDictWithNoise(
  obj: any,
  noiseFields: Set<string>,
  smartMasking: boolean,
  indent: number = 4
): { code: string; usedMatcher: boolean } {
  if (obj === null || obj === undefined) return { code: 'None', usedMatcher: false };
  if (typeof obj === 'string' && smartMasking && isAutoMaskedString(obj)) {
    return { code: 'ANY_STR', usedMatcher: true };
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
          o[i] = addPlaceholder('ANY_STR');
        } else if (item && typeof item === 'object') {
          walk(item, parentPath);
        }
      }
      return;
    }
    for (const key of Object.keys(o)) {
      const val = o[key];
      const fieldPath = parentPath ? `${parentPath}.${key}` : key;
      if (matchesNoiseField(fieldPath, key, noiseFields) && val !== null) {
        o[key] = addPlaceholder(pythonMatcherFor(val));
      } else if (typeof val === 'string' && smartMasking && isAutoMaskedString(val)) {
        o[key] = addPlaceholder('ANY_STR');
      } else if (val && typeof val === 'object') {
        walk(val, fieldPath);
      }
    }
  }

  walk(placeholderObj, '');

  let jsonStr = toPythonDict(placeholderObj, indent);

  for (const [pKey, code] of placeholders.entries()) {
    jsonStr = jsonStr.replace(`"${pKey}"`, code);
  }

  return { code: jsonStr, usedMatcher: placeholders.size > 0 };
}

function generateTestFunc(
  tc: TestCase,
  noiseFields: Set<string>,
  extraNoiseHeaders: Set<string>,
  smartMasking: boolean
): { code: string; usedMatcher: boolean } {
  const method = tc.request.method.toLowerCase();
  const path = tc.request.path;
  const headers = filterHeaders(tc.request.headers || {}, extraNoiseHeaders);
  const hasBody = tc.request.body && Object.keys(tc.request.body).length > 0;
  const hasHeaders = Object.keys(headers).length > 0;
  const funcName = tc.id.replace(/-/g, '_');

  let code = `\ndef test_${funcName}():\n`;
  code += `    """${tc.request.method} ${path} — recorded by Vantage"""\n`;

  const args: string[] = [`f"{BASE_URL}${path}"`];

  if (hasHeaders) {
    args.push(`headers=${toPythonDict(headers)}`);
  }

  if (hasBody) {
    args.push(`json=${toPythonDict(tc.request.body)}`);
  }

  if (args.length === 1) {
    code += `    response = httpx.${method}(${args[0]})\n`;
  } else {
    code += `    response = httpx.${method}(\n`;
    for (const arg of args) {
      code += `        ${arg},\n`;
    }
    code += `    )\n`;
  }

  code += `\n`;
  code += `    assert response.status_code == ${tc.response.status}\n`;

  let usedMatcher = false;
  if (tc.response.body !== null && tc.response.body !== undefined && tc.response.status !== 204) {
    const rendered = toPythonDictWithNoise(tc.response.body, noiseFields, smartMasking);
    usedMatcher = rendered.usedMatcher;
    code += `    assert response.json() == ${rendered.code}\n`;
  }

  return { code, usedMatcher };
}

export const pytestGenerator: TestGenerator = {
  generate(testCases: TestCase[], options: GeneratorOptions): GeneratedFile[] {
    // Exports must never carry raw secrets, including from legacy recordings.
    testCases = testCases.map(tc => sanitizeTestCase(tc, options.redactionConfig));
    const baseUrl = options.targetUrl || 'http://localhost:3000';
    const noiseFields = new Set(options.noiseConfig?.body_fields || []);
    const extraNoiseHeaders = new Set((options.noiseConfig?.headers || []).map(h => h.toLowerCase()));
    const smartMasking = options.noiseConfig?.smart_masking !== false;

    let bodyCode = '';
    let usedAnyMatcher = false;
    for (const tc of testCases) {
      const rendered = generateTestFunc(tc, noiseFields, extraNoiseHeaders, smartMasking);
      bodyCode += rendered.code;
      if (rendered.usedMatcher) usedAnyMatcher = true;
    }

    // Single file with all tests in sequence — preserves state across requests
    let code = `"""Vantage API Tests — run against a live server (sequential)"""\nimport httpx\n\n`;

    // Inject the AnyType helpers whenever any noise field or smart mask matcher is used
    if (noiseFields.size > 0 || usedAnyMatcher) {
      code += `class _AnyType:\n`;
      code += `    def __init__(self, t):\n`;
      code += `        self.t = t\n`;
      code += `    def __eq__(self, other):\n`;
      code += `        return isinstance(other, self.t)\n\n`;
      code += `ANY_STR = _AnyType(str)\n`;
      code += `ANY_NUM = _AnyType((int, float))\n`;
      code += `ANY_BOOL = _AnyType(bool)\n`;
      code += `ANY_LIST = _AnyType(list)\n`;
      code += `ANY_DICT = _AnyType(dict)\n\n`;
    }

    code += `BASE_URL = "${baseUrl}"\n`;
    code += bodyCode;
    code += `\n`;

    const baseName = options.testSetName ? options.testSetName.replace(/-/g, '_') : 'vantage';

    return [{
      filename: `test_${baseName}.py`,
      content: code,
    }];
  },
};
