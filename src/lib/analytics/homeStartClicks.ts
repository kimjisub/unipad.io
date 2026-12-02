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

/**
 * Session storage key of a web-button press the home page left for /play to send. Its value is only the
 * event name: no address, time or identifier.
 */
export const HELD_PRESS_KEY = 'unipad:home-start-held-press';

type TabStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function startLinkOf(target: EventTarget | null, root: Element): Element | null {
  const element = target as Element | null;
  if (typeof element?.closest !== 'function') return null;
  const link = element.closest(`a[${START_LINK_ATTRIBUTE}]`);
  return link && root.contains(link) ? link : null;
}

function eventOfLink(link: Element | null): HomeStartEventName | null {
  const value = link?.getAttribute(START_LINK_ATTRIBUTE);
  // Object.hasOwn is missing before Safari 15.4.
  return value && Object.prototype.hasOwnProperty.call(HomeStartEvent, value) ? HomeStartEvent[value as HomeStartLink] : null;
}

/** The event for a press on `target`, when it is inside a start link within `root`. */
export function homeStartEventFor(target: EventTarget | null, root: Element): HomeStartEventName | null {
  return eventOfLink(startLinkOf(target, root));
}

/**
 * Whether the press follows the link in this tab, so the home page is replaced: a plain primary click
 * (touch, mouse or Enter) on a link without another target. Modifier keys open a new tab or window,
 * or download, and leave the home page in place.
 */
function replacesThisPage(event: Event, link: Element): boolean {
  if (event.type !== 'click') return false;
  const press = event as MouseEvent;
  if (press.button !== 0 || press.ctrlKey || press.metaKey || press.shiftKey || press.altKey) return false;
  const target = link.getAttribute('target');
  return !target || target === '_self';
}

/** The tab's session storage, or null where the browser denies it. */
export function tabStorage(page: { sessionStorage: Storage }): TabStorage | null {
  try {
    return page.sessionStorage;
  } catch {
    return null;
  }
}

/** Leaves the web-button press for /play to send. False when the storage refused it. */
export function holdPress(storage: TabStorage | null, name: HomeStartEventName): boolean {
  if (!storage) return false;
  try {
    storage.setItem(HELD_PRESS_KEY, name);
    return storage.getItem(HELD_PRESS_KEY) === name;
  } catch {
    return false;
  }
}

/**
 * Takes the held web-button press, removing it first so it is sent at most once. Null when none is held,
 * when it cannot be removed (sending it would count it again on every visit), or when it is not a known
 * press.
 */
export function takeHeldPress(storage: TabStorage | null): HomeStartEventName | null {
  if (!storage) return null;
  try {
    const value = storage.getItem(HELD_PRESS_KEY);
    if (value === null) return null;
    storage.removeItem(HELD_PRESS_KEY);
    if (storage.getItem(HELD_PRESS_KEY) !== null) return null;
    return value === HomeStartEvent.web ? value : null;
  } catch {
    return null;
  }
}

function tryHold(hold: (name: HomeStartEventName) => boolean, name: HomeStartEventName): boolean {
  try {
    return hold(name) === true;
  } catch {
    return false;
  }
}

/**
 * Records each press of a start link inside `root` once: a click (touch, mouse or keyboard) or a
 * middle click that opens the link in a new tab. A web-button press that replaces the home page is
 * offered to `hold` instead, for the next page to send: a record still waiting for analytics to start
 * would be lost with the page. When `hold` declines or is absent, the press goes to `sink` at once.
 * It only listens, so the link is followed whether the record succeeds, fails or is blocked; a sink that
 * throws is ignored, and a hold that throws counts as declined. Returns a function that stops it.
 */
export function recordHomeStartClicks(
  root: Element,
  sink: (name: HomeStartEventName) => void,
  hold?: (name: HomeStartEventName) => boolean,
): () => void {
  const onPress = (event: Event) => {
    try {
      if (event.type === 'auxclick' && (event as MouseEvent).button !== 1) return;
      const link = startLinkOf(event.target, root);
      const name = eventOfLink(link);
      if (!link || !name) return;
      if (name === HomeStartEvent.web && hold && replacesThisPage(event, link) && tryHold(hold, name)) return;
      sink(name);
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

/** Sends the web-button press the home page held for this page, once. */
export function sendHeldPress(storage: TabStorage | null, sink: (name: HomeStartEventName) => void): void {
  const name = takeHeldPress(storage);
  if (name) sink(name);
}
