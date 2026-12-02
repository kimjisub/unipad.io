/**
 * Presses of the home page's three start buttons: the web player, Google Play and the App Store.
 * They tell which way visitors leave the first screen. The event carries no parameters: its name
 * says which button, and no address, pack or identifier leaves the browser.
 */
export const HomeStartEvent = {
  web: 'home_web_click',
  google_play: 'home_google_play_click',
  app_store: 'home_app_store_click',
} as const;

export type HomeStartLink = keyof typeof HomeStartEvent;
export type HomeStartEventName = (typeof HomeStartEvent)[HomeStartLink];

/** Marks a link as one of the start buttons; its value is a `HomeStartLink`. */
export const START_LINK_ATTRIBUTE = 'data-start-link';

/** The event for a press on `target`, when it is inside a start link within `root`. */
export function homeStartEventFor(target: EventTarget | null, root: Element): HomeStartEventName | null {
  const element = target as Element | null;
  if (typeof element?.closest !== 'function') return null;
  const link = element.closest(`a[${START_LINK_ATTRIBUTE}]`);
  if (!link || !root.contains(link)) return null;
  const value = link.getAttribute(START_LINK_ATTRIBUTE);
  // Object.hasOwn is missing before Safari 15.4.
  return value && Object.prototype.hasOwnProperty.call(HomeStartEvent, value) ? HomeStartEvent[value as HomeStartLink] : null;
}

/**
 * Records each press of a start link inside `root` once: a click (touch, mouse or keyboard) or a
 * middle click that opens the link in a new tab. It only listens, so the link is followed whether the
 * record succeeds, fails or is blocked; a sink that throws is ignored. Returns a function that stops it.
 */
export function recordHomeStartClicks(root: Element, sink: (name: HomeStartEventName) => void): () => void {
  const onPress = (event: Event) => {
    try {
      if (event.type === 'auxclick' && (event as MouseEvent).button !== 1) return;
      const name = homeStartEventFor(event.target, root);
      if (name) sink(name);
    } catch {
      // A failed record must never affect the press.
    }
  };
  root.addEventListener('click', onPress);
  root.addEventListener('auxclick', onPress);
  return () => {
    root.removeEventListener('click', onPress);
    root.removeEventListener('auxclick', onPress);
  };
}
