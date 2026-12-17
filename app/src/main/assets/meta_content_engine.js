/**
 * Meta AI Auto Task — Content Script & Powerful DOM Detector Engine (Android WebView Bridge)
 *
 * Preserves ALL original extension logic, detectScreen(), checkFatalErrors(), and step handlers
 * verbatim while adding Android bridge support, scroll-to-find click reliability, human-like
 * random jitter, red error / "Too many attempts" skip-and-rotate, and missing "Try another way"
 * fast skip-and-rotate.
 */

(() => {
  'use strict';

  if (window.__META_AI_AUTO_TASK_LOADED__) {
    return;
  }
  window.__META_AI_AUTO_TASK_LOADED__ = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const randBetween = (minMs, maxMs) =>
    Math.floor(minMs + Math.random() * Math.max(0, maxMs - minMs));
  const humanDelay = (minMs = 90, maxMs = 240) => sleep(randBetween(minMs, maxMs));

  function norm(str) {
    return String(str || '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  // ==========================================================================
  // Deep DOM Traversal (Document + Shadow DOM + Same-Origin Iframes)
  // ==========================================================================

  function collectRoots(root = document, visited = new Set()) {
    if (!root || visited.has(root)) return [];
    visited.add(root);
    const roots = [root];

    let elements = [];
    try {
      elements = Array.from(root.querySelectorAll('*'));
    } catch {
      return roots;
    }

    for (const el of elements) {
      if (el.shadowRoot) {
        roots.push(...collectRoots(el.shadowRoot, visited));
      }
      if (el.tagName === 'IFRAME') {
        try {
          if (el.contentDocument) {
            roots.push(...collectRoots(el.contentDocument, visited));
          }
        } catch {
          // Cross-origin iframe ignored safely
        }
      }
    }
    return roots;
  }

  function deepQueryAll(selector = '*') {
    const roots = collectRoots(document);
    const results = [];
    const seen = new Set();

    for (const root of roots) {
      let found = [];
      try {
        found = Array.from(root.querySelectorAll(selector));
      } catch {
        continue;
      }
      for (const el of found) {
        if (!seen.has(el)) {
          seen.add(el);
          results.push(el);
        }
      }
    }
    return results;
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    try {
      const style = window.getComputedStyle(el);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        parseFloat(style.opacity || '1') === 0
      ) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      if ((rect.width > 0 && rect.height > 0) || el.getClientRects().length > 0) {
        return true;
      }
      if (style.display === 'contents' && el.children.length > 0) {
        return Array.from(el.children).some((child) => isElementVisible(child));
      }
      return false;
    } catch {
      return false;
    }
  }

  function isElementEnabled(el) {
    if (!el) return false;
    if (el.disabled) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    return true;
  }

  function isElementClickable(el) {
    if (!isElementVisible(el) || !isElementEnabled(el)) return false;
    try {
      const style = window.getComputedStyle(el);
      if (style.pointerEvents === 'none') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    } catch {
      return true;
    }
  }

  function getPageText() {
    const roots = collectRoots(document);
    return roots
      .map((r) => (r.body ? r.body.innerText : r.textContent) || '')
      .join('\n');
  }

  function getActiveScopeRoot() {
    const dialogs = deepQueryAll('[role="dialog"]').filter(isElementVisible);
    if (dialogs.length > 0) {
      return dialogs[dialogs.length - 1];
    }
    return document;
  }

  function queryInRoot(root, selector) {
    if (root === document) {
      return deepQueryAll(selector);
    }
    const results = [];
    const seen = new Set();
    const roots = collectRoots(root);
    for (const r of roots) {
      let found = [];
      try {
        found = Array.from(r.querySelectorAll(selector));
      } catch {
        continue;
      }
      for (const el of found) {
        if (!seen.has(el)) {
          seen.add(el);
          results.push(el);
        }
      }
    }
    return results;
  }

  function getActiveText() {
    const scope = getActiveScopeRoot();
    if (scope !== document) {
      return scope.innerText || scope.textContent || '';
    }
    return getPageText();
  }

  function getSearchRootsForClickables(includePortals = true) {
    const scope = getActiveScopeRoot();
    const roots = [scope];
    if (scope !== document && includePortals) {
      const portals = deepQueryAll('[role="menu"], [role="listbox"], [role="menubar"], [role="tooltip"]')
        .filter((el) => isElementVisible(el) && !scope.contains(el));
      for (const p of portals) {
        roots.push(p);
      }
      if (document.body) {
        for (const child of Array.from(document.body.children)) {
          if (child === scope || child.contains(scope) || !isElementVisible(child)) continue;
          const role = norm(child.getAttribute('role'));
          if (role === 'dialog' || child.querySelector?.('[role="menu"], [role="menuitem"], [role="listbox"]')) {
            roots.push(child);
          }
        }
      }
    }
    return roots;
  }

  function digitsOnly(str) {
    return String(str || '').replace(/\D+/g, '');
  }

  // ==========================================================================
  // Weighted Multi-Strategy Element Finders
  // ==========================================================================

  function getLabelTextForInput(input) {
    const parts = [];
    if (input.id) {
      const label = document.querySelector(`label[for="${CSS.escape(input.id)}"]`);
      if (label) parts.push(label.innerText || label.textContent || '');
    }
    const parentLabel = input.closest('label');
    if (parentLabel) parts.push(parentLabel.innerText || parentLabel.textContent || '');
    const labelledBy = input.getAttribute('aria-labelledby');
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const ref = document.getElementById(id);
        if (ref) parts.push(ref.innerText || ref.textContent || '');
      }
    }
    return parts.join(' ');
  }

  function findInput({
    placeholders = [],
    labels = [],
    types = [],
    names = [],
    allowDisabled = false,
    allowSingleFallback = false
  } = {}) {
    const candidates = queryInRoot(getActiveScopeRoot(), 'input, textarea, [contenteditable="true"]');
    let best = null;
    let bestScore = -1;
    const eligible = [];

    for (const el of candidates) {
      if (!isElementVisible(el)) continue;
      if (!allowDisabled && !isElementEnabled(el)) continue;

      const ph = norm(el.getAttribute('placeholder'));
      const aria = norm(el.getAttribute('aria-label'));
      const name = norm(el.getAttribute('name'));
      const type = norm(el.getAttribute('type') || 'text');
      const labelTxt = norm(getLabelTextForInput(el));
      const haystack = `${ph} ${aria} ${name} ${labelTxt}`;

      if (type === 'hidden' || type === 'checkbox' || type === 'radio' || type === 'submit' || type === 'button') continue;
      eligible.push(el);

      let score = 0;

      for (const p of placeholders) {
        const np = norm(p);
        if (ph === np) score += 100;
        else if (ph.includes(np)) score += 60;
        else if (aria.includes(np)) score += 50;
      }

      for (const l of labels) {
        const nl = norm(l);
        if (aria === nl || labelTxt === nl) score += 90;
        else if (haystack.includes(nl)) score += 45;
      }

      for (const n of names) {
        const nn = norm(n);
        if (name === nn) score += 70;
        else if (name.includes(nn)) score += 35;
      }

      if (types.length > 0) {
        if (types.includes(type)) score += 25;
        else score -= 15;
      }

      if (score > bestScore && score > 0) {
        bestScore = score;
        best = el;
      }
    }

    if (!best && allowSingleFallback && eligible.length > 0) {
      if (eligible.length === 1) return eligible[0];
      const typed = types.length > 0 ? eligible.find((el) => types.includes(norm(el.getAttribute('type') || 'text'))) : null;
      if (typed) return typed;
    }

    return best;
  }

  function findClickable({
    exactTexts = [],
    containsTexts = [],
    ariaLabels = [],
    excludeTexts = [],
    requireEnabled = true,
    includePortals = true,
    allowTextFallback = true
  } = {}) {
    const selector = [
      'button',
      'a',
      '[role="button"]',
      '[role="link"]',
      '[role="menuitem"]',
      '[role="menuitemradio"]',
      '[role="option"]',
      '[role="radio"]',
      '[role="switch"]',
      '[role="tab"]',
      '[tabindex]:not([tabindex="-1"])',
      'label',
      'summary',
      '[onclick]'
    ].join(', ');

    const searchRoots = getSearchRootsForClickables(includePortals);
    const candidates = [];
    const seen = new Set();
    for (const root of searchRoots) {
      for (const el of queryInRoot(root, selector)) {
        if (!seen.has(el)) {
          seen.add(el);
          candidates.push(el);
        }
      }
    }

    const scoreElement = (el, isFallback = false) => {
      if (!isElementVisible(el)) return -1;
      if (requireEnabled && !isElementEnabled(el)) return -1;

      const text = norm(el.innerText || el.textContent);
      const aria = norm(el.getAttribute('aria-label'));
      const title = norm(el.getAttribute('title'));
      const combined = `${text} ${aria} ${title}`.trim();
      if (!combined) return -1;

      if (excludeTexts.some((ex) => combined.includes(norm(ex)))) {
        return -1;
      }

      let score = 0;

      for (const t of exactTexts) {
        const nt = norm(t);
        if (text === nt) score += 120;
        else if (aria === nt) score += 110;
      }

      for (const a of ariaLabels) {
        const na = norm(a);
        if (aria === na) score += 105;
        else if (aria.includes(na)) score += 65;
      }

      for (const c of containsTexts) {
        const nc = norm(c);
        if (text === nc) score += 100;
        else if (text.includes(nc)) score += 55 - Math.min(text.length, 45) * 0.35;
        else if (combined.includes(nc)) score += 40;
      }

      if (score <= 0) return -1;

      const tag = el.tagName;
      if (tag === 'BUTTON' || el.getAttribute('role') === 'button') score += 10;
      if (tag === 'A' || el.getAttribute('role') === 'link') score += 6;
      if (el.getAttribute('role') === 'menuitem' || el.getAttribute('role') === 'radio') score += 8;

      if (isFallback) {
        try {
          if (window.getComputedStyle(el).cursor === 'pointer') score += 15;
          const rect = el.getBoundingClientRect();
          if (rect.height > 0 && rect.height <= 96) score += 10;
          if (text.length > 80) score -= 25;
        } catch {
          // Ignore
        }
      }

      return score;
    };

    let best = null;
    let bestScore = -1;

    for (const el of candidates) {
      const score = scoreElement(el, false);
      if (score > bestScore && score > 0) {
        bestScore = score;
        best = el;
      }
    }

    if (!best && allowTextFallback && (exactTexts.length > 0 || containsTexts.length > 0)) {
      for (const root of searchRoots) {
        for (const el of queryInRoot(root, 'div, span, li, p')) {
          if (seen.has(el)) continue;
          const txt = norm(el.innerText || el.textContent);
          if (!txt || txt.length > 90) continue;
          const score = scoreElement(el, true);
          if (score > bestScore && score > 0) {
            bestScore = score;
            best = el;
          }
        }
      }
    }

    return best;
  }

  async function findClickableWithScroll(options) {
    let el = findClickable(options);
    if (el) return el;
    // Scroll container/window incrementally to reveal offscreen elements
    try {
      const scrollStep = Math.max(200, Math.floor((window.innerHeight || 600) * 0.6));
      const maxY = Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0);
      for (let y = 0; y <= maxY; y += scrollStep) {
        window.scrollTo(0, y);
        await sleep(60);
        el = findClickable(options);
        if (el) return el;
      }
    } catch {
      // Ignore scroll error
    }
    return null;
  }

  async function waitForClickable(options, timeoutMs = 2400, pollMs = 200) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const el = findClickable(options);
      if (el) return el;
      await sleep(pollMs);
    }
    return findClickableWithScroll(options);
  }

  // ==========================================================================
  // React-Safe Input & Click Actions (Visibility + Clickability + Jitter)
  // ==========================================================================

  async function humanClick(el) {
    if (!el) throw new Error('Target element not found for click');
    try {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    } catch {
      // Ignore
    }
    await humanDelay(65, 160);
    if (!isElementClickable(el)) {
      throw new Error('Target element is not visible or clickable');
    }

    const rect = el.getBoundingClientRect();
    const clientX = rect.left + rect.width / 2;
    const clientY = rect.top + rect.height / 2;

    const eventOpts = { bubbles: true, cancelable: true, view: window, clientX, clientY };
    el.dispatchEvent(new PointerEvent('pointerdown', eventOpts));
    el.dispatchEvent(new MouseEvent('mousedown', eventOpts));
    el.dispatchEvent(new PointerEvent('pointerup', eventOpts));
    el.dispatchEvent(new MouseEvent('mouseup', eventOpts));
    el.click();
    await humanDelay(75, 180);
  }

  async function setReactInputValue(el, value) {
    if (!el) throw new Error('Target input element not found');
    const currentVal = el.isContentEditable ? el.textContent : el.value;
    if (String(currentVal || '') === String(value)) {
      return;
    }

    try {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
    } catch {
      // Ignore
    }
    el.focus();
    await humanDelay(55, 140);

    if (el.isContentEditable) {
      el.textContent = value;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }

    const proto =
      el.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;

    const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (nativeSetter) {
      nativeSetter.call(el, '');
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
      nativeSetter.call(el, value);
    } else {
      el.value = value;
    }

    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    await humanDelay(90, 210);
  }

  async function fillOtpSmart(code) {
    const singleInput = findInput({
      placeholders: ['Code', 'Enter code', '6-digit code', '8-digit code'],
      labels: ['Code', 'Enter code', 'Confirmation code']
    });

    const digitBoxes = deepQueryAll('input').filter((el) => {
      if (!isElementVisible(el) || !isElementEnabled(el)) return false;
      const maxLen = el.getAttribute('maxlength');
      const ac = el.getAttribute('autocomplete');
      return maxLen === '1' || ac === 'one-time-code';
    });

    if (digitBoxes.length >= code.length) {
      for (let i = 0; i < code.length; i += 1) {
        await setReactInputValue(digitBoxes[i], code[i]);
      }
      return true;
    }

    if (singleInput) {
      await setReactInputValue(singleInput, code);
      return true;
    }

    return false;
  }

  // ==========================================================================
  // Screen State Classifier & Fast-Fail + Red Error Detector
  // ==========================================================================

  function hasVisibleRedErrorText() {
    const scope = getActiveScopeRoot();
    const candidates = queryInRoot(scope, 'span, div, p, [role="alert"], [aria-live]');
    const errorHint = /(too many|try again|rate limit|unable|error|blocked|suspended|disabled|wait|not available|couldn't)/i;

    for (const el of candidates) {
      if (!isElementVisible(el)) continue;
      const txt = norm(el.innerText || el.textContent);
      if (!txt || txt.length > 180) continue;

      // Skip huge container wrappers that contain normal page copy
      if (el.children && el.children.length > 3) continue;

      let isRed = false;
      try {
        const color = window.getComputedStyle(el).color || '';
        const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
        if (m) {
          const r = Number(m[1]);
          const g = Number(m[2]);
          const b = Number(m[3]);
          if (r >= 170 && g <= 115 && b <= 115) {
            isRed = true;
          }
        }
      } catch {
        // Ignore style error
      }

      if (isRed && (errorHint.test(txt) || txt.length >= 6)) {
        return txt;
      }
      if (el.getAttribute('role') === 'alert' && errorHint.test(txt)) {
        return txt;
      }
    }
    return null;
  }

  function checkFatalErrors() {
    const text = norm(getPageText());
    const fatalPatterns = [
      'account has been suspended',
      'your account was disabled',
      'confirm you\'re human',
      'security check required',
      'too many attempts',
      'try again later',
      'too many requests',
      'rate limit'
    ];
    for (const pat of fatalPatterns) {
      if (text.includes(pat)) {
        return `Meta blocked/rate-limited page ("${pat}")`;
      }
    }
    const redMsg = hasVisibleRedErrorText();
    if (redMsg) {
      return `Meta red error alert ("${redMsg}")`;
    }
    return null;
  }

  function detectScreen() {
    const fullText = norm(getPageText());
    const scope = getActiveScopeRoot();
    const activeText = norm(scope !== document ? scope.innerText || scope.textContent || '' : fullText);
    const text = activeText || fullText;
    const url = window.location.href.toLowerCase();

    if (
      url.includes('auth.meta.com/language') ||
      url.includes('meta.com/quest') ||
      (fullText.includes('meta quest') &&
        !fullText.includes('log in or create an account') &&
        !fullText.includes('confirm your account') &&
        !fullText.includes('create a new password'))
    ) {
      return 'META_QUEST_REDIRECT';
    }

    if (scope !== document && activeText.length < 18) {
      return 'LOADING_MODAL';
    }

    if (text.includes('select your country')) return 'SELECT_COUNTRY';
    const hasPwInputOnCenter =
      url.includes('accountscenter.meta.com') &&
      Boolean(
        findInput({
          placeholders: ['Password', 'Enter password', 'Re-enter password'],
          labels: ['Password', 'Enter password'],
          types: ['password']
        })
      );
    if (
      text.includes('for your security, please re-enter your password') ||
      text.includes('re-enter your password') ||
      text.includes('reenter your password') ||
      (text.includes('for your security') && text.includes('password')) ||
      (hasPwInputOnCenter && !text.includes('create a new password') && !text.includes('log in or create an account'))
    ) {
      return 'REENTER_PASSWORD';
    }
    if (
      text.includes('delete email?') ||
      text.includes('delete email address?') ||
      text.includes("you'll no longer be able to use this email") ||
      text.includes('no longer be able to use this email')
    ) {
      return 'DELETE_EMAIL_CONFIRM';
    }
    if (
      (text.includes('delete email address') || text.includes('delete email') || text.includes('manage visibility')) &&
      !text.includes('add new contact info') &&
      !text.includes('add mobile number') &&
      !text.includes('email deleted') &&
      !text.includes('meta security checkup')
    ) {
      return 'EMAIL_DETAIL';
    }
    if (
      text.includes('your two-factor authentication is set up') ||
      text.includes('your two-factor authentication has been set up') ||
      text.includes('two-factor authentication is on')
    ) {
      return 'TWO_FACTOR_DONE';
    }
    if (text.includes('get your code from your authentication app') || (text.includes('enter the 6-digit code') && text.includes('authentication app'))) return 'TWO_FACTOR_ENTER_CODE';
    if (text.includes('connect device') && (text.includes('name this device') || text.includes('name your device') || text.includes("jordan's phone"))) return 'TWO_FACTOR_DEVICE_NAME';
    if (text.includes('instructions for setup') && (text.includes('copy key') || text.includes('enter code'))) return 'TWO_FACTOR_QR_KEY';
    if (text.includes('help protect your account') && (text.includes('authentication app') || text.includes('sms or whatsapp'))) return 'TWO_FACTOR_METHOD';
    if (text.includes('set up extra protection for your meta account')) return 'TWO_FACTOR_INTRO';
    if (text.includes('enter confirmation code') && (text.includes('change phone number') || text.includes('enter the 6-digit code'))) return 'ENTER_SMS_CONFIRM_CODE';

    const hasPhoneField = Boolean(
      findInput({
        placeholders: ['Enter mobile number', 'Phone number', 'Mobile number'],
        labels: ['Enter mobile number', 'Phone number']
      })
    );
    const isContactMenuScreen =
      text.includes('add new contact info') ||
      text.includes('see notification preferences') ||
      (text.includes('add email') && text.includes('add mobile number'));

    if ((text.includes('add mobile number') || text.includes('add phone number')) && !isContactMenuScreen && (hasPhoneField || !text.includes('contact info'))) {
      return 'ADD_MOBILE_NUMBER';
    }
    if (
      isContactMenuScreen ||
      (text.includes('contact info') && text.includes('use this info to log in')) ||
      (url.includes('contact_points') && (text.includes('contact info') || text.includes('add new contact')))
    ) {
      return 'CONTACT_INFO';
    }
    if (text.includes('login and security') && text.includes('two-factor authentication')) return 'LOGIN_AND_SECURITY';
    if ((text.includes('meta account') && (text.includes('login and security') || text.includes('personal details'))) || url.includes('accountscenter.meta.com')) return 'META_ACCOUNT_HOME';
    if (text.includes('create a new password')) return 'CREATE_NEW_PASSWORD';
    if (text.includes('confirm your account') && text.includes('enter that code')) return 'CONFIRM_ACCOUNT_CODE';
    if (text.includes('choose a way to log in') && text.includes('get code via email')) return 'CHOOSE_LOGIN_WAY';
    if (text.includes('enter your code to sign up') && text.includes('try another way')) return 'ENTER_SIGNUP_CODE';
    if (text.includes('log in or create an account') || findInput({ placeholders: ['Mobile number or email'] })) return 'LOGIN_EMAIL';
    if (text.includes('join the waitlist') || text.includes('join waitlist') || url.includes('muse.ai/access')) return 'MUSE_WAITLIST';
    if (text.includes('general') || text.includes('settings')) return 'MUSE_OR_SETTINGS';

    return 'UNKNOWN';
  }

  // ==========================================================================
  // Step Handlers (Exact Video Sequence + Skip-and-Rotate Guards)
  // ==========================================================================

  async function handleStepSubmitEmail({ email }) {
    const fatal = checkFatalErrors();
    if (fatal) return { ok: false, fatal: true, skipAndRotate: true, reason: 'RED_ERROR_ON_LOGIN', error: `FATAL: ${fatal}` };

    const screen = detectScreen();
    if (screen === 'ENTER_SIGNUP_CODE' || screen === 'CHOOSE_LOGIN_WAY' || screen === 'CONFIRM_ACCOUNT_CODE') {
      return { ok: true, screen };
    }

    const emailInput = findInput({
      placeholders: ['Mobile number or email', 'Email', 'Email address'],
      labels: ['Mobile number or email', 'Email']
    });
    if (!emailInput) {
      const loginTrigger = await findClickableWithScroll({
        exactTexts: ['Log in', 'Sign in', 'Get started', 'Continue with Meta'],
        containsTexts: ['Log in', 'Sign in', 'Continue with Meta']
      });
      if (loginTrigger) {
        await humanClick(loginTrigger);
        await sleep(850);
        return { ok: false, screen, error: 'Clicked login trigger on Muse landing...' };
      }
      return { ok: false, screen, error: 'Email input not visible yet' };
    }

    await setReactInputValue(emailInput, email);
    await humanDelay(200, 380);

    const continueBtn = await findClickableWithScroll({
      exactTexts: ['Continue', 'Next'],
      containsTexts: ['Continue']
    });
    if (!continueBtn) {
      return { ok: false, screen, error: 'Continue button not enabled/found' };
    }

    await humanClick(continueBtn);
    await humanDelay(650, 1050);

    // Check immediately if a red rate-limit error appeared on submit
    const postFatal = checkFatalErrors();
    if (postFatal) {
      return { ok: false, fatal: true, skipAndRotate: true, reason: 'RED_ERROR_AFTER_EMAIL', error: `FATAL: ${postFatal}` };
    }

    window.__TRY_ANOTHER_WAY_WAIT_START = Date.now();
    return { ok: true, screen: detectScreen() };
  }

  async function handleStepTryAnotherWay() {
    if (!window.__TRY_ANOTHER_WAY_WAIT_START) {
      window.__TRY_ANOTHER_WAY_WAIT_START = Date.now();
    }

    const fatal = checkFatalErrors();
    if (fatal) {
      window.__TRY_ANOTHER_WAY_WAIT_START = 0;
      return { ok: false, fatal: true, skipAndRotate: true, reason: 'RED_ERROR_TRY_ANOTHER_WAY', error: `FATAL: ${fatal}` };
    }

    const screen = detectScreen();
    if (screen === 'CONFIRM_ACCOUNT_CODE') {
      window.__TRY_ANOTHER_WAY_WAIT_START = 0;
      return { ok: true, screen };
    }

    const tryBtn = await findClickableWithScroll({
      exactTexts: ['Try another way'],
      containsTexts: ['Try another way']
    });

    if (screen === 'ENTER_SIGNUP_CODE' || tryBtn) {
      if (!tryBtn) {
        return {
          ok: false,
          fatal: true,
          skipAndRotate: true,
          reason: 'MISSING_TRY_ANOTHER_WAY',
          error: '"Try another way" button not found on verification screen'
        };
      }
      await humanClick(tryBtn);
      await humanDelay(650, 950);

      // Check right after clicking "Try another way" for red error ("Too many attempts. Try again later.")
      const afterClickFatal = checkFatalErrors();
      if (afterClickFatal) {
        window.__TRY_ANOTHER_WAY_WAIT_START = 0;
        return {
          ok: false,
          fatal: true,
          skipAndRotate: true,
          reason: 'RED_ERROR_AFTER_TRY_ANOTHER_WAY',
          error: `FATAL: ${afterClickFatal}`
        };
      }
    }

    if (detectScreen() === 'CHOOSE_LOGIN_WAY') {
      const emailOption = await findClickableWithScroll({
        containsTexts: ['Get code via email']
      });
      if (emailOption) {
        await humanClick(emailOption);
        await humanDelay(240, 420);
      }
      const contBtn = await findClickableWithScroll({
        exactTexts: ['Continue'],
        containsTexts: ['Continue']
      });
      if (!contBtn) return { ok: false, screen: detectScreen(), error: 'Continue button on "Choose a way to log in" not found' };
      await humanClick(contBtn);
      await humanDelay(750, 1100);

      const postChooseFatal = checkFatalErrors();
      if (postChooseFatal) {
        window.__TRY_ANOTHER_WAY_WAIT_START = 0;
        return {
          ok: false,
          fatal: true,
          skipAndRotate: true,
          reason: 'RED_ERROR_AFTER_CHOOSE_WAY',
          error: `FATAL: ${postChooseFatal}`
        };
      }
    }

    const finalScreen = detectScreen();
    if (finalScreen === 'CONFIRM_ACCOUNT_CODE') {
      window.__TRY_ANOTHER_WAY_WAIT_START = 0;
      return { ok: true, screen: finalScreen };
    }

    // If email was submitted and we're on a code/verification screen (or stayed past 7s)
    // WITHOUT "Try another way" option anywhere, skip this email & rotate fingerprint/MAC!
    const text = norm(getPageText());
    const looksLikeCodeOrPostEmailScreen =
      text.includes('enter your code') ||
      text.includes('6-digit code') ||
      text.includes('confirm your account') ||
      text.includes('sent to') ||
      text.includes('resend code');

    const elapsed = Date.now() - window.__TRY_ANOTHER_WAY_WAIT_START;
    if ((looksLikeCodeOrPostEmailScreen && !tryBtn && elapsed > 3000) || (elapsed > 7500 && !tryBtn)) {
      window.__TRY_ANOTHER_WAY_WAIT_START = 0;
      return {
        ok: false,
        fatal: true,
        skipAndRotate: true,
        reason: 'MISSING_TRY_ANOTHER_WAY',
        error: '"Try another way" option did not appear for this email'
      };
    }

    return { ok: false, screen: finalScreen, error: `Waiting for "Confirm your account" screen (current: ${finalScreen})` };
  }

  async function handleStepSubmitOtp({ otp }) {
    const fatal = checkFatalErrors();
    if (fatal) return { ok: false, fatal: true, skipAndRotate: true, error: `FATAL: ${fatal}` };

    const screen = detectScreen();
    if (screen === 'CREATE_NEW_PASSWORD') {
      return { ok: true, screen };
    }

    const filled = await fillOtpSmart(otp);
    if (!filled) {
      return { ok: false, screen, error: 'OTP input ("Code") not found' };
    }

    await humanDelay(250, 420);
    const nextBtn = await findClickableWithScroll({
      exactTexts: ['Next', 'Confirm', 'Continue'],
      containsTexts: ['Next']
    });
    if (!nextBtn) return { ok: false, screen, error: '"Next" button not ready after entering OTP' };

    await humanClick(nextBtn);
    await humanDelay(850, 1200);
    return { ok: true, screen: detectScreen() };
  }

  async function handleStepSetPassword({ password }) {
    const fatal = checkFatalErrors();
    if (fatal) return { ok: false, fatal: true, error: `FATAL: ${fatal}` };

    const screen = detectScreen();
    if (screen === 'MUSE_WAITLIST' || screen === 'MUSE_OR_SETTINGS' || screen === 'META_ACCOUNT_HOME' || screen === 'LOGIN_AND_SECURITY') {
      return { ok: true, screen };
    }
    if (screen !== 'CREATE_NEW_PASSWORD') {
      return { ok: false, screen, error: `Waiting for "Create a new password" screen (current: ${screen})` };
    }

    const pwInput = findInput({
      placeholders: ['New password (required)', 'New password', 'Password'],
      labels: ['New password'],
      types: ['password', 'text']
    });
    if (!pwInput) return { ok: false, screen, error: 'New password input not found' };

    await setReactInputValue(pwInput, password);
    await humanDelay(160, 320);

    const resetBtn = await findClickableWithScroll({
      exactTexts: ['Reset password', 'Save', 'Continue'],
      containsTexts: ['Reset password']
    });
    if (!resetBtn) return { ok: false, screen, error: '"Reset password" button not ready' };

    await humanClick(resetBtn);
    await sleep(450);
    return { ok: true, screen: detectScreen() };
  }

  async function handleStepWaitWaitlist() {
    const screen = detectScreen();
    const text = norm(getPageText());
    const url = window.location.href.toLowerCase();
    if (
      screen === 'MUSE_WAITLIST' ||
      text.includes('join the waitlist') ||
      text.includes('join waitlist') ||
      url.includes('muse.ai/access')
    ) {
      return { ok: true, screen };
    }
    return { ok: false, screen, error: `Waiting for Join waitlist (current: ${screen})` };
  }

  async function handleStep2faPrimeSmsPhone({ countryCode, countryName, dialCode, localNumber }) {
    const screen = detectScreen();

    if (screen === 'META_QUEST_REDIRECT') {
      return { ok: false, screen, redirectTo: 'https://accountscenter.meta.com/password_and_security/two_factor', error: 'Blocked Meta Quest redirect' };
    }

    if (screen === 'LOADING_MODAL') {
      return { ok: false, screen, error: 'Waiting for modal content to finish loading...' };
    }

    if (screen === 'SELECT_COUNTRY') {
      await pickCountryFromOpenModal(countryCode, countryName, dialCode);
      return { ok: false, screen, error: 'Picked country & clicked Save...' };
    }

    if (screen === 'ENTER_SMS_CONFIRM_CODE') {
      return { ok: true, screen };
    }

    if (screen === 'META_ACCOUNT_HOME' || screen === 'LOGIN_AND_SECURITY') {
      const tfaBtn = await findClickableWithScroll({ containsTexts: ['Two-factor authentication'], excludeTexts: ['Learn more'] });
      if (tfaBtn) {
        await humanClick(tfaBtn);
        await sleep(350);
        return { ok: false, screen, error: 'Opening 2FA...' };
      }
      return { ok: false, screen, error: 'Opening 2FA page...' };
    }

    if (screen === 'TWO_FACTOR_INTRO') {
      const startBtn = await findClickableWithScroll({ exactTexts: ['Get started'], containsTexts: ['Get started'], excludeTexts: ['Learn more'] });
      if (startBtn) {
        await humanClick(startBtn);
        await sleep(350);
        return { ok: false, screen, error: 'Clicked Get started (fast)...' };
      }
    }

    if (screen === 'TWO_FACTOR_METHOD') {
      const smsOpt = await findClickableWithScroll({ containsTexts: ['SMS or WhatsApp'], excludeTexts: ['Learn more', 'Authentication app'] });
      if (smsOpt) {
        await humanClick(smsOpt);
        await sleep(220);
      }
      const contBtn = await findClickableWithScroll({ exactTexts: ['Continue'], containsTexts: ['Continue'], excludeTexts: ['Learn more'] });
      if (contBtn) {
        await humanClick(contBtn);
        await sleep(500);
      }
      return { ok: false, screen, error: 'Selected SMS or WhatsApp...' };
    }

    if (screen === 'ADD_MOBILE_NUMBER') {
      const readyCountry = await selectCountryInPicker(countryCode, countryName, dialCode);
      if (!readyCountry) {
        return { ok: false, screen, error: `Selecting country ${countryName} (${dialCode})...` };
      }

      const phoneInput = findInput({
        placeholders: ['Phone number', 'Enter mobile number', 'Mobile number'],
        labels: ['Phone number', 'Enter mobile number'],
        types: ['tel', 'text', 'number'],
        allowSingleFallback: true
      });
      if (!phoneInput) return { ok: false, screen, error: 'Phone number input not found on SMS 2FA' };

      await setReactInputValue(phoneInput, localNumber);
      await sleep(200);

      const nextBtn = await waitForClickable({
        exactTexts: ['Next', 'Continue'],
        containsTexts: ['Next'],
        excludeTexts: ['Learn more']
      }, 2200, 180);
      if (!nextBtn) return { ok: false, screen, error: '"Next" button not ready on SMS 2FA phone screen' };

      await humanClick(nextBtn);
      await sleep(650);
      if (detectScreen() === 'ENTER_SMS_CONFIRM_CODE') {
        return { ok: true, screen: 'ENTER_SMS_CONFIRM_CODE' };
      }
      return { ok: false, screen, error: 'Submitted phone on SMS 2FA, waiting for confirmation screen...' };
    }

    return { ok: false, screen, error: `Priming SMS 2FA phone (current: ${screen})` };
  }

  async function handleStepOpenLoginAndSecurity() {
    const screen = detectScreen();
    if (screen === 'LOGIN_AND_SECURITY') return { ok: true, screen };

    if (screen === 'META_ACCOUNT_HOME') {
      const loginSec = await findClickableWithScroll({
        containsTexts: ['Login and security']
      });
      if (loginSec) {
        await humanClick(loginSec);
        await sleep(800);
        return { ok: true, screen: detectScreen() };
      }
    }

    const metaAccLink = await findClickableWithScroll({ containsTexts: ['Meta Account'] });
    if (metaAccLink) {
      await humanClick(metaAccLink);
      await sleep(1000);
      return { ok: false, screen, error: 'Opening Meta Account...' };
    }

    const generalBtn = await findClickableWithScroll({ exactTexts: ['General'], containsTexts: ['General'] });
    if (generalBtn) {
      await humanClick(generalBtn);
      await sleep(600);
      return { ok: false, screen, error: 'Opened General menu...' };
    }

    const settingsBtn = await findClickableWithScroll({ exactTexts: ['Settings'], containsTexts: ['Settings'] });
    if (settingsBtn) {
      await humanClick(settingsBtn);
      await sleep(600);
      return { ok: false, screen, error: 'Opened Settings...' };
    }

    const menuBtn = await findClickableWithScroll({
      ariaLabels: ['More', 'Menu', 'Options', 'Settings', 'Account'],
      exactTexts: ['...', '•••', '⋯']
    });
    if (menuBtn) {
      await humanClick(menuBtn);
      await sleep(600);
      return { ok: false, screen, error: 'Clicked menu trigger...' };
    }

    if (!window.location.hostname.includes('accountscenter')) {
      window.location.href = 'https://accountscenter.meta.com/password_and_security';
      await sleep(1200);
      return { ok: false, screen, error: 'Navigating directly to Meta Account Center...' };
    }

    return { ok: false, screen, error: `Looking for Login and security (current: ${screen})` };
  }

  function hasSelectedCountryInActiveView(countryCode, countryName, dialCode) {
    const activeText = norm(getActiveText());
    const nameMatch = norm(`${countryName} (${dialCode})`);
    if (activeText.includes(nameMatch)) return true;

    const cc = norm(countryCode);
    const dc = norm(dialCode);
    if (
      cc &&
      (activeText.includes(`${cc} (${dc})`) ||
        activeText.includes(`${cc} ${dc}`) ||
        activeText.includes(`${cc}${dc}`))
    ) {
      return true;
    }

    const scope = getActiveScopeRoot();
    if (window.__META_PICKED_COUNTRY && window.__META_PICKED_COUNTRY.scope === scope && window.__META_PICKED_COUNTRY.code === countryCode) {
      return true;
    }
    return false;
  }

  async function pickCountryFromOpenModal(countryCode, countryName, dialCode) {
    const searchInput = findInput({
      placeholders: ['Search', 'Search country', 'Country'],
      labels: ['Search']
    });
    if (searchInput) {
      await setReactInputValue(searchInput, countryName);
      await sleep(350);
    }

    const exactLabel = `${countryName} (${dialCode})`;
    const option = await findClickableWithScroll({
      exactTexts: [exactLabel, `${countryName} ${dialCode}`, countryName],
      containsTexts: [exactLabel, `${countryName} ${dialCode}`],
      excludeTexts: ['Learn more', 'Quest', 'Language', 'Manage account', 'Privacy', 'Save', 'Cancel']
    });
    if (option) {
      try {
        option.scrollIntoView({ block: 'center', behavior: 'instant' });
      } catch {
        // Ignore
      }
      await humanClick(option);
      const radioChild = option.querySelector?.('input[type="radio"], [role="radio"]');
      if (radioChild && !radioChild.checked) {
        await humanClick(radioChild);
      }
      await sleep(300);
    }

    for (let i = 0; i < 6; i += 1) {
      const saveBtn = findClickable({
        exactTexts: ['Save', 'Done', 'Confirm'],
        containsTexts: ['Save'],
        excludeTexts: ['Learn more']
      });
      if (saveBtn) {
        await humanClick(saveBtn);
        await sleep(450);
        if (detectScreen() !== 'SELECT_COUNTRY') {
          window.__META_PICKED_COUNTRY = { scope: getActiveScopeRoot(), code: countryCode };
        }
        return true;
      }
      await sleep(200);
    }

    return Boolean(option);
  }

  async function selectCountryInPicker(countryCode, countryName, dialCode) {
    if (hasSelectedCountryInActiveView(countryCode, countryName, dialCode)) {
      return true;
    }

    if (detectScreen() === 'SELECT_COUNTRY') {
      await pickCountryFromOpenModal(countryCode, countryName, dialCode);
      return detectScreen() !== 'SELECT_COUNTRY' || hasSelectedCountryInActiveView(countryCode, countryName, dialCode);
    }

    const changeBtn = await findClickableWithScroll({
      exactTexts: ['Change'],
      containsTexts: ['Change'],
      excludeTexts: ['Learn more']
    });
    if (!changeBtn) {
      const selectEl = queryInRoot(getActiveScopeRoot(), 'select').find(isElementVisible);
      if (selectEl) {
        for (const opt of Array.from(selectEl.options)) {
          const t = norm(opt.textContent);
          if (t.includes(norm(countryName)) && t.includes(norm(dialCode))) {
            selectEl.value = opt.value;
            selectEl.dispatchEvent(new Event('change', { bubbles: true }));
            window.__META_PICKED_COUNTRY = { scope: getActiveScopeRoot(), code: countryCode };
            return true;
          }
        }
      }
      return false;
    }

    await humanClick(changeBtn);
    for (let w = 0; w < 10; w += 1) {
      await sleep(250);
      if (detectScreen() === 'SELECT_COUNTRY') {
        await pickCountryFromOpenModal(countryCode, countryName, dialCode);
        await sleep(350);
        return detectScreen() !== 'SELECT_COUNTRY' || hasSelectedCountryInActiveView(countryCode, countryName, dialCode);
      }
    }

    return false;
  }

  async function handleStepAddPhoneNumber({ countryCode, countryName, dialCode, localNumber }) {
    const screen = detectScreen();

    if (screen === 'META_QUEST_REDIRECT') {
      return { ok: false, screen, redirectTo: 'https://accountscenter.meta.com/password_and_security', error: 'Blocked Meta Quest redirect' };
    }

    if (screen === 'LOADING_MODAL') {
      return { ok: false, screen, error: 'Waiting for modal content to finish loading...' };
    }

    if (screen === 'SELECT_COUNTRY') {
      await pickCountryFromOpenModal(countryCode, countryName, dialCode);
      return { ok: false, screen, error: 'Picked country & clicked Save...' };
    }

    if (screen === 'CONTACT_INFO') {
      const pageDigits = digitsOnly(getPageText());
      const numDigits = digitsOnly(localNumber);
      if (numDigits.length >= 6 && pageDigits.includes(numDigits.slice(-7))) {
        return { ok: true, screen };
      }

      let addMobBtn = findClickable({
        exactTexts: ['Add mobile number', 'Add phone number'],
        containsTexts: ['Add mobile number'],
        excludeTexts: ['Add email', 'Add new contact info'],
        includePortals: true
      });
      if (!addMobBtn) {
        const addNewBtn = await findClickableWithScroll({
          exactTexts: ['Add new contact info'],
          containsTexts: ['Add new contact info']
        });
        if (addNewBtn) {
          await humanClick(addNewBtn);
          addMobBtn = await waitForClickable({
            exactTexts: ['Add mobile number', 'Add phone number'],
            containsTexts: ['Add mobile number'],
            excludeTexts: ['Add email', 'Add new contact info'],
            includePortals: true
          }, 2400, 180);
          if (!addMobBtn) {
            return { ok: false, screen, error: 'Clicked Add new contact info, waiting for Add mobile number...' };
          }
        }
      }

      if (addMobBtn) {
        await humanClick(addMobBtn);
        for (let w = 0; w < 9; w += 1) {
          await sleep(220);
          if (detectScreen() === 'ADD_MOBILE_NUMBER') break;
        }
      }
    }

    if (screen === 'META_ACCOUNT_HOME' || screen === 'LOGIN_AND_SECURITY') {
      const contactBtn = await findClickableWithScroll({
        exactTexts: ['Contact info'],
        containsTexts: ['Contact info']
      });
      if (contactBtn) {
        await humanClick(contactBtn);
        await sleep(700);
        return { ok: false, screen, error: 'Opening Contact info...' };
      }
      const personalBtn = await findClickableWithScroll({
        exactTexts: ['Personal details'],
        containsTexts: ['Personal details']
      });
      if (personalBtn) {
        await humanClick(personalBtn);
        await sleep(700);
        return { ok: false, screen, error: 'Opening Personal details...' };
      }
      const loginSecBtn = await findClickableWithScroll({ containsTexts: ['Login and security', 'Password and security'] });
      if (loginSecBtn) {
        await humanClick(loginSecBtn);
        await sleep(700);
      }
      return { ok: false, screen, error: 'Opening Contact info...' };
    }

    if (detectScreen() === 'ADD_MOBILE_NUMBER') {
      const readyCountry = await selectCountryInPicker(countryCode, countryName, dialCode);
      if (!readyCountry) {
        return { ok: false, screen: 'ADD_MOBILE_NUMBER', error: `Selecting country ${countryName} (${dialCode})...` };
      }

      const phoneInput = findInput({
        placeholders: ['Enter mobile number', 'Phone number', 'Mobile number'],
        labels: ['Enter mobile number', 'Phone number'],
        types: ['tel', 'text', 'number'],
        allowSingleFallback: true
      });
      if (!phoneInput) return { ok: false, screen: 'ADD_MOBILE_NUMBER', error: 'Mobile number input not found' };

      await setReactInputValue(phoneInput, localNumber);

      const nextBtn = await waitForClickable({
        exactTexts: ['Next', 'Continue', 'Save'],
        containsTexts: ['Next'],
        excludeTexts: ['Learn more']
      }, 2400, 180);
      if (!nextBtn) return { ok: false, screen: 'ADD_MOBILE_NUMBER', error: '"Next" button on Add mobile number not ready' };

      await humanClick(nextBtn);
      for (let w = 0; w < 10; w += 1) {
        await sleep(450);
        const afterScreen = detectScreen();
        if (afterScreen === 'META_QUEST_REDIRECT') {
          return { ok: false, screen: afterScreen, redirectTo: 'https://accountscenter.meta.com/password_and_security', error: 'Blocked Meta Quest redirect' };
        }
        const doneOrClose = findClickable({
          exactTexts: ['Done', 'Close'],
          containsTexts: ['Done'],
          excludeTexts: ['Learn more']
        });
        if (doneOrClose && afterScreen !== 'ADD_MOBILE_NUMBER') {
          await humanClick(doneOrClose);
          await sleep(450);
          return { ok: true, screen: detectScreen() };
        }
        if (afterScreen === 'CONTACT_INFO' && digitsOnly(getPageText()).includes(digitsOnly(localNumber).slice(-7))) {
          return { ok: true, screen: afterScreen };
        }
        if (afterScreen !== 'ADD_MOBILE_NUMBER' && afterScreen !== 'LOADING_MODAL') {
          return { ok: true, screen: afterScreen };
        }
      }
      return { ok: false, screen: detectScreen(), error: 'Submitted mobile number, waiting for confirmation...' };
    }

    return { ok: false, screen: detectScreen(), error: `Navigating to Add mobile number (current: ${detectScreen()})` };
  }

  function extractBase32SecretFromDom() {
    const text = getPageText();
    const groupedMatch = text.match(/\b([A-Z2-7]{4}(?:\s+[A-Z2-7]{4}){3,7})\b/);
    if (groupedMatch) {
      return groupedMatch[1].replace(/\s+/g, '');
    }
    const continuousMatch = text.match(/\b([A-Z2-7]{16,32})\b/);
    if (continuousMatch) {
      return continuousMatch[1];
    }
    return null;
  }

  async function handleStep2faGetSecret() {
    const screen = detectScreen();

    if (screen === 'META_QUEST_REDIRECT') {
      return { ok: false, screen, redirectTo: 'https://accountscenter.meta.com/password_and_security/two_factor', error: 'Blocked Meta Quest redirect' };
    }

    if (screen === 'LOADING_MODAL') {
      return { ok: false, screen, error: 'Waiting for 2FA modal to finish loading...' };
    }

    if (screen === 'CONTACT_INFO') {
      const backBtn = findClickable({ ariaLabels: ['Back', 'Close'], exactTexts: ['<', '←'] });
      if (backBtn) await humanClick(backBtn);
      await sleep(600);
    }

    if (detectScreen() === 'META_ACCOUNT_HOME' || detectScreen() === 'LOGIN_AND_SECURITY') {
      const tfaBtn = await findClickableWithScroll({ containsTexts: ['Two-factor authentication'] });
      if (tfaBtn) {
        await humanClick(tfaBtn);
        await sleep(800);
        return { ok: false, screen: detectScreen(), error: 'Opening Two-factor authentication...' };
      }
      const loginSecBtn = await findClickableWithScroll({ containsTexts: ['Login and security', 'Password and security'] });
      if (loginSecBtn) {
        await humanClick(loginSecBtn);
        await sleep(700);
      }
      return { ok: false, screen: detectScreen(), error: 'Opening Two-factor authentication...' };
    }

    if (detectScreen() === 'TWO_FACTOR_INTRO') {
      const startBtn = await findClickableWithScroll({ exactTexts: ['Get started'], containsTexts: ['Get started'] });
      if (startBtn) {
        await humanClick(startBtn);
        await sleep(800);
      }
      return { ok: false, screen: detectScreen(), error: 'Clicked Get started...' };
    }

    if (detectScreen() === 'TWO_FACTOR_METHOD') {
      const authApp = await findClickableWithScroll({ containsTexts: ['Authentication app'] });
      if (authApp) await humanClick(authApp);
      await sleep(300);
      const contBtn = await findClickableWithScroll({ exactTexts: ['Continue'], containsTexts: ['Continue'] });
      if (contBtn) {
        await humanClick(contBtn);
        await sleep(900);
      }
      return { ok: false, screen: detectScreen(), error: 'Selected Authentication app...' };
    }

    if (detectScreen() === 'TWO_FACTOR_QR_KEY') {
      const secret = extractBase32SecretFromDom();
      if (!secret) {
        return { ok: false, screen: 'TWO_FACTOR_QR_KEY', error: 'Waiting for 2FA Base32 secret key to render...' };
      }

      const copyKeyBtn = await findClickableWithScroll({
        exactTexts: ['Copy key'],
        containsTexts: ['Copy key']
      });
      if (copyKeyBtn) {
        await humanClick(copyKeyBtn);
        await sleep(150);
      }

      const enterCodeBtn = await findClickableWithScroll({
        exactTexts: ['Enter code'],
        containsTexts: ['Enter code']
      });
      if (enterCodeBtn) {
        await humanClick(enterCodeBtn);
        await sleep(350);
      }
      return { ok: true, secret, screen: detectScreen() };
    }

    return { ok: false, screen: detectScreen(), error: `Navigating 2FA setup (current: ${detectScreen()})` };
  }

  async function handleStep2faComplete({ deviceName, totpCode }) {
    const screen = detectScreen();

    if (screen === 'META_QUEST_REDIRECT') {
      return { ok: false, screen, redirectTo: 'https://accountscenter.meta.com/password_and_security/two_factor', error: 'Blocked Meta Quest redirect' };
    }

    if (screen === 'LOADING_MODAL') {
      return { ok: false, screen, error: 'Waiting for 2FA modal to finish loading...' };
    }

    if (screen === 'TWO_FACTOR_DEVICE_NAME') {
      const nameInput = findInput({
        placeholders: ['Name (Jordan\'s phone)', 'Name', 'Device name'],
        labels: ['Name'],
        types: ['text'],
        allowSingleFallback: true
      });
      if (nameInput) {
        await setReactInputValue(nameInput, deviceName || 'OJANTHA');
      }
      const nextBtn = await waitForClickable({ exactTexts: ['Next'], containsTexts: ['Next'] }, 2000, 180);
      if (nextBtn) {
        await humanClick(nextBtn);
        for (let w = 0; w < 8; w += 1) {
          await sleep(220);
          if (detectScreen() === 'TWO_FACTOR_ENTER_CODE') break;
        }
      }
    }

    if (detectScreen() === 'TWO_FACTOR_ENTER_CODE') {
      const filled = await fillOtpSmart(totpCode);
      if (!filled) return { ok: false, screen: 'TWO_FACTOR_ENTER_CODE', error: 'TOTP code input not found' };

      const nextBtn = await waitForClickable({
        exactTexts: ['Next', 'Continue'],
        containsTexts: ['Next'],
        excludeTexts: ['Learn more']
      }, 2200, 180);
      if (!nextBtn) return { ok: false, screen: 'TWO_FACTOR_ENTER_CODE', error: 'Next button after TOTP not ready' };
      await humanClick(nextBtn);

      for (let w = 0; w < 12; w += 1) {
        await sleep(250);
        const s = detectScreen();
        if (s === 'TWO_FACTOR_DONE' || s === 'LOGIN_AND_SECURITY') {
          break;
        }
      }
    }

    if (detectScreen() === 'TWO_FACTOR_DONE') {
      const doneBtn = await waitForClickable({
        exactTexts: ['Done'],
        containsTexts: ['Done'],
        excludeTexts: ['Learn more']
      }, 2000, 150);
      if (doneBtn) {
        await humanClick(doneBtn);
        await sleep(750);
        return { ok: true, screen: detectScreen() };
      }
      return { ok: false, screen: 'TWO_FACTOR_DONE', error: 'Waiting for Done button on Two-factor is set up screen...' };
    }

    if (detectScreen() === 'LOGIN_AND_SECURITY') {
      return { ok: true, screen: 'LOGIN_AND_SECURITY' };
    }

    return { ok: false, screen: detectScreen(), error: `Completing 2FA (current: ${detectScreen()})` };
  }

  async function handleStepDeleteEmail({ email, password }) {
    const pageNorm = norm(getPageText());
    if (pageNorm.includes('email deleted') || pageNorm.includes('email address deleted')) {
      window.__META_DELETE_CLICKED_AT = 0;
      return { ok: true, screen: detectScreen() };
    }

    const screen = detectScreen();

    if (screen === 'META_QUEST_REDIRECT') {
      return { ok: false, screen, redirectTo: 'https://accountscenter.meta.com/password_and_security', error: 'Blocked Meta Quest redirect' };
    }

    if (screen === 'LOADING_MODAL') {
      return { ok: false, screen, error: 'Waiting for modal content to finish loading...' };
    }

    if (screen === 'META_ACCOUNT_HOME' || screen === 'LOGIN_AND_SECURITY') {
      if (
        window.__META_DELETE_CLICKED_AT &&
        Date.now() - window.__META_DELETE_CLICKED_AT < 30000 &&
        !pageNorm.includes(norm(email)) &&
        (pageNorm.includes('meta security checkup') || pageNorm.includes('more from meta'))
      ) {
        window.__META_DELETE_CLICKED_AT = 0;
        return { ok: true, screen };
      }

      const contactBtn = await findClickableWithScroll({ exactTexts: ['Contact info'], containsTexts: ['Contact info'] });
      if (contactBtn) {
        await humanClick(contactBtn);
        await sleep(700);
        return { ok: false, screen, error: 'Opening Contact info to delete email...' };
      }
      const personalBtn = await findClickableWithScroll({ exactTexts: ['Personal details'], containsTexts: ['Personal details'] });
      if (personalBtn) {
        await humanClick(personalBtn);
        await sleep(700);
        return { ok: false, screen, error: 'Opening Personal details to delete email...' };
      }
      const loginSecBtn = await findClickableWithScroll({ containsTexts: ['Login and security', 'Password and security'] });
      if (loginSecBtn) {
        await humanClick(loginSecBtn);
        await sleep(700);
      }
      return { ok: false, screen, error: 'Opening Contact info to delete email...' };
    }

    if (screen === 'CONTACT_INFO') {
      const pageText = norm(getPageText());
      if (!pageText.includes(norm(email))) {
        window.__META_DELETE_CLICKED_AT = 0;
        return { ok: true, screen };
      }
      const emailRow = await findClickableWithScroll({ containsTexts: [email] });
      if (emailRow) {
        await humanClick(emailRow);
        await sleep(700);
      }
      return { ok: false, screen, error: 'Opening email row...' };
    }

    if (screen === 'EMAIL_DETAIL') {
      const delEmailBtn = await findClickableWithScroll({
        exactTexts: ['Delete email', 'Delete email address'],
        containsTexts: ['Delete email', 'Delete email address'],
        excludeTexts: ['Manage visibility']
      });
      if (delEmailBtn) {
        await humanClick(delEmailBtn);
        await sleep(700);
      }
      return { ok: false, screen, error: 'Clicked Delete email...' };
    }

    if (screen === 'DELETE_EMAIL_CONFIRM') {
      const delConfirm = await waitForClickable({
        exactTexts: ['Delete'],
        containsTexts: ['Delete'],
        excludeTexts: ['Delete email', 'Delete email address', 'Cancel']
      }, 2000, 150);
      if (delConfirm) {
        window.__META_DELETE_CLICKED_AT = Date.now();
        await humanClick(delConfirm);
        for (let w = 0; w < 8; w += 1) {
          await sleep(300);
          const nowText = norm(getPageText());
          if (nowText.includes('email deleted') || nowText.includes('email address deleted')) {
            window.__META_DELETE_CLICKED_AT = 0;
            return { ok: true, screen: detectScreen() };
          }
          const cur = detectScreen();
          if (cur === 'REENTER_PASSWORD') {
            break;
          }
          if (cur === 'CONTACT_INFO' && !nowText.includes(norm(email))) {
            window.__META_DELETE_CLICKED_AT = 0;
            return { ok: true, screen: cur };
          }
        }
      }
      return { ok: false, screen: detectScreen(), error: 'Clicked Delete confirmation, waiting for completion or password check...' };
    }

    if (screen === 'REENTER_PASSWORD') {
      const pwInput = findInput({
        placeholders: ['Password', 'Enter password', 'Re-enter password'],
        labels: ['Password', 'Enter password'],
        types: ['password', 'text'],
        allowSingleFallback: true
      });
      if (!pwInput) return { ok: false, screen: 'REENTER_PASSWORD', error: 'Re-enter password input not found' };

      await setReactInputValue(pwInput, password);
      const contBtn = await waitForClickable({
        exactTexts: ['Continue', 'Next'],
        containsTexts: ['Continue'],
        excludeTexts: ['Learn more']
      }, 2400, 180);
      if (!contBtn) return { ok: false, screen: 'REENTER_PASSWORD', error: 'Continue button on password re-entry not ready' };

      await humanClick(contBtn);
      await sleep(900);
      return { ok: false, screen: detectScreen(), error: 'Submitted password re-entry, waiting for final Delete / Email deleted...' };
    }

    return { ok: false, screen, error: `Deleting email (current: ${screen})` };
  }

  // ==========================================================================
  // Android WebView Async Dispatcher
  // ==========================================================================

  async function dispatchAction(action, payload = {}) {
    switch (action) {
      case 'PING':
        return { ok: true, screen: detectScreen(), url: window.location.href };
      case 'DETECT_SCREEN':
        return { ok: true, screen: detectScreen(), textLength: getPageText().length };
      case 'STEP_SUBMIT_EMAIL':
        return await handleStepSubmitEmail(payload);
      case 'STEP_TRY_ANOTHER_WAY':
        return await handleStepTryAnotherWay(payload);
      case 'STEP_SUBMIT_OTP':
        return await handleStepSubmitOtp(payload);
      case 'STEP_SET_PASSWORD':
        return await handleStepSetPassword(payload);
      case 'STEP_WAIT_WAITLIST':
        return await handleStepWaitWaitlist();
      case 'STEP_2FA_PRIME_SMS_PHONE':
        return await handleStep2faPrimeSmsPhone(payload);
      case 'STEP_OPEN_LOGIN_AND_SECURITY':
        return await handleStepOpenLoginAndSecurity();
      case 'STEP_ADD_PHONE_NUMBER':
        return await handleStepAddPhoneNumber(payload);
      case 'STEP_2FA_GET_SECRET':
        return await handleStep2faGetSecret();
      case 'STEP_2FA_COMPLETE':
        return await handleStep2faComplete(payload);
      case 'STEP_DELETE_EMAIL':
        return await handleStepDeleteEmail(payload);
      default:
        return { ok: false, error: `Unknown action: ${action}` };
    }
  }

  window.__MetaAutoInvoke = function(callId, action, payload) {
    Promise.resolve()
      .then(() => dispatchAction(action, payload || {}))
      .then((res) => {
        if (window.__AndroidMetaBridge && typeof window.__AndroidMetaBridge.onResult === 'function') {
          window.__AndroidMetaBridge.onResult(String(callId), JSON.stringify(res || {}));
        }
      })
      .catch((err) => {
        if (window.__AndroidMetaBridge && typeof window.__AndroidMetaBridge.onResult === 'function') {
          window.__AndroidMetaBridge.onResult(
            String(callId),
            JSON.stringify({ ok: false, error: err?.message || String(err) })
          );
        }
      });
  };
})();
