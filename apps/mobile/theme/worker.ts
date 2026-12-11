/**
 * Worker-screen palette and copy, tuned for use outdoors in direct sun.
 *
 * Same hues as the shared light palette (cream / sage / semantic), pushed
 * darker so every text pair clears 7:1 (WCAG AAA) on the warm-white card —
 * the shared semantic colours measure 1.7–3.3:1 on the cream card, which
 * washes out in daylight. Measured with anti-slop-ui's scripts/contrast.py:
 *
 *   ink        #0E0D0B on card  19.1:1    flat no. #3A4D36 on card   9.0:1
 *   secondary  #3D3A35 on card  11.1:1    white on startBtn #3A4D36  9.2:1
 *   success    #245A22 on card   8.1:1    white on doneBtn  #245A22  8.2:1
 *   danger     #8A2620 on card   8.7:1    info  #234766 on card      9.6:1
 *   warning    #674300 on card   8.7:1    border #8C8780 on card     3.5:1 (UI)
 *
 * Scoped to the worker screens on purpose: the admin / customer screens and
 * the web share the global tokens and are not part of this change.
 */
export const sun = {
  bg:          '#F5F2ED', // = colorsLight.ink, the app's cream page
  card:        '#FFFDF9', // warm white: the cream identity, max headroom in glare
  cardMuted:   '#EFEBE4', // finished / parked rows
  text:        '#0E0D0B',
  textSec:     '#3D3A35',
  border:      '#8C8780', // control boundary, 3:1
  hairline:    'rgba(14,13,11,0.12)',

  sage:        '#3A4D36', // brand sage, deepest step — flat numbers, start button
  sageTint:    '#E4EADF',
  success:     '#245A22',
  successTint: '#EAF2E7',
  danger:      '#8A2620',
  dangerTint:  '#F6E1DD',
  info:        '#234766',
  infoTint:    '#DFE8F0',
  warning:     '#674300',
  warningTint: '#F5E9CF',
} as const;

/** Bilingual labels: English (uppercase, per the copy rules) + Hindi. */
export const say = {
  start:       ['START', 'शुरू करें'],
  done:        ['MARK DONE', 'हो गया'],
  notHere:     ['NOT HERE', 'गाड़ी नहीं है'],
  carIsHere:   ['CAR IS HERE', 'गाड़ी आ गई'],
  cleaned:     ['CLEANED', 'साफ़ हो गया'],
  notAvailable:['NOT AVAILABLE', 'गाड़ी नहीं थी'],
  undo:        ['UNDO', 'वापस'],
  left:        ['LEFT', 'बाकी'],
  doneTab:     ['DONE', 'हो गए'],
  all:         ['ALL', 'सभी'],
  today:       ['TODAY', 'आज'],
  missed:      ['MISSED — EARLIER DAYS', 'छूटे हुए'],
  onDuty:      ['ON DUTY', 'ड्यूटी पर'],
  offDuty:     ['OFF DUTY', 'छुट्टी'],
  carsLeft:    ['left', 'बाकी'],
  deepClean:   ['DEEP CLEAN', 'डीप क्लीन'],
  inProgress:  ['CLEANING', 'चल रहा है'],
  late:        ['LATE', 'देर'],
  due:         ['DUE', 'अभी'],
  // Tapped with no signal: saved on the phone, sent when the network is back.
  queued:      ['SAVED · WILL SYNC', 'सेव है, नेट आने पर जाएगा'],
} as const satisfies Record<string, readonly [string, string]>;

export type SayKey = keyof typeof say;

/** "START · शुरू करें" — for places with room for only one line. */
export function both(key: SayKey): string {
  return `${say[key][0]} · ${say[key][1]}`;
}
