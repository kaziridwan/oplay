/* Oplay desktop smoke test — real Chrome new-headless, WebGPU (metal-3).
   Covers: initial state, 4-format imports, model load (webgpu|fp32), playback
   with audio verification, voice/speed mid-listen, engine switch to wasm|q8,
   reload persistence. Run: node smoke.js */
const { chromium } = require('playwright');
const path = require('path');

const APP = 'http://localhost:8377/';
const SAMPLES = path.join(__dirname, 'samples');
const PROFILE = path.join(__dirname, 'chrome-profile');

const failures = [];
const consoleErrors = [];
function check(name, cond, extra = '') {
  const ok = !!cond;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  [' + extra + ']' : ''}`);
  if (!ok) failures.push(name + (extra ? ' [' + extra + ']' : ''));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitFor(page, fn, arg, timeout, label, pollLog) {
  const t0 = Date.now();
  let lastLog = 0;
  while (Date.now() - t0 < timeout) {
    const v = await page.evaluate(fn, arg).catch(() => null);
    if (v) return v;
    if (pollLog && Date.now() - lastLog > 15000) {
      lastLog = Date.now();
      const s = await page.evaluate(() => document.querySelector('#model-label')?.textContent).catch(() => '?');
      console.log(`   … waiting (${label}): ${s}`);
    }
    await sleep(300);
  }
  throw new Error('timeout waiting for ' + label);
}

(async () => {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    channel: 'chrome',
    headless: true,
    args: ['--enable-gpu', '--use-angle=metal', '--autoplay-policy=no-user-gesture-required'],
    viewport: { width: 1440, height: 900 },
  });
  const page = ctx.pages()[0] || await ctx.newPage();

  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push('PAGEERROR: ' + e.message));

  // audio tap: mirror every connection to ctx.destination into an analyser, track peak
  await page.addInitScript(() => {
    window.__audioMax = 0;
    const origConnect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (target, ...rest) {
      try {
        if (target instanceof AudioDestinationNode) {
          const ctx = this.context;
          if (!ctx.__tap) {
            ctx.__tap = ctx.createAnalyser();
            ctx.__tap.fftSize = 2048;
            const buf = new Float32Array(2048);
            setInterval(() => {
              ctx.__tap.getFloatTimeDomainData(buf);
              let m = 0;
              for (let i = 0; i < buf.length; i++) { const a = Math.abs(buf[i]); if (a > m) m = a; }
              if (m > window.__audioMax) window.__audioMax = m;
            }, 50);
          }
          origConnect.call(this, ctx.__tap);
        }
      } catch (e) {}
      return origConnect.call(this, target, ...rest);
    };
    // toast capture
    window.__toasts = [];
    addEventListener('DOMContentLoaded', () => {
      const t = document.querySelector('#toast');
      if (t) new MutationObserver(() => { if (t.textContent) window.__toasts.push(t.textContent); })
        .observe(t, { childList: true, characterData: true, subtree: true });
    });
  });

  console.log('== 1. Initial state ==');
  await page.goto(APP, { waitUntil: 'load' });
  await sleep(1500);
  const label0 = await page.textContent('#model-label');
  check('initial model label mentions WebGPU', /WebGPU available/.test(label0), label0);
  const secure = await page.evaluate(async () => !!(navigator.gpu && await navigator.gpu.requestAdapter()));
  check('WebGPU adapter present in page', secure);

  console.log('== 2. File imports (txt, md, epub, pdf) ==');
  const expects = [
    ['sample.txt', 'lighthouse keeper'],
    ['sample.md', 'projection tells a small lie'],
    ['sample.epub', 'rang faintly when the wind'],
    ['sample.pdf', 'numbered every raindrop'],
  ];
  for (const [file, needle] of expects) {
    await page.setInputFiles('#file-input', path.join(SAMPLES, file));
    try {
      await waitFor(page, n => document.querySelector('#page')?.textContent.includes(n), needle, 20000, file);
      check(`import ${file} renders content`, true);
    } catch (e) {
      const pageText = (await page.textContent('#page').catch(() => '')).slice(0, 200);
      check(`import ${file} renders content`, false, 'page starts: ' + JSON.stringify(pageText));
    }
  }
  // deep checks: epub nested-path chapter 2, pdf page 2
  const readerText = await page.textContent('#page');
  check('pdf page 2 text present', /Auditors arrived in November/.test(readerText));
  const libCount = await page.evaluate(() => document.querySelectorAll('#library .doc-card').length);
  check('library shows 4 docs', libCount === 4, 'count=' + libCount);
  // check epub chapter 2 (nested OPF path) — open the epub doc
  await page.evaluate(() => {
    const items = [...document.querySelectorAll('#library *')].filter(el => el.textContent.trim() === 'The Glass Orchard');
    (items[items.length - 1] || items[0])?.click();
  });
  await sleep(800);
  const epubText = await page.textContent('#page');
  check('epub chapter 1 present', /rang faintly when the wind/.test(epubText));
  check('epub nested chapter 2 present', /cider ran clear as window glass/.test(epubText), epubText.slice(0, 120));

  console.log('== 3. Model load (webgpu|fp32) + playback ==');
  await page.click('.s');                     // tap first sentence
  const t0 = Date.now();
  const ready = await waitFor(page,
    () => /^Ready/.test(document.querySelector('#model-label')?.textContent || '') &&
          document.querySelector('#model-label').textContent,
    null, 15 * 60 * 1000, 'model Ready', true);
  console.log(`   model ready in ${((Date.now() - t0) / 1000).toFixed(0)}s: ${ready}`);
  check('model ready on webgpu fp32', /webgpu · fp32/.test(ready), ready);

  await waitFor(page, () => document.querySelector('.s.active') && true, null, 120000, 'active sentence');
  check('sentence highlighted (.s.active)', true);
  const counter1 = await page.textContent('#counter');
  console.log('   counter:', counter1);
  await waitFor(page, () => {
    const b = document.querySelector('#counter b');
    return b && parseInt(b.textContent.replace(/,/g, '')) >= 2;
  }, null, 180000, 'counter >= 2');
  check('playback advanced to sentence 2', true);
  const amax1 = await page.evaluate(() => window.__audioMax);
  check('audio non-silent at destination', amax1 > 0.02, 'peak=' + amax1.toFixed(3));

  console.log('== 4. Voice + speed mid-listen ==');
  await page.evaluate(() => { window.__audioMax = 0; });
  await page.selectOption('#voice-quick', 'bf_emma');
  const speedSet = await page.evaluate(() => {
    const s = document.querySelector('#speed');
    s.value = '1.5'; s.dispatchEvent(new Event('input', { bubbles: true }));
    return [document.querySelector('#speed-out').textContent, document.querySelector('#speed2-out').textContent];
  });
  check('speed labels sync at 1.5×', speedSet[0] === '1.5×' && speedSet[1] === '1.5×', speedSet.join(','));
  const cBefore = await page.evaluate(() => parseInt(document.querySelector('#counter b')?.textContent.replace(/,/g, '') || '0'));
  await waitFor(page, prev => {
    const b = document.querySelector('#counter b');
    return b && parseInt(b.textContent.replace(/,/g, '')) > prev;
  }, cBefore, 180000, 'counter advance after voice/speed change');
  const amax2 = await page.evaluate(() => window.__audioMax);
  check('playback continues after voice+speed change', true);
  check('audio non-silent after voice change', amax2 > 0.02, 'peak=' + amax2.toFixed(3));

  console.log('== 5. Pause / resume ==');
  await page.click('#btn-play');
  await sleep(700);
  const paused = await page.evaluate(() => document.querySelector('#ic-pause').style.display === 'none');
  check('pause toggles icon back to play', paused);
  await page.click('#btn-play');
  await sleep(700);
  const resumed = await page.evaluate(() => document.querySelector('#ic-pause').style.display !== 'none');
  check('resume toggles icon to pause', resumed);

  console.log('== 6. Engine switch webgpu -> wasm ==');
  await page.click('#btn-settings');
  await sleep(400);
  await page.selectOption('#device-select', 'wasm');
  const t1 = Date.now();
  const ready2 = await waitFor(page,
    () => /^Ready.*wasm/.test(document.querySelector('#model-label')?.textContent || '') &&
          document.querySelector('#model-label').textContent,
    null, 15 * 60 * 1000, 'wasm model Ready', true);
  console.log(`   wasm ready in ${((Date.now() - t1) / 1000).toFixed(0)}s: ${ready2}`);
  check('model ready on wasm q8', /wasm · q8/.test(ready2), ready2);
  await page.click('#btn-close-settings');
  await sleep(300);
  await page.evaluate(() => { window.__audioMax = 0; });
  await page.click('.s >> nth=2');
  await waitFor(page, () => window.__audioMax > 0.02, null, 180000, 'audio after engine switch');
  check('audio plays on wasm after switch', true);

  console.log('== 7. Reload persistence ==');
  const counterBefore = await page.textContent('#counter');
  const titleBefore = await page.textContent('#doc-title');
  await page.reload({ waitUntil: 'load' });
  await sleep(2000);
  const titleAfter = await page.textContent('#doc-title');
  check('same doc reopens after reload', titleAfter.trim() === titleBefore.trim(), `${titleBefore} -> ${titleAfter}`);
  const posRestored = await page.evaluate(() => {
    const a = document.querySelector('.s.active');
    return a ? a.dataset.i : null;
  });
  console.log('   restored active sentence index:', posRestored, '| counter before reload:', counterBefore);
  check('position restored (active sentence present)', posRestored !== null);
  const libAfter = await page.evaluate(() => document.querySelectorAll('#library .doc-card').length);
  check('library persists 4 docs', libAfter === 4, 'count=' + libAfter);

  console.log('== 8. Media Session ==');
  const ms = await page.evaluate(() => ({
    state: navigator.mediaSession.playbackState,
    title: navigator.mediaSession.metadata?.title || null,
    artist: navigator.mediaSession.metadata?.artist || null,
    art: navigator.mediaSession.metadata?.artwork?.length || 0,
  }));
  check('media session metadata title = doc title', ms.title === titleAfter.trim(), JSON.stringify(ms));
  check('media session artist = Oplay', ms.artist === 'Oplay');
  check('media session artwork present', ms.art > 0);
  check('media session state paused after reload', ms.state === 'paused', ms.state);
  await page.click('.s');
  await waitFor(page, () => navigator.mediaSession.playbackState === 'playing', null, 300000, 'ms playing state');
  check('media session state playing during playback', true);

  const toasts = await page.evaluate(() => window.__toasts);
  console.log('\nToasts seen:', JSON.stringify(toasts));
  console.log('\nConsole errors (' + consoleErrors.length + '):');
  for (const e of [...new Set(consoleErrors)]) console.log('  -', e.slice(0, 300));
  console.log('\n==== RESULT:', failures.length === 0 ? 'ALL PASS' : failures.length + ' FAILURES ====');
  for (const f of failures) console.log('  FAIL:', f);
  await ctx.close();
  process.exit(failures.length ? 1 : 0);
})().catch(e => { console.error('FATAL:', e); process.exit(2); });
