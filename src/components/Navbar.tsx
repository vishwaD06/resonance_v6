import React, { useEffect, useMemo, useRef, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { Bell, CheckCircle2, Clock, Heart, History, MessageSquare, Sparkles, X, Zap } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useMatchNotifications } from '../hooks/useMatchNotifications';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreError';
import { CuratedMatch, MatchProfile, UserSwipe } from '../types';
import { ProfileAvatar } from './ProfileAvatar';

export type AppRoute =
  | 'landing'
  | 'auth'
  | 'interview'
  | 'preferences'
  | 'match'
  | 'community'
  | 'security'
  | 'admin';

interface NavbarProps {
  currentRoute: AppRoute;
  onNavigate: (route: AppRoute) => void;
}

export function Navbar({ currentRoute, onNavigate }: NavbarProps) {
  const { firebaseUser, emailVerified, isAdmin, logout } = useAuth();
  const isAuthenticatedWorkspace = Boolean(firebaseUser && emailVerified);

  const {
    onWaitlist,
    waitlistMatchReadyCount,
    alerts,
    unreadActionCount,
    browserPerm,
    markAllRead,
    requestBrowserNotifications,
  } = useMatchNotifications(firebaseUser?.uid || '', isAuthenticatedWorkspace);

  const [bellOpen, setBellOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [recentSwipes, setRecentSwipes] = useState<UserSwipe[]>([]);
  const [recentMatches, setRecentMatches] = useState<CuratedMatch[]>([]);
  const [poolProfiles, setPoolProfiles] = useState<MatchProfile[]>([]);
  const bellRef = useRef<HTMLDivElement | null>(null);
  const historyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!bellOpen && !historyOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (bellOpen && bellRef.current && !bellRef.current.contains(e.target as Node)) {
        setBellOpen(false);
      }
      if (historyOpen && historyRef.current && !historyRef.current.contains(e.target as Node)) {
        setHistoryOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [bellOpen, historyOpen]);

  useEffect(() => {
    const uid = firebaseUser?.uid || '';
    if (!isAuthenticatedWorkspace || !uid || !historyOpen) return;

    const unsubSwipes = onSnapshot(
      query(collection(db, 'swipes'), where('fromUserId', '==', uid)),
      (snap) => {
        setRecentSwipes(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<UserSwipe, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'swipes'),
    );

    const unsubMatches = onSnapshot(
      query(collection(db, 'matches'), where('participants', 'array-contains', uid)),
      (snap) => {
        setRecentMatches(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CuratedMatch, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'matches'),
    );

    const unsubProfiles = onSnapshot(
      query(
        collection(db, 'profiles'),
        where('interviewCompleted', '==', true),
        where('activeForMatching', '==', true),
      ),
      (snap) => {
        setPoolProfiles(snap.docs.map((d) => d.data() as MatchProfile));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'profiles'),
    );

    return () => {
      unsubSwipes();
      unsubMatches();
      unsubProfiles();
    };
  }, [isAuthenticatedWorkspace, firebaseUser?.uid, historyOpen]);

  const historyItems = useMemo(() => {
    const uid = firebaseUser?.uid || '';
    if (!uid) return [];
    const toMs = (ts: unknown): number => {
      if (!ts || typeof ts !== 'object') return 0;
      const m = ts as { toMillis?: () => number; seconds?: number };
      if (typeof m.toMillis === 'function') return m.toMillis();
      if (typeof m.seconds === 'number') return m.seconds * 1000;
      return 0;
    };
    const formatTime = (ms: number): string => {
      if (!ms) return 'Recent';
      const diffMins = Math.max(0, Math.floor((Date.now() - ms) / 60000));
      if (diffMins < 1) return 'Just now';
      if (diffMins < 60) return `${diffMins}m ago`;
      const diffHours = Math.floor(diffMins / 60);
      if (diffHours < 24) return `${diffHours}h ago`;
      return new Date(ms).toLocaleDateString();
    };

    const profileMap = new Map(poolProfiles.map((p) => [p.userId, p]));
    const matchedPartnerIds = new Set<string>();
    const items: Array<{
      id: string;
      kind: 'chat' | 'liked' | 'passed';
      name: string;
      photoUrl?: string;
      subtitle: string;
      badge: string;
      timeLabel: string;
      ts: number;
      matchId?: string;
    }> = [];

    for (const m of recentMatches) {
      const isA = m.userAId === uid;
      const otherId = isA ? m.userBId : m.userAId;
      matchedPartnerIds.add(otherId);
      const snap = isA ? m.partnerSnapshotB : m.partnerSnapshotA;
      const liveProf = profileMap.get(otherId);
      const ms = toMs(m.updatedAt) || toMs(m.createdAt);
      items.push({
        id: `match_${m.id}`,
        kind: m.status === 'passed' ? 'passed' : 'chat',
        name: snap.firstName,
        photoUrl: liveProf?.photoUrl || snap.photoUrl,
        subtitle: `${snap.city} · Age ${snap.age}`,
        badge: m.status === 'passed' ? 'Passed' : 'Chat Unlocked',
        timeLabel: formatTime(ms),
        ts: ms,
        matchId: m.status === 'passed' ? undefined : m.id,
      });
    }

    for (const s of recentSwipes) {
      if (matchedPartnerIds.has(s.toUserId)) continue;
      const prof = profileMap.get(s.toUserId);
      const ms = toMs(s.updatedAt) || toMs(s.createdAt);
      items.push({
        id: `swipe_${s.swipeId}`,
        kind: s.direction === 'like' ? 'liked' : 'passed',
        name: prof?.firstName || 'Member',
        photoUrl: prof?.photoUrl,
        subtitle: prof ? `${prof.city} · Age ${prof.age}` : 'Profile paused or unavailable',
        badge: s.direction === 'like' ? 'Right Swiped' : 'Left Swiped',
        timeLabel: formatTime(ms),
        ts: ms,
      });
    }

    return items.sort((a, b) => b.ts - a.ts).slice(0, 20);
  }, [firebaseUser?.uid, recentMatches, recentSwipes, poolProfiles]);

  const navLinks: Array<{ label: string; route: AppRoute; anchor?: string }> =
    isAuthenticatedWorkspace
      ? [
          { label: 'Interview', route: 'interview' },
          { label: 'Preferences', route: 'preferences' },
          { label: 'Matches', route: 'match' },
          { label: 'Community', route: 'community' },
          { label: 'Security', route: 'security' },
          ...(isAdmin ? [{ label: 'Admin Ops', route: 'admin' as AppRoute }] : []),
        ]
      : [
          { label: 'Features', route: 'landing', anchor: '#features' },
          { label: 'How It Works', route: 'landing', anchor: '#how-it-works' },
          { label: 'Personas', route: 'landing', anchor: '#personas' },
          { label: 'Waitlist', route: 'landing', anchor: '#waitlist' },
        ];

  const handleLinkClick = (item: { label: string; route: AppRoute; anchor?: string }) => {
    onNavigate(item.route);
    if (item.anchor) {
      setTimeout(() => {
        const target = document.querySelector(item.anchor!);
        if (target) target.scrollIntoView({ behavior: 'smooth' });
      }, 50);
    }
  };

  return (
    <header className="sticky top-0 z-40 h-20 bg-[#ffe17c] border-b-2 border-black">
      <div className="max-w-7xl mx-auto px-6 h-full flex items-center justify-between gap-6">
        {/* Left: Logo with 10x10 black square containing #ffe17c bolt */}
        <button
          type="button"
          onClick={() => onNavigate(isAuthenticatedWorkspace ? 'match' : 'landing')}
          className="inline-flex items-center gap-3 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <span className="w-10 h-10 bg-black border-2 border-black rounded-lg flex items-center justify-center shrink-0">
            <Zap className="w-5 h-5 text-[#ffe17c] fill-[#ffe17c]" />
          </span>
          <span className="font-display text-2xl font-extrabold tracking-tighter text-black">
            Resonance
          </span>
        </button>

        {/* Center: Horizontal links in bold Satoshi */}
        <nav className="hidden md:flex items-center gap-7 text-sm font-bold text-black">
          {navLinks.map((item) => {
            const active = currentRoute === item.route && !item.anchor;
            const showMatchBadge =
              item.route === 'match' && (unreadActionCount > 0 || onWaitlist);
            return (
              <button
                key={item.label}
                type="button"
                onClick={() => handleLinkClick(item)}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-transform duration-150 hover:-translate-y-0.5 ${
                  active
                    ? 'underline decoration-2 underline-offset-4'
                    : 'hover:underline decoration-2 underline-offset-4'
                }`}
              >
                <span>{item.label}</span>
                {showMatchBadge && (
                  <span
                    className={`px-1.5 py-0.5 text-[10px] font-mono font-bold rounded-md border border-black ${
                      unreadActionCount > 0
                        ? 'bg-black text-[#ffe17c]'
                        : 'bg-[#b7c6c2] text-black'
                    }`}
                  >
                    {unreadActionCount > 0 ? unreadActionCount : 'WL'}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Right: Recent History + Notification Bell (when verified) + Primary Neo-Brutalist action button */}
        <div className="flex items-center gap-3 shrink-0">
          {isAuthenticatedWorkspace && (
            <div ref={historyRef} className="relative">
              <button
                type="button"
                aria-label="Recent swipe and match history"
                title="Recent Activity History"
                onClick={() => {
                  setBellOpen(false);
                  setHistoryOpen((prev) => !prev);
                }}
                className={`relative w-10 h-10 border-2 border-black rounded-xl nb-shadow-sm flex items-center justify-center transition-colors cursor-pointer ${
                  historyOpen ? 'bg-[#b7c6c2]' : 'bg-white hover:bg-[#b7c6c2]'
                }`}
              >
                <History className="w-4 h-4 text-black" />
              </button>

              {historyOpen && (
                <div className="absolute right-0 mt-3 w-80 sm:w-96 bg-white border-2 border-black nb-shadow-lg rounded-2xl overflow-hidden z-50">
                  <div className="px-4 py-3 bg-[#171e19] text-white border-b-2 border-black flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold uppercase text-[#ffe17c]">
                      Recent Activity History
                    </span>
                    <span className="px-2 py-0.5 bg-[#b7c6c2] text-black border border-black rounded-md font-mono text-[10px] font-bold">
                      {historyItems.length} recent
                    </span>
                  </div>

                  <div className="divide-y-2 divide-black/10 max-h-80 overflow-y-auto">
                    {historyItems.length === 0 ? (
                      <div className="p-5 text-xs font-medium text-black/75">
                        No recent swipes or matches yet. Visit Matches to discover compatible members.
                      </div>
                    ) : (
                      historyItems.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            if (item.matchId && typeof window !== 'undefined') {
                              window.sessionStorage.setItem('resonance_selected_match', item.matchId);
                              window.dispatchEvent(
                                new CustomEvent('resonance:select-match', {
                                  detail: { matchId: item.matchId },
                                }),
                              );
                            }
                            setHistoryOpen(false);
                            onNavigate('match');
                          }}
                          className="w-full text-left p-3.5 hover:bg-[#ffe17c]/35 transition-colors flex items-center justify-between gap-3 cursor-pointer"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <ProfileAvatar
                              name={item.name}
                              photoUrl={item.photoUrl}
                              sizeClass="w-10 h-10"
                              textClass="text-sm"
                            />
                            <div className="min-w-0">
                              <p className="text-xs font-extrabold text-black truncate">
                                {item.name}
                              </p>
                              <p className="text-[11px] font-medium text-black/70 truncate">
                                {item.subtitle}
                              </p>
                            </div>
                          </div>
                          <div className="flex flex-col items-end gap-1 shrink-0">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-black font-mono text-[10px] font-bold ${
                                item.kind === 'chat'
                                  ? 'bg-[#ffe17c] text-black'
                                  : item.kind === 'liked'
                                    ? 'bg-[#b7c6c2] text-black'
                                    : 'bg-white text-black/70'
                              }`}
                            >
                              {item.kind === 'chat' ? (
                                <MessageSquare className="w-2.5 h-2.5" />
                              ) : item.kind === 'liked' ? (
                                <Heart className="w-2.5 h-2.5" />
                              ) : (
                                <X className="w-2.5 h-2.5" />
                              )}
                              <span>{item.badge}</span>
                            </span>
                            <span className="font-mono text-[10px] text-black/60">
                              {item.timeLabel}
                            </span>
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {isAuthenticatedWorkspace && (
            <div ref={bellRef} className="relative">
              <button
                type="button"
                aria-label="Match notifications"
                onClick={() => {
                  const next = !bellOpen;
                  setHistoryOpen(false);
                  setBellOpen(next);
                  if (next && unreadActionCount > 0) markAllRead();
                }}
                className="relative w-10 h-10 bg-white border-2 border-black rounded-xl nb-shadow-sm flex items-center justify-center hover:bg-[#b7c6c2] transition-colors cursor-pointer"
              >
                <Bell className="w-4 h-4 text-black" />
                {unreadActionCount > 0 ? (
                  <span className="absolute -top-1.5 -right-1.5 min-w-[20px] h-5 px-1 bg-black text-[#ffe17c] border-2 border-[#ffe17c] rounded-md text-[10px] font-mono font-bold flex items-center justify-center tabular-nums">
                    {unreadActionCount}
                  </span>
                ) : onWaitlist ? (
                  <span
                    title="On Waiting List"
                    className="absolute -top-1 -right-1 w-3 h-3 bg-[#1E6B4B] border-2 border-black rounded-sm"
                  />
                ) : null}
              </button>

              {bellOpen && (
                <div className="absolute right-0 mt-3 w-80 sm:w-96 bg-white border-2 border-black nb-shadow-lg rounded-2xl overflow-hidden z-50">
                  <div className="px-4 py-3 bg-[#171e19] text-white border-b-2 border-black flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold uppercase text-[#ffe17c]">
                      Match &amp; Waitlist Alerts
                    </span>
                    {onWaitlist && (
                      <span className="px-2 py-0.5 bg-[#b7c6c2] text-black border border-black rounded-md font-mono text-[10px] font-bold">
                        {waitlistMatchReadyCount > 0 ? 'Match Ready' : 'Waiting List'}
                      </span>
                    )}
                  </div>

                  <div className="divide-y-2 divide-black/10 max-h-80 overflow-y-auto">
                    {alerts.length === 0 ? (
                      <div className="p-5 text-xs font-medium text-black/75">
                        No active alerts yet. Whenever a compatible member joins while you are on
                        the Waiting List or someone likes you back, it will appear right here.
                      </div>
                    ) : (
                      alerts.map((alert) => (
                        <button
                          key={alert.id}
                          type="button"
                          onClick={() => {
                            markAllRead();
                            setBellOpen(false);
                            onNavigate(alert.route);
                          }}
                          className="w-full text-left p-4 hover:bg-[#ffe17c]/35 transition-colors flex items-start gap-3 cursor-pointer"
                        >
                          <span
                            className={`w-8 h-8 rounded-lg border-2 border-black flex items-center justify-center shrink-0 mt-0.5 ${
                              alert.kind === 'mutual'
                                ? 'bg-[#ffe17c]'
                                : alert.kind === 'pool_ready'
                                  ? 'bg-black text-[#ffe17c]'
                                  : 'bg-[#b7c6c2]'
                            }`}
                          >
                            {alert.kind === 'mutual' ? (
                              <CheckCircle2 className="w-4 h-4 text-black" />
                            ) : alert.kind === 'pool_ready' ? (
                              <Sparkles className="w-4 h-4" />
                            ) : (
                              <Clock className="w-4 h-4 text-black" />
                            )}
                          </span>
                          <div>
                            <p className="text-xs font-extrabold text-black">{alert.title}</p>
                            <p className="text-xs font-medium text-black/75 mt-0.5 leading-snug">
                              {alert.body}
                            </p>
                          </div>
                        </button>
                      ))
                    )}
                  </div>

                  {typeof window !== 'undefined' &&
                    'Notification' in window &&
                    browserPerm !== 'granted' && (
                      <div className="px-4 py-3 bg-[#ffe17c]/45 border-t-2 border-black flex items-center justify-between gap-3">
                        <span className="text-[11px] font-bold text-black">
                          Get instant browser popups when matched
                        </span>
                        <button
                          type="button"
                          onClick={() => void requestBrowserNotifications()}
                          className="px-2.5 py-1 bg-black text-[#ffe17c] border border-black rounded-lg text-[11px] font-bold whitespace-nowrap cursor-pointer"
                        >
                          Enable Alerts
                        </button>
                      </div>
                    )}
                </div>
              )}
            </div>
          )}

          {firebaseUser ? (
            <button
              type="button"
              onClick={() => void logout()}
              className="px-5 py-2.5 text-sm font-bold bg-black text-white border-2 border-black rounded-xl nb-shadow-sm hover:translate-x-1 hover:translate-y-1 hover:shadow-none transition-all duration-200 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign Out
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('auth')}
              className="px-5 py-2.5 text-sm font-bold bg-black text-white border-2 border-black rounded-xl nb-shadow-sm hover:translate-x-1 hover:translate-y-1 hover:shadow-none transition-all duration-200 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Start Free Trial
            </button>
          )}
        </div>
      </div>

      {/* Mobile horizontal quick-nav */}
      <nav className="flex md:hidden items-center gap-4 px-6 py-2 bg-[#ffe17c] border-b-2 border-black overflow-x-auto text-xs font-bold text-black">
        {navLinks.map((item) => (
          <button
            key={item.label}
            type="button"
            onClick={() => handleLinkClick(item)}
            className={`whitespace-nowrap shrink-0 cursor-pointer ${
              currentRoute === item.route && !item.anchor ? 'underline decoration-2' : ''
            }`}
          >
            {item.label}
          </button>
        ))}
      </nav>
    </header>
  );
}
