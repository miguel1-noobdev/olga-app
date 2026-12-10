(() => {
  const journey = document.querySelector('#visita');
  const video = document.querySelector('#recorrido');
  const track = document.querySelector('#fotos-carrusel');
  const ring = track?.querySelector('.ring');
  const dots = document.querySelector('#puntos-fotos');
  const controls = document.querySelector('#controles-fotos');
  if (!journey || !video || !track || !ring?.childElementCount || !dots || !controls) return;

  const stops = [...journey.querySelectorAll('[data-time]')];
  if (stops.length < 2) return;
  const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
  const frame = 1 / 24;
  let enabled = false;
  let queued = false;
  let anchors = null;

  function measure() {
    anchors = stops.map(node => ({
      y: node.getBoundingClientRect().top + scrollY,
      time: node.dataset.time === 'end' ? Math.max(0, video.duration - frame) : Number(node.dataset.time),
    }));
  }

  function schedule() {
    if (!enabled || queued) return;
    queued = true;
    requestAnimationFrame(update);
  }

  function update() {
    queued = false;
    if (!enabled || video.readyState < 2 || !Number.isFinite(video.duration)) return;
    if (!anchors) measure();
    const y = scrollY;
    const upper = anchors.findIndex(anchor => anchor.y > y);
    let target;
    if (upper < 0) target = anchors.at(-1).time;
    else if (upper === 0) target = anchors[0].time;
    else {
      const a = anchors[upper - 1], b = anchors[upper];
      const distance = b.y - a.y;
      target = distance > 0 ? a.time + (b.time - a.time) * (y - a.y) / distance : b.time;
    }
    const duration = anchors.at(-1).time;
    document.documentElement.style.setProperty('--travel-progress', duration > 0 ? Math.min(1, target / duration) : 0);
    if (!video.seeking && Math.abs(video.currentTime - target) >= frame / 2) video.currentTime = target;
  }

  function loaded() {
    if (!enabled) return;
    journey.toggleAttribute('data-motion', true);
    anchors = null;
    schedule();
  }

  function stopMotion() {
    enabled = false;
    anchors = null;
    journey.toggleAttribute('data-motion', false);
    document.documentElement.style.removeProperty('--travel-progress');
  }

  function applyPreference() {
    if (motionPreference.matches) {
      if (enabled) {
        stopMotion();
        video.removeAttribute('src');
        video.load();
      }
    } else {
      enabled = true;
      video.src = video.dataset.src;
    }
  }

  video.addEventListener('loadeddata', loaded);
  video.addEventListener('seeked', schedule);
  video.addEventListener('error', stopMotion);
  addEventListener('scroll', schedule, { passive: true });
  addEventListener('resize', () => { anchors = null; schedule(); });
  motionPreference.addEventListener('change', applyPreference);
  applyPreference();

  const photos = [...ring.children];
  const angle = 360 / photos.length;
  let positions = [0];
  let turn = 0;
  let spin = false;
  let pointer = null;

  photos.forEach((photo, i) => photo.style.setProperty('--angle', `${i * angle}deg`));
  const wrap = i => ((i % photos.length) + photos.length) % photos.length;

  function currentPosition() {
    if (spin) return wrap(turn);
    return positions.reduce((nearest, left, i) =>
      Math.abs(left - track.scrollLeft) < Math.abs(positions[nearest] - track.scrollLeft) ? i : nearest, 0);
  }

  function syncDots() {
    const current = currentPosition();
    [...dots.children].forEach((dot, i) => {
      if (i === current) dot.setAttribute('aria-current', 'true');
      else dot.removeAttribute('aria-current');
    });
  }

  function stepGallery(delta) {
    if (spin) {
      turn += delta;
      ring.style.setProperty('--rotation', `${-turn * angle}deg`);
      syncDots();
    } else {
      const i = Math.min(positions.length - 1, Math.max(0, currentPosition() + delta));
      track.scrollTo({ left: positions[i], behavior: 'instant' });
    }
  }

  function moveGallery(i) {
    const delta = i - currentPosition();
    const half = Math.floor(photos.length / 2);
    stepGallery(spin ? wrap(delta + half) - half : delta);
  }

  function measureGallery() {
    const max = track.scrollWidth - track.clientWidth;
    const first = photos[0].offsetLeft;
    positions = spin ? photos.map((_, i) => i) : [...new Set(photos.map(photo => Math.min(max, photo.offsetLeft - first)))];
    if (positions.length !== dots.childElementCount) {
      dots.replaceChildren(...positions.map((_, i) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-label', `${dots.dataset.positionLabel} ${i + 1}`);
        button.setAttribute('aria-controls', track.id);
        button.addEventListener('click', () => moveGallery(i));
        return button;
      }));
    }
    syncDots();
  }

  function applyGalleryPreference() {
    const i = currentPosition();
    spin = !motionPreference.matches && CSS.supports('transform-style', 'preserve-3d');
    track.toggleAttribute('data-spin', spin);
    if (spin) {
      turn = i;
      ring.style.setProperty('--rotation', `${-turn * angle}deg`);
    }
    measureGallery();
    if (!spin) track.scrollLeft = positions[Math.min(i, positions.length - 1)];
    syncDots();
  }
  track.addEventListener('scroll', syncDots, { passive: true });
  track.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    stepGallery(event.key === 'ArrowLeft' ? -1 : 1);
  });
  track.addEventListener('pointerdown', event => {
    if (!spin || !event.isPrimary || event.button > 0) return;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    if (event.isTrusted) track.setPointerCapture(event.pointerId);
  });
  track.addEventListener('pointerup', event => {
    if (event.pointerId !== pointer?.id) return;
    const x = event.clientX - pointer.x;
    const y = event.clientY - pointer.y;
    pointer = null;
    if (Math.abs(x) >= 30 && Math.abs(x) > Math.abs(y)) stepGallery(x < 0 ? 1 : -1);
  });
  track.addEventListener('lostpointercapture', () => { pointer = null; });
  track.addEventListener('pointercancel', () => { pointer = null; });
  motionPreference.addEventListener('change', applyGalleryPreference);
  addEventListener('resize', measureGallery);
  applyGalleryPreference();
  controls.hidden = false;
})();
