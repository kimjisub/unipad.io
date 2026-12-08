/**
 * Shows "Couldn't open the player" in place of the loading screen when the player's
 * scripts cannot start it.
 *
 * The server sends the loading screen with the failure state already in it, hidden. A
 * short inline script in the page head (it needs none of the app's own scripts) shows the
 * failure state when one of the app's scripts fails to download, or when the app has not
 * started 30 seconds after the page arrived. Once the app has started, it never shows,
 * however long reading the saved packs takes.
 *
 * A reload or a typed address also makes the app's scripts fail: WebKit (every iPhone
 * browser) and Firefox stop the page's downloads as soon as the person leaves, yet keep
 * showing the page until the next one arrives. So a failed script does not always show the
 * state at once. WebKit tells the page nothing before it leaves on iPhone, so there a failed
 * script is held for SETTLE_MS; a page that is leaving is replaced within it. Where the page
 * announced a leave (beforeunload, or a navigate event to another document) only the 30 s
 * limit shows it. A page that stays shows the state at once when the person presses or types
 * on it or it comes back from the back-forward cache. Elsewhere a failed script with no leave
 * announced shows the state at once, as before.
 */

export const PLAY_OPENING_ID = 'play-opening';
export const PLAY_OPEN_FAILED_ID = 'play-open-failed';
export const PLAY_OPEN_RETRY_ATTRIBUTE = 'data-play-open-retry';
export const PLAY_OPEN_TIMEOUT_MS = 30_000;
export const SETTLE_MS = 5_000;

declare global {
  interface Window {
    __unipadPlayStarted?: () => void;
  }
}

/** Source of the inline head script. Plain ES5 so every browser that loads the page runs it. */
export function playOpenWatchdogSource(timeoutMs = PLAY_OPEN_TIMEOUT_MS): string {
  return `(function(){
var started=false,failed=false,pending=false,held=false,leaving=false;
var webKit=navigator.vendor==='Apple Computer, Inc.';
function swap(fail){
var opening=document.getElementById(${JSON.stringify(PLAY_OPENING_ID)});
var failure=document.getElementById(${JSON.stringify(PLAY_OPEN_FAILED_ID)});
if(!opening||!failure)return false;
opening.hidden=fail;failure.hidden=!fail;return true;
}
function fail(){
held=false;
if(started||failed)return;
if(!swap(true)){pending=true;return;}
failed=true;
}
function hold(){
if(started||failed||held)return;
if(!webKit&&!leaving)return fail();
held=true;
setTimeout(function(){if(held&&!leaving)fail();},${SETTLE_MS});
}
function left(){leaving=true;}
function stayed(){leaving=false;if(held)fail();}
var timer=setTimeout(fail,${Number(timeoutMs)});
window.addEventListener('error',function(event){
var target=event.target;
if(target&&target.tagName==='SCRIPT'&&/\\/_next\\/static\\//.test(target.src||''))hold();
},true);
window.addEventListener('beforeunload',left);
if(window.navigation)window.navigation.addEventListener('navigate',function(event){
if(event.destination&&event.destination.sameDocument===false&&event.downloadRequest==null)left();
});
window.addEventListener('pageshow',function(event){if(event.persisted)stayed();});
window.addEventListener('pointerdown',stayed,true);
window.addEventListener('keydown',stayed,true);
document.addEventListener('DOMContentLoaded',function(){if(pending)fail();});
document.addEventListener('click',function(event){
var target=event.target;
if(failed&&target&&target.closest&&target.closest('[${PLAY_OPEN_RETRY_ATTRIBUTE}]'))location.reload();
});
window.__unipadPlayStarted=function(){
started=true;held=false;clearTimeout(timer);
if(failed){failed=false;swap(false);}
};
})();`;
}

/** Tells the head script that the app has started, so the failure state never shows. */
export function markPlayStarted() {
  window.__unipadPlayStarted?.();
}
