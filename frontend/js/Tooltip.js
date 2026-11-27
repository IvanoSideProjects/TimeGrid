// Hover tooltip following the pointer. Content is built from escaped strings by the caller.
export function attachTooltip(el, getHtml, tipEl = document.getElementById('commentTooltip')) {
  const place = (e) => {
    const w = tipEl.offsetWidth || 260, h = tipEl.offsetHeight || 80;
    const x = Math.min(e.clientX + 14, window.innerWidth - w - 8), y = Math.min(e.clientY + 14, window.innerHeight - h - 8);
    tipEl.style.left = `${Math.max(4, x)}px`; tipEl.style.top = `${Math.max(4, y)}px`;
  };
  el.addEventListener('mouseenter', (e) => { tipEl.innerHTML = getHtml(); tipEl.classList.remove('hidden'); place(e); });
  el.addEventListener('mousemove', place);
  el.addEventListener('mouseleave', () => tipEl.classList.add('hidden'));
}
export function hideTooltips() { document.querySelectorAll('.tooltip-card').forEach((t) => t.classList.add('hidden')); }
