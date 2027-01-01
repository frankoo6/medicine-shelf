// Draws the QR code and handles screen-only clinic controls on the printable flyer and setup guide. Uses qrcode.js.
// The link is the folder the page was opened from, so a copy hosted anywhere points at itself.
// A file on disk has no public address, and example.org / example.com / example.net are placeholders,
// so those use the published app. A printed handout never gets a QR code for either.
(function (root) {
  'use strict';
  const PUBLISHED = 'https://frankoo6.github.io/medicine-shelf/';

  function placeholderHost(hostname) {
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    return host === 'example.org' || host === 'example.com' || host === 'example.net'
      || host.endsWith('.example.org') || host.endsWith('.example.com') || host.endsWith('.example.net');
  }

  // Usable on paper only as an absolute http(s) URL whose host is not a placeholder.
  function usableFlyerLink(url) {
    try {
      const u = new URL(url);
      return (u.protocol === 'http:' || u.protocol === 'https:') && !placeholderHost(u.hostname);
    } catch (e) {
      return false;
    }
  }

  // pageHref is the handout page (location.href). typed is the link box; blank uses the page's own folder.
  function flyerQrUrl(pageHref, typed) {
    const custom = typeof typed === 'string' ? typed.trim() : '';
    if (custom && usableFlyerLink(custom)) return custom;
    try {
      const folder = new URL('./', pageHref).href;
      if (usableFlyerLink(folder)) return folder;
    } catch (e) { /* the page address can't be resolved */ }
    return PUBLISHED;
  }

  // Short display version of a URL for printed pages (drops https:// and trailing slash).
  function displayUrl(url) {
    return String(url || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  }

  // Ready-to-paste blurb for After Visit Summaries (AVS), patient portals, or text messages.
  function patientBlurb(url, sharedBy) {
    const cleanUrl = flyerQrUrl(url, url);
    const by = typeof sharedBy === 'string' ? sharedBy.trim() : '';
    const intro = by ? `${by} recommends Medicine Shelf` : 'Try Medicine Shelf';
    return `${intro} — a free, private app that tracks how much medicine you have at home and when to reorder. No account or sign-up needed, and your list stays only on your phone: ${cleanUrl}`;
  }

  const api = { PUBLISHED, flyerQrUrl, displayUrl, patientBlurb };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.Flyer = api;
  if (typeof document === 'undefined' || !document.getElementById) return;

  // Every printed page marks where things go: data-qr (the QR code), data-qr-text (the full link),
  // data-url-text (the short link) and data-shared-text (the "Shared by" name). Only the flyer has a link
  // box; the setup guide and office sheet use the folder they are hosted in.
  document.querySelectorAll('[data-act="print"]').forEach((b) => b.addEventListener('click', () => window.print()));

  const input = document.getElementById('url');
  const sharedInput = document.getElementById('sharedBy');
  const layoutSelect = document.getElementById('layout');
  const statusEl = document.getElementById('copyStatus');
  const qrNodes = document.querySelectorAll('[data-qr]');
  const urlNodes = document.querySelectorAll('[data-url-text]');
  const fullUrlNodes = document.querySelectorAll('[data-qr-text]');
  const sharedNodes = document.querySelectorAll('[data-shared-text]');
  const pageMain = document.querySelector('main.page');
  const halfWrap = document.getElementById('halfSheet');

  let statusTimer;
  function flashStatus(msg) {
    if (!statusEl) return;
    statusEl.textContent = msg;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { statusEl.textContent = ''; }, 5000);
  }

  async function copyText(text, okMsg) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        flashStatus(okMsg);
        return;
      }
    } catch (e) { /* fall through to textarea fallback */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      flashStatus(okMsg);
    } catch (e) {
      flashStatus('Could not copy automatically. Select and copy the link above.');
    }
  }

  if (input) input.value = flyerQrUrl(location.href, '');

  function currentUrl() {
    return flyerQrUrl(location.href, input ? input.value : '');
  }

  function updateShared() {
    const val = sharedInput ? sharedInput.value.trim() : '';
    sharedNodes.forEach((node) => {
      node.textContent = val;
      node.classList.toggle('filled', !!val);
    });
  }

  function draw() {
    const url = currentUrl();
    const shortUrl = displayUrl(url);
    if (typeof qrcode === 'function' && qrNodes.length) {
      const qr = qrcode(0, 'M'); qr.addData(url); qr.make();
      const svg = qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
      qrNodes.forEach((node) => { node.innerHTML = svg; });
    }
    urlNodes.forEach((node) => { node.textContent = shortUrl; });
    fullUrlNodes.forEach((node) => { node.textContent = url; });
    updateShared();
  }

  function updateLayout() {
    if (!layoutSelect || !pageMain || !halfWrap) return;
    const isHalf = layoutSelect.value === 'half';
    document.body.classList.toggle('layout-half', isHalf);
    pageMain.hidden = isHalf;
    halfWrap.hidden = !isHalf;
    if (isHalf) draw();
  }

  if (input) input.addEventListener('input', draw);
  if (sharedInput) sharedInput.addEventListener('input', updateShared);
  if (layoutSelect) layoutSelect.addEventListener('change', updateLayout);

  const printBtn = document.getElementById('print');
  if (printBtn) printBtn.addEventListener('click', () => window.print());

  const copyLinkBtn = document.getElementById('copyLink');
  if (copyLinkBtn) copyLinkBtn.addEventListener('click', () => copyText(currentUrl(), 'App link copied.'));

  const copyBlurbBtn = document.getElementById('copyBlurb');
  if (copyBlurbBtn) copyBlurbBtn.addEventListener('click', () => copyText(patientBlurb(currentUrl(), sharedInput ? sharedInput.value : ''), 'Patient message copied — ready to paste into a portal or visit summary.'));

  draw();
  updateLayout();
})(typeof window !== 'undefined' ? window : globalThis);
