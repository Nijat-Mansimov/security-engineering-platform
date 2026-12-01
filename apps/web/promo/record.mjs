// Records the SEP promo video (1920x1080) from the running local app.
//   PROMO_CONVERSION=<id> node promo/record.mjs   (dev server on :5173, backend up, demo account)
// Frames come from Chrome's screencast (CDP); they are encoded to MP4/WebM inside
// Chrome with MediaRecorder, so no ffmpeg is needed.
import { chromium } from 'playwright';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

const APP = 'http://localhost:5173';
const OUT = new URL('./out/', import.meta.url).pathname;
const W = 1920,
  H = 1080;
const brand = readFileSync(new URL('../public/brand/sep-logo-tagline-dark.svg', import.meta.url), 'utf8');
const acc = readFileSync(new URL('../DEV_ACCOUNTS.local.md', import.meta.url), 'utf8');
const password = acc.match(/username: demo\s+password: (\S+)/)[1];
const CONVERSION = process.env.PROMO_CONVERSION;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- sign in (not recorded)
const browser = await chromium.launch({ channel: 'chrome' });
{
  const ctx = await browser.newContext({ viewport: { width: W, height: H } });
  const page = await ctx.newPage();
  await page.goto(`${APP}/dashboard`);
  await page.getByLabel(/username/i).fill('demo');
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(`${APP}/dashboard`);
  await ctx.storageState({ path: join(OUT, 'state.json') });
  await ctx.close();
}

// ---------------------------------------------------------------- recorded session
const FRAMES = join(OUT, 'frames');
rmSync(FRAMES, { recursive: true, force: true });
mkdirSync(FRAMES, { recursive: true });
const ctx = await browser.newContext({
  viewport: { width: W, height: H },
  storageState: join(OUT, 'state.json'),
  colorScheme: 'dark',
});
await ctx.addInitScript(() => localStorage.setItem('sep.theme', 'dark'));
const page = await ctx.newPage();
const frames = []; // { file, t }
const cdp = await ctx.newCDPSession(page);
cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
  const t = metadata.timestamp;
  const last = frames[frames.length - 1];
  if (!last || t - last.t >= 1 / 40) {
    const file = `${String(frames.length).padStart(5, '0')}.jpg`;
    writeFileSync(join(FRAMES, file), Buffer.from(data, 'base64'));
    frames.push({ file, t, wall: Date.now() / 1000 });
  }
  cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});
await cdp.send('Page.startScreencast', {
  format: 'jpeg',
  quality: 90,
  maxWidth: W,
  maxHeight: H,
  everyNthFrame: 1,
});

const CAPTION_CSS = `
#promo-cap{position:fixed;left:64px;bottom:64px;z-index:2147483647;max-width:1100px;padding:26px 34px;
 border-radius:22px;background:rgba(7,11,17,.82);border:1px solid rgba(44,197,179,.45);
 box-shadow:0 30px 80px rgba(0,0,0,.45);backdrop-filter:blur(14px);color:#e6edf5;
 font-family:Inter,"Segoe UI",system-ui,sans-serif;opacity:0;transform:translateY(24px);
 transition:opacity .5s ease,transform .5s ease}
#promo-cap.on{opacity:1;transform:none}
#promo-cap b{display:block;font-size:46px;line-height:1.08;letter-spacing:-.02em;font-weight:800}
#promo-cap span{display:block;margin-top:10px;font-size:24px;color:#93a4b8}
#promo-cap i{display:inline-block;width:12px;height:12px;border-radius:3px;background:#2cc5b3;margin-right:12px}`;

async function caption(title, sub = '') {
  await page.evaluate(
    ([css, title, sub]) => {
      document.getElementById('promo-cap')?.remove();
      if (!document.getElementById('promo-css')) {
        const s = document.createElement('style');
        s.id = 'promo-css';
        s.textContent = css;
        document.head.append(s);
      }
      const d = document.createElement('div');
      d.id = 'promo-cap';
      d.innerHTML = `<b><i></i>${title}</b>${sub ? `<span>${sub}</span>` : ''}`;
      document.body.append(d);
      requestAnimationFrame(() => requestAnimationFrame(() => d.classList.add('on')));
    },
    [CAPTION_CSS, title, sub],
  );
}

async function scroll(total, ms = 2500) {
  const steps = Math.max(1, Math.round(ms / 16));
  for (let i = 0; i < steps; i++) {
    // ease-in-out
    const t0 = i / steps,
      t1 = (i + 1) / steps;
    const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
    await page.mouse.wheel(0, (ease(t1) - ease(t0)) * total);
    await wait(16);
  }
}

let inApp = false;

/** Fades to dark, opens `path` inside the running app (client-side navigation keeps the
 * in-memory session), waits until `ready` text is shown and loading is done, fades back. */
async function go(path, ready, settle = 500, extra = 350) {
  if (inApp) {
    await page.evaluate(() => {
      const c = document.createElement('div');
      c.id = 'promo-curtain';
      c.style.cssText =
        'position:fixed;inset:0;z-index:2147483646;background:#0a0f17;opacity:0;transition:opacity .35s ease;pointer-events:none';
      document.body.appendChild(c);
      requestAnimationFrame(() => requestAnimationFrame(() => (c.style.opacity = '1')));
    });
    await wait(400);
    await page.evaluate((to) => {
      document.getElementById('promo-cap')?.remove();
      window.history.pushState({}, '', to);
      window.dispatchEvent(new PopStateEvent('popstate'));
      window.scrollTo(0, 0);
    }, path);
  } else {
    await page.goto(`${APP}${path}`);
    inApp = true;
  }
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.getByText(ready, { exact: false }).first().waitFor({ timeout: 30000 });
  await page.waitForLoadState('networkidle').catch(() => {});
  await wait(extra);
  await page.evaluate(() => {
    const c = document.getElementById('promo-curtain');
    if (c) {
      c.style.opacity = '0';
      setTimeout(() => c.remove(), 450);
    }
  });
  await wait(settle);
}

async function card(inner, ms) {
  await page.setContent(`<!doctype html><html><body style="margin:0;height:100vh;display:flex;align-items:center;
    justify-content:center;flex-direction:column;background:radial-gradient(60% 60% at 50% 45%,#0e2e2b 0%,#0a0f17 60%);
    color:#e6edf5;font-family:Inter,'Segoe UI',system-ui,sans-serif;overflow:hidden">
    <style>.in{animation:in 1s cubic-bezier(.2,.8,.2,1) both}.d1{animation-delay:.35s}.d2{animation-delay:.7s}
    @keyframes in{from{opacity:0;transform:translateY(30px) scale(.98)}to{opacity:1;transform:none}}</style>${inner}</body></html>`);
  inApp = false;
  await wait(ms);
}

const logo = `<div class="in" style="width:760px">${brand}</div>`;

// 1. Intro
await card(
  `${logo}<p class="in d1" style="margin:56px 0 0;font-size:54px;font-weight:800;letter-spacing:-.02em">Detection engineering,
   <span style="background:linear-gradient(90deg,#2cc5b3,#f2a93b);-webkit-background-clip:text;color:transparent">run like software</span></p>`,
  3600,
);

// 2. Landing page
await go('/', 'run like software', 800);
await caption(
  'Your detection rules deserve a real engineering workflow',
  'Git · pull requests · validation · conversion · approved deployments',
);
await wait(2200);
await scroll(1100, 2600);
await wait(700);
await scroll(1300, 2600);
await wait(900);

// 3. Detections as code
await go('/demo/windows-detections/tree/rules', 'README.md');
await caption(
  'Detections as code',
  'Every rule lives in Git — clone over HTTPS or SSH, protect branches, browse history',
);
await wait(2000);
await page
  .getByRole('link', { name: 'credential-access', exact: true })
  .first()
  .click()
  .catch(() => {});
await wait(1200);
await page
  .getByRole('link', { name: /lsass-memory-access/ })
  .first()
  .click()
  .catch(() => {});
await wait(1200);
await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
await caption(
  'Readable rules, linked to the indexed detection',
  'YAML in the repo, a structured rule in the platform',
);
await wait(1500);
await scroll(500, 1600);
await wait(700);

// 4. Pull requests
await go('/demo/windows-detections/pulls/4', 'Office rule');
await caption(
  'Every change reviewed in a pull request',
  'Required checks, approvals and branch protection — like your code',
);
await wait(2200);
await scroll(700, 2200);
await wait(800);
await go('/demo/windows-detections/pulls/4/files', 'office-spawns-shell');
await caption('See exactly what changed', 'Diffs for every detection update');
await wait(2200);

// 5. Rules & validation
await go('/demo/windows-detections/rules', 'Certutil downloads a file');
await caption(
  'Validated on every push',
  'Schema, MITRE ATT&CK mapping and query syntax checks run automatically',
);
await wait(2600);

// 6. Coverage
await go('/demo/coverage', 'OS Credential Dumping', 500, 2500);
await caption('Know your ATT&CK coverage — and your gaps', 'The matrix updates as rules are merged');
await wait(2000);
await scroll(600, 2000);
await wait(900);

// 7. Conversion
if (CONVERSION) {
  await go(`/demo/conversions/${CONVERSION}`, 'Field mappings applied');
  await caption(
    'Convert XQL ⇄ SPL ⇄ KQL',
    'Deterministic, field-mapped and verified by a round trip — no guessing',
  );
  await wait(2400);
  await scroll(900, 2600);
  await wait(900);
  await scroll(900, 2600);
  await wait(1200);
}

// 8. Pricing
await go('/pricing', 'Plans for every detection team');
await caption('Start free', 'Community plan free forever · Team plan with a 14-day trial');
await wait(1200);
await scroll(450, 1800);
await wait(1500);

// 9. End card
await card(
  `${logo}<p class="in d1" style="margin:48px 0 0;font-size:44px;font-weight:800;letter-spacing:-.02em">
   Write · review · convert · ship detections</p>
   <p class="in d2" style="margin:18px 0 0;font-size:26px;color:#93a4b8">Built for SOC and detection-engineering teams</p>`,
  4200,
);

await cdp.send('Page.stopScreencast');
// Chrome only sends frames when the screen changes: the video ends at the real
// stop time, not at the last frame (a still end card would otherwise be cut).
const lastFrame = frames[frames.length - 1];
const endT = lastFrame.t + (Date.now() / 1000 - lastFrame.wall);
await ctx.close();
console.log(`captured ${frames.length} frames, ${(endT - frames[0].t).toFixed(1)} s`);

// ---------------------------------------------------------------- encode inside Chrome
const enc = await (await browser.newContext({ viewport: { width: 400, height: 300 } })).newPage();
await enc.route('http://promo.local/**', async (route) => {
  const name = new URL(route.request().url()).pathname.slice(1);
  if (name === '')
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><canvas></canvas>' });
  return route.fulfill({ contentType: 'image/jpeg', body: readFileSync(join(FRAMES, name)) });
});
await enc.goto('http://promo.local/');
const target = join(OUT, 'sep-promo');
let ext = '';
await enc.exposeFunction('saveChunk', (b64, mime) => {
  if (!ext) {
    ext = mime.includes('mp4') ? '.mp4' : '.webm';
    rmSync(target + ext, { force: true });
  }
  appendFileSync(target + ext, Buffer.from(b64, 'base64'));
});
const t0 = frames[0].t;
const list = frames.map((f) => ({ src: `http://promo.local/${f.file}`, at: (f.t - t0) * 1000 }));
const used = await enc.evaluate(
  async ({ list, total, W, H }) => {
    const canvas = document.querySelector('canvas');
    canvas.width = W;
    canvas.height = H;
    const g = canvas.getContext('2d');
    const types = ['video/mp4;codecs=avc1.640028', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
    const mime = types.find((t) => MediaRecorder.isTypeSupported(t));
    const load = (src) =>
      new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im);
        im.onerror = rej;
        im.src = src;
      });
    const cache = new Map();
    const get = (i) => {
      if (!cache.has(i)) cache.set(i, load(list[i].src));
      return cache.get(i);
    };
    g.drawImage(await get(0), 0, 0, W, H);
    for (let i = 1; i < Math.min(30, list.length); i++) get(i);
    const stream = canvas.captureStream(30);
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 14_000_000 });
    // Chunks must reach the file in order: one sequential write queue.
    let queue = Promise.resolve();
    rec.ondataavailable = (e) => {
      const blob = e.data;
      queue = queue.then(async () => {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000)
          bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        await window.saveChunk(btoa(bin), mime);
      });
    };
    const done = new Promise((r) => (rec.onstop = r));
    rec.start(1000);
    const start = performance.now();
    let shown = 0;
    await new Promise((finish) => {
      const tick = async () => {
        const now = performance.now() - start;
        let next = shown;
        while (next + 1 < list.length && list[next + 1].at <= now) next++;
        // Redraw on every tick: a canvas stream only emits frames when the canvas is
        // painted, so still scenes (the end card) would otherwise be dropped.
        g.drawImage(await get(next), 0, 0, W, H);
        if (next !== shown) {
          for (let i = shown; i < next; i++) cache.delete(i);
          shown = next;
          for (let i = next + 1; i < Math.min(next + 30, list.length); i++) get(i);
        }
        if (now >= total) finish();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    rec.stop();
    await done;
    await queue;
    return mime;
  },
  { list, total: (endT - t0) * 1000, W, H },
);
await browser.close();
rmSync(FRAMES, { recursive: true, force: true });
rmSync(join(OUT, 'state.json'), { force: true });
console.log('encoded as', used, '->', readdirSync(OUT));
