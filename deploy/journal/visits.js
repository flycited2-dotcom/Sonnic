// Public reading pages only. Keep the form and private links outside this script.
(() => {
  if (
    location.origin !== "https://sonrazbor.ru" ||
    !/^\/(?:metod|sny(?:\/[a-z-]+)?)?$/.test(location.pathname) ||
    location.search || location.hash || /[?#]/.test(document.referrer) ||
    typeof window.ym !== "undefined"
  ) return;

  const ym = window.ym = function () { (ym.a = ym.a || []).push(arguments); };
  ym.l = Date.now();
  const script = document.createElement("script");
  script.async = true;
  script.src = "https://mc.yandex.ru/metrika/tag.js";
  document.head.appendChild(script);
  ym(114113725, "init", {
    clickmap: false,
    trackLinks: false,
    accurateTrackBounce: true,
    webvisor: false,
    sendTitle: false,
  });
})();
