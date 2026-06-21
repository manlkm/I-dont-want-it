/**
 * popup.js — Extension popup UI logic
 *
 * Handles the two-button interface:
 *   1. "Hide Element"  → activates Selection Mode on the current tab
 *   2. "Return to Default" → clears all hidden elements for this domain
 *
 * Uses chrome.tabs.sendMessage() to communicate with the content script.
 */

'use strict';

// ── DOM references ──────────────────────────────────────────────────────────
const hideBtn = document.getElementById('hideBtn');
const resetBtn = document.getElementById('resetBtn');

// ── "Hide Element" button ───────────────────────────────────────────────────
// Sends a 'startSelection' message to the active tab's content script
// and then closes the popup so the user can interact with the page.
hideBtn.addEventListener('click', async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    // Guard: we can't inject into chrome://, edge://, about: pages etc.
    if (!tab.url || !tab.url.startsWith('http')) {
      alert('This extension only works on web pages (http:// or https://).');
      window.close();
      return;
    }

    await chrome.tabs.sendMessage(tab.id, { action: 'startSelection' });
  } catch (err) {
    // Content script may not be injected yet — try injecting it
    console.warn('Send message failed, attempting script injection:', err);
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content.js']
      });
      await chrome.scripting.insertCSS({
        target: { tabId: tab.id },
        files: ['styles.css']
      });
      // Retry the message after injection
      await chrome.tabs.sendMessage(tab.id, { action: 'startSelection' });
    } catch (injectErr) {
      console.error('Could not start selection mode:', injectErr);
    }
  }
  window.close();
});

// ── "Return to Default" button ──────────────────────────────────────────────
// Sends a 'resetAll' message to the content script on the active tab.
// The content script will remove all hidden-element styles and
// clear the stored selectors for the current hostname.
resetBtn.addEventListener('click', async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    if (!tab.url || !tab.url.startsWith('http')) {
      alert('This extension only works on web pages (http:// or https://).');
      window.close();
      return;
    }

    await chrome.tabs.sendMessage(tab.id, { action: 'resetAll' });
  } catch (err) {
    console.error('Could not reset:', err);
  }
  window.close();
});
