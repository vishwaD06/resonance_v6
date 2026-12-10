export type GenderOption = 'woman' | 'man' | 'non-binary';
export type RelationshipIntent = 'long-term' | 'marriage' | 'life-partner' | 'open-intentional';
export type AccountStatus = 'active' | 'paused' | 'suspended';
export type SwipeDirection = 'like' | 'pass';
export type MatchStatus = 'pending' | 'a_accepted' | 'b_accepted' | 'mutual' | 'passed';
export type ConciergeStatus = 'requested' | 'proposed' | 'confirmed';
export type InteractionEventType = 'accept' | 'pass' | 'first_message' | 'date_feedback';

export interface UserAccount {
  uid: string;
  email: string;
  displayName: string;
  role: 'member' | 'admin';
  status: AccountStatus;
  sessionMinAuthTime: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface UserSession {
  sessionId: string;
  userId: string;
  deviceLabel: string;
  persistenceMode: 'local' | 'session';
  issuedAuthTime: number;
  revoked: boolean;
  createdAt?: unknown;
  lastActiveAt?: unknown;
}

export interface InterviewTurn {
  id?: string;
  userId: string;
  turnIndex: number;
  role: 'user' | 'assistant';
  content: string;
  createdAt?: unknown;
}

export interface MatchProfile {
  userId: string;
  firstName: string;
  age: number;
  gender: GenderOption;
  city: string;
  occupation: string;
  bioSummary: string;
  communicationStyle: string;
  lifestyleRhythm: string;
  relationshipIntent: RelationshipIntent;
  coreValues: string[];
  embedding: number[];
  interviewCompleted: boolean;
  activeForMatching: boolean;
  isStarterPool: boolean;
  photoUrl?: string;
  prefMinAge?: number;
  prefMaxAge?: number;
  maxDistanceKm?: number;
  lat?: number;
  lng?: number;
  accountStatus?: AccountStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface MatchPreferences {
  userId: string;
  minAge: number;
  maxAge: number;
  preferredGenders: GenderOption[];
  maxDistanceKm: number;
  relationshipIntent: RelationshipIntent;
  dealbreakers: string[];
  updatedAt?: unknown;
}

export interface UserSwipe {
  id: string;
  swipeId: string;
  fromUserId: string;
  toUserId: string;
  direction: SwipeDirection;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface UserBlock {
  id: string;
  blockId: string;
  blockerId: string;
  blockedId: string;
  reason: string;
  createdAt?: unknown;
}

export interface PartnerSnapshot {
  firstName: string;
  age: number;
  city: string;
  occupation: string;
  bioSummary: string;
  coreValues: string[];
  photoUrl?: string;
}

export interface CuratedMatch {
  id: string;
  userAId: string;
  userBId: string;
  participants: string[];
  partnerSnapshotA: PartnerSnapshot;
  partnerSnapshotB: PartnerSnapshot;
  similarityScore: number;
  rationale: string;
  highlights: string[];
  aAccepted: boolean;
  bAccepted: boolean;
  status: MatchStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  senderId: string;
  participants: string[];
  body: string;
  createdAt?: unknown;
}

export interface ConciergeRequest {
  id: string;
  matchId: string;
  requesterId: string;
  participants: string[];
  neighborhood: string;
  vibe: string;
  availability: string;
  proposedVenue: string;
  proposedTime: string;
  conciergeNote: string;
  status: ConciergeStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface InteractionLog {
  id: string;
  matchId: string;
  userId: string;
  eventType: InteractionEventType;
  rating: number;
  notes: string;
  createdAt?: unknown;
}

export interface WaitlistEntry {
  id: string;
  name: string;
  email: string;
  city: string;
  userId?: string;
  source?: 'landing' | 'no_match_pool';
  status?: 'waiting' | 'matched';
  createdAt?: unknown;
}

export type CommunityCategory = 'sports' | 'reading' | 'games' | 'talk' | 'arts';
export type CommunityFormat = 'play' | 'meetup' | 'discussion';
export type CommunityMessageKind = 'chat' | 'activity_ping';

export interface CommunityCircle {
  id: string;
  circleId: string;
  creatorId: string;
  creatorName: string;
  title: string;
  category: CommunityCategory;
  activityFormat: CommunityFormat;
  city: string;
  scheduleNote: string;
  description: string;
  memberCount: number;
  status: 'open' | 'archived';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CommunityMember {
  id: string;
  circleId: string;
  userId: string;
  firstName: string;
  city: string;
  note: string;
  joinedAt?: unknown;
}

export interface CommunityMessage {
  id: string;
  circleId: string;
  senderId: string;
  senderName: string;
  body: string;
  kind: CommunityMessageKind;
  createdAt?: unknown;
}
