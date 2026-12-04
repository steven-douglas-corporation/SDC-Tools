// Which carrier a tracking number belongs to, worked out from the number itself.
//
// Carriers build a check digit into their numbers, so a number can be tested against each
// carrier's rule instead of guessed from its length. The rules are the published ones in
// https://github.com/jkeen/tracking_number_data (UPS, FedEx Express and Ground, USPS, DHL
// Express). Nothing is sent anywhere: this is arithmetic on the text.
//
// Loaded by the page before app.js (window.TrackingCarrier) and by the tests (require).
(function (root) {
  'use strict';

  // Weighted sum of the digits, check digit = what brings it up to a multiple of 10.
  // Letters (UPS) count as (character code - 3) mod 10, per the published rule.
  function mod10(serial, check, evens, odds) {
    let total = 0;
    for (let i = 0; i < serial.length; i++) {
      const c = serial[i];
      const x = c >= '0' && c <= '9' ? Number(c) : (c.charCodeAt(0) - 3) % 10;
      total += x * (i % 2 === 0 ? evens : odds);
    }
    return (10 - (total % 10)) % 10 === Number(check);
  }
  // FedEx: digits times repeating weights, mod 11 then mod 10.
  function weighted(serial, check, weights) {
    let total = 0;
    for (let i = 0; i < serial.length; i++) total += Number(serial[i]) * weights[i];
    return (total % 11) % 10 === Number(check);
  }
  // DHL Express: the number before the check digit, mod 7.
  function mod7(serial, check) {
    let rem = 0;
    for (let i = 0; i < serial.length; i++) rem = (rem * 10 + Number(serial[i])) % 7;
    return rem === Number(check);
  }
  const body = (n) => n.slice(0, -1);
  const last = (n) => n.slice(-1);

  const URLS = {
    ups:   (n) => 'https://wwwapps.ups.com/tracking/tracking.cgi?tracknum=' + encodeURIComponent(n),
    fedex: (n) => 'https://www.fedex.com/fedextrack/?trknbr=' + encodeURIComponent(n),
    usps:  (n) => 'https://tools.usps.com/go/TrackConfirmAction?qtc_tLabels1=' + encodeURIComponent(n),
    dhl:   (n) => 'https://www.dhl.com/us-en/home/tracking.html?tracking-id=' + encodeURIComponent(n),
  };
  const NAMES = { ups: 'UPS', fedex: 'FedEx', usps: 'USPS', dhl: 'DHL' };

  // Every carrier whose format AND check digit the number satisfies.
  function candidates(raw) {
    const n = String(raw || '').replace(/\s+/g, '').toUpperCase();
    const out = [];
    if (/^1Z[0-9A-Z]{15}[0-9]$/.test(n)) { if (mod10(n.slice(2, 17), last(n), 1, 2)) out.push('ups'); return out; }
    if (!/^[0-9]+$/.test(n)) return out;
    if (n.length === 12 && weighted(body(n), last(n), [3, 1, 7, 3, 1, 7, 3, 1, 7, 3, 1])) out.push('fedex');
    if (n.length === 15 && mod10(body(n), last(n), 1, 3)) out.push('fedex');
    // USPS 20-digit: older numbers leave off the leading "91", which the check still counts.
    if (n.length === 20 && (mod10(body(n), last(n), 3, 1) || (!/^9[1-5]/.test(n) && mod10('91' + body(n), last(n), 3, 1)))) out.push('usps');
    if (n.length === 22 && /^9[1-5]/.test(n) && mod10(body(n), last(n), 3, 1)) out.push('usps');
    if (n.length === 22 && /^96/.test(n) && mod10(n.slice(7, 21), last(n), 1, 3)) out.push('fedex');
    if ((n.length === 10 || n.length === 11) && mod7(body(n), last(n))) out.push('dhl');
    return out;
  }

  // A carrier someone typed beside the number ("DHL 1234567890", "Fed Ex: ...").
  function namedIn(text) {
    const t = String(text || '').toUpperCase();
    const hits = [];
    if (/\bUPS\b/.test(t)) hits.push('ups');
    if (/\bFED\s?EX\b/.test(t)) hits.push('fedex');
    if (/\bUSPS\b/.test(t)) hits.push('usps');
    if (/\bDHL\b/.test(t)) hits.push('dhl');
    return hits.length === 1 ? hits[0] : null;
  }

  /**
   * detect(number, context) -> { carrier, name, url, how } or null.
   *   how 'check'  the number passes exactly one carrier's check digit
   *   how 'named'  the surrounding text names one carrier (wins when the check is no help)
   * null when the number passes no carrier's check and no carrier is named: it is shown as
   * text with no link, because a link that opens the wrong carrier is worse than none.
   */
  function detect(number, context) {
    const n = String(number || '').replace(/\s+/g, '').toUpperCase();
    const c = candidates(n);
    const named = namedIn(context);
    let carrier = null, how = null;
    if (c.length === 1) { carrier = c[0]; how = 'check'; }
    else if (named && (c.length === 0 || c.includes(named))) { carrier = named; how = 'named'; }
    if (!carrier) return null;
    return { carrier, name: NAMES[carrier], url: URLS[carrier](n), how };
  }

  const api = { detect, candidates };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TrackingCarrier = api;
})(typeof window !== 'undefined' ? window : globalThis);
