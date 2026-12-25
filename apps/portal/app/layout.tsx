import type { Metadata, Viewport } from "next";
import { Space_Grotesk, Inter, JetBrains_Mono, Playfair_Display } from "next/font/google";
import "./globals.css";
import { ThemeProvider } from "@/components/theme-provider";

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-display",
  display: "swap",
  preload: true,
});

const inter = Inter({
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-sans",
  display: "swap",
  preload: true,
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-mono",
  display: "swap",
  preload: true,
});

const playfairDisplay = Playfair_Display({
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500", "600", "700"],
  style: ["normal", "italic"],
  variable: "--font-accent",
  display: "swap",
  preload: true,
});

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://aurumbit.com"),
  title: {
    default: "AurumBit — Programas para sua empresa que funcionam sem internet",
    template: "%s | AurumBit",
  },
  description:
    "Programas prontos para lojas e escritórios: funcionam até 7 dias sem internet, chave liberada após o pagamento, Pix, boleto ou cartão e ajuda em português. Preço claro, sem taxa escondida.",
  keywords: [
    "programa para empresa",
    "programa para loja",
    "programa para escritório",
    "funciona sem internet",
    "software offline",
    "sistema para empresa",
    "Pix boleto cartão",
    "AurumBit",
  ],
  authors: [{ name: "AurumBit" }],
  creator: "AurumBit",
  publisher: "AurumBit",
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
  alternates: {
    canonical: "/",
  },
  openGraph: {
    type: "website",
    locale: "pt_BR",
    url: "/",
    siteName: "AurumBit",
    title: "AurumBit — Programas para sua empresa que funcionam sem internet",
    description:
      "Funcionam até 7 dias sem internet, chave liberada após o pagamento, Pix, boleto ou cartão e ajuda em português.",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "AurumBit — Programas para sua empresa",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "AurumBit — Programas que funcionam sem internet",
    description: "Preço claro, Pix, boleto ou cartão e ajuda em português.",
    images: ["/og-image.png"],
  },
  icons: {
    icon: [
      { url: "/favicon.ico" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
    ],
    shortcut: "/favicon.ico",
    apple: "/apple-touch-icon.png",
  },
  manifest: "/site.webmanifest",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F7F4ED" },
    { media: "(prefers-color-scheme: dark)", color: "#090806" },
  ],
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  viewportFit: "cover",
  colorScheme: "dark light",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="pt-BR"
      suppressHydrationWarning
      className={`${spaceGrotesk.variable} ${inter.variable} ${jetbrainsMono.variable} ${playfairDisplay.variable}`}
    >
      <head>
        <link rel="preload" href="/fundo-banner.jpg" as="image" type="image/jpeg" />
        {/* Anti-FOUC de tema: roda antes da primeira pintura, mesma chave ("theme")
            do next-themes; espelha .dark para o CSS legado e o variant dark:. */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              '(function(){try{var s=localStorage.getItem("theme")||"system";var m=window.matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";var t=s==="system"?m:s;if(t!=="light"&&t!=="dark")t="dark";var d=document.documentElement;d.dataset.theme=t;d.classList.toggle("dark",t==="dark");d.style.colorScheme=t;}catch(e){}})();',
          }}
        />
      </head>
      <body className="font-sans antialiased">
        <a href="#main-content" className="skip-link">
          Pular para o conteúdo principal
        </a>
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
