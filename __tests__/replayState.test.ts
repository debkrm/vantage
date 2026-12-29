import { replayBanner, replayOutcomeState } from '../src/ui/replayState';

describe('replayBanner explicit states', () => {
  it('running is cyan and does not claim a result', () => {
    const b = replayBanner({ state: 'running', passed: 0, failed: 0 });
    expect(b.state).toBe('running');
    expect(b.title).toContain('RUNNING');
    expect(b.color).toBe('cyan');
  });

  it('success only when the run finished with no failures', () => {
    const b = replayBanner({ state: replayOutcomeState(5, 0), passed: 5, failed: 0 });
    expect(b.state).toBe('success');
    expect(b.title).toContain('PASSED');
    expect(b.color).toBe('green');
    expect(b.subtitle).toBe('5 passed · 0 failed');
  });

  it('any failure is an explicit fail state', () => {
    const b = replayBanner({ state: replayOutcomeState(4, 1), passed: 4, failed: 1 });
    expect(b.state).toBe('fail');
    expect(b.title).toContain('FAILED');
    expect(b.color).toBe('red');
  });

  it('unable to run is yellow, carries the reason, never green', () => {
    const b = replayBanner({
      state: 'unable',
      passed: 0,
      failed: 0,
      unableReason: 'No test sets found. Run "vantage record" first.',
    });
    expect(b.state).toBe('unable');
    expect(b.title).toContain('UNABLE TO RUN');
    expect(b.color).toBe('yellow');
    expect(b.subtitle).toContain('No test sets found');
  });

  it('watch mode keeps the explicit state and adds WATCHING', () => {
    for (const state of ['running', 'success', 'fail', 'unable'] as const) {
      const b = replayBanner({ state, passed: 1, failed: state === 'fail' ? 1 : 0, watchMode: true });
      expect(b.title).toContain('WATCHING');
      expect(b.state).toBe(state);
    }
  });
});
