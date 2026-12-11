"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, m } from "motion/react";
import { POPOVER, SPRING } from "@/lib/ui/motion";
import { setTheme, useTheme } from "@/lib/ui/theme";
import { useOpenCommandPalette } from "./CommandPalette";
import { Icon } from "./Icon";
import { isCurrent, PRIMARY_NAV, SECONDARY_NAV, TAB_NAV } from "./navigation";

const THEME_OPTIONS = [
  { value: "system", label: "System", icon: "monitor" },
  { value: "light", label: "Light", icon: "sun" },
  { value: "dark", label: "Dark", icon: "moon" },
];

/** Appearance choice as a radio group; arrow keys move between options natively. */
export function ThemeControl({ name }) {
  const theme = useTheme();
  return <div className="segmented" role="radiogroup" aria-label="Appearance">
    {THEME_OPTIONS.map(option => <label key={option.value}>
      <input type="radio" name={name} value={option.value} checked={theme === option.value}
        onChange={() => setTheme(option.value)} />
      <span><Icon name={option.icon} />{option.label}</span>
    </label>)}
  </div>;
}

/**
 * Account disclosure (not an ARIA menu): who is signed in, appearance, account pages and sign-out.
 * Closes on Escape, outside click, or when focus leaves it.
 */
function AccountMenu({ account, onLogout, align = "end" }) {
  const [isOpen, setIsOpen] = useState(false);
  const container = useRef(null);
  const trigger = useRef(null);
  const panelId = useId();
  const profile = account?.profile;

  useEffect(() => {
    if (!isOpen) return undefined;
    function handlePointer(event) {
      if (!container.current?.contains(event.target)) setIsOpen(false);
    }
    function handleKey(event) {
      if (event.key !== "Escape") return;
      setIsOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener("pointerdown", handlePointer);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("pointerdown", handlePointer);
      document.removeEventListener("keydown", handleKey);
    };
  }, [isOpen]);

  function handleBlur(event) {
    if (!container.current?.contains(event.relatedTarget)) setIsOpen(false);
  }
  // Focus stays inside when non-focusable panel content (name, labels) is clicked, so the menu stays open.

  const initial = [...(profile?.displayName ?? "").trim()][0]?.toUpperCase();
  return <div className={`account-menu is-${align}`} ref={container} onBlur={handleBlur}>
    <button type="button" ref={trigger} className="account-trigger" aria-label="Open menu" aria-expanded={isOpen}
      aria-controls={panelId} onClick={() => setIsOpen(open => !open)}>
      {initial ? <span className="account-initial" aria-hidden="true">{initial}</span> : <Icon name="more" />}
    </button>
    <AnimatePresence>
      {isOpen && <m.div id={panelId} className="menu account-menu-panel" tabIndex={-1} {...POPOVER}>
        {profile && <div className="account-menu-who">
          <strong>{profile.displayName}</strong><span>@{profile.handle}</span>
        </div>}
        <p className="menu-label">Appearance</p>
        <div className="account-menu-theme"><ThemeControl name={`${panelId}-theme`} /></div>
        <hr className="menu-sep" />
        <Link className="menu-item" href="/app/security" onClick={() => setIsOpen(false)}><Icon name="shield" />Security &amp; devices</Link>
        <Link className="menu-item" href="/app/settings" onClick={() => setIsOpen(false)}><Icon name="settings" />Settings</Link>
        <Link className="menu-item" href="/app/help" onClick={() => setIsOpen(false)}><Icon name="help" />Help</Link>
        <hr className="menu-sep" />
        <button type="button" className="menu-item is-danger" onClick={() => { setIsOpen(false); onLogout(); }}>
          <Icon name="logout" />Sign out
        </button>
      </m.div>}
    </AnimatePresence>
  </div>;
}

function RailLink({ item, pathname, showLabel }) {
  const active = isCurrent(pathname, item.path);
  return <Link href={item.path} className="rail-item" aria-current={active ? "page" : undefined}
    data-tip={showLabel ? undefined : item.label} data-tip-side="right">
    {active && <m.span layoutId="rail-active" className="rail-active" transition={SPRING.snappy} aria-hidden="true" />}
    <Icon name={item.icon} />
    <span className={showLabel ? "rail-label" : "sr-only"}>{item.label}</span>
  </Link>;
}

/** Desktop and tablet: a narrow rail, so Messages keeps its width for conversations. */
export function SideRail({ account, onLogout }) {
  const pathname = usePathname();
  const openPalette = useOpenCommandPalette();
  return <nav className="rail" aria-label="Primary">
    <Link href="/app" className="rail-brand" aria-label="Whispr home"><span className="brand-mark" aria-hidden="true">w</span></Link>
    <ul className="rail-list">
      {PRIMARY_NAV.map(item => <li key={item.path}><RailLink item={item} pathname={pathname} showLabel /></li>)}
    </ul>
    <div className="rail-end">
      <button type="button" className="rail-item" onClick={openPalette} aria-label="Search" aria-keyshortcuts="Control+K Meta+K"
        data-tip="Search  ⌘K" data-tip-side="right"><Icon name="search" /></button>
      <ul className="rail-list">
        {SECONDARY_NAV.map(item => <li key={item.path}><RailLink item={item} pathname={pathname} /></li>)}
      </ul>
      <AccountMenu account={account} onLogout={onLogout} align="rail" />
    </div>
  </nav>;
}

/** Phones: a slim header; the conversation view hides it to give the thread the whole screen. */
export function MobileHeader({ account, onLogout }) {
  const openPalette = useOpenCommandPalette();
  return <header className="mobile-header">
    <Link href="/app" className="brand" aria-label="Whispr home">
      <span className="brand-mark" aria-hidden="true">w</span><span aria-hidden="true">whispr<span className="brand-dot">.</span></span>
    </Link>
    <div className="mobile-header-actions">
      <button type="button" className="icon-btn" onClick={openPalette} aria-label="Search"><Icon name="search" /></button>
      <AccountMenu account={account} onLogout={onLogout} />
    </div>
  </header>;
}

export function TabBar() {
  const pathname = usePathname();
  return <nav aria-label="Tabs" className="tab-bar">
    {TAB_NAV.map(item => {
      const active = isCurrent(pathname, item.path);
      return <Link key={item.path} href={item.path} aria-current={active ? "page" : undefined}>
        {active && <m.span layoutId="tab-active" className="tab-active" transition={SPRING.snappy} aria-hidden="true" />}
        <Icon name={item.icon} />
        <span>{item.label}</span>
      </Link>;
    })}
  </nav>;
}
