// Built-in activities, body zones, gear and the generic "starting guess" numbers.
// Everything here is a default the user can change in the Gear tab; logged
// entries then pull the recommendations away from these guesses.
//
// Units used everywhere inside the app: degrees Fahrenheit, miles per hour.

export const ZONES = [
  { id: 'head', label: 'Head & neck' },
  { id: 'hands', label: 'Hands' },
  { id: 'upper', label: 'Upper body' },
  { id: 'legs', label: 'Legs' },
  { id: 'feet', label: 'Feet' },
];

// A slot holds at most one item. `always` slots are never left empty in a
// recommendation (you always wear some top and some bottoms). `over` says a
// slot is normally worn once another one is covered: a jacket over bare arms is
// an odd pick, so that costs `overCost` when choosing an outfit. The order of
// slots within a zone is also the order in which close calls are settled
// (ear cover before neck gaiter, sleeves before a vest).
export const SLOTS = [
  { id: 'head', zone: 'head', label: 'Head' },
  { id: 'neck', zone: 'head', label: 'Neck' },
  { id: 'gloves', zone: 'hands', label: 'Gloves' },
  { id: 'top', zone: 'upper', label: 'Top', always: true },
  { id: 'arms', zone: 'upper', label: 'Arm warmers' },
  { id: 'base', zone: 'upper', label: 'Base layer', over: 'arms', overCost: 0.05 },
  { id: 'outer', zone: 'upper', label: 'Outer layer', over: 'arms', overCost: 0.5 },
  { id: 'bottoms', zone: 'legs', label: 'Bottoms', always: true },
  { id: 'legwarm', zone: 'legs', label: 'Leg warmers' },
  { id: 'socks', zone: 'feet', label: 'Socks' },
  { id: 'shoecover', zone: 'feet', label: 'Shoe covers' },
];

export const SLOT_BY_ID = Object.fromEntries(SLOTS.map((s) => [s.id, s]));

// Generic guidelines per kind of activity, used until there is history.
// For each zone: [bare, slope]
//   bare  = temperature (°F) above which the zone needs nothing extra, in calm,
//           overcast, dry weather at a normal effort
//   slope = warmth points needed per 10 °F below that
// wind = how many °F colder each mph of wind makes it feel for this activity.
export const PROFILES = {
  road: {
    label: 'Road cycling (fast, exposed)',
    wind: 0.3,
    zones: { head: [50, 0.9], hands: [62, 1.0], upper: [68, 1.6], legs: [62, 1.0], feet: [52, 0.9] },
  },
  mtb: {
    label: 'Mountain biking (slower, sheltered)',
    wind: 0.2,
    zones: { head: [46, 0.9], hands: [58, 0.9], upper: [64, 1.5], legs: [56, 0.9], feet: [46, 0.8] },
  },
  run: {
    label: 'Running (high effort, slow)',
    wind: 0.35,
    zones: { head: [44, 1.0], hands: [48, 1.0], upper: [58, 1.3], legs: [50, 1.0], feet: [30, 0.6] },
  },
  board: {
    label: 'Longboarding (low effort)',
    wind: 0.35,
    zones: { head: [48, 0.9], hands: [52, 0.9], upper: [70, 1.6], legs: [62, 1.0], feet: [40, 0.7] },
  },
};

export const DEFAULT_ACTIVITIES = [
  { id: 'run', name: 'Running', profile: 'run' },
  { id: 'road', name: 'Road biking', profile: 'road' },
  { id: 'mtb', name: 'Mountain biking', profile: 'mtb' },
  { id: 'longboard', name: 'Longboarding', profile: 'board' },
];

// warmth: rough points, 1 ≈ one light layer. `acts: null` = every activity.
// `excludes`: slots that stay empty when this item is recommended
//             (no arm warmers under long sleeves, no leg warmers over tights).
// `standalone`: an outer layer that is normal over bare arms (T-shirt + hoodie).
// `rain`: only recommended when it is raining.
// `aliases`: extra names recognised when importing a spreadsheet.
const BIKE = ['road', 'mtb'];
const SPORT = ['run', 'road', 'mtb'];
export const DEFAULT_GEAR = [
  { id: 'headband', name: 'Headband / ear cover', slot: 'head', warmth: 1, acts: null, aliases: ['ear warmer', 'ear band', 'earband', 'ear cover', 'headband'] },
  { id: 'cap-thin', name: 'Thin skull cap / beanie', slot: 'head', warmth: 2, acts: null, aliases: ['skull cap', 'beanie', 'cap', 'hat', 'cycling cap'] },
  { id: 'cap-thermal', name: 'Thermal cap / balaclava', slot: 'head', warmth: 3.5, acts: null, aliases: ['balaclava', 'thermal cap', 'winter hat', 'thermal beanie'] },
  { id: 'buff', name: 'Neck gaiter / buff', slot: 'neck', warmth: 1, acts: null, aliases: ['buff', 'neck gaiter', 'gaiter', 'neck warmer', 'scarf'] },

  { id: 'gloves-fingerless', name: 'Fingerless gloves', slot: 'gloves', warmth: 0.3, acts: BIKE, aliases: ['fingerless', 'short finger gloves', 'half finger gloves', 'summer gloves'] },
  { id: 'gloves-light', name: 'Full-finger gloves (light)', slot: 'gloves', warmth: 1, acts: null, aliases: ['full finger gloves', 'full-finger gloves', 'full finger', 'long finger gloves', 'light gloves', 'thin gloves', 'gloves'] },
  { id: 'gloves-mid', name: 'Insulated gloves', slot: 'gloves', warmth: 2, acts: null, aliases: ['insulated gloves', 'thermal gloves', 'warm gloves', 'midweight gloves'] },
  { id: 'gloves-winter', name: 'Winter gloves / lobster mitts', slot: 'gloves', warmth: 3.5, acts: null, aliases: ['winter gloves', 'lobster gloves', 'lobster mitts', 'mittens', 'mitts', 'heavy gloves'] },

  { id: 'top-ss', name: 'Short sleeves', slot: 'top', warmth: 0, acts: null, aliases: ['short sleeve', 'short sleeves', 'ss jersey', 'short sleeve jersey', 't-shirt', 'tee', 'tshirt', 'jersey', 'ss'] },
  { id: 'top-ls', name: 'Long sleeves', slot: 'top', warmth: 1, acts: null, excludes: ['arms'], aliases: ['long sleeve', 'long sleeves', 'ls jersey', 'long sleeve jersey', 'long sleeve shirt', 'ls'] },
  { id: 'top-thermal', name: 'Thermal long sleeves', slot: 'top', warmth: 2, acts: null, excludes: ['arms'], aliases: ['thermal jersey', 'thermal long sleeve', 'thermal ls', 'winter jersey', 'fleece jersey', 'thermal top'] },

  { id: 'arm-warmers', name: 'Arm warmers', slot: 'arms', warmth: 1, acts: BIKE, aliases: ['arm warmers', 'regular arm warmers', 'armwarmers', 'arm sleeves', 'sun sleeves'] },
  { id: 'arm-warmers-ins', name: 'Insulated arm warmers', slot: 'arms', warmth: 1.5, acts: BIKE, aliases: ['insulated arm warmers', 'thermal arm warmers', 'fleece arm warmers', 'heavy arm warmers'] },

  { id: 'base', name: 'Base layer', slot: 'base', warmth: 1, acts: null, aliases: ['base layer', 'baselayer', 'undershirt', 'base'] },

  { id: 'vest', name: 'Wind vest / gilet', slot: 'outer', warmth: 1, acts: SPORT, aliases: ['vest', 'gilet', 'wind vest'] },
  { id: 'wind-jacket', name: 'Wind jacket', slot: 'outer', warmth: 1.5, acts: null, aliases: ['wind jacket', 'windbreaker', 'wind breaker', 'wind shell', 'shell', 'light jacket'] },
  { id: 'rain-jacket', name: 'Rain jacket', slot: 'outer', warmth: 1.5, acts: null, rain: true, aliases: ['rain jacket', 'rain shell', 'waterproof jacket', 'rain coat'] },
  { id: 'hoodie', name: 'Hoodie / fleece', slot: 'outer', warmth: 2, acts: ['longboard'], standalone: true, aliases: ['hoodie', 'sweatshirt', 'fleece', 'sweater'] },
  { id: 'jacket-thermal', name: 'Thermal / softshell jacket', slot: 'outer', warmth: 3, acts: null, aliases: ['thermal jacket', 'softshell', 'soft shell', 'winter jacket', 'insulated jacket', 'jacket'] },

  { id: 'shorts', name: 'Shorts', slot: 'bottoms', warmth: 0, acts: null, aliases: ['shorts', 'bib shorts', 'bibs'] },
  { id: 'knickers', name: 'Knickers / ¾ tights', slot: 'bottoms', warmth: 1, acts: SPORT, excludes: ['legwarm'], aliases: ['knickers', '3/4 tights', 'three quarter tights', 'capris', 'capri'] },
  { id: 'pants', name: 'Long pants', slot: 'bottoms', warmth: 1.5, acts: ['mtb', 'longboard'], excludes: ['legwarm'], aliases: ['pants', 'long pants', 'trousers', 'jeans', 'trail pants'] },
  { id: 'tights', name: 'Tights', slot: 'bottoms', warmth: 2, acts: SPORT, excludes: ['legwarm'], aliases: ['tights', 'bib tights', 'leggings', 'long tights'] },
  { id: 'tights-thermal', name: 'Thermal tights', slot: 'bottoms', warmth: 3, acts: SPORT, excludes: ['legwarm'], aliases: ['thermal tights', 'winter tights', 'fleece tights', 'thermal bib tights'] },

  { id: 'knee-warmers', name: 'Knee warmers', slot: 'legwarm', warmth: 1, acts: BIKE, aliases: ['knee warmers', 'kneewarmers'] },
  { id: 'leg-warmers', name: 'Leg warmers', slot: 'legwarm', warmth: 1.5, acts: BIKE, aliases: ['leg warmers', 'legwarmers'] },

  { id: 'socks-wool', name: 'Wool socks', slot: 'socks', warmth: 1, acts: null, aliases: ['wool socks', 'thick socks', 'warm socks', 'winter socks', 'thermal socks'] },
  { id: 'toe-covers', name: 'Toe covers', slot: 'shoecover', warmth: 1, acts: BIKE, aliases: ['toe covers', 'toe warmers', 'toe caps'] },
  { id: 'booties', name: 'Shoe covers / booties', slot: 'shoecover', warmth: 2, acts: BIKE, aliases: ['shoe covers', 'booties', 'overshoes', 'shoe booties'] },
];

export const COMFORT_LEVELS = [
  { value: -2, label: 'Too cold', short: 'Froze' },
  { value: -1, label: 'A bit cold', short: 'Cool' },
  { value: 0, label: 'Just right', short: 'Good' },
  { value: 1, label: 'A bit warm', short: 'Warm' },
  { value: 2, label: 'Too hot', short: 'Hot' },
];

export const EFFORT_LEVELS = [
  { value: -1, label: 'Easy' },
  { value: 0, label: 'Normal' },
  { value: 1, label: 'Hard' },
];

// "I run cold / hot": shifts every bare temperature by this many °F.
export const RUNS_BIAS = { cold: 4, neutral: 0, hot: -4 };

export function comfortLabel(v) {
  if (v == null) return 'Not rated';
  const lvl = COMFORT_LEVELS.find((l) => l.value === Math.max(-2, Math.min(2, Math.round(v))));
  return lvl ? lvl.label : 'Not rated';
}
