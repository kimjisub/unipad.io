import { enterReaderPage } from './voiceover-entry';
import { captureReaderCursor, type ReaderCursorCommand } from './voiceover-probe-process';

/** Prove the reader cursor is on the existing first link before walking the home page. */
export async function confirmHomeReaderStart(name: string, {
  timeout, move = captureReaderCursor, now, wait,
}: {
  timeout: number; move?: (remaining: number, command: ReaderCursorCommand) => Promise<string>;
  now?: () => number; wait?: (ms: number) => Promise<void>;
}) {
  let item = '';
  let first = true;
  return enterReaderPage({
    prepare: async () => `${name} link`,
    focus: async () => {},
    async move(remaining) {
      // DOM focus is not a cursor position in Chromium. Move VoiceOver itself to the
      // first page item (VO-Shift-Home), then enter any enclosing navigation/group.
      const command = first ? 'top' : /(?:navigation|group|web content)$/.test(item) ? 'interact' : 'next';
      first = false;
      item = await move(remaining, command);
    },
    read: async () => item,
    cleanup: async () => {},
  }, { timeout, now, wait });
}
