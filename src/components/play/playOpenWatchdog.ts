/**
 * Shows "Couldn't open the player" in place of the loading screen when the player's
 * scripts cannot start it.
 *
 * The server sends the loading screen with the failure state already in it, hidden. A
 * short inline script in the page head (it needs none of the app's own scripts) shows the
 * failure state as soon as one of the app's scripts fails to download, or when the app
 * has not started 30 seconds after the page arrived. Once the app has started, it never
 * shows, however long reading the saved packs takes.
 */

export const PLAY_OPENING_ID = 'play-opening';
export const PLAY_OPEN_FAILED_ID = 'play-open-failed';
export const PLAY_OPEN_RETRY_ATTRIBUTE = 'data-play-open-retry';
export const PLAY_OPEN_TIMEOUT_MS = 30_000;

declare global {
  interface Window {
    __unipadPlayStarted?: () => void;
  }
}

/** Source of the inline head script. Plain ES5 so every browser that loads the page runs it. */
export function playOpenWatchdogSource(timeoutMs = PLAY_OPEN_TIMEOUT_MS): string {
  return `(function(){
var started=false,failed=false,pending=false;
function swap(fail){
var opening=document.getElementById(${JSON.stringify(PLAY_OPENING_ID)});
var failure=document.getElementById(${JSON.stringify(PLAY_OPEN_FAILED_ID)});
if(!opening||!failure)return false;
opening.hidden=fail;failure.hidden=!fail;return true;
}
function fail(){
if(started||failed)return;
if(!swap(true)){pending=true;return;}
failed=true;
}
var timer=setTimeout(fail,${Number(timeoutMs)});
window.addEventListener('error',function(event){
var target=event.target;
if(target&&target.tagName==='SCRIPT'&&/\\/_next\\/static\\//.test(target.src||''))fail();
},true);
document.addEventListener('DOMContentLoaded',function(){if(pending)fail();});
document.addEventListener('click',function(event){
var target=event.target;
if(failed&&target&&target.closest&&target.closest('[${PLAY_OPEN_RETRY_ATTRIBUTE}]'))location.reload();
});
window.__unipadPlayStarted=function(){
started=true;clearTimeout(timer);
if(failed){failed=false;swap(false);}
};
})();`;
}

/** Tells the head script that the app has started, so the failure state never shows. */
export function markPlayStarted() {
  window.__unipadPlayStarted?.();
}
