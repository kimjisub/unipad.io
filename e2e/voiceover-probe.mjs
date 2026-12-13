// Runs inside a disposable process group. The fixture already owns and starts VoiceOver.
// Use the locked driver's keyboard queue and item reader without starting another reader.
//
// Only the cursor's own text decides entry, so the command is sent without Guidepup's capture:
// that capture also polls the spoken phrase until it has been stable for 25 reads (up to 100),
// which takes seconds on a busy runner and decides nothing here. The text still comes from
// VoiceOver's `text under cursor of vo cursor`, read as Guidepup's capture reads it.
//
// Each step is written as a line as it begins and ends, so a capture stopped at its deadline
// still tells which step was running. The command (argument 3: focus, the page entry; top,
// interact or next, the home-start moves) is sent the same way for each. `read` observes the
// current cursor without sending a key when the last move had no readable cursor text yet.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const deadline = Number(process.argv[2]);
const begin = performance.now();
const remaining = () => Math.max(1, Math.round(deadline - (performance.now() - begin)));
const emit = record => process.stdout.write(`${JSON.stringify(record)}\n`);
const step = async (name, run) => {
  emit({ step: name, phase: 'begin', ms: Math.round(performance.now() - begin) });
  const detail = await run();
  emit({ step: name, phase: 'end', ms: Math.round(performance.now() - begin), ...detail });
};

const lib = dirname(require.resolve('@guidepup/guidepup'));
const { VoiceOverClient } = require(join(lib, 'macOS/VoiceOver/VoiceOverClient.js'));
const { VoiceOverKeyboard } = require(join(lib, 'macOS/VoiceOver/VoiceOverKeyboard.js'));
const itemTextModule = require(join(lib, 'macOS/VoiceOver/itemText.js'));
const { cleanSpokenPhrase } = require(join(lib, 'macOS/VoiceOver/cleanSpokenPhrase.js'));
const { ITEM_TEXT_RETRY_COUNT, ITEM_TEXT_POLL_INTERVAL } = require(join(lib, 'macOS/VoiceOver/constants.js'));
// Node's own start before this script, then loading the driver.
emit({ step: 'load', phase: 'end', ms: Math.round(performance.now() - begin), processMs: Math.round(begin) });

const client = new VoiceOverClient();
const keyboard = new VoiceOverKeyboard(client);
const commands = {
  focus: keyboard.commands.moveCursorToKeyboardFocus,
  top: keyboard.commands.moveToAreaTop,
  interact: keyboard.commands.interactWithItem,
  next: keyboard.commands.moveToNext,
};
const commandName = process.argv[3] ?? 'focus';
if (commandName !== 'read') {
  if (!Object.hasOwn(commands, commandName)) throw new Error('Unknown reader cursor command');
  const command = commands[commandName];
  if (!command) throw new Error('Unknown reader cursor command');
  await step('keys', async () => {
    await keyboard.perform(command, { capture: false, retries: 1, timeout: remaining() });
  });
}

let item = '';
await step('item', async () => {
  // The home-start moves need the cursor's position as it is: one read, as it was before.
  if (commandName !== 'focus') {
    item = await itemTextModule.itemText({ retries: 1, timeout: remaining() });
    return { reads: 1 };
  }
  // Page entry, as Guidepup's own capture: the first non-empty cursor text within its fixed number of reads.
  let reads = 0;
  while (reads < ITEM_TEXT_RETRY_COUNT) {
    reads++;
    try {
      item = cleanSpokenPhrase(await itemTextModule.itemText({ timeout: remaining() }) ?? '');
    } catch {
      item = '';
    }
    if (item) break;
    await new Promise(resolve => setTimeout(resolve, ITEM_TEXT_POLL_INTERVAL));
  }
  return { reads };
});
await client.stop();
emit({ item });
