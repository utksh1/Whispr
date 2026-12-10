"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { isCurrent, NAV_ITEMS } from "./navigation";

const MENU_LINKS = [
  { label: "Settings", icon: "settings", path: "/app/settings" },
  { label: "Security & devices", icon: "security", path: "/app/security" },
  { label: "Help", icon: "help_outline", path: "/app/help" },
];

function AccountMenu({ onLogout }) {
  const [isOpen, setIsOpen] = useState(false);
  const container = useRef(null);
  const trigger = useRef(null);

  useEffect(() => {
    if (!isOpen) return;
    function handlePointer(event) {
      if (!container.current?.contains(event.target)) setIsOpen(false);
    }
    function handleKey(event) {
      if (event.key !== "Escape") return;
      setIsOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener("mousedown", handlePointer);
    document.addEventListener("keydown", handleKey);
    container.current?.querySelector("[data-menu-item]")?.focus();
    return () => {
      document.removeEventListener("mousedown", handlePointer);
      document.removeEventListener("keydown", handleKey);
    };
  }, [isOpen]);

  // A disclosure (not an ARIA menu): it closes when focus leaves it, e.g. tabbing past the last item.
  function handleBlur(event) {
    if (!container.current?.contains(event.relatedTarget)) setIsOpen(false);
  }

  return <div className="account-menu" ref={container} onBlur={handleBlur}>
    <button type="button" ref={trigger} className="topbar-icon" aria-label="Open menu" aria-expanded={isOpen}
      aria-controls="account-menu-panel" onClick={() => setIsOpen(open => !open)}>
      <Icon name="more_vert" />
    </button>
    {isOpen && <div className="account-menu-panel" id="account-menu-panel">
      {MENU_LINKS.map(item => <Link key={item.path} href={item.path} data-menu-item onClick={() => setIsOpen(false)}>
        <Icon name={item.icon} />{item.label}
      </Link>)}
      <hr />
      <button type="button" data-menu-item className="is-danger" onClick={() => { setIsOpen(false); onLogout(); }}>
        <Icon name="logout" />Sign out
      </button>
    </div>}
  </div>;
}

export function TopAppBar({ onLogout }) {
  const pathname = usePathname();
  return <header className="topbar">
    <Link href="/app" className="topbar-brand" aria-label="Whispr home">
      <span className="brand-mark" aria-hidden="true">w</span>
      <span>whispr<span className="brand-dot">.</span></span>
    </Link>
    <nav aria-label="Main navigation" className="topbar-nav">
      {NAV_ITEMS.slice(0, 3).map(item => <Link key={item.path} href={item.path}
        aria-current={isCurrent(pathname, item.path) ? "page" : undefined}>{item.label}</Link>)}
    </nav>
    <div className="topbar-actions">
      <Link href="/app/security" className="topbar-pill" aria-current={isCurrent(pathname, "/app/security") ? "page" : undefined}>
        <span aria-hidden="true" />Security
      </Link>
      <Link href="/app/settings" className="topbar-icon" aria-label="Settings"
        aria-current={isCurrent(pathname, "/app/settings") ? "page" : undefined}>
        <Icon name="settings" />
      </Link>
      <AccountMenu onLogout={onLogout} />
    </div>
  </header>;
}
