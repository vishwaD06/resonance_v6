import React, { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  Ban,
  Bell,
  CalendarCheck,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Compass,
  Copy,
  Heart,
  HeartHandshake,
  MessageSquare,
  Send,
  ShieldAlert,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { postApiJson } from '../lib/apiClient';
import { db } from '../lib/firebase';
import {
  formatFirestoreActionError,
  handleFirestoreError,
  OperationType,
  runWithTokenRetry,
} from '../lib/firestoreError';
import { compressProfilePhoto, isValidProfilePhotoDataUrl } from '../lib/imageUpload';
import {
  computeSharedInterests,
  filterAndRankCandidates,
  isEligibleAccount,
  RankedCandidate,
} from '../lib/matchingMath';
import { ProfileAvatar } from './ProfileAvatar';
import {
  ChatMessage,
  ConciergeRequest,
  CuratedMatch,
  MatchPreferences,
  MatchProfile,
  PartnerSnapshot,
  UserBlock,
  UserSwipe,
  WaitlistEntry,
} from '../types';

interface MatchViewProps {
  onGoToInterview: () => void;
  onGoToPreferences?: () => void;
}

interface CandidatePreview {
  candidate: MatchProfile;
  similarityScore: number;
  rationale: string;
  highlights: string[];
}

function toMs(ts: unknown): number {
  if (!ts || typeof ts !== 'object') return 0;
  const m = ts as { toMillis?: () => number; seconds?: number };
  if (typeof m.toMillis === 'function') return m.toMillis();
  if (typeof m.seconds === 'number') return m.seconds * 1000;
  return 0;
}

function buildPartnerSnapshot(p: MatchProfile): PartnerSnapshot {
  const clampAge = (val: number) =>
    Number.isFinite(val) ? Math.min(99, Math.max(18, Math.round(val))) : 29;
  return {
    firstName: (p.firstName || 'Member').trim().slice(0, 40),
    age: clampAge(p.age),
    city: (p.city || 'Local').trim().slice(0, 80),
    occupation: (p.occupation || 'Member').trim().slice(0, 80),
    bioSummary: (p.bioSummary || '').trim().slice(0, 1200),
    coreValues: (p.coreValues || []).slice(0, 10),
    ...(p.photoUrl ? { photoUrl: p.photoUrl } : {}),
  };
}

export function MatchView({ onGoToInterview, onGoToPreferences }: MatchViewProps) {
  const { firebaseUser, getFreshToken } = useAuth();
  const uid = firebaseUser?.uid || '';

  const [loading, setLoading] = useState(true);
  const [myProfile, setMyProfile] = useState<MatchProfile | null>(null);
  const [myPrefs, setMyPrefs] = useState<MatchPreferences | null>(null);
  const [matches, setMatches] = useState<CuratedMatch[]>([]);
  const [swipes, setSwipes] = useState<UserSwipe[]>([]);
  const [blocksOut, setBlocksOut] = useState<UserBlock[]>([]);
  const [blocksIn, setBlocksIn] = useState<UserBlock[]>([]);
  const [candidatePreview, setCandidatePreview] = useState<CandidatePreview | null>(null);
  const initialSelectedFromNav =
    typeof window !== 'undefined' ? window.sessionStorage.getItem('resonance_selected_match') : null;
  const [selectedMatchId, setSelectedMatchId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const saved = window.sessionStorage.getItem('resonance_selected_match');
    if (saved) window.sessionStorage.removeItem('resonance_selected_match');
    return saved;
  });
  const [discoveryMode, setDiscoveryMode] = useState<boolean>(() => !initialSelectedFromNav);
  const [reversePassedIds, setReversePassedIds] = useState<Set<string>>(new Set());
  const [activeTab, setActiveTab] = useState<'chat' | 'concierge' | 'feedback'>('chat');

  const [findingMatch, setFindingMatch] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [eligiblePoolCount, setEligiblePoolCount] = useState<number | null>(null);
  const [poolProfiles, setPoolProfiles] = useState<MatchProfile[]>([]);
  const [poolBreakdown, setPoolBreakdown] = useState<{
    oppositeGenderActive: number;
    likedWaiting: number;
    passedOrBlocked: number;
    outsideMyAge: number;
    outsideTheirAge: number;
  } | null>(null);
  const [matchesLoaded, setMatchesLoaded] = useState(false);
  const [waitlistDoc, setWaitlistDoc] = useState<WaitlistEntry | null>(null);
  const [leavingWaitlist, setLeavingWaitlist] = useState(false);
  const [browserPerm, setBrowserPerm] = useState<NotificationPermission>(
    typeof window !== 'undefined' && 'Notification' in window
      ? window.Notification.permission
      : 'denied',
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const autoWaitlistedRef = React.useRef(false);
  const onWaitlist = Boolean(waitlistDoc);

  // Chat state
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);
  const [copiedIntro, setCopiedIntro] = useState(false);

  // Concierge state
  const [conciergeReq, setConciergeReq] = useState<ConciergeRequest | null>(null);
  const [neighborhood, setNeighborhood] = useState('');
  const [vibe, setVibe] = useState('Quiet candlelit wine bar or tea room');
  const [availability, setAvailability] = useState('Thursday or Sunday evening');
  const [savingConcierge, setSavingConcierge] = useState(false);

  // Post-date feedback state
  const [feedbackRating, setFeedbackRating] = useState(5);
  const [feedbackNotes, setFeedbackNotes] = useState('');
  const [feedbackSubmitted, setFeedbackSubmitted] = useState(false);

  const blockedUserIds = useMemo(() => {
    const ids = new Set<string>();
    blocksOut.forEach((b) => ids.add(b.blockedId));
    blocksIn.forEach((b) => ids.add(b.blockerId));
    return ids;
  }, [blocksOut, blocksIn]);

  const swipedUserIds = useMemo(() => {
    const ids = new Set<string>();
    swipes.forEach((s) => ids.add(s.toUserId));
    return ids;
  }, [swipes]);

  const matchedUserIds = useMemo(() => {
    const ids = new Set<string>();
    matches.forEach((m) => {
      ids.add(m.userAId);
      ids.add(m.userBId);
    });
    return ids;
  }, [matches]);

  useEffect(() => {
    const handleSelectMatch = (e: Event) => {
      const detail = (e as CustomEvent<{ matchId?: string }>).detail;
      if (detail?.matchId) {
        setSelectedMatchId(detail.matchId);
        setDiscoveryMode(false);
        setActiveTab('chat');
      }
    };
    window.addEventListener('resonance:select-match', handleSelectMatch);
    return () => window.removeEventListener('resonance:select-match', handleSelectMatch);
  }, []);

  // Load user's own profile & preferences
  useEffect(() => {
    if (!uid) return;
    let active = true;

    async function loadMine() {
      try {
        const [pSnap, prefSnap] = await runWithTokenRetry(() =>
          Promise.all([
            getDoc(doc(db, 'profiles', uid)),
            getDoc(doc(db, 'preferences', uid)),
          ]),
        );
        if (active) {
          setMyProfile(pSnap.exists() ? (pSnap.data() as MatchProfile) : null);
          setMyPrefs(prefSnap.exists() ? (prefSnap.data() as MatchPreferences) : null);
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, `profiles/${uid}`);
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadMine();

    const unsubWaitlist = onSnapshot(
      doc(db, 'waitlist', `wait_${uid}`),
      (snap) => {
        if (!active) return;
        if (snap.exists()) {
          const data = snap.data() as Omit<WaitlistEntry, 'id'>;
          const activeEntry = data.status === 'matched' ? null : { id: snap.id, ...data };
          setWaitlistDoc(activeEntry);
          if (activeEntry) autoWaitlistedRef.current = true;
        } else {
          setWaitlistDoc(null);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `waitlist/wait_${uid}`),
    );

    return () => {
      active = false;
      unsubWaitlist();
    };
  }, [uid]);

  // Listen to user's matches, outgoing swipes, and bidirectional blocks
  useEffect(() => {
    if (!uid) return;
    const matchesQ = query(
      collection(db, 'matches'),
      where('participants', 'array-contains', uid),
    );
    const swipesQ = query(collection(db, 'swipes'), where('fromUserId', '==', uid));
    const blocksOutQ = query(collection(db, 'blocks'), where('blockerId', '==', uid));
    const blocksInQ = query(collection(db, 'blocks'), where('blockedId', '==', uid));

    const unsubMatches = onSnapshot(
      matchesQ,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<CuratedMatch, 'id'>) }))
          .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
        setMatches(list);
        setMatchesLoaded(true);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'matches'),
    );

    const unsubSwipes = onSnapshot(
      swipesQ,
      (snap) => {
        setSwipes(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<UserSwipe, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'swipes'),
    );

    const unsubBlocksOut = onSnapshot(
      blocksOutQ,
      (snap) => {
        setBlocksOut(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<UserBlock, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'blocks'),
    );

    const unsubBlocksIn = onSnapshot(
      blocksInQ,
      (snap) => {
        setBlocksIn(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<UserBlock, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'blocks'),
    );

    return () => {
      unsubMatches();
      unsubSwipes();
      unsubBlocksOut();
      unsubBlocksIn();
    };
  }, [uid]);

  // Keep live count of real onboarded members eligible under all deterministic rules
  useEffect(() => {
    if (!uid || !myProfile?.interviewCompleted) return;
    const poolQ = query(
      collection(db, 'profiles'),
      where('interviewCompleted', '==', true),
      where('activeForMatching', '==', true),
    );
    const unsub = onSnapshot(
      poolQ,
      (snap) => {
        const pool = snap.docs.map((d) => d.data() as MatchProfile);
        setPoolProfiles(pool);
        const ranked = filterAndRankCandidates(myProfile, myPrefs, pool, reversePassedIds, {
          blockedUserIds,
          swipedUserIds,
          matchedUserIds,
        });
        setEligiblePoolCount(ranked.length);

        void Promise.all(
          ranked.slice(0, 20).map(async (c) => {
            try {
              const revSnap = await getDoc(doc(db, 'swipes', `${c.userId}_${uid}`));
              const revData = revSnap.exists() ? (revSnap.data() as UserSwipe) : null;
              return revData?.direction === 'pass' ? c.userId : null;
            } catch {
              return null;
            }
          }),
        ).then((passedList) => {
          const found = passedList.filter((id): id is string => Boolean(id));
          if (found.length > 0) {
            setReversePassedIds((prev) => {
              const next = new Set(prev);
              let changed = false;
              for (const id of found) {
                if (!next.has(id)) {
                  next.add(id);
                  changed = true;
                }
              }
              return changed ? next : prev;
            });
          }
        });

        const myMinAge = Math.max(18, myPrefs?.minAge ?? myProfile.prefMinAge ?? 18);
        const myMaxAge = Math.min(99, myPrefs?.maxAge ?? myProfile.prefMaxAge ?? 99);
        const likedIds = new Set(swipes.filter((s) => s.direction === 'like').map((s) => s.toUserId));

        let oppositeGenderActive = 0;
        let likedWaiting = 0;
        let passedOrBlocked = 0;
        let outsideMyAge = 0;
        let outsideTheirAge = 0;

        for (const cand of pool) {
          if (cand.userId === uid || !isEligibleAccount(cand)) continue;
          const isOpp =
            (myProfile.gender === 'man' && cand.gender === 'woman') ||
            (myProfile.gender === 'woman' && cand.gender === 'man');
          if (!isOpp) continue;
          oppositeGenderActive += 1;
          if (matchedUserIds.has(cand.userId)) continue;
          if (blockedUserIds.has(cand.userId)) {
            passedOrBlocked += 1;
            continue;
          }
          if (likedIds.has(cand.userId)) {
            likedWaiting += 1;
            continue;
          }
          if (swipedUserIds.has(cand.userId)) {
            passedOrBlocked += 1;
            continue;
          }
          if (cand.age < myMinAge || cand.age > myMaxAge) {
            outsideMyAge += 1;
            continue;
          }
          const cMin = Math.max(18, cand.prefMinAge ?? 18);
          const cMax = Math.min(99, cand.prefMaxAge ?? 99);
          if (myProfile.age < cMin || myProfile.age > cMax) {
            outsideTheirAge += 1;
          }
        }

        setPoolBreakdown({
          oppositeGenderActive,
          likedWaiting,
          passedOrBlocked,
          outsideMyAge,
          outsideTheirAge,
        });
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'profiles'),
    );
    return () => unsub();
  }, [uid, myProfile, myPrefs, blockedUserIds, swipedUserIds, matchedUserIds, swipes, reversePassedIds]);

  const suggestedCandidates = useMemo<RankedCandidate[]>(() => {
    if (!myProfile?.interviewCompleted) return [];
    return filterAndRankCandidates(myProfile, myPrefs, poolProfiles, reversePassedIds, {
      blockedUserIds,
      swipedUserIds,
      matchedUserIds,
    });
  }, [
    myProfile,
    myPrefs,
    poolProfiles,
    reversePassedIds,
    blockedUserIds,
    swipedUserIds,
    matchedUserIds,
  ]);

  const allLikedEntries = useMemo(() => {
    const profileMap = new Map(poolProfiles.map((p) => [p.userId, p]));
    const matchByPartnerId = new Map<string, CuratedMatch>();
    for (const m of matches) {
      if (m.status === 'passed') continue;
      const otherId = m.userAId === uid ? m.userBId : m.userAId;
      matchByPartnerId.set(otherId, m);
    }
    return swipes
      .filter((s) => s.direction === 'like' && !blockedUserIds.has(s.toUserId))
      .sort((a, b) => toMs(b.updatedAt) - toMs(a.updatedAt))
      .map((swipe) => {
        const liveProfile = profileMap.get(swipe.toUserId) || null;
        const matchDoc = matchByPartnerId.get(swipe.toUserId) || null;
        const sharedInterests =
          myProfile && liveProfile
            ? computeSharedInterests(myProfile, liveProfile).sharedInterests
            : [];
        return {
          swipe,
          profile: liveProfile,
          matchDoc,
          sharedInterests,
        };
      });
  }, [swipes, poolProfiles, matches, uid, blockedUserIds, myProfile]);

  const visibleMatches = useMemo(() => {
    return matches.filter((m) => {
      if (m.status === 'passed') return false;
      const otherId = m.userAId === uid ? m.userBId : m.userAId;
      return !blockedUserIds.has(otherId);
    });
  }, [matches, uid, blockedUserIds]);

  const activeMatch = !discoveryMode
    ? visibleMatches.find((m) => m.id === selectedMatchId) ?? visibleMatches[0] ?? null
    : null;

  const activeMatchId = activeMatch?.id || null;
  const isUserA = activeMatch ? activeMatch.userAId === uid : true;
  const partnerId = activeMatch ? (isUserA ? activeMatch.userBId : activeMatch.userAId) : '';
  const partnerSnapshot: PartnerSnapshot | null = activeMatch
    ? isUserA
      ? activeMatch.partnerSnapshotB
      : activeMatch.partnerSnapshotA
    : null;
  const partnerPhotoUrl =
    poolProfiles.find((p) => p.userId === partnerId)?.photoUrl || partnerSnapshot?.photoUrl;
  const iHaveAccepted = activeMatch
    ? isUserA
      ? activeMatch.aAccepted
      : activeMatch.bAccepted
    : false;

  const handleUploadMyPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !uid) return;
    setError(null);
    setNotice(null);
    setUploadingPhoto(true);
    try {
      const compressed = await compressProfilePhoto(file);
      await runWithTokenRetry(() =>
        updateDoc(doc(db, 'profiles', uid), {
          photoUrl: compressed,
          updatedAt: serverTimestamp(),
        }),
      );
      setMyProfile((prev) => (prev ? { ...prev, photoUrl: compressed } : prev));
      setNotice('Dating profile photo added! Matches can now see your portrait when matching.');
    } catch (err) {
      setError(
        err instanceof Error && !('code' in err)
          ? err.message
          : formatFirestoreActionError(
              err,
              OperationType.UPDATE,
              `profiles/${uid}`,
              'Unable to save profile photo right now.',
            ),
      );
    } finally {
      setUploadingPhoto(false);
    }
  };

  const queueProfileToWaitlist = React.useCallback(
    async (profile: MatchProfile): Promise<boolean> => {
      if (!uid) return false;
      const safeName = (profile.firstName || 'Member').trim().slice(0, 80) || 'Member';
      const safeEmail =
        (firebaseUser?.email || '').trim().slice(0, 254) || 'member@resonance.local';
      const safeCity = (profile.city || 'Local').trim().slice(0, 80) || 'Local';
      try {
        await runWithTokenRetry(() =>
          setDoc(doc(db, 'waitlist', `wait_${uid}`), {
            name: safeName,
            email: safeEmail,
            city: safeCity,
            userId: uid,
            source: 'no_match_pool',
            status: 'waiting',
            createdAt: serverTimestamp(),
          }),
        );
        autoWaitlistedRef.current = true;
        return true;
      } catch {
        return false;
      }
    },
    [uid, firebaseUser?.email],
  );

  // Automatically place active unmatched profiles on the Waiting List when 0 eligible candidates exist
  useEffect(() => {
    if (
      !uid ||
      !matchesLoaded ||
      visibleMatches.length > 0 ||
      candidatePreview ||
      !myProfile?.interviewCompleted ||
      !isEligibleAccount(myProfile) ||
      eligiblePoolCount !== 0 ||
      onWaitlist ||
      autoWaitlistedRef.current
    ) {
      return;
    }
    autoWaitlistedRef.current = true;
    void queueProfileToWaitlist(myProfile);
  }, [
    uid,
    matchesLoaded,
    visibleMatches.length,
    candidatePreview,
    myProfile,
    eligiblePoolCount,
    onWaitlist,
    queueProfileToWaitlist,
  ]);

  // Listen to messages & concierge when mutual
  useEffect(() => {
    if (!uid || !activeMatchId || activeMatch?.status !== 'mutual') {
      setMessages([]);
      setConciergeReq(null);
      return;
    }

    const msgQ = query(
      collection(db, 'matches', activeMatchId, 'messages'),
      where('participants', 'array-contains', uid),
    );
    const unsubMsgs = onSnapshot(
      msgQ,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<ChatMessage, 'id'>) }))
          .sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));
        setMessages(list);
      },
      (err) =>
        handleFirestoreError(err, OperationType.LIST, `matches/${activeMatchId}/messages`),
    );

    const concQ = query(
      collection(db, 'conciergeRequests'),
      where('participants', 'array-contains', uid),
    );
    const unsubConc = onSnapshot(
      concQ,
      (snap) => {
        const found = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<ConciergeRequest, 'id'>) }))
          .find((c) => c.matchId === activeMatchId);
        setConciergeReq(found || null);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'conciergeRequests'),
    );

    return () => {
      unsubMsgs();
      unsubConc();
    };
  }, [uid, activeMatchId, activeMatch?.status]);

  const handleFindMatch = async () => {
    if (!myProfile) return;
    setError(null);
    setNotice(null);

    if (!isEligibleAccount(myProfile)) {
      setError(
        'Your account is currently paused or ineligible for matching. Re-activate it in Preferences first.',
      );
      return;
    }
    if (myProfile.gender !== 'man' && myProfile.gender !== 'woman') {
      setError('Update your profile gender to Male or Female in the Interview section to match.');
      return;
    }

    setFindingMatch(true);
    try {
      const poolSnap = await runWithTokenRetry(() =>
        getDocs(
          query(
            collection(db, 'profiles'),
            where('interviewCompleted', '==', true),
            where('activeForMatching', '==', true),
          ),
        ),
      );
      const pool = poolSnap.docs.map((d) => d.data() as MatchProfile);
      const initialShortlist = filterAndRankCandidates(myProfile, myPrefs, pool, new Set(), {
        blockedUserIds,
        swipedUserIds,
        matchedUserIds,
      });

      // Also skip any candidate who has already swiped left (rejected) on the current user
      const reverseChecks = await Promise.all(
        initialShortlist.map(async (c) => {
          try {
            const revSnap = await getDoc(doc(db, 'swipes', `${c.userId}_${uid}`));
            const revData = revSnap.exists() ? (revSnap.data() as UserSwipe) : null;
            return revData?.direction === 'pass' ? null : c;
          } catch {
            return c;
          }
        }),
      );

      const shortlist = reverseChecks.filter(
        (c): c is RankedCandidate => c !== null,
      );
      setEligiblePoolCount(shortlist.length);

      if (shortlist.length === 0) {
        setCandidatePreview(null);
        const queued = await queueProfileToWaitlist(myProfile);
        setError(null);
        setNotice(
          queued
            ? 'No eligible match is available right now. Your profile has been added to the Waiting List so you can be matched as soon as someone compatible joins.'
            : 'No eligible new members match your compatibility rules (Male ↔ Female, 18+, mutual age range, active account, unblocked, unswiped) right now.',
        );
        return;
      }

      const token = await getFreshToken();
      if (!token) throw new Error('Authentication session unavailable.');

      const ranked = await postApiJson<{
        selectedUserId: string;
        similarityScore: number;
        rationale: string;
        highlights: string[];
      }>(
        '/api/matching/rerank',
        token,
        {
          memberProfile: {
            firstName: myProfile.firstName,
            age: myProfile.age,
            city: myProfile.city,
            bioSummary: myProfile.bioSummary,
            communicationStyle: myProfile.communicationStyle,
            lifestyleRhythm: myProfile.lifestyleRhythm,
            relationshipIntent: myProfile.relationshipIntent,
            coreValues: myProfile.coreValues,
          },
          memberPreferences: myPrefs || {},
          candidates: shortlist.map((c) => ({
            userId: c.userId,
            firstName: c.firstName,
            age: c.age,
            city: c.city,
            occupation: c.occupation,
            bioSummary: c.bioSummary,
            communicationStyle: c.communicationStyle,
            lifestyleRhythm: c.lifestyleRhythm,
            relationshipIntent: c.relationshipIntent,
            coreValues: c.coreValues,
            similarityScore: c.similarityScore,
          })),
        },
        {
          timeoutMs: 45000,
          fallbackError: 'Matching engine could not complete re-ranking.',
        },
      );

      const chosen =
        shortlist.find((c) => c.userId === ranked.selectedUserId) ?? shortlist[0];

      const clampedScore = Number.isFinite(ranked.similarityScore)
        ? Math.max(-1, Math.min(1, ranked.similarityScore))
        : chosen.similarityScore;
      const safeRationale =
        String(ranked.rationale || '').trim().slice(0, 1500) ||
        'Shared values and aligned communication rhythms surfaced a strong match.';
      const safeHighlights = (Array.isArray(ranked.highlights) ? ranked.highlights : [])
        .map((h) => String(h || '').trim().slice(0, 240))
        .filter(Boolean)
        .slice(0, 6);

      setCandidatePreview({
        candidate: chosen,
        similarityScore: clampedScore,
        rationale: safeRationale,
        highlights: safeHighlights,
      });
    } catch (err) {
      setError(
        formatFirestoreActionError(
          err,
          OperationType.GET,
          'profiles',
          'Unable to evaluate candidates right now.',
        ),
      );
    } finally {
      setFindingMatch(false);
    }
  };

  const handleLikeCandidate = async (directTarget?: {
    candidate: MatchProfile;
    similarityScore?: number;
    rationale?: string;
    highlights?: string[];
    sharedInterests?: string[];
  }) => {
    const chosenTarget = directTarget ?? candidatePreview;
    if (!myProfile || !chosenTarget || actionBusy) return;
    setActionBusy(true);
    setError(null);
    setNotice(null);

    const candidate = chosenTarget.candidate;
    const computed = computeSharedInterests(myProfile, candidate);
    const sharedList = directTarget?.sharedInterests?.length
      ? directTarget.sharedInterests
      : computed.sharedInterests;
    const similarityScore = Number.isFinite(chosenTarget.similarityScore)
      ? Math.max(-1, Math.min(1, Number(chosenTarget.similarityScore)))
      : 0.78;
    const rationale =
      chosenTarget.rationale?.trim() ||
      (sharedList.length > 0
        ? `${myProfile.firstName} and ${candidate.firstName} share aligned interests (${sharedList.slice(0, 3).join(', ')}).`
        : `${myProfile.firstName} and ${candidate.firstName} connected from curated discovery.`);
    const highlights =
      chosenTarget.highlights && chosenTarget.highlights.length > 0
        ? chosenTarget.highlights.slice(0, 6)
        : (sharedList.length > 0 ? sharedList.slice(0, 4) : [`${candidate.city} connection`]);

    const mySwipeId = `${uid}_${candidate.userId}`;
    const [userAId, userBId] = [uid, candidate.userId].sort();
    const matchId = `match_${userAId}_${userBId}`;

    try {
      await runWithTokenRetry(() =>
        setDoc(doc(db, 'swipes', mySwipeId), {
          swipeId: mySwipeId,
          fromUserId: uid,
          toUserId: candidate.userId,
          direction: 'like',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      const existingMatchSnap = await runWithTokenRetry(() =>
        getDoc(doc(db, 'matches', matchId)),
      );

      if (!existingMatchSnap.exists()) {
        const profileA = userAId === uid ? myProfile : candidate;
        const profileB = userBId === uid ? myProfile : candidate;

        await runWithTokenRetry(() =>
          setDoc(doc(db, 'matches', matchId), {
            userAId,
            userBId,
            participants: [userAId, userBId],
            partnerSnapshotA: buildPartnerSnapshot(profileA),
            partnerSnapshotB: buildPartnerSnapshot(profileB),
            similarityScore,
            rationale: rationale.slice(0, 1500),
            highlights,
            aAccepted: true,
            bAccepted: true,
            status: 'mutual',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
        );
      }

      await deleteDoc(doc(db, 'waitlist', `wait_${uid}`)).catch(() => {});
      setWaitlistDoc(null);
      if (candidatePreview?.candidate.userId === candidate.userId) {
        setCandidatePreview(null);
      }
      setSelectedMatchId(matchId);
      setDiscoveryMode(false);
      setActiveTab('chat');
      setNotice(`Right-swiped ${candidate.firstName}! Private chat is now unlocked.`);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setError(
        formatFirestoreActionError(
          err,
          OperationType.WRITE,
          `matches/${matchId}`,
          'Unable to unlock match chat right now.',
        ),
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleOpenChatFromLiked = async (
    swipe: UserSwipe,
    targetProfile: MatchProfile | null,
    existingMatchDoc?: CuratedMatch | null,
  ) => {
    if (!myProfile || actionBusy) return;
    if (existingMatchDoc) {
      setSelectedMatchId(existingMatchDoc.id);
      setDiscoveryMode(false);
      setActiveTab('chat');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (!targetProfile) return;

    setActionBusy(true);
    setError(null);
    setNotice(null);

    const [userAId, userBId] = [uid, targetProfile.userId].sort();
    const matchId = `match_${userAId}_${userBId}`;
    const profileA = userAId === uid ? myProfile : targetProfile;
    const profileB = userBId === uid ? myProfile : targetProfile;
    const { sharedInterests } = computeSharedInterests(myProfile, targetProfile);

    try {
      const existingSnap = await runWithTokenRetry(() => getDoc(doc(db, 'matches', matchId)));
      if (!existingSnap.exists()) {
        await runWithTokenRetry(() =>
          setDoc(doc(db, 'matches', matchId), {
            userAId,
            userBId,
            participants: [userAId, userBId],
            partnerSnapshotA: buildPartnerSnapshot(profileA),
            partnerSnapshotB: buildPartnerSnapshot(profileB),
            similarityScore: 0.78,
            rationale: `${myProfile.firstName} and ${targetProfile.firstName} connected via right-swipe liking.`,
            highlights:
              sharedInterests.length > 0
                ? sharedInterests.slice(0, 4)
                : ['Right-swipe chat unlocked', `${targetProfile.city} connection`],
            aAccepted: true,
            bAccepted: true,
            status: 'mutual',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
        );
      }
      await deleteDoc(doc(db, 'waitlist', `wait_${uid}`)).catch(() => {});
      setWaitlistDoc(null);
      setSelectedMatchId(matchId);
      setDiscoveryMode(false);
      setActiveTab('chat');
      setNotice(`Private chat with ${targetProfile.firstName} is ready.`);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setError(
        formatFirestoreActionError(
          err,
          OperationType.WRITE,
          `swipes/${swipe.swipeId}`,
          'Unable to open chat right now.',
        ),
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handlePassCandidate = async (directCandidate?: MatchProfile) => {
    const candidate = directCandidate ?? candidatePreview?.candidate;
    if (!candidate || actionBusy) return;
    setActionBusy(true);
    setError(null);
    setNotice(null);

    const mySwipeId = `${uid}_${candidate.userId}`;
    try {
      await runWithTokenRetry(() =>
        setDoc(doc(db, 'swipes', mySwipeId), {
          swipeId: mySwipeId,
          fromUserId: uid,
          toUserId: candidate.userId,
          direction: 'pass',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      if (candidatePreview?.candidate.userId === candidate.userId) {
        setCandidatePreview(null);
      }
      setNotice(`Passed on ${candidate.firstName}. They won't be shown again.`);
    } catch (err) {
      setError(
        formatFirestoreActionError(
          err,
          OperationType.WRITE,
          `swipes/${mySwipeId}`,
          'Unable to pass candidate right now.',
        ),
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleWithdrawLike = async (
    swipe: UserSwipe,
    labelName: string,
    existingMatchDoc?: CuratedMatch | null,
  ) => {
    if (actionBusy) return;
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      await runWithTokenRetry(async () => {
        await updateDoc(doc(db, 'swipes', swipe.swipeId), {
          direction: 'pass',
          updatedAt: serverTimestamp(),
        });
        if (existingMatchDoc && existingMatchDoc.status !== 'passed') {
          await updateDoc(doc(db, 'matches', existingMatchDoc.id), {
            status: 'passed',
            updatedAt: serverTimestamp(),
          });
        }
      });
      if (selectedMatchId === existingMatchDoc?.id) {
        setSelectedMatchId(null);
      }
      setNotice(`Removed ${labelName} from your liked profiles.`);
    } catch (err) {
      setError(
        formatFirestoreActionError(
          err,
          OperationType.UPDATE,
          `swipes/${swipe.swipeId}`,
          'Unable to update swipe status right now.',
        ),
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleBlockUser = async (targetUserId: string, existingMatchId?: string) => {
    if (!targetUserId || actionBusy) return;
    setActionBusy(true);
    setError(null);
    setNotice(null);

    const blockId = `${uid}_${targetUserId}`;
    try {
      await runWithTokenRetry(async () => {
        await setDoc(doc(db, 'blocks', blockId), {
          blockId,
          blockerId: uid,
          blockedId: targetUserId,
          reason: 'Blocked by user from matching view',
          createdAt: serverTimestamp(),
        });

        if (existingMatchId) {
          await updateDoc(doc(db, 'matches', existingMatchId), {
            status: 'passed',
            updatedAt: serverTimestamp(),
          });
        }
      });

      setCandidatePreview(null);
      setNotice('User blocked. You will never be shown each other again.');
    } catch (err) {
      setError(
        formatFirestoreActionError(
          err,
          OperationType.WRITE,
          `blocks/${blockId}`,
          'Unable to block user right now.',
        ),
      );
    } finally {
      setActionBusy(false);
    }
  };

  const logInteraction = async (
    matchId: string,
    eventType: 'accept' | 'pass' | 'first_message' | 'date_feedback',
    rating: number,
    notes: string,
  ) => {
    const intId = `int_${crypto.randomUUID().replace(/-/g, '')}`;
    try {
      await setDoc(doc(db, 'interactions', intId), {
        matchId,
        userId: uid,
        eventType,
        rating,
        notes: notes.slice(0, 1000),
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `interactions/${intId}`);
    }
  };

  const handleAcceptMatch = async () => {
    if (!activeMatch) return;
    setActionBusy(true);
    setError(null);
    try {
      const nextA = isUserA ? true : activeMatch.aAccepted;
      const nextB = isUserA ? activeMatch.bAccepted : true;
      const nextStatus =
        nextA && nextB ? 'mutual' : isUserA ? 'a_accepted' : 'b_accepted';

      await updateDoc(doc(db, 'matches', activeMatch.id), {
        ...(isUserA ? { aAccepted: true } : { bAccepted: true }),
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
      await logInteraction(activeMatch.id, 'accept', 5, 'Accepted curated introduction');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `matches/${activeMatch.id}`);
    } finally {
      setActionBusy(false);
    }
  };

  const handlePassMatch = async () => {
    if (!activeMatch) return;
    setActionBusy(true);
    setError(null);
    try {
      await updateDoc(doc(db, 'matches', activeMatch.id), {
        status: 'passed',
        updatedAt: serverTimestamp(),
      });
      await logInteraction(activeMatch.id, 'pass', 2, 'Passed on curated match');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `matches/${activeMatch.id}`);
    } finally {
      setActionBusy(false);
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeMatch || !chatInput.trim() || sendingMsg) return;
    const body = chatInput.trim().slice(0, 2000);
    setSendingMsg(true);
    setChatInput('');
    const msgId = `msg_${crypto.randomUUID().replace(/-/g, '')}`;
    try {
      await setDoc(doc(db, 'matches', activeMatch.id, 'messages', msgId), {
        matchId: activeMatch.id,
        senderId: uid,
        participants: activeMatch.participants,
        body,
        createdAt: serverTimestamp(),
      });
      if (messages.length === 0) {
        await logInteraction(activeMatch.id, 'first_message', 5, 'Sent opening message');
      }
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.CREATE,
        `matches/${activeMatch.id}/messages/${msgId}`,
      );
    } finally {
      setSendingMsg(false);
    }
  };

  const handleRequestConcierge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeMatch || !neighborhood.trim()) return;
    setSavingConcierge(true);
    const reqId = `conc_${crypto.randomUUID().replace(/-/g, '')}`;
    try {
      await setDoc(doc(db, 'conciergeRequests', reqId), {
        matchId: activeMatch.id,
        requesterId: uid,
        participants: activeMatch.participants,
        neighborhood: neighborhood.trim().slice(0, 100),
        vibe: vibe.trim().slice(0, 120),
        availability: availability.trim().slice(0, 240),
        proposedVenue: '',
        proposedTime: '',
        conciergeNote: '',
        status: 'requested',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `conciergeRequests/${reqId}`);
    } finally {
      setSavingConcierge(false);
    }
  };

  const handleConfirmConciergeDate = async () => {
    if (!conciergeReq) return;
    setSavingConcierge(true);
    try {
      await updateDoc(doc(db, 'conciergeRequests', conciergeReq.id), {
        status: 'confirmed',
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `conciergeRequests/${conciergeReq.id}`);
    } finally {
      setSavingConcierge(false);
    }
  };

  const handleSubmitFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeMatch) return;
    await logInteraction(activeMatch.id, 'date_feedback', feedbackRating, feedbackNotes);
    setFeedbackSubmitted(true);
  };

  const handleCopyEmailIntro = () => {
    if (!activeMatch || !partnerSnapshot || !myProfile) return;
    const text = `Subject: Resonance Introduction — ${myProfile.firstName} & ${partnerSnapshot.firstName}\n\nWhy you matched:\n${activeMatch.rationale}\n\nHighlights:\n- ${activeMatch.highlights.join('\n- ')}`;
    void navigator.clipboard.writeText(text);
    setCopiedIntro(true);
    setTimeout(() => setCopiedIntro(false), 2500);
  };

  if (loading) {
    return (
      <div className="min-h-[calc(100vh-5rem)] bg-white py-14 px-6">
        <div className="max-w-5xl mx-auto h-64 rounded-2xl bg-[#b7c6c2] border-2 border-black animate-pulse" />
      </div>
    );
  }

  if (!myProfile?.interviewCompleted) {
    return (
      <div className="min-h-[calc(100vh-5rem)] bg-white py-16 px-6">
        <div className="max-w-3xl mx-auto bg-[#ffe17c] border-2 border-black nb-shadow-lg rounded-2xl p-8">
          <p className="font-mono text-xs font-bold uppercase text-black/70 mb-2">
            Onboarding Required
          </p>
          <h1 className="font-display text-3xl font-extrabold tracking-tight text-black mb-3">
            Complete your interview before unlocking matches
          </h1>
          <p className="text-sm font-medium text-black/80 leading-relaxed mb-6">
            Resonance builds every introduction from your conversational portrait and semantic
            vector—never from guesswork.
          </p>
          <button
            type="button"
            onClick={onGoToInterview}
            className="nb-btn-primary px-6 py-3 text-sm font-bold cursor-pointer"
          >
            Go to Interview
          </button>
        </div>
      </div>
    );
  }

  if (!isValidProfilePhotoDataUrl(myProfile.photoUrl)) {
    return (
      <div className="min-h-[calc(100vh-5rem)] bg-white py-16 px-6">
        <div className="max-w-3xl mx-auto bg-[#ffe17c] border-2 border-black nb-shadow-lg rounded-2xl p-8">
          <div className="flex flex-col sm:flex-row sm:items-center gap-6 mb-6">
            <ProfileAvatar
              name={myProfile.firstName}
              photoUrl={myProfile.photoUrl}
              sizeClass="w-24 h-24"
              textClass="text-3xl"
            />
            <div>
              <p className="font-mono text-xs font-bold uppercase text-black/70 mb-1.5">
                Profile Picture Required
              </p>
              <h1 className="font-display text-3xl font-extrabold tracking-tight text-black mb-2">
                Add a dating profile photo to unlock matches
              </h1>
              <p className="text-sm font-medium text-black/80 leading-relaxed">
                A profile picture is mandatory to complete your dating profile and view matches.
                It is visible only in 1-to-1 matching and never appears in Community Circles.
              </p>
            </div>
          </div>

          {error && (
            <div className="mb-5 p-3.5 rounded-xl bg-white border-2 border-black text-xs font-bold text-[#B91C1C]">
              {error}
            </div>
          )}

          <label className="nb-btn-primary inline-flex items-center justify-center gap-2 px-6 py-3 text-sm font-bold cursor-pointer">
            <Camera className="w-4 h-4" />
            <span>{uploadingPhoto ? 'Compressing & Saving...' : 'Upload Required Profile Photo'}</span>
            <input
              type="file"
              accept="image/*"
              disabled={uploadingPhoto}
              onChange={handleUploadMyPhoto}
              className="sr-only"
            />
          </label>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[calc(100vh-5rem)] bg-white py-12 px-6">
      <div className="max-w-5xl mx-auto">
        <div className="mb-8 border-b-2 border-black pb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="font-mono text-xs font-bold uppercase text-black/70 mb-2">
              03 · Mutual Curated Matching
            </p>
            <h1 className="font-display text-4xl font-extrabold tracking-tighter text-black">
              Your Curated Match
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {onWaitlist && !activeMatch && (
              <span className="px-4 py-1.5 bg-[#b7c6c2] border-2 border-black nb-shadow-sm rounded-xl text-xs font-mono font-bold text-black">
                On Waiting List
              </span>
            )}
            <span className="px-4 py-1.5 bg-[#ffe17c] border-2 border-black nb-shadow-sm rounded-xl text-xs font-mono font-bold text-black tabular-nums">
              {matches.filter((m) => m.status === 'mutual').length} mutual match
              {matches.filter((m) => m.status === 'mutual').length === 1 ? '' : 'es'}
            </span>
          </div>
        </div>

        {error && (
          <div className="mb-6 p-4 rounded-xl bg-white border-2 border-black nb-shadow-sm text-xs font-bold text-[#B91C1C]">
            {error}
          </div>
        )}

        {notice && (
          <div className="mb-6 p-4 rounded-xl bg-[#b7c6c2] border-2 border-black nb-shadow-sm text-xs font-bold text-black flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{notice}</span>
          </div>
        )}

        {(visibleMatches.length > 0 || suggestedCandidates.length > 0) && (
          <div className="mb-8 p-4 bg-[#171e19] border-2 border-black nb-shadow-sm rounded-2xl flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setDiscoveryMode(true);
                  setError(null);
                }}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border-2 text-xs font-bold transition-all cursor-pointer ${
                  discoveryMode || !activeMatch
                    ? 'bg-[#ffe17c] text-black border-[#ffe17c]'
                    : 'bg-[#b7c6c2] text-black border-black hover:bg-[#ffe17c]'
                }`}
              >
                <Compass className="w-3.5 h-3.5" />
                <span>Suggested Profiles ({suggestedCandidates.length})</span>
              </button>

              {visibleMatches.length > 0 && (
                <>
                  <span className="font-mono text-[11px] font-bold uppercase text-[#ffe17c] ml-1">
                    Chats ({visibleMatches.length}):
                  </span>
                  {visibleMatches.map((m) => {
                    const mIsUserA = m.userAId === uid;
                    const otherUid = mIsUserA ? m.userBId : m.userAId;
                    const snap = mIsUserA ? m.partnerSnapshotB : m.partnerSnapshotA;
                    const otherPhoto =
                      poolProfiles.find((p) => p.userId === otherUid)?.photoUrl || snap.photoUrl;
                    const selected = !discoveryMode && activeMatch?.id === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setSelectedMatchId(m.id);
                          setDiscoveryMode(false);
                          setActiveTab('chat');
                        }}
                        className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border-2 text-xs font-bold transition-all cursor-pointer ${
                          selected
                            ? 'bg-[#ffe17c] text-black border-[#ffe17c]'
                            : 'bg-white text-black border-black hover:bg-[#b7c6c2]'
                        }`}
                      >
                        <ProfileAvatar
                          name={snap.firstName}
                          photoUrl={otherPhoto}
                          sizeClass="w-6 h-6"
                          textClass="text-[10px]"
                        />
                        <span>{snap.firstName}</span>
                      </button>
                    );
                  })}
                </>
              )}
            </div>

            {suggestedCandidates.length > 0 && (
              <button
                type="button"
                disabled={findingMatch}
                onClick={handleFindMatch}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border-2 border-black bg-white text-black hover:bg-[#ffe17c] text-xs font-bold cursor-pointer disabled:opacity-60"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{findingMatch ? 'Analyzing...' : 'AI Top Match Spotlight'}</span>
              </button>
            )}
          </div>
        )}

        {!activeMatch ? (
          <div className="space-y-8">
            {candidatePreview && (
              <motion.div
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
                className="bg-[#ffe17c] border-2 border-black nb-shadow-lg rounded-2xl p-8"
              >
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-6 pb-6 border-b-2 border-black">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-5">
                    <ProfileAvatar
                      name={candidatePreview.candidate.firstName}
                      photoUrl={candidatePreview.candidate.photoUrl}
                      sizeClass="w-28 h-28 sm:w-32 sm:h-32"
                      textClass="text-4xl"
                    />
                    <div>
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 bg-black text-[#ffe17c] rounded-md font-mono text-[10px] font-bold uppercase mb-2">
                        <Sparkles className="w-3 h-3" />
                        <span>AI Top Match Spotlight</span>
                      </span>
                      <p className="font-mono text-xs font-bold text-black/80 mb-1.5">
                        <span>{candidatePreview.candidate.city}</span>
                        <span aria-hidden="true"> · </span>
                        <span className="tabular-nums">Age {candidatePreview.candidate.age}</span>
                        <span aria-hidden="true"> · </span>
                        <span>{candidatePreview.candidate.occupation || 'Member'}</span>
                      </p>
                      <h2 className="font-display text-4xl font-extrabold tracking-tight text-black">
                        {candidatePreview.candidate.firstName}
                      </h2>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => handleBlockUser(candidatePreview.candidate.userId)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white border-2 border-black nb-shadow-sm rounded-xl text-xs font-bold text-[#B91C1C] hover:bg-black hover:text-white transition-colors cursor-pointer self-start"
                  >
                    <Ban className="w-3.5 h-3.5" />
                    <span>Block Profile</span>
                  </button>
                </div>

                <div className="grid md:grid-cols-12 gap-8 pt-6">
                  <div className="md:col-span-7 space-y-5">
                    <div className="bg-white border-2 border-black nb-shadow-sm rounded-xl p-5">
                      <p className="font-mono text-xs font-bold uppercase text-black/70 mb-2">
                        Why You Could Match
                      </p>
                      <p className="text-base font-medium text-black leading-relaxed">
                        {candidatePreview.rationale}
                      </p>
                    </div>

                    <div className="bg-white border-2 border-black nb-shadow-sm rounded-xl p-5">
                      <p className="font-mono text-xs font-bold uppercase text-black/70 mb-2">
                        About {candidatePreview.candidate.firstName}
                      </p>
                      <p className="text-sm font-medium text-black/85 leading-relaxed">
                        {candidatePreview.candidate.bioSummary}
                      </p>
                    </div>
                  </div>

                  <div className="md:col-span-5 space-y-5">
                    <div className="bg-[#b7c6c2] border-2 border-black nb-shadow-sm rounded-xl p-5">
                      <p className="font-mono text-xs font-bold uppercase text-black/75 mb-3">
                        Alignment Notes
                      </p>
                      <ul className="space-y-2.5 text-sm font-bold text-black">
                        {candidatePreview.highlights.map((h, i) => (
                          <li key={i} className="leading-snug">
                            0{i + 1}. {h}
                          </li>
                        ))}
                      </ul>
                      <p className="mt-4 pt-3 border-t-2 border-black text-xs font-bold text-black/85">
                        Core values: {candidatePreview.candidate.coreValues.join(' · ')}
                      </p>
                    </div>

                    <div className="flex gap-3">
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleLikeCandidate()}
                        className="nb-btn-primary flex-1 inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-bold disabled:opacity-60 cursor-pointer"
                      >
                        <Heart className="w-4 h-4" />
                        <span>Like (Swipe Right)</span>
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handlePassCandidate()}
                        className="nb-btn-secondary inline-flex items-center justify-center gap-1.5 px-4 py-3 text-sm font-bold disabled:opacity-60 cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                        <span>Pass</span>
                      </button>
                    </div>

                    <p className="text-[11px] font-bold text-black/75">
                      Swiping right unlocks private chat immediately with {candidatePreview.candidate.firstName}.
                      Passed and blocked profiles never appear again.
                    </p>
                  </div>
                </div>
              </motion.div>
            )}

            {onWaitlist && waitlistDoc && suggestedCandidates.length === 0 && (
              <div className="border-2 border-black nb-shadow-sm rounded-2xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-5 bg-[#b7c6c2]">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Clock className="w-4 h-4 text-black shrink-0" />
                    <span className="font-mono text-xs font-bold uppercase text-black">
                      Waiting List Status · Active
                    </span>
                  </div>
                  <p className="text-sm font-extrabold text-black">
                    {waitlistDoc.name} · {waitlistDoc.city}
                  </p>
                  <p className="text-xs font-medium text-black/80 max-w-2xl leading-relaxed">
                    No compatible unswiped profile is available right now. Whenever a matching member joins, you will be alerted in the top Notification Bell and here on Matches.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  {typeof window !== 'undefined' &&
                    'Notification' in window &&
                    browserPerm !== 'granted' && (
                      <button
                        type="button"
                        onClick={async () => {
                          const perm = await window.Notification.requestPermission();
                          setBrowserPerm(perm);
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-black text-[#ffe17c] border-2 border-black rounded-xl text-xs font-bold cursor-pointer"
                      >
                        <Bell className="w-3.5 h-3.5" />
                        <span>Enable Browser Alerts</span>
                      </button>
                    )}
                  {browserPerm === 'granted' && (
                    <span className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border-2 border-black rounded-xl text-xs font-bold text-[#1E6B4B]">
                      <Bell className="w-3.5 h-3.5" />
                      <span>Browser Alerts On</span>
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={leavingWaitlist}
                    onClick={async () => {
                      setLeavingWaitlist(true);
                      try {
                        await deleteDoc(doc(db, 'waitlist', `wait_${uid}`));
                        setWaitlistDoc(null);
                        setNotice('Removed your profile from the Waiting List.');
                      } catch (err) {
                        setError(
                          formatFirestoreActionError(
                            err,
                            OperationType.DELETE,
                            `waitlist/wait_${uid}`,
                            'Unable to leave Waiting List right now.',
                          ),
                        );
                      } finally {
                        setLeavingWaitlist(false);
                      }
                    }}
                    className="px-3.5 py-2 bg-white border-2 border-black rounded-xl text-xs font-bold text-black hover:bg-black hover:text-white transition-colors cursor-pointer disabled:opacity-60"
                  >
                    {leavingWaitlist ? 'Removing...' : 'Leave Waiting List'}
                  </button>
                </div>
              </div>
            )}

            {suggestedCandidates.length > 0 ? (
              <section className="space-y-5">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <p className="font-mono text-xs font-bold uppercase text-black/70 mb-1">
                      Ranked by Matched Interests &amp; Compatibility
                    </p>
                    <h2 className="font-display text-3xl font-extrabold tracking-tight text-black">
                      Suggested Profiles for You ({suggestedCandidates.length})
                    </h2>
                  </div>
                  <span className="px-3.5 py-1.5 bg-[#ffe17c] border-2 border-black nb-shadow-sm rounded-xl text-xs font-mono font-bold text-black">
                    Swipe Right to Unlock Chat
                  </span>
                </div>

                <div className="grid md:grid-cols-2 gap-6">
                  {suggestedCandidates.map((cand, index) => {
                    const matchPct = Math.min(99, Math.max(55, Math.round(cand.interestScore * 100)));
                    const isTopSuggestion = index === 0;
                    return (
                      <motion.div
                        key={cand.userId}
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ duration: 0.25, delay: Math.min(index * 0.04, 0.2) }}
                        className={`border-2 border-black nb-shadow-lg rounded-2xl p-6 flex flex-col justify-between gap-5 ${
                          isTopSuggestion ? 'bg-[#ffe17c]' : 'bg-white'
                        }`}
                      >
                        <div className="space-y-4">
                          <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b-2 border-black/20">
                            <div className="flex items-center gap-4">
                              <ProfileAvatar
                                name={cand.firstName}
                                photoUrl={cand.photoUrl}
                                sizeClass="w-20 h-20"
                                textClass="text-2xl"
                              />
                              <div>
                                <div className="flex flex-wrap items-center gap-1.5 mb-1">
                                  {isTopSuggestion && (
                                    <span className="px-2 py-0.5 bg-black text-[#ffe17c] rounded-md font-mono text-[10px] font-bold uppercase">
                                      Top Interest Match
                                    </span>
                                  )}
                                  <span className="px-2 py-0.5 bg-[#b7c6c2] border border-black rounded-md font-mono text-[10px] font-bold text-black tabular-nums">
                                    {matchPct}% Fit
                                  </span>
                                </div>
                                <h3 className="font-display text-2xl font-extrabold text-black">
                                  {cand.firstName}, <span className="tabular-nums">{cand.age}</span>
                                </h3>
                                <p className="font-mono text-xs font-bold text-black/75">
                                  {cand.city}
                                  {cand.occupation ? ` · ${cand.occupation}` : ''}
                                </p>
                              </div>
                            </div>

                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() => handleBlockUser(cand.userId)}
                              title={`Block ${cand.firstName}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border-2 border-black rounded-lg text-[11px] font-bold text-[#B91C1C] hover:bg-black hover:text-white transition-colors cursor-pointer"
                            >
                              <Ban className="w-3 h-3" />
                              <span>Block</span>
                            </button>
                          </div>

                          {cand.sharedInterests.length > 0 && (
                            <div className="bg-white border-2 border-black rounded-xl p-3.5">
                              <p className="font-mono text-[10px] font-bold uppercase text-black/70 mb-2">
                                Matched Interests ({cand.sharedInterests.length})
                              </p>
                              <div className="flex flex-wrap gap-1.5">
                                {cand.sharedInterests.map((interest) => (
                                  <span
                                    key={interest}
                                    className="px-2.5 py-1 bg-[#b7c6c2] border border-black rounded-lg text-[11px] font-bold text-black"
                                  >
                                    {interest}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}

                          <p className="text-sm font-medium text-black/90 leading-relaxed">
                            {cand.bioSummary}
                          </p>

                          {cand.lifestyleRhythm && (
                            <p className="text-xs font-medium text-black/75 leading-relaxed">
                              <span className="font-bold text-black">Rhythm:</span>{' '}
                              {cand.lifestyleRhythm}
                            </p>
                          )}

                          {cand.coreValues.length > 0 && (
                            <p className="text-xs font-bold text-black/80">
                              Core values: {cand.coreValues.join(' · ')}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-2.5 pt-4 border-t-2 border-black/15">
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() =>
                              void handleLikeCandidate({
                                candidate: cand,
                                similarityScore: cand.similarityScore,
                                sharedInterests: cand.sharedInterests,
                              })
                            }
                            className="nb-btn-primary flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-bold cursor-pointer disabled:opacity-60"
                          >
                            <Heart className="w-4 h-4" />
                            <span>Like (Swipe Right) &amp; Chat</span>
                          </button>
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => void handlePassCandidate(cand)}
                            className="nb-btn-secondary inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-bold cursor-pointer disabled:opacity-60"
                          >
                            <X className="w-4 h-4" />
                            <span>Pass</span>
                          </button>
                        </div>
                      </motion.div>
                    );
                  })}
                </div>
              </section>
            ) : (
              !candidatePreview && (
                <div className="bg-[#ffe17c] border-2 border-black nb-shadow-lg rounded-2xl overflow-hidden grid md:grid-cols-12">
                  <div className="md:col-span-5 bg-[#b7c6c2] border-b-2 md:border-b-0 md:border-r-2 border-black">
                    <img
                      src="/src/assets/images/match_courtyard_ambient_1795982461500.jpg"
                      alt="Sunlit plaster courtyard with terracotta planter"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover min-h-[260px]"
                    />
                  </div>
                  <div className="md:col-span-7 p-8 flex flex-col justify-center">
                    <p className="font-mono text-xs font-bold uppercase text-black/70 mb-2">
                      Ready for Discovery
                    </p>
                    <h2 className="font-display text-3xl font-extrabold tracking-tight text-black mb-3">
                      Run your compatibility search
                    </h2>
                    <p className="text-sm font-medium text-black/80 leading-relaxed mb-4">
                      Every candidate passes 8 deterministic eligibility gates first (Male ↔ Female,
                      18+, mutual age range, active account status, excluding blocked, swiped, and
                      already matched profiles), then shared interests &amp; AI rank your strongest
                      fits. If no match is available yet, your profile automatically moves to the
                      Waiting List.
                    </p>
                    {eligiblePoolCount !== null && (
                      <div className="mb-5 space-y-2.5">
                        <p className="font-mono text-xs font-bold text-black/80 tabular-nums">
                          {eligiblePoolCount === 0
                            ? onWaitlist
                              ? '0 new unswiped matches right now — your profile is queued on the Waiting List.'
                              : '0 eligible unswiped members match all filters right now.'
                            : `${eligiblePoolCount} eligible verified member${eligiblePoolCount === 1 ? '' : 's'} currently available`}
                        </p>

                        {eligiblePoolCount === 0 && poolBreakdown && (
                          <div className="p-3.5 rounded-xl bg-white border-2 border-black text-xs space-y-1.5">
                            <p className="font-bold text-black">
                              Active profile: {myProfile.firstName} (Age {myProfile.age},{' '}
                              {myProfile.gender === 'man' ? 'Male' : 'Female'}) · Your age filter:{' '}
                              {Math.max(18, myPrefs?.minAge ?? myProfile.prefMinAge ?? 18)}–
                              {Math.min(99, myPrefs?.maxAge ?? myProfile.prefMaxAge ?? 99)}
                            </p>
                            <p className="font-medium text-black/80">
                              {poolBreakdown.likedWaiting > 0
                                ? `${poolBreakdown.likedWaiting} profile${poolBreakdown.likedWaiting === 1 ? '' : 's'} already liked — view them below in All Profiles You Liked.`
                                : poolBreakdown.outsideMyAge > 0
                                  ? `${poolBreakdown.outsideMyAge} active member${poolBreakdown.outsideMyAge === 1 ? '' : 's'} outside your selected age range.`
                                  : poolBreakdown.outsideTheirAge > 0
                                    ? `${poolBreakdown.outsideTheirAge} active member${poolBreakdown.outsideTheirAge === 1 ? '' : 's'} have an age range that excludes age ${myProfile.age}.`
                                    : poolBreakdown.passedOrBlocked > 0
                                      ? `${poolBreakdown.passedOrBlocked} profile${poolBreakdown.passedOrBlocked === 1 ? '' : 's'} already passed or blocked.`
                                      : `${poolBreakdown.oppositeGenderActive} opposite-gender active profiles in pool right now.`}
                            </p>
                            {onGoToPreferences && poolBreakdown.outsideMyAge > 0 && (
                              <button
                                type="button"
                                onClick={onGoToPreferences}
                                className="inline-block font-bold underline text-black cursor-pointer pt-0.5"
                              >
                                Adjust Age Range in Preferences
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                    <div>
                      <button
                        type="button"
                        disabled={findingMatch}
                        onClick={handleFindMatch}
                        className="nb-btn-primary px-6 py-3 text-sm font-bold cursor-pointer"
                      >
                        {findingMatch ? 'Evaluating Compatibility...' : 'Find My Curated Match'}
                      </button>
                    </div>
                  </div>
                </div>
              )
            )}
          </div>
        ) : (
          <div className="space-y-8">
            {/* Curated Match Reveal Card */}
            <motion.div
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
              className="bg-[#ffe17c] border-2 border-black nb-shadow-lg rounded-2xl p-8"
            >
              <div className="flex flex-col md:flex-row md:items-start justify-between gap-6 pb-6 border-b-2 border-black">
                <div className="flex flex-col sm:flex-row sm:items-center gap-5">
                  <ProfileAvatar
                    name={partnerSnapshot?.firstName}
                    photoUrl={partnerPhotoUrl}
                    sizeClass="w-28 h-28 sm:w-32 sm:h-32"
                    textClass="text-4xl"
                  />
                  <div>
                    <p className="font-mono text-xs font-bold text-black/80 mb-2">
                      <span>{partnerSnapshot?.city}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="tabular-nums">Age {partnerSnapshot?.age}</span>
                      <span aria-hidden="true"> · </span>
                      <span>{partnerSnapshot?.occupation}</span>
                    </p>
                    <h2 className="font-display text-4xl font-extrabold tracking-tight text-black">
                      Meet {partnerSnapshot?.firstName}
                    </h2>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="px-4 py-2 bg-white border-2 border-black nb-shadow-sm rounded-xl text-xs font-mono font-bold text-black tabular-nums">
                    Status:{' '}
                    <span>
                      {activeMatch.status === 'mutual'
                        ? 'Mutual Connection'
                        : iHaveAccepted
                          ? 'Waiting on Partner'
                          : 'Awaiting Your Response'}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => handleBlockUser(partnerId, activeMatch.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border-2 border-black nb-shadow-sm rounded-xl text-xs font-bold text-[#B91C1C] hover:bg-black hover:text-white transition-colors cursor-pointer"
                  >
                    <ShieldAlert className="w-3.5 h-3.5" />
                    <span>Block</span>
                  </button>
                </div>
              </div>

              <div className="grid md:grid-cols-12 gap-8 pt-6">
                <div className="md:col-span-7 space-y-5">
                  <div className="bg-white border-2 border-black nb-shadow-sm rounded-xl p-5">
                    <p className="font-mono text-xs font-bold uppercase text-black/70 mb-2">
                      Why You Matched
                    </p>
                    <p className="text-base font-medium text-black leading-relaxed">
                      {activeMatch.rationale}
                    </p>
                  </div>

                  <div className="bg-white border-2 border-black nb-shadow-sm rounded-xl p-5">
                    <p className="font-mono text-xs font-bold uppercase text-black/70 mb-2">
                      About {partnerSnapshot?.firstName}
                    </p>
                    <p className="text-sm font-medium text-black/85 leading-relaxed">
                      {partnerSnapshot?.bioSummary}
                    </p>
                  </div>
                </div>

                <div className="md:col-span-5 space-y-5">
                  <div className="bg-[#b7c6c2] border-2 border-black nb-shadow-sm rounded-xl p-5">
                    <p className="font-mono text-xs font-bold uppercase text-black/75 mb-3">
                      Alignment Notes
                    </p>
                    <ul className="space-y-2.5 text-sm font-bold text-black">
                      {activeMatch.highlights.map((h, i) => (
                        <li key={i} className="leading-snug">
                          0{i + 1}. {h}
                        </li>
                      ))}
                    </ul>
                    <p className="mt-4 pt-3 border-t-2 border-black text-xs font-bold text-black/85">
                      Core values: {partnerSnapshot?.coreValues.join(' · ')}
                    </p>
                  </div>

                  {activeMatch.status !== 'mutual' && (
                    <div className="flex flex-col gap-3">
                      {!iHaveAccepted ? (
                        <div className="flex gap-3">
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={handleAcceptMatch}
                            className="nb-btn-primary flex-1 inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-bold disabled:opacity-60 cursor-pointer"
                          >
                            <Check className="w-4 h-4" />
                            <span>Accept Introduction</span>
                          </button>
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={handlePassMatch}
                            className="nb-btn-secondary inline-flex items-center justify-center gap-1.5 px-4 py-3 text-sm font-bold disabled:opacity-60 cursor-pointer"
                          >
                            <X className="w-4 h-4" />
                            <span>Pass</span>
                          </button>
                        </div>
                      ) : (
                        <div className="p-4 rounded-xl bg-white border-2 border-black nb-shadow-sm text-xs font-medium text-black">
                          <p>
                            You accepted this introduction. Private chat and the Date Concierge
                            unlock live as soon as {partnerSnapshot?.firstName} accepts too.
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </motion.div>

            {/* Mutual Connection Workspace: Private Chat + Date Concierge + Feedback */}
            {activeMatch.status === 'mutual' && (
              <div className="bg-white border-2 border-black nb-shadow-lg rounded-2xl overflow-hidden">
                <div className="px-6 py-3 bg-[#171e19] text-white border-b-2 border-black flex flex-wrap items-center justify-between gap-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setActiveTab('chat')}
                      className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-lg border-2 transition-colors cursor-pointer ${
                        activeTab === 'chat'
                          ? 'bg-[#ffe17c] text-black border-black'
                          : 'border-transparent text-[#b7c6c2] hover:text-white'
                      }`}
                    >
                      <MessageSquare className="w-4 h-4" />
                      <span>Private Chat &amp; Handoff</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('concierge')}
                      className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-lg border-2 transition-colors cursor-pointer ${
                        activeTab === 'concierge'
                          ? 'bg-[#ffe17c] text-black border-black'
                          : 'border-transparent text-[#b7c6c2] hover:text-white'
                      }`}
                    >
                      <CalendarCheck className="w-4 h-4" />
                      <span>Date Concierge</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('feedback')}
                      className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-lg border-2 transition-colors cursor-pointer ${
                        activeTab === 'feedback'
                          ? 'bg-[#ffe17c] text-black border-black'
                          : 'border-transparent text-[#b7c6c2] hover:text-white'
                      }`}
                    >
                      <HeartHandshake className="w-4 h-4" />
                      <span>Post-Date Feedback</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={handleCopyEmailIntro}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white text-black border-2 border-black text-xs font-bold hover:bg-[#ffe17c] transition-colors cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>{copiedIntro ? 'Intro Copied' : 'Copy Email Handoff'}</span>
                  </button>
                </div>

                {activeTab === 'chat' && (
                  <div className="p-6">
                    <div className="space-y-3 max-h-80 overflow-y-auto mb-5">
                      {messages.length === 0 ? (
                        <div className="p-6 rounded-xl bg-[#b7c6c2] border-2 border-black text-sm font-medium text-black">
                          It is mutual. Break the ice by mentioning one of the shared highlights above,
                          or jump straight to the Date Concierge tab to coordinate meeting in person.
                        </div>
                      ) : (
                        messages.map((m) => {
                          const mine = m.senderId === uid;
                          return (
                            <div
                              key={m.id}
                              className={`flex ${mine ? 'justify-end' : 'justify-start'}`}
                            >
                              <div
                                className={`max-w-md px-4 py-3 rounded-xl text-sm font-medium border-2 border-black nb-shadow-sm ${
                                  mine
                                    ? 'bg-[#ffe17c] text-black'
                                    : 'bg-[#b7c6c2] text-black'
                                }`}
                              >
                                {m.body}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>

                    <form onSubmit={handleSendMessage} className="flex gap-3">
                      <input
                        type="text"
                        value={chatInput}
                        onChange={(e) => setChatInput(e.target.value)}
                        placeholder={`Write a message to ${partnerSnapshot?.firstName}...`}
                        className="flex-1 px-4 py-2.5 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={sendingMsg || !chatInput.trim()}
                        className="nb-btn-primary inline-flex items-center gap-2 px-5 py-2.5 text-sm font-bold disabled:opacity-50 cursor-pointer"
                      >
                        <Send className="w-4 h-4" />
                        <span>Send</span>
                      </button>
                    </form>
                  </div>
                )}

                {activeTab === 'concierge' && (
                  <div className="p-6 grid md:grid-cols-12 gap-8 items-start">
                    <div className="md:col-span-7">
                      {conciergeReq ? (
                        <div className="space-y-4">
                          <div className="p-5 rounded-xl bg-[#b7c6c2] border-2 border-black nb-shadow-sm space-y-3">
                            <div className="flex items-center justify-between text-xs pb-2 border-b-2 border-black">
                              <span className="font-bold text-black">Concierge Status</span>
                              <span className="font-mono font-bold bg-[#ffe17c] px-2.5 py-0.5 border-2 border-black rounded-md text-black uppercase">
                                {conciergeReq.status}
                              </span>
                            </div>
                            <p className="text-sm font-bold text-black">
                              <span className="text-black/70 font-medium">Neighborhood:</span>{' '}
                              {conciergeReq.neighborhood}
                            </p>
                            <p className="text-sm font-bold text-black">
                              <span className="text-black/70 font-medium">Desired Vibe:</span>{' '}
                              {conciergeReq.vibe}
                            </p>
                            <p className="text-sm font-bold text-black">
                              <span className="text-black/70 font-medium">Availability:</span>{' '}
                              {conciergeReq.availability}
                            </p>

                            {conciergeReq.proposedVenue && (
                              <div className="pt-3 border-t-2 border-black bg-[#ffe17c] p-4 rounded-xl border-2 border-black space-y-1.5">
                                <p className="font-mono text-xs font-bold uppercase text-black">
                                  Proposed by Resonance Concierge
                                </p>
                                <p className="text-sm font-extrabold text-black">
                                  {conciergeReq.proposedVenue} · {conciergeReq.proposedTime}
                                </p>
                                {conciergeReq.conciergeNote && (
                                  <p className="text-xs font-medium text-black/80">
                                    {conciergeReq.conciergeNote}
                                  </p>
                                )}
                              </div>
                            )}
                          </div>

                          {conciergeReq.status === 'proposed' && (
                            <button
                              type="button"
                              disabled={savingConcierge}
                              onClick={handleConfirmConciergeDate}
                              className="nb-btn-primary px-5 py-2.5 text-sm font-bold cursor-pointer"
                            >
                              Confirm Proposed Venue &amp; Time
                            </button>
                          )}
                        </div>
                      ) : (
                        <form onSubmit={handleRequestConcierge} className="space-y-4">
                          <p className="text-sm font-medium text-black/80">
                            Share your preferred neighborhood and schedule. Our concierge team will
                            propose a calm, conversation-friendly spot.
                          </p>
                          <div>
                            <label className="block text-xs font-bold text-black mb-1.5">
                              Preferred Neighborhood
                            </label>
                            <input
                              type="text"
                              required
                              value={neighborhood}
                              onChange={(e) => setNeighborhood(e.target.value)}
                              placeholder="e.g., Hayes Valley or West Village"
                              className="w-full px-3.5 py-2.5 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-black mb-1.5">
                              Atmosphere &amp; Format
                            </label>
                            <input
                              type="text"
                              required
                              value={vibe}
                              onChange={(e) => setVibe(e.target.value)}
                              className="w-full px-3.5 py-2.5 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-black mb-1.5">
                              Best Days &amp; Times
                            </label>
                            <input
                              type="text"
                              required
                              value={availability}
                              onChange={(e) => setAvailability(e.target.value)}
                              className="w-full px-3.5 py-2.5 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                            />
                          </div>
                          <button
                            type="submit"
                            disabled={savingConcierge}
                            className="nb-btn-primary px-5 py-2.5 text-sm font-bold disabled:opacity-60 cursor-pointer"
                          >
                            {savingConcierge ? 'Submitting...' : 'Request Date Concierge'}
                          </button>
                        </form>
                      )}
                    </div>

                    <div className="md:col-span-5">
                      <div className="border-2 border-black nb-shadow-sm rounded-2xl overflow-hidden bg-[#ffe17c]">
                        <img
                          src="/src/assets/images/concierge_dining_table_1795982461207.jpg"
                          alt="Candlelit oak table for two"
                          referrerPolicy="no-referrer"
                          className="w-full aspect-[4/3] object-cover"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {activeTab === 'feedback' && (
                  <div className="p-6 max-w-xl">
                    {feedbackSubmitted ? (
                      <div className="p-5 rounded-xl bg-[#b7c6c2] border-2 border-black nb-shadow-sm text-sm font-bold text-black flex items-center gap-2.5">
                        <CheckCircle2 className="w-5 h-5 shrink-0" />
                        <span>
                          Thank you. Your post-date feedback has been logged to improve future
                          compatibility ranking.
                        </span>
                      </div>
                    ) : (
                      <form onSubmit={handleSubmitFeedback} className="space-y-4">
                        <p className="text-sm font-medium text-black/80">
                          After meeting {partnerSnapshot?.firstName}, let us know how the
                          conversation felt. Your reflection calibrates future matches.
                        </p>

                        <div>
                          <span className="block text-xs font-bold text-black mb-2">
                            Overall Connection Rating
                          </span>
                          <div className="flex items-center gap-2.5">
                            {[1, 2, 3, 4, 5].map((num) => (
                              <button
                                key={num}
                                type="button"
                                onClick={() => setFeedbackRating(num)}
                                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-mono font-bold border-2 border-black cursor-pointer transition-all ${
                                  feedbackRating === num
                                    ? 'bg-[#ffe17c] text-black nb-shadow-sm'
                                    : 'bg-white text-black hover:bg-[#b7c6c2]'
                                }`}
                              >
                                <Star className="w-3.5 h-3.5 fill-[#ffbc2e] text-black" />
                                <span>{num}</span>
                              </button>
                            ))}
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-bold text-black mb-1.5">
                            What resonated or felt off?
                          </label>
                          <textarea
                            rows={3}
                            value={feedbackNotes}
                            onChange={(e) => setFeedbackNotes(e.target.value)}
                            placeholder="Shared humor, pace of conversation, second-date interest..."
                            className="w-full px-3.5 py-2.5 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                          />
                        </div>

                        <button
                          type="submit"
                          className="nb-btn-primary px-5 py-2.5 text-sm font-bold cursor-pointer"
                        >
                          Submit Date Feedback
                        </button>
                      </form>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {allLikedEntries.length > 0 && (
          <section className="mt-12 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-t-2 border-black pt-8">
              <div>
                <p className="font-mono text-xs font-bold uppercase text-black/70 mb-1">
                  Saved in Your Account
                </p>
                <h2 className="font-display text-2xl font-extrabold tracking-tight text-black">
                  All Profiles You Liked ({allLikedEntries.length})
                </h2>
              </div>
              <span className="px-3.5 py-1.5 bg-[#ffe17c] border-2 border-black nb-shadow-sm rounded-xl text-xs font-mono font-bold text-black">
                Right-Swiped Profiles
              </span>
            </div>

            <div className="grid md:grid-cols-2 gap-5">
              {allLikedEntries.map(({ swipe, profile, matchDoc, sharedInterests }) => {
                const snap = matchDoc
                  ? matchDoc.userAId === uid
                    ? matchDoc.partnerSnapshotB
                    : matchDoc.partnerSnapshotA
                  : null;
                const displayName = profile?.firstName || snap?.firstName || 'Verified Member';
                const avatarPhoto = profile?.photoUrl || snap?.photoUrl;
                const cityText = profile?.city || snap?.city;
                const ageNum = profile?.age || snap?.age;
                const occupationText = profile?.occupation || snap?.occupation;
                const bioText = profile?.bioSummary || snap?.bioSummary;
                const valuesList = profile?.coreValues?.length
                  ? profile.coreValues
                  : snap?.coreValues || [];

                return (
                  <div
                    key={swipe.swipeId}
                    className="bg-white border-2 border-black nb-shadow-sm rounded-2xl p-6 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b-2 border-black/15">
                        <div className="flex items-center gap-3.5">
                          <ProfileAvatar
                            name={displayName}
                            photoUrl={avatarPhoto}
                            sizeClass="w-16 h-16"
                            textClass="text-2xl"
                          />
                          <div>
                            <p className="font-mono text-xs font-bold text-black/70">
                              {cityText && ageNum
                                ? `${cityText} · Age ${ageNum}${occupationText ? ` · ${occupationText}` : ''}`
                                : 'Account paused or temporarily hidden'}
                            </p>
                            <h3 className="font-display text-2xl font-extrabold text-black mt-0.5">
                              {displayName}
                            </h3>
                          </div>
                        </div>
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 border-2 border-black rounded-lg text-[11px] font-mono font-bold text-black ${
                            matchDoc ? 'bg-[#ffe17c]' : 'bg-[#b7c6c2]'
                          }`}
                        >
                          <Heart className="w-3 h-3 fill-black" />
                          <span>{matchDoc ? 'Chat Unlocked' : 'Liked'}</span>
                        </span>
                      </div>

                      {sharedInterests.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {sharedInterests.map((item) => (
                            <span
                              key={item}
                              className="px-2 py-0.5 bg-[#b7c6c2] border border-black rounded-md text-[11px] font-bold text-black"
                            >
                              {item}
                            </span>
                          ))}
                        </div>
                      )}

                      {bioText ? (
                        <>
                          <p className="text-sm font-medium text-black/85 leading-relaxed">
                            {bioText}
                          </p>
                          {valuesList.length > 0 && (
                            <p className="text-xs font-bold text-black/75">
                              Core values: {valuesList.join(' · ')}
                            </p>
                          )}
                        </>
                      ) : (
                        <p className="text-xs font-medium text-black/70 leading-relaxed">
                          This member is currently paused. Their profile stays saved here in your liked list.
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t-2 border-black/15">
                      <span className="text-[11px] font-bold text-black/65">
                        {matchDoc || profile
                          ? `Right-swiped · open private chat anytime.`
                          : `Awaiting ${displayName} to reactivate.`}
                      </span>
                      <div className="flex items-center gap-2">
                        {(matchDoc || profile) && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => void handleOpenChatFromLiked(swipe, profile, matchDoc)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-black text-[#ffe17c] border-2 border-black rounded-lg text-xs font-bold hover:bg-[#ffe17c] hover:text-black transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                            <span>Open Chat</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleWithdrawLike(swipe, displayName, matchDoc)}
                          className="px-3 py-1.5 bg-white border-2 border-black rounded-lg text-xs font-bold text-black hover:bg-[#ffe17c] transition-colors cursor-pointer disabled:opacity-50"
                        >
                          Remove Like
                        </button>
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => handleBlockUser(swipe.toUserId, matchDoc?.id)}
                          className="px-3 py-1.5 bg-white border-2 border-black rounded-lg text-xs font-bold text-[#B91C1C] hover:bg-black hover:text-white transition-colors cursor-pointer disabled:opacity-50"
                        >
                          Block
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
