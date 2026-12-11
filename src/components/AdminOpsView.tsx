import React, { useEffect, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { AlertTriangle, CheckCircle2, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { postApiJson } from '../lib/apiClient';
import { db } from '../lib/firebase';
import { formatFirestoreActionError, handleFirestoreError, OperationType } from '../lib/firestoreError';
import {
  ConciergeRequest,
  InteractionLog,
  MatchProfile,
  WaitlistEntry,
} from '../types';

export function AdminOpsView() {
  const { firebaseUser, getFreshToken } = useAuth();
  const currentAdminUid = firebaseUser?.uid || '';

  const [tab, setTab] = useState<'pool' | 'concierge' | 'logs'>('pool');
  const [profiles, setProfiles] = useState<MatchProfile[]>([]);
  const [conciergeList, setConciergeList] = useState<ConciergeRequest[]>([]);
  const [interactions, setInteractions] = useState<InteractionLog[]>([]);
  const [waitlist, setWaitlist] = useState<WaitlistEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmDeleteProfile, setConfirmDeleteProfile] = useState<MatchProfile | null>(null);
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);
  const [adminNotice, setAdminNotice] = useState<string | null>(null);
  const [adminError, setAdminError] = useState<string | null>(null);

  // Concierge proposal editor state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [venueInput, setVenueInput] = useState('');
  const [timeInput, setTimeInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [aiIdeas, setAiIdeas] = useState<
    Array<{ venueStyle: string; whyItFits: string; suggestedTime: string }>
  >([]);
  const [assisting, setAssisting] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [profSnap, concSnap, intSnap, wlSnap] = await Promise.all([
        getDocs(collection(db, 'profiles')),
        getDocs(collection(db, 'conciergeRequests')),
        getDocs(collection(db, 'interactions')),
        getDocs(collection(db, 'waitlist')),
      ]);

      setProfiles(
        profSnap.docs
          .map((d) => d.data() as MatchProfile)
          .filter((p) => !p.isStarterPool && !p.userId.startsWith('starter_')),
      );
      setConciergeList(
        concSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ConciergeRequest, 'id'>) })),
      );
      setInteractions(
        intSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<InteractionLog, 'id'>) })),
      );
      setWaitlist(
        wlSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<WaitlistEntry, 'id'>) })),
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'admin-collections');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const handleToggleProfileActive = async (p: MatchProfile) => {
    try {
      const nextActive = !p.activeForMatching;
      await updateDoc(doc(db, 'profiles', p.userId), {
        activeForMatching: nextActive,
        accountStatus: nextActive ? 'active' : 'paused',
        updatedAt: serverTimestamp(),
      });
      await loadAll();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `profiles/${p.userId}`);
    }
  };

  const handleDeleteAccount = async (target: MatchProfile) => {
    const targetUid = target.userId;
    if (!targetUid || targetUid === currentAdminUid) return;

    setDeletingUserId(targetUid);
    setAdminError(null);
    setAdminNotice(null);

    try {
      const deleteInBatches = async (refs: Array<ReturnType<typeof doc>>) => {
        for (let i = 0; i < refs.length; i += 400) {
          const chunk = refs.slice(i, i + 400);
          const batch = writeBatch(db);
          chunk.forEach((r) => batch.delete(r));
          await batch.commit();
        }
      };

      const refsToDelete: Array<ReturnType<typeof doc>> = [];

      // 1. Matches & their message subcollections
      const matchesSnap = await getDocs(
        query(collection(db, 'matches'), where('participants', 'array-contains', targetUid)),
      );
      for (const mDoc of matchesSnap.docs) {
        const msgSnap = await getDocs(collection(db, 'matches', mDoc.id, 'messages'));
        msgSnap.docs.forEach((msg) => refsToDelete.push(msg.ref));
        refsToDelete.push(mDoc.ref);
      }

      // 2. Concierge requests & interactions
      const [concSnap, intSnap, swFromSnap, swToSnap, blOutSnap, blInSnap, sessSnap, turnsSnap] =
        await Promise.all([
          getDocs(
            query(
              collection(db, 'conciergeRequests'),
              where('participants', 'array-contains', targetUid),
            ),
          ),
          getDocs(query(collection(db, 'interactions'), where('userId', '==', targetUid))),
          getDocs(query(collection(db, 'swipes'), where('fromUserId', '==', targetUid))),
          getDocs(query(collection(db, 'swipes'), where('toUserId', '==', targetUid))),
          getDocs(query(collection(db, 'blocks'), where('blockerId', '==', targetUid))),
          getDocs(query(collection(db, 'blocks'), where('blockedId', '==', targetUid))),
          getDocs(collection(db, 'users', targetUid, 'sessions')),
          getDocs(collection(db, 'users', targetUid, 'interviewTurns')),
        ]);

      [
        ...concSnap.docs,
        ...intSnap.docs,
        ...swFromSnap.docs,
        ...swToSnap.docs,
        ...blOutSnap.docs,
        ...blInSnap.docs,
        ...sessSnap.docs,
        ...turnsSnap.docs,
      ].forEach((d) => refsToDelete.push(d.ref));

      // Deduplicate doc paths before batching
      const seenPaths = new Set<string>();
      const uniqueRefs = refsToDelete.filter((r) => {
        if (seenPaths.has(r.path)) return false;
        seenPaths.add(r.path);
        return true;
      });
      await deleteInBatches(uniqueRefs);

      // Delete top-level account & waitlist docs individually (may not exist for every user)
      await Promise.allSettled([
        deleteDoc(doc(db, 'waitlist', `wait_${targetUid}`)),
        ...waitlist
          .filter((w) => w.userId === targetUid)
          .map((w) => deleteDoc(doc(db, 'waitlist', w.id))),
        deleteDoc(doc(db, 'preferences', targetUid)),
        deleteDoc(doc(db, 'profiles', targetUid)),
        deleteDoc(doc(db, 'users', targetUid)),
      ]);

      setConfirmDeleteProfile(null);
      setAdminNotice(
        `Deleted ${target.firstName}'s account and all associated profile, match, swipe, and chat records.`,
      );
      await loadAll();
    } catch (err) {
      setAdminError(
        formatFirestoreActionError(
          err,
          OperationType.DELETE,
          `users/${targetUid}`,
          'Unable to complete account deletion right now.',
        ),
      );
    } finally {
      setDeletingUserId(null);
    }
  };

  const handleAiConciergeAssist = async (req: ConciergeRequest) => {
    setAssisting(true);
    setAiIdeas([]);
    try {
      const token = await getFreshToken();
      if (!token) return;
      const data = await postApiJson<{
        suggestions?: Array<{ venueStyle: string; whyItFits: string; suggestedTime: string }>;
      }>(
        '/api/concierge/suggest',
        token,
        {
          neighborhood: req.neighborhood,
          vibe: req.vibe,
          availability: req.availability,
          highlights: [],
        },
        {
          timeoutMs: 45000,
          fallbackError: 'Unable to generate concierge suggestions.',
        },
      );
      setAiIdeas(data.suggestions || []);
    } catch {
      setAiIdeas([]);
    } finally {
      setAssisting(false);
    }
  };

  const handleSaveProposal = async (req: ConciergeRequest, nextStatus: 'proposed' | 'confirmed') => {
    try {
      await updateDoc(doc(db, 'conciergeRequests', req.id), {
        proposedVenue: venueInput.trim().slice(0, 200),
        proposedTime: timeInput.trim().slice(0, 120),
        conciergeNote: noteInput.trim().slice(0, 500),
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
      setEditingId(null);
      setAiIdeas([]);
      await loadAll();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `conciergeRequests/${req.id}`);
    }
  };

  if (loading) {
    return (
      <div className="min-h-[calc(100vh-5rem)] bg-white py-14 px-6">
        <div className="max-w-6xl mx-auto h-64 rounded-2xl bg-[#b7c6c2] border-2 border-black animate-pulse" />
      </div>
    );
  }

  return (
    <div className="min-h-[calc(100vh-5rem)] bg-white py-12 px-6">
      <div className="max-w-6xl mx-auto">
        <div className="mb-8 border-b-2 border-black pb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="font-mono text-xs font-bold uppercase text-black/70 mb-2">
              Internal Operations · Moderation &amp; Date Concierge
            </p>
            <h1 className="font-display text-4xl font-extrabold tracking-tighter text-black">
              Admin Ops Console
            </h1>
          </div>

          <button
            type="button"
            onClick={() => void loadAll()}
            className="nb-btn-yellow inline-flex items-center gap-2 px-5 py-2.5 text-xs font-bold cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh Member Pool</span>
          </button>
        </div>

        {/* Segmented View Tabs */}
        <div className="inline-flex flex-wrap gap-2 p-1.5 bg-[#171e19] border-2 border-black rounded-xl mb-8">
          {[
            { key: 'pool', label: `Member Pool (${profiles.length})` },
            { key: 'concierge', label: `Concierge Queue (${conciergeList.length})` },
            { key: 'logs', label: `Interactions & Waitlist (${interactions.length + waitlist.length})` },
          ].map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key as 'pool' | 'concierge' | 'logs')}
              className={`px-4 py-2 text-xs font-bold rounded-lg border-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                tab === item.key
                  ? 'bg-[#ffe17c] text-black border-black'
                  : 'border-transparent text-[#b7c6c2] hover:text-white'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {adminError && (
          <div className="mb-6 p-4 rounded-xl bg-white border-2 border-black nb-shadow-sm text-xs font-bold text-[#B91C1C]">
            {adminError}
          </div>
        )}

        {adminNotice && (
          <div className="mb-6 p-4 rounded-xl bg-[#b7c6c2] border-2 border-black nb-shadow-sm text-xs font-bold text-black flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{adminNotice}</span>
          </div>
        )}

        {tab === 'pool' && (
          <div className="space-y-5">
            {confirmDeleteProfile && (
              <div className="p-5 bg-[#ffe17c] border-2 border-black nb-shadow-lg rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-5 h-5 text-[#B91C1C] shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-extrabold text-black">
                      Confirm permanent deletion of {confirmDeleteProfile.firstName}&apos;s account?
                    </p>
                    <p className="text-xs font-medium text-black/80 mt-0.5">
                      This removes their profile, preferences, swipes, matches, private chats, and signs them out immediately.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    disabled={deletingUserId !== null}
                    onClick={() => setConfirmDeleteProfile(null)}
                    className="nb-btn-secondary px-4 py-2 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={deletingUserId !== null}
                    onClick={() => void handleDeleteAccount(confirmDeleteProfile)}
                    className="px-4 py-2 bg-[#B91C1C] text-white border-2 border-black rounded-xl text-xs font-bold hover:bg-black transition-colors cursor-pointer disabled:opacity-60"
                  >
                    {deletingUserId === confirmDeleteProfile.userId
                      ? 'Deleting Account...'
                      : 'Permanently Delete'}
                  </button>
                </div>
              </div>
            )}

            <div className="bg-white border-2 border-black nb-shadow-lg rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-[#ffe17c] text-xs font-bold text-black border-b-2 border-black">
                    <tr>
                      <th className="px-5 py-3.5">Member</th>
                      <th className="px-5 py-3.5">City · Age</th>
                      <th className="px-5 py-3.5">Intent</th>
                      <th className="px-5 py-3.5">Vector Dim</th>
                      <th className="px-5 py-3.5">Pool Status</th>
                      <th className="px-5 py-3.5 text-right">Moderation</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y-2 divide-black/10">
                    {profiles.map((p) => {
                      const isSelf = p.userId === currentAdminUid;
                      return (
                        <tr key={p.userId} className="hover:bg-[#ffe17c]/20">
                          <td className="px-5 py-3.5 font-bold text-black">
                            <span>{p.firstName}</span>
                            {isSelf && (
                              <span className="ml-2 px-1.5 py-0.5 bg-[#b7c6c2] border border-black rounded text-[10px] font-mono font-bold">
                                You
                              </span>
                            )}
                          </td>
                          <td className="px-5 py-3.5 text-xs font-bold text-black/75 tabular-nums">
                            {p.city} · {p.age}
                          </td>
                          <td className="px-5 py-3.5 text-xs font-bold text-black/75">
                            {p.relationshipIntent}
                          </td>
                          <td className="px-5 py-3.5 text-xs font-mono font-bold tabular-nums text-black/80">
                            {p.embedding?.length || 0}
                          </td>
                          <td className="px-5 py-3.5 text-xs font-bold">
                            <span
                              className={
                                p.activeForMatching
                                  ? 'text-[#1E6B4B]'
                                  : 'text-black/60'
                              }
                            >
                              {p.activeForMatching ? 'Active' : 'Paused'}
                            </span>
                          </td>
                          <td className="px-5 py-3.5 text-right">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => handleToggleProfileActive(p)}
                                className="px-3 py-1 text-xs font-bold bg-[#ffe17c] border-2 border-black rounded-lg hover:bg-black hover:text-[#ffe17c] transition-colors cursor-pointer"
                              >
                                {p.activeForMatching ? 'Pause' : 'Activate'}
                              </button>
                              <button
                                type="button"
                                disabled={isSelf || deletingUserId !== null}
                                title={
                                  isSelf
                                    ? 'You cannot delete your active admin session'
                                    : `Delete ${p.firstName}'s account`
                                }
                                onClick={() => setConfirmDeleteProfile(p)}
                                className="inline-flex items-center gap-1 px-3 py-1 text-xs font-bold bg-white text-[#B91C1C] border-2 border-black rounded-lg hover:bg-[#B91C1C] hover:text-white transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Delete</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {tab === 'concierge' && (
          <div className="space-y-5">
            {conciergeList.length === 0 ? (
              <div className="bg-[#b7c6c2] border-2 border-black nb-shadow-sm rounded-2xl p-8 text-sm font-bold text-black">
                No date concierge requests submitted yet.
              </div>
            ) : (
              conciergeList.map((req) => (
                <div
                  key={req.id}
                  className="bg-white border-2 border-black nb-shadow-sm rounded-2xl p-6 space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-xs font-mono font-bold text-black/70">
                        Match {req.matchId.slice(0, 12)}
                      </p>
                      <h3 className="font-display text-xl font-extrabold text-black">
                        {req.neighborhood} · {req.vibe}
                      </h3>
                      <p className="text-xs font-bold text-black/75">
                        Availability: {req.availability}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="px-2.5 py-1 bg-[#b7c6c2] border-2 border-black rounded-lg text-xs font-mono font-bold uppercase text-black">
                        {req.status}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(req.id);
                          setVenueInput(req.proposedVenue || '');
                          setTimeInput(req.proposedTime || '');
                          setNoteInput(req.conciergeNote || '');
                          setAiIdeas([]);
                        }}
                        className="nb-btn-yellow px-4 py-2 text-xs font-bold cursor-pointer"
                      >
                        Propose Venue
                      </button>
                    </div>
                  </div>

                  {editingId === req.id && (
                    <div className="pt-4 border-t-2 border-black space-y-4">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-xs font-bold uppercase text-black/75">
                          Concierge Proposal Editor
                        </span>
                        <button
                          type="button"
                          disabled={assisting}
                          onClick={() => handleAiConciergeAssist(req)}
                          className="nb-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold cursor-pointer"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>{assisting ? 'Generating Ideas...' : 'AI Venue Assist'}</span>
                        </button>
                      </div>

                      {aiIdeas.length > 0 && (
                        <div className="grid sm:grid-cols-3 gap-3">
                          {aiIdeas.map((idea, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => {
                                setVenueInput(idea.venueStyle);
                                setTimeInput(idea.suggestedTime);
                                setNoteInput(idea.whyItFits);
                              }}
                              className="text-left p-3.5 rounded-xl bg-[#b7c6c2] border-2 border-black hover:bg-[#ffe17c] transition-colors text-xs space-y-1 cursor-pointer"
                            >
                              <p className="font-bold text-black">{idea.venueStyle}</p>
                              <p className="font-medium text-black/80">{idea.whyItFits}</p>
                              <p className="font-mono font-bold text-black">{idea.suggestedTime}</p>
                            </button>
                          ))}
                        </div>
                      )}

                      <div className="grid sm:grid-cols-2 gap-3">
                        <input
                          type="text"
                          value={venueInput}
                          onChange={(e) => setVenueInput(e.target.value)}
                          placeholder="Proposed Venue"
                          className="px-3.5 py-2.5 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                        />
                        <input
                          type="text"
                          value={timeInput}
                          onChange={(e) => setTimeInput(e.target.value)}
                          placeholder="Proposed Day & Time"
                          className="px-3.5 py-2.5 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                        />
                      </div>
                      <input
                        type="text"
                        value={noteInput}
                        onChange={(e) => setNoteInput(e.target.value)}
                        placeholder="Concierge note for both members"
                        className="w-full px-3.5 py-2.5 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                      />
                      <div className="flex gap-3">
                        <button
                          type="button"
                          onClick={() => handleSaveProposal(req, 'proposed')}
                          className="nb-btn-yellow px-4 py-2 text-xs font-bold cursor-pointer"
                        >
                          Send Proposal
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveProposal(req, 'confirmed')}
                          className="nb-btn-primary px-4 py-2 text-xs font-bold cursor-pointer"
                        >
                          Mark Confirmed
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'logs' && (
          <div className="grid lg:grid-cols-2 gap-6">
            <div className="bg-white border-2 border-black nb-shadow-lg rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 bg-[#171e19] text-white border-b-2 border-black">
                <h2 className="font-display text-lg font-extrabold">Match Interactions</h2>
              </div>
              <div className="divide-y-2 divide-black/10">
                {interactions.length === 0 ? (
                  <p className="p-5 text-xs font-bold text-black/70">
                    No match interactions logged yet.
                  </p>
                ) : (
                  interactions.map((log) => (
                    <div key={log.id} className="px-5 py-3.5 text-xs flex justify-between gap-4">
                      <div>
                        <span className="font-mono font-bold text-black">
                          {log.eventType}
                        </span>
                        <p className="font-medium text-black/75 mt-0.5">{log.notes}</p>
                      </div>
                      <span className="font-mono font-bold tabular-nums px-2 py-0.5 bg-[#ffe17c] border border-black rounded-md self-start text-black">
                        {log.rating}/5
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="bg-white border-2 border-black nb-shadow-lg rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 bg-[#171e19] text-white border-b-2 border-black">
                <h2 className="font-display text-lg font-extrabold">City Waitlist</h2>
              </div>
              <div className="divide-y-2 divide-black/10">
                {waitlist.length === 0 ? (
                  <p className="p-5 text-xs font-bold text-black/70">No waitlist entries yet.</p>
                ) : (
                  waitlist.map((w) => (
                    <div
                      key={w.id}
                      className="px-5 py-3.5 text-xs flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-black">
                          {w.name} · {w.email}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-lg border border-black font-mono text-[10px] font-bold uppercase ${
                            w.source === 'no_match_pool'
                              ? 'bg-[#ffe17c] text-black'
                              : 'bg-[#b7c6c2] text-black'
                          }`}
                        >
                          {w.source === 'no_match_pool' ? 'Waiting List' : 'Landing'}
                        </span>
                      </div>
                      <span className="font-mono font-bold text-black/75">{w.city}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
