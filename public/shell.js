// The strip across the top of every page: the newest block on Robinhood Chain, and a button that copies the $LUX address.
(() => {
  const net = document.getElementById('cb-net'), block = document.getElementById('cb-block');
  if (net && block) fetch('/api/status').then((r) => (r.ok ? r.json() : null)).then((st) => {
    const c = st && (st.checks || []).find((x) => x.id === 'chain');
    if (c && c.block) { net.classList.remove('off'); block.textContent = 'Robinhood Chain · block ' + c.block.toLocaleString('en-US'); }
  }).catch(() => {});
  for (const b of document.querySelectorAll('[data-ca]')) b.addEventListener('click', async () => { const t = b.textContent; try { await navigator.clipboard.writeText(b.dataset.ca); b.textContent = 'Copied'; setTimeout(() => { b.textContent = t; }, 1100); } catch { /* the address is on the page to copy by hand */ } });
})();
