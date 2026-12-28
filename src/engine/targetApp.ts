import net from 'net';
import type { ChildProcess } from 'child_process';

/** The target app did not start. The message is all the user needs, so it is shown without a stack. */
export class TargetAppError extends Error {}

/** Whether something accepts connections at the host and port of `url`; undefined when it names none. */
export function isListening(url: string): Promise<boolean | undefined> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return Promise.resolve(undefined);
  }
  if (!target.hostname) return Promise.resolve(undefined);
  const host = target.hostname.replace(/^\[|\]$/g, '');
  const port = Number(target.port) || (target.protocol === 'https:' ? 443 : 80);

  return new Promise(resolve => {
    const socket = net.connect({ host, port, timeout: 5000 });
    const done = (listening: boolean) => {
      socket.destroy();
      resolve(listening);
    };
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/**
 * Start the target app and wait for `ready`. Throws a TargetAppError when the command fails first.
 * An exit with code 0 is no failure: `docker compose up -d` leaves the app running in the background.
 */
export async function startTargetApp(
  command: string,
  url: string,
  spawnApp: () => ChildProcess,
  ready: (portWasTaken: boolean) => Promise<unknown>
): Promise<void> {
  const portWasTaken = (await isListening(url)) === true;
  const child = spawnApp();
  const failed = new Promise<never>((_, reject) => {
    child.once('error', e => reject(new TargetAppError(`Target app could not be started (${e.message}): "${command}"`)));
    child.once('exit', (code, signal) => {
      if (code === 0 || child.killed) return;
      const how = signal ? `was stopped by ${signal}` : `exited with code ${code}`;
      const hint = portWasTaken ? `\nSomething was already listening at ${url}. If the app needs that port, stop the other process first.` : '';
      reject(new TargetAppError(`Target app ${how} before becoming ready: "${command}"${hint}`));
    });
  });
  await Promise.race([ready(portWasTaken), failed]);
}

/** Print the reason in the way of the other fatal errors, and stop. */
export function exitWithError(error: Error): never {
  console.error(`\n[ERROR] ${error.message}\n`);
  process.exit(1);
}
