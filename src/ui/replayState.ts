export type ReplayState = 'running' | 'success' | 'fail' | 'unable';

export interface ReplayBanner {
  state: ReplayState;
  icon: string;
  title: string;
  subtitle: string;
  color: string;
}

/**
 * The one place that decides what the replay banner claims.
 * A run that never produced results (no test set, missing secret,
 * app/container/script failure) is 'unable', never a green success.
 */
export function replayBanner(input: {
  state: ReplayState;
  passed: number;
  failed: number;
  watchMode?: boolean;
  unableReason?: string;
}): ReplayBanner {
  const watching = input.watchMode ? ' · WATCHING' : '';
  switch (input.state) {
    case 'running':
      return {
        state: 'running',
        icon: '▶',
        title: `REPLAY RUNNING${watching}`,
        subtitle: 'recorded traffic against your app',
        color: 'cyan',
      };
    case 'success':
      return {
        state: 'success',
        icon: '✓',
        title: `REPLAY PASSED${watching}`,
        subtitle: `${input.passed} passed · ${input.failed} failed`,
        color: 'green',
      };
    case 'fail':
      return {
        state: 'fail',
        icon: '✗',
        title: `REPLAY FAILED${watching}`,
        subtitle: `${input.passed} passed · ${input.failed} failed`,
        color: 'red',
      };
    case 'unable':
      return {
        state: 'unable',
        icon: '⚠',
        title: `REPLAY UNABLE TO RUN${watching}`,
        subtitle: input.unableReason || 'see the error below',
        color: 'yellow',
      };
  }
}

export function replayOutcomeState(passed: number, failed: number): ReplayState {
  return failed > 0 ? 'fail' : 'success';
}
