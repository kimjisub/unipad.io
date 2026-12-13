import { enterReaderPage, ReaderEntryError } from './voiceover-entry';
import { captureReaderCursor, type ReaderCursorCommand } from './voiceover-probe-process';

/** Prove the reader cursor is on the existing first link before walking the home page. */
export async function confirmHomeReaderStart(name: string, {
  timeout, move = captureReaderCursor, now = Date.now, wait,
}: {
  timeout: number; move?: (remaining: number, command: ReaderCursorCommand) => Promise<string>;
  now?: () => number; wait?: (ms: number) => Promise<void>;
}) {
  let item = '';
  let first = true;
  const moves: { command: ReaderCursorCommand; durationMs: number; item?: string; error?: string }[] = [];
  try {
    const record = await enterReaderPage({
      prepare: async () => `${name} link`,
      focus: async () => {},
      async move(remaining) {
        // DOM focus is not a cursor position in Chromium. Move VoiceOver itself to the
        // first page item (VO-Shift-Home), then enter any enclosing navigation/group.
        // AppleScript's `missing value` means no cursor text (Guidepup cleans it to an empty
        // string). After entering the skip navigation the first cursor read can be absent.
        // Advancing from an unread cursor skips that link. Read the
        // same cursor again, within the existing entry deadline, before choosing another move.
        const absent = item.trim() === '' || item.trim() === 'missing value';
        const command = first ? 'top' : absent ? 'read' : /(?:navigation|group|web content)$/.test(item) ? 'interact' : 'next';
        first = false;
        const started = now();
        const observation: typeof moves[number] = { command, durationMs: 0 };
        moves.push(observation);
        try {
          item = await move(remaining, command);
          observation.item = item;
        } catch (error) {
          observation.error = String(error);
          throw error;
        } finally {
          observation.durationMs = now() - started;
        }
      },
      read: async () => item,
      cleanup: async () => {},
    }, { timeout, now, wait });
    return Object.assign(record, { moves });
  } catch (error) {
    if (error instanceof ReaderEntryError) Object.assign(error.record, { moves });
    throw error;
  }
}
