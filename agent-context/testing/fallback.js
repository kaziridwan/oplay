/* Oplay fallback test — headless shell has navigator.gpu but no adapter, so
   auto resolves to webgpu, engine init fails, and the app must toast and land
   on wasm|q8. Fresh profile each run. Run: node fallback.js */
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const APP = 'http://localhost:8377/';
const SAMPLES = path.join(__dirname, 'samples');
const PROFILE = path.join(__dirname, 'shell-profile');

const failures = [];
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  [' + extra + ']' : ''}`);
  if (!cond) failures.push(name);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'],
    viewport: { width: 1440, height: 900 },
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));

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
    window.__toasts = [];
    addEventListener('DOMContentLoaded', () => {
      const t = document.querySelector('#toast');
      if (t) new MutationObserver(() => { if (t.textContent) window.__toasts.push(t.textContent); })
        .observe(t, { childList: true, characterData: true, subtree: true });
    });
  });

  await page.goto(APP, { waitUntil: 'load' });
  await sleep(1200);
  const gpuState = await page.evaluate(async () => ({
    gpu: !!navigator.gpu,
    adapter: navigator.gpu ? !!(await navigator.gpu.requestAdapter().catch(() => null)) : false,
  }));
  console.log('env:', JSON.stringify(gpuState));
  check('env is gpu-present/adapter-absent', gpuState.gpu && !gpuState.adapter,
    'otherwise this test does not exercise the fallback');
  const label0 = await page.textContent('#model-label');
  check('label claims WebGPU available (the trap)', /WebGPU available/.test(label0), label0);

  await page.setInputFiles('#file-input', path.join(SAMPLES, 'sample.txt'));
  await page.waitForSelector('.s', { timeout: 20000 });
  await page.click('.s');

  // wait for Ready — must end up wasm|q8 after the webgpu attempt fails
  const t0 = Date.now();
  let ready = null;
  while (Date.now() - t0 < 12 * 60 * 1000) {
    ready = await page.evaluate(() => {
      const l = document.querySelector('#model-label')?.textContent || '';
      return /^Ready/.test(l) ? l : null;
    });
    if (ready) break;
    await sleep(500);
  }
  console.log(`ready in ${((Date.now() - t0) / 1000).toFixed(0)}s: ${ready}`);
  check('landed on wasm q8', /wasm · q8/.test(ready || ''), String(ready));
  const toasts = await page.evaluate(() => window.__toasts);
  console.log('toasts:', JSON.stringify(toasts));
  check('fallback toast fired', toasts.some(t => /WebGPU init failed/.test(t)));

  // and it actually plays
  let amax = 0;
  const t1 = Date.now();
  while (Date.now() - t1 < 180000) {
    amax = await page.evaluate(() => window.__audioMax);
    if (amax > 0.02) break;
    await sleep(500);
  }
  check('audio non-silent on fallback engine', amax > 0.02, 'peak=' + amax.toFixed(3));

  console.log('page errors:', JSON.stringify([...new Set(errors)].slice(0, 5)));
  console.log('\n==== RESULT:', failures.length === 0 ? 'ALL PASS' : failures.length + ' FAILURES ====');
  await ctx.close();
  process.exit(failures.length ? 1 : 0);
})().catch(e => { console.error('FATAL:', e); process.exit(2); });
