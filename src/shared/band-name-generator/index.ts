// effects: pure
/**
 * Procedural rock/heavy-metal band-name, venue, and gig-description
 * generator for sample data.
 *
 * Word pools live in the `band-name-generator/word-pools/` folder. This
 * module composes them with a small set of slot-heavy templates and a
 * seeded PRNG (mulberry32). Every output is deterministic given a seed,
 * yet the variety is enormous.
 */

import {
  BAND_NOUNS,
  BAND_PERSON_NAMES,
} from "#shared/band-name-generator/word-pools/band-nouns.ts";
import {
  BAND_ADJECTIVES,
  BAND_DESCRIPTORS,
  BAND_SUFFIXES,
  BAND_VERBS,
} from "#shared/band-name-generator/word-pools/band-words.ts";
import {
  CROSSOVERS,
  FESTIVAL_TYPES,
  GENRES,
  INTENSITIES,
  LISTING_TYPES,
  NOISE_VERBS,
  TOUR_ADJECTIVES,
} from "#shared/band-name-generator/word-pools/music.ts";
import {
  AGE_NOTES,
  AUDIENCE_OUTCOMES,
  CONNECTORS,
  NUMBER_WORDS,
  ODD_INSTRUMENTS,
  PRIZES,
  PROHIBITIONS,
  REQUIREMENTS,
  SHOW_ITEMS,
  TIMES,
} from "#shared/band-name-generator/word-pools/shows.ts";
import {
  BUILDING_STATES,
  VENUE_TYPES,
  WEIRD_VENUES,
} from "#shared/band-name-generator/word-pools/venues.ts";
import { stateCell } from "#shared/fp/cells.ts";
import { requireValue } from "#shared/required-value.ts";

// Re-export every pool so existing call sites and tests can keep using
// `import { BAND_ADJECTIVES } from "#shared/band-name-generator/index.ts"`.
export * from "#shared/band-name-generator/word-pools/band-nouns.ts";
export * from "#shared/band-name-generator/word-pools/band-words.ts";
export * from "#shared/band-name-generator/word-pools/music.ts";
export * from "#shared/band-name-generator/word-pools/shows.ts";
export * from "#shared/band-name-generator/word-pools/venues.ts";

/** A pseudo-random function returning a value in [0, 1) */
export type Rand = () => number;

/**
 * Mulberry32: tiny seeded PRNG with good distribution for this use case.
 * Returns a function that yields a new float in [0, 1) on each call.
 */
export const createRand = (seed: number): Rand => {
  const state = stateCell(seed >>> 0);
  return () => {
    const next = state.update((current) => (current + 0x6d2b79f5) >>> 0);
    const mixed = Math.imul(next ^ (next >>> 15), next | 1);
    const scrambled =
      mixed ^ (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61));
    return ((scrambled ^ (scrambled >>> 14)) >>> 0) / 4_294_967_296;
  };
};

/** Pick a random element from a non-empty readonly array using `rand` */
export const pickFrom = <T>(rand: Rand, arr: readonly T[]): T =>
  requireValue(
    arr[Math.floor(rand() * arr.length)],
    "Cannot pick from an empty list",
  );

// ---------------------------------------------------------------------------
// Pattern templates
// ---------------------------------------------------------------------------

/**
 * Lookup table mapping every `{slot}` placeholder to its word pool.
 * `renderTemplate` walks each template once and substitutes each slot
 * for a fresh pick from the corresponding pool.
 */
/* jscpd:ignore-start -- static slot-to-word-pool lookup table */
const SLOT_POOLS: Record<string, readonly string[]> = {
  adj: BAND_ADJECTIVES,
  ageNote: AGE_NOTES,
  bandDescriptor: BAND_DESCRIPTORS,
  bandVerb: BAND_VERBS,
  buildingState: BUILDING_STATES,
  connector: CONNECTORS,
  crossover: CROSSOVERS,
  festival: FESTIVAL_TYPES,
  genre: GENRES,
  intensity: INTENSITIES,
  listingType: LISTING_TYPES,
  noiseVerb: NOISE_VERBS,
  noun: BAND_NOUNS,
  number: NUMBER_WORDS,
  oddInstrument: ODD_INSTRUMENTS,
  outcome: AUDIENCE_OUTCOMES,
  person: BAND_PERSON_NAMES,
  prize: PRIZES,
  prohibition: PROHIBITIONS,
  requirement: REQUIREMENTS,
  showItem: SHOW_ITEMS,
  suffix: BAND_SUFFIXES,
  time: TIMES,
  tourAdj: TOUR_ADJECTIVES,
  venue: VENUE_TYPES,
  weirdVenue: WEIRD_VENUES,
};
/* jscpd:ignore-end */

/** Reconcile `a`/`an` with the actual word that ended up in the slot */
const fixArticles = (s: string): string =>
  s
    .replace(/\bAn ([^aeiouAEIOU])/g, "A $1")
    .replace(/\bA ([aeiouAEIOU])/g, "An $1");

/**
 * Replace each `{slot}` in `template` with a random pick from the matching
 * pool. Then capitalise the first character and tidy up `a`/`an`. Patterns
 * that begin with a lowercase pool entry still read as a proper sentence.
 */
const renderTemplate = (template: string, rand: Rand): string => {
  const filled = template.replace(/\{(\w+)\}/g, (_, key: string) =>
    pickFrom(
      rand,
      requireValue(SLOT_POOLS[key], `Unknown template slot: ${key}`),
    ),
  );
  const articled = fixArticles(filled);
  return articled.charAt(0).toUpperCase() + articled.slice(1);
};

const BAND_PATTERNS = [
  "The {adj} {noun}",
  "The {adj} {noun} {suffix}",
  "{adj} {noun}",
  "{adj} {noun} {suffix}",
  "{noun}'s {adj} {noun}",
  "{adj} {person} {suffix}",
  "{person} {suffix}",
  "{adj} {adj} {noun}",
  "The {adj} {adj} {noun}",
  "A {adj} {noun}",
  "{noun} of {noun}",
  "The {noun} of {noun}",
  "{noun} {suffix}",
  "{person} and the {adj} {noun}",
] as const;

const VENUE_PATTERNS = [
  "The {noun} {venue}",
  "The {adj} {noun} {venue}",
  "{noun} {venue}",
  "{adj} {noun} {festival}",
  "The {noun} {festival}",
  "{noun}'s {venue}",
  "The {venue} of {noun}",
  "The {adj} {venue}",
  "{noun} {festival}",
  "{person}'s {venue}",
] as const;

/* jscpd:ignore-start -- a list of strings, not code */
// Description patterns lean heavily on slots so the connective tissue is
// minimal — most words come from the pools and uniqueness is very high.
const DESCRIPTION_PATTERNS = [
  "{intensity} {listingType} of {showItem}, {showItem}, and {showItem}",
  "{intensity} {genre} {listingType} — {ageNote}, no {prohibition}",
  "{tourAdj} {listingType} {connector} {genre} {bandDescriptor}",
  "{genre} {bandDescriptor} {noiseVerb} the {venue}",
  "{genre} {listingType} {connector} {number} {oddInstrument}",
  "{number} bands, {number} {oddInstrument}s, one {buildingState} {weirdVenue}",
  "{bandDescriptor} of {genre} {noiseVerb} the {venue} on a {listingType} of {showItem}",
  "{intensity} {listingType} of {genre}, {genre}, and {showItem}",
  "{genre} {listingType}, {ageNote}, no {prohibition}",
  "{crossover} {genre} {listingType} {connector} {oddInstrument}",
  "A {buildingState} {weirdVenue} hosts {genre} {bandDescriptor}",
  "{genre} {listingType} — {requirement} compulsory, {requirement} optional",
  "{genre} karaoke {listingType}, prizes for {prize}",
  "{tourAdj} tour {connector} {outcome} and {outcome}",
  "Doors at {time}, {genre} on at {time}, {outcome} by midnight",
  "{genre} collective inside a {buildingState} {weirdVenue}",
  "{bandDescriptor} {bandVerb} for one {tourAdj} {listingType}",
  "{intensity} {genre} {listingType} {connector} {oddInstrument} solos",
  "{genre} {bandDescriptor} {bandVerb} from the {weirdVenue}",
  "{intensity} {showItem}, {intensity} {showItem}, one {oddInstrument}",
  "{crossover} crossover {connector} {oddInstrument} and {showItem}",
  "{tourAdj} {listingType} ending in {outcome}",
  "{intensity} {genre} {connector} {requirement} and {requirement}",
  "{number} {genre} acts {connector} {number} {oddInstrument}",
  "{bandDescriptor} of {genre} return for one {tourAdj} {listingType}",
] as const;
/* jscpd:ignore-end */

/** One name from the given templates: pick one, then fill its slots. */
const generatorFor =
  (patterns: readonly string[]) =>
  (rand: Rand): string =>
    renderTemplate(pickFrom(rand, patterns), rand);

/** Generate a single band name using the supplied PRNG */
const generateBandName = generatorFor(BAND_PATTERNS);

/** Generate a single venue / location name using the supplied PRNG */
const generateVenueName = generatorFor(VENUE_PATTERNS);

/** Generate a single gig-description blurb using the supplied PRNG */
const generateDescription = generatorFor(DESCRIPTION_PATTERNS);

// ---------------------------------------------------------------------------
// Bulk generation
// ---------------------------------------------------------------------------

/** Seed used to build the demo arrays exposed from `lib/demo.ts` */
export const DEFAULT_BAND_SEED = 0xb1eed1ed;

/** Seed used to build the venue arrays exposed from `lib/demo.ts` */
export const DEFAULT_VENUE_SEED = 0x57a6ed00;

/** Seed used to build the description arrays exposed from `lib/demo.ts` */
export const DEFAULT_DESCRIPTION_SEED = 0xde5c0f6c;

const seededList =
  (gen: (rand: Rand) => string) =>
  (count: number, seed: number): string[] => {
    const rand = createRand(seed);
    return Array.from({ length: count }, () => gen(rand));
  };

/** Generate `count` band names, deterministic given `seed` */
export const generateBandNames = seededList(generateBandName);

/** Generate `count` venue names, deterministic given `seed` */
export const generateVenueNames = seededList(generateVenueName);

/** Generate `count` gig-description blurbs, deterministic given `seed` */
export const generateDescriptions = seededList(generateDescription);
