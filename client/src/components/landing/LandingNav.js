"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { readTheme, resolveTheme, setTheme } from "@/lib/ui/theme";

const LINKS = [
  { href: "#how", label: "How it works" },
  { href: "#features", label: "Features" },
  { href: "#status", label: "Status" },
];

/** Flips between light and dark. The icon is chosen in CSS from data-theme, so it is right before hydration. */
function ThemeToggle() {
  return <button type="button" className="icon-btn theme-toggle" aria-label="Switch light or dark theme"
    onClick={() => setTheme(resolveTheme(readTheme()) === "dark" ? "light" : "dark")}>
    <span className="theme-icon-dark"><Icon name="moon" /></span>
    <span className="theme-icon-light"><Icon name="sun" /></span>
  </button>;
}

/** Floating site header. Gains a surface once the page scrolls past the top sentinel. */
export function LandingNav() {
  const sentinel = useRef(null);
  const [isScrolled, setIsScrolled] = useState(false);

  useEffect(() => {
    const target = sentinel.current;
    if (!target) return undefined;
    const observer = new IntersectionObserver(([entry]) => setIsScrolled(!entry.isIntersecting));
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  return <>
    <div ref={sentinel} className="landing-sentinel" aria-hidden="true" />
    <header className={`landing-nav${isScrolled ? " is-scrolled" : ""}`}>
      <div className="landing-nav-inner">
        <Link href="/" className="brand">
          <span className="brand-mark" aria-hidden="true">w</span>whispr<span className="brand-dot">.</span>
        </Link>
        <nav aria-label="Site" className="landing-links">
          {LINKS.map(link => <a key={link.href} href={link.href}>{link.label}</a>)}
        </nav>
        <div className="landing-nav-end">
          <a className="icon-btn" href="https://github.com/utksh1/Whispr" rel="noreferrer" target="_blank" aria-label="Source code on GitHub">
            <Icon name="github" /></a>
          <ThemeToggle />
          <Link className="btn btn-primary btn-sm" href="/app">Open Whispr</Link>
        </div>
      </div>
    </header>
  </>;
}
