import type { ContainerConfig, NoiseConfig, RedactionConfig, ReplayConfig, VantageConfig } from './config.js';

/** The config file cannot be used. The message is all the user needs, so it is shown without a stack. */
export class ConfigError extends Error {
  constructor(problems: string[]) {
    super(`Invalid .vantage/vantage.config.yaml:\n${problems.map(problem => `  - ${problem}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

type Shape =
  | 'number'
  | 'string'
  | 'boolean'
  | { oneOf: string[] }
  | { listOf: Shape }
  /** A mapping with keys of the user's choice. */
  | { mapOf: Shape }
  | { keys: Record<string, Shape>; required: string[] };

/** Every key of `T` has to be here, so a key added to the config cannot be reported as unknown. */
function section<T>(keys: Record<keyof T & string, Shape>, required: (keyof T & string)[] = []): Shape {
  return { keys, required };
}

const STRINGS: Shape = { listOf: 'string' };

const CONFIG = section<VantageConfig>({
  version: 'number',
  app_port: 'number',
  record_port: 'number',
  noise: section<NoiseConfig>({
    headers: STRINGS,
    body_fields: STRINGS,
    smart_masking: 'boolean',
    ignore_paths: STRINGS,
  }),
  redaction: section<RedactionConfig>({
    enabled: 'boolean',
    headers: STRINGS,
    body_fields: STRINGS,
    query_params: STRINGS,
    cookies: STRINGS,
  }),
  replay: section<ReplayConfig>({ secrets: { mapOf: 'string' } }),
  scripts: section<NonNullable<VantageConfig['scripts']>>({ pre_test: 'string', post_test: 'string' }),
  containers: {
    listOf: section<ContainerConfig>(
      { type: { oneOf: ['mongodb', 'postgresql'] }, image: 'string', seed: 'string', env_var: 'string' },
      ['type', 'env_var']
    ),
  },
});

function typeName(value: unknown): string {
  if (value === null) return 'nothing';
  if (Array.isArray(value)) return 'list';
  return typeof value === 'object' ? 'mapping' : typeof value;
}

function check(value: unknown, shape: Shape, path: string, problems: string[]): void {
  const at = path ? `${path}: ` : '';
  const expected = (what: string) => problems.push(`${at}expected ${what}, got ${typeName(value)}`);

  if (typeof shape === 'string') {
    if (typeof value !== shape) expected(`a ${shape}`);
  } else if ('oneOf' in shape) {
    if (typeof value !== 'string') expected(shape.oneOf.join(' or '));
    else if (!shape.oneOf.includes(value)) problems.push(`${at}expected ${shape.oneOf.join(' or ')}, got "${value}"`);
  } else if ('listOf' in shape) {
    if (!Array.isArray(value)) expected('a list');
    else value.forEach((item, i) => check(item, shape.listOf, `${path}[${i}]`, problems));
  } else if (typeName(value) !== 'mapping') {
    expected('a mapping');
  } else {
    const entries = Object.entries(value as object);
    const pathOf = (key: string) => (path ? `${path}.${key}` : key);
    for (const [key, item] of entries) {
      const known = 'mapOf' in shape || Object.hasOwn(shape.keys, key);
      if (!known) problems.push(`${pathOf(key)}: unknown key (known here: ${Object.keys(shape.keys).join(', ')})`);
      // A key with nothing after it is an omitted one.
      else if (item !== null) check(item, 'mapOf' in shape ? shape.mapOf : shape.keys[key], pathOf(key), problems);
    }
    if ('mapOf' in shape) return;
    for (const key of shape.required) {
      if (!entries.some(([name, item]) => name === key && item !== null)) problems.push(`${pathOf(key)}: required, but missing`);
    }
  }
}

/** Throws a ConfigError that names every unknown key, wrong type and missing field of the parsed file. */
export function validateConfig(parsed: unknown): asserts parsed is Partial<VantageConfig> {
  const problems: string[] = [];
  check(parsed, CONFIG, '', problems);
  if (problems.length > 0) throw new ConfigError(problems);
}
