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

export function filterAndRankCandidates(
  member: MatchProfile,
  prefs: MatchPreferences | null,
  pool: MatchProfile[],
  excludedUserIds: Set<string>,
  options: CandidateFilterOptions = {},
): Array<MatchProfile & { similarityScore: number }> {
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

  const ranked = eligible.map((candidate) => ({
    ...candidate,
    similarityScore:
      member.embedding.length && candidate.embedding.length
        ? cosineSimilarity(member.embedding, candidate.embedding)
        : 0.5,
  }));

  ranked.sort((a, b) => b.similarityScore - a.similarityScore);
  return ranked.slice(0, 20);
}
