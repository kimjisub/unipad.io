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
const commandName = process.argv[3] ?? 'focus';
if (!Object.hasOwn(commands, commandName)) throw new Error('Unknown reader cursor command');
const command = commands[commandName];
if (!command) throw new Error('Unknown reader cursor command');
await keyboard.perform(command, {
  // Home-start checks need cursor position, not the end of every spoken usage hint.
  // Keep the existing page-entry capture unchanged.
  capture: commandName === 'focus', retries: 1, timeout: Number(process.argv[2]),
});
const item = commandName === 'focus'
  ? await client.itemText()
  : await require(join(lib, 'macOS/VoiceOver/itemText.js')).itemText({ retries: 1, timeout: Number(process.argv[2]) });
await client.stop();
process.stdout.write(JSON.stringify({ item }));
