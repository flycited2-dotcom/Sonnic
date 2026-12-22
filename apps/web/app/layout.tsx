import type { Metadata } from "next";
import Script from "next/script";
import "./globals.css";

export const metadata: Metadata = {
  title: "Sonnic — пространство для ваших снов",
  description: "Запишите сон, исследуйте его образы и найдите собственные ассоциации. Sonnic — пространство для спокойного размышления.",
  robots: { index: false, follow: false },
};

// Yandex Metrika counter of sonrazbor.ru. Webvisor stays off: visitors type their
// dreams here, and session recording must never capture that text. The gateway
// CSP (apps/bridge/gateway.py) allows mc.yandex.ru for exactly this script.
const METRIKA_ID = 114113725;
const METRIKA_SNIPPET = `if (location.hostname==="sonrazbor.ru" && location.pathname==="/bridge" && (!location.search || /^\\?utm_source=(vk|ok|dzen|rutube|telegram|youtube|max|pinterest|tiktok|instagram|facebook|direct|home|library)$/.test(location.search)) && !location.hash && !document.referrer.includes("job=")) {
(function(m,e,t,r,i,k,a){m[i]=m[i]||function(){(m[i].a=m[i].a||[]).push(arguments)};
m[i].l=1*new Date();
for (var j = 0; j < document.scripts.length; j++) {if (document.scripts[j].src === r) { return; }}
k=e.createElement(t),a=e.getElementsByTagName(t)[0],k.async=1,k.src=r,a.parentNode.insertBefore(k,a)})
(window, document, "script", "https://mc.yandex.ru/metrika/tag.js", "ym");
ym(${METRIKA_ID}, "init", {clickmap:false, trackLinks:false, accurateTrackBounce:true, webvisor:false, sendTitle:false});}`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ru">
      <body>
        {children}
        <Script id="yandex-metrika" strategy="afterInteractive">{METRIKA_SNIPPET}</Script>
      </body>
    </html>
  );
}
