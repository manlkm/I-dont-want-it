/**
 * content.js — Core content script for "I Don't Want It"
 *
 * Runs on every page load (document_end). Responsibilities:
 *   1. DOM element selection via hover+click
 *   2. Hover outline feedback (red dashed border)
 *   3. Robust CSS selector generation (ID → class combo → nth-child path)
 *   4. Domain-scoped persistence via chrome.storage.local
 *   5. Floating "Done" button injection & cleanup
 *   6. Restoring hidden elements on page load (before user notices)
 *   7. Message handling from the extension popup
 *
 * Architecture: Everything lives in an IIFE (Immediately Invoked Function
 * Expression) to avoid polluting the global scope of the host page.
 */

(() => {
  'use strict';

  // ── Constants ────────────────────────────────────────────────────────────
  const HOSTNAME    = window.location.hostname;
  const STORAGE_KEY = 'di_hidden_selectors';   // top-level key in chrome.storage.local
  const HIDDEN_ATTR = 'data-di-hidden';         // attribute marking extension-hidden elements

  // ── Selection mode state ─────────────────────────────────────────────────
  let selectionMode        = false;
  let currentlyHighlighted = null;   // element currently showing the hover outline
  let doneBtn              = null;   // reference to the injected "Done" button
  let statusLabel          = null;   // reference to the injected status text

  // ── Event handler references (stored for clean removal) ──────────────────
  // By keeping actual Function references (not arrow wrappers), we can call
  // removeEventListener() with the identical function object later. This is
  // critical for preventing memory leaks and zombie listeners.
  let _onMouseOver = null;
  let _onClick     = null;
  let _onKeyDown   = null;
  let _onDocLeave  = null;
  let selectedElements = new Set();     // elements queued for removal (click toggles)

  // ═════════════════════════════════════════════════════════════════════════
  // CSS SELECTOR GENERATION
  // ═════════════════════════════════════════════════════════════════════════

  /**
   * Generates a robust, unique CSS selector for a given DOM element.
   *
   * The selector must reliably re-select the SAME element on subsequent
   * page loads, even in dynamic apps (React, Vue, etc.) where IDs and
   * class names may be auto-generated or reused.
   *
   * Strategy (tried in order, first to succeed wins):
   *   Strategy 1 — ID: If the element has an id AND it's unique in the
   *                document, use #the-id. Fastest and most stable.
   *   Strategy 2 — Tag + Classes: Build tag.classA.classB, verify uniqueness.
   *                Skips our own injected classes (di-hover-outline, etc.).
   *   Strategy 3 — nth-child Path: Walk up the DOM tree from the target to
   *                <body>, building a chain of :nth-child() selectors. If an
   *                ancestor has a unique ID, it serves as a stable anchor.
   *
   * Returns null for <body>, <html>, or elements inside shadow roots.
   *
   * @param {Element} el — the DOM element to target
   * @returns {string|null} — a unique CSS selector, or null if targeting is unsafe
   */
  function generateUniqueSelector(el) {
    // Never allow hiding <body> or <html> — that would break the page
    if (el === document.body || el === document.documentElement) {
      return null;
    }

    // ── Strategy 1: ID-based selector ───────────────────────────────────
    // An ID should be unique per the HTML spec. We verify anyway because
    // some sites (and SPA fragment roots) duplicate IDs.
    if (el.id) {
      const idSelector = `#${CSS.escape(el.id)}`;
      try {
        if (document.querySelectorAll(idSelector).length === 1) {
          return idSelector;
        }
      } catch (_) { /* invalid selector — fall through */ }
    }

    // ── Strategy 2: Tag + class combination ─────────────────────────────
    // Concatenate the element's tag name with all its classes. This is
    // usually unique for well-structured pages and is more readable than
    // nth-child paths.
    if (el.classList.length > 0) {
      const ownClasses = Array.from(el.classList)
        .filter(c => c !== 'di-hover-outline' && c !== 'di-hidden-marker')
        .map(c => CSS.escape(c));

      if (ownClasses.length > 0) {
        const classSelector = el.tagName.toLowerCase() + '.' + ownClasses.join('.');
        try {
          if (document.querySelectorAll(classSelector).length === 1) {
            return classSelector;
          }
        } catch (_) { /* invalid — fall through */ }
      }
    }

    // ── Strategy 3: nth-child path (universal fallback) ─────────────────
    // This works for ANY element, even those with no IDs or classes
    // (common in React's CSS-module approach where class names are hashed).
    return buildNthChildPath(el);
  }

  /**
   * Builds a CSS selector path using :nth-child() pseudo-classes.
   *
   * Walks UP the DOM tree from the target element to <body>. At each
   * ancestor level, computes the element's 1-indexed position among all
   * sibling elements (not just same-tag siblings) and appends
   * `:nth-child(N)` when there are multiple children.
   *
   * Uses the child combinator (`>`) for precision — the path matches
   * the exact DOM structure rather than any descendant at any depth.
   *
   * Anchoring: If an ancestor has a unique ID, the path stops there.
   * The ID becomes an anchor point, making the selector shorter and more
   * resilient to structural changes ABOVE that ancestor.
   *
   * Example output: "#app > div:nth-child(2) > p:nth-child(1)"
   *
   * @param {Element} el — the DOM element
   * @returns {string|null} — a CSS selector path, or null
   */
  function buildNthChildPath(el) {
    const path = [];
    let current = el;

    while (current && current !== document.body && current !== document.documentElement) {
      let segment = current.tagName.toLowerCase();

      // Anchor: if this ancestor has a unique ID, stop here
      if (current.id) {
        const anchored = `#${CSS.escape(current.id)}`;
        try {
          if (document.querySelectorAll(anchored).length === 1) {
            path.unshift(anchored);
            break; // ID is specific enough — no need to go higher
          }
        } catch (_) { /* proceed without anchor */ }
      }

      const parent = current.parentElement;
      if (!parent) break;

      const siblings = Array.from(parent.children);
      const index = siblings.indexOf(current) + 1; // CSS :nth-child() is 1-indexed

      if (siblings.length > 1) {
        segment += `:nth-child(${index})`;
      }

      path.unshift(segment);
      current = parent;
    }

    return path.length > 0 ? path.join(' > ') : null;
  }

  // ═════════════════════════════════════════════════════════════════════════
  // DOM HIDING / UNHIDING
  // ═════════════════════════════════════════════════════════════════════════

  /**
   * Hides a DOM element using inline CSS with !important.
   *
   * Inline `!important` styles override virtually all page stylesheets,
   * including those using !important themselves (inline always wins
   * over external/embedded styles in the cascade).
   *
   * Also sets a data attribute (`data-di-hidden`) so the "Return to
   * Default" reset flow can find and unhide all extension-hidden elements
   * without needing to re-query the stored selectors.
   *
   * @param {Element} el — the element to hide
   */
  function hideDomElement(el) {
    el.style.setProperty('display', 'none', 'important');
    el.setAttribute(HIDDEN_ATTR, 'true');
  }

  /**
   * Unhides ALL extension-hidden elements currently in the DOM.
   *
   * Used by the "Return to Default" flow. Queries for elements with the
   * `data-di-hidden` attribute and removes the inline display:none + the
   * marker attribute. This is simpler and more reliable than querying
   * by stored CSS selectors (which may be stale if the DOM changed).
   */
  function unhideAllElements() {
    const hidden = document.querySelectorAll(`[${HIDDEN_ATTR}]`);
    hidden.forEach(el => {
      el.style.removeProperty('display');
      el.removeAttribute(HIDDEN_ATTR);
    });
  }

  /**
   * Hides an element and persists its selector to chrome.storage.
   *
   * Called on each click during selection mode. Generates the selector,
   * hides the element immediately, then saves to storage for future
   * page loads.
   *
   * @param {Element} el — the element the user clicked on
   */
  async function hideAndPersistElement(el) {
    // Safety check: don't hide our own injected UI
    if (!el || el === doneBtn || el.closest('#di-done-btn') || el.closest('#di-status-label')) {
      return;
    }

    // Generate a unique CSS selector for re-identification on next load
    const selector = generateUniqueSelector(el);
    if (!selector) {
      console.debug('[I Dont Want It] Could not generate unique selector for:', el);
      return;
    }

    // Hide immediately (visual feedback is instant)
    hideDomElement(el);

    // Persist the selector keyed by hostname
    await saveSelector(selector);
  }

  // ═════════════════════════════════════════════════════════════════════════
  // CHROME STORAGE (domain-scoped persistence)
  // ═════════════════════════════════════════════════════════════════════════

  /**
   * Storage data structure in chrome.storage.local:
   *
   *   {
   *     "di_hidden_selectors": {
   *       "www.example.com":  ["#sidebar", "div.ad-banner:nth-child(3)"],
   *       "news.ycombinator.com": [".tophn"],
   *       "github.com":       []
   *     }
   *   }
   *
   * Each hostname maps to an ordered array of CSS selector strings.
   * Hostnames are extracted from window.location.hostname (includes
   * subdomain but excludes port, path, and protocol).
   *
   * This design ensures that hiding the sidebar on a news site does NOT
   * accidentally hide elements on a banking site — each domain is an
   * independent namespace.
   */

  /**
   * Saves a CSS selector to the current hostname's list in storage.
   *
   * Deduplication: if the same selector is already stored for this
   * hostname, it is NOT added again (avoids bloat from re-hiding).
   *
   * @param {string} selector — CSS selector string to persist
   */
  async function saveSelector(selector) {
    try {
      const result  = await chrome.storage.local.get(STORAGE_KEY);
      const allData = result[STORAGE_KEY] || {};
      const hostSelectors = allData[HOSTNAME] || [];

      // Deduplicate: don't store the same exact selector twice
      if (!hostSelectors.includes(selector)) {
        hostSelectors.push(selector);
        allData[HOSTNAME] = hostSelectors;
        await chrome.storage.local.set({ [STORAGE_KEY]: allData });
        console.debug(`[I Dont Want It] + ${HOSTNAME}: ${selector} (${hostSelectors.length} total)`);
      }
    } catch (err) {
      console.error('[I Dont Want It] Storage save failed:', err);
    }
  }

  /**
   * Restores hidden elements on page load.
   *
   * Called immediately at script startup (document_end). Queries storage
   * for this hostname's saved selectors and hides matching elements.
   *
   * Stale selectors (elements no longer in the DOM, e.g. after a site
   * redesign) are silently skipped — querySelectorAll returns an empty
   * NodeList, which is harmless.
   */
  async function restoreHiddenElements() {
    try {
      const result       = await chrome.storage.local.get(STORAGE_KEY);
      const allData      = result[STORAGE_KEY] || {};
      const hostSelectors = allData[HOSTNAME] || [];

      if (hostSelectors.length === 0) return;

      let hiddenCount = 0;
      for (const selector of hostSelectors) {
        try {
          const elements = document.querySelectorAll(selector);
          elements.forEach(el => {
            hideDomElement(el);
            hiddenCount++;
          });
        } catch (_) {
          // Selector syntax error (e.g., the page changed and a class
          // name that was CSS-escaped now looks broken). Skip gracefully.
        }
      }

      if (hiddenCount > 0) {
        console.debug(`[I Dont Want It] Restored ${hiddenCount}/${hostSelectors.length} elements on ${HOSTNAME}`);
      }
    } catch (err) {
      console.error('[I Dont Want It] Restore failed:', err);
    }
  }

  /**
   * Resets ALL hidden elements for the current hostname.
   *
   * Called when the user clicks "Return to Default" in the popup:
   *   1. Unhides all elements currently marked with data-di-hidden
   *   2. Deletes the stored selector array for this hostname from storage
   *
   * Note: Only affects the CURRENT page's domain. Elements hidden on
   * other sites are untouched.
   */
  async function resetAllForHostname() {
    // Step 1: Unhide everything visible on the page right now
    unhideAllElements();

    // Step 2: Clear persistent storage for this domain
    try {
      const result  = await chrome.storage.local.get(STORAGE_KEY);
      const allData = result[STORAGE_KEY] || {};
      delete allData[HOSTNAME];
      await chrome.storage.local.set({ [STORAGE_KEY]: allData });
      console.debug(`[I Dont Want It] Cleared all hidden elements for ${HOSTNAME}`);
    } catch (err) {
      console.error('[I Dont Want It] Storage clear failed:', err);
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  // SELECTION COMMIT (batch hide all queued elements)
  // ═════════════════════════════════════════════════════════════════════════

  /**
   * Commits all currently selected elements: hides them and persists
   * their CSS selectors to storage. Called when the user clicks the
   * "Done" button.
   */
  async function commitSelections() {
    if (selectedElements.size === 0) return;

    // Snapshot the Set into an array BEFORE any async work.
    // This prevents a race where exitSelectionMode() clears the Set
    // mid-iteration while we're awaiting storage I/O.
    const elements = Array.from(selectedElements);
    selectedElements.clear();

    console.debug(`[I Dont Want It] Committing ${elements.length} element(s) for removal`);

    for (const el of elements) {
      await hideAndPersistElement(el);
    }
  }

  /**
   * Updates the floating status label to show the current selection count.
   */
  function updateStatusLabel() {
    if (!statusLabel) return;
    const count = selectedElements.size;
    if (count === 0) {
      statusLabel.textContent = 'Click elements to select • ✓ to remove • Esc to cancel';
    } else if (count === 1) {
      statusLabel.textContent = '1 element selected • ✓ to remove • Esc to cancel';
    } else {
      statusLabel.textContent = `${count} elements selected • ✓ to remove • Esc to cancel`;
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  // SELECTION MODE (enter / exit)
  // ═════════════════════════════════════════════════════════════════════════

  /**
   * Activates selection mode.
   *
   * Side effects:
   *   - cursor → crosshair on <body>
   *   - Injects the floating "Done" button + status label
   *   - Registers mouseover handler (hover outline)
   *   - Registers click handler (capture phase — beats page handlers)
   *   - Registers Escape key handler
   *
   * Idempotent: calling when already active is a no-op.
   */
  function enterSelectionMode() {
    if (selectionMode) return;
    selectionMode = true;

    // Clear any leftover selections from a previous session
    selectedElements.clear();

    // Visual: crosshair cursor signals "you are in selection mode"
    document.body.style.cursor = 'crosshair';

    // Inject floating UI
    injectDoneButton();

    // ── Hover handler: red dashed outline on mouseover ─────────────────
    // Uses capture phase so we see the event before the page's handlers.
    _onMouseOver = function (e) {
      const target = e.target;

      // Never highlight our own UI elements
      if (target === doneBtn || target.closest('#di-done-btn') || target.closest('#di-status-label')) {
        return;
      }

      // If the element is already selected for removal, don't override
      // its visual state with the hover outline — the solid red selection
      // outline takes priority.
      if (selectedElements.has(target)) {
        if (currentlyHighlighted && currentlyHighlighted !== target) {
          currentlyHighlighted.classList.remove('di-hover-outline');
          currentlyHighlighted = null;
        }
        return;
      }

      // Remove outline from the previously highlighted element
      if (currentlyHighlighted && currentlyHighlighted !== target) {
        currentlyHighlighted.classList.remove('di-hover-outline');
      }

      // Apply outline to the new target
      target.classList.add('di-hover-outline');
      currentlyHighlighted = target;
    };

    // Remove outline when mouse leaves the viewport entirely
    _onDocLeave = function () {
      if (currentlyHighlighted) {
        currentlyHighlighted.classList.remove('di-hover-outline');
        currentlyHighlighted = null;
      }
    };

    // ── Click handler: hide the clicked element ────────────────────────
    // CRITICAL: registered with `capture: true` (capture phase). This
    // means our handler fires BEFORE the target element's own handlers
    // and BEFORE any handlers in the bubble phase. We then call:
    //
    //   preventDefault()         — blocks default browser behavior
    //                              (link navigation, form submission, etc.)
    //   stopPropagation()        — stops the event from reaching bubble-phase
    //                              listeners on ancestor elements
    //   stopImmediatePropagation() — stops any remaining capture-phase
    //                                listeners from running (belt + suspenders)
    //
    // Together these three calls ensure the page never "sees" the click.
    _onClick = function (e) {
      // Ignore clicks on our own injected UI
      if (e.target === doneBtn || e.target.closest('#di-done-btn') || e.target.closest('#di-status-label')) {
        return;
      }

      // Triple-interception: stop the page from reacting to this click
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      const target = e.target;

      // ── Toggle selection (not immediate hide) ─────────────────────────
      // Click once  → queue for removal (solid red outline)
      // Click again → un-queue (remove outline, return to normal)
      if (selectedElements.has(target)) {
        // Deselect
        selectedElements.delete(target);
        target.classList.remove('di-selected');
      } else {
        // Select: add to the removal queue
        selectedElements.add(target);
        target.classList.add('di-selected');

        // Remove any lingering hover outline — selected state takes priority
        if (currentlyHighlighted === target) {
          target.classList.remove('di-hover-outline');
          currentlyHighlighted = null;
        }
      }

      // Update the status label to reflect the current count
      updateStatusLabel();
    };

    // ── Keyboard: Escape discards selections and exits ──────────────────
    _onKeyDown = function (e) {
      if (e.key === 'Escape') {
        exitSelectionMode(false);  // discard — don't hide anything
      }
    };

    // Register all listeners
    // click uses { capture: true } — critical for intercepting before page handlers
    // mouseover uses { capture: true } — ensures we see it before the page
    document.addEventListener('mouseover',  _onMouseOver, { capture: true, passive: true });
    document.documentElement.addEventListener('mouseleave', _onDocLeave);
    document.addEventListener('click',      _onClick,     { capture: true });
    document.addEventListener('keydown',    _onKeyDown,   { capture: true });

    updateStatusLabel();
    console.debug('[I Dont Want It] Selection mode ON — click elements to queue for removal');
  }

  /**
   * Deactivates selection mode and cleans up ALL injected artifacts.
   *
   * @param {boolean} [commit=true] — if true, hides + persists all selected
   *        elements before exiting. If false (Escape), discards selections
   *        without hiding anything.
   *
   * Cleanup checklist:
   *   ✓ If commit: batch-hide all selected elements + persist
   *   ✓ Clear all selection CSS classes and the selection queue
   *   ✓ Restore normal cursor
   *   ✓ Remove hover outline from any highlighted element
   *   ✓ Remove all registered event listeners (mouseover, click, keydown)
   *   ✓ Remove the injected "Done" button + status label
   *
   * Idempotent: calling when already inactive is a no-op.
   */
  function exitSelectionMode(commit = true) {
    if (!selectionMode) return;
    selectionMode = false;

    // ── Commit or discard selections ────────────────────────────────────
    if (commit && selectedElements.size > 0) {
      commitSelections();  // clears selectedElements internally (snapshot)
    } else if (!commit) {
      // Discard: remove selection CSS from all queued elements
      for (const el of selectedElements) {
        el.classList.remove('di-selected');
      }
      selectedElements.clear();
    }

    // Restore normal cursor
    document.body.style.cursor = '';

    // Remove any lingering hover outline
    if (currentlyHighlighted) {
      currentlyHighlighted.classList.remove('di-hover-outline');
      currentlyHighlighted = null;
    }

    // Remove event listeners using the exact same function references
    if (_onMouseOver) {
      document.removeEventListener('mouseover', _onMouseOver, { capture: true });
      _onMouseOver = null;
    }
    if (_onDocLeave) {
      document.documentElement.removeEventListener('mouseleave', _onDocLeave);
      _onDocLeave = null;
    }
    if (_onClick) {
      document.removeEventListener('click', _onClick, { capture: true });
      _onClick = null;
    }
    if (_onKeyDown) {
      document.removeEventListener('keydown', _onKeyDown, { capture: true });
      _onKeyDown = null;
    }

    // Remove injected DOM nodes
    removeDoneButton();

    console.debug('[I Dont Want It] Selection mode OFF — normal browsing restored');
  }

  // ═════════════════════════════════════════════════════════════════════════
  // DONE / COMPLETION BUTTON (floating checkmark)
  // ═════════════════════════════════════════════════════════════════════════

  /**
   * Injects the floating "Done" button (green circle with checkmark)
   * at the top-right corner of the viewport, plus a small status label.
   *
   * Styling is in styles.css (injected via manifest content_scripts.css).
   * We use position: fixed with z-index: 2147483647 (max safe integer)
   * to ensure it sits above virtually all page content.
   */
  function injectDoneButton() {
    if (doneBtn) return;

    // ── The "Done" button ─────────────────────────────────────────────
    doneBtn = document.createElement('button');
    doneBtn.id = 'di-done-btn';
    doneBtn.textContent = '✓';
    doneBtn.title = 'Remove selected elements and exit selection mode';
    doneBtn.setAttribute('aria-label', 'Remove selected elements');
    doneBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      exitSelectionMode(true);  // commit — hide all selected elements
    });

    // ── Status label ──────────────────────────────────────────────────
    statusLabel = document.createElement('div');
    statusLabel.id = 'di-status-label';
    statusLabel.textContent = 'Click elements to select • ✓ to remove • Esc to cancel';

    document.body.appendChild(doneBtn);
    document.body.appendChild(statusLabel);
  }

  /**
   * Removes the injected "Done" button and status label from the DOM.
   * Safe to call even if they were already removed or never injected.
   */
  function removeDoneButton() {
    if (doneBtn) {
      doneBtn.remove();
      doneBtn = null;
    }
    if (statusLabel) {
      statusLabel.remove();
      statusLabel = null;
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  // MESSAGE HANDLER (communication from popup.js)
  // ═════════════════════════════════════════════════════════════════════════

  /**
   * Listens for messages from the extension popup.
   *
   * Supported actions:
   *   'startSelection' — enter selection mode (from "Hide Element" button)
   *   'resetAll'       — clear all hidden elements for this domain
   *                       (from "Return to Default" button)
   */
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    switch (message.action) {
      case 'startSelection':
        enterSelectionMode();
        sendResponse({ success: true });
        break;

      case 'resetAll':
        // Exit selection mode (if active) before resetting
        exitSelectionMode();
        resetAllForHostname();
        sendResponse({ success: true });
        break;

      default:
        // Unknown action — silently ignore messages from other extensions
        break;
    }
    // Return false: all responses are synchronous (no async sendResponse needed)
    return false;
  });

  // ═════════════════════════════════════════════════════════════════════════
  // INITIALIZATION — runs on every page load
  // ═════════════════════════════════════════════════════════════════════════

  restoreHiddenElements();

  console.debug(`[I Dont Want It] Loaded on ${HOSTNAME}`);

})();
