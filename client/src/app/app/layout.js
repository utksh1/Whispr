import { AppChrome } from "@/components/ui/AppChrome";

// Messages keeps the tab title in step with unread counts; other app pages read just "Whispr".
export const metadata = { title: { absolute: "Whispr" } };

/** Every /app page shares one account load and one frame, so navigation never remounts the navigation. */
export default function AppLayout({ children }) {
  return <AppChrome>{children}</AppChrome>;
}
