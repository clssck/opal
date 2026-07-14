// Apply the saved theme before first paint (avoids a flash).
// Loaded as an external 'self' script so the production CSP needs no inline
// allowance for scripts.
; (function() {
  try {
    var f = localStorage.getItem('opal-flavor') || 'neutral'
    document.documentElement.setAttribute('data-flavor', f)
  } catch (e) {
    document.documentElement.setAttribute('data-flavor', 'neutral')
  }
})()
