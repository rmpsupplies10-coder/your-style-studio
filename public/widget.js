/* Atelier.AI Virtual Try-On Widget v2.0

   Embed:
     <script src="https://yourdomain.com/widget.js" data-brand-key="atl_xxx" defer></script>

   Or, with no database, against this app's own /api/try-on endpoint:
     <script src="https://yourdomain.com/widget.js" data-direct defer></script>

   Product page button:
     <button data-atelier-tryon
             data-image="https://..."            required, publicly reachable
             data-name="Product name"
             data-category="Hoodies"
             data-price="$99.95"
             data-variants='[{"id":1,"size":"M","available":true}]'
             data-size-chart='{"M":[95,102]}'>   optional, body chest range in cm
       Try It On
     </button>

   data-variants also accepts Shopify's `product.variants | json`. See shopify/atelier-try-on.liquid.

   "Add to cart" first fires a cancelable `atelier:add-to-cart` event on document with
   { variantId, size, name }. Call preventDefault() to handle it yourself; otherwise the
   widget posts to Shopify's /cart/add.js.

   Programmatic: AtelierAI.open({ imageUrl, name, category, price, variants, sizeChart })
*/
(function () {
  'use strict';
  if (window.AtelierAI) return;

  const SCRIPT = document.currentScript || document.querySelector('script[data-brand-key], script[data-direct]');
  const API_KEY = SCRIPT?.getAttribute('data-brand-key') || '';
  const PROJECT_URL = 'https://falduaupewdujamxwqvy.supabase.co';
  const API_BASE = SCRIPT?.getAttribute('data-api-url') || `${PROJECT_URL}/functions/v1`;
  const JOB_URL = `${PROJECT_URL}/rest/v1/rpc/get_widget_job`;
  const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZhbGR1YXVwZXdkdWphbXh3cXZ5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg1NzIxODcsImV4cCI6MjA5NDE0ODE4N30.L3vJV3A1Nhc0B-AXjdFBBE94eO320vLg4OFBB6T6EiI'; // public by design

  // Direct mode: one request returns the image itself, and nothing is stored online.
  const DIRECT_URL = SCRIPT?.hasAttribute('data-direct') ? new URL('/api/try-on', SCRIPT.src).href : null;

  const POLL_MS = 3000;
  const TIMEOUT_MS = 3 * 60 * 1000;
  const STORE_KEY = 'atelier-tryon-v2';

  // ── Session: one upload covers every product until the tab closes ────
  const session = { photo: null, fit: null, results: {} };
  try {
    Object.assign(session, JSON.parse(sessionStorage.getItem(STORE_KEY) || '{}'));
  } catch (_) { /* storage blocked or corrupt: start fresh */ }

  function saveSession() {
    try {
      sessionStorage.setItem(STORE_KEY, JSON.stringify(session));
    } catch (_) { /* storage blocked or full: photo lasts for this page only */ }
  }

  // ── Helpers ──────────────────────────────────────────────────────────
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

  function parseJson(text) {
    if (!text) return null;
    try { return JSON.parse(text); } catch (_) {
      console.warn('[Atelier] Ignoring invalid JSON in a data attribute:', text);
      return null;
    }
  }

  const jpegPart = (dataUrl) => ({ data: dataUrl.split(',')[1], mimeType: 'image/jpeg' });

  async function urlToJpegDataUrl(url) {
    const resp = await fetch(url).catch(() => null);
    if (!resp?.ok) throw new Error("Couldn't load the product image. Try again.");
    return fileToJpegDataUrl(await resp.blob());
  }

  function fileToJpegDataUrl(file, maxPx = 1200) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const scale = Math.min(1, maxPx / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; // JPEG has no alpha
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/jpeg', 0.88));
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("We couldn't open that file. Use a JPG or PNG photo."));
      };
      img.src = url;
    });
  }

  // ── Sizing ───────────────────────────────────────────────────────────
  // Body chest ranges in cm. Generic; merchants should pass their own data-size-chart.
  const DEFAULT_CHART = {
    XS: [81, 88], S: [88, 95], M: [95, 102], L: [102, 109],
    XL: [109, 117], '2XL': [117, 125], '3XL': [125, 133],
  };
  const SIZE_ALIASES = {
    XSMALL: 'XS', EXTRASMALL: 'XS', SMALL: 'S', MEDIUM: 'M', LARGE: 'L',
    XLARGE: 'XL', EXTRALARGE: 'XL', XXL: '2XL', XXXL: '3XL',
  };
  const TOPS = /hood|jumper|sweat|crew|fleece|tee\b|tees\b|shirt|polo|blouse|knit|cardigan|jacket|coat|blazer|parka|anorak|windbreaker|bomber|trench|vest|tank|jersey|singlet|\btops?\b|outerwear/i;
  const NOT_TOPS = /pants?\b|jeans?\b|shorts\b|trousers?\b|skirts?\b|trackies|joggers?\b|shoes?\b|sneakers?\b|socks?\b|\bcaps?\b|\bhats?\b|beanie|\bbags?\b/i;

  function normSize(size) {
    const key = String(size ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return SIZE_ALIASES[key] || key;
  }

  function normVariants(raw) {
    if (!Array.isArray(raw)) return [];
    const optionKey = ['option1', 'option2', 'option3'].find((k) =>
      raw.some((v) => DEFAULT_CHART[normSize(v[k])])
    ) || 'option1';
    const variants = raw
      .map((v) => ({ id: v.id, size: v.size ?? v[optionKey], available: v.available !== false }))
      .filter((v) => v.id != null && v.size);
    // Two variants with one size means another option (e.g. colour) is in play. We can't tell
    // which one the shopper wants, so leave the cart to the product page.
    const unique = new Set(variants.map((v) => normSize(v.size)));
    return unique.size === variants.length ? variants : [];
  }

  function canSize(item) {
    const text = `${item.name} ${item.category}`;
    return TOPS.test(text) && !NOT_TOPS.test(text);
  }

  // Rough linear estimate from adult height and weight. A measured chest always wins.
  function estimateChest({ height, weight, chest }) {
    return chest || 102 + 0.58 * (weight - 84) - 0.15 * (height - 178);
  }

  function recommendSize(item, fit) {
    if (!fit || !canSize(item)) return null;
    const chart = {};
    Object.entries(item.sizeChart || DEFAULT_CHART).forEach(([k, range]) => { chart[normSize(k)] = range; });

    // Only consider sizes this product comes in, smallest first.
    const sold = item.variants.length ? item.variants.map((v) => normSize(v.size)) : Object.keys(chart);
    const sizes = sold.filter((s) => Array.isArray(chart[s])).sort((a, b) => chart[a][0] - chart[b][0]);
    if (!sizes.length) return null;

    const chest = estimateChest(fit);
    if (chest < chart[sizes[0]][0] - 4 || chest > chart[sizes[sizes.length - 1]][1] + 4) {
      return { size: null };
    }
    let i = sizes.findIndex((s) => chest < chart[s][1]);
    if (i === -1) i = sizes.length - 1;
    if (fit.style === 'relaxed') i = Math.min(i + 1, sizes.length - 1);
    return { size: sizes[i] };
  }

  // ── State ────────────────────────────────────────────────────────────
  const state = {
    item: null,
    view: 'photo',      // photo | generating | result
    error: null,
    cartError: null,
    selectedSize: null, // normalised
    editingFit: false,
    cart: 'idle',       // idle | adding | added
  };

  // ── CSS ──────────────────────────────────────────────────────────────
  const CSS = `
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    :host { all: initial; }
    .overlay {
      position: fixed; inset: 0; z-index: 2147483647; background: rgba(0,0,0,.65);
      display: flex; align-items: center; justify-content: center; padding: 24px;
      opacity: 0; visibility: hidden; transition: opacity .2s, visibility .2s;
      font: 400 14px/1.45 -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif; color: #111;
    }
    .overlay.visible { opacity: 1; visibility: visible; }
    .modal {
      position: relative; background: #fff; width: 100%; max-width: 880px; height: min(640px, 92vh);
      display: grid; grid-template-columns: 1.05fr 1fr; overflow: hidden;
    }
    .stage { position: relative; background: #ededeb; min-height: 0; overflow: hidden; }
    .stage > img { width: 100%; height: 100%; object-fit: contain; display: block; }
    .stage.busy > img { filter: brightness(.6); }
    .panel { padding: 28px 28px 20px; overflow-y: auto; display: flex; flex-direction: column; gap: 18px; }
    button, input { font: inherit; color: inherit; }
    button { cursor: pointer; }
    button:disabled { cursor: not-allowed; }
    :focus-visible { outline: 2px solid #1f5eff; outline-offset: 2px; }

    .close { position: absolute; top: 10px; right: 10px; z-index: 3; width: 44px; height: 44px; border: 0; background: #fff; font-size: 20px; line-height: 1; }
    h2 { font-size: 22px; line-height: 1.15; font-weight: 800; padding-right: 36px; }
    .item { display: flex; gap: 12px; align-items: center; }
    .item img { width: 56px; height: 70px; object-fit: cover; background: #ededeb; }
    .item strong { display: block; font-weight: 600; }
    .muted { color: #666; font-size: 13px; }

    .btn { width: 100%; min-height: 50px; padding: 0 16px; border: 2px solid #111; background: #111; color: #fff; font-weight: 700; }
    .btn:hover:not(:disabled) { background: #333; border-color: #333; }
    .btn:disabled { background: #d5d5d3; border-color: #d5d5d3; color: #6a6a6a; }
    .btn.alt { background: #fff; color: #111; }
    .btn.alt:hover { background: #f2f2f0; }
    .link { border: 0; background: none; text-decoration: underline; text-underline-offset: 3px; padding: 6px 0; font-size: 13px; }
    .row { display: flex; gap: 18px; flex-wrap: wrap; align-items: center; }
    a.link { color: inherit; }

    .drop {
      position: absolute; inset: 20px; border: 2px dashed #9a9a96; display: flex; flex-direction: column;
      align-items: center; justify-content: center; gap: 6px; text-align: center; padding: 20px; cursor: pointer;
    }
    .drop.over { border-color: #111; background: #e2e2df; }
    .drop svg { width: 88px; height: 120px; margin-bottom: 8px; }
    .drop b { font-size: 16px; }
    input[type=file] { position: absolute; width: 1px; height: 1px; opacity: 0; }
    input[type=file]:focus-visible + .drop { outline: 2px solid #1f5eff; outline-offset: 2px; }
    .tips { padding-left: 18px; color: #444; }
    .tips li { margin-bottom: 4px; }

    .status { position: absolute; left: 0; right: 0; bottom: 0; padding: 16px 20px; background: #111; color: #fff; font-weight: 600; }
    .bar { height: 3px; background: rgba(255,255,255,.35); margin-top: 10px; overflow: hidden; }
    .bar i { display: block; height: 100%; width: 35%; background: #fff; animation: slide 1.4s ease-in-out infinite; }
    @keyframes slide { from { transform: translateX(-100%); } to { transform: translateX(290%); } }

    .sizing { border-top: 1px solid #ddd; padding-top: 16px; display: grid; gap: 12px; }
    .sizing h3 { font-size: 14px; font-weight: 700; }
    .fields { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; align-items: end; }
    .fields label { font-size: 12px; color: #444; }
    .fields input { width: 100%; height: 44px; border: 1px solid #8a8a86; padding: 0 10px; margin-top: 4px; font-size: 16px; border-radius: 0; }
    .styles { display: flex; gap: 16px; border: 0; }
    .styles label { display: flex; gap: 6px; align-items: center; min-height: 32px; }
    .sizes { display: flex; flex-wrap: wrap; gap: 8px; }
    .size { min-width: 48px; height: 44px; padding: 0 12px; border: 1px solid #8a8a86; background: #fff; font-weight: 600; }
    .size[aria-pressed=true] { background: #111; border-color: #111; color: #fff; }
    .size:disabled { color: #767676; border-color: #ddd; text-decoration: line-through; }

    .error { background: #fdecea; color: #97180c; padding: 10px 12px; font-size: 13px; }
    .foot { margin-top: auto; font-size: 12px; color: #666; }

    @media (max-width: 720px) {
      .overlay { padding: 0; align-items: flex-end; }
      .modal { height: 94vh; height: 94dvh; grid-template-columns: 1fr; grid-template-rows: 46% 1fr; }
      .panel { padding: 20px 18px 16px; }
    }
    @media (prefers-reduced-motion: reduce) { .overlay { transition: none; } .bar i { animation-duration: 4s; } }
  `;

  // ── Views ────────────────────────────────────────────────────────────
  const errorHtml = (msg) => (msg ? `<p class="error" role="alert">${esc(msg)}</p>` : '');

  function itemHtml() {
    const { imageUrl, name, price } = state.item;
    return `<div class="item"><img src="${esc(imageUrl)}" alt="">
      <div><strong>${esc(name)}</strong>${price ? `<span class="muted">${esc(price)}</span>` : ''}</div></div>`;
  }

  function stageHtml() {
    if (state.view === 'result') {
      return `<div class="stage"><img src="${esc(session.results[state.item.imageUrl])}" alt="AI preview of you wearing ${esc(state.item.name)}"></div>`;
    }
    if (session.photo) {
      const busy = state.view === 'generating';
      return `<div class="stage ${busy ? 'busy' : ''}"><img src="${session.photo}" alt="Your photo">
        ${busy ? '<div class="status" role="status">Putting it on you. This can take up to a minute.<div class="bar"><i></i></div></div>' : ''}</div>`;
    }
    return `<div class="stage">
      <input type="file" id="file" accept="image/*">
      <label class="drop" for="file" id="drop">
        <svg viewBox="0 0 88 120" fill="none" stroke="#777" stroke-width="2" aria-hidden="true">
          <circle cx="44" cy="18" r="12"/><path d="M28 38h32l14 34-8 4-10-20v58H46V80h-4v34H32V56L22 76l-8-4z"/></svg>
        <b>Add a photo of yourself</b><span class="muted">Tap to choose one, or drop it here</span>
      </label></div>`;
  }

  function sizingHtml() {
    const { item } = state;
    const rec = recommendSize(item, session.fit);
    const sizes = item.variants.length ? `<div class="sizes" role="group" aria-label="Size">
      ${item.variants.map((v) => `<button type="button" class="size" data-size="${esc(normSize(v.size))}"
        aria-pressed="${state.selectedSize === normSize(v.size)}" ${v.available ? '' : 'disabled'}>${esc(v.size)}</button>`).join('')}</div>` : '';

    let advice = '';
    if (canSize(item)) {
      if (!session.fit || state.editingFit) {
        const f = session.fit || {};
        advice = `<form id="fit" class="sizing" style="border:0;padding:0" novalidate>
          <div class="fields">
            <label>Height (cm)<input name="height" inputmode="decimal" value="${esc(f.height || '')}"></label>
            <label>Weight (kg)<input name="weight" inputmode="decimal" value="${esc(f.weight || '')}"></label>
            <label>Chest (cm), optional<input name="chest" inputmode="decimal" value="${esc(f.chest || '')}"></label>
          </div>
          <fieldset class="styles" aria-label="How you like it to fit">
            <label><input type="radio" name="style" value="regular" ${f.style === 'relaxed' ? '' : 'checked'}> Regular fit</label>
            <label><input type="radio" name="style" value="relaxed" ${f.style === 'relaxed' ? 'checked' : ''}> Roomier fit</label>
          </fieldset>
          <p class="error" id="fit-error" role="alert" hidden></p>
          <button class="btn alt">Find my size</button></form>`;
      } else if (rec) {
        const variant = item.variants.find((v) => normSize(v.size) === rec.size);
        const text = !rec.size
          ? 'Your measurements fall outside this size range. Check the size chart before ordering.'
          : `We suggest <b>${esc(variant ? variant.size : rec.size)}</b>${variant && !variant.available ? ', which is sold out' : ''}. ${session.fit.chest ? 'Based on your chest measurement.' : 'Estimated from your height and weight.'}`;
        advice = `<p>${text} <button type="button" class="link" id="edit-fit">Change details</button></p>`;
      }
    }
    if (!sizes && !advice) return '';
    return `<section class="sizing"><h3>Your size</h3>${advice}${sizes}</section>`;
  }

  function cartHtml() {
    if (!state.item.variants.length) return '';
    const label = state.cart === 'added' ? 'Added to cart'
      : state.cart === 'adding' ? 'Adding…'
      : state.selectedSize ? 'Add to cart' : 'Select a size';
    return `${errorHtml(state.cartError)}<button class="btn" id="cart" ${state.selectedSize && state.cart === 'idle' ? '' : 'disabled'}>${label}</button>`;
  }

  function panelHtml() {
    if (state.view === 'result') {
      return `<h2>Here's your look</h2>${itemHtml()}${sizingHtml()}${cartHtml()}
        <div class="row"><button class="link" id="again">Generate again</button>
          <button class="link" id="remove">Use a different photo</button>
          <a class="link" href="${esc(session.results[state.item.imageUrl])}" ${DIRECT_URL ? 'download="try-on.jpg">Save image' : 'target="_blank" rel="noopener">Open full image'}</a></div>
        <p class="foot">AI preview. Colour, fit and small details can differ from the real item.</p>`;
    }
    if (state.view === 'generating') {
      return `<h2>Working on your look</h2>${itemHtml()}${sizingHtml()}
        <p class="foot">You can close this and keep browsing this page. Your look will be here when you reopen it.</p>`;
    }
    return `<h2>Try it on</h2>${itemHtml()}${errorHtml(state.error)}
      ${session.photo
        ? `<button class="btn" id="generate">Try it on</button>
           <button class="link" id="remove">Use a different photo</button>`
        : `<ul class="tips"><li>Face the camera, arms relaxed</li><li>Show at least head to hips</li>
             <li>Good light, only you in the shot</li></ul>`}
      <p class="foot">Your photo is sent to our AI provider to create the preview. We don't save the photo you upload; it stays in this browser tab so you can try other items. ${DIRECT_URL ? 'The finished preview is not stored online either.' : 'The finished preview is stored online.'} Only upload photos of yourself.</p>`;
  }

  // ── Widget ───────────────────────────────────────────────────────────
  let host, root, overlay, lastFocus, prevOverflow;
  const running = new Map(); // imageUrl -> run token, so stale jobs can't overwrite newer ones

  function inject() {
    if (host) return;
    host = document.createElement('div');
    host.id = 'atelier-ai-widget';
    document.body.appendChild(host);
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style><div class="overlay"><div class="modal" role="dialog" aria-modal="true" aria-label="Virtual try-on" tabindex="-1">
      <button class="close" aria-label="Close">✕</button><div id="view" style="display:contents"></div></div></div>`;
    overlay = root.querySelector('.overlay');
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
    root.querySelector('.close').addEventListener('click', close);
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
      if (e.key !== 'Tab') return;
      const els = [...overlay.querySelectorAll('button:not(:disabled), input, a[href]')];
      const first = els[0], last = els[els.length - 1];
      if (e.shiftKey && (root.activeElement === first || root.activeElement.matches('.modal'))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && root.activeElement === last) { e.preventDefault(); first.focus(); }
    });
  }

  function open(garment) {
    inject();
    const item = {
      imageUrl: new URL(garment.imageUrl, location.href).href,
      name: garment.name || 'This item',
      category: garment.category || '',
      price: garment.price || '',
      variants: normVariants(garment.variants),
      sizeChart: garment.sizeChart || null,
    };
    Object.assign(state, { item, error: null, cartError: null, selectedSize: null, editingFit: false, cart: 'idle' });
    state.view = running.has(item.imageUrl) ? 'generating' : session.results[item.imageUrl] ? 'result' : 'photo';
    preselectSize();
    render();
    if (!overlay.classList.contains('visible')) {
      lastFocus = document.activeElement;
      prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      overlay.classList.add('visible');
    }
    root.querySelector('.modal').focus();
  }

  function close() {
    overlay.classList.remove('visible');
    document.body.style.overflow = prevOverflow;
    lastFocus?.focus?.();
  }

  function preselectSize() {
    const rec = recommendSize(state.item, session.fit);
    if (rec?.size && state.item.variants.some((v) => v.available && normSize(v.size) === rec.size)) {
      state.selectedSize = rec.size;
    }
  }

  function render() {
    const active = root.activeElement;
    const focusKey = active?.id ? `#${active.id}` : active?.dataset?.size ? `[data-size="${window.CSS.escape(active.dataset.size)}"]` : null;
    const scroll = root.querySelector('.panel')?.scrollTop || 0;
    root.getElementById('view').innerHTML = `${stageHtml()}<div class="panel">${panelHtml()}</div>`;
    root.querySelector('.panel').scrollTop = scroll;
    bind();
    if (!active) return;
    if (focusKey) root.querySelector(focusKey)?.focus();
    // The control may be gone or disabled now; keep focus inside so Escape and Tab still work.
    if (!root.activeElement) root.querySelector('.modal').focus();
  }

  function bind() {
    const on = (id, event, fn) => root.getElementById(id)?.addEventListener(event, fn);
    on('file', 'change', (e) => usePhoto(e.target.files[0]));
    on('drop', 'dragover', (e) => { e.preventDefault(); e.currentTarget.classList.add('over'); });
    on('drop', 'dragleave', (e) => e.currentTarget.classList.remove('over'));
    on('drop', 'drop', (e) => { e.preventDefault(); usePhoto(e.dataTransfer.files[0]); });
    on('generate', 'click', generate);
    on('again', 'click', generate);
    on('remove', 'click', removePhoto);
    on('edit-fit', 'click', () => { state.editingFit = true; render(); });
    on('fit', 'submit', submitFit);
    on('cart', 'click', addToCart);
    root.querySelectorAll('[data-size]').forEach((el) => el.addEventListener('click', () => {
      Object.assign(state, { selectedSize: el.dataset.size, cart: 'idle', cartError: null });
      render();
    }));
  }

  async function usePhoto(file) {
    if (!file) return;
    try {
      session.photo = await fileToJpegDataUrl(file);
      session.results = {};
      state.error = null;
      saveSession();
    } catch (e) {
      state.error = e.message;
    }
    render();
  }

  function removePhoto() {
    session.photo = null;
    session.results = {};
    running.clear();
    saveSession();
    state.view = 'photo';
    state.error = null;
    render();
  }

  function submitFit(e) {
    e.preventDefault();
    const data = new FormData(e.target);
    const num = (k) => parseFloat(String(data.get(k)).replace(',', '.')) || 0;
    const fit = { height: num('height'), weight: num('weight'), chest: num('chest'), style: data.get('style') };
    const within = (v, lo, hi) => v >= lo && v <= hi;
    const error = fit.chest
      ? (within(fit.chest, 60, 180) ? '' : 'Enter your chest in centimetres, between 60 and 180.')
      : within(fit.height, 130, 220) && within(fit.weight, 35, 220) ? ''
      : 'Enter your height in centimetres and weight in kilograms, or just your chest.';
    if (error) {
      const el = root.getElementById('fit-error');
      el.textContent = error;
      el.hidden = false;
      return;
    }
    session.fit = fit;
    saveSession();
    state.editingFit = false;
    state.selectedSize = null;
    preselectSize();
    render();
  }

  async function addToCart() {
    const { item } = state;
    const variant = item.variants.find((v) => normSize(v.size) === state.selectedSize);
    if (!variant) return;
    const event = new CustomEvent('atelier:add-to-cart', {
      cancelable: true,
      detail: { variantId: variant.id, size: variant.size, name: item.name },
    });
    state.cartError = null;
    let next = 'added';
    if (document.dispatchEvent(event)) { // nobody handled it: use Shopify's cart
      state.cart = 'adding';
      render();
      try {
        const base = window.Shopify?.routes?.root || '/';
        const resp = await fetch(`${base}cart/add.js`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ items: [{ id: variant.id, quantity: 1 }] }),
        });
        if (!resp.ok) {
          const body = await resp.json().catch(() => ({}));
          throw new Error(body.description || "We couldn't add that to your cart. Try again.");
        }
        document.dispatchEvent(new CustomEvent('atelier:added-to-cart', { detail: event.detail }));
      } catch (e) {
        next = 'idle';
        if (state.item === item) state.cartError = e.message;
      }
    }
    if (state.item !== item) return;
    state.cart = next;
    render();
  }

  // ── Generation ───────────────────────────────────────────────────────
  async function generate() {
    const { item } = state;
    if (!session.photo || running.has(item.imageUrl)) return;
    const token = {};
    running.set(item.imageUrl, token);
    state.view = 'generating';
    state.error = null;
    render();

    let error = null;
    try {
      const isCurrent = () => running.get(item.imageUrl) === token;
      const url = await (DIRECT_URL ? requestDirect(item) : requestJob(item, isCurrent));
      if (running.get(item.imageUrl) !== token) return; // photo was changed meanwhile
      session.results[item.imageUrl] = url;
      saveSession();
    } catch (e) {
      error = e.message || 'Something went wrong. Try again.';
    }
    if (running.get(item.imageUrl) !== token) return;
    running.delete(item.imageUrl);
    if (state.item.imageUrl !== item.imageUrl) return;
    state.view = error ? 'photo' : 'result';
    state.error = error;
    render();
  }

  async function postJson(url, headers, body) {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok || json.error) throw new Error(json.error || 'Generation failed. Try again.');
    return json;
  }

  async function requestDirect(item) {
    const { image } = await postJson(DIRECT_URL, {}, {
      garmentImage: jpegPart(await urlToJpegDataUrl(item.imageUrl)),
      garmentName: item.name,
      garmentCategory: item.category,
      bodyPhoto: jpegPart(session.photo),
    });
    return urlToJpegDataUrl(image); // recompress so several looks fit in sessionStorage
  }

  async function requestJob(item, isCurrent) {
    const { jobId } = await postJson(`${API_BASE}/widget-tryon`, { 'x-atelier-key': API_KEY }, {
      garmentImageUrl: item.imageUrl,
      garmentName: item.name,
      garmentCategory: item.category,
      bodyPhoto: jpegPart(session.photo),
    });
    return waitForJob(jobId, isCurrent);
  }

  async function waitForJob(jobId, isCurrent) {
    const deadline = Date.now() + TIMEOUT_MS;
    while (isCurrent() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      let job;
      try {
        const resp = await fetch(JOB_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` },
          body: JSON.stringify({ job_id: jobId }),
        });
        if (!resp.ok) continue;
        [job] = await resp.json();
      } catch (_) { continue; } // network blip
      if (job?.status === 'done') return job.result_url;
      if (job?.status === 'error') throw new Error(job.error || 'Generation failed. Try again.');
    }
    throw new Error('This is taking too long. Try again.');
  }

  // ── Boot ─────────────────────────────────────────────────────────────
  window.AtelierAI = { open };

  // Delegated, so buttons added later (single-page apps, quick view) work too.
  document.addEventListener('click', (e) => {
    const el = e.target.closest?.('[data-atelier-tryon]');
    if (!el) return;
    e.preventDefault();
    const d = el.dataset;
    open({
      imageUrl: d.image || d.atelierImage || '',
      name: d.name || d.atelierName,
      category: d.category || d.atelierCategory,
      price: d.price,
      variants: parseJson(d.variants),
      sizeChart: parseJson(d.sizeChart),
    });
  });
})();
