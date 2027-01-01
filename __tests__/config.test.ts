import fs from 'fs';
import path from 'path';
import yaml from 'yaml';
import { mergeConfig, parseConfig } from '../src/engine/config';

describe('mergeConfig', () => {
  it('uses the documented defaults for an empty configuration', () => {
    const config = mergeConfig({});

    expect(config.version).toBe(1);
    expect(config.app_port).toBe(3000);
    expect(config.record_port).toBe(6789);
    expect(config.redaction?.enabled).toBe(true);
    expect(config.noise?.smart_masking).toBe(true);
  });

  it('preserves explicitly configured version and ports', () => {
    const config = mergeConfig({ version: 7, app_port: 8080, record_port: 6790 });

    expect(config.version).toBe(7);
    expect(config.app_port).toBe(8080);
    expect(config.record_port).toBe(6790);
  });

  it('preserves explicit opt-outs and empty arrays', () => {
    const config = mergeConfig({
      redaction: { enabled: false, headers: [], body_fields: [], query_params: [], cookies: [] },
      noise: { headers: [], body_fields: [], smart_masking: false, ignore_paths: [] },
    });

    expect(config.redaction).toEqual({ enabled: false, headers: [], body_fields: [], query_params: [], cookies: [] });
    expect(config.noise).toEqual({ headers: [], body_fields: [], smart_masking: false, ignore_paths: [] });
  });

  it('merges partial noise and redaction settings with the remaining defaults', () => {
    const config = mergeConfig({
      noise: { headers: ['X-Trace-Id'], body_fields: ['request_id'], ignore_paths: ['/health'] },
      redaction: { headers: ['X-Internal-Token'] },
    });

    expect(config.noise).toEqual({
      headers: ['X-Trace-Id'],
      body_fields: ['request_id'],
      smart_masking: true,
      ignore_paths: ['/health'],
    });
    expect(config.redaction).toEqual({
      enabled: true,
      headers: ['X-Internal-Token'],
      body_fields: undefined,
      query_params: undefined,
      cookies: undefined,
    });
  });

  it('passes replay secrets, scripts, and containers through unchanged', () => {
    const replaySecrets = { 'headers.authorization': 'AUTH_TOKEN' };
    const scripts = { pre_test: 'npm run seed', post_test: 'npm run cleanup' };
    const containers = [{ type: 'postgresql' as const, image: 'postgres:16', seed: 'seed.sql', env_var: 'DATABASE_URL' }];

    const config = mergeConfig({ replay: { secrets: replaySecrets }, scripts, containers });

    expect(config.replay?.secrets).toEqual(replaySecrets);
    expect(config.scripts).toEqual(scripts);
    expect(config.containers).toEqual(containers);
  });

  it('does not mutate the input configuration', () => {
    const input: Parameters<typeof mergeConfig>[0] = {
      version: 2,
      app_port: 4000,
      noise: { headers: ['X-Trace-Id'], body_fields: ['request_id'], ignore_paths: [] },
      redaction: { enabled: false, cookies: [] },
      replay: { secrets: { 'headers.authorization': 'AUTH_TOKEN' } },
      scripts: { pre_test: 'npm run seed', post_test: 'npm run cleanup' },
      containers: [{ type: 'postgresql', env_var: 'DATABASE_URL' }],
    };
    const before = JSON.parse(JSON.stringify(input));

    mergeConfig(input);

    expect(input).toEqual(before);
  });

  it('preserves custom noise ignore paths', () => {
    const config = mergeConfig({ noise: { headers: [], body_fields: [], ignore_paths: ['/health', '/assets/'] } });
    expect(config.noise?.ignore_paths).toEqual(['/health', '/assets/']);
  });

  it('uses default noise ignore paths when none are configured', () => {
    const config = mergeConfig({});
    expect(config.noise?.ignore_paths).toContain('/_next/');
    expect(config.noise?.ignore_paths).toContain('.js');
  });

  it('allows explicitly disabling all ignored paths', () => {
    const config = mergeConfig({ noise: { headers: [], body_fields: [], ignore_paths: [] } });
    expect(config.noise?.ignore_paths).toEqual([]);
  });
});

describe('parseConfig', () => {
  const problems = (content: string) => {
    try {
      parseConfig(content);
    } catch (e: any) {
      const [title, ...lines] = e.message.split('\n');
      expect(title).toBe('Invalid .vantage/vantage.config.yaml:');
      return lines;
    }
    return [];
  };

  it.each([
    ['app_prot: 3000', '  - app_prot: unknown key (known here: version, app_port, record_port, noise, redaction, replay, scripts, containers)'],
    ['noise: { body_field: [id] }', '  - noise.body_field: unknown key (known here: headers, body_fields, smart_masking, ignore_paths)'],
    ['constructor: 1', '  - constructor: unknown key (known here: version, app_port, record_port, noise, redaction, replay, scripts, containers)'],
    ['containers: [{ type: postgresql, env_var: DB, images: x }]', '  - containers[0].images: unknown key (known here: type, image, seed, env_var)'],
  ])('names the unknown key in %s', (content, problem) => {
    expect(problems(content)).toEqual([problem]);
  });

  it.each([
    ['version: one', 'version: expected a number, got string'],
    ['app_port: "three thousand"', 'app_port: expected a number, got string'],
    ['record_port: [6789]', 'record_port: expected a number, got list'],
    ['noise: Date', 'noise: expected a mapping, got string'],
    ['noise: { headers: Date }', 'noise.headers: expected a list, got string'],
    ['noise: { body_fields: created_at }', 'noise.body_fields: expected a list, got string'],
    ['noise: { body_fields: [id, 7] }', 'noise.body_fields[1]: expected a string, got number'],
    ['noise: { smart_masking: "false" }', 'noise.smart_masking: expected a boolean, got string'],
    ['noise: { ignore_paths: { a: b } }', 'noise.ignore_paths: expected a list, got mapping'],
    ['redaction: { enabled: 0 }', 'redaction.enabled: expected a boolean, got number'],
    ...['headers', 'body_fields', 'query_params', 'cookies'].map(key => [`redaction: { ${key}: otp }`, `redaction.${key}: expected a list, got string`]),
    ['replay: { secrets: [TOKEN] }', 'replay.secrets: expected a mapping, got list'],
    ['replay: { secrets: { headers: { authorization: TOKEN } } }', 'replay.secrets.headers: expected a string, got mapping'],
    ['scripts: { pre_test: true }', 'scripts.pre_test: expected a string, got boolean'],
    ['containers: { type: mongodb, env_var: DB }', 'containers: expected a list, got mapping'],
    ['containers: [{ type: mysql, env_var: DB }]', 'containers[0].type: expected mongodb or postgresql, got "mysql"'],
  ])('names the key, the expected and the actual type in %s', (content, problem) => {
    expect(problems(content)).toEqual([`  - ${problem}`]);
  });

  it('names a missing required field', () => {
    expect(problems('containers: [{ type: mongodb }, { env_var: DB }]')).toEqual([
      '  - containers[0].env_var: required, but missing',
      '  - containers[1].type: required, but missing',
    ]);
  });

  it('lists every problem at once', () => {
    expect(problems('app_port: x\nnoise: { body_field: [id], headers: Date }')).toHaveLength(3);
  });

  it.each([['- a list', 'list'], ['just text', 'string'], ['false', 'boolean']])('refuses %j, which is no mapping', (content, type) => {
    expect(problems(content)).toEqual([`  - expected a mapping, got ${type}`]);
  });

  it('refuses a file that is not YAML', () => {
    expect(problems('noise: [')[0]).toMatch(/^ {2}- .* at line 1/);
  });

  it.each([[''], ['# nothing yet\n'], ['noise:\nredaction:\napp_port:\ncontainers:\n'], ['noise: { headers: , smart_masking: }']])('fills %j with the defaults', content => {
    const { containers, ...config } = parseConfig(content);
    expect(config).toEqual(mergeConfig({}));
    expect(containers).toBeUndefined();
  });

  it('keeps what a partial config sets and fills in the rest', () => {
    const config = parseConfig('app_port: 8080\nnoise: { body_fields: [id] }\nreplay: { secrets: { headers.cookie.session: SESSION } }');
    expect(config.app_port).toBe(8080);
    expect(config.record_port).toBe(6789);
    expect(config.noise).toEqual({ ...mergeConfig({}).noise, body_fields: ['id'] });
    expect(config.replay?.secrets).toEqual({ 'headers.cookie.session': 'SESSION' });
    expect(config.redaction?.enabled).toBe(true);
  });

  it('loads the config files of this repository and the defaults it writes', () => {
    const root = path.join(__dirname, '..');
    for (const file of ['.vantage', 'examples/fastapi/.vantage']) {
      expect(problems(fs.readFileSync(path.join(root, file, 'vantage.config.yaml'), 'utf8'))).toEqual([]);
    }
    expect(problems(fs.readFileSync(path.join(root, 'examples/vantage.config.example.yaml'), 'utf8'))).toEqual([]);
    const { noise, redaction, version, app_port, record_port } = mergeConfig({});
    expect(problems(yaml.stringify({ version, app_port, record_port, redaction: { enabled: redaction!.enabled }, noise }))).toEqual([]);
  });
});
