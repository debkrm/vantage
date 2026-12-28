import type { RedactionConfig } from './redaction.js';
import type { ReplayConfig } from './replaySecrets.js';

export type { RedactionConfig, ReplayConfig };
import fs from 'fs';
import path from 'path';
import yaml from 'yaml';
import { ConfigError, validateConfig } from './configValidation.js';

const VANTAGE_DIR = path.join(process.cwd(), '.vantage');
const CONFIG_PATH = path.join(VANTAGE_DIR, 'vantage.config.yaml');

export interface ContainerConfig {
  type: 'mongodb' | 'postgresql';
  image?: string;
  seed?: string;
  env_var: string;
}

export interface NoiseConfig {
  headers: string[];
  body_fields: string[];
  smart_masking?: boolean;
  ignore_paths?: string[];
}

export interface VantageConfig {
  version: number;
  app_port?: number;
  record_port?: number;
  noise?: NoiseConfig;
  redaction?: RedactionConfig;
  replay?: ReplayConfig;
  scripts?: {
    pre_test?: string;
    post_test?: string;
  };
  containers?: ContainerConfig[];
}

const DEFAULT_CONFIG: VantageConfig = {
  version: 1,
  app_port: 3000,
  record_port: 6789,
  redaction: {
    enabled: true,
  },
  noise: {
    headers: ['Date', 'ETag', 'X-Request-Id', 'Content-Length', 'Access-Control-Allow-Origin', 'Vary'],
    body_fields: [],
    smart_masking: true,
    ignore_paths: ['/_next/', '/__vite_ping', '.ico', '.css', '.js', '.png', '.jpg', '.jpeg', '.svg', '.woff2'],
  },
};

export function mergeConfig(parsed: Partial<VantageConfig>): VantageConfig {
  return {
    ...DEFAULT_CONFIG,
    ...parsed,
    redaction: {
      enabled: parsed.redaction?.enabled ?? DEFAULT_CONFIG.redaction!.enabled,
      headers: parsed.redaction?.headers,
      body_fields: parsed.redaction?.body_fields,
      query_params: parsed.redaction?.query_params,
      cookies: parsed.redaction?.cookies,
    },
    replay: {
      secrets: parsed.replay?.secrets,
    },
    noise: {
      headers: parsed.noise?.headers ?? DEFAULT_CONFIG.noise!.headers,
      body_fields: parsed.noise?.body_fields ?? DEFAULT_CONFIG.noise!.body_fields,
      smart_masking: parsed.noise?.smart_masking ?? DEFAULT_CONFIG.noise!.smart_masking,
      ignore_paths: parsed.noise?.ignore_paths ?? DEFAULT_CONFIG.noise!.ignore_paths,
    },
  };
}

/**
 * Read the text of a config file. Throws a ConfigError that lists what is wrong with it.
 * A file or a key with nothing in it counts as omitted, so the defaults fill it in.
 */
export function parseConfig(content: string): VantageConfig {
  let parsed: unknown;
  try {
    parsed = yaml.parse(content) ?? {};
  } catch (e: any) {
    throw new ConfigError([e.message.trimEnd()]);
  }
  validateConfig(parsed);
  return mergeConfig(Object.fromEntries(Object.entries(parsed).filter(([, value]) => value !== null)));
}

/**
 * Load the config file. Creates it with defaults if it doesn't exist.
 */
export function loadConfig(): VantageConfig {
  if (!fs.existsSync(VANTAGE_DIR)) {
    fs.mkdirSync(VANTAGE_DIR, { recursive: true });
  }

  if (!fs.existsSync(CONFIG_PATH)) {
    const yamlStr = yaml.stringify(DEFAULT_CONFIG);
    fs.writeFileSync(CONFIG_PATH, yamlStr, 'utf8');
    return { ...DEFAULT_CONFIG };
  }

  return parseConfig(fs.readFileSync(CONFIG_PATH, 'utf8'));
}
