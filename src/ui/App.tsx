import React, { useState, useEffect, useRef } from 'react';
import { Box, Text } from 'ink';
import { spawn, execSync, ChildProcess } from 'child_process';
import { startRecordServer } from '../engine/recordServer.js';
import {
  loadTestCases,
  listTestSets,
  getNextTestSetIndex,
  createTestSet,
  saveTestReport,
  TestCase,
} from '../engine/storage.js';
import { loadConfig, VantageConfig } from '../engine/config.js';
import { runTest, TestResult } from '../engine/replayEngine.js';
import { validateReplaySecrets } from '../engine/replaySecrets.js';
import { NoiseConfig } from '../engine/noiseFilter.js';
import { jestGenerator } from '../generators/jest.js';
import { pytestGenerator } from '../generators/pytest.js';
import path from 'path';
import fs from 'fs';
import * as diff from 'diff';
import { startContainers, stopContainers, ContainerState } from '../engine/containers.js';
import { saveJUnitReport } from '../engine/junitWriter.js';
import { exitWithError, isListening, startTargetApp, TargetAppError } from '../engine/targetApp.js';
import { VANTAGE_VERSION } from '../version.js';
import { replayBanner, replayOutcomeState, ReplayState } from './replayState.js';

const LOGO_LINES = [
  " _    __            __                  ",
  "| |  / /___ _____  / /_____ _____ ____  ",
  "| | / / __ `/ __ \\/ __/ __ `/ __ `/ _ \\ ",
  "| |/ / /_/ / / / / /_/ /_/ / /_/ /  __/ ",
  "|___/\\__,_/_/ /_/\\__/\\__,_/\\__, /\\___/  ",
  "                          /____/        "
];

const GRADIENT = [
  '#00FFFF',
  '#00E5FF',
  '#00CCFF',
  '#00B2FF',
  '#0099FF',
  '#007FFF'
];

function Header() {
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Box flexDirection="column" paddingBottom={0}>
        {LOGO_LINES.map((line, i) => (
          <Text key={i} color={GRADIENT[i]} bold>{line}</Text>
        ))}
      </Box>
      <Box marginTop={1} marginLeft={1}>
        <Text color="#007FFF" dimColor>v{VANTAGE_VERSION}</Text>
        <Text dimColor>  ·  record real traffic, replay it as tests</Text>
      </Box>
    </Box>
  );
}

function ModeBanner({ icon, title, subtitle, hint, color }: {
  icon: string;
  title: string;
  subtitle: string;
  hint: string;
  color: string;
}) {
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={color} paddingX={1} marginBottom={1}>
      <Box>
        <Text color={color} bold>{icon} {title}</Text>
        <Text dimColor>  {subtitle}</Text>
      </Box>
      <Text dimColor>{hint}</Text>
    </Box>
  );
}

function LogItem({ text }: { text: string }) {
  let type = 'INFO';
  let typeColor = 'cyan';
  let cleanText = text;

  if (text.startsWith('[RECORDED]')) {
    type = 'SUCCESS';
    typeColor = 'green';
    cleanText = text.replace('[RECORDED] ', '');
  } else if (text.startsWith('[ERROR]')) {
    type = 'ERROR';
    typeColor = 'red';
    cleanText = text.replace('[ERROR] ', '');
  } else if (text.startsWith('\\n[WATCH') || text.startsWith('[WATCH')) {
    type = 'WATCH';
    typeColor = 'yellow';
    cleanText = text.replace(/\\n?\[WATCH(ING)?\]\s*/, '');
  } else if (text.startsWith('  Running:')) {
    type = 'TEST';
    typeColor = 'blue';
  } else if (text.startsWith('Report saved')) {
    type = 'SUCCESS';
    typeColor = 'green';
  }

  // Handle newlines in the original string (like \\n[WATCH])
  const showNewline = text.startsWith('\\n');

  return (
    <Box flexDirection="column">
      {showNewline && <Text> </Text>}
      <Box>
        <Text color="#00CCFF">⚡ Vantage: </Text>
        <Text color={typeColor} bold>{type.padEnd(8)}</Text>
        <Text color={type === 'ERROR' ? 'red' : 'white'}>{cleanText}</Text>
      </Box>
    </Box>
  );
}

function FailureTable({ res }: { res: TestResult }) {
  return (
    <Box flexDirection="column" marginTop={1} marginBottom={1}>
      <Text dimColor>--------------------------------------------------------------------</Text>
      <Box flexDirection="column" borderStyle="single" borderColor="gray" marginY={1}>
        <Box justifyContent="center" paddingBottom={1}>
          <Text bold color="white">{res.testId.toUpperCase()}</Text>
        </Box>
        <Box flexDirection="column">
          <Box>
            <Box width="50%" justifyContent="center"><Text dimColor>EXPECT STATUS</Text></Box>
            <Box width="50%" justifyContent="center" borderStyle="single" borderTop={false} borderBottom={false} borderRight={false} borderColor="gray"><Text dimColor>ACTUAL STATUS</Text></Box>
          </Box>
          <Box borderStyle="single" borderTop borderBottom={false} borderLeft={false} borderRight={false} borderColor="gray">
            <Box width="50%" justifyContent="center"><Text color="green">{res.expectedStatus}</Text></Box>
            <Box width="50%" justifyContent="center" borderStyle="single" borderTop={false} borderBottom={false} borderRight={false} borderColor="gray"><Text color="red">{res.actualStatus}</Text></Box>
          </Box>
        </Box>

        {res.headerDiffs && res.headerDiffs.some((d: diff.Change) => d.added || d.removed) && (
          <Box flexDirection="column" borderStyle="single" borderTop borderBottom={false} borderLeft={false} borderRight={false} borderColor="gray" paddingTop={1}>
            <Box justifyContent="center" marginBottom={1}><Text dimColor>HEADER DIFFS</Text></Box>
            <Box flexDirection="column" paddingX={2}>
              {res.headerDiffs.map((d: diff.Change, j: number) => {
                if (d.added) return <Text key={`h${j}`} color="green">+{d.value.trim()}</Text>;
                if (d.removed) return <Text key={`h${j}`} color="red">-{d.value.trim()}</Text>;
                return <Text key={`h${j}`} dimColor>{d.value.trim()}</Text>;
              })}
            </Box>
          </Box>
        )}

        {res.bodyDiffs && res.bodyDiffs.some((d: diff.Change) => d.added || d.removed) && (
          <Box flexDirection="column" borderStyle="single" borderTop borderBottom={false} borderLeft={false} borderRight={false} borderColor="gray" paddingTop={1}>
            <Box justifyContent="center" marginBottom={1}><Text dimColor>BODY DIFFS</Text></Box>
            <Box flexDirection="column" paddingX={2}>
              {res.bodyDiffs.map((d: diff.Change, j: number) => {
                if (d.added) return <Text key={j} color="green">+{d.value.trimEnd()}</Text>;
                if (d.removed) return <Text key={j} color="red">-{d.value.trimEnd()}</Text>;
                return <Text key={j} dimColor>{d.value.trimEnd()}</Text>;
              })}
            </Box>
          </Box>
        )}
      </Box>
    </Box>
  );
}

function TestrunSummary({ testSet, total, passed, failed, timeTakenMs }: any) {
  const allPassed = failed === 0;
  const color = allPassed ? 'green' : 'red';
  return (
    <Box flexDirection="column" alignSelf="flex-start" borderStyle="round" borderColor={color} paddingX={1} marginTop={1} marginBottom={1}>
      <Text color={color} bold>{allPassed ? '✓ ALL TESTS PASSED' : '✗ TESTS FAILED'}<Text dimColor>  ·  test-set: {testSet}</Text></Text>
      <Box marginTop={1}>
        <Text dimColor>Total </Text><Text bold>{total}</Text>
        <Text dimColor>   Passed </Text><Text color="green" bold>{passed}</Text>
        <Text dimColor>   Failed </Text><Text color={failed > 0 ? 'red' : 'green'} bold>{failed}</Text>
        <Text dimColor>   Time </Text><Text bold>{(timeTakenMs / 1000).toFixed(2)}s</Text>
      </Box>
    </Box>
  );
}

interface AppProps {
  mode: 'record' | 'test' | 'list' | 'export';
  targetUrl?: string;
  recordPort?: number;
  delay: number;
  testSet?: string;
  exportFormat?: 'jest' | 'pytest';
  appEntry?: string;
  outDir?: string;
  appCommand?: string;
  proxyPort?: number;
  ciMode?: boolean;
  watchMode?: boolean;
}

function spawnApp(command: string, mode: 'record' | 'test', extraEnv?: Record<string, string>): ChildProcess {
  const child = spawn(command, {
    shell: true,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...process.env,
      VANTAGE_MODE: mode,
      ...(extraEnv || {}),
    },
  });
  process.on('exit', () => killApp(child));
  process.on('SIGINT', () => {
    killApp(child);
    process.exit(0);
  });
  return child;
}

function killApp(child?: ChildProcess) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      execSync(`taskkill /pid ${child.pid} /f /t`, { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  } catch (e) {
    // ignore
  }
}

export const App = ({
  mode,
  targetUrl,
  recordPort,
  delay,
  testSet,
  exportFormat,
  appEntry,
  outDir,
  appCommand,
  proxyPort,
  ciMode,
  watchMode,
}: AppProps) => {
  const [logs, setLogs] = useState<string[]>([]);
  const [testResults, setTestResults] = useState<TestResult[]>([]);
  const [isRunningTests, setIsRunningTests] = useState(false);
  const [replayState, setReplayState] = useState<ReplayState>('running');
  const [unableReason, setUnableReason] = useState<string | undefined>(undefined);
  const runningRef = useRef(false);
  const [testSets, setTestSets] = useState<{ index: number; dir: string; testCount: number }[]>([]);

  useEffect(() => {
    let config: VantageConfig;
    try {
      config = loadConfig();
    } catch (e: any) {
      exitWithError(e);
    }

    if (mode === 'record') {
      const nextIndex = getNextTestSetIndex();
      const testSetDir = createTestSet(nextIndex);
      const port = recordPort ?? config.record_port ?? 6789;

      setLogs(prev => [
        ...prev,
        ...(config.redaction?.enabled === false
          ? ['WARNING: Recording redaction is disabled (redaction.enabled: false). Recorded requests and responses may contain credentials.']
          : []),
        `Config loaded (app_port: ${config.app_port}, record_port: ${port})`,
        `Created test-set-${nextIndex}`,
        `Record server listening on port ${port}...`,
        appCommand ? `Spawning target app: ${appCommand}` : `Waiting for traffic from your app (add vantageMiddleware and set VANTAGE_MODE=record)`,
      ]);

      let recorded = false;
      const server = startRecordServer(port, testSetDir, config.app_port || 3000, proxyPort, (id, reqPath) => {
        recorded = true;
        setLogs(prev => [...prev, `[RECORDED] ${id}  ←  ${reqPath}`]);
      });

      let child: ChildProcess | undefined;
      let activeContainers: ContainerState[] = [];

      const startEnv = async () => {
        try {
          if (config.containers && config.containers.length > 0) {
            setLogs(prev => [...prev, `Starting ${config.containers!.length} ephemeral containers...`]);
            activeContainers = await startContainers(config.containers!);
          }
          const extraEnv: Record<string, string> = { VANTAGE_RECORD_PORT: String(port) };
          for (const c of activeContainers) extraEnv[c.envVar] = c.connectionString;
          
          if (appCommand) {
            const appUrl = `http://localhost:${proxyPort || config.app_port || 3000}`;
            await startTargetApp(appCommand, appUrl, () => (child = spawnApp(appCommand, 'record', extraEnv)), async portWasTaken => {
              // On a port that was taken before, an answer says nothing about this app.
              while (!recorded && (portWasTaken || !(await isListening(appUrl)))) {
                await new Promise(resolve => setTimeout(resolve, 250).unref());
              }
            });
          }
        } catch (e: any) {
          if (e instanceof TargetAppError) {
            if (activeContainers.length > 0) await stopContainers(activeContainers);
            exitWithError(e);
          }
          setLogs(prev => [...prev, `[ERROR] Failed to start containers: ${e.message}`]);
        }
      };

      startEnv();

      return () => {
        server.close();
        if (child) killApp(child);
        if (activeContainers.length > 0) stopContainers(activeContainers);
      };
    }

    if (mode === 'test') {
      // The replay cannot begin. With --ci nothing of the log is shown, so the reason goes to the console.
      const cannotReplay = (reason: string) => {
        if (ciMode) exitWithError(new Error(reason));
        setReplayState('unable');
        setUnableReason(reason);
        setLogs(prev => [...prev, `[ERROR] ${reason}`]);
      };

      const sets = listTestSets();
      if (sets.length === 0) {
        cannotReplay('No test sets found. Run "vantage record" first.');
        return;
      }

      // Pick the requested test set, or the latest one
      let targetSet: typeof sets[0];
      if (testSet) {
        const match = testSet.match(/^test-set-(\d+)$/);
        const found = match ? sets.find(s => s.index === parseInt(match[1], 10)) : undefined;
        if (!found) {
          cannotReplay(`Test set "${testSet}" not found.`);
          return;
        }
        targetSet = found;
      } else {
        targetSet = sets[sets.length - 1];
      }

      const cases = loadTestCases(targetSet.dir);
      if (cases.length === 0) {
        cannotReplay(`No test cases in test-set-${targetSet.index}.`);
        return;
      }

      const finalTargetUrl = targetUrl || `http://localhost:${config.app_port}`;
      const waitSeconds = delay > 0 ? delay : (appCommand ? 3 : 0);

      setLogs(prev => [
        ...prev,
        `Replaying test-set-${targetSet.index} (${cases.length} tests) against ${finalTargetUrl}`,
        appCommand ? `Spawning target app: ${appCommand}` : '',
      ].filter(Boolean));

      let child: ChildProcess | undefined;
      const noiseConfig: NoiseConfig = config.noise || { headers: [], body_fields: [] };

      // Fail before spawning anything or sending any request if a mapped
      // replay secret env var is missing.
      try {
        validateReplaySecrets(cases, config.replay);
      } catch (e: any) {
        if (ciMode) exitWithError(e);
        setReplayState('unable');
        setUnableReason(e.message);
        setLogs(prev => [...prev, `[ERROR] ${e.message}`]);
        return;
      }

      const runAll = async () => {
        runningRef.current = true;
        setIsRunningTests(true);
        setReplayState('running');
        setUnableReason(undefined);
        setTestResults([]);
        let activeContainers: ContainerState[] = [];
        let results: TestResult[] = [];
        let fatal: Error | undefined;
        try {
          if (config.containers && config.containers.length > 0) {
            setLogs(prev => [...prev, `Starting ${config.containers!.length} ephemeral containers (may take a few seconds)...`]);
            activeContainers = await startContainers(config.containers!);
          }

          const extraEnv: Record<string, string> = {};
          for (const c of activeContainers) extraEnv[c.envVar] = c.connectionString;

          if (config.scripts?.pre_test) {
            setLogs(prev => [...prev, `Running pre-test script: ${config.scripts!.pre_test}`]);
            execSync(config.scripts.pre_test, { stdio: 'inherit', env: { ...process.env, ...extraEnv } });
          }

          if (waitSeconds > 0) {
            setLogs(prev => [...prev, `Waiting ${waitSeconds}s for app to start...`]);
          }

          const wait = () => new Promise(resolve => setTimeout(resolve, waitSeconds * 1000));
          if (appCommand) {
            setIsRunningTests(true);
            await startTargetApp(appCommand, finalTargetUrl, () => (child = spawnApp(appCommand, 'test', extraEnv)), wait);
            if ((await isListening(finalTargetUrl)) === false) {
              throw new TargetAppError(`Target app did not become ready at ${finalTargetUrl} within ${waitSeconds}s: "${appCommand}"\nGive it more time with --delay, or check --target.`);
            }
          } else if (waitSeconds > 0) {
            await wait();
          }

          for (const tc of cases) {
            setLogs(prev => [...prev, `  Running: ${tc.id}`]);
            const res = await runTest(tc, finalTargetUrl, noiseConfig, config.redaction, config.replay);
            results.push(res);
          }
          setTestResults(results);
          setReplayState(replayOutcomeState(
            results.filter(r => r.passed).length,
            results.filter(r => !r.passed).length,
          ));
          const reportPath = saveTestReport(targetSet.index, results);
          setLogs(prev => [...prev, `Report saved to: ${path.relative(process.cwd(), reportPath)}`]);
        } catch (e: any) {
          setReplayState('unable');
          setUnableReason(e.message);
          // In watch mode the next change of a file may repair the app, so the session goes on.
          if (ciMode || (e instanceof TargetAppError && !watchMode)) fatal = e;
          else setLogs(prev => [...prev, `[ERROR] ${e.message}`]);
        } finally {
          runningRef.current = false;
          setIsRunningTests(false);
          if (child) killApp(child);
          if (config.scripts?.post_test) {
            setLogs(prev => [...prev, `Running post-test script: ${config.scripts!.post_test}`]);
            try {
              execSync(config.scripts.post_test, { stdio: 'inherit' });
            } catch (e: any) {
              setLogs(prev => [...prev, `[ERROR] Post-test script failed: ${e.message}`]);
            }
          }
          if (activeContainers.length > 0) {
            setLogs(prev => [...prev, `Stopping ephemeral containers...`]);
            await stopContainers(activeContainers);
          }

          if (fatal) exitWithError(fatal);
          if (ciMode) {
            const hasFailures = results.some(r => !r.passed);
            const reportDir = path.join(process.cwd(), '.vantage', 'reports');
            saveJUnitReport(targetSet.index, results, reportDir);
            
            console.log(`\n=== Vantage CI Report ===`);
            console.log(`Results: ${results.filter(r => r.passed).length} passed, ${results.filter(r => !r.passed).length} failed, ${results.length} total`);
            if (hasFailures) {
              console.log(`\n❌ Tests Failed.`);
              process.exit(1);
            } else {
              console.log(`\n✅ All Tests Passed.`);
              process.exit(0);
            }
          }
        }
      };

      runAll();

      let watcher: fs.FSWatcher | undefined;
      if (watchMode) {
        setLogs(prev => [...prev, `\n[WATCHING] Waiting for file changes to re-run tests...`]);
        let debounceTimer: NodeJS.Timeout;
        watcher = fs.watch(process.cwd(), { recursive: true }, (eventType, filename) => {
          if (filename && (filename.includes('.vantage') || filename.includes('node_modules') || filename.includes('__pycache__'))) {
            return;
          }
          clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            if (runningRef.current) return;
            setLogs(prev => [...prev, `\n[WATCH] File changed: ${filename}, restarting...`]);
            runAll();
          }, 500);
        });
      }

      return () => {
        killApp(child);
        if (watcher) watcher.close();
      };
    }

    if (mode === 'list') {
      const sets = listTestSets();
      setTestSets(sets);
      if (sets.length === 0) {
        setLogs(prev => [...prev, 'No test sets found. Run "vantage record" first.']);
      }
    }

    if (mode === 'export') {
      if (!exportFormat || !['jest', 'pytest'].includes(exportFormat)) {
        setLogs(prev => [...prev, 'Error: --format is required (jest or pytest)']);
        return;
      }

      const sets = listTestSets();
      if (sets.length === 0) {
        setLogs(prev => [...prev, 'No test sets found. Run "vantage record" first.']);
        return;
      }

      let targetSetExport: typeof sets[0];
      if (testSet) {
        const match = testSet.match(/^test-set-(\d+)$/);
        const found = match ? sets.find(s => s.index === parseInt(match[1], 10)) : undefined;
        if (!found) {
          setLogs(prev => [...prev, `Test set "${testSet}" not found.`]);
          return;
        }
        targetSetExport = found;
      } else {
        targetSetExport = sets[sets.length - 1];
      }

      const cases = loadTestCases(targetSetExport.dir);
      if (cases.length === 0) {
        setLogs(prev => [...prev, `No test cases in test-set-${targetSetExport.index}.`]);
        return;
      }

      const defaultOutDir = exportFormat === 'jest' ? '__tests__/vantage' : 'tests/vantage';
      const outputDir = outDir || defaultOutDir;

      const noiseConfig: NoiseConfig = config.noise || { headers: [], body_fields: [] };
      const generator = exportFormat === 'jest' ? jestGenerator : pytestGenerator;
      const files = generator.generate(cases, { 
        appEntry,
        outputDir,
        targetUrl, 
        testSetName: `test-set-${targetSetExport.index}`,
        noiseConfig,
        containerConfigs: config.containers,
        redactionConfig: config.redaction
      });

      fs.mkdirSync(outputDir, { recursive: true });
      for (const file of files) {
        const filePath = path.join(outputDir, file.filename);
        fs.writeFileSync(filePath, file.content, 'utf8');
        setLogs(prev => [...prev, `  Generated: ${filePath}`]);
      }

      setLogs(prev => [...prev, `\nExported ${files.length} ${exportFormat} test files to ${outputDir}/`]);
    }
  }, [mode, targetUrl, recordPort, delay, testSet]);
  // Handle 'q' to quit — only when stdin is a TTY
  useEffect(() => {
    if (!process.stdin.isTTY) return;
    process.stdin.setRawMode(true);
    process.stdin.resume();
    const handler = (data: Buffer) => {
      if (data.toString() === 'q') process.exit(0);
    };
    process.stdin.on('data', handler);
    return () => {
      process.stdin.off('data', handler);
    };
  }, []);

  const passed = testResults.filter(r => r.passed).length;
  const failed = testResults.filter(r => !r.passed).length;
  const recordedCount = logs.filter(log => log.startsWith('[RECORDED]')).length;
  const totalTimeMs = testResults.reduce((sum, r) => sum + r.timeTakenMs, 0);

  if (ciMode) {
    return null;
  }

  return (
    <Box flexDirection="column" padding={1}>
      <Header />

      {/* ── RECORD MODE ── */}
      {mode === 'record' && (
        <Box flexDirection="column">
          <ModeBanner
            icon="●"
            title="RECORDING"
            subtitle={recordedCount === 1 ? '1 request captured' : `${recordedCount} requests captured`}
            hint="Send traffic to your app  ·  press q to stop and save"
            color="yellow"
          />
          <Box flexDirection="column" marginTop={1}>
            {logs.map((log, i) => (
              <LogItem key={i} text={log} />
            ))}
          </Box>
        </Box>
      )}

      {/* ── TEST MODE ── */}
      {mode === 'test' && (
        <Box flexDirection="column">
          {(() => {
            const banner = replayBanner({ state: replayState, passed, failed, watchMode, unableReason });
            return (
              <ModeBanner
                icon={banner.icon}
                title={banner.title}
                subtitle={banner.subtitle}
                hint={watchMode ? 'Save a file to re-run  ·  press q to quit' : 'Press q to quit'}
                color={banner.color}
              />
            );
          })()}

          <Box flexDirection="column" marginTop={1}>
            {logs.map((log, i) => (
              <LogItem key={i} text={log} />
            ))}
          </Box>

          {!isRunningTests && testResults.length > 0 && (
            <Box flexDirection="column" marginTop={1}>
              <Box flexDirection="column" marginTop={1}>
                {testResults.map((res, i) => (
                  <Box key={i} flexDirection="column" marginBottom={0}>
                    {res.passed ? (
                      <Text color="green">
                        {'  ✔'} {res.testId} ({res.timeTakenMs}ms)
                      </Text>
                    ) : (
                      <FailureTable key={`fail-${i}`} res={res} />
                    )}
                  </Box>
                ))}
              </Box>

              <TestrunSummary 
                testSet={testSet || 'latest'} 
                total={testResults.length} 
                passed={passed} 
                failed={failed} 
                timeTakenMs={totalTimeMs} 
              />
            </Box>
          )}
        </Box>
      )}

      {/* ── LIST MODE ── */}
      {mode === 'list' && (
        <Box flexDirection="column">
          <ModeBanner icon="≡" title="TEST SETS" subtitle="recorded suites on disk" hint="Replay the latest with vantage test" color="blue" />
          {testSets.length > 0 ? (
            <Box flexDirection="column" marginTop={1}>
              {testSets.map((s) => (
                <Text key={s.index}>
                  {'  '}test-set-{s.index}  —  {s.testCount} test{s.testCount !== 1 ? 's' : ''}
                </Text>
              ))}
            </Box>
          ) : (
            <Box marginTop={1} flexDirection="column">
              {logs.map((log, i) => (
                <LogItem key={i} text={log} />
              ))}
            </Box>
          )}
        </Box>
      )}

      {/* ── EXPORT MODE (placeholder) ── */}
      {mode === 'export' && (
        <Box flexDirection="column">
          <ModeBanner icon="↗" title="EXPORT" subtitle="generate Jest or pytest tests" hint="Press q to quit" color="magenta" />
          <Box marginTop={1} flexDirection="column">
            {logs.map((log, i) => (
              <LogItem key={i} text={log} />
            ))}
          </Box>
        </Box>
      )}
    </Box>
  );
};
