/**
 * Meta AI Auto Task — Content Script & Powerful DOM Detector Engine
 *
 * Designed for Chrome Desktop & Kiwi Browser Mobile viewports across
 * meta.ai, muse.meta.com, auth.meta.com, and accountscenter.meta.com.
 *
 * Features:
 *  - Deep Shadow DOM + same-origin iframe traversal
 *  - React-safe native input value setter + multi-box OTP filling
 *  - Weighted multi-attribute element scorer (aria-label, placeholder, text, role, visibility)
 *  - Reactive screen classifier matching every screen in the reference video
 *  - Fast-fail detection for rate limits, captchas, or account locks
 */

(() => {
  'use strict';

  if (window.__META_AI_AUTO_TASK_LOADED__) {
    return;
  }
  window.__META_AI_AUTO_TASK_LOADED__ = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
      // Meta also mounts floating dropdowns inside body > div layers outside [role="dialog"]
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
          // Prefer compact interactive rows/leafs over giant wrapper divs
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

    // Powerful text/cursor fallback for React elements lacking semantic button/role attributes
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

  async function waitForClickable(options, timeoutMs = 2400, pollMs = 200) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const el = findClickable(options);
      if (el) return el;
      await sleep(pollMs);
    }
    return findClickable(options);
  }

  // ==========================================================================
  // React-Safe Input & Click Actions
  // ==========================================================================

  async function humanClick(el) {
    if (!el) throw new Error('Target element not found for click');
    try {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    } catch {
      // Ignore
    }
    await sleep(35);
    const rect = el.getBoundingClientRect();
    const clientX = rect.left + rect.width / 2;
    const clientY = rect.top + rect.height / 2;

    const eventOpts = { bubbles: true, cancelable: true, view: window, clientX, clientY };
    el.dispatchEvent(new PointerEvent('pointerdown', eventOpts));
    el.dispatchEvent(new MouseEvent('mousedown', eventOpts));
    el.dispatchEvent(new PointerEvent('pointerup', eventOpts));
    el.dispatchEvent(new MouseEvent('mouseup', eventOpts));
    el.click();
    await sleep(65);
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
    await sleep(45);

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
    await sleep(90);
  }

  async function fillOtpSmart(code) {
    // Case 1: Single code input ("Code" or "Enter code")
    const singleInput = findInput({
      placeholders: ['Code', 'Enter code', '6-digit code', '8-digit code'],
      labels: ['Code', 'Enter code', 'Confirmation code']
    });

    // Check if there are multiple single-digit OTP boxes (e.g. 6 or 8 inputs with maxLength=1)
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
  // Screen State Classifier & Fast-Fail Detector
  // ==========================================================================

  function checkFatalErrors() {
    const text = norm(getPageText());
    const fatalPatterns = [
      'account has been suspended',
      'your account was disabled',
      'confirm you\'re human',
      'security check required',
      'try again later',
      'too many requests',
      'rate limit'
    ];
    for (const pat of fatalPatterns) {
      if (text.includes(pat)) {
        return `Meta blocked/rate-limited page ("${pat}")`;
      }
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

    // If a modal dialog is open and currently rendering a skeleton loader, wait cleanly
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

    // IMPORTANT: Check CONTACT_INFO BEFORE ADD_MOBILE_NUMBER so an open "Add new contact info"
    // dropdown showing "Add mobile number" + "Add email" never misclassifies as ADD_MOBILE_NUMBER!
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
  // Step Handlers (Exact Video Sequence)
  // ==========================================================================

  async function handleStepSubmitEmail({ email }) {
    const fatal = checkFatalErrors();
    if (fatal) return { ok: false, fatal: true, error: `FATAL: ${fatal}` };

    const screen = detectScreen();
    if (screen === 'ENTER_SIGNUP_CODE' || screen === 'CHOOSE_LOGIN_WAY' || screen === 'CONFIRM_ACCOUNT_CODE') {
      return { ok: true, screen };
    }

    const emailInput = findInput({
      placeholders: ['Mobile number or email', 'Email', 'Email address'],
      labels: ['Mobile number or email', 'Email']
    });
    if (!emailInput) {
      // On muse.ai landing page, click Log in / Sign in / Continue if login input isn't open yet
      const loginTrigger = findClickable({
        exactTexts: ['Log in', 'Sign in', 'Get started', 'Continue with Meta'],
        containsTexts: ['Log in', 'Sign in', 'Continue with Meta']
      });
      if (loginTrigger) {
        await humanClick(loginTrigger);
        await sleep(900);
        return { ok: false, error: 'Clicked login trigger on Muse landing...' };
      }
      return { ok: false, error: 'Email input not visible yet' };
    }

    await setReactInputValue(emailInput, email);
    await sleep(250);

    const continueBtn = findClickable({
      exactTexts: ['Continue', 'Next'],
      containsTexts: ['Continue']
    });
    if (!continueBtn) {
      return { ok: false, error: 'Continue button not enabled/found' };
    }

    await humanClick(continueBtn);
    await sleep(800);
    return { ok: true };
  }

  async function handleStepTryAnotherWay() {
    const fatal = checkFatalErrors();
    if (fatal) return { ok: false, fatal: true, error: `FATAL: ${fatal}` };

    const screen = detectScreen();
    if (screen === 'CONFIRM_ACCOUNT_CODE') {
      return { ok: true, screen };
    }

    if (screen === 'ENTER_SIGNUP_CODE') {
      const tryBtn = findClickable({
        exactTexts: ['Try another way'],
        containsTexts: ['Try another way']
      });
      if (!tryBtn) return { ok: false, error: '"Try another way" button not found' };
      await humanClick(tryBtn);
      await sleep(700);
    }

    if (detectScreen() === 'CHOOSE_LOGIN_WAY') {
      const emailOption = findClickable({
        containsTexts: ['Get code via email']
      });
      if (emailOption) {
        await humanClick(emailOption);
        await sleep(300);
      }
      const contBtn = findClickable({
        exactTexts: ['Continue'],
        containsTexts: ['Continue']
      });
      if (!contBtn) return { ok: false, error: 'Continue button on "Choose a way to log in" not found' };
      await humanClick(contBtn);
      await sleep(900);
    }

    if (detectScreen() === 'CONFIRM_ACCOUNT_CODE') {
      return { ok: true };
    }
    return { ok: false, error: `Waiting for "Confirm your account" screen (current: ${detectScreen()})` };
  }

  async function handleStepSubmitOtp({ otp }) {
    const fatal = checkFatalErrors();
    if (fatal) return { ok: false, fatal: true, error: `FATAL: ${fatal}` };

    const screen = detectScreen();
    if (screen === 'CREATE_NEW_PASSWORD') {
      return { ok: true };
    }

    const filled = await fillOtpSmart(otp);
    if (!filled) {
      return { ok: false, error: 'OTP input ("Code") not found' };
    }

    await sleep(300);
    const nextBtn = findClickable({
      exactTexts: ['Next', 'Confirm', 'Continue'],
      containsTexts: ['Next']
    });
    if (!nextBtn) return { ok: false, error: '"Next" button not ready after entering OTP' };

    await humanClick(nextBtn);
    await sleep(1000);
    return { ok: true };
  }

  async function handleStepSetPassword({ password }) {
    const fatal = checkFatalErrors();
    if (fatal) return { ok: false, fatal: true, error: `FATAL: ${fatal}` };

    const screen = detectScreen();
    if (screen === 'MUSE_WAITLIST' || screen === 'MUSE_OR_SETTINGS' || screen === 'META_ACCOUNT_HOME' || screen === 'LOGIN_AND_SECURITY') {
      return { ok: true };
    }
    if (screen !== 'CREATE_NEW_PASSWORD') {
      return { ok: false, error: `Waiting for "Create a new password" screen (current: ${screen})` };
    }

    const pwInput = findInput({
      placeholders: ['New password (required)', 'New password', 'Password'],
      labels: ['New password'],
      types: ['password', 'text']
    });
    if (!pwInput) return { ok: false, error: 'New password input not found' };

    await setReactInputValue(pwInput, password);
    await sleep(180);

    const resetBtn = findClickable({
      exactTexts: ['Reset password', 'Save', 'Continue'],
      containsTexts: ['Reset password']
    });
    if (!resetBtn) return { ok: false, error: '"Reset password" button not ready' };

    await humanClick(resetBtn);
    await sleep(450);
    return { ok: true };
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
    return { ok: false, error: `Waiting for Join waitlist (current: ${screen})` };
  }

  async function handleStep2faPrimeSmsPhone({ countryCode, countryName, dialCode, localNumber }) {
    const screen = detectScreen();

    if (screen === 'META_QUEST_REDIRECT') {
      return { ok: false, redirectTo: 'https://accountscenter.meta.com/password_and_security/two_factor', error: 'Blocked Meta Quest redirect' };
    }

    if (screen === 'LOADING_MODAL') {
      return { ok: false, error: 'Waiting for modal content to finish loading...' };
    }

    if (screen === 'SELECT_COUNTRY') {
      await pickCountryFromOpenModal(countryCode, countryName, dialCode);
      return { ok: false, error: 'Picked country & clicked Save...' };
    }

    if (screen === 'ENTER_SMS_CONFIRM_CODE') {
      return { ok: true };
    }

    if (screen === 'META_ACCOUNT_HOME' || screen === 'LOGIN_AND_SECURITY') {
      const tfaBtn = findClickable({ containsTexts: ['Two-factor authentication'], excludeTexts: ['Learn more'] });
      if (tfaBtn) {
        await humanClick(tfaBtn);
        await sleep(350);
        return { ok: false, error: 'Opening 2FA...' };
      }
      return { ok: false, error: 'Opening 2FA page...' };
    }

    if (screen === 'TWO_FACTOR_INTRO') {
      const startBtn = findClickable({ exactTexts: ['Get started'], containsTexts: ['Get started'], excludeTexts: ['Learn more'] });
      if (startBtn) {
        await humanClick(startBtn);
        await sleep(350);
        return { ok: false, error: 'Clicked Get started (fast)...' };
      }
    }

    if (screen === 'TWO_FACTOR_METHOD') {
      const smsOpt = findClickable({ containsTexts: ['SMS or WhatsApp'], excludeTexts: ['Learn more', 'Authentication app'] });
      if (smsOpt) {
        await humanClick(smsOpt);
        await sleep(220);
      }
      const contBtn = findClickable({ exactTexts: ['Continue'], containsTexts: ['Continue'], excludeTexts: ['Learn more'] });
      if (contBtn) {
        await humanClick(contBtn);
        await sleep(500);
      }
      return { ok: false, error: 'Selected SMS or WhatsApp...' };
    }

    if (screen === 'ADD_MOBILE_NUMBER') {
      const readyCountry = await selectCountryInPicker(countryCode, countryName, dialCode);
      if (!readyCountry) {
        return { ok: false, error: `Selecting country ${countryName} (${dialCode})...` };
      }

      const phoneInput = findInput({
        placeholders: ['Phone number', 'Enter mobile number', 'Mobile number'],
        labels: ['Phone number', 'Enter mobile number'],
        types: ['tel', 'text', 'number'],
        allowSingleFallback: true
      });
      if (!phoneInput) return { ok: false, error: 'Phone number input not found on SMS 2FA' };

      await setReactInputValue(phoneInput, localNumber);
      await sleep(200);

      const nextBtn = await waitForClickable({
        exactTexts: ['Next', 'Continue'],
        containsTexts: ['Next'],
        excludeTexts: ['Learn more']
      }, 2200, 180);
      if (!nextBtn) return { ok: false, error: '"Next" button not ready on SMS 2FA phone screen' };

      await humanClick(nextBtn);
      await sleep(650);
      if (detectScreen() === 'ENTER_SMS_CONFIRM_CODE') {
        return { ok: true };
      }
      return { ok: false, error: 'Submitted phone on SMS 2FA, waiting for confirmation screen...' };
    }

    return { ok: false, error: `Priming SMS 2FA phone (current: ${screen})` };
  }

  async function handleStepOpenLoginAndSecurity() {
    const screen = detectScreen();
    if (screen === 'LOGIN_AND_SECURITY') return { ok: true };

    if (screen === 'META_ACCOUNT_HOME') {
      const loginSec = findClickable({
        containsTexts: ['Login and security']
      });
      if (loginSec) {
        await humanClick(loginSec);
        await sleep(800);
        return { ok: true };
      }
    }

    // If on Muse waitlist / home, open "..." -> Settings -> General -> Meta Account
    const metaAccLink = findClickable({ containsTexts: ['Meta Account'] });
    if (metaAccLink) {
      await humanClick(metaAccLink);
      await sleep(1000);
      return { ok: false, error: 'Opening Meta Account...' };
    }

    const generalBtn = findClickable({ exactTexts: ['General'], containsTexts: ['General'] });
    if (generalBtn) {
      await humanClick(generalBtn);
      await sleep(600);
      return { ok: false, error: 'Opened General menu...' };
    }

    const settingsBtn = findClickable({ exactTexts: ['Settings'], containsTexts: ['Settings'] });
    if (settingsBtn) {
      await humanClick(settingsBtn);
      await sleep(600);
      return { ok: false, error: 'Opened Settings...' };
    }

    // Top-right "..." menu button in Muse
    const menuBtn = findClickable({
      ariaLabels: ['More', 'Menu', 'Options', 'Settings', 'Account'],
      exactTexts: ['...', '•••', '⋯']
    });
    if (menuBtn) {
      await humanClick(menuBtn);
      await sleep(600);
      return { ok: false, error: 'Clicked menu trigger...' };
    }

    // Direct URL fallback if Account Center isn't linked from waitlist UI
    if (!window.location.hostname.includes('accountscenter')) {
      window.location.href = 'https://accountscenter.meta.com/password_and_security';
      await sleep(1200);
      return { ok: false, error: 'Navigating directly to Meta Account Center...' };
    }

    return { ok: false, error: `Looking for Login and security (current: ${screen})` };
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
    const option = findClickable({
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

    // Wait briefly for "Save" to become enabled after selecting radio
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

    const changeBtn = findClickable({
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
      return { ok: false, redirectTo: 'https://accountscenter.meta.com/password_and_security', error: 'Blocked Meta Quest redirect' };
    }

    if (screen === 'LOADING_MODAL') {
      return { ok: false, error: 'Waiting for modal content to finish loading...' };
    }

    if (screen === 'SELECT_COUNTRY') {
      await pickCountryFromOpenModal(countryCode, countryName, dialCode);
      return { ok: false, error: 'Picked country & clicked Save...' };
    }

    // Check if phone number is already added in Contact info
    if (screen === 'CONTACT_INFO') {
      const pageDigits = digitsOnly(getPageText());
      const numDigits = digitsOnly(localNumber);
      if (numDigits.length >= 6 && pageDigits.includes(numDigits.slice(-7))) {
        return { ok: true };
      }

      // If dropdown menu is already open, click "Add mobile number" directly
      let addMobBtn = findClickable({
        exactTexts: ['Add mobile number', 'Add phone number'],
        containsTexts: ['Add mobile number'],
        excludeTexts: ['Add email', 'Add new contact info'],
        includePortals: true
      });
      if (!addMobBtn) {
        const addNewBtn = findClickable({
          exactTexts: ['Add new contact info'],
          containsTexts: ['Add new contact info']
        });
        if (addNewBtn) {
          await humanClick(addNewBtn);
          // Poll up to 2.4s for the "Add mobile number" menu option to render
          addMobBtn = await waitForClickable({
            exactTexts: ['Add mobile number', 'Add phone number'],
            containsTexts: ['Add mobile number'],
            excludeTexts: ['Add email', 'Add new contact info'],
            includePortals: true
          }, 2400, 180);
          if (!addMobBtn) {
            return { ok: false, error: 'Clicked Add new contact info, waiting for Add mobile number...' };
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
      const contactBtn = findClickable({
        exactTexts: ['Contact info'],
        containsTexts: ['Contact info']
      });
      if (contactBtn) {
        await humanClick(contactBtn);
        await sleep(700);
        return { ok: false, error: 'Opening Contact info...' };
      }
      const personalBtn = findClickable({
        exactTexts: ['Personal details'],
        containsTexts: ['Personal details']
      });
      if (personalBtn) {
        await humanClick(personalBtn);
        await sleep(700);
        return { ok: false, error: 'Opening Personal details...' };
      }
      const loginSecBtn = findClickable({ containsTexts: ['Login and security', 'Password and security'] });
      if (loginSecBtn) {
        await humanClick(loginSecBtn);
        await sleep(700);
      }
      return { ok: false, error: 'Opening Contact info...' };
    }

    if (detectScreen() === 'ADD_MOBILE_NUMBER') {
      const readyCountry = await selectCountryInPicker(countryCode, countryName, dialCode);
      if (!readyCountry) {
        return { ok: false, error: `Selecting country ${countryName} (${dialCode})...` };
      }

      const phoneInput = findInput({
        placeholders: ['Enter mobile number', 'Phone number', 'Mobile number'],
        labels: ['Enter mobile number', 'Phone number'],
        types: ['tel', 'text', 'number'],
        allowSingleFallback: true
      });
      if (!phoneInput) return { ok: false, error: 'Mobile number input not found' };

      await setReactInputValue(phoneInput, localNumber);

      const nextBtn = await waitForClickable({
        exactTexts: ['Next', 'Continue', 'Save'],
        containsTexts: ['Next'],
        excludeTexts: ['Learn more']
      }, 2400, 180);
      if (!nextBtn) return { ok: false, error: '"Next" button on Add mobile number not ready' };

      await humanClick(nextBtn);
      for (let w = 0; w < 10; w += 1) {
        await sleep(450);
        const afterScreen = detectScreen();
        if (afterScreen === 'META_QUEST_REDIRECT') {
          return { ok: false, redirectTo: 'https://accountscenter.meta.com/password_and_security', error: 'Blocked Meta Quest redirect' };
        }
        const doneOrClose = findClickable({
          exactTexts: ['Done', 'Close'],
          containsTexts: ['Done'],
          excludeTexts: ['Learn more']
        });
        if (doneOrClose && afterScreen !== 'ADD_MOBILE_NUMBER') {
          await humanClick(doneOrClose);
          await sleep(450);
          return { ok: true };
        }
        if (afterScreen === 'CONTACT_INFO' && digitsOnly(getPageText()).includes(digitsOnly(localNumber).slice(-7))) {
          return { ok: true };
        }
        if (afterScreen !== 'ADD_MOBILE_NUMBER' && afterScreen !== 'LOADING_MODAL') {
          return { ok: true };
        }
      }
      return { ok: false, error: 'Submitted mobile number, waiting for confirmation...' };
    }

    return { ok: false, error: `Navigating to Add mobile number (current: ${detectScreen()})` };
  }

  function extractBase32SecretFromDom() {
    const text = getPageText();
    // Matches grouped Base32 keys like "ODIG XMX5 6QXD YDZM" or continuous 16-32 char Base32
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
      return { ok: false, redirectTo: 'https://accountscenter.meta.com/password_and_security/two_factor', error: 'Blocked Meta Quest redirect' };
    }

    if (screen === 'LOADING_MODAL') {
      return { ok: false, error: 'Waiting for 2FA modal to finish loading...' };
    }

    if (screen === 'CONTACT_INFO') {
      const backBtn = findClickable({ ariaLabels: ['Back', 'Close'], exactTexts: ['<', '←'] });
      if (backBtn) await humanClick(backBtn);
      await sleep(600);
    }

    if (detectScreen() === 'META_ACCOUNT_HOME' || detectScreen() === 'LOGIN_AND_SECURITY') {
      const tfaBtn = findClickable({ containsTexts: ['Two-factor authentication'] });
      if (tfaBtn) {
        await humanClick(tfaBtn);
        await sleep(800);
        return { ok: false, error: 'Opening Two-factor authentication...' };
      }
      const loginSecBtn = findClickable({ containsTexts: ['Login and security', 'Password and security'] });
      if (loginSecBtn) {
        await humanClick(loginSecBtn);
        await sleep(700);
      }
      return { ok: false, error: 'Opening Two-factor authentication...' };
    }

    if (detectScreen() === 'TWO_FACTOR_INTRO') {
      const startBtn = findClickable({ exactTexts: ['Get started'], containsTexts: ['Get started'] });
      if (startBtn) {
        await humanClick(startBtn);
        await sleep(800);
      }
      return { ok: false, error: 'Clicked Get started...' };
    }

    if (detectScreen() === 'TWO_FACTOR_METHOD') {
      const authApp = findClickable({ containsTexts: ['Authentication app'] });
      if (authApp) await humanClick(authApp);
      await sleep(300);
      const contBtn = findClickable({ exactTexts: ['Continue'], containsTexts: ['Continue'] });
      if (contBtn) {
        await humanClick(contBtn);
        await sleep(900);
      }
      return { ok: false, error: 'Selected Authentication app...' };
    }

    if (detectScreen() === 'TWO_FACTOR_QR_KEY') {
      const secret = extractBase32SecretFromDom();
      if (!secret) {
        return { ok: false, error: 'Waiting for 2FA Base32 secret key to render...' };
      }

      const copyKeyBtn = findClickable({
        exactTexts: ['Copy key'],
        containsTexts: ['Copy key']
      });
      if (copyKeyBtn) {
        await humanClick(copyKeyBtn);
        await sleep(150);
      }

      const enterCodeBtn = findClickable({
        exactTexts: ['Enter code'],
        containsTexts: ['Enter code']
      });
      if (enterCodeBtn) {
        await humanClick(enterCodeBtn);
        await sleep(350);
      }
      return { ok: true, secret };
    }

    return { ok: false, error: `Navigating 2FA setup (current: ${detectScreen()})` };
  }

  async function handleStep2faComplete({ deviceName, totpCode }) {
    const screen = detectScreen();

    if (screen === 'META_QUEST_REDIRECT') {
      return { ok: false, redirectTo: 'https://accountscenter.meta.com/password_and_security/two_factor', error: 'Blocked Meta Quest redirect' };
    }

    if (screen === 'LOADING_MODAL') {
      return { ok: false, error: 'Waiting for 2FA modal to finish loading...' };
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
      if (!filled) return { ok: false, error: 'TOTP code input not found' };

      const nextBtn = await waitForClickable({
        exactTexts: ['Next', 'Continue'],
        containsTexts: ['Next'],
        excludeTexts: ['Learn more']
      }, 2200, 180);
      if (!nextBtn) return { ok: false, error: 'Next button after TOTP not ready' };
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
        return { ok: true };
      }
      return { ok: false, error: 'Waiting for Done button on Two-factor is set up screen...' };
    }

    if (detectScreen() === 'LOGIN_AND_SECURITY') {
      return { ok: true };
    }

    return { ok: false, error: `Completing 2FA (current: ${detectScreen()})` };
  }

  async function handleStepDeleteEmail({ email, password }) {
    const pageNorm = norm(getPageText());
    if (pageNorm.includes('email deleted') || pageNorm.includes('email address deleted')) {
      window.__META_DELETE_CLICKED_AT = 0;
      return { ok: true };
    }

    const screen = detectScreen();

    if (screen === 'META_QUEST_REDIRECT') {
      return { ok: false, redirectTo: 'https://accountscenter.meta.com/password_and_security', error: 'Blocked Meta Quest redirect' };
    }

    if (screen === 'LOADING_MODAL') {
      return { ok: false, error: 'Waiting for modal content to finish loading...' };
    }

    if (screen === 'META_ACCOUNT_HOME' || screen === 'LOGIN_AND_SECURITY') {
      // If Delete confirmation was just clicked and Meta redirected cleanly to Home without the email, finish!
      if (
        window.__META_DELETE_CLICKED_AT &&
        Date.now() - window.__META_DELETE_CLICKED_AT < 30000 &&
        !pageNorm.includes(norm(email)) &&
        (pageNorm.includes('meta security checkup') || pageNorm.includes('more from meta'))
      ) {
        window.__META_DELETE_CLICKED_AT = 0;
        return { ok: true };
      }

      const contactBtn = findClickable({ exactTexts: ['Contact info'], containsTexts: ['Contact info'] });
      if (contactBtn) {
        await humanClick(contactBtn);
        await sleep(700);
        return { ok: false, error: 'Opening Contact info to delete email...' };
      }
      const personalBtn = findClickable({ exactTexts: ['Personal details'], containsTexts: ['Personal details'] });
      if (personalBtn) {
        await humanClick(personalBtn);
        await sleep(700);
        return { ok: false, error: 'Opening Personal details to delete email...' };
      }
      const loginSecBtn = findClickable({ containsTexts: ['Login and security', 'Password and security'] });
      if (loginSecBtn) {
        await humanClick(loginSecBtn);
        await sleep(700);
      }
      return { ok: false, error: 'Opening Contact info to delete email...' };
    }

    if (screen === 'CONTACT_INFO') {
      const pageText = norm(getPageText());
      if (!pageText.includes(norm(email))) {
        window.__META_DELETE_CLICKED_AT = 0;
        return { ok: true }; // Already deleted!
      }
      const emailRow = findClickable({ containsTexts: [email] });
      if (emailRow) {
        await humanClick(emailRow);
        await sleep(700);
      }
      return { ok: false, error: 'Opening email row...' };
    }

    if (screen === 'EMAIL_DETAIL') {
      const delEmailBtn = findClickable({
        exactTexts: ['Delete email', 'Delete email address'],
        containsTexts: ['Delete email', 'Delete email address'],
        excludeTexts: ['Manage visibility']
      });
      if (delEmailBtn) {
        await humanClick(delEmailBtn);
        await sleep(700);
      }
      return { ok: false, error: 'Clicked Delete email...' };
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
            return { ok: true };
          }
          const cur = detectScreen();
          if (cur === 'REENTER_PASSWORD') {
            break;
          }
          if (cur === 'CONTACT_INFO' && !nowText.includes(norm(email))) {
            window.__META_DELETE_CLICKED_AT = 0;
            return { ok: true };
          }
        }
      }
      return { ok: false, error: 'Clicked Delete confirmation, waiting for completion or password check...' };
    }

    if (screen === 'REENTER_PASSWORD') {
      const pwInput = findInput({
        placeholders: ['Password', 'Enter password', 'Re-enter password'],
        labels: ['Password', 'Enter password'],
        types: ['password', 'text'],
        allowSingleFallback: true
      });
      if (!pwInput) return { ok: false, error: 'Re-enter password input not found' };

      await setReactInputValue(pwInput, password);
      const contBtn = await waitForClickable({
        exactTexts: ['Continue', 'Next'],
        containsTexts: ['Continue'],
        excludeTexts: ['Learn more']
      }, 2400, 180);
      if (!contBtn) return { ok: false, error: 'Continue button on password re-entry not ready' };

      await humanClick(contBtn);
      await sleep(900);
      return { ok: false, error: 'Submitted password re-entry, waiting for final Delete / Email deleted...' };
    }

    return { ok: false, error: `Deleting email (current: ${screen})` };
  }

  // ==========================================================================
  // Runtime Message Listener
  // ==========================================================================

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.action) return false;

    const run = async () => {
      switch (message.action) {
        case 'PING':
          return { ok: true, screen: detectScreen(), url: window.location.href };
        case 'DETECT_SCREEN':
          return { ok: true, screen: detectScreen(), textLength: getPageText().length };
        case 'STEP_SUBMIT_EMAIL':
          return await handleStepSubmitEmail(message.payload || {});
        case 'STEP_TRY_ANOTHER_WAY':
          return await handleStepTryAnotherWay(message.payload || {});
        case 'STEP_SUBMIT_OTP':
          return await handleStepSubmitOtp(message.payload || {});
        case 'STEP_SET_PASSWORD':
          return await handleStepSetPassword(message.payload || {});
        case 'STEP_WAIT_WAITLIST':
          return await handleStepWaitWaitlist();
        case 'STEP_2FA_PRIME_SMS_PHONE':
          return await handleStep2faPrimeSmsPhone(message.payload || {});
        case 'STEP_OPEN_LOGIN_AND_SECURITY':
          return await handleStepOpenLoginAndSecurity();
        case 'STEP_ADD_PHONE_NUMBER':
          return await handleStepAddPhoneNumber(message.payload || {});
        case 'STEP_2FA_GET_SECRET':
          return await handleStep2faGetSecret();
        case 'STEP_2FA_COMPLETE':
          return await handleStep2faComplete(message.payload || {});
        case 'STEP_DELETE_EMAIL':
          return await handleStepDeleteEmail(message.payload || {});
        default:
          return { ok: false, error: `Unknown action: ${message.action}` };
      }
    };

    run().then(sendResponse, (err) => {
      sendResponse({ ok: false, error: err?.message || String(err) });
    });
    return true;
  });
})();
