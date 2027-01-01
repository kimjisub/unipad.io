import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

import { buildTermsMirror, MAIN_SITE } from './terms-mirror.mts';

const messages = locale => JSON.parse(readFileSync(`src/i18n/messages/${locale}.json`, 'utf8')).docs.terms;
const escapeHtml = text => text.replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);

function outDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'terms-mirror-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const pages = [
  { file: 'docs/terms/privacy/index.html', locale: 'en', doc: 'privacy', heading: '<h2>In short</h2>' },
  { file: 'docs/terms/usage/index.html', locale: 'en', doc: 'usage', heading: '<h2>Permitted Usage Examples</h2>' },
  { file: 'ko/docs/terms/privacy/index.html', locale: 'ko', doc: 'privacy', heading: '<h2>요약</h2>' },
  { file: 'ko/docs/terms/usage/index.html', locale: 'ko', doc: 'usage', heading: '<h2>허용되는 사용 예시</h2>' },
];

test('the copy has both documents in both languages with the site titles and body', async t => {
  const dir = outDir(t);
  const written = await buildTermsMirror(dir);
  for (const page of pages) {
    assert.ok(written.includes(page.file), `${page.file} was not written`);
    const html = readFileSync(join(dir, page.file), 'utf8');
    const terms = messages(page.locale);
    assert.match(html, new RegExp(`<html lang="${page.locale}">`));
    assert.ok(html.includes(`<h1>${escapeHtml(terms[page.doc].title)}</h1>`), `${page.file} title`);
    assert.ok(html.includes(page.heading), `${page.file} body`);
    assert.ok(html.includes(`<link rel="canonical" href="${MAIN_SITE}/docs/terms/${page.doc}">`), `${page.file} canonical`);
    if (page.doc === 'privacy') assert.ok(html.includes(escapeHtml(terms.privacy.effectiveDate)), `${page.file} effective date`);
    // Readable without scripts, and nothing reports visits from the copy.
    assert.doesNotMatch(html, /<script/i);
  }
  const body = file => readFileSync(join(dir, file), 'utf8').match(/<article>[\s\S]*<\/article>/)[0];
  assert.notEqual(body('ko/docs/terms/privacy/index.html'), body('docs/terms/privacy/index.html'));
  for (const file of ['docs/terms/privacy/index.html', 'ko/docs/terms/privacy/index.html']) {
    const html = body(file);
    assert.match(html, /<table>/);
    assert.equal((html.match(/<tr>/g) || []).length, 7);
    assert.match(html, /href="mailto:0226unipad@gmail.com"/);
    assert.match(html, /href="https:\/\/policies.google.com\/privacy/);
    assert.match(html, /href="https:\/\/vercel.com\/legal\/privacy-policy"/);
    assert.doesNotMatch(html, /2018|Definitions|Personally identifiable|## /);
  }
});

test('privacy copies describe performance, store requests and capacity-based log retention', async t => {
  const dir = outDir(t);
  await buildTermsMirror(dir);
  const cases = [
    ['docs/terms/privacy/index.html', ['usually about two months', 'oldest first', 'Performance data: 60 days', 'Store list requests', 'store code', 'your browser downloads it directly from the same server']],
    ['ko/docs/terms/privacy/index.html', ['보통 2개월 안팎', '오래된 것부터', '성능 측정 기록: 60일', '스토어 목록 요청 기록', '그 팩의 스토어 코드', '브라우저가 같은 서버에서 바로 받습니다']],
  ];
  for (const [file, phrases] of cases) {
    const html = readFileSync(join(dir, file), 'utf8');
    for (const phrase of [...phrases, 'Firebase Performance Monitoring', 'Remote Config', 'Realtime Database']) {
      assert.ok(html.includes(phrase), `${file} is missing ${phrase}`);
    }
  }
});

test('the list keeps the site path, so only the domain changes in every address', async t => {
  const dir = outDir(t);
  const written = await buildTermsMirror(dir);
  for (const [prefix, locale] of [['', 'en'], ['ko/', 'ko']]) {
    const list = readFileSync(join(dir, `${prefix}docs/terms/index.html`), 'utf8');
    assert.ok(list.includes(`<h1>${escapeHtml(messages(locale).title)}</h1>`), `${prefix} list title`);
    assert.ok(list.includes(`<link rel="canonical" href="${MAIN_SITE}/docs/terms">`), `${prefix} list canonical`);
    // The bare folder of the copy leads to the list instead of a 404.
    assert.ok(written.includes(`${prefix}index.html`), `${prefix}index.html was not written`);
    assert.match(readFileSync(join(dir, `${prefix}index.html`), 'utf8'), /<meta http-equiv="refresh" content="0; url=docs\/terms\/">/);
  }
});

test('every link between the copied pages reaches a written page', async t => {
  const dir = outDir(t);
  const written = await buildTermsMirror(dir);
  let checked = 0;
  for (const file of written) {
    const html = readFileSync(join(dir, file), 'utf8');
    for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
      if (/^(https?:|mailto:)/.test(href)) continue;
      assert.ok(href.endsWith('/'), `${file} links to ${href} without a trailing slash`);
      assert.ok(existsSync(join(resolve(dir, dirname(file), href), 'index.html')), `${file} links to missing ${href}`);
      checked++;
    }
  }
  assert.ok(checked >= 10, `only ${checked} internal links checked`);
});

test('the build refuses a folder that already holds files', async t => {
  const dir = outDir(t);
  writeFileSync(join(dir, 'keep.txt'), 'x');
  await assert.rejects(buildTermsMirror(dir), /not empty/);
  assert.equal(readFileSync(join(dir, 'keep.txt'), 'utf8'), 'x');
});

test('privacy copies keep the complete usage record and download accounting notices in both languages', async t => {
  const dir = outDir(t);
  await buildTermsMirror(dir);
  const notices = {
    "ko": [
        "| 앱 사용 기록 | 앱 실행, 본 화면, 유니팩 관련 동작: 팩 가져오기·불러오기, 연주 시작과 끝, 첫 입력(패드 또는 자동 연주). 이때 결과(성공·실패·취소), 팩을 가져온 곳(파일·스토어), 오류 종류, 연주 시간 구간, 첫 패드 입력을 화면과 연결한 MIDI 장비 중 어디에서 했는지, 화면 방향, 화면 크기 구간, 창 모드를 함께 기록합니다. 작은 MP3 파일로 팩을 받을 수 있는 판에서는 스토어 팩을 받아 설치를 마치면 받은 파일의 종류(원본, 작은 MP3 파일, MP3 파일을 쓸 수 없어 받은 원본)와 받는 데 걸린 시간의 구간도 기록합니다. 작은 MP3 파일을 받았다면 변환하는 데 걸린 시간의 구간도 기록합니다. iOS 앱에서는 평가 요청 창을 띄워 달라고 시스템에 요청한 것과 알림 수신 번호를 받았는지 여부도 기록합니다. 이 기록에는 팩 제목, 파일 이름, 입력한 글을 넣지 않습니다. | 분석: 무엇이 잘 되고 무엇이 실패하는지 |",
        "- unipad.io는 Google Analytics를 씁니다: 방문한 페이지, 대략적인 위치, 브라우저·기기 종류, 페이지 오류, 첫 화면에서 웹 연주기나 Google Play, App Store로 가는 단추를 누른 것, 웹 연주기에서 팩을 불러온 결과가 성공인지 실패인지, 첫 패드 입력과 화면이나 키보드, MIDI 장비 중 어떤 방법을 썼는지, 자동 연주를 시작한 것, 웹 연주기 스토어에서 한 일(스토어 열기, 내려받기 시작·완료·실패·취소, 팩 영상 열기, 내려받은 팩 연주)과 그 팩의 스토어 코드, 내려받기에 실패했다면 그 이유의 종류(예: 네트워크 문제). 이를 위해 브라우저에 쿠키를 저장합니다. 브라우저 설정에서 쿠키를 막거나 지울 수 있으며, 그래도 사이트는 동작합니다.",
        "- 스토어에서 팩을 받을 때는 다운로드 수를 세기 위해 팩 코드와 그 받기에만 쓰는 무작위 번호도 보냅니다('내려받기와 업데이트' 참고).",
        "팩 받기 수를 이어서 집계하기 위해, 이 집계가 들어간 앱(Google Play나 App Store에서 설치한 판)과 unipad.io 웹 연주기는 스토어에서 팩을 받을 때 정보를 보냅니다. 받기를 시작할 때 팩 코드를 보내 그 받기에만 쓰는 무작위 번호를 요청하며, 받기가 취소되거나 실패해도 이 요청은 나갈 수 있습니다. 팩이 목록에 저장되면 팩 코드와 그 번호로 완료를 알리고 기존 다운로드 수에 더합니다. 요청은 Google Cloud Functions(미국)가 받고, 기록은 Firebase Realtime Database에 둡니다. Google은 이 서비스를 제공하려고 IP 주소를 잠시 보관합니다. 저희는 이 집계에 IP 주소나 사람·기기를 구분하는 번호를 저장하지 않습니다. 보관 기간은 아래 '보관 기간'에 있습니다. 과거 값과 옛 앱의 요청, 알림 전송 실패 등으로 실제 전체 저장 완료 수와 다를 수 있습니다.",
        "| 팩 받기 | 다운로드 수 집계가 들어간 판에서 스토어 팩을 받을 때의 팩 코드와 그 받기에만 쓰는 무작위 번호. | 다운로드 수 세기 |",
        "- 웹 연주기에서 연 팩과 스토어 목록은 브라우저 저장공간에만 저장됩니다. 아직 처리되지 않은 팩 받기 완료 알림도 브라우저 저장공간에 둡니다. 브라우저 설정에서 지울 수 있습니다.",
        "- 다운로드 수를 중복해서 세지 않기 위한 서버 기록(팩 코드, 번호, 처리 상태, 발급·만료·반영 시각): 운영 중인 데이터베이스에서는 발급 뒤 최대 8일. 이 기간은 백업에는 적용되지 않습니다. 매일 만드는 데이터베이스 백업에 이 기록의 사본이 남아 기한 없이 보관될 수 있습니다.\n- 아직 처리되지 않은 완료 알림(팩 코드, 번호, 완료·만료·전송 시각): 기기나 브라우저에 두고 최대 7일 동안만 보냅니다. 그 뒤에는 보내지 않고 다음에 앱이나 웹 연주기를 열 때 지우며, 다시 열지 않으면 기기에 남아 있습니다.\n- 팩별 다운로드 수의 기존 누적과 이후 합계: 계속 보관.",
        "- 앱 안에는 사용 기록, 오류 보고, 성능 측정, 다운로드 수 집계를 끄는 스위치가 없습니다.",
        "- 스토어에서 팩을 받지 않으면 다운로드 수 집계 정보를 새로 보내지 않습니다. 앱이나 브라우저 저장공간을 지우면 거기 남은 완료 알림 기록도 지워집니다.",
        "정보는 위의 '보관 기간'에 적은 대로 지워지거나 보관되고, 앱을 다시 설치하면 새 번호로 시작합니다.",
        "사용 기록, 오류 보고, 성능 측정, 다운로드 수 집계는 앱을 정상적으로 운영하고 개선하려는 정당한 이익에 근거하고, 알림은 이용자의 허용에 근거합니다."
    ],
    "en": [
        "| App interactions | App opens, screens you visit, and UniPack events: importing or loading a pack, starting and ending play, the first input (pad or auto-play). With them we record the result (success, failure, cancelled), where a pack came from (file or store), the error type, a range for how long you played, whether your first pad press was on the screen or on a connected MIDI controller, screen orientation, a screen size range and window mode. In versions that can download packs as smaller MP3 files, when a store pack is installed we also record which type of file you received (the original, the smaller MP3 file, or the original because the MP3 file could not be used) and a range for how long the download took. For the smaller MP3 file, we also record a range for how long converting it took. On iOS, we also record that the app asked the system to show a rating prompt, and whether it received a notification token. These events never include pack titles, file names or anything you type. | Analytics: to see what works and what fails |",
        "- unipad.io uses Google Analytics: pages visited, rough location, browser and device type, errors on the page, presses of the home page buttons that lead to the web player, Google Play or the App Store, whether a pack loaded in the web player, your first pad press and whether it came from the screen, the keyboard or a MIDI controller, and starting auto-play. In the web player's store it also records what you do (opening the store, starting, finishing, failing or cancelling a download, opening a pack's video, playing a pack you downloaded), with the pack's store code and, if a download fails, the type of error (for example, a network problem). Google Analytics stores cookies in your browser for this. You can block or delete cookies in your browser settings; the site still works.",
        "- When you download a pack from the store, the app also sends the pack code and a random identifier used only for that download, to count downloads (see \"Downloads and updates\").",
        "To continue counting pack downloads, apps that include this counting (installed from Google Play or the App Store) and the unipad.io web player send data when you download a pack from the store. When the download starts, they send the pack code to request a random identifier used only for that download; this request may be sent even if the download is cancelled or fails. After the pack is saved to the library, they report completion with the pack code and that identifier, and it is added to the existing download count. Google Cloud Functions (United States) receives the requests, and the records are kept in Firebase Realtime Database. Google keeps IP addresses temporarily to provide this service. We do not store IP addresses or identifiers that distinguish people or devices for this count. See \"How long we keep it\" below for retention. Historical values, requests from older apps, and failed report delivery can make these counts differ from the total number of successfully saved downloads.",
        "| Pack downloads | In versions with download counting: the code of the store pack you download and a random identifier used only for that download. | To count downloads |",
        "- Packs you open in the web player and the store list cache are saved only in your browser's storage. Pack download completion reports not yet processed are also kept there. You can clear them in your browser settings.",
        "- Server records used to prevent duplicate download counting (pack code, identifier, processing state, times of issue, expiry and counting): up to eight days after issuance in the live database. This limit does not apply to backups: copies of these records may remain in our daily database backups and be kept indefinitely.\n- Completion reports not yet processed (pack code, identifier, times of completion, expiry and sending): kept on the device or in the browser and sent for up to seven days only. After that they are not sent and are deleted the next time you open the app or the web player; if you don't open it again, they stay on the device.\n- Existing download counts and subsequent totals of each pack: kept.",
        "- The app has no switch to turn off analytics, crash reports, performance measurement or download counting.",
        "- If you don't download packs from the store, no new download counting data is sent. Removing the app or clearing the browser's storage also deletes the completion reports kept there.",
        "The data is deleted or kept as described in \"How long we keep it\" above, and reinstalling the app starts a new ID.",
        "Our legal basis for analytics, crash reports, performance measurement and download counting is our legitimate interest in keeping the app working and improving it; for notifications it is your permission."
    ]
};
  for (const [locale, paragraphs] of Object.entries(notices)) {
    const source = readFileSync(`content/docs/${locale}/terms/privacy.mdx`, 'utf8');
    const prefix = locale === 'en' ? '' : 'ko/';
    const html = readFileSync(join(dir, `${prefix}docs/terms/privacy/index.html`), 'utf8');
    const dom = new JSDOM(html);
    const copy = dom.window.document.querySelector('article').textContent;
    dom.window.close();
    for (const paragraph of paragraphs) {
      assert.ok(source.includes(paragraph), `${locale} source is missing ${paragraph}`);
      for (const line of paragraph.split('\n')) {
        const parts = line.startsWith('|')
          ? line.split('|').slice(1, -1).map(cell => cell.trim())
          : [line.replace(/^- /, '')];
        for (const part of parts) {
          assert.ok(copy.includes(part), `${locale} copy is missing ${part}`);
        }
      }
    }
  }
});
