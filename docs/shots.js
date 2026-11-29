// The screenshots under the cards: a click or Enter on one opens it large in a dialog, with its caption;
// the arrows (or the arrow keys) go to the next one. Without JavaScript the pictures simply stand there.
const figures = [...document.querySelectorAll('.shots figure')];
const de = document.documentElement.lang.startsWith('de');
const words = de ? { close: 'Schliessen', prev: 'Vorheriges Bild', next: 'Nächstes Bild', open: 'Bild vergrössern' } : { close: 'Close', prev: 'Previous picture', next: 'Next picture', open: 'Enlarge picture' };

if (figures.length && typeof HTMLDialogElement === 'function') {
  const el = (/** @type {string} */ tag, /** @type {Record<string, string>} */ attrs = {}, /** @type {string} */ text = '') => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text) node.textContent = text;
    return node;
  };
  const dialog = /** @type {HTMLDialogElement} */ (el('dialog', { class: 'shotdialog' }));
  const stage = el('figure');
  const close = el('button', { type: 'button', class: 'shotdialog-close', 'aria-label': words.close }, '×');
  const prev = el('button', { type: 'button', class: 'shotdialog-nav shotdialog-prev', 'aria-label': words.prev }, '‹');
  const next = el('button', { type: 'button', class: 'shotdialog-nav shotdialog-next', 'aria-label': words.next }, '›');
  dialog.append(close, prev, stage, next);
  document.body.append(dialog);

  let at = 0;
  const show = (/** @type {number} */ i) => {
    at = (i + figures.length) % figures.length;
    const copy = /** @type {HTMLElement} */ (figures[at].cloneNode(true));
    copy.classList.remove('reveal', 'is-in');
    const pic = copy.querySelector('.phone');
    pic?.removeAttribute('tabindex');
    pic?.removeAttribute('role');
    pic?.removeAttribute('aria-label');
    copy.querySelector('img')?.removeAttribute('loading');
    stage.replaceChildren(...copy.childNodes);
    dialog.setAttribute('aria-label', figures[at].querySelector('figcaption')?.textContent || '');
  };
  const open = (/** @type {number} */ i) => {
    show(i);
    if (!dialog.open) dialog.showModal();
  };

  figures.forEach((fig, i) => {
    const pic = fig.querySelector('.phone');
    if (!pic) return;
    pic.setAttribute('role', 'button');
    pic.setAttribute('tabindex', '0');
    pic.setAttribute('aria-label', `${words.open}: ${fig.querySelector('figcaption')?.firstChild?.textContent || ''}`);
    pic.addEventListener('click', () => open(i));
    pic.addEventListener('keydown', (e) => {
      const key = /** @type {KeyboardEvent} */ (e).key;
      if (key !== 'Enter' && key !== ' ') return;
      e.preventDefault();
      open(i);
    });
  });
  close.addEventListener('click', () => dialog.close());
  prev.addEventListener('click', () => show(at - 1));
  next.addEventListener('click', () => show(at + 1));
  // A click beside the picture (the backdrop) or on the picture itself closes it.
  dialog.addEventListener('click', (e) => {
    const target = /** @type {Element} */ (e.target);
    if (target === dialog || target.closest('.phone')) dialog.close();
  });
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') show(at - 1);
    if (e.key === 'ArrowRight') show(at + 1);
  });
}
