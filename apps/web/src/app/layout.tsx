import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { ServiceWorkerRegister } from "@/components/ServiceWorkerRegister";
import { OfflineBanner } from "@/components/OfflineBanner";
import { ViewModeBootstrap } from "@/components/ViewModeBootstrap";
import { GuidedTour } from "@/components/GuidedTour";
import { MobileOAuthBridge } from "@/components/MobileOAuthBridge";
import { UpdateChecker } from "@/components/UpdateChecker";
import { FontScaleBootstrap } from "@/components/FontScaleBootstrap";
import { AppSplash } from "@/components/AppSplash";
import "./globals.css";

// Fonte local (pacote geist): build sem buscar Google Fonts na rede,
// que derrubava o CI de forma intermitente.
const geistSans = GeistSans;
const geistMono = GeistMono;

const APP_URL = process.env.APP_URL?.replace(/\/$/, "") || "https://plutao-os.vercel.app";

export const metadata: Metadata = {
  metadataBase: new URL(APP_URL),
  title: {
    default: "Plutão",
    template: "%s · Plutão",
  },
  description: "Sistema Abraçado com o Esforço, Dedicação e Evolução.",
  applicationName: "Plutão",
  manifest: "/manifest.webmanifest?v=orbita2",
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
      { url: "/brand/favicon.ico", sizes: "any" },
      { url: "/brand/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/brand/icon-512.png", sizes: "512x512", type: "image/png" },
      { url: "/brand/mark.svg", type: "image/svg+xml" },
    ],
    apple: [{ url: "/brand/apple-icon.png", sizes: "180x180", type: "image/png" }],
    shortcut: ["/brand/favicon.ico"],
  },
  openGraph: {
    title: "Plutão",
    description: "Sistema Abraçado com o Esforço, Dedicação e Evolução.",
    url: APP_URL,
    siteName: "Plutão",
    images: [{ url: "/brand/icon-512.png", width: 512, height: 512, alt: "Plutão" }],
    type: "website",
  },
  other: { google: "notranslate" },
};

export const viewport: Viewport = {
  themeColor: "#0A0E1F",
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
    <html lang="pt-BR" className="dark notranslate" translate="no">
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
        <AppSplash />
        {children}
      </body>
    </html>
  );
}
