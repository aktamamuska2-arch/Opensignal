import type { Metadata, Viewport } from 'next';
import { Plus_Jakarta_Sans, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-sans',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-mono',
  display: 'swap',
});

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#090D12',
};

export const metadata: Metadata = {
  title: 'OpenSignal — Ruang Kerja OSINT Visual & Multi-Agen',
  description:
    'Platform riset OSINT visual dengan orkestrasi tiga agen AI Groq heterogen, konektor data terbuka tanpa daftar, grafik pengetahuan, dan audit bukti terverifikasi.',
  openGraph: {
    title: 'OpenSignal — Ruang Kerja OSINT Visual & Multi-Agen',
    description:
      'Platform riset OSINT visual dengan orkestrasi tiga agen AI Groq heterogen, konektor data terbuka tanpa daftar, grafik pengetahuan, dan audit bukti terverifikasi.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'OpenSignal — Ruang Kerja OSINT Visual & Multi-Agen',
    description:
      'Platform riset OSINT visual dengan orkestrasi tiga agen AI Groq heterogen, konektor data terbuka tanpa daftar, grafik pengetahuan, dan audit bukti terverifikasi.',
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="id"
      className={`dark ${plusJakarta.variable} ${jetbrainsMono.variable}`}
    >
      <body
        suppressHydrationWarning
        className="bg-[#090D12] text-slate-100 font-sans antialiased selection:bg-cyan-500/30 selection:text-cyan-100"
      >
        {children}
      </body>
    </html>
  );
}
