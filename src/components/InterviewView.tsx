import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { ArrowRight, Camera, CheckCircle2, Pencil, RotateCcw, Send, X } from 'lucide-react';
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
import { GenderOption, InterviewTurn, MatchProfile, RelationshipIntent } from '../types';
import { ProfileAvatar } from './ProfileAvatar';

interface InterviewViewProps {
  onCompleteNavigate: () => void;
}

export function InterviewView({ onCompleteNavigate }: InterviewViewProps) {
  const { firebaseUser, userAccount, getFreshToken } = useAuth();
  const uid = firebaseUser?.uid || '';

  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<MatchProfile | null>(null);
  const [turns, setTurns] = useState<InterviewTurn[]>([]);

  // Basics & Edit Profile form state
  const [firstName, setFirstName] = useState('');
  const [ageInput, setAgeInput] = useState<string>('29');
  const [gender, setGender] = useState<GenderOption>('woman');
  const [city, setCity] = useState('');
  const [occupation, setOccupation] = useState('');
  const [relationshipIntent, setRelationshipIntent] = useState<RelationshipIntent>('long-term');
  const [photoUrl, setPhotoUrl] = useState<string>('');
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoNotice, setPhotoNotice] = useState<string | null>(null);
  const [basicsSaved, setBasicsSaved] = useState(false);
  const [editingProfile, setEditingProfile] = useState(false);
  const [savingProfileEdit, setSavingProfileEdit] = useState(false);
  const [bioSummaryInput, setBioSummaryInput] = useState('');
  const [commStyleInput, setCommStyleInput] = useState('');
  const [lifestyleInput, setLifestyleInput] = useState('');
  const [coreValuesInput, setCoreValuesInput] = useState('');

  // Interview interaction state
  const [draftReply, setDraftReply] = useState('');
  const [sendingTurn, setSendingTurn] = useState(false);
  const [synthesizing, setSynthesizing] = useState(false);
  const [readyToComplete, setReadyToComplete] = useState(false);
  const [suggestedTopic, setSuggestedTopic] = useState('Getting Started');
  const [error, setError] = useState<string | null>(null);

  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns.length, sendingTurn]);

  useEffect(() => {
    if (!uid) return;
    let active = true;

    async function loadData() {
      setLoading(true);
      try {
        const profileSnap = await runWithTokenRetry(() => getDoc(doc(db, 'profiles', uid)));
        if (active && profileSnap.exists()) {
          const p = profileSnap.data() as MatchProfile;
          setProfile(p);
          setFirstName(p.firstName);
          setAgeInput(String(p.age));
          setGender(p.gender === 'man' || p.gender === 'woman' ? p.gender : 'woman');
          setCity(p.city);
          setOccupation(p.occupation);
          setRelationshipIntent(p.relationshipIntent);
          setPhotoUrl(p.photoUrl || '');
          setBioSummaryInput(p.bioSummary || '');
          setCommStyleInput(p.communicationStyle || '');
          setLifestyleInput(p.lifestyleRhythm || '');
          setCoreValuesInput((p.coreValues || []).join(', '));
          setBasicsSaved(true);
        } else if (active) {
          setFirstName(userAccount?.displayName || firebaseUser?.displayName || '');
        }

        const turnsSnap = await runWithTokenRetry(() =>
          getDocs(
            query(
              collection(db, 'users', uid, 'interviewTurns'),
              where('userId', '==', uid),
            ),
          ),
        );
        if (active) {
          const loadedTurns = turnsSnap.docs
            .map((d) => ({
              id: d.id,
              ...(d.data() as InterviewTurn),
            }))
            .sort((a, b) => a.turnIndex - b.turnIndex);
          setTurns(loadedTurns);
          if (loadedTurns.filter((t) => t.role === 'user').length >= 5) {
            setReadyToComplete(true);
          }
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, `profiles/${uid}`);
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadData();
    return () => {
      active = false;
    };
  }, [uid, userAccount?.displayName, firebaseUser?.displayName]);

  const requestNextAssistantTurn = async (
    currentTurns: InterviewTurn[],
    nameVal: string,
    cityVal: string,
    intentVal: RelationshipIntent,
  ) => {
    const token = await getFreshToken();
    if (!token) throw new Error('Authentication session unavailable.');

    return postApiJson<{
      reply: string;
      readyToComplete: boolean;
      suggestedTopic: string;
    }>(
      '/api/interview/turn',
      token,
      {
        turns: currentTurns.map((t) => ({ role: t.role, content: t.content })),
        firstName: nameVal,
        city: cityVal,
        relationshipIntent: intentVal,
      },
      {
        timeoutMs: 45000,
        fallbackError: 'Unable to reach interview service.',
      },
    );
  };

  const persistTurn = async (turnIndex: number, role: 'user' | 'assistant', content: string) => {
    const turnId = `turn_${turnIndex}_${crypto.randomUUID().slice(0, 8)}`;
    const cleanContent = content.trim().slice(0, 4000) || '...';
    const turnDoc: InterviewTurn = {
      userId: uid,
      turnIndex,
      role,
      content: cleanContent,
      createdAt: serverTimestamp(),
    };
    try {
      await runWithTokenRetry(() => setDoc(doc(db, 'users', uid, 'interviewTurns', turnId), turnDoc));
      return { id: turnId, ...turnDoc };
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${uid}/interviewTurns/${turnId}`);
    }
  };

  const handleSaveBasicsAndOpenInterview = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const parsedAge = ageInput.trim() === '' ? NaN : Number(ageInput);
    if (!firstName.trim() || !city.trim() || !Number.isFinite(parsedAge) || parsedAge < 18 || parsedAge > 99) {
      setError('Please enter your first name, a valid age (18–99), and your city.');
      return;
    }
    if (!isValidProfilePhotoDataUrl(photoUrl)) {
      setError('Please upload a dating profile picture before beginning your interview.');
      return;
    }
    const cleanAge = Math.round(parsedAge);

    setSendingTurn(true);
    try {
      const profileRef = doc(db, 'profiles', uid);
      await runWithTokenRetry(async () => {
        const existingSnap = await getDoc(profileRef);
        if (!existingSnap.exists()) {
          await setDoc(profileRef, {
            userId: uid,
            firstName: firstName.trim().slice(0, 40),
            age: cleanAge,
            gender,
            city: city.trim().slice(0, 80),
            occupation: occupation.trim().slice(0, 80),
            bioSummary: '',
            communicationStyle: '',
            lifestyleRhythm: '',
            relationshipIntent,
            coreValues: [],
            embedding: [],
            interviewCompleted: false,
            activeForMatching: false,
            isStarterPool: false,
            ...(photoUrl ? { photoUrl } : {}),
            accountStatus: userAccount?.status === 'suspended' ? 'suspended' : 'active',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          const ex = existingSnap.data() as Partial<MatchProfile>;
          await updateDoc(profileRef, {
            firstName: firstName.trim().slice(0, 40),
            age: cleanAge,
            gender,
            city: city.trim().slice(0, 80),
            occupation: occupation.trim().slice(0, 80),
            relationshipIntent,
            ...(ex.bioSummary === undefined ? { bioSummary: '' } : {}),
            ...(ex.communicationStyle === undefined ? { communicationStyle: '' } : {}),
            ...(ex.lifestyleRhythm === undefined ? { lifestyleRhythm: '' } : {}),
            ...(ex.coreValues === undefined ? { coreValues: [] } : {}),
            ...(ex.embedding === undefined ? { embedding: [] } : {}),
            ...(ex.interviewCompleted === undefined ? { interviewCompleted: false } : {}),
            ...(ex.activeForMatching === undefined ? { activeForMatching: false } : {}),
            ...(photoUrl ? { photoUrl } : {}),
            updatedAt: serverTimestamp(),
          });
        }
      });

      setBasicsSaved(true);

      if (turns.length === 0) {
        const aiTurn = await requestNextAssistantTurn(
          [],
          firstName.trim(),
          city.trim(),
          relationshipIntent,
        );
        const saved = await persistTurn(0, 'assistant', aiTurn.reply);
        setTurns([saved]);
        setSuggestedTopic(aiTurn.suggestedTopic);
      }
    } catch (err) {
      setError(
        formatFirestoreActionError(
          err,
          OperationType.WRITE,
          `profiles/${uid}`,
          'Unable to save basics.',
        ),
      );
    } finally {
      setSendingTurn(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draftReply.trim();
    if (!trimmed || sendingTurn) return;

    setError(null);
    setSendingTurn(true);
    setDraftReply('');

    try {
      const nextIdx = turns.length;
      const userTurn = await persistTurn(nextIdx, 'user', trimmed);
      const updatedTurns = [...turns, userTurn];
      setTurns(updatedTurns);

      const aiData = await requestNextAssistantTurn(
        updatedTurns,
        firstName.trim(),
        city.trim(),
        relationshipIntent,
      );
      const assistantTurn = await persistTurn(nextIdx + 1, 'assistant', aiData.reply);
      setTurns([...updatedTurns, assistantTurn]);
      setReadyToComplete(aiData.readyToComplete);
      setSuggestedTopic(aiData.suggestedTopic);
    } catch (err) {
      setError(
        formatFirestoreActionError(
          err,
          OperationType.WRITE,
          `users/${uid}/interviewTurns`,
          'Failed to send reply.',
        ),
      );
      setDraftReply(trimmed);
    } finally {
      setSendingTurn(false);
    }
  };

  const handleSynthesizeProfile = async () => {
    setError(null);
    if (!isValidProfilePhotoDataUrl(photoUrl)) {
      setError('A dating profile picture is required to complete your profile. Please upload one below.');
      return;
    }
    setSynthesizing(true);
    try {
      const token = await getFreshToken();
      if (!token) throw new Error('Authentication session unavailable.');

      const parsedAge = ageInput.trim() === '' ? 29 : Number(ageInput);
      const safeAge = Number.isFinite(parsedAge) ? Math.min(99, Math.max(18, Math.round(parsedAge))) : 29;

      const extracted = await postApiJson<{
        bioSummary: string;
        communicationStyle: string;
        lifestyleRhythm: string;
        coreValues: string[];
        embedding: number[];
      }>(
        '/api/interview/extract',
        token,
        {
          turns: turns.map((t) => ({ role: t.role, content: t.content })),
          basics: {
            firstName: firstName.trim(),
            age: safeAge,
            city: city.trim(),
            occupation: occupation.trim(),
            relationshipIntent,
          },
        },
        {
          timeoutMs: 45000,
          fallbackError: 'Failed to synthesize profile.',
        },
      );

      const safeCoreValues = Array.isArray(extracted.coreValues)
        ? extracted.coreValues
            .map((v) => String(v || '').trim().slice(0, 60))
            .filter(Boolean)
            .slice(0, 10)
        : [];
      const safeEmbedding = Array.isArray(extracted.embedding)
        ? extracted.embedding.filter((n) => typeof n === 'number' && Number.isFinite(n)).slice(0, 4096)
        : [];

      const updatedFields = {
        firstName: firstName.trim().slice(0, 40),
        age: safeAge,
        gender,
        city: city.trim().slice(0, 80),
        occupation: occupation.trim().slice(0, 80),
        bioSummary: String(extracted.bioSummary || '').trim().slice(0, 1200),
        communicationStyle: String(extracted.communicationStyle || '').trim().slice(0, 400),
        lifestyleRhythm: String(extracted.lifestyleRhythm || '').trim().slice(0, 400),
        relationshipIntent,
        coreValues: safeCoreValues,
        embedding: safeEmbedding,
        interviewCompleted: true,
        activeForMatching: userAccount?.status !== 'paused' && userAccount?.status !== 'suspended',
        ...(photoUrl ? { photoUrl } : {}),
        accountStatus: userAccount?.status ?? 'active',
      };

      const profileRef = doc(db, 'profiles', uid);
      await runWithTokenRetry(async () => {
        try {
          await updateDoc(profileRef, {
            ...updatedFields,
            updatedAt: serverTimestamp(),
          });
        } catch (writeErr) {
          const code = (writeErr as { code?: string })?.code;
          if (code === 'not-found') {
            await setDoc(profileRef, {
              userId: uid,
              isStarterPool: false,
              ...updatedFields,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } else {
            throw writeErr;
          }
        }
      });

      setProfile({
        userId: uid,
        isStarterPool: false,
        ...updatedFields,
      });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setError(
        formatFirestoreActionError(
          err,
          OperationType.WRITE,
          `profiles/${uid}`,
          'Unable to finalize your profile.',
        ),
      );
    } finally {
      setSynthesizing(false);
    }
  };

  const handleRestartInterview = async () => {
    setError(null);
    setSendingTurn(true);
    try {
      await runWithTokenRetry(async () => {
        const snap = await getDocs(
          query(collection(db, 'users', uid, 'interviewTurns'), where('userId', '==', uid)),
        );
        const batch = writeBatch(db);
        snap.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
      });

      setTurns([]);
      setReadyToComplete(false);
      setProfile((prev) => (prev ? { ...prev, interviewCompleted: false } : prev));

      const aiTurn = await requestNextAssistantTurn(
        [],
        firstName.trim(),
        city.trim(),
        relationshipIntent,
      );
      const saved = await persistTurn(0, 'assistant', aiTurn.reply);
      setTurns([saved]);
      setSuggestedTopic(aiTurn.suggestedTopic);
    } catch (err) {
      setError(
        formatFirestoreActionError(
          err,
          OperationType.WRITE,
          `users/${uid}/interviewTurns`,
          'Unable to restart interview.',
        ),
      );
    } finally {
      setSendingTurn(false);
    }
  };

  const handlePhotoFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>,
    persistImmediately: boolean,
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setError(null);
    setPhotoNotice(null);
    setPhotoBusy(true);
    try {
      const compressed = await compressProfilePhoto(file);
      setPhotoUrl(compressed);

      if (persistImmediately && uid) {
        await runWithTokenRetry(() =>
          updateDoc(doc(db, 'profiles', uid), {
            photoUrl: compressed,
            updatedAt: serverTimestamp(),
          }),
        );
        setProfile((prev) => (prev ? { ...prev, photoUrl: compressed } : prev));
        setPhotoNotice('Dating profile photo saved. Matches can see it in discovery and match cards.');
      }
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
      setPhotoBusy(false);
    }
  };

  const openEditProfile = () => {
    if (!profile) return;
    setError(null);
    setPhotoNotice(null);
    setFirstName(profile.firstName);
    setAgeInput(String(profile.age));
    setGender(profile.gender === 'man' || profile.gender === 'woman' ? profile.gender : 'woman');
    setCity(profile.city);
    setOccupation(profile.occupation);
    setRelationshipIntent(profile.relationshipIntent);
    setPhotoUrl(profile.photoUrl || '');
    setBioSummaryInput(profile.bioSummary || '');
    setCommStyleInput(profile.communicationStyle || '');
    setLifestyleInput(profile.lifestyleRhythm || '');
    setCoreValuesInput((profile.coreValues || []).join(', '));
    setEditingProfile(true);
  };

  const handleSaveProfileEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || !uid) return;
    setError(null);
    setPhotoNotice(null);

    const cleanFirstName = firstName.trim().slice(0, 40);
    const cleanCity = city.trim().slice(0, 80);
    const parsedAge = ageInput.trim() === '' ? NaN : Number(ageInput);

    if (!cleanFirstName || !cleanCity || !Number.isFinite(parsedAge) || parsedAge < 18 || parsedAge > 99) {
      setError('First name, city, and a valid age (18–99) are required.');
      return;
    }
    if (!isValidProfilePhotoDataUrl(photoUrl)) {
      setError('A dating profile picture is required.');
      return;
    }

    const cleanAge = Math.round(parsedAge);
    const cleanOccupation = occupation.trim().slice(0, 80);
    const cleanBio = bioSummaryInput.trim().slice(0, 1200);
    const cleanComm = commStyleInput.trim().slice(0, 400);
    const cleanLifestyle = lifestyleInput.trim().slice(0, 400);
    const cleanCoreValues = coreValuesInput
      .split(',')
      .map((s) => s.trim().slice(0, 60))
      .filter(Boolean)
      .slice(0, 10);

    setSavingProfileEdit(true);
    try {
      await runWithTokenRetry(async () => {
        await updateDoc(doc(db, 'profiles', uid), {
          firstName: cleanFirstName,
          age: cleanAge,
          gender,
          city: cleanCity,
          occupation: cleanOccupation,
          relationshipIntent,
          photoUrl,
          bioSummary: cleanBio,
          communicationStyle: cleanComm,
          lifestyleRhythm: cleanLifestyle,
          coreValues: cleanCoreValues,
          updatedAt: serverTimestamp(),
        });

        await updateDoc(doc(db, 'users', uid), {
          displayName: cleanFirstName,
          updatedAt: serverTimestamp(),
        }).catch(() => {});

        const prefRef = doc(db, 'preferences', uid);
        const prefSnap = await getDoc(prefRef);
        if (prefSnap.exists()) {
          await updateDoc(prefRef, {
            preferredGenders: [gender === 'man' ? 'woman' : 'man'],
            updatedAt: serverTimestamp(),
          });
        }
      });

      setProfile({
        ...profile,
        firstName: cleanFirstName,
        age: cleanAge,
        gender,
        city: cleanCity,
        occupation: cleanOccupation,
        relationshipIntent,
        photoUrl,
        bioSummary: cleanBio,
        communicationStyle: cleanComm,
        lifestyleRhythm: cleanLifestyle,
        coreValues: cleanCoreValues,
      });
      setEditingProfile(false);
      setPhotoNotice('Profile updated and synced with your matching preferences.');
    } catch (err) {
      setError(
        formatFirestoreActionError(
          err,
          OperationType.UPDATE,
          `profiles/${uid}`,
          'Unable to save profile changes right now.',
        ),
      );
    } finally {
      setSavingProfileEdit(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-[calc(100vh-5rem)] bg-white py-14 px-6">
        <div className="max-w-5xl mx-auto h-48 rounded-2xl bg-[#b7c6c2] border-2 border-black animate-pulse" />
      </div>
    );
  }

  const userTurnCount = turns.filter((t) => t.role === 'user').length;

  return (
    <div className="min-h-[calc(100vh-5rem)] bg-white py-12 px-6">
      <div className="max-w-5xl mx-auto">
        <div className="mb-8 flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b-2 border-black pb-6">
          <div>
            <p className="font-mono text-xs font-bold uppercase text-black/70 mb-2">
              01 · Conversational Onboarding
            </p>
            <h1 className="font-display text-4xl font-extrabold tracking-tighter text-black">
              Your Resonance Interview
            </h1>
          </div>
          <div className="px-4 py-2 bg-[#ffe17c] border-2 border-black nb-shadow-sm rounded-xl text-xs font-bold text-black flex items-center gap-2.5 tabular-nums">
            <span>Topic: {suggestedTopic}</span>
            <span aria-hidden="true">·</span>
            <span>{Math.min(userTurnCount, 5)}/5 answered</span>
          </div>
        </div>

        {error && (
          <div className="mb-6 p-4 rounded-xl bg-white border-2 border-black nb-shadow-sm text-xs font-bold text-[#B91C1C]">
            {error}
          </div>
        )}

        {photoNotice && (
          <div className="mb-6 p-4 rounded-xl bg-[#b7c6c2] border-2 border-black nb-shadow-sm text-xs font-bold text-black flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{photoNotice}</span>
          </div>
        )}

        {/* Completed Profile Portrait View */}
        {profile?.interviewCompleted && (
          <div className="mb-10 bg-[#b7c6c2] border-2 border-black nb-shadow-lg rounded-2xl p-8">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6 pb-5 border-b-2 border-black">
              <div className="flex items-center gap-4">
                <ProfileAvatar
                  name={profile.firstName}
                  photoUrl={photoUrl || profile.photoUrl}
                  sizeClass="w-16 h-16"
                  textClass="text-2xl"
                />
                <div>
                  <h2 className="font-display text-2xl font-extrabold tracking-tight text-black">
                    Synthesized Member Portrait
                  </h2>
                  <p className="text-xs font-mono font-bold text-black/80 tabular-nums">
                    {profile.firstName} · {profile.age} · {profile.city} ·{' '}
                    {profile.embedding.length}-dim semantic vector stored
                  </p>
                  <p className="text-[11px] font-bold text-black/70 mt-0.5">
                    Dating photo visible only in 1-to-1 matching (excluded from Community Circles).
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => (editingProfile ? setEditingProfile(false) : openEditProfile())}
                  className="nb-btn-yellow inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold cursor-pointer"
                >
                  {editingProfile ? <X className="w-3.5 h-3.5" /> : <Pencil className="w-3.5 h-3.5" />}
                  <span>{editingProfile ? 'Cancel Edit' : 'Edit Profile'}</span>
                </button>
                <label className="nb-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold cursor-pointer">
                  <Camera className="w-3.5 h-3.5" />
                  <span>
                    {photoBusy
                      ? 'Saving...'
                      : isValidProfilePhotoDataUrl(photoUrl || profile.photoUrl)
                        ? 'Change Photo'
                        : 'Upload Required Photo'}
                  </span>
                  <input
                    type="file"
                    accept="image/*"
                    disabled={photoBusy}
                    onChange={(e) => void handlePhotoFileChange(e, true)}
                    className="sr-only"
                  />
                </label>
                <button
                  type="button"
                  onClick={handleRestartInterview}
                  disabled={sendingTurn}
                  className="nb-btn-secondary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Retake Interview</span>
                </button>
                <button
                  type="button"
                  onClick={onCompleteNavigate}
                  className="nb-btn-primary inline-flex items-center gap-1.5 px-5 py-2 text-xs font-bold cursor-pointer"
                >
                  <span>Set Hard Preferences</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {editingProfile ? (
              <form
                onSubmit={handleSaveProfileEdit}
                className="bg-[#ffe17c] border-2 border-black nb-shadow-sm rounded-xl p-6 space-y-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-black pb-3">
                  <div>
                    <h3 className="font-display text-xl font-extrabold text-black">
                      Edit Your Profile
                    </h3>
                    <p className="text-xs font-medium text-black/75">
                      Update your photo, essentials, gender (auto-syncs Male ↔ Female matching), or portrait details.
                    </p>
                  </div>
                </div>

                <div className="p-4 bg-white border-2 border-black rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5">
                    <ProfileAvatar
                      name={firstName}
                      photoUrl={photoUrl}
                      sizeClass="w-16 h-16"
                      textClass="text-xl"
                    />
                    <div>
                      <p className="text-xs font-bold text-black">Dating Profile Photo</p>
                      <p className="text-[11px] font-medium text-black/70">
                        Visible only during 1-to-1 matching (never in Community Circles).
                      </p>
                    </div>
                  </div>
                  <label className="nb-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold cursor-pointer shrink-0">
                    <Camera className="w-3.5 h-3.5" />
                    <span>{photoBusy ? 'Processing...' : 'Replace Photo'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      disabled={photoBusy}
                      onChange={(e) => void handlePhotoFileChange(e, false)}
                      className="sr-only"
                    />
                  </label>
                </div>

                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <div>
                    <label htmlFor="edit-firstName" className="block text-xs font-bold text-black mb-1">
                      First Name
                    </label>
                    <input
                      id="edit-firstName"
                      type="text"
                      required
                      value={firstName}
                      onChange={(e) => setFirstName(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="edit-age" className="block text-xs font-bold text-black mb-1">
                      Age (18–99)
                    </label>
                    <input
                      id="edit-age"
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={2}
                      required
                      value={ageInput}
                      onChange={(e) => setAgeInput(e.target.value.replace(/\D/g, '').slice(0, 2))}
                      className="w-full px-3.5 py-2 text-sm font-bold bg-white border-2 border-black rounded-xl focus:outline-none tabular-nums"
                    />
                  </div>
                  <div>
                    <label htmlFor="edit-gender" className="block text-xs font-bold text-black mb-1">
                      Gender
                    </label>
                    <select
                      id="edit-gender"
                      value={gender}
                      onChange={(e) => setGender(e.target.value as GenderOption)}
                      className="w-full px-3.5 py-2 text-sm font-bold bg-white border-2 border-black rounded-xl focus:outline-none"
                    >
                      <option value="woman">Female</option>
                      <option value="man">Male</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="edit-city" className="block text-xs font-bold text-black mb-1">
                      City
                    </label>
                    <input
                      id="edit-city"
                      type="text"
                      required
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="edit-occupation" className="block text-xs font-bold text-black mb-1">
                      Occupation or Craft
                    </label>
                    <input
                      id="edit-occupation"
                      type="text"
                      value={occupation}
                      onChange={(e) => setOccupation(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="edit-intent" className="block text-xs font-bold text-black mb-1">
                      Relationship Intent
                    </label>
                    <select
                      id="edit-intent"
                      value={relationshipIntent}
                      onChange={(e) => setRelationshipIntent(e.target.value as RelationshipIntent)}
                      className="w-full px-3.5 py-2 text-sm font-bold bg-white border-2 border-black rounded-xl focus:outline-none"
                    >
                      <option value="long-term">Long-term partnership</option>
                      <option value="life-partner">Life partner</option>
                      <option value="marriage">Marriage-minded</option>
                      <option value="open-intentional">Open &amp; intentional</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label htmlFor="edit-bio" className="block text-xs font-bold text-black mb-1">
                    Editorial Portrait / Bio Summary
                  </label>
                  <textarea
                    id="edit-bio"
                    rows={3}
                    value={bioSummaryInput}
                    onChange={(e) => setBioSummaryInput(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                  />
                </div>

                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="edit-comm" className="block text-xs font-bold text-black mb-1">
                      Communication Style
                    </label>
                    <input
                      id="edit-comm"
                      type="text"
                      value={commStyleInput}
                      onChange={(e) => setCommStyleInput(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="edit-lifestyle" className="block text-xs font-bold text-black mb-1">
                      Lifestyle Rhythm
                    </label>
                    <input
                      id="edit-lifestyle"
                      type="text"
                      value={lifestyleInput}
                      onChange={(e) => setLifestyleInput(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="edit-values" className="block text-xs font-bold text-black mb-1">
                    Core Values (comma-separated)
                  </label>
                  <input
                    id="edit-values"
                    type="text"
                    value={coreValuesInput}
                    onChange={(e) => setCoreValuesInput(e.target.value)}
                    placeholder="e.g., Honesty, Curiosity, Family"
                    className="w-full px-3.5 py-2 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setEditingProfile(false)}
                    className="nb-btn-secondary px-4 py-2 text-xs font-bold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingProfileEdit}
                    className="nb-btn-primary px-5 py-2.5 text-xs font-bold cursor-pointer disabled:opacity-60"
                  >
                    {savingProfileEdit ? 'Saving Changes...' : 'Save Profile Changes'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="grid md:grid-cols-2 gap-6">
                <div className="bg-white border-2 border-black nb-shadow-sm rounded-xl p-5">
                  <p className="font-mono text-xs font-bold uppercase text-black/70 mb-2">
                    Editorial Portrait
                  </p>
                  <p className="text-sm font-medium text-black leading-relaxed mb-5">
                    {profile.bioSummary}
                  </p>
                  <p className="font-mono text-xs font-bold uppercase text-black/70 mb-1.5">
                    Core Values
                  </p>
                  <p className="text-sm font-bold text-black">
                    {profile.coreValues.join(' · ')}
                  </p>
                </div>
                <div className="space-y-4">
                  <div className="bg-white border-2 border-black nb-shadow-sm rounded-xl p-5">
                    <p className="font-mono text-xs font-bold uppercase text-black/70 mb-1.5">
                      Communication Style
                    </p>
                    <p className="text-sm font-medium text-black leading-relaxed">
                      {profile.communicationStyle}
                    </p>
                  </div>
                  <div className="bg-[#ffe17c] border-2 border-black nb-shadow-sm rounded-xl p-5">
                    <p className="font-mono text-xs font-bold uppercase text-black/70 mb-1.5">
                      Lifestyle Rhythm
                    </p>
                    <p className="text-sm font-medium text-black leading-relaxed">
                      {profile.lifestyleRhythm}
                    </p>
                  </div>
                </div>
              </div>
            )}

            <div className="mt-6 pt-5 border-t-2 border-black flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-xs font-bold text-black/80">
                Your portrait is live. Next, confirm your age and gender filters to see your curated match.
              </p>
              <button
                type="button"
                onClick={onCompleteNavigate}
                className="nb-btn-yellow inline-flex items-center justify-center gap-2 px-6 py-3 text-sm font-bold cursor-pointer shrink-0"
              >
                <span>Continue to Hard Preferences</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Step 1: Member Basics */}
        {!basicsSaved ? (
          <form
            onSubmit={handleSaveBasicsAndOpenInterview}
            className="bg-[#ffe17c] border-2 border-black nb-shadow-lg rounded-2xl p-8 max-w-2xl"
          >
            <h2 className="font-display text-2xl font-extrabold tracking-tight text-black mb-2">
              First, tell us the essentials
            </h2>
            <p className="text-sm font-medium text-black/80 mb-6">
              These details anchor your non-PII matching profile before the AI conversation begins.
            </p>

            <div className="mb-6 p-4 bg-white border-2 border-black nb-shadow-sm rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-4">
                <ProfileAvatar
                  name={firstName}
                  photoUrl={photoUrl}
                  sizeClass="w-16 h-16"
                  textClass="text-xl"
                />
                <div>
                  <p className="text-xs font-bold text-black">
                    Dating Profile Picture <span className="text-[#B91C1C]">*Required</span>
                  </p>
                  <p className="text-[11px] font-medium text-black/75 mt-0.5 leading-snug">
                    Required to complete your dating profile. Shown only during 1-to-1 matching (never in Community Circles).
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <label className="nb-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold cursor-pointer">
                  <Camera className="w-3.5 h-3.5" />
                  <span>{photoBusy ? 'Processing...' : photoUrl ? 'Change Photo' : 'Upload Photo'}</span>
                  <input
                    type="file"
                    accept="image/*"
                    disabled={photoBusy}
                    onChange={(e) => void handlePhotoFileChange(e, false)}
                    className="sr-only"
                  />
                </label>
              </div>
            </div>

            <div className="grid sm:grid-cols-2 gap-4 mb-6">
              <div>
                <label htmlFor="int-firstName" className="block text-xs font-bold text-black mb-1.5">
                  First Name
                </label>
                <input
                  id="int-firstName"
                  type="text"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  required
                  className="w-full px-3.5 py-2.5 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="int-age" className="block text-xs font-bold text-black mb-1.5">
                  Age
                </label>
                <input
                  id="int-age"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={2}
                  placeholder="29"
                  value={ageInput}
                  onChange={(e) => setAgeInput(e.target.value.replace(/\D/g, '').slice(0, 2))}
                  required
                  className="w-full px-3.5 py-2.5 text-sm font-bold bg-white border-2 border-black rounded-xl focus:outline-none tabular-nums"
                />
              </div>

              <div>
                <label htmlFor="int-gender" className="block text-xs font-bold text-black mb-1.5">
                  Gender
                </label>
                <select
                  id="int-gender"
                  value={gender}
                  onChange={(e) => setGender(e.target.value as GenderOption)}
                  className="w-full px-3.5 py-2.5 text-sm font-bold bg-white border-2 border-black rounded-xl focus:outline-none"
                >
                  <option value="woman">Female</option>
                  <option value="man">Male</option>
                </select>
              </div>

              <div>
                <label htmlFor="int-city" className="block text-xs font-bold text-black mb-1.5">
                  City
                </label>
                <input
                  id="int-city"
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="San Francisco or Pune"
                  required
                  className="w-full px-3.5 py-2.5 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="int-occupation" className="block text-xs font-bold text-black mb-1.5">
                  Occupation or Craft
                </label>
                <input
                  id="int-occupation"
                  type="text"
                  value={occupation}
                  onChange={(e) => setOccupation(e.target.value)}
                  placeholder="Product Designer"
                  className="w-full px-3.5 py-2.5 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="int-intent" className="block text-xs font-bold text-black mb-1.5">
                  Relationship Intent
                </label>
                <select
                  id="int-intent"
                  value={relationshipIntent}
                  onChange={(e) => setRelationshipIntent(e.target.value as RelationshipIntent)}
                  className="w-full px-3.5 py-2.5 text-sm font-bold bg-white border-2 border-black rounded-xl focus:outline-none"
                >
                  <option value="long-term">Long-term partnership</option>
                  <option value="life-partner">Life partner</option>
                  <option value="marriage">Marriage-minded</option>
                  <option value="open-intentional">Open &amp; intentional</option>
                </select>
              </div>
            </div>

            <button
              type="submit"
              disabled={sendingTurn}
              className="nb-btn-primary px-6 py-3 text-sm font-bold cursor-pointer"
            >
              {sendingTurn ? 'Opening Interview...' : 'Begin AI Interview'}
            </button>
          </form>
        ) : (
          /* Step 2: Live Multi-Turn Interview Canvas */
          !profile?.interviewCompleted && (
            <div className="bg-white border-2 border-black nb-shadow-lg rounded-2xl overflow-hidden flex flex-col">
              <div className="px-6 py-3.5 bg-[#171e19] text-white border-b-2 border-black flex flex-wrap items-center justify-between gap-3">
                <span className="font-mono text-xs font-bold text-[#ffe17c]">
                  INTERVIEW_SESSION · {Math.min(userTurnCount + 1, 5)} OF 5
                </span>
                <div className="flex items-center gap-3">
                  <span className="text-xs font-medium text-[#b7c6c2]">
                    Speak practically · 4–5 high-signal questions
                  </span>
                  <button
                    type="button"
                    onClick={() => setBasicsSaved(false)}
                    className="px-2.5 py-1 bg-white text-black border border-black rounded-lg text-[11px] font-bold hover:bg-[#ffe17c] transition-colors cursor-pointer"
                  >
                    Edit Essentials
                  </button>
                </div>
              </div>

              <div className="p-6 space-y-5 max-h-[520px] overflow-y-auto bg-white">
                {turns.map((turn, idx) => (
                  <motion.div
                    key={turn.id || idx}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
                    className={`flex ${turn.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-xl rounded-xl px-5 py-4 text-sm leading-relaxed border-2 border-black nb-shadow-sm ${
                        turn.role === 'user'
                          ? 'bg-[#ffe17c] text-black'
                          : 'bg-[#b7c6c2] text-black'
                      }`}
                    >
                      <p className="font-mono text-[11px] font-bold uppercase text-black/75 mb-1">
                        {turn.role === 'user' ? firstName || 'You' : 'Resonance Interviewer'}
                      </p>
                      <p className="whitespace-pre-wrap font-medium">
                        {turn.role === 'assistant'
                          ? turn.content.replace(/\bwavelength\b/gi, 'Resonance')
                          : turn.content}
                      </p>
                    </div>
                  </motion.div>
                ))}

                {sendingTurn && (
                  <div className="flex justify-start">
                    <div className="bg-[#171e19] text-[#ffe17c] border-2 border-black nb-shadow-sm rounded-xl px-5 py-3.5 flex items-center gap-3 text-xs font-bold">
                      <span className="inline-flex items-end gap-1 h-4" aria-hidden="true">
                        {[0, 1, 2, 3].map((bar) => (
                          <motion.span
                            key={bar}
                            className="w-1 bg-[#ffe17c]"
                            animate={{ height: ['6px', '14px', '6px'] }}
                            transition={{
                              duration: 0.9,
                              repeat: Infinity,
                              delay: bar * 0.14,
                              ease: 'easeInOut',
                            }}
                          />
                        ))}
                      </span>
                      <span>Resonance is reflecting on your response...</span>
                    </div>
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>

              <div className="border-t-2 border-black p-5 bg-[#ffe17c]">
                {!isValidProfilePhotoDataUrl(photoUrl) && (
                  <div className="mb-4 p-3.5 bg-white border-2 border-black rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <p className="text-xs font-extrabold text-black">
                        Dating Profile Picture Required
                      </p>
                      <p className="text-[11px] font-medium text-black/75">
                        Upload a photo before finalizing your profile (shown only in dating &amp; matching, never in Community Circles).
                      </p>
                    </div>
                    <label className="nb-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold cursor-pointer shrink-0">
                      <Camera className="w-3.5 h-3.5" />
                      <span>{photoBusy ? 'Saving...' : 'Upload Required Photo'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        disabled={photoBusy}
                        onChange={(e) => void handlePhotoFileChange(e, true)}
                        className="sr-only"
                      />
                    </label>
                  </div>
                )}
                <form onSubmit={handleSendReply} className="flex flex-col sm:flex-row gap-3">
                  <textarea
                    rows={2}
                    disabled={userTurnCount >= 5}
                    value={draftReply}
                    onChange={(e) => setDraftReply(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && userTurnCount < 5) {
                        e.preventDefault();
                        void handleSendReply(e);
                      }
                    }}
                    placeholder={
                      userTurnCount >= 5
                        ? 'All 5 questions answered—click Synthesize Profile to finish.'
                        : 'Share practical, real-life details so our matching engine can sharply match you...'
                    }
                    className="flex-1 px-4 py-2.5 text-sm font-medium bg-white border-2 border-black rounded-xl focus:outline-none resize-none disabled:opacity-60"
                  />
                  <div className="flex sm:flex-col gap-2.5 justify-end">
                    <button
                      type="submit"
                      disabled={sendingTurn || !draftReply.trim() || userTurnCount >= 5}
                      className="nb-btn-primary inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-bold cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
                    >
                      <Send className="w-4 h-4" />
                      <span>Reply</span>
                    </button>

                    {userTurnCount >= 4 && (
                      <button
                        type="button"
                        disabled={synthesizing || sendingTurn}
                        onClick={handleSynthesizeProfile}
                        className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-bold cursor-pointer whitespace-nowrap shrink-0 ${
                          readyToComplete || userTurnCount >= 5
                            ? 'nb-btn-yellow'
                            : 'nb-btn-secondary'
                        }`}
                      >
                        <span>
                          {synthesizing
                            ? 'Synthesizing...'
                            : userTurnCount >= 5 || readyToComplete
                              ? 'Synthesize Profile'
                              : 'Synthesize (4/5)'}
                        </span>
                      </button>
                    )}
                  </div>
                </form>
                <p className="mt-3 text-xs font-bold text-black/80">
                  {userTurnCount < 4
                    ? `Question ${userTurnCount + 1} of 5 — share practical, real-life details (${4 - userTurnCount} more to unlock synthesis, 5 for full match precision).`
                    : readyToComplete || userTurnCount >= 5
                      ? 'All 5 practical questions complete—click Synthesize Profile to save your portrait and start matching.'
                      : '4 of 5 answered—reply to this final question for strongest match accuracy, or synthesize your profile now.'}
                </p>
              </div>
            </div>
          )
        )}
      </div>
    </div>
  );
}
