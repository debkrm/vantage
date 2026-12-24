import { TestCase } from '../engine/storage.js';

import { NoiseConfig } from '../engine/noiseFilter.js';

import { ContainerConfig } from '../engine/config.js';
import { RedactionConfig } from '../engine/redaction.js';

export interface GeneratorOptions {
  appEntry?: string;   // Jest only: app path from the working directory
  outputDir?: string;  // Directory containing the generated file
  targetUrl?: string;  // Pytest: base URL (default http://localhost:3000)
  testSetName?: string; // e.g. "test-set-3"
  noiseConfig?: NoiseConfig; // Config to filter dynamic fields in generated code
  containerConfigs?: ContainerConfig[]; // Containers to spin up inside the generated tests
  redactionConfig?: RedactionConfig; // Custom redaction rules, applied to legacy recordings at export
}

export interface GeneratedFile {
  filename: string;
  content: string;
}

export interface TestGenerator {
  generate(testCases: TestCase[], options: GeneratorOptions): GeneratedFile[];
}
