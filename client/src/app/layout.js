import "./globals.css";

export const metadata = {
  title: "Whispr",
  description: "Whispr is an encrypted messaging project under active development.",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" className="h-full antialiased" suppressHydrationWarning>
      <body className="min-h-full flex flex-col" suppressHydrationWarning>{children}</body>
    </html>
  );
}
