/**
 * ChatPDF — Background Service Worker
 *
 * Cleans up expired transient session payloads on browser startup and
 * extension install/update so no conversation data lingers in memory.
 */
"use strict";

const PAYLOAD_PREFIX = "chatpdf_export_";
const PAYLOAD_TTL_MS = 2 * 60 * 1000;

async function cleanupExpiredPayloads() {
  if (!chrome.storage || !chrome.storage.session) return;
  try {
    const all = await chrome.storage.session.get(null);
    const now = Date.now();
    const expiredKeys = Object.keys(all).filter((key) => {
      if (!key.startsWith(PAYLOAD_PREFIX)) return false;
      const entry = all[key];
      return !entry || typeof entry.createdAt !== "number" || now - entry.createdAt > PAYLOAD_TTL_MS;
    });
    if (expiredKeys.length > 0) {
      await chrome.storage.session.remove(expiredKeys);
    }
  } catch {
    // Ignore storage cleanup errors on suspended worker wakeup
  }
}

chrome.runtime.onStartup.addListener(cleanupExpiredPayloads);
chrome.runtime.onInstalled.addListener(cleanupExpiredPayloads);
