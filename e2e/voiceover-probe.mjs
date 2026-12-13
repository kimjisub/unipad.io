// Runs inside a disposable process group. The fixture already owns and starts VoiceOver.
// Use the locked driver's keyboard and capture implementation without starting another reader.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const lib = dirname(require.resolve('@guidepup/guidepup'));
const { VoiceOverClient } = require(join(lib, 'macOS/VoiceOver/VoiceOverClient.js'));
const { VoiceOverKeyboard } = require(join(lib, 'macOS/VoiceOver/VoiceOverKeyboard.js'));
const client = new VoiceOverClient();
const keyboard = new VoiceOverKeyboard(client);
const commands = {
  focus: keyboard.commands.moveCursorToKeyboardFocus,
  top: keyboard.commands.moveToAreaTop,
  interact: keyboard.commands.interactWithItem,
  next: keyboard.commands.moveToNext,
};
const command = commands[process.argv[3] ?? 'focus'];
if (!command) throw new Error('Unknown reader cursor command');
await keyboard.perform(command, {
  capture: true, retries: 1, timeout: Number(process.argv[2]),
});
const item = await client.itemText();
await client.stop();
process.stdout.write(JSON.stringify({ item }));
