import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

// System Events exposes an idle-exit timer independently of VoiceOver's lifetime.
// Configure only the disposable job VM, never a developer's automation service.
const script = `tell application "System Events"
  set previousDelay to quit delay
  set quit delay to 0
  set currentDelay to quit delay
  return (previousDelay as text) & linefeed & (currentDelay as text)
end tell`;

export async function prepareSystemEvents({
  platform = process.platform, env = process.env, execute = promisify(execFile),
} = {}) {
  if (platform !== 'darwin' || env.GITHUB_ACTIONS !== 'true' ||
      env.RUNNER_ENVIRONMENT !== 'github-hosted' || env.VOICEOVER_DRY === '1') {
    throw new Error('System Events preparation requires a disposable hosted macOS job');
  }
  const { stdout } = await execute('osascript', ['-e', script], {
    timeout: 5000, maxBuffer: 4096, killSignal: 'SIGKILL', encoding: 'utf8',
  });
  const values = stdout.trim().match(/^(\d+)\s+0$/);
  if (!values || !Number.isSafeInteger(Number(values[1]))) {
    throw new Error('System Events idle-exit setting was not verified');
  }
  return { originalQuitDelaySeconds: Number(values[1]), quitDelaySeconds: 0 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify({ type: 'system-events-host-preparation', at: new Date().toISOString(), ...await prepareSystemEvents() }));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
