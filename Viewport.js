/**
 * HexArena 3D — Mobile-safe Viewport & Fullscreen Manager
 *
 * Neden gerekli:
 *  - "100vh / height:100%" mobil tarayıcıda URL çubuğunu hesaba katmaz.
 *    iOS Safari adres çubuğu kayarken `innerHeight` değişmez ve `resize`
 *    olayı tetiklenmez -> canvas eski (küçük) boyutta kalır, altta boşluk
 *    (tarayıcı çubuğu kadar siyah alan) görünür.
 *  - Çözüm: gerçek görünür alanı `window.visualViewport` üzerinden okuyup
 *    canvas'ı tam o alana oturtmak + Fullscreen API ile çubuğu tamamen
 *    gizlemek.
 */

const listeners = new Set();

let initialized = false;
let rafId = 0;
let lastW = 0;
let lastH = 0;

/** Görünür alanın gerçek piksel boyutu (mobil URL çubuğu hariç). */
export function getViewportSize() {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  const docEl = typeof document !== 'undefined' ? document.documentElement : null;

  const rawW = (vv && vv.width) || (typeof window !== 'undefined' ? window.innerWidth : 0) || (docEl ? docEl.clientWidth : 0) || 1;
  const rawH = (vv && vv.height) || (typeof window !== 'undefined' ? window.innerHeight : 0) || (docEl ? docEl.clientHeight : 0) || 1;

  return {
    width: Math.max(1, Math.round(rawW)),
    height: Math.max(1, Math.round(rawH)),
  };
}

/**
 * CSS tarafının da aynı ölçüyü bilmesi için --app-w / --app-h değişkenlerini
 * yazar. Böylece HUD, overlay ve mobil kontroller canvas ile birebir hizalanır.
 */
function applyCssVars(width, height) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (!root) return;
  root.style.setProperty('--app-w', `${width}px`);
  root.style.setProperty('--app-h', `${height}px`);
}

function notifyNow() {
  const { width, height } = getViewportSize();
  if (width === lastW && height === lastH) return;
  lastW = width;
  lastH = height;
  applyCssVars(width, height);
  for (const cb of listeners) {
    try {
      cb({ width, height });
    } catch {
      // dinleyici hatası oyunu durdurmasın
    }
  }
}

function schedule() {
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    notifyNow();
  });
}

function ensureListeners() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  window.addEventListener('resize', schedule, { passive: true });
  window.addEventListener('orientationchange', schedule, { passive: true });

  // iOS/Android: adres çubuğu kayarken tek güvenilir sinyal burasıdır.
  const vv = window.visualViewport;
  if (vv) vv.addEventListener('resize', schedule, { passive: true });

  document.addEventListener('fullscreenchange', schedule);
  document.addEventListener('webkitfullscreenchange', schedule);
}

/**
 * Boyut değişimlerine abone ol. Hemen mevcut boyutla bir kez çağrılır.
 * @returns {() => void} aboneliği kaldırır
 */
export function onViewportChange(cb) {
  if (typeof cb !== 'function') return () => {};
  ensureListeners();
  listeners.add(cb);

  if (!lastW && !lastH) notifyNow();
  else cb({ width: lastW, height: lastH });

  return () => listeners.delete(cb);
}

/** Tek seferlik başlatma (CSS değişkenlerini ve dinleyicileri kurar). */
export function initViewport() {
  ensureListeners();
  notifyNow();
}

/* ------------------------------------------------------------------ */
/* Fullscreen API                                                      */
/* ------------------------------------------------------------------ */

export function isFullscreen() {
  if (typeof document === 'undefined') return false;
  return Boolean(document.fullscreenElement || document.webkitFullscreenElement || document.msFullscreenElement);
}

export function canUseFullscreenApi() {
  if (typeof document === 'undefined') return false;
  const el = document.documentElement;
  return Boolean(el && (el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen));
}

/** iOS ana ekrana eklenmiş (standalone) modda mıyız? */
export function isStandalone() {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator || {};
  return Boolean(
    nav.standalone ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: fullscreen)').matches)
  );
}

/** iOS (iPhone/iPad) tespiti — orada Fullscreen API yok, PWA gerekir. */
export function isIOS() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const iOSDevice = /iPad|iPhone|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
  return iOSDevice;
}

export async function enterFullscreen(target) {
  if (typeof document === 'undefined') return false;
  const el = target || document.documentElement;
  if (!el) return false;

  const req = el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen;
  if (!req) return false;

  try {
    const maybePromise = req.call(el, { navigationUI: 'hide' });
    if (maybePromise && typeof maybePromise.then === 'function') await maybePromise;
  } catch {
    // navigationUI desteklenmiyorsa argümansız tekrar dene
    try {
      const retry = req.call(el);
      if (retry && typeof retry.then === 'function') await retry;
    } catch {
      return false;
    }
  }

  // Yatay oyun için mümkünse yön kilidi (sadece tam ekranda çalışır)
  try {
    if (window.screen && screen.orientation && typeof screen.orientation.lock === 'function') {
      await screen.orientation.lock('landscape');
    }
  } catch {
    // desteklenmiyorsa sorun değil
  }

  schedule();
  return true;
}

export async function exitFullscreen() {
  if (typeof document === 'undefined') return false;
  const exit = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
  if (!exit) return false;
  try {
    const maybePromise = exit.call(document);
    if (maybePromise && typeof maybePromise.then === 'function') await maybePromise;
  } catch {
    return false;
  }
  schedule();
  return true;
}

/** Tam ekranı aç/kapat. Dönüş: true = tam ekranda, false = normal. */
export async function toggleFullscreen(target) {
  if (isFullscreen()) {
    await exitFullscreen();
    return false;
  }
  return enterFullscreen(target);
}
