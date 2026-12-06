import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "StopSlop Studio",
  description: "Script in, directed documentary out.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen antialiased font-sans">
        <header className="h-12 border-b border-ink-700 bg-ink-900/80 backdrop-blur flex items-center px-4 gap-6 sticky top-0 z-30">
          <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
            <span className="inline-block w-2.5 h-2.5 rounded-sm bg-signal" />
            StopSlop<span className="text-ink-300 font-normal">Studio</span>
          </Link>
          <nav className="flex gap-4 text-sm text-ink-300">
            <Link href="/" className="hover:text-ink-100">Projects</Link>
            <Link href="/styles" className="hover:text-ink-100">Styles</Link>
          </nav>
          <div className="ml-auto">
            <Link href="/projects/new" className="btn btn-primary">New video</Link>
          </div>
        </header>
        {children}
      </body>
    </html>
  );
}
