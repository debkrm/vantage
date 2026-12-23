import { mergeConfig } from '../src/engine/config';

describe('mergeConfig', () => {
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
