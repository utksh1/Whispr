/** Destinations shared by the side rail, the phone tab bar and the command palette. */
export const PRIMARY_NAV = [
  { label: "Messages", icon: "chat", path: "/app" },
  { label: "Contacts", icon: "person", path: "/app/contacts" },
  { label: "Activity", icon: "bell", path: "/app/notifications" },
];

export const SECONDARY_NAV = [
  { label: "Security", icon: "shield", path: "/app/security" },
  { label: "Settings", icon: "settings", path: "/app/settings" },
  { label: "Help", icon: "help", path: "/app/help" },
];

/** The phone tab bar has room for four; Security and Help live in the account menu there. */
export const TAB_NAV = [...PRIMARY_NAV, SECONDARY_NAV[1]];

export const isCurrent = (pathname, path) => pathname === path;
