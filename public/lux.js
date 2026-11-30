// The shared finish for every page (with lux.css): the drifting colour behind the page, the highlight that follows the
// pointer across glass, the scroll bar at the top, and things rising into place as they come into view.
(() => {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const sky = document.createElement('div'); sky.className = 'lux-sky'; sky.setAttribute('aria-hidden', 'true'); sky.innerHTML = '<i></i><i></i><i></i><i></i><i></i>';
  const bar = document.createElement('div'); bar.className = 'lux-bar'; bar.setAttribute('aria-hidden', 'true');
  document.body.prepend(sky, bar);
  const GLASS = '.glass,.shop,.float.a,.job,.mcard,.lux-glass,.four a:not(.d1):not(.d2),.box,.panel,.luxgrid>div,.ca';
  let lit = null;
  addEventListener('pointermove', (e) => {
    const g = e.target.closest ? e.target.closest(GLASS) : null;
    if (lit && lit !== g) { lit.style.removeProperty('--mx'); lit.style.removeProperty('--my'); if (lit.matches('.mcard')) lit.style.transform = ''; }
    lit = g; if (!g) return;
    const r = g.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    g.style.setProperty('--mx', x + 'px'); g.style.setProperty('--my', y + 'px');
    if (!calm && g.matches('.mcard') && e.pointerType === 'mouse') g.style.transform = 'perspective(1100px) rotateX(' + ((0.5 - y / r.height) * 5).toFixed(2) + 'deg) rotateY(' + ((x / r.width - 0.5) * 6).toFixed(2) + 'deg) translateY(-4px)';
  }, { passive: true });
  const prog = () => { const h = document.documentElement.scrollHeight - innerHeight; bar.style.transform = 'scaleX(' + (h > 40 ? Math.min(1, scrollY / h) : 0) + ')'; };
  addEventListener('scroll', prog, { passive: true }); addEventListener('resize', prog); prog();
  // The hero picture slides a little slower than the page, and the two cards over it lean toward the pointer.
  const hbg = document.querySelector('.hero .bg'), floats = document.querySelectorAll('.hero .float');
  if (!calm && hbg) {
    addEventListener('scroll', () => { if (scrollY < innerHeight * 1.2) hbg.style.transform = 'translate3d(0,' + (scrollY * 0.22).toFixed(1) + 'px,0)'; }, { passive: true });
    addEventListener('pointermove', (e) => { if (e.pointerType !== 'mouse' || scrollY > innerHeight) return; const x = e.clientX / innerWidth - 0.5, y = e.clientY / innerHeight - 0.5; floats.forEach((f, i) => { const k = i ? -18 : 26; f.style.transform = 'translate3d(' + (x * k).toFixed(1) + 'px,' + (y * k).toFixed(1) + 'px,0)'; }); }, { passive: true });
  }
  if (calm || !('IntersectionObserver' in window)) return;
  const io = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { e.target.classList.add('lux-in'); io.unobserve(e.target); } }, { rootMargin: '0px 0px -8% 0px', threshold: 0.06 });
  const SEL = 'main section, main .glass, section .wrap>*, .four>*, .can>*, .facts>*, .luxgrid>*, .readings>div, .split>*, .mcard, .foot, footer';
  const arm = (el) => {
    if (el.matches('.rv,.lux-rv') || el.closest('.nav') || el.querySelector('.lux-rv') || el.parentElement.closest('.lux-rv')) return;
    if (el.getBoundingClientRect().top < innerHeight * 0.92) return; // already on screen: leave it alone
    const i = Array.prototype.indexOf.call(el.parentElement.children, el);
    el.style.setProperty('--rd', Math.min(i, 5) * 0.07 + 's'); el.classList.add('lux-rv'); io.observe(el);
  };
  const scan = (root) => root.querySelectorAll(SEL).forEach(arm);
  const start = () => { scan(document); new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.matches(SEL)) arm(n); scan(n); } }).observe(document.body, { childList: true, subtree: true }); };
  document.readyState === 'loading' ? addEventListener('DOMContentLoaded', start) : start();
  // A page restored from history, or printed, never leaves anything hidden.
  addEventListener('pageshow', (e) => { if (e.persisted) document.querySelectorAll('.lux-rv').forEach((el) => el.classList.add('lux-in')); });
})();
