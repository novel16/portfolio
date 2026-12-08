import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { AiAssistantWidget } from "./components/ai-assistant-widget";
import { profile } from "./portfolio-data";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const title = profile.name + " | Full-stack Web Developer";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.SITE_URL || "https://portfolio.meawkimeawchavez1996.workers.dev"),
  alternates: { canonical: "/" },
  title,
  description: profile.description,
  openGraph: { title, description: profile.description, type: "website", locale: "en_PH", url: "/" },
  twitter: { card: "summary_large_image", title, description: profile.description },
};

export const viewport: Viewport = {
  themeColor: "#101617",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  const assistantEnabled = process.env.AI_ASSISTANT_ENABLED?.trim().toLowerCase() !== "false";

  return (
    <html lang="en" className={geistSans.variable + " " + geistMono.variable}>
      <body className="antialiased">
        {children}
        <AiAssistantWidget initiallyEnabled={assistantEnabled} />
      </body>
    </html>
  );
}
