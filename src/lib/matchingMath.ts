import { GenderOption, MatchPreferences, MatchProfile } from '../types';

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || !b.length || a.length !== b.length) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  if (denom === 0) return 0;
  return Number((dot / denom).toFixed(4));
}

export function isOppositeBinaryGender(a: GenderOption, b: GenderOption): boolean {
  return (a === 'man' && b === 'woman') || (a === 'woman' && b === 'man');
}

export function isEligibleAccount(profile: MatchProfile): boolean {
  if (!profile.interviewCompleted || !profile.activeForMatching) return false;
  if (profile.isStarterPool || profile.userId.startsWith('starter_')) return false;
  if (!Number.isFinite(profile.age) || profile.age < 18) return false;
  const status = profile.accountStatus ?? 'active';
  return status === 'active';
}

export interface CandidateFilterOptions {
  blockedUserIds?: Set<string>;
  swipedUserIds?: Set<string>;
  matchedUserIds?: Set<string>;
}

export interface RankedCandidate extends MatchProfile {
  similarityScore: number;
  interestScore: number;
  sharedInterests: string[];
}

const INTEREST_TOPICS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'Fitness & Outdoors', pattern: /\b(gym|fitness|run|hik|outdoor|sport|yoga|cycl|swim|trek|active)/i },
  { label: 'Reading & Writing', pattern: /\b(read|book|literature|writ|journal|essay|poetry|library)/i },
  { label: 'Cooking & Food', pattern: /\b(cook|bak|food|coffee|tea|cuisine|culinary|restaurant|dining|wine)/i },
  { label: 'Travel & Exploring', pattern: /\b(travel|trip|adventur|explor|backpack|flight|roadtrip|culture)/i },
  { label: 'Music & Arts', pattern: /\b(music|concert|guitar|piano|art|museum|film|cinema|photo|design|paint)/i },
  { label: 'Tech & Building', pattern: /\b(tech|engineer|code|build|startup|product|science|ai\b|data|craft)/i },
  { label: 'Calm & Home Rhythm', pattern: /\b(calm|quiet|home|peace|chill|slow|cozy|mindful|weekend)/i },
  { label: 'Family & Future', pattern: /\b(family|parent|marriage|kids|future|long-term|settle|home)/i },
  { label: 'Direct Communication', pattern: /\b(honest|direct|open|transparent|reassur|talk|communicat)/i },
  { label: 'Social & Friends', pattern: /\b(friend|social|boardgame|games|hosting|dinner|communit)/i },
];

export function computeSharedInterests(
  member: MatchProfile,
  candidate: MatchProfile,
): { sharedInterests: string[]; interestScore: number } {
  const shared: string[] = [];
  const seenLower = new Set<string>();

  const pushUnique = (label: string) => {
    const clean = label.trim();
    const key = clean.toLowerCase();
    if (!clean || seenLower.has(key)) return;
    seenLower.add(key);
    shared.push(clean);
  };

  // 1. Direct & partial coreValues overlap
  const memberValues = (member.coreValues || []).map((v) => v.trim()).filter(Boolean);
  const candValues = (candidate.coreValues || []).map((v) => v.trim()).filter(Boolean);
  let valueMatches = 0;

  for (const mv of memberValues) {
    const mvLow = mv.toLowerCase();
    const matchedCand = candValues.find((cv) => {
      const cvLow = cv.toLowerCase();
      if (mvLow === cvLow) return true;
      const mvWords = mvLow.split(/\s+/).filter((w) => w.length >= 4);
      const cvWords = cvLow.split(/\s+/).filter((w) => w.length >= 4);
      return mvWords.some((w) => cvWords.includes(w));
    });
    if (matchedCand) {
      valueMatches += 1;
      pushUnique(mv);
    }
  }

  // 2. Shared lifestyle/interest topics across bio, rhythm, communication, occupation, values
  const memberCorpus = [
    member.occupation,
    member.bioSummary,
    member.communicationStyle,
    member.lifestyleRhythm,
    memberValues.join(' '),
  ].join(' ');
  const candCorpus = [
    candidate.occupation,
    candidate.bioSummary,
    candidate.communicationStyle,
    candidate.lifestyleRhythm,
    candValues.join(' '),
  ].join(' ');

  let topicMatches = 0;
  for (const topic of INTEREST_TOPICS) {
    if (topic.pattern.test(memberCorpus) && topic.pattern.test(candCorpus)) {
      topicMatches += 1;
      pushUnique(topic.label);
    }
  }

  // 3. Shared relationship intent & city signals
  const sameIntent = member.relationshipIntent === candidate.relationshipIntent;
  const sameCity =
    member.city.trim().toLowerCase() !== '' &&
    member.city.trim().toLowerCase() === candidate.city.trim().toLowerCase();

  if (sameIntent) {
    pushUnique('Aligned Relationship Intent');
  }
  if (sameCity) {
    pushUnique(`Same City (${candidate.city.trim()})`);
  }

  const semanticSim =
    member.embedding.length && candidate.embedding.length
      ? Math.max(0, (cosineSimilarity(member.embedding, candidate.embedding) + 1) / 2)
      : 0.5;

  const valueComponent = Math.min(1, valueMatches / 2);
  const topicComponent = Math.min(1, topicMatches / 3);
  const contextComponent = (sameIntent ? 0.5 : 0) + (sameCity ? 0.5 : 0);

  const interestScore = Number(
    (
      0.4 * semanticSim +
      0.28 * valueComponent +
      0.22 * topicComponent +
      0.1 * contextComponent
    ).toFixed(4),
  );

  return {
    sharedInterests: shared.slice(0, 8),
    interestScore,
  };
}

export function filterAndRankCandidates(
  member: MatchProfile,
  prefs: MatchPreferences | null,
  pool: MatchProfile[],
  excludedUserIds: Set<string>,
  options: CandidateFilterOptions = {},
): RankedCandidate[] {
  // Account status & 18+ restriction for the requesting user
  if (!isEligibleAccount(member)) return [];
  if (member.gender !== 'man' && member.gender !== 'woman') return [];

  const minAge = Math.max(18, prefs?.minAge ?? member.prefMinAge ?? 18);
  const maxAge = Math.min(99, prefs?.maxAge ?? member.prefMaxAge ?? 99);
  const dealbreakers = (prefs?.dealbreakers ?? []).map((d) => d.toLowerCase().trim()).filter(Boolean);

  const blockedUserIds = options.blockedUserIds;
  const swipedUserIds = options.swipedUserIds;
  const matchedUserIds = options.matchedUserIds;

  const eligible = pool.filter((candidate) => {
    if (candidate.userId === member.userId) return false;

    // Blocked users, rejected/swiped profiles, existing matches
    if (excludedUserIds.has(candidate.userId)) return false;
    if (blockedUserIds?.has(candidate.userId)) return false;
    if (swipedUserIds?.has(candidate.userId)) return false;
    if (matchedUserIds?.has(candidate.userId)) return false;

    // Only active, eligible accounts (18+)
    if (!isEligibleAccount(candidate)) return false;

    // Gender compatibility: Male <-> Female only
    if (!isOppositeBinaryGender(member.gender, candidate.gender)) return false;
    if (prefs?.preferredGenders?.length && !prefs.preferredGenders.includes(candidate.gender)) {
      return false;
    }

    // Mutual age preference: Must fall within EACH OTHER's selected age range
    if (candidate.age < minAge || candidate.age > maxAge) return false;
    const candMinAge = Math.max(18, candidate.prefMinAge ?? 18);
    const candMaxAge = Math.min(99, candidate.prefMaxAge ?? 99);
    if (member.age < candMinAge || member.age > candMaxAge) return false;

    if (dealbreakers.length > 0) {
      const text = `${candidate.bioSummary} ${candidate.lifestyleRhythm} ${candidate.communicationStyle} ${candidate.coreValues.join(' ')}`.toLowerCase();
      for (const dbItem of dealbreakers) {
        if (text.includes(dbItem)) return false;
      }
    }

    return true;
  });

  const ranked = eligible.map((candidate) => {
    const similarityScore =
      member.embedding.length && candidate.embedding.length
        ? cosineSimilarity(member.embedding, candidate.embedding)
        : 0.5;
    const { sharedInterests, interestScore } = computeSharedInterests(member, candidate);
    return {
      ...candidate,
      similarityScore,
      interestScore,
      sharedInterests,
    };
  });

  ranked.sort((a, b) => {
    if (b.interestScore !== a.interestScore) return b.interestScore - a.interestScore;
    return b.similarityScore - a.similarityScore;
  });
  return ranked.slice(0, 20);
}
