'use strict';
// public/tracking-carrier.js: the carrier a tracking number belongs to, from its check digit.
// Most sample numbers are the published test numbers from github.com/jkeen/tracking_number_data.
// Run: npm test.
const test = require('node:test');
const assert = require('node:assert');
const { detect, candidates } = require('../public/tracking-carrier');

const VALID = {
  ups: ['1Z5R89390357567127', '1Z879E930346834440', '1Z410E7W0392751591', '1ZXX3150YW44070023'],
  fedex: ['986578788855', '477179081230', '799531274483', '790535312317', '039813852990618', '149331877648230'],
  usps: ['0307 1790 0005 2348 3741', '9400 1112 0108 0805 4830 16', '9361 2898 7870 0317 6337 95', '7196 9010 7560 0307 7385',
    '9101123456789000000013', '9505511069605048600624',
    '92748931507708513018050063', '92001903060085300042901077',                   // 26 digits
    '420787459400111206206406260787', '420221539101026837331000039521',           // 420 + ZIP + 22
    '420112139261290983497923666238',
    '4201002334249200190132607600833457', '4201028200009261290113185417468510'],  // 420 + ZIP+4 + 22, 420 + ZIP + 26
  dhl: ['3318810025', '8487135506', '3318810036', '3318810014'],
};
const INVALID = {
  ups: ['1Z5R89390357567128'],
  fedex: ['986578788856', '149331877648231'],
  usps: ['0307 1790 0005 2348 3742', '9434611206206407667131', '9200000000000000000000', '420000000000000000000000000000',
    '420000009200000000000000000000', '4201028200009261290113185417468511', '61299998820821171811'],
  dhl: ['3318810024'],
};

for (const [carrier, numbers] of Object.entries(VALID)) {
  for (const n of numbers) {
    test(`${n} is ${carrier}`, () => {
      assert.ok(candidates(n).includes(carrier));
    });
  }
}
for (const [carrier, numbers] of Object.entries(INVALID)) {
  for (const n of numbers) {
    test(`${n} fails the ${carrier} check digit`, () => {
      assert.ok(!candidates(n).includes(carrier));
    });
  }
}

test('a number that passes one check links to that carrier, number in the link', () => {
  const d = detect('3318810025', '3318810025; 3318810036');
  assert.strictEqual(d.carrier, 'dhl');
  assert.strictEqual(d.how, 'check');
  assert.match(d.url, /dhl\.com.*3318810025$/);
  assert.match(detect('1z5r89390357567127').url, /ups\.com.*1Z5R89390357567127$/);
  assert.match(detect('986578788855').url, /fedex\.com.*986578788855$/);
});

test('a USPS label number links by the number proper, without the 420 + ZIP prefix', () => {
  const d = detect('420787459400111206206406260787', '');
  assert.strictEqual(d.carrier, 'usps');
  assert.match(d.url, /=9400111206206406260787$/);
});

test('a number that passes no check gets no link', () => {
  assert.strictEqual(detect('3318810024', ''), null);    // 10 digits, fails DHL mod 7
  assert.strictEqual(detect('1234567890123', ''), null); // 13 digits: no carrier here uses it
});

test('a carrier named in the text decides when the check digit cannot', () => {
  const d = detect('3318810024', 'DHL 3318810024');
  assert.strictEqual(d.carrier, 'dhl');
  assert.strictEqual(d.how, 'named');
  // Two carriers named: no way to tell which number is whose, so no guess.
  assert.strictEqual(detect('3318810024', 'DHL 3318810024 and UPS'), null);
});

test('a named carrier does not override a number that checks out as another carrier', () => {
  assert.strictEqual(detect('986578788855', 'UPS 986578788855').carrier, 'fedex');
});
