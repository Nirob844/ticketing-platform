import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Live Event Ticketing Platform",
  description: "Book seats live with real-time availability and instant checkout.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
