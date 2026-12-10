import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreError';
import { filterAndRankCandidates, isEligibleAccount } from '../lib/matchingMath';
import {
  CuratedMatch,
  MatchPreferences,
  MatchProfile,
  UserBlock,
  UserSwipe,
  WaitlistEntry,
} from '../types';

export interface MatchAlertItem {
  id: string;
  kind: 'mutual' | 'pool_ready' | 'waitlist';
  title: string;
  body: string;
  route: 'match';
}

export function useMatchNotifications(uid: string, enabled: boolean) {
  const [waitlistEntry, setWaitlistEntry] = useState<WaitlistEntry | null>(null);
  const [matches, setMatches] = useState<CuratedMatch[]>([]);
  const [myProfile, setMyProfile] = useState<MatchProfile | null>(null);
  const [myPrefs, setMyPrefs] = useState<MatchPreferences | null>(null);
  const [swipes, setSwipes] = useState<UserSwipe[]>([]);
  const [blocksOut, setBlocksOut] = useState<UserBlock[]>([]);
  const [blocksIn, setBlocksIn] = useState<UserBlock[]>([]);
  const [poolProfiles, setPoolProfiles] = useState<MatchProfile[]>([]);
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(new Set());
  const [browserPerm, setBrowserPerm] = useState<NotificationPermission>(
    typeof window !== 'undefined' && 'Notification' in window
      ? window.Notification.permission
      : 'denied',
  );

  const prevMutualIdsRef = useRef<Set<string> | null>(null);
  const prevPoolReadyRef = useRef<number>(0);

  // 1. Live waitlist doc + own profile/prefs + matches (only when verified & signed in)
  useEffect(() => {
    if (!enabled || !uid) {
      setWaitlistEntry(null);
      setMatches([]);
      setMyProfile(null);
      setMyPrefs(null);
      return;
    }

    const unsubWaitlist = onSnapshot(
      doc(db, 'waitlist', `wait_${uid}`),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as Omit<WaitlistEntry, 'id'>;
          setWaitlistEntry(data.status === 'matched' ? null : { id: snap.id, ...data });
        } else {
          setWaitlistEntry(null);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `waitlist/wait_${uid}`),
    );

    const unsubProfile = onSnapshot(
      doc(db, 'profiles', uid),
      (snap) => {
        setMyProfile(snap.exists() ? (snap.data() as MatchProfile) : null);
      },
      (err) => handleFirestoreError(err, OperationType.GET, `profiles/${uid}`),
    );

    const unsubPrefs = onSnapshot(
      doc(db, 'preferences', uid),
      (snap) => {
        setMyPrefs(snap.exists() ? (snap.data() as MatchPreferences) : null);
      },
      (err) => handleFirestoreError(err, OperationType.GET, `preferences/${uid}`),
    );

    const matchesQ = query(
      collection(db, 'matches'),
      where('participants', 'array-contains', uid),
    );
    const unsubMatches = onSnapshot(
      matchesQ,
      (snap) => {
        setMatches(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CuratedMatch, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'matches'),
    );

    return () => {
      unsubWaitlist();
      unsubProfile();
      unsubPrefs();
      unsubMatches();
    };
  }, [uid, enabled]);

  const onWaitlist = Boolean(waitlistEntry);

  // 2. Only attach pool/swipe/block listeners when user is actively on the Waiting List
  useEffect(() => {
    if (!enabled || !uid || !onWaitlist || !myProfile?.interviewCompleted) {
      setPoolProfiles([]);
      setSwipes([]);
      setBlocksOut([]);
      setBlocksIn([]);
      return;
    }

    const poolQ = query(
      collection(db, 'profiles'),
      where('interviewCompleted', '==', true),
      where('activeForMatching', '==', true),
    );
    const swipesQ = query(collection(db, 'swipes'), where('fromUserId', '==', uid));
    const blocksOutQ = query(collection(db, 'blocks'), where('blockerId', '==', uid));
    const blocksInQ = query(collection(db, 'blocks'), where('blockedId', '==', uid));

    const unsubPool = onSnapshot(
      poolQ,
      (snap) => setPoolProfiles(snap.docs.map((d) => d.data() as MatchProfile)),
      (err) => handleFirestoreError(err, OperationType.LIST, 'profiles'),
    );
    const unsubSwipes = onSnapshot(
      swipesQ,
      (snap) =>
        setSwipes(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<UserSwipe, 'id'>) }))),
      (err) => handleFirestoreError(err, OperationType.LIST, 'swipes'),
    );
    const unsubBlocksOut = onSnapshot(
      blocksOutQ,
      (snap) =>
        setBlocksOut(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<UserBlock, 'id'>) }))),
      (err) => handleFirestoreError(err, OperationType.LIST, 'blocks'),
    );
    const unsubBlocksIn = onSnapshot(
      blocksInQ,
      (snap) =>
        setBlocksIn(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<UserBlock, 'id'>) }))),
      (err) => handleFirestoreError(err, OperationType.LIST, 'blocks'),
    );

    return () => {
      unsubPool();
      unsubSwipes();
      unsubBlocksOut();
      unsubBlocksIn();
    };
  }, [enabled, uid, onWaitlist, myProfile?.interviewCompleted]);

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

  const mutualMatches = useMemo(
    () =>
      matches.filter((m) => {
        if (m.status !== 'mutual') return false;
        const otherId = m.userAId === uid ? m.userBId : m.userAId;
        return !blockedUserIds.has(otherId);
      }),
    [matches, uid, blockedUserIds],
  );

  const waitlistMatchReadyCount = useMemo(() => {
    if (!onWaitlist || !myProfile?.interviewCompleted || !isEligibleAccount(myProfile)) return 0;
    return filterAndRankCandidates(myProfile, myPrefs, poolProfiles, new Set(), {
      blockedUserIds,
      swipedUserIds,
      matchedUserIds,
    }).length;
  }, [onWaitlist, myProfile, myPrefs, poolProfiles, blockedUserIds, swipedUserIds, matchedUserIds]);

  // Trigger optional desktop notification when a new mutual match or waitlist pool match arrives
  useEffect(() => {
    if (!enabled || !uid) return;
    const currentMutualIds = new Set(mutualMatches.map((m) => m.id));

    if (prevMutualIdsRef.current !== null) {
      for (const m of mutualMatches) {
        if (!prevMutualIdsRef.current.has(m.id)) {
          const partnerName =
            m.userAId === uid ? m.partnerSnapshotB.firstName : m.partnerSnapshotA.firstName;
          if (typeof window !== 'undefined' && 'Notification' in window && window.Notification.permission === 'granted') {
            new window.Notification('Resonance: Mutual Match Unlocked!', {
              body: `You and ${partnerName} liked each other. Private chat is now open.`,
            });
          }
        }
      }
    }
    prevMutualIdsRef.current = currentMutualIds;
  }, [enabled, uid, mutualMatches]);

  useEffect(() => {
    if (!enabled || !uid) return;
    if (prevPoolReadyRef.current === 0 && waitlistMatchReadyCount > 0) {
      if (typeof window !== 'undefined' && 'Notification' in window && window.Notification.permission === 'granted') {
        new window.Notification('Resonance: Compatible Match Available', {
          body: `${waitlistMatchReadyCount} compatible member${waitlistMatchReadyCount === 1 ? '' : 's'} just joined while you were on the Waiting List.`,
        });
      }
    }
    prevPoolReadyRef.current = waitlistMatchReadyCount;
  }, [enabled, uid, waitlistMatchReadyCount]);

  const alerts = useMemo<MatchAlertItem[]>(() => {
    const items: MatchAlertItem[] = [];
    for (const m of mutualMatches) {
      const partnerName =
        m.userAId === uid ? m.partnerSnapshotB.firstName : m.partnerSnapshotA.firstName;
      items.push({
        id: `mutual_${m.id}`,
        kind: 'mutual',
        title: `Mutual Match: ${partnerName}`,
        body: 'Both of you liked each other — open Matches to chat and coordinate a date.',
        route: 'match',
      });
    }
    if (onWaitlist && waitlistMatchReadyCount > 0) {
      items.push({
        id: `pool_ready_${waitlistMatchReadyCount}`,
        kind: 'pool_ready',
        title: `${waitlistMatchReadyCount} Compatible Match${waitlistMatchReadyCount === 1 ? '' : 'es'} Ready`,
        body: 'A compatible member is now available in your pool. Open Matches to review them.',
        route: 'match',
      });
    } else if (onWaitlist) {
      items.push({
        id: `waitlist_${uid}`,
        kind: 'waitlist',
        title: 'Profile Active on Waiting List',
        body: `Queued in ${waitlistEntry?.city || 'your area'}. You will be alerted here as soon as someone compatible joins.`,
        route: 'match',
      });
    }
    return items;
  }, [mutualMatches, uid, onWaitlist, waitlistMatchReadyCount, waitlistEntry?.city]);

  const unreadActionCount = useMemo(
    () =>
      alerts.filter(
        (a) => (a.kind === 'mutual' || a.kind === 'pool_ready') && !dismissedIds.has(a.id),
      ).length,
    [alerts, dismissedIds],
  );

  const markAllRead = useCallback(() => {
    setDismissedIds(new Set(alerts.map((a) => a.id)));
  }, [alerts]);

  const requestBrowserNotifications = useCallback(async (): Promise<NotificationPermission> => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'denied';
    const result = await window.Notification.requestPermission();
    setBrowserPerm(result);
    return result;
  }, []);

  return {
    onWaitlist,
    waitlistEntry,
    waitlistMatchReadyCount,
    mutualMatchCount: mutualMatches.length,
    alerts,
    unreadActionCount,
    browserPerm,
    markAllRead,
    requestBrowserNotifications,
  };
}
