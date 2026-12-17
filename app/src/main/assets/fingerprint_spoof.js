/**
 * Per-Tab Device Fingerprint & MAC Spoofer
 * Injected before page scripts inspect navigator, screen, canvas, WebGL, or timezone.
 */
window.__applyMetaTaskFingerprint = function(fp) {
  'use strict';
  if (!fp) return;
  if (window.__META_FP_ID__ === fp.id) return;
  window.__META_FP_ID__ = fp.id;
  window.__META_FP_MAC__ = fp.macAddress;

  const defineProp = (obj, prop, getter) => {
    try {
      Object.defineProperty(obj, prop, {
        get: getter,
        configurable: true
      });
    } catch (_) {}
  };

  // Navigator spoofing
  defineProp(Navigator.prototype, 'userAgent', () => fp.userAgent);
  defineProp(Navigator.prototype, 'platform', () => fp.platform || 'Linux armv8l');
  defineProp(Navigator.prototype, 'hardwareConcurrency', () => fp.hardwareConcurrency || 8);
  defineProp(Navigator.prototype, 'deviceMemory', () => fp.deviceMemoryGb || 8);
  defineProp(Navigator.prototype, 'webdriver', () => false);
  defineProp(Navigator.prototype, 'language', () => fp.language || 'en-US');
  defineProp(Navigator.prototype, 'languages', () => [fp.language || 'en-US', 'en']);

  // Screen spoofing
  defineProp(Screen.prototype, 'width', () => fp.screenWidth);
  defineProp(Screen.prototype, 'height', () => fp.screenHeight);
  defineProp(Screen.prototype, 'availWidth', () => fp.screenWidth);
  defineProp(Screen.prototype, 'availHeight', () => fp.screenHeight);
  defineProp(Screen.prototype, 'colorDepth', () => 24);
  defineProp(Screen.prototype, 'pixelDepth', () => 24);
  defineProp(window, 'devicePixelRatio', () => fp.pixelRatio || 2.625);

  // Timezone spoofing
  try {
    const origResolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
    Intl.DateTimeFormat.prototype.resolvedOptions = function() {
      const opts = origResolvedOptions.apply(this, arguments);
      opts.timeZone = fp.timezone || opts.timeZone;
      return opts;
    };
  } catch (_) {}

  // Canvas deterministic noise per fingerprint seed
  try {
    const seed = Number(fp.canvasNoiseSeed || 1337);
    const noiseDelta = ((seed % 7) - 3) || 1;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function() {
      try {
        const ctx = this.getContext('2d');
        if (ctx && this.width > 0 && this.height > 0) {
          const img = ctx.getImageData(0, 0, Math.min(8, this.width), Math.min(8, this.height));
          if (img && img.data && img.data.length >= 4) {
            img.data[0] = (img.data[0] + noiseDelta) & 255;
            img.data[1] = (img.data[1] - noiseDelta) & 255;
            ctx.putImageData(img, 0, 0);
          }
        }
      } catch (_) {}
      return origToDataURL.apply(this, arguments);
    };
  } catch (_) {}

  // WebGL vendor/renderer spoofing
  try {
    const patchWebGL = (proto) => {
      if (!proto || !proto.getParameter) return;
      const origGetParameter = proto.getParameter;
      proto.getParameter = function(param) {
        if (param === 37445) return fp.webglVendor || 'Qualcomm';
        if (param === 37446) return fp.webglRenderer || 'Adreno (TM) 750';
        return origGetParameter.apply(this, arguments);
      };
    };
    if (window.WebGLRenderingContext) patchWebGL(window.WebGLRenderingContext.prototype);
    if (window.WebGL2RenderingContext) patchWebGL(window.WebGL2RenderingContext.prototype);
  } catch (_) {}
};
