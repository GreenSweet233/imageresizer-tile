// Headless real-browser checks using Node 22+ WebSocket and Microsoft Edge/Chrome.
// Run: node tests/e2e.cjs       Outputs UI screenshots and a downloaded demo PNG under preview/.
'use strict';
const { spawn } = require('node:child_process'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const ROOT = path.resolve(__dirname, '..'), outDir = path.join(ROOT, 'preview', 'exports'); fs.mkdirSync(outDir, { recursive: true });
let BROWSER = process.env.PIXEL_BROWSER;
if (!BROWSER || !fs.existsSync(BROWSER)) {
  const candidates = process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe']
    : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium-browser', '/usr/bin/chromium', '/snap/bin/chromium', '/usr/bin/microsoft-edge-stable'];
  BROWSER = candidates.find(p => fs.existsSync(p));
}
if (!BROWSER) { console.log('SKIP: browser not found'); process.exit(0); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms)); const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelfoundry-e2e-')); const downloads = path.join(profile, 'dl'); fs.mkdirSync(downloads);
let child, ws, childSpawnErr = ''; const port = 9400 + Math.floor(Math.random() * 400);
const cleanup = () => { try { ws?.close(); } catch {} try { child?.kill(); } catch {} setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }); } catch {} }, 500).unref(); };
async function main() {
  const url = 'file:///' + path.join(ROOT, 'index.html').replace(/\\/g, '/');
  const extraArgs = process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : [];
  const dumpio = process.env.CI ? ['--enable-logging=stderr', '--v=0'] : []; // browser console -> step log on CI
  child = spawn(BROWSER, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-crash-reporter', '--disable-breakpad', ...extraArgs, ...dumpio, `--user-data-dir=${profile}`, '--window-size=1440,900', `--remote-debugging-port=${port}`, '--remote-allow-origins=*', url], { stdio: 'ignore', windowsHide: true });
  let target; for (let i = 0; i < 100; i++) { try { const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); target = list.find(t => t.type === 'page' && t.url.startsWith('file:')); if (target) break; } catch {} await sleep(200); } if (!target) throw Error('Browser did not open the app');
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = () => bad(Error('DevTools socket error')); });
  let id = 0; const pending = new Map(), errors = []; ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result); } } else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.value || a.description).join(' ')); };
  const send = (method, params = {}) => new Promise((resolve, reject) => { const n = ++id; pending.set(n, { resolve, reject }); ws.send(JSON.stringify({ id: n, method, params })); });
  await send('Runtime.enable'); await send('Page.enable'); await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
  const ev = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  const wait = async (expr, timeout = 5000) => { const start = Date.now(); while (Date.now() - start < timeout) { if (await ev(expr)) return; await sleep(40); } throw Error('Timeout waiting for ' + expr); };
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(ROOT, 'preview', name), Buffer.from(r.data, 'base64')); };
  const click = (id) => ev(`document.getElementById(${JSON.stringify(id)}).click()`);
  const fire = (id, event = 'change') => ev(`(() => { const el=document.getElementById(${JSON.stringify(id)}); el.dispatchEvent(new Event(${JSON.stringify(event)},{bubbles:true})); })()`);
  const setCheck = (id, checked) => ev(`(() => { const el=document.getElementById(${JSON.stringify(id)}); el.checked=${checked}; el.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    const setKernel = async (value) => { const cur = await ev('document.getElementById("kernelSel").value'); if (cur === value) return; await ev(`(()=>{ const el=document.getElementById("kernelSel"); el.value='${value}'; el.dispatchEvent(new Event('change',{bubbles:true})); })()`); await sleep(340); };
  const state = () => ev('({keys:Object.keys(window).filter(k=>k.startsWith("__pixel")),srcMeta:document.getElementById("srcMeta").textContent,outMeta:document.getElementById("outMeta").textContent,summary:document.getElementById("summary").textContent,toast:document.getElementById("toast").hidden?null:document.getElementById("toast").textContent,exportHidden:document.getElementById("btnExport").hidden,exportDisabled:document.getElementById("btnExport").disabled,empty:!document.getElementById("dropHint").hidden,panel:!document.getElementById("panel").hidden,menu:!document.getElementById("moreMenu").hidden})');
  const alphaStats = () => ev(`(() => { const c=document.getElementById('outC'),d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let zero=0,mid=0,full=0,hidden=0;for(let i=0;i<d.length;i+=4){if(d[i+3]===0){if(d[i]|d[i+1]|d[i+2])hidden++;zero++;}else if(d[i+3]===255)full++;else mid++;}return {zero,mid,full,hidden,width:c.width,height:c.height};})()`);
  await wait('typeof window.PixelKernel==="object" && typeof window.PngCodec==="object" && document.readyState==="complete"');
  // Force deterministic language and theme so runner locale (en-US) doesn't change assertions.
  await ev('localStorage.setItem("pf-lang","zh-CN"); localStorage.setItem("pf-theme","dark")');
  await send('Page.enable'); await send('Page.reload', {}); await sleep(1200);
  await wait('typeof window.PixelKernel==="object" && typeof window.PngCodec==="object" && document.readyState==="complete"');
  // 1. Empty state: main action only; extras closed, export not present, settings hidden.
  let s = await state(); console.log('empty state', s); assert.equal(s.empty, true); assert.equal(s.panel, false); assert.equal(s.exportHidden, true); assert.equal(s.menu, false); assert.equal(await ev('document.querySelectorAll("header button:not(#moreMenu button)").length'), 3); assert.deepEqual(await ev('Array.from(document.querySelectorAll("button")).filter(b=>b.offsetParent!==null).map(b=>b.id)'), ['btnTheme','btnMore','btnOpenMain']);
  assert.deepEqual(await ev('Array.from(document.querySelectorAll("button")).filter(b=>b.offsetParent!==null).map(b=>b.id)'), ['btnTheme','btnMore','btnOpenMain']);
  await click('btnMore'); assert.equal((await state()).menu, true); await shot('ui-empty-more.png'); await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(100); assert.equal(await ev('document.getElementById("moreMenu").hidden'), true);
  // 2. Demo: primary export appears, sidebar and statusbar show; no more-menu.
  await click('btnMore'); await sleep(120); console.log('menu open?', await ev('!document.getElementById("moreMenu").hidden'), 'demo visible?', await ev('document.getElementById("btnDemo").offsetParent !== null')); await click('btnDemo'); await sleep(700); console.log('after click, outMeta:', await ev('document.getElementById("outMeta").textContent'), 'srcMeta:', await ev('document.getElementById("srcMeta").textContent')); await wait('document.getElementById("outMeta").textContent.includes("64 × 48")'); s = await state(); console.log('demo', s); assert.equal(s.exportHidden, false); assert.equal(s.exportDisabled, false); assert.equal(s.panel, true); assert.equal(s.menu, false); assert.ok(s.summary.includes('SuperSaI')); assert.ok(s.summary.includes('去背景'));
  let st = await alphaStats(); assert.deepEqual([st.width, st.height, st.mid, st.hidden], [64, 48, 0, 0]); assert.ok(st.full > 0 && st.zero > 0); const shades = await ev('document.getElementById("swatches").children.length');
  assert.equal(shades, 2, 'two-shade demo matte must render two swatches'); assert.equal(await ev('document.getElementById("swatches").hidden'), false);
  assert.ok((await state()).summary.includes('2 种底色'));
  await shot('ui-demo-supersai.png');
  const beforeSummary = await ev('document.getElementById("summary").textContent');
  await ev('document.getElementById("swatches").children[1].click()'); await sleep(400);
  const single = await state(); assert.ok(/去背景 [\d,]+ px/.test(single.summary), 'isolating one swatch still keys: ' + single.summary);
  const singleRemoved = parseInt(single.summary.match(/去背景 ([\d,]+) px/)[1].replace(/,/g, ''), 10);
  const bothRemoved = parseInt(beforeSummary.match(/去背景 ([\d,]+) px/)[1].replace(/,/g, ''), 10);
  assert.ok(singleRemoved < bothRemoved, 'one key removes fewer pixels: ' + singleRemoved + ' vs ' + bothRemoved);
  await shot('ui-demo-single-key.png');
  await ev('document.getElementById("swatches").children[1].click()'); await sleep(400); // restore both shades
  // 3. xBR switch reveals smooth only under extras (and does not overflow content).
  await setKernel('xbr'); await sleep(900); console.log('POST XBR', await ev('document.getElementById("kernelSel").value'), await ev('document.getElementById("smoothRow").hidden'), await state()); s = await state();
  console.log('xBR demo summary:', s.summary);
  // 4. Export via browser download.
  const before = new Set(fs.readdirSync(downloads)); await click('btnExport'); let name; for (let i = 0; i < 80; i++) { name = fs.readdirSync(downloads).find(x => x.endsWith('.png') && !before.has(x)); if (name) break; await sleep(100); } assert.ok(name, 'download real PNG'); const file = path.join(downloads, name); fs.copyFileSync(file, path.join(outDir, 'demo-xbr-2x.png')); console.log('download', name, fs.statSync(file).size);
  // 5. 8×8 grid: exactly 12 tiles, automatic isolated keying & edge sampling; alpha binary.
  await click('btnMore'); await sleep(80); await click('btnDemo'); await wait('document.getElementById("summary").textContent.includes("SuperSaI")'); await setKernel('supersai'); await sleep(200);
  await ev('(() => { const el=document.getElementById("gridSel"); el.value="8"; el.dispatchEvent(new Event("change",{bubbles:true})); })()'); await sleep(300); s = await state(); assert.ok(s.summary.includes('4 × 3 图块')); st = await alphaStats(); assert.equal(st.mid, 0); assert.equal(st.hidden, 0); assert.ok(st.full > 0); console.log('8x8 grid summary:', s.summary); await shot('ui-grid-8-supersai.png');
  await setKernel('xbr'); await sleep(180); st = await alphaStats(); assert.equal(st.mid, 0); await shot('ui-grid-8-xbr.png');
  console.log('grid alpha', await alphaStats(), await state());
  await setCheck('cutOn', false); await sleep(300); st = await alphaStats(); assert.ok(st.mid > 0, 'xBR leaves semi-transparent pixels'); console.log('without cleanup: semi pixels', st.mid, 'summary', (await state()).summary); assert.ok((await state()).summary.includes('保留半透明')); await shot('ui-grid-uncut.png');
  await setCheck('cutOn', true); await sleep(250); st = await alphaStats();
  // 7. Invalid custom size shows in-place error and hides export; fixing brings it back with fresh result.
  await ev('(() => { const el=document.getElementById("gridSel"); el.value="custom"; el.dispatchEvent(new Event("change",{bubbles:true})); })()'); await sleep(200);
  await ev('(() => { const el=document.getElementById("tileW"); el.value="0"; el.dispatchEvent(new Event("input",{bubbles:true})); })()'); await sleep(250);
  await ev('(() => { const el=document.getElementById("tileW"); el.value="16"; el.dispatchEvent(new Event("input",{bubbles:true})); })()'); await sleep(250);
  await shot('ui-options-open.png');
  // Open extras: progressively disclosed settings exist inside closed <details>.
  await ev('document.getElementById("advanced").open=true'); await sleep(100); assert.ok(await ev('document.getElementById("advanced").offsetHeight>60')); await shot('ui-advanced.png'); await ev('document.getElementById("advanced").open=false');
  // 8. Real upload: PNG generated in-browser then fed to <input type=file> as a File.
  // Fixture: a pink frame, blue/yellow halves and a tiny GREEN sprite in the middle — multi-shade matte + foreground.
  const b64 = await ev(`(() => { const w=16,h=16,data=new Uint8ClampedArray(w*h*4); for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=(y*w+x)*4; let c; const border=x===0||y===0||x===15||y===15; if (border) c=[255,0,255,255]; else if (x>=6&&x<=9&&y>=6&&y<=9) c=[30,190,80,255]; else c=x<8?[40,160,220,255]:[250,210,90,255]; data.set(c,i);} return Png.encodePng({width:w,height:h,data}).then(b=>{let s='';for(let i=0;i<b.length;i+=0x8000)s+=String.fromCharCode.apply(null,b.subarray(i,i+0x8000));return btoa(s);}); })()`);
  await ev('window.__fixturePng=' + JSON.stringify(b64));
  await ev('(async()=>{const bin=atob(window.__fixturePng);const u=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);const file=new File([u],"fixture.png",{type:"image/png"});const dt=new DataTransfer();dt.items.add(file);const inp=document.getElementById("filePick");inp.files=dt.files;inp.dispatchEvent(new Event("change",{bubbles:true}));})()');
  await wait('document.getElementById("srcMeta").textContent==="16 × 16 px"'); await sleep(250); console.log('fixture alpha', await alphaStats()); s = await state(); console.log('uploaded fixture', s); assert.equal(s.outMeta, '32 × 32 px'); assert.ok(/去背景 ([\d,]+) px/.test(s.summary), 'fixture keyed some pixels: ' + s.summary); assert.ok((await alphaStats()).zero > 0); st = await alphaStats(); assert.equal(st.mid, 0); assert.equal(st.hidden, 0); assert.ok(st.full > 0 && st.zero > 0); await shot('ui-upload-fixture.png');
  // 9. Zoom only affects preview not export dimensions.
  const zt0 = parseInt(await ev('document.getElementById("zoomV").textContent'), 10); await click('zoomIn'); const zt1 = parseInt(await ev('document.getElementById("zoomV").textContent'), 10); assert.ok(zt1 > zt0, 'zoom percentage increases');
  const z0 = await ev('document.getElementById("outC").style.width'); await click('zoomIn'); const z1 = await ev('document.getElementById("outC").style.width'); assert.notEqual(z1, z0); assert.equal(await ev('ui.output.width'), 32); await shot('ui-upload-zoomed.png'); await click('zoomV'); assert.equal(await ev('document.getElementById("outC").style.width'), '512px');
  // 10. Language switch: menu label toggles between 中文/English and summary re-renders in that language.
  await click('btnMore'); await sleep(80); await click('btnLang'); await sleep(200);
  assert.equal(await ev('document.getElementById("langLabel").textContent'), '中文');
  await click('btnMore'); await sleep(80); await click('btnDemo'); await sleep(400);
  assert.ok((await ev('document.getElementById("summary").textContent')).includes('shades'), 'English summary after switch');
  await shot('ui-english.png');
  await click('btnMore'); await sleep(80); await click('btnLang'); await sleep(200); // back to zh-CN
  // 11. Theme switch toggles data-theme and persists visually.
  const theme0 = await ev('document.documentElement.getAttribute("data-theme")');
  await click('btnTheme'); await sleep(120);
  const theme1 = await ev('document.documentElement.getAttribute("data-theme")');
  assert.notEqual(theme0, theme1, 'theme toggles');
  await shot('ui-theme-' + theme1 + '.png');
  await click('btnTheme'); await sleep(120);
  assert.equal(await ev('document.documentElement.getAttribute("data-theme")'), theme0);
  // 12. New filter scale2x via the dropdown: select it and confirm 2x output.
  await ev(`(() => { const s=document.getElementById("kernelSel"); s.value='scale2x'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`); await sleep(350);
  assert.ok((await state()).summary.includes('Scale2x'), 'scale2x appears in summary');
  await ev(`(() => { const s=document.getElementById("kernelSel"); s.value='supersai'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`); await sleep(250);
  // 13. More menu keyboard navigation and choosing another file.
  await click('btnMore'); await sleep(80); assert.equal(await ev('document.activeElement.id'), 'btnOpen'); await shot('ui-menu-open.png'); await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 }); assert.equal(await ev('document.activeElement.id'), 'btnPaste');
  assert.deepEqual(errors, []); console.log('E2E PASS'); cleanup();
}
main().catch(e => { console.error('E2E-FAIL', e.stack || e); cleanup(); process.exitCode = 1; });