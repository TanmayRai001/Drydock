import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
});

const description =
  "Paste a public GitHub repo and get a ranked security check for AI-written JavaScript and TypeScript: deterministic rules, traced attack paths, plain-English fixes, and keys that are still in your git history.";

export const metadata: Metadata = {
  // Replace with the canonical domain once it is decided.
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  title: {
    default: "Shipcheck: a security check for AI-written code",
    template: "%s · Shipcheck",
  },
  description,
  applicationName: "Shipcheck",
  openGraph: {
    type: "website",
    siteName: "Shipcheck",
    title: "Shipcheck: a security check for AI-written code",
    description,
    url: "/",
  },
  twitter: {
    card: "summary_large_image",
    title: "Shipcheck: a security check for AI-written code",
    description,
  },
};

export const viewport: Viewport = {
  themeColor: "#0a0b0a",
  colorScheme: "dark",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" data-scroll-behavior="smooth" className={`${geistSans.variable} ${geistMono.variable}`}>
      <body>
        {/* First stop in the tab order. Every page renders <main id="main">. */}
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
