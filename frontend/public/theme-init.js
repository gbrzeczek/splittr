// Applies the saved theme override before first paint (DESIGN.md §2.5).
// Loaded as a blocking classic script so it runs before the stylesheet
// renders; kept external (not inline) so the CSP needs no 'unsafe-inline'.
;(function () {
  try {
    var t = localStorage.getItem('splittr.theme')
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t)
  } catch (e) {}
})()
