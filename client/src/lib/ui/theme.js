"use client";

import { useEffect, useSyncExternalStore } from "react";

/** Appearance preference, kept in this browser only. "system" follows the operating system. */
export const THEME_KEY = "whispr-theme";
export const THEMES = ["system", "light", "dark"];
const DARK_QUERY = "(prefers-color-scheme: dark)";
const CHANGE_EVENT = "whispr-theme-change";

/**
 * Runs inline in <head> before first paint, so a dark page never flashes light. Kept dependency-free and in
 * step with resolveTheme() below.
 */
export const THEME_SCRIPT = `(function(){var d=document.documentElement;try{var p=localStorage.getItem("${THEME_KEY}");` +
  `d.dataset.theme=p==="dark"||(p!=="light"&&matchMedia("${DARK_QUERY}").matches)?"dark":"light"}catch(e){d.dataset.theme="light"}})()`;

export function readTheme() {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    return THEMES.includes(stored) ? stored : "system";
  } catch {
    return "system";
  }
}

export function resolveTheme(preference) {
  if (preference !== "system") return preference;
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

function applyTheme(preference) {
  document.documentElement.dataset.theme = resolveTheme(preference);
}

export function setTheme(preference) {
  if (!THEMES.includes(preference)) return;
  try {
    if (preference === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, preference);
  } catch {
    // Storage can be unavailable (private mode); the choice still applies to this page.
  }
  applyTheme(preference);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange) {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** The stored preference ("system" | "light" | "dark"); "system" while rendering on the server. */
export function useTheme() {
  return useSyncExternalStore(subscribe, readTheme, () => "system");
}

/** Keeps the page in step with the system theme, and with a choice made in another tab. Renders nothing. */
export function ThemeSync() {
  useEffect(() => {
    const media = window.matchMedia(DARK_QUERY);
    const sync = () => applyTheme(readTheme());
    media.addEventListener("change", sync);
    const unsubscribe = subscribe(sync);
    return () => {
      media.removeEventListener("change", sync);
      unsubscribe();
    };
  }, []);
  return null;
}
