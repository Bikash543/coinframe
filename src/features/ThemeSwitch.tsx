"use client";

import { Sun, Moon } from "lucide-react";
import { useSyncExternalStore } from "react";

const key = "coinframe.theme";
const isDark = () => document.documentElement.dataset.theme === "dark";
const serverDefault = () => false;

function watchTheme(listener: () => void) {
  function sync(event: StorageEvent) {
    if (event.key === key || event.key === null)
      document.documentElement.dataset.theme = event.newValue === "dark" ? "dark" : "light";
  }
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  window.addEventListener("storage", sync);
  return () => {
    observer.disconnect();
    window.removeEventListener("storage", sync);
  };
}

export default function ThemeSwitch() {
  const dark = useSyncExternalStore(watchTheme, isDark, serverDefault);
  function toggle() {
    const value = isDark() ? "light" : "dark";
    document.documentElement.dataset.theme = value;
    try {
      localStorage.setItem(key, value);
    } catch {
      /* Private browsing may disable storage. */
    }
  }
  return (
    <button
      className="icon-button theme-switch"
      aria-label="Dark theme"
      aria-pressed={dark}
      title={dark ? "Switch to light theme" : "Switch to dark theme"}
      onClick={toggle}
    >
      <Moon size={18} className="theme-moon" aria-hidden />
      <Sun size={18} className="theme-sun" aria-hidden />
    </button>
  );
}
