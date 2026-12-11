import assert from 'node:assert/strict';
import test from 'node:test';
import { areWithinMutualDistance } from '../src/lib/location.ts';
import {
  computeSharedInterests,
  cosineSimilarity,
  filterAndRankCandidates,
} from '../src/lib/matchingMath.ts';
import { MatchPreferences, MatchProfile } from '../src/types.ts';

function makeProfile(overrides: Partial<MatchProfile> = {}): MatchProfile {
  return {
    userId: 'user_self',
    firstName: 'Alex',
    age: 30,
    gender: 'man',
    city: 'San Francisco',
    occupation: 'Designer',
    bioSummary: 'Thoughtful listener who enjoys coastal walks and quiet dinners.',
    communicationStyle: 'Warm and direct.',
    lifestyleRhythm: 'Early mornings, gallery weekends.',
    relationshipIntent: 'long-term',
    coreValues: ['Candor', 'Curiosity', 'Kindness'],
    embedding: [1, 0, 0, 0],
    interviewCompleted: true,
    activeForMatching: true,
    isStarterPool: false,
    prefMinAge: 25,
    prefMaxAge: 38,
    maxDistanceKm: 50,
    accountStatus: 'active',
    ...overrides,
  };
}

test('cosineSimilarity computes exact similarity scores and handles edge cases', () => {
  assert.equal(cosineSimilarity([1, 0, 0], [1, 0, 0]), 1);
  assert.equal(cosineSimilarity([1, 0, 0], [0, 1, 0]), 0);
  assert.equal(cosineSimilarity([1, 0], [-1, 0]), -1);
  assert.equal(cosineSimilarity([], []), 0);
  assert.equal(cosineSimilarity([1, 2], [1]), 0);
  assert.equal(cosineSimilarity([0, 0], [1, 1]), 0);
});

test('filterAndRankCandidates enforces Male<->Female, mutual age range, blocks, swipes, matches, and active status without distance limits', () => {
  const member = makeProfile({
    userId: 'member_1',
    gender: 'man',
    age: 30,
    city: 'San Francisco',
    embedding: [1, 0, 0, 0],
  });
  const prefs: MatchPreferences = {
    userId: 'member_1',
    minAge: 28,
    maxAge: 35,
    preferredGenders: ['woman'],
    maxDistanceKm: 50,
    relationshipIntent: 'long-term',
    dealbreakers: ['smoking'],
  };

  const pool: MatchProfile[] = [
    // Self -> excluded
    member,
    // Already matched -> excluded
    makeProfile({ userId: 'already_matched', gender: 'woman', age: 30 }),
    // Blocked -> excluded
    makeProfile({ userId: 'blocked_user', gender: 'woman', age: 30 }),
    // Swiped left / rejected -> excluded
    makeProfile({ userId: 'swiped_left', gender: 'woman', age: 30 }),
    // Out of member's age range -> excluded
    makeProfile({ userId: 'too_young', gender: 'woman', age: 24 }),
    // Member's age (30) out of candidate's age range (32-40) -> excluded
    makeProfile({
      userId: 'mutual_age_mismatch',
      gender: 'woman',
      age: 33,
      prefMinAge: 32,
      prefMaxAge: 40,
    }),
    // Gender mismatch (man <-> man) -> excluded
    makeProfile({ userId: 'same_gender', gender: 'man', age: 30 }),
    // Gender mismatch (non-binary) -> excluded
    makeProfile({ userId: 'non_binary_cand', gender: 'non-binary', age: 30 }),
    // Cross-city candidate (distance removed) -> eligible
    makeProfile({
      userId: 'far_city',
      gender: 'woman',
      age: 30,
      city: 'New York',
      embedding: [0.6, 0.8, 0, 0],
    }),
    // Dealbreaker keyword -> excluded
    makeProfile({
      userId: 'smoker',
      gender: 'woman',
      age: 30,
      lifestyleRhythm: 'Late nights and social smoking.',
    }),
    // Paused / suspended accountStatus -> excluded
    makeProfile({
      userId: 'paused',
      gender: 'woman',
      age: 30,
      activeForMatching: false,
    }),
    makeProfile({
      userId: 'suspended_user',
      gender: 'woman',
      age: 30,
      accountStatus: 'suspended',
    }),
    // Eligible lower similarity
    makeProfile({
      userId: 'match_low',
      gender: 'woman',
      age: 31,
      city: 'Oakland',
      embedding: [0.3, 0.95, 0, 0],
    }),
    // Eligible highest similarity
    makeProfile({
      userId: 'match_best',
      gender: 'woman',
      age: 33,
      city: 'San Francisco',
      embedding: [0.95, 0.31, 0, 0],
    }),
  ];

  const ranked = filterAndRankCandidates(member, prefs, pool, new Set(), {
    blockedUserIds: new Set(['blocked_user']),
    swipedUserIds: new Set(['swiped_left']),
    matchedUserIds: new Set(['already_matched']),
  });

  assert.equal(ranked.length, 3);
  assert.equal(ranked[0].userId, 'match_best');
  assert.equal(ranked[1].userId, 'far_city');
  assert.equal(ranked[2].userId, 'match_low');
  assert.ok(ranked[0].similarityScore > ranked[1].similarityScore);
});

test('areWithinMutualDistance respects Haversine distance in both directions', () => {
  // Pune <-> Mumbai is ~120 km
  assert.equal(
    areWithinMutualDistance({ city: 'Pune' }, 50, { city: 'Mumbai' }, 50),
    false,
  );
  assert.equal(
    areWithinMutualDistance({ city: 'Pune' }, 200, { city: 'Mumbai' }, 200),
    true,
  );
  // Asymmetrical distance preference (one user only wants <= 50km) -> excluded
  assert.equal(
    areWithinMutualDistance({ city: 'Pune' }, 200, { city: 'Mumbai' }, 50),
    false,
  );
});

test('filterAndRankCandidates caps shortlist to 20 profiles and excludes legacy starter profiles', () => {
  const member = makeProfile({ userId: 'member_cap', gender: 'man', embedding: [1, 0, 0, 0] });
  const largePool = [
    makeProfile({
      userId: 'starter_legacy',
      gender: 'woman',
      age: 29,
      isStarterPool: true,
      embedding: [1, 0, 0, 0],
    }),
    ...Array.from({ length: 35 }, (_, i) =>
      makeProfile({
        userId: `cand_${i}`,
        gender: 'woman',
        age: 29,
        embedding: [Math.cos(i * 0.04), Math.sin(i * 0.04), 0, 0],
      }),
    ),
  ];

  const ranked = filterAndRankCandidates(member, null, largePool, new Set());
  assert.equal(ranked.length, 20);
  assert.equal(ranked.some((p) => p.userId.startsWith('starter_')), false);
});

test('computeSharedInterests extracts overlapping values, topics, intent, city and ranks matched-interest candidates higher', () => {
  const member = makeProfile({
    userId: 'member_interests',
    gender: 'man',
    age: 28,
    city: 'Seattle',
    occupation: 'Software Engineer',
    bioSummary: 'Enjoy morning running, cooking dinner with friends, and reading books.',
    lifestyleRhythm: 'Early gym workouts and calm weekends.',
    relationshipIntent: 'long-term',
    coreValues: ['Honesty', 'Kindness', 'Curiosity'],
    embedding: [0.8, 0.6, 0, 0],
  });

  const matchedInterestCand = makeProfile({
    userId: 'cand_shared_interests',
    gender: 'woman',
    age: 27,
    city: 'Seattle',
    occupation: 'Product Designer',
    bioSummary: 'Love outdoor running, baking and coffee, and reading fiction.',
    lifestyleRhythm: 'Active yoga mornings and quiet evenings.',
    relationshipIntent: 'long-term',
    coreValues: ['Honesty', 'Curiosity', 'Humor'],
    embedding: [0.8, 0.6, 0, 0],
  });

  const lowOverlapCand = makeProfile({
    userId: 'cand_low_overlap',
    gender: 'woman',
    age: 27,
    city: 'Austin',
    occupation: 'Lawyer',
    bioSummary: 'Busy trial schedule and late nights.',
    lifestyleRhythm: 'Fast-paced weekdays.',
    relationshipIntent: 'open-intentional',
    coreValues: ['Ambition', 'Independence'],
    embedding: [0.8, 0.6, 0, 0],
  });

  const shared = computeSharedInterests(member, matchedInterestCand);
  assert.ok(shared.sharedInterests.includes('Honesty'));
  assert.ok(shared.sharedInterests.includes('Curiosity'));
  assert.ok(shared.sharedInterests.includes('Fitness & Outdoors'));
  assert.ok(shared.sharedInterests.includes('Reading & Writing'));
  assert.ok(shared.sharedInterests.includes('Cooking & Food'));

  const minimalA = makeProfile({
    userId: 'min_a',
    city: 'Seattle',
    bioSummary: 'Simple profile.',
    communicationStyle: 'Warm.',
    lifestyleRhythm: 'Balanced.',
    coreValues: [],
  });
  const minimalB = makeProfile({
    userId: 'min_b',
    gender: 'woman',
    city: 'Seattle',
    bioSummary: 'Simple profile.',
    communicationStyle: 'Warm.',
    lifestyleRhythm: 'Balanced.',
    coreValues: [],
  });
  const minimalShared = computeSharedInterests(minimalA, minimalB);
  assert.ok(minimalShared.sharedInterests.includes('Aligned Relationship Intent'));
  assert.ok(minimalShared.sharedInterests.includes('Same City (Seattle)'));

  const ranked = filterAndRankCandidates(
    member,
    null,
    [lowOverlapCand, matchedInterestCand],
    new Set(),
  );
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].userId, 'cand_shared_interests');
  assert.ok(ranked[0].interestScore > ranked[1].interestScore);
});

