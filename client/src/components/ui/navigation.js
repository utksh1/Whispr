/** Primary destinations shared by the desktop top bar and the mobile bottom bar. */
export const NAV_ITEMS = [
  { label: "Messages", icon: "chat_bubble_outline", path: "/app" },
  { label: "Contacts", icon: "person_outline", path: "/app/contacts" },
  { label: "Activity", icon: "notifications", path: "/app/notifications" },
  { label: "Settings", icon: "settings", path: "/app/settings" },
];

export const isCurrent = (pathname, path) => pathname === path;
