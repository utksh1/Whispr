"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "@/components/ui/Icon";
import { isCurrent, NAV_ITEMS } from "./navigation";

export function BottomNavBar() {
  const pathname = usePathname();
  return <nav aria-label="Primary" className="bottom-nav">
    {NAV_ITEMS.map(item => <Link key={item.path} href={item.path}
      aria-current={isCurrent(pathname, item.path) ? "page" : undefined}>
      <Icon name={item.icon} />
      <span>{item.label}</span>
    </Link>)}
  </nav>;
}
