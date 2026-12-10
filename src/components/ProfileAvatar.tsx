import React from 'react';
import { isValidProfilePhotoDataUrl } from '../lib/imageUpload';

interface ProfileAvatarProps {
  name?: string | null;
  photoUrl?: string | null;
  sizeClass?: string;
  textClass?: string;
  roundedClass?: string;
}

export function ProfileAvatar({
  name,
  photoUrl,
  sizeClass = 'w-20 h-20',
  textClass = 'text-2xl',
  roundedClass = 'rounded-2xl',
}: ProfileAvatarProps) {
  const cleanName = (name || 'M').trim();
  const initial = cleanName.charAt(0).toUpperCase() || 'M';
  const hasPhoto = isValidProfilePhotoDataUrl(photoUrl);

  return (
    <div
      className={`${sizeClass} ${roundedClass} border-2 border-black nb-shadow-sm overflow-hidden bg-[#171e19] text-[#ffe17c] flex items-center justify-center shrink-0 select-none`}
    >
      {hasPhoto ? (
        <img
          src={photoUrl}
          alt={`${cleanName} dating profile portrait`}
          className="w-full h-full object-cover"
        />
      ) : (
        <span className={`font-display font-extrabold ${textClass}`} aria-hidden="true">
          {initial}
        </span>
      )}
    </div>
  );
}
