import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { ServiceWorkerRegister } from "@/components/ServiceWorkerRegister";
import { OfflineBanner } from "@/components/OfflineBanner";
import { ViewModeBootstrap } from "@/components/ViewModeBootstrap";
import { GuidedTour } from "@/components/GuidedTour";
import { MobileOAuthBridge } from "@/components/MobileOAuthBridge";
import { UpdateChecker } from "@/components/UpdateChecker";
import { FontScaleBootstrap } from "@/components/FontScaleBootstrap";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const APP_URL = process.env.APP_URL?.replace(/\/$/, "") || "https://plutao-os.vercel.app";

export const metadata: Metadata = {
  metadataBase: new URL(APP_URL),
  title: {
    default: "Plutão",
    template: "%s · Plutão",
  },
  description: "Sistema Abraçado com o Esforço, Dedicação e Evolução.",
  applicationName: "Plutão",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Plutão",
  },
  formatDetection: {
    telephone: false,
  },
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/icon_192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon_512.png", sizes: "512x512", type: "image/png" },
      { url: "/icon.png", sizes: "512x512", type: "image/png" },
      { url: "/brand/mark.svg", type: "image/svg+xml" },
    ],
    apple: [{ url: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
    shortcut: ["/favicon.ico"],
  },
  openGraph: {
    title: "Plutão",
    description: "Sistema Abraçado com o Esforço, Dedicação e Evolução.",
    url: APP_URL,
    siteName: "Plutão",
    images: [{ url: "/icon_512.png", width: 512, height: 512, alt: "Plutão" }],
    type: "website",
  },
  other: { google: "notranslate" },
};

export const viewport: Viewport = {
  themeColor: "#080B09",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  maximumScale: 5,
  userScalable: true,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR" className="dark notranslate" translate="no" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html:
              "try{var s=localStorage.getItem('plutao.sidebar.collapsed');document.documentElement.dataset.sidebar=s==='1'?'collapsed':'expanded'}catch(e){document.documentElement.dataset.sidebar='expanded'}",
          }}
        />
      </head>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-[var(--bg)] text-[var(--text-primary)] notranslate`}
      >
        <ViewModeBootstrap />
        <ServiceWorkerRegister />
        <OfflineBanner />
        <GuidedTour />
        <MobileOAuthBridge />
        <UpdateChecker />
        <FontScaleBootstrap />
        {children}
      </body>
    </html>
  );
}
