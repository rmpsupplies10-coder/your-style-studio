/* Atelier.AI Virtual Try-On Widget v1.0
   Embed: <script src="https://yourdomain.com/widget.js" data-brand-key="atl_xxx" defer></script>
   Trigger: <button data-atelier-tryon data-image="https://..." data-name="Product Name">Try it on</button>
   Or programmatically: AtelierAI.open({ imageUrl, name, category })
*/
(function () {
  'use strict';

  const SCRIPT = document.currentScript || document.querySelector('script[data-brand-key]');
  const API_KEY = SCRIPT?.getAttribute('data-brand-key') || '';
  const API_BASE = SCRIPT?.getAttribute('data-api-url') || 'https://falduaupewdujamxwqvy.supabase.co/functions/v1';
  const POLL_URL = 'https://falduaupewdujamxwqvy.supabase.co/rest/v1/widget_jobs';
  const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZhbGR1YXVwZXdkdWphbXh3cXZ5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg1NzIxODcsImV4cCI6MjA5NDE0ODE4N30.L3vJV3A1Nhc0B-AXjdFBBE94eO320vLg4OFBB6T6EiI';

  // ── State ────────────────────────────────────────────────────────────
  let state = {
    step: 1, // 1=photos, 2=generating, 3=result
    selfie: null,   // { data: base64, mimeType }
    body: null,     // { data: base64, mimeType }
    selfieUrl: null,
    bodyUrl: null,
    garment: null,  // { imageUrl, name, category }
    resultUrl: null,
    error: null,
    jobId: null,
  };

  // ── Helpers ──────────────────────────────────────────────────────────
  async function fileToResizedBase64(file, maxPx = 1200) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        let { width: w, height: h } = img;
        if (w > maxPx || h > maxPx) {
          if (w > h) { h = Math.round(h * maxPx / w); w = maxPx; }
          else { w = Math.round(w * maxPx / h); h = maxPx; }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        const mimeType = file.type || 'image/jpeg';
        const data = canvas.toDataURL(mimeType).split(',')[1];
        resolve({ data, mimeType });
      };
      img.onerror = reject;
      img.src = url;
    });
  }

  function createObjectURL(file) {
    return URL.createObjectURL(file);
  }

  // ── CSS ──────────────────────────────────────────────────────────────
  const CSS = `
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    :host { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }

    .overlay {
      position: fixed; inset: 0; z-index: 2147483647;
      background: rgba(0,0,0,0.6); backdrop-filter: blur(4px);
      display: flex; align-items: center; justify-content: center;
      padding: 16px; opacity: 0; transition: opacity 0.2s ease;
    }
    .overlay.visible { opacity: 1; }

    .modal {
      background: #fff; border-radius: 16px; width: 100%; max-width: 520px;
      max-height: 90vh; overflow-y: auto; box-shadow: 0 24px 64px rgba(0,0,0,0.25);
      transform: translateY(16px); transition: transform 0.25s ease;
    }
    .overlay.visible .modal { transform: translateY(0); }

    .modal-header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 20px 24px 16px; border-bottom: 1px solid #f0f0f0;
      position: sticky; top: 0; background: #fff; z-index: 1; border-radius: 16px 16px 0 0;
    }
    .modal-title { font-size: 17px; font-weight: 600; color: #111; }
    .modal-sub { font-size: 12px; color: #888; margin-top: 2px; }
    .close-btn {
      width: 32px; height: 32px; border-radius: 50%; border: none; background: #f3f3f3;
      cursor: pointer; display: flex; align-items: center; justify-content: center;
      font-size: 18px; color: #555; flex-shrink: 0;
    }
    .close-btn:hover { background: #e8e8e8; }

    .modal-body { padding: 24px; }

    /* Steps indicator */
    .steps { display: flex; align-items: center; gap: 8px; margin-bottom: 24px; }
    .step-dot {
      width: 28px; height: 28px; border-radius: 50%; display: flex; align-items: center;
      justify-content: center; font-size: 12px; font-weight: 600; flex-shrink: 0;
      transition: all 0.2s;
    }
    .step-dot.active { background: #111; color: #fff; }
    .step-dot.done { background: #22c55e; color: #fff; }
    .step-dot.inactive { background: #f0f0f0; color: #aaa; }
    .step-line { flex: 1; height: 2px; background: #f0f0f0; border-radius: 1px; }
    .step-line.done { background: #22c55e; }

    /* Garment preview */
    .garment-card {
      display: flex; align-items: center; gap: 14px;
      background: #fafafa; border: 1px solid #f0f0f0; border-radius: 12px;
      padding: 12px; margin-bottom: 20px;
    }
    .garment-img {
      width: 64px; height: 80px; object-fit: cover; border-radius: 8px;
      background: #eee; flex-shrink: 0;
    }
    .garment-info .name { font-size: 14px; font-weight: 600; color: #111; }
    .garment-info .cat { font-size: 12px; color: #888; margin-top: 2px; }

    /* Photo slots */
    .photo-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 20px; }
    .photo-slot {
      aspect-ratio: 4/3; border: 2px dashed #e0e0e0; border-radius: 12px;
      cursor: pointer; position: relative; overflow: hidden;
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 6px; transition: border-color 0.2s; background: #fafafa;
    }
    .photo-slot:hover { border-color: #bbb; }
    .photo-slot.filled { border-style: solid; border-color: #22c55e; }
    .photo-slot input[type=file] { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
    .photo-slot img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .photo-slot .overlay-label {
      position: absolute; bottom: 0; left: 0; right: 0;
      background: rgba(0,0,0,0.5); color: #fff; font-size: 11px; padding: 4px;
      text-align: center;
    }
    .photo-slot .slot-icon { font-size: 24px; }
    .photo-slot .slot-label { font-size: 12px; color: #888; font-weight: 500; }
    .photo-slot .slot-hint { font-size: 11px; color: #bbb; text-align: center; padding: 0 8px; }

    /* Tips */
    .tips { background: #f8f9ff; border-radius: 10px; padding: 12px 14px; margin-bottom: 20px; }
    .tips-title { font-size: 12px; font-weight: 600; color: #555; margin-bottom: 6px; }
    .tips ul { padding-left: 16px; }
    .tips li { font-size: 12px; color: #777; margin-bottom: 3px; }

    /* Buttons */
    .btn {
      width: 100%; padding: 13px; border-radius: 10px; border: none; cursor: pointer;
      font-size: 14px; font-weight: 600; transition: all 0.15s; display: flex;
      align-items: center; justify-content: center; gap: 8px;
    }
    .btn-primary { background: #111; color: #fff; }
    .btn-primary:hover:not(:disabled) { background: #333; }
    .btn-primary:disabled { background: #ccc; cursor: not-allowed; }
    .btn-secondary { background: #f3f3f3; color: #333; margin-top: 10px; }
    .btn-secondary:hover { background: #eee; }

    /* Generating */
    .generating { text-align: center; padding: 40px 20px; }
    .spinner {
      width: 48px; height: 48px; border: 3px solid #f0f0f0;
      border-top-color: #111; border-radius: 50%;
      animation: spin 0.8s linear infinite; margin: 0 auto 20px;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    .gen-title { font-size: 17px; font-weight: 600; margin-bottom: 8px; }
    .gen-sub { font-size: 13px; color: #888; line-height: 1.5; }
    .gen-steps { margin-top: 20px; text-align: left; }
    .gen-step { display: flex; align-items: center; gap: 10px; padding: 8px 0; border-bottom: 1px solid #f5f5f5; font-size: 13px; color: #999; }
    .gen-step.active { color: #111; font-weight: 500; }
    .gen-step .dot { width: 8px; height: 8px; border-radius: 50%; background: #ddd; flex-shrink: 0; }
    .gen-step.active .dot { background: #111; animation: pulse 1s ease-in-out infinite; }
    @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:0.3} }

    /* Result */
    .result { text-align: center; }
    .result-img {
      width: 100%; max-height: 420px; object-fit: contain; border-radius: 12px;
      background: #f8f8f8; margin-bottom: 16px;
    }
    .result-title { font-size: 16px; font-weight: 600; margin-bottom-4px; }
    .result-sub { font-size: 13px; color: #888; margin-bottom: 16px; }
    .result-actions { display: flex; gap: 10px; }
    .result-actions .btn { flex: 1; }
    .btn-outline { background: transparent; border: 1.5px solid #ddd; color: #333; }
    .btn-outline:hover { border-color: #bbb; background: #fafafa; }

    /* Error */
    .error-box { background: #fff5f5; border: 1px solid #fecaca; border-radius: 10px; padding: 14px; margin-bottom: 16px; }
    .error-box p { font-size: 13px; color: #dc2626; }

    /* Badge */
    .powered-by {
      text-align: center; font-size: 11px; color: #ccc; padding: 12px 24px 16px;
      border-top: 1px solid #f5f5f5;
    }
    .powered-by a { color: #aaa; text-decoration: none; }
    .powered-by a:hover { color: #666; }
  `;

  // ── HTML builders ────────────────────────────────────────────────────
  function renderSteps(current) {
    const steps = ['Photos', 'Generating', 'Result'];
    return `<div class="steps">
      ${steps.map((s, i) => {
        const n = i + 1;
        const cls = n < current ? 'done' : n === current ? 'active' : 'inactive';
        const icon = n < current ? '✓' : n;
        return `
          ${n > 1 ? `<div class="step-line ${n <= current ? 'done' : ''}"></div>` : ''}
          <div class="step-dot ${cls}" title="${s}">${icon}</div>
        `;
      }).join('')}
    </div>`;
  }

  function renderPhotoSlot(id, label, emoji, hint, imgUrl) {
    return `
      <label class="photo-slot ${imgUrl ? 'filled' : ''}" for="atelier-${id}">
        <input type="file" id="atelier-${id}" accept="image/*" data-slot="${id}" />
        ${imgUrl
          ? `<img src="${imgUrl}" alt="${label}" /><div class="overlay-label">✓ ${label} · tap to replace</div>`
          : `<span class="slot-icon">${emoji}</span>
             <span class="slot-label">${label}</span>
             <span class="slot-hint">${hint}</span>`}
      </label>`;
  }

  function renderStep1() {
    const ready = state.selfie && state.body;
    return `
      ${renderSteps(1)}
      ${state.garment ? `
        <div class="garment-card">
          <img class="garment-img" src="${state.garment.imageUrl}" alt="${state.garment.name}" />
          <div class="garment-info">
            <div class="name">${state.garment.name}</div>
            ${state.garment.category ? `<div class="cat">${state.garment.category}</div>` : ''}
          </div>
        </div>` : ''}
      <div class="photo-grid">
        ${renderPhotoSlot('selfie', 'Selfie', '🤳', 'Clear face, good lighting', state.selfieUrl)}
        ${renderPhotoSlot('body', 'Full-body', '🧍', 'Head to toe, front facing', state.bodyUrl)}
      </div>
      <div class="tips">
        <div class="tips-title">📸 For best results</div>
        <ul>
          <li>Stand against a plain wall or background</li>
          <li>Good natural lighting — avoid harsh shadows</li>
          <li>Stand straight, arms at your sides</li>
          <li>Full body visible in the body photo</li>
        </ul>
      </div>
      ${state.error ? `<div class="error-box"><p>⚠ ${state.error}</p></div>` : ''}
      <button class="btn btn-primary" id="atelier-generate" ${ready ? '' : 'disabled'}>
        ✨ Generate try-on
      </button>
    `;
  }

  function renderStep2() {
    return `
      ${renderSteps(2)}
      <div class="generating">
        <div class="spinner"></div>
        <div class="gen-title">Creating your try-on…</div>
        <div class="gen-sub">Our AI is placing the garment on your photo.<br>This takes about 30–60 seconds.</div>
        <div class="gen-steps">
          <div class="gen-step active"><div class="dot"></div> Analysing your photos</div>
          <div class="gen-step"><div class="dot"></div> Fitting the garment to your body</div>
          <div class="gen-step"><div class="dot"></div> Rendering photorealistic result</div>
        </div>
      </div>
    `;
  }

  function renderStep3() {
    return `
      ${renderSteps(3)}
      ${state.error
        ? `<div class="error-box"><p>⚠ ${state.error}</p></div>
           <button class="btn btn-secondary" id="atelier-retry">← Try again</button>`
        : `<div class="result">
            <img class="result-img" src="${state.resultUrl}" alt="Your try-on result" />
            <div class="result-title">Looks great on you! 👏</div>
            <div class="result-sub">This is how <strong>${state.garment?.name ?? 'the item'}</strong> looks on you.</div>
            <div class="result-actions">
              <a href="${state.resultUrl}" download="my-tryon.png" class="btn btn-outline">⬇ Save image</a>
              <button class="btn btn-primary" id="atelier-new">Try another item</button>
            </div>
          </div>`}
    `;
  }

  // ── Widget core ──────────────────────────────────────────────────────
  class AtelierWidget {
    constructor() {
      this.host = null;
      this.shadow = null;
      this.overlay = null;
      this._pollTimer = null;
    }

    _inject() {
      if (this.host) return;
      this.host = document.createElement('div');
      this.host.id = 'atelier-ai-widget';
      document.body.appendChild(this.host);
      this.shadow = this.host.attachShadow({ mode: 'open' });

      const style = document.createElement('style');
      style.textContent = CSS;
      this.shadow.appendChild(style);

      this.overlay = document.createElement('div');
      this.overlay.className = 'overlay';
      this.overlay.innerHTML = `
        <div class="modal">
          <div class="modal-header">
            <div>
              <div class="modal-title">Virtual Try-On</div>
              <div class="modal-sub">See how it looks on you before buying</div>
            </div>
            <button class="close-btn" id="atelier-close">✕</button>
          </div>
          <div class="modal-body" id="atelier-modal-body"></div>
          <div class="powered-by">Powered by <a href="https://atelier.ai" target="_blank">Atelier.AI</a></div>
        </div>`;
      this.shadow.appendChild(this.overlay);

      this.overlay.addEventListener('click', (e) => { if (e.target === this.overlay) this.close(); });
      this.shadow.getElementById('atelier-close').addEventListener('click', () => this.close());
    }

    open(garment) {
      this._inject();
      state.garment = garment;
      state.step = 1;
      state.error = null;
      this._render();
      requestAnimationFrame(() => this.overlay.classList.add('visible'));
      document.body.style.overflow = 'hidden';
    }

    close() {
      this.overlay.classList.remove('visible');
      document.body.style.overflow = '';
      clearInterval(this._pollTimer);
    }

    _render() {
      const body = this.shadow.getElementById('atelier-modal-body');
      if (state.step === 1) body.innerHTML = renderStep1();
      else if (state.step === 2) body.innerHTML = renderStep2();
      else body.innerHTML = renderStep3();
      this._bindEvents();
    }

    _bindEvents() {
      const shadow = this.shadow;

      // File inputs
      ['selfie', 'body'].forEach((slot) => {
        const inp = shadow.getElementById(`atelier-${slot}`);
        if (!inp) return;
        inp.addEventListener('change', async (e) => {
          const file = e.target.files[0];
          if (!file) return;
          const resized = await fileToResizedBase64(file);
          if (slot === 'selfie') {
            state.selfie = resized;
            state.selfieUrl = createObjectURL(file);
          } else {
            state.body = resized;
            state.bodyUrl = createObjectURL(file);
          }
          this._render();
        });
      });

      const genBtn = shadow.getElementById('atelier-generate');
      if (genBtn) genBtn.addEventListener('click', () => this._generate());

      const retryBtn = shadow.getElementById('atelier-retry');
      if (retryBtn) retryBtn.addEventListener('click', () => { state.step = 1; state.error = null; this._render(); });

      const newBtn = shadow.getElementById('atelier-new');
      if (newBtn) newBtn.addEventListener('click', () => this.close());
    }

    async _generate() {
      if (!state.selfie || !state.body || !state.garment) return;
      state.step = 2;
      state.error = null;
      this._render();

      try {
        const resp = await fetch(`${API_BASE}/widget-tryon`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-atelier-key': API_KEY },
          body: JSON.stringify({
            garmentImageUrl: state.garment.imageUrl,
            garmentName: state.garment.name,
            garmentCategory: state.garment.category || '',
            selfie: state.selfie,
            bodyPhoto: state.body,
          }),
        });

        const json = await resp.json();
        if (!resp.ok || json.error) throw new Error(json.error || 'Generation failed');

        state.jobId = json.jobId;
        this._pollResult();
      } catch (e) {
        state.step = 3;
        state.error = e.message || 'Something went wrong. Please try again.';
        this._render();
      }
    }

    _pollResult() {
      clearInterval(this._pollTimer);
      this._pollTimer = setInterval(async () => {
        try {
          const resp = await fetch(
            `${POLL_URL}?id=eq.${state.jobId}&select=status,result_url,error`,
            { headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` } }
          );
          const [job] = await resp.json();
          if (!job) return;
          if (job.status === 'done') {
            clearInterval(this._pollTimer);
            state.step = 3;
            state.resultUrl = job.result_url;
            this._render();
          } else if (job.status === 'error') {
            clearInterval(this._pollTimer);
            state.step = 3;
            state.error = job.error || 'Generation failed. Please try again.';
            this._render();
          }
          // still processing → keep polling
        } catch (_) { /* network blip, retry next tick */ }
      }, 3000);
    }
  }

  // ── Boot ─────────────────────────────────────────────────────────────
  const widget = new AtelierWidget();
  window.AtelierAI = { open: (g) => widget.open(g) };

  function attachButtons() {
    document.querySelectorAll('[data-atelier-tryon]').forEach((el) => {
      if (el.dataset.atelierBound) return;
      el.dataset.atelierBound = '1';
      el.addEventListener('click', (e) => {
        e.preventDefault();
        widget.open({
          imageUrl: el.dataset.image || el.dataset.atelierImage || '',
          name: el.dataset.name || el.dataset.atelierName || 'This item',
          category: el.dataset.category || el.dataset.atelierCategory || '',
        });
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attachButtons);
  } else {
    attachButtons();
  }

  // Re-scan for buttons added dynamically (e.g. single-page apps)
  new MutationObserver(attachButtons).observe(document.body, { childList: true, subtree: true });

})();
